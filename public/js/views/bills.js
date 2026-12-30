import { contours, glyph } from "../art.js";
import { escapeHtml as esc, formatMoney } from "../format.js";
import { accountName, openPayment, openPlan, openRecurring, openReserve, planLabels, reversePayment } from "../modals/bills.js";
import { openBudgetModal } from "../modals/records.js";
import { state } from "../state.js";
import { bindSafeClick } from "../ui.js";

const money = cents => formatMoney(cents, { masked: state.masked });
const open = p => !p.covered_by && p.amount_cents > p.paid_cents;
const dateBadge = (date, late = false) => `<time class="date-stamp ${late ? "late" : ""}" datetime="${date}">
  <small>${Number(date.slice(5,7))}月</small><b>${date.slice(8)}</b></time>`;

function calendar(plans, month, day, today) {
  const first = new Date(month + "-01T00:00:00Z");
  const length = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth()+1, 0)).getUTCDate();
  const dates = new Map();
  for (const plan of plans) {
    if (!plan.covered_by) dates.set(plan.due_date, (dates.get(plan.due_date) || 0) + 1);
  }
  return `<div class="month-tools"><input type="month" id="plan-month" aria-label="查看计划月份" class="input" value="${month}">
    <button type="button" class="text-action" data-date="" aria-pressed="${!day}">全部日期</button></div>
    <div class="plan-calendar">
      ${[..."一二三四五六日"].map(x => `<span>周${x}</span>`).join("")}
      ${"<i></i>".repeat((first.getUTCDay()+6)%7)}
      ${Array.from({length}, (_,i) => {
        const d = month + "-" + String(i+1).padStart(2,"0");
        const count = dates.get(d);
        return `<button type="button" class="${d===today?"is-today":""}" data-date="${d}" aria-pressed="${day===d}"
          aria-label="${d}，${count || 0} 项计划" ${count ? "" : "disabled"}>${i+1}${count?`<small>${count}</small>`:""}</button>`;
      }).join("")}
    </div>`;
}

function cashCard({ metrics: m, forecast: f, today }) {
  const items = [
    ["现金余额", m.cashBalanceCents], [f.estimatedCreditCents ? "信用预留" : "信用待还", -f.creditCents], ["固定支出", -f.fixedCents],
    ...(f.unconfirmedCents ? [["待核对暂留", -f.unconfirmedCents]] : []), ["应急预留", -f.reserveCents],
  ];
  const budget = m.monthlyBudgetCents;
  const over = m.budgetRemainingCents < 0;
  const pct = budget ? Math.round(100*m.expenseMonthTotalCents/budget) : 0;
  return `<section class="plan-summary">
    <div class="cash-card">${contours}
      <div class="cash-title"><h2>未来 30 天${f.availableCents<0?"现金缺口":"可用现金"}</h2>
      <button type="button" id="set-reserve">${glyph("sliders")}应急预留</button></div>
      <strong class="num">${money(Math.abs(f.availableCents))}</strong>
      <p>${today.slice(5).replace("-", "/")} 至 ${f.end.slice(5).replace("-", "/")} · 含逾期未付 · 预计收入 ${money(f.expectedCents)} 未计入</p>
      ${f.estimatedCreditCents ? `<p>信用预留含未出账估算 ${money(f.estimatedCreditCents)}，出账后请核对本期金额。</p>` : ""}
      <dl>${items.map(([k,v]) => `<div><dt>${k}</dt><dd class="num">${money(v)}</dd></div>`).join("")}</dl>
    </div>
    <div class="card plan-budget">
      <div class="panel-top"><h2>本月预算</h2><button type="button" class="text-action" id="plan-budget">${budget?"调整预算":"设置预算"} ${glyph("arrow")}</button></div>
      <strong class="num ${over?"text-loss":""}">${budget ? (over ? "超支 " : "剩余 ") + money(Math.abs(m.budgetRemainingCents)) : "未设上限"}</strong>
      <div class="budget-line"><span style="width:${state.masked?0:Math.max(0,Math.min(100,pct))}%;background:var(--${pct>=85?"loss":"accent"})"></span></div>
      <div class="plan-budget-note"><span>净消费 ${money(m.expenseMonthTotalCents)}</span><span>${budget ? "共 " + money(budget) : today.slice(0,7)}</span></div>
      <p>按月保存，消费计入预算。转账和信用还款不占用预算。</p>
    </div>
  </section>`;
}

