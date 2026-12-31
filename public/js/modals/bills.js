import { t } from "../i18n.js";
import { amountError, ledgerCents } from "../ledger.js";
import { apiFetch, newBusinessId } from "../api.js";
import { renderSync, submitEntry } from "../sync.js";
import { glyph } from "../art.js";
import { centsToInputYuan, escapeHtml as esc, formatMoney } from "../format.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeClick, bindSafeSubmit, closeModal, confirmDialog, modalRoot, showToast } from "../ui.js";

export const planLabels = {
  get credit() { return t("planlabels.credit"); },
  get fixed() { return t("planlabels.fixed"); },
  get income() { return t("planlabels.income"); }
};
export const accountName = a => [...new Set([a.bank_or_platform, a.card_alias].filter(Boolean))].join(" · ");
const money = cents => formatMoney(cents, { masked: state.masked });
const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? "selected" : ""}>${esc(label)}</option>`;
const field = (label, input, attrs = "") => `<div class="form-field" ${attrs}><label class="form-label">${label}</label>${input}</div>`;
const amount = (name, cents) => `<input class="input num" inputmode="decimal" required name="${name}" placeholder="0.00"
  value="${cents == null ? "" : centsToInputYuan(cents)}">`;

function showForm(title, html, submit, handle, extra = "", allowDraft = false) {
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel plan-sheet">
    <div class="modal-header"><h3 class="modal-title">${esc(title)}</h3>
      <button class="tool" type="button" id="modal-close">${glyph("close")}</button></div>
    <form class="plan-form">${html}
      <div class="plan-error" role="alert" tabindex="-1"></div>
      <div class="modal-footer">${extra}<button class="btn btn-secondary" type="button" id="modal-cancel">${t("dialog.cancel")}</button>
        <button class="btn btn-primary" type="submit">${submit}</button></div>
      ${allowDraft ? `<div class="draft-choice"><small data-sync-note></small><button class="btn btn-secondary" type="submit" id="save-payment-draft">${t("entry.saveDraft")}</button></div>` : ""}
    </form></section></div>`;
  bindModalDismiss();
  const form = modalRoot.querySelector("form");
  bindSafeSubmit(form, async event => {
    const error = form.querySelector(".plan-error");
    error.textContent = "";
    for (const input of form.querySelectorAll('input[name$="_yuan"]:enabled')) {
      const allowZero = input.name !== "amount_yuan";
      if (ledgerCents(input.value, allowZero) !== null) continue;
      error.textContent = amountError(allowZero);
      error.id = "plan-amount-error";
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", error.id);
      input.addEventListener("input", () => {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
        error.textContent = "";
      }, { once: true });
      input.focus();
      return;
    }
    try {
      const result = await handle(Object.fromEntries(new FormData(form)),event.submitter?.id === "save-payment-draft");
      if (!result) return;
      if (!form.isConnected) return;
      closeModal(true);
      showToast(result.draft || result);
      if (!result.draft) await appActions.refreshDashboard();
    } catch (err) {
      error.textContent = err.message;
      error.focus();
    }
  });
  return form;
}

export function openReserve() {
  const form = showForm(t("bills.emergencyFund"), `
    ${field(t("forms.cashToReserveCny"), amount("reserve_yuan", state.dashboard.forecast.reserveCents))}
    <p class="plan-help">${t("forms.theReserveRemainsAnAsset")}</p>`,
    t("forms.saveReserve"), async body => {
      await apiFetch("/api/settings", { method: "PATCH", body });
      return t("forms.emergencyReserveUpdated");
    });
  form.elements.reserve_yuan.select();
}

