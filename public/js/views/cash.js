import { accountName } from "../modals/bills.js";
import { openStatements } from "../modals/statements.js";
import { sources } from "../statement.js";
import { apiFetch, newBusinessId } from "../api.js";
import { ledgerCents } from "../ledger.js";
import { escapeHtml as esc, EXPENSE_CATEGORY_LABELS, formatMoney } from "../format.js";
import { icons } from "../icons.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, modalRoot, closeModal, confirmDialog, showToast } from "../ui.js";

const names = { income: "收入", expense: "支出", repayment: "还款", transfer: "转账", refund: "退款", adjustment: "余额调整" };

export function cashRows({ cashTransactions = [], expenseRecords, fundAccounts, creditAccounts, statementBatches = [], statementRows = [] }) {
  const credits = new Map(creditAccounts.map(c => [c.id, accountName(c)]));
  const originals = new Map(cashTransactions.map(t => [t.transaction_id, t]));
  const batches = new Map(statementBatches.map(b => [b.batch_id, b]));
  const imported = new Map(statementRows.map(r => [r.transaction_id, r]));
  const funds = new Map(fundAccounts.map(f => [f.id, f.name]));
  // A linked daily expense is a projection for budgets and charts, not a
  // second item in the journal.
  const rows = expenseRecords.filter(r => !r.transaction_id).map(r => ({ ...r, kind: "expense" }));
  for (const tx of cashTransactions) {
    const account = [funds.get(tx.fund_id), funds.get(tx.to_fund_id), credits.get(tx.credit_id)].filter(Boolean).join(" → ");
    rows.push({ ...tx, expense_date: tx.posted_on, account, original: tx.original_day ? {posted_on:tx.original_day,note:tx.original_note} : originals.get(tx.original_id) });
  }
  for (const row of rows) {
    row.label = row.kind === "expense" ? EXPENSE_CATEGORY_LABELS[row.category] : names[row.kind];
    row.source = row.account || "仅统计";
    const entry = row.batch_id ? row : imported.get(row.transaction_id);
    if (entry) {
      row.batch = row.batch_source ? {source:row.batch_source} : batches.get(entry.batch_id);
      row.source += " · " + sources[row.batch.source] + "导入 · 批次 " + entry.batch_id.slice(-6) + " · 第 " + entry.line_no + " 行";
    }
    if (row.original) row.source += " · 原消费 " + row.original.posted_on + " " +
      (state.masked ? "" : row.original.note || EXPENSE_CATEGORY_LABELS[row.category]);
    if (row.refunded_cents) row.source += " · 已退 " + formatMoney(row.refunded_cents, { masked: state.masked });
    if (/^(lot|perk):/.test(row.transaction_id)) {
      const perk = row.transaction_id.startsWith("perk:");
      row.label = perk ? "权益返现" : row.observed_cents < row.before_cents ? "库存入库" : "库存售出";
      row.source += perk ? " · 从权益明细撤销" : " · 从库存批次撤销";
    } else if (row.transaction_id?.startsWith("inv:")) {
      row.label = row.observed_cents < row.before_cents ? "证券入金" : "证券出金";
      row.source += " · 从投资日历撤销";
    } else if (row.claim) row.source += (row.claim === "missing" ? " · 盘点补记" : " · 盘点调整") +
      (row.credit_id ? "欠款 " : "余额 ") + formatMoney(row.before_cents, { masked: state.masked }) + " → " +
      formatMoney(row.observed_cents, { masked: state.masked });
  }
  return rows.sort((a, b) => b.expense_date.localeCompare(a.expense_date) ||
    b.created_at.localeCompare(a.created_at));
}

export async function cashAction(type, tx) {
  if (type === "batch") return openStatements();
  if (type === "refund") return openRefund(tx);
  if (type === "bill") {
    state.billFilter = "payments";
    return appActions.navigate("bills");
  }
  if (type !== "reverse") return;
  if (/^(lot|perk):/.test(tx.transaction_id)) {
    const wool = tx.transaction_id.startsWith("perk:");
    Object.assign(state, wool ? {woolFilterDate:"",woolSearch:tx.item_key || "",woolQuickRange:"all",woolStatusFilter:"all",woolPage:1} :
      {stockpileSearch:"",stockFilter:"all",stockpilePage:1});
    if (!await appActions.navigate(wool ? "wool" : "stockpile")) return;
    const e = state.dashboard.itemEvents?.find(r => r.event_id === tx.transaction_id.split(":")[1]);
    if (e) {
      const rows = wool ? state.dashboard.woolRecords : state.dashboard.stockpileItems;
      const item = rows.find(r => r.item_key === e.item_key);
      if (item) {
        if (!wool) {
          state.stockpileSearch = item.item_key;
          await appActions.refreshDashboard();
        }
        document.querySelector(`[data-item="${item.id}"] [data-item-action="undo"]`)?.focus();
      }
    }
    showToast(wool ? "请从权益明细撤销兑现" : "请从批次最后一笔操作开始撤销");
    return;
  }
  if (tx.transaction_id?.startsWith("inv:")) {
    state.investmentDay = tx.posted_on;
    if (!await appActions.navigate("accounts")) return;
    const event = state.dashboard?.investmentEvents?.find(e=>e.event_id===tx.transaction_id.slice(4));
    const target = event && document.querySelector(`[data-invest="${event.fund_id}"]`);
    if (target) { target.dataset.jumpDay = tx.posted_on; target.click(); }
    showToast("请在投资日历从最后登记的操作开始撤销");
    return;
  }
  const fund = state.dashboard.fundAccounts.find(f => f.id === tx.fund_id);
  const target = state.dashboard.fundAccounts.find(f => f.id === tx.to_fund_id);
  const credit = state.dashboard.creditAccounts.find(c => c.id === tx.credit_id);
  const impact = {
    expense: "移除本笔消费，恢复预算。", income: "同步扣回收入。",
    transfer: "从转入账户原额转回，不计收支。", repayment: "退回现金并恢复欠款。",
    refund: "扣回已退金额，恢复对应消费。", adjustment: "按原差额反向调整，保留盘点证据。",
  }[tx.kind];
  if (!await confirmDialog({
    title: "撤销这笔" + names[tx.kind] + "？",
    message: tx.posted_on + " · " + formatMoney(tx.amount_cents, { masked: state.masked }) + " · " +
      (tx.account || "仅统计") + "。" + impact,
    confirmText: "确认撤销",
  })) return;
  try {
    await apiFetch("/api/transactions", { method: "DELETE", body: {
      transaction_id: tx.transaction_id, transaction_revision: tx.revision, fund_revision: fund?.revision,
      to_fund_revision: target?.revision, credit_revision: credit?.revision,
    } });
    showToast("已撤销，可在「已撤销」中查看");
    await appActions.refreshPage("expenses");
  } catch (err) {
    showToast(err.message, true);
    if (err.status === 409) await appActions.refreshDashboard();
  }

}

