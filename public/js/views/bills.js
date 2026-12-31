import { t, currentLanguage } from "../i18n.js";
import { contours, glyph } from "../art.js";
import { escapeHtml as esc, formatMoney } from "../format.js";
import { accountName, openPayment, openPlan, openRecurring, openReserve, planLabels, reversePayment } from "../modals/bills.js";
import { openBudgetModal } from "../modals/records.js";
import { state } from "../state.js";
import { bindSafeClick } from "../ui.js";

const money = cents => formatMoney(cents, { masked: state.masked });
const open = p => !p.covered_by && p.amount_cents > p.paid_cents;
const dateBadge = (date, late = false) => `<time class="date-stamp ${late ? "late" : ""}" datetime="${date}">
  <small>${currentLanguage() === "en" ? new Date(date + "T00:00:00Z").toLocaleString("en", { month:"short", timeZone:"UTC" }) : Number(date.slice(5,7)) + t("bills.month")}</small><b>${date.slice(8)}</b></time>`;

function calendar(plans, month, day, today) {
  const first = new Date(month + "-01T00:00:00Z");
  const length = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth()+1, 0)).getUTCDate();
  const dates = new Map();
  for (const plan of plans) {
    if (!plan.covered_by) dates.set(plan.due_date, (dates.get(plan.due_date) || 0) + 1);
  }
  return `<div class="month-tools"><input type="month" id="plan-month" aria-label="${t("bills.viewPlanMonth")}" class="input" value="${month}">
    <button type="button" class="text-action" data-date="" aria-pressed="${!day}">${t("bills.allDates")}</button></div>
    <div class="plan-calendar">
      ${t("bills.weekdays").split(" ").map(x => `<span>${x}</span>`).join("")}
      ${"<i></i>".repeat((first.getUTCDay()+6)%7)}
      ${Array.from({length}, (_,i) => {
        const d = month + "-" + String(i+1).padStart(2,"0");
        const count = dates.get(d);
        return `<button type="button" class="${d===today?"is-today":""}" data-date="${d}" aria-pressed="${day===d}"
          aria-label="${t("bills.datePlans",{date:d,count:count || 0})}" ${count ? "" : "disabled"}>${i+1}${count?`<small>${count}</small>`:""}</button>`;
      }).join("")}
    </div>`;
}

function cashCard({ metrics: m, forecast: f, today }) {
  const items = [
    [t("bills.cashBalance"), m.cashBalanceCents], [f.estimatedCreditCents ? t("overview.creditReserve") : t("bills.creditDue"), -f.creditCents], [t("bills.fixedExpenses"), -f.fixedCents],
    ...(f.unconfirmedCents ? [[t("bills.pendingReview"), -f.unconfirmedCents]] : []), [t("bills.emergencyFund"), -f.reserveCents],
  ];
  const budget = m.monthlyBudgetCents;
  const over = m.budgetRemainingCents < 0;
  const pct = budget ? Math.round(100*m.expenseMonthTotalCents/budget) : 0;
  return `<section class="plan-summary">
    <div class="cash-card">${contours}
      <div class="cash-title"><h2>${f.availableCents<0?t("overview.cashShortfall"):t("overview.availableCash")}</h2>
      <button type="button" id="set-reserve">${glyph("sliders")}${t("bills.emergencyFund")}</button></div>
      <strong class="num">${money(Math.abs(f.availableCents))}</strong>
      <p>${today.slice(5).replace("-", "/")} ${t("review.to")} ${f.end.slice(5).replace("-", "/")} ${t("bills.includesOverdueBillsExpectedIncome")} ${money(f.expectedCents)} ${t("bills.excluded")}</p>
      ${f.estimatedCreditCents ? `<p>${t("bills.includesAnEstimatedCreditReserve")} ${money(f.estimatedCreditCents)}${t("bills.checkTheAmountOnceBilled")}</p>` : ""}
      <dl>${items.map(([k,v]) => `<div><dt>${k}</dt><dd class="num">${money(v)}</dd></div>`).join("")}</dl>
    </div>
    <div class="card plan-budget">
      <div class="panel-top"><h2>${t("overview.monthlyBudget")}</h2><button type="button" class="text-action" id="plan-budget">${budget?t("overview.editBudget"):t("overview.setBudget")} ${glyph("arrow")}</button></div>
      <strong class="num ${over?"text-loss":""}">${budget ? (over ? `${t("expenses.overBy")} ` : `${t("overview.remaining")} `) + money(Math.abs(m.budgetRemainingCents)) : t("bills.noLimit")}</strong>
      <div class="budget-line"><span style="width:${state.masked?0:Math.max(0,Math.min(100,pct))}%;background:var(--${pct>=85?"loss":"accent"})"></span></div>
      <div class="plan-budget-note"><span>${t("bills.netSpending")} ${money(m.expenseMonthTotalCents)}</span><span>${budget ? `${t("review.total")} ` + money(budget) : today.slice(0,7)}</span></div>
      <p>${t("bills.savedMonthlySpendingCountsToward")}</p>
    </div>
  </section>`;
}