function recurringList({ recurringRules, billCycles, today }, creditMap) {
  const rules = recurringRules.filter(r => !r.stopped_on);
  if (!rules.length) return "";
  return `<details class="card rule-list"><summary>管理周期 · ${rules.length}</summary>
    ${rules.map(rule => {
      const skips = billCycles.filter(c => c.rule_id === rule.rule_id && !c.plan_id).map(c => c.cycle_month);
      const when = rule.due_day === 31 ? "每月末" : "每月 " + rule.due_day + " 日";
      const card = rule.credit_id ? accountName(creditMap.get(rule.credit_id)) + " · " + rule.statement_day + " 日出账 · " : "";
      const end = rule.end_date ? (rule.end_date < today ? "已结束于 " : "至 ") + rule.end_date : "长期";
      return `<button type="button" class="rule-line" data-edit-rule="${rule.rule_id}">
        <span><b>${esc(rule.title)}</b><small>${esc(card)}${when} · ${rule.remind_days ? "提前 " + rule.remind_days + " 天" : "当天"}提醒 · ${end}</small>
        ${skips.length ? `<small>已跳过 ${skips.join("、")}</small>` : ""}</span>
        <strong class="num">${money(rule.amount_cents)}</strong>${glyph("edit")}</button>`;
    }).join("")}</details>`;
}