export function openPlan(plan = null, creditId = null) {
  const { today, creditAccounts, billPlans, billPayments } = state.dashboard;
  const credits = billPlans.filter(p => p.kind === "credit");
  const id = plan?.plan_id || newBusinessId();
  const credit = creditAccounts.find(a => a.id === (creditId || plan?.credit_id)) || creditAccounts[0];
  const kind = plan?.kind || (credit ? "credit" : "fixed");
  const payments = billPayments.filter(p => p.plan_id === id);
  const active = payments.some(p => !p.reversed_on);
  const rule = plan?.rule_id && state.dashboard.recurringRules.find(r => r.rule_id === plan.rule_id);
  const canRemove = plan && !payments.length && !(rule && (plan.covered_by || billPlans.some(p => p.covered_by === id)));
  const locked = plan ? "disabled" : "";
  const form = showForm(rule ? t("forms.adjustThisOccurrence") : plan ? t("forms.editPlan") : t("bills.addPlan"), `
    ${rule ? `<p class="plan-help">${t("forms.onlyChange")} ` + plan.cycle_month + ` ${t("forms.forFutureMonthsEditThe")}</p>` : ""}
    ${field(t("forms.planType"), `<select class="select" name="kind" ${locked}>${Object.entries(planLabels).map(([key, label]) => option(key, label, key === kind)).join("")}</select>`)}
    ${field(t("forms.creditAccount"), `<select class="select" name="credit_id" required ${locked}>
      ${creditAccounts.map(a => option(a.id, accountName(a) + ` ${t("entry.debt")} ` + money(a.current_debt_cents), a.id === credit?.id)).join("")}
      </select>${credit ? "" : `<span class="form-hint">${t("forms.addACreditAccountUnder")}</span>`}`, 'data-for="credit"')}
    ${field(t("forms.description"), `<input name="title" class="input" maxlength="60" required placeholder="${t("forms.eGRentOrSalary")}"
      value="${esc(plan?.title || (credit ? accountName(credit).slice(0, 60) : ""))}">`)}
    <div class="plan-fields">
      ${field(t("forms.statementDateOptional"), `<input type="date" name="statement_date" class="input" value="${esc(plan?.statement_date)}">`, 'data-for="credit"')}
      ${field(`<span id="due-label">${t("forms.dueDate")}</span>`, `<input type="date" class="input" name="due_date" required value="${plan?.due_date || today}">`)}
    </div>
    <div class="plan-fields">
      ${field(`<span id="amount-label">${t("forms.amountDueCny")}</span>`, amount("amount_yuan", plan?.amount_cents))}
      ${field(`<span id="paid-label">${t("forms.repaidCny")}</span>`, amount("paid_yuan", plan?.paid_cents ?? 0))}
    </div>
    ${field(t("forms.includedInACreditBill"), `<select class="select" name="covered_by" ${active ? "disabled" : ""}>
      <option value="">${t("forms.reserveCashSeparately")}</option>
      ${credits.map(p => option(p.plan_id, p.due_date + " · " + p.title + " " + money(p.amount_cents), p.plan_id === plan?.covered_by)).join("")}
      </select>`, 'data-for="fixed"')}
    <p class="plan-help" id="plan-hint"></p>`,
    t("forms.savePlan"), async values => {
      const body = { ...values, plan_id: id };
      if (plan) Object.assign(body, { revision: plan.revision, kind: plan.kind, credit_id: plan.credit_id });
      await apiFetch("/api/bills", { method: plan ? "PUT" : "POST", body });
      state.billFilter = body.covered_by || (ledgerCents(body.paid_yuan, true) >= ledgerCents(body.amount_yuan)) ? "closed" : "open";
      return t("forms.planSaved");
    }, canRemove ? `<button type="button" class="btn btn-danger-ghost" id="delete-plan">${rule ? t("forms.skipThisOccurrence") : t("accounts.delete")}</button>` : "");
  const fields = form.elements;
  const update = () => {
    const type = fields.kind.value;
    form.querySelectorAll("[data-for]").forEach(group => {
      group.hidden = group.dataset.for !== type;
      group.querySelector("input,select").disabled = group.hidden || (group.dataset.for === "credit"
        ? Boolean(plan && group.querySelector("select")) : active);
    });
    const covered = type === "fixed" && !!fields.covered_by.value;
    fields.paid_yuan.readOnly = active || covered || !!rule;
    if (covered) fields.paid_yuan.value = "0";
    const labels = { credit: [t("forms.dueDate"), t("forms.amountDue"), t("forms.repaid")], fixed: [t("forms.paymentDate"), t("forms.payable"), t("forms.paid")], income: [t("forms.expectedDate"), t("forms.receivable"), t("forms.received")] }[type];
    form.querySelector("#due-label").textContent = labels[0];
    form.querySelector("#amount-label").textContent = labels[1] + t("forms.cny");
    form.querySelector("#paid-label").textContent = labels[2] + t("forms.cny");
    form.querySelector("#plan-hint").textContent = covered ? t("forms.includedInACreditBillLabel")
      : active ? t("forms.paymentsHaveBeenRecordedTo")
      : rule ? t("forms.recurringPlansDoNotPost")
      : (type === "income" ? t("forms.expectedIncomeIsExcludedFrom") : "") +
        t("forms.onlyEnterSettledAmountsAlready");
  };
  const rename = () => {
    const selected = creditAccounts.find(a => a.id === Number(fields.credit_id.value));
    if (fields.kind.value === "credit" && selected) fields.title.value = accountName(selected).slice(0,60);
    else if (creditAccounts.some(a => fields.title.value === accountName(a).slice(0,60))) fields.title.value = "";
    update();
  };
  fields.kind.onchange = fields.credit_id.onchange = rename;
  fields.covered_by.onchange = update;
  update();
  bindSafeClick(form.querySelector("#delete-plan"), async () => {
    if (!await confirmDialog(rule ? { title: t("forms.skipThisOccurrenceLabel"), message: plan.title + " · " + plan.due_date +
      ` ${t("forms.remindersAndReservesWillBe")}`, confirmText: t("forms.skip") }
      : { title: t("forms.deleteThisPlan"), message: plan.title + ` ${t("forms.thisRemovesThePlanAnd")}` })) return;
    try {
      if (rule) await apiFetch("/api/recurring", { method: "PATCH", body: {
        rule_id: rule.rule_id, revision: rule.revision, cycle_month: plan.cycle_month, plan_id: id, plan_revision: plan.revision,
      } });
      else await apiFetch("/api/bills", { method: "DELETE", body: { plan_id: id, revision: plan.revision } });
      closeModal(true);
      showToast(rule ? t("forms.occurrenceSkipped") : t("forms.planDeleted"));
      await appActions.refreshDashboard();
    } catch (err) { showToast(err.message, true); }
  });
  (plan || creditId ? fields.amount_yuan : fields.kind).focus();
}

