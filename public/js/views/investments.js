import { apiFetch, newBusinessId } from "../api.js";
import { appActions, state } from "../state.js";
import { centsToInputYuan, escapeHtml as esc, formatMoney, pnlClass } from "../format.js";
import { decimal, fixed, marketCents } from "../position.js";
import { icons } from "../icons.js";
import { bindModalDismiss, bindSafeClick, bindSafeSubmit, closeModal, confirmDialog, modalRoot, showToast } from "../ui.js";

const names = { opening:"确认期初", buy:"买入", sell:"卖出", dividend:"现金分红", fee:"手续费",
  deposit:"入金", withdraw:"出金", manual:"手工盘点", estimate:"基金估值", confirmed:"确认净值", market:"证券行情" };
const sources = { tencent:"腾讯", sina:"新浪", eastmoney:"东财", fundgz:"天天基金", pingzhongdata:"天天基金", sina_fund:"新浪基金" };
const priceKinds = ["estimate","confirmed","market"];
const amount = (cents, showSign = false) => formatMoney(cents, {masked:state.masked, showSign});
const quantity = (n, digits) => state.masked ? "••••" : decimal(n,digits);
const cashFor = id => state.dashboard.fundAccounts.find(f => f.id === id);
const kindName = kind => names[kind] || "最近参考";
const num = (label, value, sign = false) =>
  `<div><span>${label}</span><strong class="num ${sign && !state.masked ? pnlClass(value) : ""}">${amount(value,sign)}</strong></div>`;

function eventLine(e, latest, chosen) {
  const detail = [];
  if (e.kind === "opening") detail.push("成本 " + amount(e.basis_cents), "现金 " + amount(e.amount_cents));
  if (e.units) detail.push(quantity(e.units) + (cashFor(e.fund_id)?.category === "stock" ? " 股" : " 份"));
  if (e.price) detail.push("单价 " + quantity(e.price,4));
  if (e.fee_cents) detail.push("手续费 " + amount(e.fee_cents));
  if (e.source) detail.push(esc(sources[e.source] || e.source), "报价 " + esc(e.quote_time), "同步 " + esc(e.created_at));
  if (e.cash_id) detail.push(esc(cashFor(e.cash_id)?.name));
  else if (["deposit","withdraw"].includes(e.kind)) detail.push("账本外资金");
  if (e.note && !state.masked) detail.push(esc(e.note));
  return `<li><div><b>${kindName(e.kind)}${chosen ? " · 计价依据" : ""}${e.reversed_on ? " · 已撤销" : ""}</b>
    <small>${detail.join(" · ")}</small></div><div class="inv-end">
      ${e.kind !== "opening" && e.amount_cents ? amount(e.amount_cents) : ""}
      ${e === latest && e.kind !== "opening" ? '<button class="text-action" data-undo-invest>撤销</button>' : ""}
    </div></li>`;
}