function recurringList({ recurringRules, billCycles, today }, creditMap) {
  const rules = recurringRules.filter(r => !r.stopped_on);
  if (!rules.length) return "";
  return `<details class="card rule-list"><summary>${t("bills.recurringPlans")} ${rules.length}</summary>
    ${rules.map(rule => {
      const skips = billCycles.filter(c => c.rule_id === rule.rule_id && !c.plan_id).map(c => c.cycle_month);
      const when = rule.due_day === 31 ? t("bills.monthEnd") : t("bills.monthDay", {day:rule.due_day});
      const card = rule.credit_id ? accountName(creditMap.get(rule.credit_id)) + " · " + t("bills.billedOn",{day:rule.statement_day}) : "";
      const end = rule.end_date ? (rule.end_date < today ? `${t("bills.ended")} ` : `${t("review.to")} `) + rule.end_date : t("bills.ongoing");
      return `<button type="button" class="rule-line" data-edit-rule="${rule.rule_id}">
        <span><b>${esc(rule.title)}</b><small>${esc(card)}${when} · ${rule.remind_days ? t("bills.lead",{days:rule.remind_days}) : t("bills.sameDay")} · ${end}</small>
        ${skips.length ? `<small>${t("bills.skipped")} ${skips.join(t("common.separator"))}</small>` : ""}</span>
        <strong class="num">${money(rule.amount_cents)}</strong>${glyph("edit")}</button>`;
    }).join("")}</details>`;
}

