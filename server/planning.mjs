import { randomUUID } from "node:crypto";
import { getDb } from "./db.mjs";
import { validDate, yuanToCents } from "./money.mjs";

export const validMonth = value => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
export const validKey = value => typeof value === "string" && /^[\w-]{8,80}$/.test(value);

export function planMoney(value) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(value ?? "").trim())) {
    throw new Error("请填写非负金额，最多保留两位小数");
  }
  return yuanToCents(value);
}

export async function setBudget(userId, month, amount) {
  const db = await getDb();
  if (month === undefined) {
    // Pre-v4 clients edited the fallback. They must never overwrite explicit months.
    await db.run("UPDATE users SET monthly_budget_cents = ? WHERE id = ?", [amount, userId]);
    return;
  }
  if (!validMonth(month)) throw new Error("请选择有效的预算月份");
  await db.run(`INSERT INTO monthly_budgets (user_id, month, amount_cents) VALUES (?, ?, ?)
    ON CONFLICT(user_id, month) DO UPDATE SET amount_cents = excluded.amount_cents`, [userId, month, amount]);
}

export async function setReserve(userId, amount) {
  const db = await getDb();
  await db.run(`INSERT INTO cash_reserves (user_id, amount_cents) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET amount_cents = excluded.amount_cents`, [userId, amount]);
}

export async function readPlanning(db, userId, date, scope) {
  const detail = scope === "full" || scope === "bills";
  const budgets = detail || scope === "expenses";
  const [reserve, monthlyBudgets, billPlans, billPayments] = await Promise.all([
    db.get("SELECT amount_cents FROM cash_reserves WHERE user_id = ?", [userId]),
    db.all(`SELECT month, amount_cents FROM monthly_budgets WHERE user_id = ? ${budgets ? "" : "AND month = ?"} ORDER BY month`,
      budgets ? [userId] : [userId, date.slice(0, 7)]),
    db.all(`SELECT b.*, c.rule_id, c.cycle_month, c.customized, r.remind_days
      FROM bill_plans b LEFT JOIN bill_cycles c ON c.user_id=b.user_id AND c.plan_id=b.plan_id
      LEFT JOIN recurring_rules r ON r.user_id=c.user_id AND r.rule_id=c.rule_id
      WHERE b.user_id = ?
      ${detail ? "" : "AND b.covered_by IS NULL AND (b.amount_cents > b.paid_cents OR (b.kind = 'credit' AND b.due_date >= ?))"}
      ORDER BY b.due_date, b.plan_id`, detail ? [userId] : [userId, date]),
    detail ? db.all("SELECT * FROM bill_payments WHERE user_id = ? ORDER BY posted_on DESC, payment_id", [userId]) : [],
  ]);
  return { reserveCents: reserve?.amount_cents ?? 0, monthlyBudgets, billPlans, billPayments };
}

export function forecastCash(today, cashCents, accounts, { reserveCents, billPlans }) {
  const end = new Date(Date.parse(today) + 29 * 86400000).toISOString().slice(0, 10);
  const billsByAccount = new Map();
  const estimates = new Map();
  let creditCents = 0, fixedCents = 0, expectedCents = 0, overdue = 0;
  const upcoming = [];
  for (const plan of billPlans) {
    if (plan.covered_by) continue;
    const remaining = plan.amount_cents - plan.paid_cents;
    // Unissued cycles can reserve cash within the horizon, but are not
    // outstanding statements to reconcile against today's debt.
    const estimated = plan.kind === "credit" && plan.rule_id && plan.statement_date > today;
    if (estimated && remaining && plan.due_date <= end) {
      estimates.set(plan.credit_id, (estimates.get(plan.credit_id) ?? 0) + remaining);
    }
    if (!estimated && plan.kind === "credit" && (remaining || plan.due_date >= today)) {
      billsByAccount.set(plan.credit_id, (billsByAccount.get(plan.credit_id) ?? 0) + remaining);
    }
    if (!remaining || plan.due_date > end) continue;
    if (plan.kind === "credit") creditCents += remaining;
    if (plan.kind === "fixed") fixedCents += remaining;
    if (plan.kind === "income") expectedCents += remaining;
    if (plan.due_date < today && plan.kind !== "income") overdue++;
    const days = (Date.parse(plan.due_date) - Date.parse(today)) / 86400000;
    upcoming.push({ plan_id: plan.plan_id, title: plan.title, kind: plan.kind, due_date: plan.due_date, remaining,
      days, remind: days <= (plan.remind_days ?? 3) });
  }
  const checks = [];
  let unconfirmedCents = 0;
  for (const account of accounts) {
    const billed = billsByAccount.get(account.id);
    const debt = account.current_debt_cents;
    const estimated = estimates.get(account.id) ?? 0;
    const extra = billed === undefined ? Math.max(0, debt - estimated) : 0;
    unconfirmedCents += extra;
    if ((billed === undefined && debt > 0) || billed > debt || (billed !== undefined && debt > billed)) {
      checks.push({ credit_id: account.id, billed: billed ?? null, debt, estimated, extra,
        reason: billed === undefined ? "missing" : billed > debt ? "mismatch" : "unbilled" });
    }
  }
  const availableCents = cashCents - creditCents - fixedCents - reserveCents - unconfirmedCents;
  const reminders = upcoming.filter(p => p.remind);
  return { end, creditCents, fixedCents, expectedCents, unconfirmedCents, reserveCents, availableCents,
    estimatedCreditCents: [...estimates.values()].reduce((sum, amount) => sum + amount, 0),
    reminderCount: reminders.length, nextReminder: reminders.find(p => p.kind !== "income") || reminders[0] || null,
    overdue, checks, upcoming: upcoming.slice(0, 3), count: upcoming.length };
}

