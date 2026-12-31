import { t } from "../i18n.js";
import { apiFetch, newBusinessId } from "../api.js";
import { appActions, state } from "../state.js";
import { centsToInputYuan, escapeHtml as esc, formatMoney, pnlClass } from "../format.js";
import { decimal, fixed, marketCents } from "../position.js";
import { icons } from "../icons.js";
import { bindModalDismiss, bindSafeClick, bindSafeSubmit, closeModal, confirmDialog, modalRoot, showToast } from "../ui.js";

const names = { get opening() { return t("investments.confirmOpeningPosition"); }, get buy() { return t("investment.buy"); }, get sell() { return t("investment.sell"); }, get dividend() { return t("investments.cashDividend"); }, get fee() { return t("investments.fee"); },
  get deposit() { return t("investment.deposit"); }, get withdraw() { return t("investment.withdraw"); }, get manual() { return t("investment.manual"); }, get estimate() { return t("investments.estimatedNav"); }, get confirmed() { return t("investment.confirmed"); }, get market() { return t("investment.market"); } };
const sources = { get tencent() { return t("investments.tencent"); }, get sina() { return t("investments.sina"); }, get eastmoney() { return t("investments.eastmoney"); }, get fundgz() { return t("accounts.tiantianFund"); }, get pingzhongdata() { return t("accounts.tiantianFund"); }, get sina_fund() { return t("investments.sinaFund"); } };
const priceKinds = ["estimate","confirmed","market"];
const amount = (cents, showSign = false) => formatMoney(cents, {masked:state.masked, showSign});
const quantity = (n, digits) => state.masked ? "••••" : decimal(n,digits);
const cashFor = id => state.dashboard.fundAccounts.find(f => f.id === id);
const kindName = kind => names[kind] || t("investments.latestReference");
const num = (label, value, sign = false) =>
  `<div><span>${label}</span><strong class="num ${sign && !state.masked ? pnlClass(value) : ""}">${amount(value,sign)}</strong></div>`;