export function openPayment(plan) {
  const snapshot = state.dashboard;
  const { fundAccounts, creditAccounts } = state.dashboard;
  const funds = fundAccounts.filter(f => !["fund", "stock"].includes(f.category));
  const credit = creditAccounts.find(c => c.id === plan.credit_id);
  const income = plan.kind === "income";
  const paymentId = newBusinessId();
  const [heading, label, confirm] = income
    ? [t("forms.recordReceipt"), t("forms.receiptAmount"), t("forms.confirmFunds")]
    : credit ? [t("forms.recordRepayment"), t("forms.repaymentAmount"), t("forms.confirmRepayment")]
    : [t("forms.recordPayment"), t("forms.paymentAmount"), t("forms.confirmPayment")];
  const form = showForm(heading, `
    <div class="plan-total"><b>${esc(plan.title)}</b><span>${t("forms.pending")}${income ? t("forms.receipt") : credit ? t("forms.repayment") : t("forms.payment")} ${money(plan.amount_cents - plan.paid_cents)}</span></div>
    ${field(label, amount("amount_yuan", plan.amount_cents - plan.paid_cents))}
    ${field(t("forms.balanceHandling"), `<select name="mode" class="select" required>
      <option value="">${t("forms.chooseAnAction")}</option><option value="counted">${income ? t("forms.countedReceipt") : credit ? t("forms.countedRepayment") : t("forms.countedPayment")}</option>
      <option value="account">${income ? t("forms.creditTheReceivingAccount") : t("forms.debitACashAccountNow")}</option></select>`)}
    ${field(income ? t("forms.receivingAccount") : t("forms.payFrom"), `<select name="fund_id" required class="select">
      ${funds.map(f => option(f.id, f.name + " · " + money(f.balance_cents))).join("")}</select>`, 'id="payment-fund"')}
    ${income ? `<label class="cash-large"><input type="checkbox" name="received" required>${t("forms.iCheckedThePaymentAnd")}</label>` : ""}
    <p class="plan-help" aria-live="polite"></p>`,
    confirm, async (values, saveOnly) => {
      const fund = funds.find(a => a.id === Number(values.fund_id));
      const draft = await submitEntry("/api/bill-payments", {
        ...values, received: values.received === "on", payment_id: paymentId, plan_id: plan.plan_id, revision: plan.revision,
        fund_revision: fund?.revision, credit_revision: credit?.revision,
      }, snapshot, saveOnly);
      if (draft) return { draft };
      return income ? t("forms.receiptRecorded") : credit ? t("forms.repaymentRecorded") : t("forms.paymentRecorded");
    }, "", true);
  function preview() {
    const { mode, fund_id, amount_yuan } = form.elements;
    const linked = mode.value === "account";
    form.querySelector("#payment-fund").hidden = fund_id.disabled = !linked;
    const fund = funds.find(a => a.id === Number(fund_id.value));
    const delta = ledgerCents(amount_yuan.value);
    const copy = income ? t("forms.confirmOnlyAfterReceivingThe") : credit ? t("forms.thisReducesTheCreditBalance") : t("forms.thisAddsOneExpenseUnder");
    form.querySelector(".plan-help").textContent = !mode.value ? t("forms.checkWhetherYourBalanceAlready")
      : !linked ? t("forms.onlyPlanProgressChangesCash")
      : !fund ? t("forms.addACashAccountFirst") : copy + (delta == null ? "" : `${t("forms.balanceAfterPayment")} ` + money(fund.balance_cents + (income ? delta : -delta)));
  }
  form.oninput = form.onchange = preview;
  renderSync();
  preview();
  form.elements.amount_yuan.select();
}