function calendar(book, events, today) {
  const month = (state.investmentDay || today).slice(0,7);
  const [y,m] = month.split("-").map(Number);
  const rows = book.calendar.filter(d => d.day.startsWith(month));
  const selected = rows.find(d => d.day === state.investmentDay) ?? rows.at(-1);
  const first = new Date(Date.UTC(y,m-1,1)), last = new Date(Date.UTC(y,m,0));
  const cells = Array.from({length:last.getUTCDate()}, (_,i) => {
    const day = month + "-" + String(i+1).padStart(2,"0");
    const r = rows.find(d => d.day === day);
    if (!r) return `<span class="inv-empty">${i+1}</span>`;
    const change = amount(r.pnl,true);
    const short = state.masked ? "••" : change.length > 7 ? (r.pnl > 0 ? "盈利" : "亏损") : change.replace("¥","");
    return `<button data-inv-day="${day}" aria-label="${day} 已记录 ${change}" aria-pressed="${selected === r}">
      ${i+1}<small class="num ${state.masked ? "" : pnlClass(r.pnl)}">${short}</small></button>`;
  });
  const latest = events.findLast(e => !e.reversed_on && !priceKinds.includes(e.kind));
  const lines = selected ? events.filter(e => e.trade_day === selected.day).reverse() : [];
  return `<div class="inv-split">
    <div class="inv-month"><div class="inv-bar">
      <button class="btn btn-secondary" data-month="-1" aria-label="上月" ${month <= book.since.slice(0,7) ? "disabled" : ""}>‹</button>
      <label><span>收益月份</span><input type="month" aria-label="收益月份" class="input" min="${book.since.slice(0,7)}" max="${today.slice(0,7)}" value="${month}"></label>
      <button class="btn btn-secondary" data-month="1" aria-label="下月" ${month >= today.slice(0,7) ? "disabled" : ""}>›</button></div>
      <div class="inv-days">${Array.from("一二三四五六日", d => "<span>"+d+"</span>").join("")}
      ${'<span class="inv-empty"></span>'.repeat((first.getUTCDay()+6)%7)}${cells.join("")}</div>
      <p>本月已记录 ${rows.length ? amount(rows.reduce((a,r) => a+r.pnl,0),true) : "—"} · 空白日期没有记录</p></div>
    <div class="inv-detail" aria-live="polite">${!selected ? "<p>本月没有交易或报价。</p>" : `
      <div class="inv-heading"><b>${selected.day}</b><strong class="num">${amount(selected.pnl,true)}</strong></div>
      <p>已实现变动 ${amount(selected.realized,true)} · 浮盈变动 ${amount(selected.pnl-selected.realized,true)} · 净入金 ${amount(selected.flow,true)}</p>
      <p>${selected.pending ? "持仓沿用上次价格，等待当日行情。" : selected.from < selected.day ? "相对 " + selected.from + " 的上次计价，间隔期间的变化合并显示。" : "当日按期初或交易计价。"}</p>
      <ul class="inv-lines">${lines.map(e => eventLine(e,latest,selected.markId === e.event_id)).join("")}</ul>`}</div></div>`;
}