export function renderBillsTab(container, selected = {}) {
  const { today, forecast: f, creditAccounts, fundAccounts, billPlans: plans, billPayments: payments } = state.dashboard;
  const creditMap = new Map(creditAccounts.map(a => [a.id, a]));
  const byId = new Map(plans.map(p => [p.plan_id, p]));
  const warnings = f.checks.filter(c => c.reason !== "unbilled");
  const gaps = f.checks.filter(c => c.reason === "unbilled");
  const next = f.nextReminder;
  const verb = { income: t("bills.confirmReceipt"), credit: t("bills.repay"), fixed: t("bills.pay") };
  container.innerHTML = `
    <div class="panel-top plan-heading">
      <h2>${f.overdue ? `<span class="text-loss">${f.overdue} ${t("overview.overdue")}</span> · ` : ""}${t("bills.upcoming")} ${f.count} ${t("bills.open")}</h2>
      <div class="rule-actions"><button class="btn btn-secondary" id="add-rule" type="button">${glyph("calendar")}${t("bills.addRecurrence")}</button>
        <button class="btn btn-primary" id="add-plan" type="button">${glyph("plus")}${t("bills.addPlan")}</button></div>
    </div>
    ${next ? `<button class="agenda-link" id="due-reminder" type="button"><b>${f.reminderCount} ${t("bills.reminders")}</b>
      <span>${next.days === 0 ? t("overview.today") : next.days < 0 ? next.due_date.slice(5) : next.days === 1 ? t("bills.tomorrow") : t("bills.inDays", {count:next.days})} · ${esc(next.title)}</span>
      <strong>${verb[next.kind]}</strong>${glyph("arrow")}</button>` : ""}
    ${recurringList(state.dashboard, creditMap)}
    ${cashCard(state.dashboard)}
    ${f.checks.length ? `<section class="card bill-checks">
      ${[...warnings,...gaps].map(c => {
        const missing = c.reason === "missing";
        const hint = missing && c.estimated ? `${t("bills.unbilledReservedPerSchedule")} ` + money(c.estimated) + `${t("bills.plusAHoldOf")} ` + money(c.extra)
          : missing ? `${t("bills.noBillReservedAgainstDebt")} ` + money(c.debt)
          : c.reason === "mismatch" ? `${t("bills.billDue")} ` + money(c.billed) + `${t("bills.aboveCurrentDebtOf")} ` + money(c.debt)
          : `${t("bills.unbilledOrMissing")} ` + money(c.debt - c.billed) + t("bills.noExtraReserve");
        return `<div><span class="category-chip">${c.reason==="unbilled"?t("bills.billDifference"):t("bills.check")}</span>
          <span><b>${esc(accountName(creditMap.get(c.credit_id)))}</b> · ${hint}</span>
          <button type="button" class="text-action" data-credit="${c.credit_id}">${c.estimated || c.reason==="mismatch" ? t("bills.viewBill") : missing ? t("bills.enterBill") : t("bills.addBill")}${glyph("arrow")}</button></div>`;
      }).join("")}</section>` : ""}
    <section class="card plan-list"><div class="plan-switch" role="group" aria-label="${t("bills.planView")}">
      ${[["open",t("bills.openLabel")],["calendar",t("bills.calendar")],["closed",t("bills.closed")],["payments",t("bills.payments")]].map(([key,label]) =>
        `<button type="button" data-filter="${key}">${label}</button>`).join("")}
      </div><div id="plan-rows"></div>
    </section>`;
  const slot = container.querySelector("#plan-rows");
  let month = selected.month || today.slice(0,7), day = selected.day || "";
  const planLine = plan => {
    const outstanding = open(plan);
    const income = plan.kind === "income";
    const remaining = plan.amount_cents - plan.paid_cents;
    const late = outstanding && plan.due_date < today;
    const days = (Date.parse(plan.due_date) - Date.parse(today)) / 86400000;
    const due = late ? (income ? t("bills.awaitingReceipt") : t("bills.overdue")) : days === 0 ? t("bills.dueToday")
      : days <= (plan.remind_days ?? 3) ? (days === 1 ? t("bills.tomorrow") : t("bills.inDays", {count:days})) : plan.due_date > f.end ? t("bills.over30Days") : "";
    const status = plan.covered_by ? `${t("bills.mergedInto")} ` + byId.get(plan.covered_by)?.title : outstanding ? due : t("bills.settled");
    const detail = [planLabels[plan.kind], plan.rule_id ? (plan.customized ? t("bills.adjustedThisMonth") : t("bills.monthly")) : "",
      plan.statement_date ? plan.statement_date + (plan.statement_date > today ? ` ${t("bills.expectedStatement")}` : ` ${t("bills.statement")}`) : "",
      plan.credit_id && plan.title !== accountName(creditMap.get(plan.credit_id)) ? accountName(creditMap.get(plan.credit_id)) : "",
      plan.paid_cents && outstanding ? `${t("bills.settledLabel")} ` + money(plan.paid_cents) : ""].filter(Boolean).join(" · ");
    return `<article class="plan-row">
      ${dateBadge(plan.due_date, late && !income)}
      <button type="button" data-edit-plan="${plan.plan_id}" class="plan-name" aria-label="${t("bills.edit")}${esc(plan.title)}">
        <b>${esc(plan.title)}</b><span>${esc(detail)}</span></button>
      <div class="plan-amount"><b class="num">${income&&!state.masked?"+":""}${money(outstanding ? remaining : plan.amount_cents)}</b>
        <span class="${late&&!income?"text-loss":""}">${esc(status || plan.due_date)}</span></div>
      <div class="plan-ops">
        <button type="button" class="tool" data-edit-plan="${plan.plan_id}" aria-label="${t("bills.edit")}${esc(plan.title)}">${glyph("edit")}</button>
        ${outstanding ? `<button type="button" class="btn btn-secondary" data-pay="${plan.plan_id}">${income?t("bills.received"):plan.kind==="credit"?t("bills.repay"):t("bills.pay")}</button>` : ""}
      </div></article>`;
  };
  const paymentLine = payment => {
    const plan = byId.get(payment.plan_id);
    const fund = fundAccounts.find(a => a.id === payment.fund_id);
    return `<article class="plan-row">
      ${dateBadge(payment.posted_on)}
      <div class="plan-name"><b>${esc(plan.title)}</b><span>${fund ? esc(fund.name) + (plan.kind==="income"?` ${t("bills.credited")}`:` ${t("bills.debited")}`) : t("bills.reconciledRecordOnly")}</span></div>
      <div class="plan-amount"><b class="num">${money(payment.amount_cents)}</b><span>${payment.reversed_on ? payment.reversed_on+` ${t("bills.reversed")}` : payment.posted_on}</span></div>
      <div class="plan-ops">${payment.reversed_on ? "" : `<button type="button" class="text-action" data-reverse="${payment.payment_id}">${t("investments.undo")}</button>`}</div>
    </article>`;
  };
  function renderRows(filter) {
    state.billFilter = filter;
    container.querySelectorAll("[data-filter]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.filter === filter)));
    const records = filter === "payments";
    const dates = filter === "calendar";
    let rows = records ? payments : plans.filter(p => dates ? !p.covered_by && p.due_date.startsWith(day || month) : open(p) === (filter === "open"));
    if (filter === "closed") rows.reverse();
    const empty = { open: t("bills.noOpenPlans"), calendar: t("bills.noPlansThisMonth"), closed: t("bills.noSettledOrMergedPlans"), payments: t("bills.paymentsAndReceiptsWillAppear") };
    slot.innerHTML = (dates ? calendar(plans, month, day, today) : "") +
      (rows.length ? rows.map(records ? paymentLine : planLine).join("") : `<div class="welcome-empty">${glyph("calendar")}<p>${empty[filter]}</p>
        ${filter==="open"?`<button type="button" id="first-plan" class="text-action">${t("bills.addPlan")}</button>`:""}</div>`);
    slot.querySelector("#first-plan")?.addEventListener("click", () => openPlan());
    slot.querySelector("#plan-month")?.addEventListener("change", e => {
      month = e.target.value || today.slice(0,7);
      day = "";
      renderRows(filter);
      slot.querySelector("#plan-month").focus();
    });
    slot.querySelectorAll("[data-date]").forEach(b => b.onclick = () => {
      day = day === b.dataset.date ? "" : b.dataset.date;
      renderRows(filter);
      slot.querySelector(`[data-date="${day}"]`)?.focus({preventScroll:true});
    });
    slot.querySelectorAll("[data-edit-plan]").forEach(b => b.onclick = () => openPlan(byId.get(b.dataset.editPlan)));
    slot.querySelectorAll("[data-pay]").forEach(b => b.onclick = () => openPayment(byId.get(b.dataset.pay)));
    slot.querySelectorAll("[data-reverse]").forEach(b => bindSafeClick(b, () => {
      const payment = payments.find(p => p.payment_id === b.dataset.reverse);
      return reversePayment(byId.get(payment.plan_id), payment);
    }));
  }
  container.querySelector("#add-plan").onclick = () => openPlan();
  container.querySelector("#add-rule").onclick = () => openRecurring();
  container.querySelector("#due-reminder")?.addEventListener("click", () => openPayment(byId.get(next.plan_id)));
  container.querySelectorAll("[data-edit-rule]").forEach(b => b.onclick = () =>
    openRecurring(state.dashboard.recurringRules.find(r => r.rule_id === b.dataset.editRule)));
  container.querySelector("#set-reserve").onclick = openReserve;
  container.querySelector("#plan-budget").onclick = () => openBudgetModal();
  container.querySelectorAll("[data-filter]").forEach(b => b.onclick = () => renderRows(b.dataset.filter));
  container.querySelectorAll("[data-credit]").forEach(b => b.onclick = () => {
    const id = Number(b.dataset.credit);
    const check = f.checks.find(c => c.credit_id === id);
    if (check?.reason === "mismatch" || check?.estimated) {
      return openPlan(plans.find(p => p.credit_id === id && open(p)));
    }
    openPlan(null, id);
  });
  renderRows(state.billFilter);
}
