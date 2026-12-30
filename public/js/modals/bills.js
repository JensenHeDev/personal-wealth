import { amountError, ledgerCents } from "../ledger.js";
import { apiFetch, newBusinessId } from "../api.js";
import { renderSync, submitEntry } from "../sync.js";
import { glyph } from "../art.js";
import { centsToInputYuan, escapeHtml as esc, formatMoney } from "../format.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeClick, bindSafeSubmit, closeModal, confirmDialog, modalRoot, showToast } from "../ui.js";

export const planLabels = { credit: "信用账单", fixed: "固定支出", income: "预计收入" };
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
      <div class="modal-footer">${extra}<button class="btn btn-secondary" type="button" id="modal-cancel">取消</button>
        <button class="btn btn-primary" type="submit">${submit}</button></div>
      ${allowDraft ? '<div class="draft-choice"><small data-sync-note></small><button class="btn btn-secondary" type="submit" id="save-payment-draft">存为草稿</button></div>' : ""}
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
  const form = showForm("应急预留", `
    ${field("保留的现金（元）", amount("reserve_yuan", state.dashboard.forecast.reserveCents))}
    <p class="plan-help">这笔钱仍属于你的资产，每次计算 30 天可用现金时只扣除一次。填 0 可取消预留。</p>`,
    "保存预留", async body => {
      await apiFetch("/api/settings", { method: "PATCH", body });
      return "应急预留已更新";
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
  const form = showForm(rule ? "调整本期" : plan ? "编辑计划" : "新增计划", `
    ${rule ? '<p class="plan-help">仅调整 ' + plan.cycle_month + ' 这一期。需修改后续月份，请在「管理周期」中编辑。</p>' : ""}
    ${field("计划类型", `<select class="select" name="kind" ${locked}>${Object.entries(planLabels).map(([key, label]) => option(key, label, key === kind)).join("")}</select>`)}
    ${field("信用账户", `<select class="select" name="credit_id" required ${locked}>
      ${creditAccounts.map(a => option(a.id, accountName(a) + " · 欠款 " + money(a.current_debt_cents), a.id === credit?.id)).join("")}
      </select>${credit ? "" : '<span class="form-hint">请先在「资金与负债」中添加信用账户</span>'}`, 'data-for="credit"')}
    ${field("事项名称", `<input name="title" class="input" maxlength="60" required placeholder="如房租、工资"
      value="${esc(plan?.title || (credit ? accountName(credit).slice(0, 60) : ""))}">`)}
    <div class="plan-fields">
      ${field("账单日（可选）", `<input type="date" name="statement_date" class="input" value="${esc(plan?.statement_date)}">`, 'data-for="credit"')}
      ${field('<span id="due-label">还款日</span>', `<input type="date" class="input" name="due_date" required value="${plan?.due_date || today}">`)}
    </div>
    <div class="plan-fields">
      ${field('<span id="amount-label">本期应还（元）</span>', amount("amount_yuan", plan?.amount_cents))}
      ${field('<span id="paid-label">已还（元）</span>', amount("paid_yuan", plan?.paid_cents ?? 0))}
    </div>
    ${field("是否已计入信用账单", `<select class="select" name="covered_by" ${active ? "disabled" : ""}>
      <option value="">单独预留现金</option>
      ${credits.map(p => option(p.plan_id, p.due_date + " · " + p.title + " " + money(p.amount_cents), p.plan_id === plan?.covered_by)).join("")}
      </select>`, 'data-for="fixed"')}
    <p class="plan-help" id="plan-hint"></p>`,
    "保存计划", async values => {
      const body = { ...values, plan_id: id };
      if (plan) Object.assign(body, { revision: plan.revision, kind: plan.kind, credit_id: plan.credit_id });
      await apiFetch("/api/bills", { method: plan ? "PUT" : "POST", body });
      state.billFilter = body.covered_by || (ledgerCents(body.paid_yuan, true) >= ledgerCents(body.amount_yuan)) ? "closed" : "open";
      return "计划已保存";
    }, canRemove ? `<button type="button" class="btn btn-danger-ghost" id="delete-plan">${rule ? "跳过本期" : "删除"}</button>` : "");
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
    const labels = { credit: ["还款日", "本期应还", "已还"], fixed: ["付款日", "应付", "已付"], income: ["预计到账日", "应收", "已收"] }[type];
    form.querySelector("#due-label").textContent = labels[0];
    form.querySelector("#amount-label").textContent = labels[1] + "（元）";
    form.querySelector("#paid-label").textContent = labels[2] + "（元）";
    form.querySelector("#plan-hint").textContent = covered ? "已并入信用账单，这笔支出不会另行预留或扣款。"
      : active ? "已有结算明细。如需更正已结算金额，请在「收付记录」中撤销。"
      : rule ? "周期计划不会自动入账。请在实际收付后单独登记。"
      : (type === "income" ? "预计收入在到账前不计入可用现金。" : "") +
        "这里填写的已结算金额仅用于已经盘点过的款项。需要同步余额时，请先保存计划，再登记收付款。";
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
    if (!await confirmDialog(rule ? { title: "跳过本期？", message: plan.title + " · " + plan.due_date +
      " 将不再提醒或预留现金，其他月份不变。", confirmText: "确认跳过" }
      : { title: "删除这项计划？", message: plan.title + " 将从计划中移除。账户余额保持不变。" })) return;
    try {
      if (rule) await apiFetch("/api/recurring", { method: "PATCH", body: {
        rule_id: rule.rule_id, revision: rule.revision, cycle_month: plan.cycle_month, plan_id: id, plan_revision: plan.revision,
      } });
      else await apiFetch("/api/bills", { method: "DELETE", body: { plan_id: id, revision: plan.revision } });
      closeModal(true);
      showToast(rule ? "已跳过本期" : "已删除计划");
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
  const verb = income ? "到账" : credit ? "还款" : "付款";
  const form = showForm("登记" + verb, `
    <div class="plan-total"><b>${esc(plan.title)}</b><span>待${income ? "收" : credit ? "还" : "付"} ${money(plan.amount_cents - plan.paid_cents)}</span></div>
    ${field("本次" + verb + "金额（元）", amount("amount_yuan", plan.amount_cents - plan.paid_cents))}
    ${field("余额处理方式", `<select name="mode" class="select" required>
      <option value="">请选择处理方式</option><option value="counted">余额已盘点，仅登记${verb}</option>
      <option value="account">${income ? "同步增加收款账户余额" : "现在从现金账户扣款"}</option></select>`)}
    ${field(income ? "收款账户" : "扣款账户", `<select name="fund_id" required class="select">
      ${funds.map(f => option(f.id, f.name + " · " + money(f.balance_cents))).join("")}</select>`, 'id="payment-fund"')}
    ${income ? '<label class="cash-large"><input type="checkbox" name="received" required>我已核对收款记录，确认这笔收入已到账</label>' : ""}
    <p class="plan-help" aria-live="polite"></p>`,
    "确认" + verb, async (values, saveOnly) => {
      const fund = funds.find(a => a.id === Number(values.fund_id));
      const draft = await submitEntry("/api/bill-payments", {
        ...values, received: values.received === "on", payment_id: paymentId, plan_id: plan.plan_id, revision: plan.revision,
        fund_revision: fund?.revision, credit_revision: credit?.revision,
      }, snapshot, saveOnly);
      if (draft) return { draft };
      return verb + "已登记，可在收付记录中撤销";
    }, "", true);
  function preview() {
    const { mode, fund_id, amount_yuan } = form.elements;
    const linked = mode.value === "account";
    form.querySelector("#payment-fund").hidden = fund_id.disabled = !linked;
    const fund = funds.find(a => a.id === Number(fund_id.value));
    const delta = ledgerCents(amount_yuan.value);
    const copy = income ? "仅在实际到账后确认。" : credit ? "同时减少信用欠款，不计入消费。" : "同时新增一笔「其他」消费，请勿重复记账。";
    form.querySelector(".plan-help").textContent = !mode.value ? "请先核对这笔收付款是否已包含在账户余额里。"
      : !linked ? "仅更新计划进度，现金、信用欠款与消费统计保持不变。"
      : !fund ? "请先添加现金账户。" : copy + (delta == null ? "" : "结算后账户余额 " + money(fund.balance_cents + (income ? delta : -delta)));
  }
  form.oninput = form.onchange = preview;
  renderSync();
  preview();
  form.elements.amount_yuan.select();
}

export async function reversePayment(plan, payment) {
  const fund = state.dashboard.fundAccounts.find(f => f.id === payment.fund_id);
  const credit = state.dashboard.creditAccounts.find(c => c.id === plan.credit_id);
  const effects = !fund ? "只回退计划进度。" : plan.kind === "credit" ? "退回现金并恢复信用欠款。"
    : plan.kind === "income" ? "从收款账户减去这笔收入。" : "退回现金并移除关联的消费。";
  if (!await confirmDialog({ title: "撤销这笔结算？", message: plan.title + " · " + money(payment.amount_cents) + "。 " + effects,
    confirmText: "确认撤销" })) return;
  try {
    await apiFetch("/api/bill-payments", { method: "DELETE", body: {
      plan_id: plan.plan_id, payment_id: payment.payment_id, revision: plan.revision,
      fund_revision: fund?.revision, credit_revision: credit?.revision,
    } });
    showToast("结算已撤销");
    await appActions.refreshDashboard();
  } catch (err) { showToast(err.message, true); }
}

export function openRecurring(rule = null) {
  const { today, creditAccounts } = state.dashboard;
  const defaults = { fixed: "房租", income: "工资", credit: "信用还款" };
  const kind = rule?.kind || "fixed";
  const id = rule?.rule_id || newBusinessId();
  const locked = rule ? "disabled" : "";
  const number = (name, value, min = 1, max = 31) =>
    `<input class="input num" type="number" inputmode="numeric" required name="${name}" min="${min}" max="${max}" value="${value}">`;
  const form = showForm(rule ? "编辑每月计划" : "新增每月计划", `
    ${field("周期类型", `<select class="select" name="kind" ${locked}>
      ${Object.entries(defaults).map(([key, label]) => option(key, label + " · " + planLabels[key], key === kind)).join("")}
      </select>`)}
    ${field("信用账户", `<select class="select" name="credit_id" required>
      ${creditAccounts.map(a => option(a.id, accountName(a), rule?.credit_id === a.id)).join("")}</select>
      ${creditAccounts.length ? "" : '<span class="form-hint">请先添加信用账户</span>'}`, 'id="rule-card"')}
    <div class="plan-fields">
      ${field("事项名称", `<input class="input" name="title" required maxlength="60" value="${esc(rule?.title ?? defaults[kind])}">`)}
      ${field("每期金额（元）", amount("amount_yuan", rule?.amount_cents))}
    </div>
    <div class="plan-fields">
      ${field("起始月份", `<input class="input" type="month" name="first_month" min="1900-01" max="9998-12" required ${locked} value="${rule?.first_month || today.slice(0,7)}">`)}
      ${field("结束日（含，可选）", `<input type="date" name="end_date" class="input" value="${rule?.end_date || ""}">`)}
    </div>
    <div class="plan-fields">
      ${field("每月账单日", number("statement_day", rule?.statement_day ?? 20), 'id="rule-statement"')}
      ${field('<span id="rule-day"></span>', number("due_day", rule?.due_day ?? Number(today.slice(-2))))}
      ${field("提前提醒（天）", number("remind_days", rule?.remind_days ?? 3, 0, 29))}
    </div>
    <p class="plan-help" id="rule-hint" aria-live="polite"></p>
    ${rule ? '<p class="form-hint">修改从今天起的未处理计划，保留往期、单独调整的金额与日期，以及已有收付或关联的计划。</p>' : ""}`,
    rule ? "保存修改" : "创建周期", async values => {
      const type = rule?.kind || values.kind;
      const credit = type === "credit";
      await apiFetch("/api/recurring", { method: rule ? "PUT" : "POST", body: {
        ...values, rule_id: id, revision: rule?.revision, kind: type, first_month: rule?.first_month || values.first_month,
        due_day: Number(values.due_day), remind_days: Number(values.remind_days),
        credit_id: credit ? rule?.credit_id ?? Number(values.credit_id) : null,
        statement_day: credit ? Number(values.statement_day) : null,
      } });
      state.billFilter = "open";
      return rule ? "周期已更新" : "已创建周期，实际收付后再登记";
    }, rule ? '<button type="button" class="btn btn-danger-ghost" id="stop-rule">停止周期</button>' : "");
  const fields = form.elements;
  function update() {
    const type = fields.kind.value;
    const card = type === "credit";
    form.querySelector("#rule-card").hidden = form.querySelector("#rule-statement").hidden = !card;
    fields.credit_id.disabled = !card || !!rule;
    fields.statement_day.disabled = !card;
    form.querySelector("#rule-day").textContent = { fixed: "每月付款日", income: "每月到账日", credit: "每月还款日" }[type];
    form.querySelector("#rule-hint").textContent = "填 31 表示月末，短月取最后一天。打开账本时自动生成到后两个月，提醒只在账本内显示。" +
      (card ? "账单日晚于还款日时按上月出账。同月已有账单时沿用原单，实际应还可逐期调整。"
        : type === "income" ? "工资须确认实际到账，预计收入不计入可用现金。" : "只预留现金，付款后再登记扣款。");
  }
  fields.kind.onchange = () => {
    if (Object.values(defaults).includes(fields.title.value)) fields.title.value = defaults[fields.kind.value];
    update();
  };
  update();
  bindSafeClick(form.querySelector("#stop-rule"), async () => {
    if (!await confirmDialog({ title: "停止每月计划？", message: rule.title +
      " 从今天起不再生成。将移除今天及以后未处理的计划，包括单期调整。往期、有收付或已关联的计划保留。", confirmText: "确认停止" })) return;
    try {
      await apiFetch("/api/recurring", { method: "DELETE", body: { rule_id: id, revision: rule.revision } });
      closeModal(true);
      showToast("周期已停止");
      await appActions.refreshDashboard();
    } catch (err) { showToast(err.message, true); }
  });
  (rule ? fields.amount_yuan : fields.kind).focus();
}
