import { problem } from "./messages.mjs";
import { validKey, validMonth, validatePlan } from "./planning.mjs";
import { validDate } from "./money.mjs";
import { ruleFields, validateRule } from "./recurring.mjs";
import { templateFields, validateTemplate } from "./templates.mjs";

function ensure(valid) {
  if (!valid) throw problem("backup.plans");
}

export function indexAccounts(rows) {
  const map = new Map();
  rows.forEach((row, i) => {
    ensure(Number.isSafeInteger(row.id) && row.id > 0 && !map.has(row.id));
    map.set(row.id, i);
  });
  return map;
}

export function validatePlanningBackup(data) {
  ensure(Number.isSafeInteger(data.reserveCents) && data.reserveCents >= 0);
  const months = new Set();
  for (const row of data.monthlyBudgets) {
    ensure(validMonth(row.month) && !months.has(row.month) && row.amount_cents >= 0);
    months.add(row.month);
  }
  const credits = indexAccounts(data.creditAccounts), funds = indexAccounts(data.fundAccounts);
  const plans = new Map(), dates = new Set(), covered = new Map();
  for (const row of data.billPlans) {
    validatePlan(row);
    ensure(!plans.has(row.plan_id) && Number.isSafeInteger(row.revision) && row.revision >= 0);
    if (row.credit_id !== null) {
      const key = row.credit_id + "/" + row.due_date;
      ensure(credits.has(row.credit_id) && !dates.has(key));
      dates.add(key);
    }
    if (row.covered_by) covered.set(row.covered_by, (covered.get(row.covered_by) ?? 0) + row.amount_cents);
    plans.set(row.plan_id, row);
  }
  for (const [id, sum] of covered) {
    ensure(plans.get(id)?.kind === "credit" && sum <= plans.get(id).amount_cents);
  }
  const seen = new Set(), paid = new Map(), expenses = new Map();
  for (const p of data.billPayments) {
    const plan = plans.get(p.plan_id);
    ensure(plan && validKey(p.payment_id) && !seen.has(p.payment_id) && p.amount_cents > 0 &&
      validDate(p.posted_on) && (p.reversed_on === null || (validDate(p.reversed_on) && p.reversed_on >= p.posted_on)));
    seen.add(p.payment_id);
    ensure(p.mode === "account" ? funds.has(p.fund_id) : p.mode === "counted" && p.fund_id === null);
    if (p.reversed_on) continue;
    const amount = (paid.get(p.plan_id) ?? 0) + p.amount_cents;
    ensure(amount <= plan.paid_cents);
    paid.set(p.plan_id, amount);
    if (plan.kind === "fixed" && p.mode === "account") expenses.set(p.payment_id, p);
  }
  for (const row of data.expenseRecords) {
    if (row.bill_payment_id == null) continue;
    const p = expenses.get(row.bill_payment_id);
    ensure(p && row.amount_cents === p.amount_cents && row.expense_date === p.posted_on);
    expenses.delete(row.bill_payment_id);
  }
  ensure(!expenses.size);
  if (data.schemaVersion >= 7) validateTemplates(data, plans, paid, credits, funds);
}

function validateTemplates(data, plans, paid, credits, funds) {
  const rules = new Map(), slots = new Set(), linked = new Set(), activeCards = new Set(), templates = new Set();
  const revision = r => Number.isSafeInteger(r.revision) && r.revision >= 0 && r.revision < 2147483647;
  for (const r of data.recurringRules) {
    validateRule(r);
    ensure(!rules.has(r.rule_id) && revision(r) && (!r.credit_id || credits.has(r.credit_id)) &&
      (r.stopped_on === null || validDate(r.stopped_on)));
    if (r.credit_id && !r.stopped_on) {
      ensure(!activeCards.has(r.credit_id));
      activeCards.add(r.credit_id);
    }
    rules.set(r.rule_id, r);
  }
  for (const c of data.billCycles) {
    const r = rules.get(c.rule_id);
    const slot = c.rule_id + "/" + c.cycle_month;
    const id = c.plan_id ?? c.skipped_plan_id;
    ensure(r && validMonth(c.cycle_month) && c.cycle_month >= r.first_month && !slots.has(slot) &&
      validKey(id) && !linked.has(id) && [0, 1].includes(c.customized));
    slots.add(slot);
    linked.add(id);
    const p = plans.get(id);
    if (c.plan_id === null) {
      ensure(!p && !c.customized);
    } else {
      ensure(c.skipped_plan_id === null && p && p.kind === r.kind && p.credit_id === r.credit_id &&
        p.due_date.slice(0, 7) === c.cycle_month && p.rule_id === r.rule_id && p.cycle_month === c.cycle_month &&
        p.customized === c.customized && p.remind_days === r.remind_days && p.paid_cents === (paid.get(id) ?? 0));
    }
  }
  for (const p of plans.values()) {
    ensure(linked.has(p.plan_id) || (p.rule_id === null && p.cycle_month === null && p.customized === null && p.remind_days === null));
  }
  for (const t of data.entryTemplates) {
    ensure(!templates.has(t.template_id) && revision(t) && [0, 1].includes(t.deleted));
    validateTemplate(t, data.fundAccounts[funds.get(t.fund_id)], data.creditAccounts[credits.get(t.credit_id)]);
    templates.add(t.template_id);
  }
}