function eventLine(e, latest, chosen) {
  const detail = [];
  if (e.kind === "opening") detail.push(`${t("investments.cost")} ` + amount(e.basis_cents), `${t("overview.cash")} ` + amount(e.amount_cents));
  if (e.units) detail.push(quantity(e.units) + (cashFor(e.fund_id)?.category === "stock" ? ` ${t("accounts.shares")}` : ` ${t("accounts.units")}`));
  if (e.price) detail.push(`${t("investments.unitPrice")} ` + quantity(e.price,4));
  if (e.fee_cents) detail.push(`${t("investments.fee")} ` + amount(e.fee_cents));
  if (e.source) detail.push(esc(sources[e.source] || e.source), `${t("investments.quote")} ` + esc(e.quote_time), `${t("investments.update")} ` + esc(e.created_at));
  if (e.cash_id) detail.push(esc(cashFor(e.cash_id)?.name));
  else if (["deposit","withdraw"].includes(e.kind)) detail.push(t("investments.externalFunds"));
  if (e.note && !state.masked) detail.push(esc(e.note));
  return `<li><div><b>${kindName(e.kind)}${chosen ? ` ${t("investments.priceBasis")}` : ""}${e.reversed_on ? ` ${t("investments.reversed")}` : ""}</b>
    <small>${detail.join(" · ")}</small></div><div class="inv-end">
      ${e.kind !== "opening" && e.amount_cents ? amount(e.amount_cents) : ""}
      ${e === latest && e.kind !== "opening" ? `<button class="text-action" data-undo-invest>${t("investments.undo")}</button>` : ""}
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
    const short = state.masked ? "••" : change.length > 7 ? (r.pnl > 0 ? t("investments.gain") : t("investments.loss")) : change.replace("¥","");
    return `<button data-inv-day="${day}" aria-label="${day} ${t("accounts.recorded")} ${change}" aria-pressed="${selected === r}">
      ${i+1}<small class="num ${state.masked ? "" : pnlClass(r.pnl)}">${short}</small></button>`;
  });
  const latest = events.findLast(e => !e.reversed_on && !priceKinds.includes(e.kind));
  const lines = selected ? events.filter(e => e.trade_day === selected.day).reverse() : [];
  return `<div class="inv-split">
    <div class="inv-month"><div class="inv-bar">
      <button class="btn btn-secondary" data-month="-1" aria-label="${t("investments.previousMonth")}" ${month <= book.since.slice(0,7) ? "disabled" : ""}>‹</button>
      <label><span>${t("investments.returnsMonth")}</span><input type="month" aria-label="${t("investments.returnsMonth")}" class="input" min="${book.since.slice(0,7)}" max="${today.slice(0,7)}" value="${month}"></label>
      <button class="btn btn-secondary" data-month="1" aria-label="${t("investments.nextMonth")}" ${month >= today.slice(0,7) ? "disabled" : ""}>›</button></div>
      <div class="inv-days">${Array.from(t("investments.weekdays"), d => "<span>"+d+"</span>").join("")}
      ${'<span class="inv-empty"></span>'.repeat((first.getUTCDay()+6)%7)}${cells.join("")}</div>
      <p>${t("investments.recordedThisMonth")} ${rows.length ? amount(rows.reduce((a,r) => a+r.pnl,0),true) : "—"} ${t("investments.blankDatesHaveNoEntries")}</p></div>
    <div class="inv-detail" aria-live="polite">${!selected ? `<p>${t("investments.noTradesOrPricesThis")}</p>` : `
      <div class="inv-heading"><b>${selected.day}</b><strong class="num">${amount(selected.pnl,true)}</strong></div>
      <p>${t("investments.realizedChange")} ${amount(selected.realized,true)} ${t("investments.unrealizedChange")} ${amount(selected.pnl-selected.realized,true)} ${t("investments.netDeposits")} ${amount(selected.flow,true)}</p>
      <p>${selected.pending ? t("investments.usingTheLastPriceUntil") : selected.from < selected.day ? `${t("investments.since")} ` + selected.from + ` ${t("investments.theLastValuationDateChanges")}` : t("investments.basedOnTheOpeningPosition")}</p>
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
  host.innerHTML = `<div class="inv-heading"><h2 class="card-title">${t("investments.returnsCalendar")}</h2>
    <select class="select" aria-label="${t("overview.investments")}" id="inv-account">${funds.map(x => `<option value="${x.id}" ${x === f ? "selected" : ""}>${esc(x.name)}${x.ticker ? " · "+esc(x.ticker) : ""}</option>`).join("")}</select>
    <button class="btn btn-primary" id="inv-record">${b ? t("investments.addTrade") : t("investments.confirmOpeningPosition")}</button></div>
    ${b ? `<div class="inv-numbers">${num(t("investments.brokerageCash"),b.cash)}${num(t("investments.marketValue"),b.value)}${num(t("investments.costBasis"),b.cost)}
      ${num(t("review.realized"),b.realized,true)}${num(t("investments.unrealized"),b.unrealized,true)}${num(t("investments.totalReturn"),b.total,true)}</div>
      <p>${t("accounts.holdings")} ${quantity(b.units)} ${f.category === "stock" ? t("accounts.shares") : t("accounts.units")} · ${esc(b.mark.trade_day)} ${kindName(b.mark.kind)}
      ${b.mark.price ? quantity(b.mark.price,4) : ""} ${t("investments.netDeposits")} ${amount(b.deposits-b.withdrawals,true)} ${t("investments.dividends")} ${amount(b.dividends)} ${t("investments.fees")} ${amount(b.fees)}</p>
      ${calendar(b,events,today)}
      <details><summary>${t("investments.calculationAndReversals")}</summary>
        <p>${t("investments.theOpeningDifferenceBetweenValue")}</p>
        <p>${t("investments.undoEntriesInReverseOrder")}</p>
        ${events.filter(e=>e.reversed_on).map(e=>`<p>${e.trade_day} ${kindName(e.kind)} · ${amount(e.amount_cents)} · ${e.reversed_on} ${t("investments.undo")}</p>`).join("")}</details>`
    : `<p>${t("investments.marketValueLabel")} ${amount(f.balance_cents)}${ref ? " · "+esc(ref)+" "+kindName(f.price_kind) : ""}
      ${f.value_change_cents != null ? ` ${t("investments.valueChange")} `+amount(f.value_change_cents,true) : ""}</p>
      <p>${t("investments.costDataIsMissingOnly")}</p>`}`;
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
    if (!await confirmDialog({title:t("cash.undoEntry",{action:kindName(e.kind)}),message:f.name+" · "+e.trade_day+t("investments.holdingsAndReturnsWillBe")+
        (e.cash_id ? t("investments.theLinkedCashEntryWill") : ""),confirmText:t("investments.confirmReversal")})) return;
    try {
      await apiFetch("/api/investments",{method:"DELETE",body:{fund_id:f.id,fund_revision:f.revision,
        event_id:e.event_id,cash_revision:cashFor(e.cash_id)?.revision}});
      showToast(t("investments.reversedAndRecalculated"));
      await appActions.refreshDashboard();
    } catch (err) {
      showToast(err.message,true);
      if (err.status === 409) await appActions.refreshDashboard();
    }
  });
}

function investmentForm(f,b) {
  if (state.masked) return showToast(t("investments.showAmountsToCheckHoldings"),true);
  const {today,fundAccounts} = state.dashboard;
  const banks = fundAccounts.filter(a=>a.ledger_since);
  const kinds = b ? ["buy","sell","deposit","withdraw","dividend","fee","manual"] : ["opening"];
  const field = (name,label,value="") => `<label class="form-field"><span class="form-label">${label}</span>
    <input class="input num" name="${name}" inputmode="decimal" value="${value}" required autocomplete="off"></label>`;
  const event_id = newBusinessId();
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><div class="modal-panel">
    <div class="modal-header"><h3 class="modal-title">${b ? t("investments.addTrade") : t("investments.confirmOpeningPositionLabel")} · ${esc(f.name)}</h3>
      <button class="btn btn-ghost" id="modal-close">${icons.close}</button></div>
    <form id="investment-form" class="form-grid">
      <div class="full error-box" tabindex="-1" role="alert" hidden></div>
      <div class="full plan-help" id="inv-balance"></div>
      <label class="form-field"><span class="form-label">${t("investments.action")}</span><select class="select" name="kind">
        ${kinds.map(k=>`<option value="${k}">${kindName(k)}</option>`).join("")}</select></label>
      <label class="form-field"><span class="form-label">${b ? t("investments.tradeDate") : t("investments.openingDate")}</span>
        <input class="input" name="trade_day" type="date" min="${b?.since || "1900-01-01"}" max="${today}" value="${today}" required></label>
      ${field("shares",b ? t("investments.unitsTraded") : t("investments.openingUnits"), b ? "" : decimal(f.shares_micros))}
      ${field("price",t("investments.pricePerUnitCny"))}${field("fee_yuan",t("investments.tradingFeeCny"),"0")}
      ${field("amount_yuan",t("investments.amountCny"))}${field("cash_yuan",t("investments.brokerageCashCny"),"0")}
      ${field("cost_yuan",t("investments.totalCostCny"),f.balance_cents ? "" : "0")}
      <label class="form-field"><span class="form-label">${t("investments.linkedCashAccount")}</span><select class="select" name="cash_id">
        <option value="">${t("investments.externalFunds")}</option>${banks.map(a => `<option value="${a.id}">${esc(a.name)} · ${amount(a.balance_cents)}</option>`).join("")}</select></label>
      <label class="form-field full"><span class="form-label">${t("investments.noteOptional")}</span><input class="input" name="note" maxlength="200"></label>
      <p class="full plan-help" id="inv-help"></p><output class="full plan-total" aria-live="polite"></output>
      <div class="full modal-footer"><button type="button" id="modal-cancel" class="btn btn-secondary">${t("dialog.cancel")}</button>
        <button type="submit" class="btn btn-primary">${b ? t("investments.saveTrade") : t("investments.confirmAndEnable")}</button></div>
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
    form.querySelector("#inv-balance").textContent = b ? `${t("investments.brokerageCash")} `+amount(b.cash)+` ${t("investments.holdings")} `+decimal(b.units)+` ${t("investments.costLabel")} `+amount(b.cost)
      : `${t("investments.accountTotal")} `+amount(f.balance_cents)+t("investments.includingBrokerageCashAndMarket");
    form.querySelector("#inv-help").textContent = !b ? t("investments.enterActualCostIfThere")
      : transfer ? t("investments.depositsAndWithdrawalsDoNot")
      : t("investments.useUpTo6Decimal");
    const out = form.querySelector("output");
    try {
      if (trade) {
        const gross = marketCents(fixed(get("shares").value),fixed(get("price").value,4));
        const fee = fixed(get("fee_yuan").value,2);
        out.textContent = `${t("investments.tradeAmount")} `+amount(gross)+` ${t("investments.cashChange")} `+amount((kind==="buy"?-gross:gross)-fee,true);
      } else if (!b) out.textContent = `${t("investments.openingMarketValue")} `+amount(f.balance_cents-fixed(get("cash_yuan").value,2));
      else if (kind==="manual") out.textContent = `${t("investments.estimatedFromCurrentHoldings")} `+amount(marketCents(b.units,fixed(get("price").value,4)));
      else out.textContent = `${t("investments.brokerageCashChange")} `+amount(fixed(get("amount_yuan").value,2)*(["fee","withdraw"].includes(kind)?-1:1),true);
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
      showToast(b ? t("investments.tradeSaved") : t("investments.openingPositionConfirmed"));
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
          err.textContent = t("investments.accountChangedCheckTheUpdated");
        }
      }
      err.focus();
    }
  });
}