function openRefund(original) {
  const id = newBusinessId();
  const today = state.dashboard.today;
  const currency = cents => formatMoney(cents, { masked: state.masked });
  let remaining = original.amount_cents - original.refunded_cents;
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel plan-sheet">
    <div class="modal-header"><h3 class="modal-title">登记退款</h3>
      <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button></div>
    <form class="plan-form">
      <p class="plan-help">${esc(original.posted_on)} · ${esc(state.masked ? original.label : original.note || original.label)}
        · ${currency(original.amount_cents)} · ${esc(original.account || "仅统计")}</p>
      <div class="form-field"><label class="form-label">本次退款（元）</label>
        <input class="input num" name="amount" required placeholder="0.00" inputmode="decimal"></div>
      <p class="plan-help" aria-live="polite"></p>
      <div class="form-field"><label class="form-label">退款说明（选填）</label>
        <input class="input" name="note" placeholder="如退回部分商品"></div>
      <div class="plan-error" role="alert" tabindex="-1"></div>
      <button type="button" class="btn btn-secondary" id="check-refund" hidden>重新核对可退金额</button>
      <div class="modal-footer"><button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
        <button type="submit" class="btn btn-primary">确认退款</button></div>
    </form></section></div>`;
  bindModalDismiss();
  const form = modalRoot.querySelector("form"), fields = form.elements;
  const error = form.querySelector(".plan-error"), reload = form.querySelector("#check-refund");
  let dashboard = state.dashboard;
  const fund = () => dashboard.fundAccounts.find(f => f.id === original.fund_id);
  const credit = () => dashboard.creditAccounts.find(c => c.id === original.credit_id);
  function preview() {
    const amount = ledgerCents(fields.amount.value) || 0;
    const c = credit();
    if (amount > remaining) {
      form.querySelector("[aria-live]").textContent = "还可退 " + currency(remaining) + "。本次金额超过可退金额。";
      return;
    }
    const after = c && c.current_debt_cents - c.surplus_cents - amount;
    const impact = c ? (after < 0 ? "退后溢缴款 " + currency(-after) : "退后欠款 " + currency(after))
      : fund() ? "退后余额 " + currency(fund().balance_cents + amount) : "仅统计，余额不变";
    form.querySelector("[aria-live]").textContent = "还可退 " + currency(remaining) + "。" + impact +
      "。按今天冲减本月消费，不计收入。" + (original.bill_payment_id ? "原账单仍保留付款记录。" : "");
  }
  reload.onclick = async () => {
    if (!await appActions.refreshPage("expenses")) return;
    dashboard = state.dashboard;
    let current;
    try {
      current = await apiFetch("/api/transactions?id="+encodeURIComponent(original.transaction_id));
    } catch (err) {
      if (err.status !== 404) { error.textContent=err.message; return; }
    }
    if (!current || current.reversed_on) {
      error.textContent = "原消费已撤销或不存在";
      form.querySelector("[type=submit]").disabled = true;
      return;
    }
    original = current;
    remaining = original.amount_cents - original.refunded_cents;
    error.textContent = "已更新，请核对金额后再次确认。";
    reload.hidden = true;
    preview();
  };
  form.oninput = preview;
  preview();
  fields.amount.focus();
  bindSafeSubmit(form, async () => {
    try {
      const value = fields.amount.value.trim();
      const amount = ledgerCents(value);
      if (!amount || amount > remaining) throw new Error("请填写大于 0 且不超过可退金额的数值");
      await apiFetch("/api/transactions", { method: "POST", body: {
        transaction_id: id, kind: "refund", original_id: original.transaction_id, original_revision: original.revision,
        amount_yuan: value, posted_on: today, note: fields.note.value.trim(),
        credit_revision: credit()?.revision, fund_revision: fund()?.revision,
      } });
      closeModal(true);
      // Keep the original purchase in view, including for cross-month refunds.
      showToast("退款已登记，按今天的日期冲减消费");
      await appActions.refreshPage("expenses");
    } catch (err) {
      error.textContent = err.message;
      error.focus();
      reload.hidden = err.status !== 409;
    }
  });
}