export function validatePlan(row) {
  if (!validKey(row.plan_id) || !["credit", "fixed", "income"].includes(row.kind) ||
      typeof row.title !== "string" || !row.title.trim() || row.title.length > 60 ||
      /\d{13,}/.test(row.title.replace(/[ -]/g, ""))) throw new Error("请填写有效的事项名称，勿包含完整卡号");
  if (!validDate(row.due_date) || (row.statement_date !== null &&
      (row.kind !== "credit" || !validDate(row.statement_date) || row.statement_date > row.due_date))) {
    throw new Error("日期无效，账单日不能晚于还款日");
  }
  if (!Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0 ||
      !Number.isSafeInteger(row.paid_cents) || row.paid_cents < 0 || row.paid_cents > row.amount_cents) {
    throw new Error("计划金额须大于 0，已结算金额不能超过总额");
  }
  if (row.kind === "credit" ? !Number.isSafeInteger(row.credit_id) || row.credit_id <= 0 : row.credit_id !== null) {
    throw new Error("请选择对应的信用账户");
  }
  if (row.covered_by !== null && (row.kind !== "fixed" || !validKey(row.covered_by) || row.paid_cents)) {
    throw new Error("只有未单独付款的固定支出可以并入账单");
  }
}

export function conflict() {
  return Object.assign(new Error("记录已变更，请刷新页面并核对后再试"), { status: 409 });
}

// Check the reviewed version inside the same write batch as the money movement.
// A concurrent write fails the NOT NULL constraint and rolls back the batch.
export function draftGuard(userId, sync, today, mode) {
  if (!sync) return [];
  if (sync.probe || (mode !== "stats" && sync.day !== today)) throw conflict();
  return [
    { sql: "INSERT INTO ledger_versions(user_id,revision) VALUES (?,0) ON CONFLICT(user_id) DO NOTHING", params: [userId] },
    { sql: "UPDATE ledger_versions SET revision=CASE WHEN revision=? THEN revision ELSE NULL END WHERE user_id=?",
      params: [sync.version,userId] },
  ];
}

export async function runPlanBatch(db, statements) {
  try {
    await db.batch(statements);
  } catch (error) {
    if (/revision|foreign key|unique|duplicate key|constraint failed/i.test(error.message)) throw conflict();
    throw error;
  }
}

// If another writer updates the row, the NOT NULL constraint aborts the entire batch.
export const nextRevision = "revision = CASE WHEN revision = ? THEN revision + 1 ELSE NULL END";

