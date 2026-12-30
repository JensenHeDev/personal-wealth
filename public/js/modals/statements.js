import { journalDefaults } from "../ledger.js";
import { apiFetch, newBusinessId } from "../api.js";
import { glyph } from "../art.js";
import { escapeHtml as esc, EXPENSE_CATEGORY_LABELS as categories, formatMoney } from "../format.js";
import { appActions, state } from "../state.js";
import { columns, confirmedRows, detectHeader, mappingFor, parseStatement, reconcile, sources } from "../statement.js";
import { bindModalDismiss, bindPaginationEvents, bindSafeClick, closeModal, confirmDialog,
  modalRoot, paginateList, renderPaginationHtml, setModalDirty, showToast } from "../ui.js";
import { accountName } from "./bills.js";

const money = cents => formatMoney(cents, { masked: state.masked });
const encodings = { auto: "自动检测", "utf-8": "UTF-8", gb18030: "GBK / GB18030", "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE" };
const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? "selected" : ""}>${esc(label)}</option>`;
const options = (labels, value) => Object.entries(labels).map(([k,v]) => option(k,v,k === value)).join("");
const field = (label, id, content) => `<label>${label}<select class="select" id="${id}">${content}</select></label>`;
const action = (id, label, primary = false) =>
  `<button type="button" class="btn btn-${primary ? "primary" : "secondary"}" id="${id}">${label}</button>`;
const targets = ledger => [...ledger.fundAccounts.filter(f => f.ledger_since).map(f => ({
  type: "fund", value: "f" + f.id, name: f.name, balance: f.balance_cents, fund_id: f.id, fund_revision: f.revision,
})), ...ledger.creditAccounts.filter(c => c.ledger_since).map(c => ({
  type: "credit", value: "c" + c.id, name: accountName(c), balance: c.current_debt_cents - c.surplus_cents,
  credit_id: c.id, credit_revision: c.revision,
}))];
function versions(target) {
  if (!target) return {};
  const { fund_id, fund_revision, credit_id, credit_revision } = target;
  return { fund_id, fund_revision, credit_id, credit_revision };
}

function totals(rows, target) {
  let income = 0, expense = 0, change = 0, linked = 0;
  for (const r of rows) {
    if (r.kind === "income") income += r.amount_cents;
    else expense += r.amount_cents;
    if (r.mode === "account") {
      linked++;
      change += r.kind === "income" || target.type === "credit" ? r.amount_cents : -r.amount_cents;
    }
  }
  return { income, expense, change, linked };
}
function describe(rows, target, reverse = false) {
  const { income, expense, change, linked } = totals(rows, target);
  const account = linked ? `${target.name}${target.type === "credit" ? "净欠款" : "余额"} ${money(target.balance)} → ${money(target.balance + change * (reverse ? -1 : 1))}（${linked} 笔）` : "余额不变";
  return `${rows.length} 笔 · 支出 ${money(expense)} · 收入 ${money(income)}。${account}，仅统计 ${rows.length - linked} 笔。`;
}

function readFile(file, encoding, sheet) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../statement-worker.js", import.meta.url), { type: "module" });
    const timeout = setTimeout(() => end({ error: "文件解析超时，请拆分后重试" }), 20000);
    function end(data) {
      clearTimeout(timeout);
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    }
    worker.onerror = () => end({ error: "无法读取，请检查文件或重新加载页面" });
    worker.onmessage = e => end(e.data);
    worker.postMessage({ file, encoding, sheet });
  });
}

export function openStatements() {
  let ledger = state.dashboard, grid, config, file, rows, batchId, target, page, filter;
  const custom = [];
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel statement-panel">
    <div class="modal-header"><h3 class="modal-title" tabindex="-1">本地导入账单</h3>
      <button class="tool" type="button" id="modal-close">${glyph("close")}</button></div>
    <div class="plan-error" role="alert" tabindex="-1"></div>
    <div class="statement-stage"></div></section></div>`;
  bindModalDismiss();
  const panel = modalRoot.querySelector(".statement-panel");
  const $ = selector => panel.querySelector(selector);
  const stage = $(".statement-stage"), error = $(".plan-error");
  function warn(message) {
    error.textContent = message;
    error.focus();
  }
  function show(html, title) {
    error.textContent = "";
    stage.innerHTML = html;
    $(".modal-title").textContent = title;
    $(".modal-title").focus();
    panel.scrollTop = 0;
  }
  function run(fn) {
    return async () => {
      error.textContent = "";
      stage.inert = true;
      try { await fn(); } catch (err) { warn(err.message); }
      finally { stage.inert = false; }
    };
  }
  async function refresh() {
    if (!await appActions.refreshDashboard("expenses")) throw new Error("未能刷新账本，请联网后重试");
    if (ledger.user.id !== state.dashboard.user.id) { closeModal(true); throw new Error("账本已切换，请重新打开"); }
    await context();
  }

  async function context() {
    const data = await apiFetch("/api/dashboard?scope=statements");
    if (!panel.isConnected || data.user.id !== ledger.user.id) throw Error("账本已切换，请重新打开");
    ledger = data;
  }

  function home() {
    const transactions = new Map(ledger.cashTransactions.map(t => [t.transaction_id,t]));
    const groups = new Map();
    for (const r of ledger.statementRows) {
      if (!groups.has(r.batch_id)) groups.set(r.batch_id, []);
      groups.get(r.batch_id).push(transactions.get(r.transaction_id));
    }
    const batches = ledger.statementBatches.map(b => {
      const entries = groups.get(b.batch_id);
      const linked = entries.find(r => r.mode === "account");
      const account = linked && targets(ledger).find(a => a.fund_id === linked.fund_id || a.credit_id === linked.credit_id);
      const { income, expense } = totals(entries, account);
      return { ...b, entries, account, income, expense };
    });
    show(`${state.masked ? '<p>防窥已开启。请关闭防窥后再选择和核对文件。</p>' : `
      <div class="statement-picker">
        <strong>微信支付、支付宝或银行流水</strong>
        <p>原文件只在本机解析。确认后，仅将勾选的收支和去重标识保存到当前账本。</p>
        <label class="btn btn-primary">选择账单文件<input type="file" id="statement-file" accept=".csv,.tsv,.txt,.xls,.xlsx"></label>
        <small>CSV、TSV、XLS、XLSX · 8 MB 以内 · 每次最多保存 1000 笔</small>
      </div>`}
      <div class="statement-tools"><strong>导入历史 · ${batches.length} 批</strong>${action("reload-batches", "刷新记录")}</div>
      ${batches.map((b,i) => `<article class="statement-history">
        <div><strong>${sources[b.source]} · ${b.row_count} 笔</strong>
        <small>${esc(b.created_at)} · ${esc(b.account?.name || "仅统计")} · 批次 ${esc(b.batch_id.slice(-6))}</small>
        <small>支出 ${money(b.expense)} · 收入 ${money(b.income)}</small></div>
        ${b.reversed_on ? `<small>${esc(b.reversed_on)} 已撤销</small>` :
          `<button type="button" class="btn btn-danger-ghost" data-undo-batch="${i}">整批撤销</button>`}</article>`).join("") ||
        "<p>还没有导入记录。导入后可在这里整批撤销。</p>"}`, "本地导入账单");
    setModalDirty(false);
    $("#reload-batches").onclick = run(async () => { await refresh(); home(); });
    if ($("#statement-file")) $("#statement-file").onchange = run(async () => {
      file = $("#statement-file").files[0];
      if (!file) return;
      $("#statement-file").value = "";
      grid = null;
      await load("auto", 0);
    });
    stage.querySelectorAll("[data-undo-batch]").forEach(button => bindSafeClick(button, run(async () => {
      const b = batches[button.dataset.undoBatch];
      if (!await confirmDialog({ title: "整批撤销" + sources[b.source] + "导入？",
        message: b.created_at + " · " + describe(b.entries, b.account, true) + "同步撤回本批消费与收入，保留撤销记录。",
        confirmText: "确认整批撤销" })) return;
      try {
        await apiFetch("/api/statement-batches", { method: "DELETE", body: { batch_id: b.batch_id, ...versions(b.account) } });
      } catch (err) {
        if (err.status === 409) throw new Error("记录已变更，请刷新记录并重新核对余额");
        throw err;
      }
      showToast("已撤销整批导入");
      await refresh();
      home();
    })));
  }

  async function load(encoding, sheet) {
    $(".modal-title").textContent = "正在本机解析…";
    try {
      grid = await readFile(file, encoding, sheet);
      config = detectHeader(grid.rows);
      config.encoding = encoding;
      mapping();
    } catch (err) {
      if (grid) {
        $(".modal-title").textContent = "核对账单列";
        if ($("#stmt-sheet")) $("#stmt-sheet").value = grid.sheetIndex;
        else $("#stmt-encoding").value = config.encoding;
      } else if (/\.(csv|tsv|txt)$/i.test(file.name)) {
        show(`<p>${esc(file.name)}</p>${field("文件编码","retry-codec",options(encodings,encoding))}
          <div class="modal-footer">${action("retry-file","重新选文件")}${action("retry-read","重新解析",true)}</div>`, "选择文件编码");
        $("#retry-file").onclick = home;
        $("#retry-read").onclick = run(() => load($("#retry-codec").value, 0));
      } else $(".modal-title").textContent = "本地导入账单";
      throw err;
    }
  }
  function mapping() {
    const cells = grid.rows[config.header]?.cells || [];
    const excel = !!grid.sheets.length;
    show(`<p>${esc(file.name)} · ${esc(grid.encoding.toUpperCase())} · ${grid.rows.length} 个非空行</p>
      <div class="statement-grid">
        ${field("账单来源","stmt-source",options(sources, config.source))}
        ${excel ? field("工作表","stmt-sheet",grid.sheets.map((name,i) => option(i,name,i===grid.sheetIndex)).join("")) :
          field("文件编码","stmt-encoding",options(encodings,config.encoding))}
        ${field("表头行","stmt-header",grid.rows.map((r,i) => option(i, r.line + " · " + r.cells.filter(Boolean).join(" / ").slice(0,48),i===config.header)).join(""))}
      </div>
      <p>选择金额和收支方向，或分别指定支出与收入列。银行单列无方向时，正数算收入，负数算支出。</p>
      <div class="statement-grid">${Object.entries(columns).map(([k,label]) => field(label, "map-" + k,
        option(-1,"未使用", config.mapping[k] < 0) + cells.map((name,i) => option(i, (i+1) + " · " + (name.slice(0,48) || "空列"),i===config.mapping[k])).join(""))).join("")}</div>
      <details class="statement-rules"><summary>本次分类规则 · ${custom.length} 条</summary>
        <p>按关键词从上到下匹配，优先于内置分类。预览时可逐笔调整。</p>
        <div id="stmt-rules"></div>
        <div class="statement-tools"><label>关键词<input class="input" id="stmt-key" maxlength="32"></label>
        ${field("归入分类","stmt-category",options(categories,"dining"))}${action("add-stmt-rule","添加规则")}</div>
      </details>
      <div class="modal-footer">${action("another-file","重新选文件")}${action("stmt-preview","逐行预览",true)}</div>`, "核对账单列");
    $("#stmt-source").onchange = e => { config.source = e.target.value; };
    $("#stmt-header").onchange = e => {
      config.header = Number(e.target.value);
      config.mapping = mappingFor(grid.rows[config.header].cells);
      mapping();
    };
    if (excel) $("#stmt-sheet").onchange = run(() => load("auto", Number($("#stmt-sheet").value)));
    else $("#stmt-encoding").onchange = run(() => load($("#stmt-encoding").value,0));
    for (const k of Object.keys(columns)) $("#map-" + k).onchange = e => { config.mapping[k] = Number(e.target.value); };
    function rules() {
      $("#stmt-rules").innerHTML = custom.map((r,i) =>
        `<div class="statement-tools"><span>${esc(r.keyword)} → ${categories[r.category]}</span><button type="button" class="text-action" data-remove="${i}">移除</button></div>`).join("");
      stage.querySelector("summary").textContent = "本次分类规则 · " + custom.length + " 条";
      stage.querySelectorAll("[data-remove]").forEach(btn => btn.onclick = () => { custom.splice(Number(btn.dataset.remove),1); rules(); });
    }
    rules();
    $("#add-stmt-rule").onclick = () => {
      const keyword = $("#stmt-key").value.trim();
      if (!keyword || custom.some(r => r.keyword === keyword)) return warn("请输入未重复的关键词");
      error.textContent = "";
      custom.push({ keyword, category: $("#stmt-category").value });
      $("#stmt-key").value = "";
      rules();
    };
    $("#another-file").onclick = () => { custom.length = 0; home(); };
    $("#stmt-preview").onclick = run(async () => {
      const parsed = await parseStatement(grid.rows, { ...config, today: ledger.today, custom });
      rows = reconcile(parsed, ledger);
      batchId = newBusinessId();
      target = null;
      page = 1;
      filter = "all";
      review();
    });
  }

  function review() {
    const accounts = targets(ledger);
    show(`<div class="statement-tools">
        ${field("今日收支入账方式","stmt-account",option("","仅统计，不改余额",!target) +
          accounts.map(a => option(a.value, a.name + (a.type === "credit" ? " · 仅支出" : " · 同步余额"),a.value === target?.value)).join(""))}
        ${field("筛选明细","stmt-filter",options({all:"全部明细",suspect:"疑似重复",blocked:"无法导入",selected:"已选明细"},filter))}
      </div>
      <p>往日仅统计。相同日期、方向和金额会提示核对，疑似重复默认不选。已导入的交易和异常行自动跳过。</p>
      <div class="statement-tools">${action("stmt-safe","仅选无疑义项")}${action("stmt-clear","全部取消")}${action("stmt-refresh","刷新并核对")}</div>
      <div class="statement-lines" tabindex="-1"></div>
      <div class="modal-footer"><div class="statement-total" role="status"></div>
        ${action("stmt-remap","返回列设置")}${action("stmt-save","确认导入",true)}</div>`, "逐行核对 · " + sources[config.source]);
    const list = $(".statement-lines");
    function summary() {
      const chosen = confirmedRows(rows, ledger.today, target);
      const count = chosen.length;
      $(".statement-total").textContent = "已选 " + describe(chosen, target) + (count > 1000 ? "每批最多 1000 笔。" : "");
      $("#stmt-save").disabled = count === 0 || count > 1000;
    }
    function lines() {
      const visible = rows.filter(r => filter === "all" || (filter === "blocked" ? r.issue || r.imported :
        filter === "suspect" ? r.suspect && !r.imported : r.selected));
      const meta = paginateList(visible,page,10);
      const suspects = rows.filter(r => r.suspect && !r.imported).length;
      const blocked = rows.filter(r => r.issue || r.imported).length;
      list.innerHTML = `<p>共 ${rows.length} 行 · 疑似重复 ${suspects} 行 · 无法导入 ${blocked} 行</p>` +
        (meta.items.map((r,i) => {
          const locked = r.issue || r.imported;
          const reason = r.issue || (r.imported ? "此交易已导入" : [
            r.similarLine && "与文件第 " + r.similarLine + " 行同日同额",
            r.match && `账本有 ${r.match_count} 笔同日同额 · ${r.match.note || (r.kind === "income" ? "收入" : categories[r.match.category])}`,
          ].filter(Boolean).join("。"));
          const amount = r.amount_cents ? (r.kind === "income" ? "收入 " : "支出 ") + money(r.amount_cents) : "跳过";
          return `<article class="statement-line">
            <label><input type="checkbox" data-line="${i}" ${locked ? "disabled" : ""} ${r.selected ? "checked" : ""}>
              <span>第 ${r.line_no} 行 · ${esc(r.dateText)}<strong>${esc(r.note || "无摘要")}</strong>
              ${r.issue && r.amountText ? `<small>原金额栏 · ${esc(r.amountText)}</small>` : ""}
              ${r.truncated ? "<small>仅保存摘要前 200 个字符</small>" : ""}
              ${reason ? `<small class="text-loss">${esc(reason)}</small>` : ""}
              ${r.rule ? `<small>分类建议依据「${esc(r.rule)}」</small>` : ""}</span></label>
            <b class="num">${amount}</b>
            ${!locked && r.kind === "expense" ? `<select class="select" aria-label="第 ${r.line_no} 行分类" data-category="${i}">${options(categories,r.category)}</select>` : ""}
          </article>`;
        }).join("") || "<p>当前筛选下没有明细。</p>") + renderPaginationHtml(meta,"stmt");
      list.querySelectorAll("[data-line]").forEach(box => box.onchange = () => {
        meta.items[box.dataset.line].selected = box.checked;
        if (filter === "selected") lines();
        else summary();
      });
      list.querySelectorAll("[data-category]").forEach(select => select.onchange = () => {
        meta.items[select.dataset.category].category = select.value;
      });
      bindPaginationEvents(list,"stmt",meta,n => { page = n; lines(); list.focus(); list.scrollIntoView({ block: "start" }); });
      summary();
    }
    lines();
    $("#stmt-account").onchange = e => { target = accounts.find(a => a.value === e.target.value); summary(); };
    $("#stmt-filter").onchange = e => { filter = e.target.value; page = 1; lines(); };
    $("#stmt-clear").onclick = () => { rows.forEach(r => { r.selected = false; }); lines(); };
    $("#stmt-safe").onclick = () => { reconcile(rows, ledger); lines(); };
    $("#stmt-remap").onclick = mapping;
    $("#stmt-refresh").onclick = run(async () => {
      await refresh();
      target = targets(ledger).find(a => a.value === target?.value);
      reconcile(rows,ledger,true);
      review();
      warn("已刷新余额和匹配结果，请重新核对勾选项与入账方式");
    });
    $("#stmt-save").onclick = run(async () => {
      const chosen = confirmedRows(rows, ledger.today, target);
      const linked = chosen.some(r => r.mode === "account");
      const suspects = chosen.filter(r => r.allow_similar).length;
      if (!await confirmDialog({ title: "确认导入到当前账本？", danger: false, confirmText: "确认保存",
        message: describe(chosen,target) + (suspects ? "含 " + suspects + " 笔疑似重复，确认是不同交易后再保存。" : "") })) return;
      try {
        const result = await apiFetch("/api/statement-batches", { method: "POST", body: {
          batch_id: batchId, source: config.source, rows: chosen, confirmed: true, ...versions(linked && target),
        } });
        closeModal(true);
        showToast((result.deduplicated ? "此批已保存，共 " : "已导入 ") + result.count + " 笔，可在导入历史整批撤销");
        Object.assign(state, journalDefaults(chosen.map(r => r.posted_on).sort().at(-1)?.slice(0, 7)));
        await appActions.refreshPage("expenses");
      } catch (err) {
        if (err.status === 409) throw new Error("账本或导入记录已变更。请点「刷新并核对」，确认余额和重复项后再试");
        throw err;
      }
    });
  }
  stage.textContent = "正在核对导入历史…";
  run(async () => { await context(); home(); })();
}