// Account inserts run in backup order inside the same transaction. Map the old ID
// to its position among this user's newly generated IDs, never to a name or global ID.
export function restorePlanning(data, userId) {
  if (!(data.schemaVersion >= 4)) return [];
  const credits = indexAccounts(data.creditAccounts), funds = indexAccounts(data.fundAccounts);
  const rows = [
    { sql: "INSERT INTO cash_reserves (user_id, amount_cents) VALUES (?, ?)", params: [userId, data.reserveCents] },
    ...data.monthlyBudgets.map(b => ({
      sql: "INSERT INTO monthly_budgets (user_id, month, amount_cents) VALUES (?, ?, ?)",
      params: [userId, b.month, b.amount_cents],
    })),
  ];
  for (const b of [...data.billPlans].sort((a,b) => Number(!!a.covered_by) - Number(!!b.covered_by))) {
    const account = b.credit_id ? "(SELECT id FROM credit_accounts WHERE user_id = ? ORDER BY id LIMIT 1 OFFSET ?)" : "NULL";
    rows.push({
      sql: `INSERT INTO bill_plans (user_id, plan_id, title, kind, due_date, statement_date, amount_cents,
        paid_cents, covered_by, revision, credit_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${account})`,
      params: [userId, b.plan_id, b.title, b.kind, b.due_date, b.statement_date, b.amount_cents,
        b.paid_cents, b.covered_by, b.revision + 1, ...(b.credit_id ? [userId, credits.get(b.credit_id)] : [])],
    });
  }
  for (const p of data.billPayments) {
    const fund = p.fund_id ? "(SELECT id FROM fund_accounts WHERE user_id = ? ORDER BY id LIMIT 1 OFFSET ?)" : "NULL";
    rows.push({
      sql: `INSERT INTO bill_payments (user_id, payment_id, plan_id, amount_cents, posted_on, reversed_on, mode, fund_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ${fund})`,
      params: [userId, p.payment_id, p.plan_id, p.amount_cents, p.posted_on, p.reversed_on, p.mode,
        ...(p.fund_id ? [userId, funds.get(p.fund_id)] : [])],
    });
  }
  const credit = "(SELECT id FROM credit_accounts WHERE user_id=? ORDER BY id LIMIT 1 OFFSET ?)";
  const fund = "(SELECT id FROM fund_accounts WHERE user_id=? ORDER BY id LIMIT 1 OFFSET ?)";
  for (const r of data.recurringRules ?? []) {
    rows.push({
      sql: `INSERT INTO recurring_rules (user_id,rule_id,${ruleFields},stopped_on,revision,credit_id)
        VALUES (?,?,${ruleFields.map(() => "?")},?,?,${r.credit_id ? credit : "NULL"})`,
      params: [userId, r.rule_id, ...ruleFields.map(k => r[k]), r.stopped_on, r.revision + 1,
        ...(r.credit_id ? [userId, credits.get(r.credit_id)] : [])],
    });
  }
  for (const c of data.billCycles ?? []) {
    rows.push({
      sql: "INSERT INTO bill_cycles (user_id,rule_id,cycle_month,plan_id,skipped_plan_id,customized) VALUES (?,?,?,?,?,?)",
      params: [userId, c.rule_id, c.cycle_month, c.plan_id, c.skipped_plan_id, c.customized],
    });
  }
  for (const t of data.entryTemplates ?? []) {
    rows.push({
      sql: `INSERT INTO entry_templates (user_id,template_id,${templateFields},deleted,revision,fund_id,credit_id)
        VALUES (?,?,${templateFields.map(() => "?")},?,?,${t.fund_id ? fund : "NULL"},${t.credit_id ? credit : "NULL"})`,
      params: [userId, t.template_id, ...templateFields.map(k => t[k]), t.deleted, t.revision + 1,
        ...(t.fund_id ? [userId, funds.get(t.fund_id)] : []), ...(t.credit_id ? [userId, credits.get(t.credit_id)] : [])],
    });
  }
  return rows;
}