export async function reversePayment(plan, payment) {
  const fund = state.dashboard.fundAccounts.find(f => f.id === payment.fund_id);
  const credit = state.dashboard.creditAccounts.find(c => c.id === plan.credit_id);
  const effects = !fund ? t("forms.onlyPlanProgressWillBe") : plan.kind === "credit" ? t("forms.returnTheCashAndRestore")
    : plan.kind === "income" ? t("forms.deductThisIncomeFromThe") : t("forms.returnTheCashAndRemove");
  if (!await confirmDialog({ title: t("forms.reverseThisPayment"), message: plan.title + " · " + money(payment.amount_cents) + t("common.period") + effects,
    confirmText: t("investments.confirmReversal") })) return;
  try {
    await apiFetch("/api/bill-payments", { method: "DELETE", body: {
      plan_id: plan.plan_id, payment_id: payment.payment_id, revision: plan.revision,
      fund_revision: fund?.revision, credit_revision: credit?.revision,
    } });
    showToast(t("forms.paymentReversed"));
    await appActions.refreshDashboard();
  } catch (err) { showToast(err.message, true); }
}

export function openRecurring(rule = null) {
  const { today, creditAccounts } = state.dashboard;
  const defaults = { fixed: t("forms.rent"), income: t("forms.salary"), credit: t("cash.repayment") };
  const kind = rule?.kind || "fixed";
  const id = rule?.rule_id || newBusinessId();
  const locked = rule ? "disabled" : "";
  const number = (name, value, min = 1, max = 31) =>
    `<input class="input num" type="number" inputmode="numeric" required name="${name}" min="${min}" max="${max}" value="${value}">`;
  const form = showForm(rule ? t("forms.editMonthlyPlan") : t("forms.newMonthlyPlan"), `
    ${field(t("forms.recurrenceType"), `<select class="select" name="kind" ${locked}>
      ${Object.entries(defaults).map(([key, label]) => option(key, label + " · " + planLabels[key], key === kind)).join("")}
      </select>`)}
    ${field(t("forms.creditAccount"), `<select class="select" name="credit_id" required>
      ${creditAccounts.map(a => option(a.id, accountName(a), rule?.credit_id === a.id)).join("")}</select>
      ${creditAccounts.length ? "" : `<span class="form-hint">${t("forms.addACreditAccountFirst")}</span>`}`, 'id="rule-card"')}
    <div class="plan-fields">
      ${field(t("forms.description"), `<input class="input" name="title" required maxlength="60" value="${esc(rule?.title ?? defaults[kind])}">`)}
      ${field(t("forms.amountPerOccurrenceCny"), amount("amount_yuan", rule?.amount_cents))}
    </div>
    <div class="plan-fields">
      ${field(t("forms.firstMonth"), `<input class="input" type="month" name="first_month" min="1900-01" max="9998-12" required ${locked} value="${rule?.first_month || today.slice(0,7)}">`)}
      ${field(t("forms.endDateInclusiveOptional"), `<input type="date" name="end_date" class="input" value="${rule?.end_date || ""}">`)}
    </div>
    <div class="plan-fields">
      ${field(t("forms.monthlyStatementDay"), number("statement_day", rule?.statement_day ?? 20), 'id="rule-statement"')}
      ${field('<span id="rule-day"></span>', number("due_day", rule?.due_day ?? Number(today.slice(-2))))}
      ${field(t("forms.reminderLeadTimeDays"), number("remind_days", rule?.remind_days ?? 3, 0, 29))}
    </div>
    <p class="plan-help" id="rule-hint" aria-live="polite"></p>
    ${rule ? `<p class="form-hint">${t("forms.updatesOpenPlansFromToday")}</p>` : ""}`,
    rule ? t("forms.saveChanges") : t("forms.createSchedule"), async values => {
      const type = rule?.kind || values.kind;
      const credit = type === "credit";
      await apiFetch("/api/recurring", { method: rule ? "PUT" : "POST", body: {
        ...values, rule_id: id, revision: rule?.revision, kind: type, first_month: rule?.first_month || values.first_month,
        due_day: Number(values.due_day), remind_days: Number(values.remind_days),
        credit_id: credit ? rule?.credit_id ?? Number(values.credit_id) : null,
        statement_day: credit ? Number(values.statement_day) : null,
      } });
      state.billFilter = "open";
      return rule ? t("forms.scheduleUpdated") : t("forms.scheduleCreatedRecordEachPayment");
    }, rule ? `<button type="button" class="btn btn-danger-ghost" id="stop-rule">${t("forms.stopSchedule")}</button>` : "");
  const fields = form.elements;
  function update() {
    const type = fields.kind.value;
    const card = type === "credit";
    form.querySelector("#rule-card").hidden = form.querySelector("#rule-statement").hidden = !card;
    fields.credit_id.disabled = !card || !!rule;
    fields.statement_day.disabled = !card;
    form.querySelector("#rule-day").textContent = { fixed: t("forms.monthlyPaymentDay"), income: t("forms.monthlyReceiptDay"), credit: t("forms.monthlyRepaymentDay") }[type];
    form.querySelector("#rule-hint").textContent = t("forms.enter31ForMonthEnd") +
      (card ? t("forms.ifTheStatementDayIs")
        : type === "income" ? t("forms.confirmSalaryAfterReceiptExpected") : t("forms.cashIsReservedOnlyRecord"));
  }
  fields.kind.onchange = () => {
    if (Object.values(defaults).includes(fields.title.value)) fields.title.value = defaults[fields.kind.value];
    update();
  };
  update();
  bindSafeClick(form.querySelector("#stop-rule"), async () => {
    if (!await confirmDialog({ title: t("forms.stopThisMonthlyPlan"), message: rule.title +
      ` ${t("forms.noNewPlansWillBe")}`, confirmText: t("forms.stop") })) return;
    try {
      await apiFetch("/api/recurring", { method: "DELETE", body: { rule_id: id, revision: rule.revision } });
      closeModal(true);
      showToast(t("forms.scheduleStopped"));
      await appActions.refreshDashboard();
    } catch (err) { showToast(err.message, true); }
  });
  (rule ? fields.amount_yuan : fields.kind).focus();
}