export function mountInvestments(host) {
  const {fundAccounts, portfolios = [], investmentEvents = [], today} = state.dashboard;
  const funds = fundAccounts.filter(f => ["stock","fund"].includes(f.category));
  if (!funds.length) { host.hidden = true; return; }
  const f = funds.find(x => x.id === state.investmentId) || funds.find(x => x.investment_since) || funds[0];
  const b = portfolios.find(x => x.fund_id === f.id);
  const events = investmentEvents.filter(e => e.fund_id === f.id);
  const ref = f.price_day || f.quote_updated_at?.slice(0,10);
  host.innerHTML = `<div class="inv-heading"><h2 class="card-title">投资与收益日历</h2>
    <select class="select" aria-label="投资账户" id="inv-account">${funds.map(x => `<option value="${x.id}" ${x === f ? "selected" : ""}>${esc(x.name)}${x.ticker ? " · "+esc(x.ticker) : ""}</option>`).join("")}</select>
    <button class="btn btn-primary" id="inv-record">${b ? "记投资" : "确认期初"}</button></div>
    ${b ? `<div class="inv-numbers">${num("证券现金",b.cash)}${num("持仓市值",b.value)}${num("持仓成本",b.cost)}
      ${num("已实现",b.realized,true)}${num("未实现",b.unrealized,true)}${num("累计收益",b.total,true)}</div>
      <p>持仓 ${quantity(b.units)} ${f.category === "stock" ? "股" : "份"} · ${esc(b.mark.trade_day)} ${kindName(b.mark.kind)}
      ${b.mark.price ? quantity(b.mark.price,4) : ""} · 净入金 ${amount(b.deposits-b.withdrawals,true)} · 分红 ${amount(b.dividends)} · 手续费 ${amount(b.fees)}</p>
      ${calendar(b,events,today)}
      <details><summary>查看核算方式与撤销记录</summary>
        <p>期初市值与成本的差额计入浮盈。日历从期初开始记录账户总额变化，扣除净入金。买入手续费计入持仓成本，卖出按移动加权平均成本结转，扣除卖出手续费。现金分红和独立手续费计入已实现收益。估值可被同日确认净值修订。</p>
        <p>按登记顺序从最后一笔操作开始撤销。已确认的期初保留。</p>
        ${events.filter(e=>e.reversed_on).map(e=>`<p>${e.trade_day} ${kindName(e.kind)} · ${amount(e.amount_cents)} · ${e.reversed_on} 撤销</p>`).join("")}</details>`
    : `<p>当前市值 ${amount(f.balance_cents)}${ref ? " · "+esc(ref)+" "+kindName(f.price_kind) : ""}
      ${f.value_change_cents != null ? " · 市值变化 "+amount(f.value_change_cents,true) : ""}</p>
      <p>暂缺交易成本，只显示市值变化。可继续盘点，或确认期初后记录买卖、分红和出入金。</p>`}`;
  function redraw(selector) {
    mountInvestments(host);
    host.querySelector(selector)?.focus({preventScroll:true});
  }
  host.querySelector("select").onchange = e => {
    state.investmentId = Number(e.target.value);
    state.investmentDay = "";
    redraw("select");
  };
  host.querySelector("#inv-record").onclick = () => investmentForm(f,b);
  if (!b) return;
  host.querySelectorAll("[data-inv-day]").forEach(btn => btn.onclick = () => {
    state.investmentDay = btn.dataset.invDay;
    redraw('[aria-pressed="true"]');
  });
  const month = host.querySelector("[type=month]");
  month.onchange = () => {
    if (month.value && month.validity.valid) state.investmentDay = month.value+"-01";
    redraw("[type=month]");
  };
  host.querySelectorAll("[data-month]").forEach(btn => btn.onclick = () => {
    const d = new Date(month.value+"-01T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth()+Number(btn.dataset.month));
    state.investmentDay = d.toISOString().slice(0,10);
    redraw("[type=month]");
  });
  bindSafeClick(host.querySelector("[data-undo-invest]"),async () => {
    const e = events.findLast(x => !x.reversed_on && !priceKinds.includes(x.kind));
    if (!await confirmDialog({title:"撤销这笔"+kindName(e.kind)+"？",message:f.name+" · "+e.trade_day+"。将重新核算持仓与收益。"+
        (e.cash_id ? "关联现金账户也会原路冲回。" : ""),confirmText:"确认撤销"})) return;
    try {
      await apiFetch("/api/investments",{method:"DELETE",body:{fund_id:f.id,fund_revision:f.revision,
        event_id:e.event_id,cash_revision:cashFor(e.cash_id)?.revision}});
      showToast("已撤销并重新核算");
      await appActions.refreshDashboard();
    } catch (err) {
      showToast(err.message,true);
      if (err.status === 409) await appActions.refreshDashboard();
    }
  });
}

function investmentForm(f,b) {
  if (state.masked) return showToast("请先显示金额，再核对持仓和成本",true);
  const {today,fundAccounts} = state.dashboard;
  const banks = fundAccounts.filter(a=>a.ledger_since);
  const kinds = b ? ["buy","sell","deposit","withdraw","dividend","fee","manual"] : ["opening"];
  const field = (name,label,value="") => `<label class="form-field"><span class="form-label">${label}</span>
    <input class="input num" name="${name}" inputmode="decimal" value="${value}" required autocomplete="off"></label>`;
  const event_id = newBusinessId();
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><div class="modal-panel">
    <div class="modal-header"><h3 class="modal-title">${b ? "记投资" : "确认投资期初"} · ${esc(f.name)}</h3>
      <button class="btn btn-ghost" id="modal-close">${icons.close}</button></div>
    <form id="investment-form" class="form-grid">
      <div class="full error-box" tabindex="-1" role="alert" hidden></div>
      <div class="full plan-help" id="inv-balance"></div>
      <label class="form-field"><span class="form-label">操作</span><select class="select" name="kind">
        ${kinds.map(k=>`<option value="${k}">${kindName(k)}</option>`).join("")}</select></label>
      <label class="form-field"><span class="form-label">${b ? "交易日" : "期初日期"}</span>
        <input class="input" name="trade_day" type="date" min="${b?.since || "1900-01-01"}" max="${today}" value="${today}" required></label>
      ${field("shares",b ? "成交份额 / 股数" : "期初份额 / 股数", b ? "" : decimal(f.shares_micros))}
      ${field("price","每份单价（元）")}${field("fee_yuan","交易手续费（元）","0")}
      ${field("amount_yuan","金额（元）")}${field("cash_yuan","其中证券现金（元）","0")}
      ${field("cost_yuan","持仓总成本（元）",f.balance_cents ? "" : "0")}
      <label class="form-field"><span class="form-label">关联现金账户</span><select class="select" name="cash_id">
        <option value="">账本外资金</option>${banks.map(a => `<option value="${a.id}">${esc(a.name)} · ${amount(a.balance_cents)}</option>`).join("")}</select></label>
      <label class="form-field full"><span class="form-label">备注（选填）</span><input class="input" name="note" maxlength="200"></label>
      <p class="full plan-help" id="inv-help"></p><output class="full plan-total" aria-live="polite"></output>
      <div class="full modal-footer"><button type="button" id="modal-cancel" class="btn btn-secondary">取消</button>
        <button type="submit" class="btn btn-primary">${b ? "保存交易" : "确认并开启"}</button></div>
    </form></div></div>`;
  bindModalDismiss();
  const form = modalRoot.querySelector("form"), fields = form.elements, err = form.querySelector("[role=alert]");
  const get = key => fields.namedItem(key);
  if (b && b.cash === 0 && !b.units) get("kind").value = "deposit";
  function preview() {
    const kind = get("kind").value, trade = ["buy","sell"].includes(kind), transfer = ["deposit","withdraw"].includes(kind);
    const visible = {shares:trade || !b,price:trade || kind==="manual",fee_yuan:trade,amount_yuan:transfer || ["fee","dividend"].includes(kind),
      cash_yuan:!b,cost_yuan:!b,cash_id:transfer && get("trade_day").value===today};
    for (const [key,show] of Object.entries(visible)) {
      get(key).disabled = !show;
      get(key).closest("label").hidden = !show;
    }
    form.querySelector("#inv-balance").textContent = b ? "证券现金 "+amount(b.cash)+" · 持仓 "+decimal(b.units)+" · 成本 "+amount(b.cost)
      : "账户总额 "+amount(f.balance_cents)+"，由证券现金和持仓市值组成。";
    form.querySelector("#inv-help").textContent = !b ? "请按实际成本填写。空仓时全部余额填入证券现金，份额和成本填 0。启用后改用交易与单价盘点，期初无法直接撤销。"
      : transfer ? "出入金不计收益。当日可关联已开启流水的账户，账本外资金仅改变证券现金。"
      : "份额最多 6 位，单价最多 4 位，成交额和结转成本四舍五入到分。按交易日重算，历史快照保留原值。";
    const out = form.querySelector("output");
    try {
      if (trade) {
        const gross = marketCents(fixed(get("shares").value),fixed(get("price").value,4));
        const fee = fixed(get("fee_yuan").value,2);
        out.textContent = "成交额 "+amount(gross)+" · 现金变动 "+amount((kind==="buy"?-gross:gross)-fee,true);
      } else if (!b) out.textContent = "期初持仓市值 "+amount(f.balance_cents-fixed(get("cash_yuan").value,2));
      else if (kind==="manual") out.textContent = "按当前持仓估算 "+amount(marketCents(b.units,fixed(get("price").value,4)));
      else out.textContent = "证券现金变动 "+amount(fixed(get("amount_yuan").value,2)*(["fee","withdraw"].includes(kind)?-1:1),true);
    } catch { out.textContent = ""; }
    out.hidden = !out.textContent;
  }
  form.oninput = preview;
  form.onchange = preview;
  preview();
  bindSafeSubmit(form,async () => {
    err.hidden = true;
    const row = Object.fromEntries(new FormData(form));
    if (!row.cash_id) delete row.cash_id;
    else row.cash_revision = banks.find(a=>a.id===Number(row.cash_id))?.revision;
    try {
      await apiFetch("/api/investments",{method:"POST",body:{...row,event_id,fund_id:f.id,fund_revision:f.revision}});
      state.investmentId = f.id;
      state.investmentDay = row.trade_day;
      closeModal();
      showToast(b ? "投资交易已保存" : "已确认期初");
      await appActions.refreshDashboard();
    } catch (error) {
      err.hidden = false;
      err.textContent = error.message;
      if (error.status === 409) {
        const fresh = await apiFetch("/api/dashboard?scope=accounts").catch(()=>null);
        const latest = fresh?.fundAccounts.find(x=>x.id===f.id);
        if (latest && latest.investment_since === f.investment_since) {
          f = latest;
          b = fresh.portfolios.find(x=>x.fund_id===f.id);
          for (const a of banks) {
            const current = fresh.fundAccounts.find(x=>x.id===a.id);
            if (!current) continue;
            Object.assign(a,current);
            get("cash_id").querySelector(`option[value="${a.id}"]`).textContent = a.name+" · "+amount(a.balance_cents);
          }
          preview();
          err.textContent = "账户有变动，已更新余额和持仓。请核对后再次保存。";
        }
      }
      err.focus();
    }
  });
}
