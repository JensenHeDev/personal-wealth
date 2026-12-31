import { currentLanguage, t } from "../i18n.js";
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
const encodings = { get auto() { return t("forms.autoDetect"); }, "utf-8": "UTF-8", gb18030: "GBK / GB18030", "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE" };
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
  const account = linked ? t("forms.importBalance", {
    name: target.name, label: target.type === "credit" ? t("forms.netDebt") : t("accounts.balance"),
    before: money(target.balance), after: money(target.balance + change * (reverse ? -1 : 1)), count: linked,
  }) : t("forms.balanceUnchangedLabel");
  return t("forms.importSummary", {
    count: rows.length, expense: money(expense), income: money(income), account, unlinked: rows.length - linked,
  });
}

function readFile(file, encoding, sheet) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../statement-worker.js", import.meta.url), { type: "module" });
    const timeout = setTimeout(() => end({ error: t("forms.parsingTimedOutSplitThe") }), 20000);
    function end(data) {
      clearTimeout(timeout);
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    }
    worker.onerror = () => end({ error: t("forms.cannotReadFileCheckIt") });
    worker.onmessage = e => end(e.data);
    worker.postMessage({ file, encoding, sheet, language:currentLanguage() });
  });
}

export function openStatements() {
  let ledger = state.dashboard, grid, config, file, rows, batchId, target, page, filter;
  const custom = [];
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel statement-panel">
    <div class="modal-header"><h3 class="modal-title" tabindex="-1">${t("forms.importStatementLocally")}</h3>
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
    if (!await appActions.refreshDashboard("expenses")) throw new Error(t("forms.cannotRefreshTheLedgerReconnect"));
    if (ledger.user.id !== state.dashboard.user.id) { closeModal(true); throw new Error(t("entry.ledgerChangedReopenTheForm")); }
    await context();
  }

  async function context() {
    const data = await apiFetch("/api/dashboard?scope=statements");
    if (!panel.isConnected || data.user.id !== ledger.user.id) throw Error(t("entry.ledgerChangedReopenTheForm"));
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
    show(`${state.masked ? `<p>${t("forms.privacyModeIsOnShow")}</p>` : `
      <div class="statement-picker">
        <strong>${t("forms.wechatPayAlipayOrBank")}</strong>
        <p>${t("forms.theOriginalFileIsParsed")}</p>
        <label class="btn btn-primary">${t("forms.chooseStatementFile")}<input type="file" id="statement-file" accept=".csv,.tsv,.txt,.xls,.xlsx"></label>
        <small>${t("forms.csvTsvXlsOrXlsx")}</small>
      </div>`}
      <div class="statement-tools"><strong>${t("forms.importHistory")} ${batches.length} ${t("overview.batches")}</strong>${action("reload-batches", t("forms.refreshRecords"))}</div>
      ${batches.map((b,i) => `<article class="statement-history">
        <div><strong>${sources[b.source]} · ${t("forms.importCount", {count:b.row_count})}</strong>
        <small>${esc(b.created_at)} · ${esc(b.account?.name || t("review.stats"))} ${t("forms.batch")} ${esc(b.batch_id.slice(-6))}</small>
        <small>${t("expenses.spending")} ${money(b.expense)} ${t("forms.income")} ${money(b.income)}</small></div>
        ${b.reversed_on ? `<small>${esc(b.reversed_on)} ${t("bills.reversed")}</small>` :
          `<button type="button" class="btn btn-danger-ghost" data-undo-batch="${i}">${t("forms.reverseBatch")}</button>`}</article>`).join("") ||
        `<p>${t("forms.noImportsYetYouCan")}</p>`}`, t("forms.importStatementLocally"));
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
      if (!await confirmDialog({ title: t("forms.reverseBatch") + sources[b.source] + t("forms.import"),
        message: b.created_at + " · " + describe(b.entries, b.account, true) + t("forms.reverseAllIncomeAndSpending"),
        confirmText: t("forms.reverseBatchLabel") })) return;
      try {
        await apiFetch("/api/statement-batches", { method: "DELETE", body: { batch_id: b.batch_id, ...versions(b.account) } });
      } catch (err) {
        if (err.status === 409) throw new Error(t("forms.recordsChangedRefreshAndCheck"));
        throw err;
      }
      showToast(t("forms.importReversed"));
      await refresh();
      home();
    })));
  }

  async function load(encoding, sheet) {
    $(".modal-title").textContent = t("forms.parsingOnThisDevice");
    try {
      grid = await readFile(file, encoding, sheet);
      config = detectHeader(grid.rows);
      config.encoding = encoding;
      mapping();
    } catch (err) {
      if (grid) {
        $(".modal-title").textContent = t("forms.checkColumns");
        if ($("#stmt-sheet")) $("#stmt-sheet").value = grid.sheetIndex;
        else $("#stmt-encoding").value = config.encoding;
      } else if (/\.(csv|tsv|txt)$/i.test(file.name)) {
        show(`<p>${esc(file.name)}</p>${field(t("forms.encoding"),"retry-codec",options(encodings,encoding))}
          <div class="modal-footer">${action("retry-file",t("forms.chooseAnotherFile"))}${action("retry-read",t("forms.parseAgain"),true)}</div>`, t("forms.chooseFileEncoding"));
        $("#retry-file").onclick = home;
        $("#retry-read").onclick = run(() => load($("#retry-codec").value, 0));
      } else $(".modal-title").textContent = t("forms.importStatementLocally");
      throw err;
    }
  }
  function mapping() {
    const cells = grid.rows[config.header]?.cells || [];
    const excel = !!grid.sheets.length;
    show(`<p>${esc(file.name)} · ${esc(grid.encoding.toUpperCase())} · ${t("forms.importRows", {count:grid.rows.length})}</p>
      <div class="statement-grid">
        ${field(t("forms.statementSource"),"stmt-source",options(sources, config.source))}
        ${excel ? field(t("forms.worksheet"),"stmt-sheet",grid.sheets.map((name,i) => option(i,name,i===grid.sheetIndex)).join("")) :
          field(t("forms.encoding"),"stmt-encoding",options(encodings,config.encoding))}
        ${field(t("forms.headerRow"),"stmt-header",grid.rows.map((r,i) => option(i, r.line + " · " + r.cells.filter(Boolean).join(" / ").slice(0,48),i===config.header)).join(""))}
      </div>
      <p>${t("forms.chooseAmountAndDirectionOr")}</p>
      <div class="statement-grid">${Object.entries(columns).map(([k,label]) => field(label, "map-" + k,
        option(-1,t("forms.unused"), config.mapping[k] < 0) + cells.map((name,i) => option(i, (i+1) + " · " + (name.slice(0,48) || t("forms.emptyColumn")),i===config.mapping[k])).join(""))).join("")}</div>
      <details class="statement-rules"><summary>${t("forms.rulesForThisImport")} ${custom.length} ${t("review.entries")}</summary>
        <p>${t("forms.keywordsMatchFromTopTo")}</p>
        <div id="stmt-rules"></div>
        <div class="statement-tools"><label>${t("forms.keyword")}<input class="input" id="stmt-key" maxlength="32"></label>
        ${field(t("forms.assignCategory"),"stmt-category",options(categories,"dining"))}${action("add-stmt-rule",t("forms.addRule"))}</div>
      </details>
      <div class="modal-footer">${action("another-file",t("forms.chooseAnotherFile"))}${action("stmt-preview",t("forms.previewRows"),true)}</div>`, t("forms.checkColumns"));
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
        `<div class="statement-tools"><span>${esc(r.keyword)} → ${categories[r.category]}</span><button type="button" class="text-action" data-remove="${i}">${t("forms.remove")}</button></div>`).join("");
      stage.querySelector("summary").textContent = `${t("forms.rulesForThisImport")} ` + custom.length + ` ${t("review.entries")}`;
      stage.querySelectorAll("[data-remove]").forEach(btn => btn.onclick = () => { custom.splice(Number(btn.dataset.remove),1); rules(); });
    }
    rules();
    $("#add-stmt-rule").onclick = () => {
      const keyword = $("#stmt-key").value.trim();
      if (!keyword || custom.some(r => r.keyword === keyword)) return warn(t("forms.enterAUniqueKeyword"));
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
        ${field(t("forms.postingForToday"),"stmt-account",option("",t("forms.statisticsOnlyKeepBalances"),!target) +
          accounts.map(a => option(a.value, a.name + (a.type === "credit" ? ` ${t("forms.expensesOnly")}` : ` ${t("forms.postToBalances")}`),a.value === target?.value)).join(""))}
        ${field(t("forms.filterEntries"),"stmt-filter",options({all:t("forms.allEntries"),suspect:t("forms.possibleDuplicates"),blocked:t("forms.invalid"),selected:t("forms.selected")},filter))}
      </div>
      <p>${t("forms.pastDatesAreForStatistics")}</p>
      <div class="statement-tools">${action("stmt-safe",t("forms.selectUnflagged"))}${action("stmt-clear",t("forms.clearSelection"))}${action("stmt-refresh",t("forms.refreshAndCheck"))}</div>
      <div class="statement-lines" tabindex="-1"></div>
      <div class="modal-footer"><div class="statement-total" role="status"></div>
        ${action("stmt-remap",t("forms.backToColumns"))}${action("stmt-save",t("forms.confirmImport"),true)}</div>`, `${t("forms.reviewRows")} ` + sources[config.source]);
    const list = $(".statement-lines");
    function summary() {
      const chosen = confirmedRows(rows, ledger.today, target);
      const count = chosen.length;
      $(".statement-total").textContent = `${t("forms.selectedLabel")} ` + describe(chosen, target) + (count > 1000 ? t("forms.upTo1000Entries") : "");
      $("#stmt-save").disabled = count === 0 || count > 1000;
    }
    function lines() {
      const visible = rows.filter(r => filter === "all" || (filter === "blocked" ? r.issue || r.imported :
        filter === "suspect" ? r.suspect && !r.imported : r.selected));
      const meta = paginateList(visible,page,10);
      const suspects = rows.filter(r => r.suspect && !r.imported).length;
      const blocked = rows.filter(r => r.issue || r.imported).length;
      list.innerHTML = `<p>${t("review.total")} ${rows.length} ${t("forms.rowsPossibleDuplicates")} ${suspects} ${t("forms.rowsInvalid")} ${blocked} ${t("cash.line")}</p>` +
        (meta.items.map((r,i) => {
          const locked = r.issue || r.imported;
          const reason = r.issue || (r.imported ? t("forms.alreadyImported") : [
            r.similarLine && `${t("forms.matchesRow")} ` + r.similarLine + ` ${t("forms.byDateAndAmount")}`,
            r.match && `${t("forms.ledgerHas")} ${r.match_count} ${t("forms.matchesByDateAndAmount")} ${r.match.note || (r.kind === "income" ? t("cash.income") : categories[r.match.category])}`,
          ].filter(Boolean).join(t("common.period")));
          const amount = r.amount_cents ? (r.kind === "income" ? `${t("cash.income")} ` : `${t("expenses.spending")} `) + money(r.amount_cents) : t("forms.skipLabel");
          return `<article class="statement-line">
            <label><input type="checkbox" data-line="${i}" ${locked ? "disabled" : ""} ${r.selected ? "checked" : ""}>
              <span>${t("entry.page")} ${r.line_no} ${t("forms.row")} ${esc(r.dateText)}<strong>${esc(r.note || t("forms.noDescription"))}</strong>
              ${r.issue && r.amountText ? `<small>${t("forms.originalAmount")} ${esc(r.amountText)}</small>` : ""}
              ${r.truncated ? `<small>${t("forms.onlyTheFirst200Characters")}</small>` : ""}
              ${reason ? `<small class="text-loss">${esc(reason)}</small>` : ""}
              ${r.rule ? `<small>${t("forms.suggestedBasedOn")}${esc(r.rule)}」</small>` : ""}</span></label>
            <b class="num">${amount}</b>
            ${!locked && r.kind === "expense" ? `<select class="select" aria-label="${t("entry.page")} ${r.line_no} ${t("forms.rowCategory")}" data-category="${i}">${options(categories,r.category)}</select>` : ""}
          </article>`;
        }).join("") || `<p>${t("forms.noEntriesMatchTheseFilters")}</p>`) + renderPaginationHtml(meta,"stmt");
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
      warn(t("forms.balancesAndMatchesRefreshedReview"));
    });
    $("#stmt-save").onclick = run(async () => {
      const chosen = confirmedRows(rows, ledger.today, target);
      const linked = chosen.some(r => r.mode === "account");
      const suspects = chosen.filter(r => r.allow_similar).length;
      if (!await confirmDialog({ title: t("forms.importIntoThisLedger"), danger: false, confirmText: t("forms.confirmSave"),
        message: describe(chosen,target) + (suspects ? `${t("forms.includes")} ` + suspects + ` ${t("forms.possibleDuplicatesConfirmEachIs")}` : "") })) return;
      try {
        const result = await apiFetch("/api/statement-batches", { method: "POST", body: {
          batch_id: batchId, source: config.source, rows: chosen, confirmed: true, ...versions(linked && target),
        } });
        closeModal(true);
        showToast((result.deduplicated ? `${t("forms.batchSavedTotal")} ` : `${t("forms.imported")} `) + result.count + ` ${t("forms.entriesUndoTheBatchUnder")}`);
        Object.assign(state, journalDefaults(chosen.map(r => r.posted_on).sort().at(-1)?.slice(0, 7)));
        await appActions.refreshPage("expenses");
      } catch (err) {
        if (err.status === 409) throw new Error(t("forms.ledgerOrImportHistoryChanged"));
        throw err;
      }
    });
  }
  stage.textContent = t("forms.checkingImportHistory");
  run(async () => { await context(); home(); })();
}