export async function savePlan(userId, body, method) {
  const db = await getDb();
  const create = method === "POST";
  const id = create ? body.plan_id ?? randomUUID() : body.plan_id;
  if (!validKey(id)) throw new Error("无效的计划编号");
  const current = await db.get("SELECT * FROM bill_plans WHERE user_id = ? AND plan_id = ?", [userId, id]);
  if (!create && (!current || current.revision !== body.revision)) throw conflict();
  const cycle = current && await db.get("SELECT * FROM bill_cycles WHERE user_id=? AND plan_id=?", [userId, id]);
  if (create && !current && body.plan_id && await db.get("SELECT rule_id FROM bill_cycles WHERE user_id=? AND skipped_plan_id=?", [userId, id])) {
    throw conflict();
  }
  if (method === "DELETE") {
    if (cycle) throw new Error("周期计划请使用跳过本期或停止周期");
    const r = await db.run(`DELETE FROM bill_plans WHERE user_id = ? AND plan_id = ? AND revision = ?
        AND NOT EXISTS (SELECT 1 FROM bill_payments WHERE user_id = ? AND plan_id = ?)
        AND NOT EXISTS (SELECT 1 FROM bill_plans WHERE user_id = ? AND covered_by = ?)`,
      [userId, id, current.revision, userId, id, userId, id]);
    if (!r.changes) throw new Error("有关联的结算记录或固定支出，无法删除此计划");
    return { ok: true };
  }
  const row = {
    plan_id: id, kind: body.kind, title: String(body.title ?? "").trim(), due_date: body.due_date,
    statement_date: body.statement_date || null, credit_id: body.credit_id ? Number(body.credit_id) : null,
    covered_by: body.covered_by || null, amount_cents: planMoney(body.amount_yuan),
    paid_cents: planMoney(body.paid_yuan ?? "0"),
  };
  validatePlan(row);
  if (cycle && (create || row.due_date.slice(0, 7) !== cycle.cycle_month || row.paid_cents !== current.paid_cents)) {
    throw new Error("本期仅可在同月内调整日期，实收实付请通过收付款登记");
  }
  if (create && current) {
    if (Object.entries(row).every(([key, value]) => current[key] === value)) return { ok: true, plan_id: id, deduplicated: true };
    throw conflict();
  }
  if (row.credit_id) {
    if (!await db.get("SELECT id FROM credit_accounts WHERE user_id = ? AND id = ?", [userId, row.credit_id])) {
      throw new Error("信用账户不存在");
    }
    if (await db.get("SELECT plan_id FROM bill_plans WHERE user_id = ? AND credit_id = ? AND due_date = ? AND plan_id <> ?",
        [userId, row.credit_id, row.due_date, id])) throw new Error("该账户在这一天已有账单，请直接编辑原账单");
    if (!cycle && await db.get(`SELECT c.plan_id FROM bill_cycles c JOIN bill_plans b
        ON b.user_id=c.user_id AND b.plan_id=c.plan_id WHERE c.user_id=? AND b.credit_id=? AND c.cycle_month=?`,
        [userId, row.credit_id, row.due_date.slice(0, 7)])) throw new Error("该月已有周期账单，请直接调整本期");
  }
  if (current && (row.kind !== current.kind || row.credit_id !== current.credit_id)) {
    throw new Error("已有计划不能更换类型或信用账户");
  }
  if (current && (row.paid_cents !== current.paid_cents || row.covered_by) &&
      await db.get("SELECT payment_id FROM bill_payments WHERE user_id = ? AND plan_id = ? AND reversed_on IS NULL", [userId, id])) {
    throw new Error("已有结算明细，请通过结算或撤销调整金额");
  }
  const statements = [];
  if (row.covered_by || row.kind === "credit") {
    const parent = row.covered_by
      ? await db.get("SELECT * FROM bill_plans WHERE user_id = ? AND plan_id = ? AND kind = 'credit'", [userId, row.covered_by])
      : row;
    if (!parent) throw new Error("请选择已登记的信用账单");
    const sum = await db.get("SELECT SUM(amount_cents) AS total_cents FROM bill_plans WHERE user_id = ? AND covered_by = ? AND plan_id <> ?",
      [userId, parent.plan_id, id]);
    if ((sum.total_cents ?? 0) + (row.covered_by ? row.amount_cents : 0) > parent.amount_cents) {
      throw new Error("并入的固定支出合计不能超过账单总额");
    }
    if (row.covered_by) statements.push({
      sql: `UPDATE bill_plans SET ${nextRevision} WHERE user_id = ? AND plan_id = ?`,
      params: [parent.revision, userId, parent.plan_id],
    });
  }
  const fields = ["title", "due_date", "statement_date", "covered_by", "amount_cents", "paid_cents"];
  const values = fields.map(k => row[k]);
  statements.push(create ? {
    sql: `INSERT INTO bill_plans (user_id, plan_id, kind, credit_id, ${fields.join(", ")}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [userId, id, row.kind, row.credit_id, ...values],
  } : {
    sql: `UPDATE bill_plans SET ${fields.map(k => k + " = ?").join(", ")}, ${nextRevision} WHERE user_id = ? AND plan_id = ?`,
    params: [...values, current.revision, userId, id],
  });
  if (cycle) statements.push({
    sql: "UPDATE bill_cycles SET customized=1 WHERE user_id=? AND plan_id=?", params: [userId, id],
  });
  await runPlanBatch(db, statements);
  return { ok: true, plan_id: id };
}