export function renderBillsTab(container) {
  const { today, forecast: f, creditAccounts, fundAccounts, billPlans: plans, billPayments: payments } = state.dashboard;
  const creditMap = new Map(creditAccounts.map(a => [a.id, a]));
  const byId = new Map(plans.map(p => [p.plan_id, p]));
  const warnings = f.checks.filter(c => c.reason !== "unbilled");
  const gaps = f.checks.filter(c => c.reason === "unbilled");
  const next = f.nextReminder;
  const verb = { income: "确认到账", credit: "还款", fixed: "付款" };
  container.innerHTML = `
    <div class="panel-top plan-heading">
      <h2>${f.overdue ? `<span class="text-loss">${f.overdue} 笔逾期</span> · ` : ""}近期 ${f.count} 项待办</h2>
      <div class="rule-actions"><button class="btn btn-secondary" id="add-rule" type="button">${glyph("calendar")}新增周期</button>
        <button class="btn btn-primary" id="add-plan" type="button">${glyph("plus")}新增计划</button></div>
    </div>
    ${next ? `<button class="agenda-link" id="due-reminder" type="button"><b>${f.reminderCount} 项提醒</b>
      <span>${next.days === 0 ? "今天" : next.days < 0 ? next.due_date.slice(5) : next.days + " 天后"} · ${esc(next.title)}</span>
      <strong>${verb[next.kind]}</strong>${glyph("arrow")}</button>` : ""}
    ${recurringList(state.dashboard, creditMap)}
    ${cashCard(state.dashboard)}
    ${f.checks.length ? `<section class="card bill-checks">
      ${[...warnings,...gaps].map(c => {
        const missing = c.reason === "missing";
        const hint = missing && c.estimated ? "尚未出账，已按周期预留 " + money(c.estimated) + "，另暂留 " + money(c.extra)
          : missing ? "未填账单，按欠款暂留 " + money(c.debt)
          : c.reason === "mismatch" ? "账单待还 " + money(c.billed) + "，高于当前欠款 " + money(c.debt)
          : "未出账或未登记 " + money(c.debt - c.billed) + "，未另行预留";
        return `<div><span class="category-chip">${c.reason==="unbilled"?"账单差额":"待核对"}</span>
          <span><b>${esc(accountName(creditMap.get(c.credit_id)))}</b> · ${hint}</span>
          <button type="button" class="text-action" data-credit="${c.credit_id}">${c.estimated || c.reason==="mismatch" ? "查看账单" : missing ? "补账单" : "新增账单"}${glyph("arrow")}</button></div>`;
      }).join("")}</section>` : ""}
    <section class="card plan-list"><div class="plan-switch" role="group" aria-label="计划视图">
      ${[["open","待处理"],["calendar","月历"],["closed","已处理"],["payments","收付记录"]].map(([key,label]) =>
        `<button type="button" data-filter="${key}">${label}</button>`).join("")}
      </div><div id="plan-rows"></div>
    </section>`;
  const slot = container.querySelector("#plan-rows");
  let month = today.slice(0,7), day = "";
  const planLine = plan => {
    const outstanding = open(plan);
    const income = plan.kind === "income";
    const remaining = plan.amount_cents - plan.paid_cents;
    const late = outstanding && plan.due_date < today;
    const days = (Date.parse(plan.due_date) - Date.parse(today)) / 86400000;
    const due = late ? (income ? "待确认到账" : "已逾期") : days === 0 ? "今天到期"
      : days <= (plan.remind_days ?? 3) ? days + " 天后到期" : plan.due_date > f.end ? "30 天后" : "";
    const status = plan.covered_by ? "已并入 " + byId.get(plan.covered_by)?.title : outstanding ? due : "已结清";
    const detail = [planLabels[plan.kind], plan.rule_id ? (plan.customized ? "本期已调整" : "每月") : "",
      plan.statement_date ? plan.statement_date + (plan.statement_date > today ? " 预计出账" : " 出账") : "",
      plan.credit_id && plan.title !== accountName(creditMap.get(plan.credit_id)) ? accountName(creditMap.get(plan.credit_id)) : "",
      plan.paid_cents && outstanding ? "已结算 " + money(plan.paid_cents) : ""].filter(Boolean).join(" · ");
    return `<article class="plan-row">
      ${dateBadge(plan.due_date, late && !income)}
      <button type="button" data-edit-plan="${plan.plan_id}" class="plan-name" aria-label="编辑${esc(plan.title)}">
        <b>${esc(plan.title)}</b><span>${esc(detail)}</span></button>
      <div class="plan-amount"><b class="num">${income&&!state.masked?"+":""}${money(outstanding ? remaining : plan.amount_cents)}</b>
        <span class="${late&&!income?"text-loss":""}">${esc(status || plan.due_date)}</span></div>
      <div class="plan-ops">
        <button type="button" class="tool" data-edit-plan="${plan.plan_id}" aria-label="编辑${esc(plan.title)}">${glyph("edit")}</button>
        ${outstanding ? `<button type="button" class="btn btn-secondary" data-pay="${plan.plan_id}">${income?"到账":plan.kind==="credit"?"还款":"付款"}</button>` : ""}
      </div></article>`;
  };
  const paymentLine = payment => {
    const plan = byId.get(payment.plan_id);
    const fund = fundAccounts.find(a => a.id === payment.fund_id);
    return `<article class="plan-row">
      ${dateBadge(payment.posted_on)}
      <div class="plan-name"><b>${esc(plan.title)}</b><span>${fund ? esc(fund.name) + (plan.kind==="income"?" · 入账":" · 扣款") : "余额已盘点 · 仅登记"}</span></div>
      <div class="plan-amount"><b class="num">${money(payment.amount_cents)}</b><span>${payment.reversed_on ? payment.reversed_on+" 已撤销" : payment.posted_on}</span></div>
      <div class="plan-ops">${payment.reversed_on ? "" : `<button type="button" class="text-action" data-reverse="${payment.payment_id}">撤销</button>`}</div>
    </article>`;
  };
  function renderRows(filter) {
    state.billFilter = filter;
    container.querySelectorAll("[data-filter]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.filter === filter)));
    const records = filter === "payments";
    const dates = filter === "calendar";
    let rows = records ? payments : plans.filter(p => dates ? !p.covered_by && p.due_date.startsWith(day || month) : open(p) === (filter === "open"));
    if (filter === "closed") rows.reverse();
    const empty = { open: "没有待处理的计划", calendar: "这个月还没有计划", closed: "还没有结清或并入的计划", payments: "登记收付款后，明细会显示在这里" };
    slot.innerHTML = (dates ? calendar(plans, month, day, today) : "") +
      (rows.length ? rows.map(records ? paymentLine : planLine).join("") : `<div class="welcome-empty">${glyph("calendar")}<p>${empty[filter]}</p>
        ${filter==="open"?'<button type="button" id="first-plan" class="text-action">新增计划</button>':""}</div>`);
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
