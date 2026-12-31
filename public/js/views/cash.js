import { t } from "../i18n.js";
import { accountName } from "../modals/bills.js";
import { openStatements } from "../modals/statements.js";
import { sources } from "../statement.js";
import { apiFetch, newBusinessId } from "../api.js";
import { ledgerCents } from "../ledger.js";
import { escapeHtml as esc, EXPENSE_CATEGORY_LABELS, formatMoney } from "../format.js";
import { icons } from "../icons.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, modalRoot, closeModal, confirmDialog, showToast } from "../ui.js";

const names = { get income() { return t("cash.income"); }, get expense() { return t("expenses.spending"); }, get repayment() { return t("bills.repay"); }, get transfer() { return t("cash.transferLabel"); }, get refund() { return t("cash.refund"); }, get adjustment() { return t("cash.adjustment"); } };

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
    row.source = row.account || t("review.stats");
    const entry = row.batch_id ? row : imported.get(row.transaction_id);
    if (entry) {
      row.batch = row.batch_source ? {source:row.batch_source} : batches.get(entry.batch_id);
      row.source += " · " + sources[row.batch.source] + `${t("cash.importBatch")} ` + entry.batch_id.slice(-6) + ` ${t("cash.row")} ` + entry.line_no + ` ${t("cash.line")}`;
    }
    if (row.original) row.source += ` ${t("cash.originalExpense")} ` + row.original.posted_on + " " +
      (state.masked ? "" : row.original.note || EXPENSE_CATEGORY_LABELS[row.category]);
    if (row.refunded_cents) row.source += ` ${t("cash.refunded")} ` + formatMoney(row.refunded_cents, { masked: state.masked });
    if (/^(lot|perk):/.test(row.transaction_id)) {
      const perk = row.transaction_id.startsWith("perk:");
      row.label = perk ? t("cash.rewardCashback") : row.observed_cents < row.before_cents ? t("cash.inventoryReceipt") : t("cash.inventorySale");
      row.source += perk ? ` ${t("cash.undoUnderRewards")}` : ` ${t("cash.undoInInventory")}`;
    } else if (row.transaction_id?.startsWith("inv:")) {
      row.label = row.observed_cents < row.before_cents ? t("cash.brokerageDeposit") : t("cash.brokerageWithdrawal");
      row.source += ` ${t("cash.undoInReturnsCalendar")}`;
    } else if (row.claim) row.source += (row.claim === "missing" ? ` ${t("cash.reconciliationEntry")}` : ` ${t("cash.balanceAdjustment")}`) +
      (row.credit_id ? `${t("accounts.debt")} ` : `${t("accounts.balance")} `) + formatMoney(row.before_cents, { masked: state.masked }) + " → " +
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
    showToast(wool ? t("cash.undoTheRedemptionInReward") : t("cash.undoTheLatestBatchAction"));
    return;
  }
  if (tx.transaction_id?.startsWith("inv:")) {
    state.investmentDay = tx.posted_on;
    if (!await appActions.navigate("accounts")) return;
    const event = state.dashboard?.investmentEvents?.find(e=>e.event_id===tx.transaction_id.slice(4));
    const target = event && document.querySelector(`[data-invest="${event.fund_id}"]`);
    if (target) { target.dataset.jumpDay = tx.posted_on; target.click(); }
    showToast(t("cash.undoTheMostRecentEntry"));
    return;
  }
  const fund = state.dashboard.fundAccounts.find(f => f.id === tx.fund_id);
  const target = state.dashboard.fundAccounts.find(f => f.id === tx.to_fund_id);
  const credit = state.dashboard.creditAccounts.find(c => c.id === tx.credit_id);
  const impact = {
    expense: t("cash.thisRemovesTheExpenseAnd"), income: t("cash.thisDeductsTheIncomeFrom"),
    transfer: t("cash.thisTransfersTheAmountBack"), repayment: t("cash.thisReturnsTheCashAnd"),
    refund: t("cash.thisDeductsTheRefundAnd"), adjustment: t("cash.thisReversesTheDifferenceAnd"),
  }[tx.kind];
  if (!await confirmDialog({
    title: t("cash.undoEntry",{action:names[tx.kind]}),
    message: tx.posted_on + " · " + formatMoney(tx.amount_cents, { masked: state.masked }) + " · " +
      (tx.account || t("review.stats")) + t("common.period") + impact,
    confirmText: t("investments.confirmReversal"),
  })) return;
  try {
    await apiFetch("/api/transactions", { method: "DELETE", body: {
      transaction_id: tx.transaction_id, transaction_revision: tx.revision, fund_revision: fund?.revision,
      to_fund_revision: target?.revision, credit_revision: credit?.revision,
    } });
    showToast(t("cash.seeTheEntryUnderReversed"));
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
    <div class="modal-header"><h3 class="modal-title">${t("cash.recordRefund")}</h3>
      <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button></div>
    <form class="plan-form">
      <p class="plan-help">${esc(original.posted_on)} · ${esc(state.masked ? original.label : original.note || original.label)}
        · ${currency(original.amount_cents)} · ${esc(original.account || t("review.stats"))}</p>
      <div class="form-field"><label class="form-label">${t("cash.refundCny")}</label>
        <input class="input num" name="amount" required placeholder="0.00" inputmode="decimal"></div>
      <p class="plan-help" aria-live="polite"></p>
      <div class="form-field"><label class="form-label">${t("cash.refundNoteOptional")}</label>
        <input class="input" name="note" placeholder="${t("cash.eGPartialReturn")}"></div>
      <div class="plan-error" role="alert" tabindex="-1"></div>
      <button type="button" class="btn btn-secondary" id="check-refund" hidden>${t("cash.checkRefundableAmount")}</button>
      <div class="modal-footer"><button type="button" class="btn btn-secondary" id="modal-cancel">${t("dialog.cancel")}</button>
        <button type="submit" class="btn btn-primary">${t("cash.confirmRefund")}</button></div>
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
      form.querySelector("[aria-live]").textContent = `${t("cash.refundable")} ` + currency(remaining) + t("cash.amountExceedsTheRefundableBalance");
      return;
    }
    const after = c && c.current_debt_cents - c.surplus_cents - amount;
    const impact = c ? (after < 0 ? `${t("cash.overpaymentAfterRefund")} ` + currency(-after) : `${t("cash.debtAfterRefund")} ` + currency(after))
      : fund() ? `${t("cash.balanceAfterRefund")} ` + currency(fund().balance_cents + amount) : t("cash.statisticsOnlyBalanceUnchanged");
    form.querySelector("[aria-live]").textContent = `${t("cash.refundable")} ` + currency(remaining) + t("common.period") + impact +
      t("cash.theRefundReducesSpendingThis") + (original.bill_payment_id ? t("cash.theOriginalBillKeepsIts") : "");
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
      error.textContent = t("cash.originalExpenseReversedOrMissing");
      form.querySelector("[type=submit]").disabled = true;
      return;
    }
    original = current;
    remaining = original.amount_cents - original.refunded_cents;
    error.textContent = t("cash.updatedCheckTheAmountAnd");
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
      if (!amount || amount > remaining) throw new Error(t("cash.enterAPositiveAmountUp"));
      await apiFetch("/api/transactions", { method: "POST", body: {
        transaction_id: id, kind: "refund", original_id: original.transaction_id, original_revision: original.revision,
        amount_yuan: value, posted_on: today, note: fields.note.value.trim(),
        credit_revision: credit()?.revision, fund_revision: fund()?.revision,
      } });
      closeModal(true);
      // Keep the original purchase in view, including for cross-month refunds.
      showToast(t("cash.refundRecordedAgainstSpendingToday"));
      await appActions.refreshPage("expenses");
    } catch (err) {
      error.textContent = err.message;
      error.focus();
      reload.hidden = err.status !== 409;
    }
  });
}
