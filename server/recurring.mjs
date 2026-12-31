import { problem } from "./messages.mjs";
import { randomUUID } from "node:crypto";
import { getDb } from "./db.mjs";
import { getLocalDateString, validDate } from "./money.mjs";
import { conflict, nextRevision, planMoney, runPlanBatch, validKey, validMonth, validatePlan } from "./planning.mjs";

const pad = n => String(n).padStart(2, "0");
const shiftMonth = (month, n) => {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + n);
  return date.toISOString().slice(0, 7);
};
const dayIn = (month, day) => {
  const last = new Date(month + "-01T00:00:00Z");
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return month + "-" + pad(Math.min(day, last.getUTCDate()));
};

// Always anchor to the original day. An April 30 or February 28 must not
// change the next 31st. Compare the two nominal days before clamping them.
export function cycleDates(rule, month) {
  const statementMonth = rule.statement_day > rule.due_day ? shiftMonth(month, -1) : month;
  return {
    due_date: dayIn(month, rule.due_day),
    statement_date: rule.statement_day ? dayIn(statementMonth, rule.statement_day) : null,
  };
}

export const ruleFields = ["kind", "title", "amount_cents", "first_month", "due_day", "statement_day", "remind_days", "end_date"];

export function validateRule(rule) {
  const day = n => Number.isInteger(n) && n >= 1 && n <= 31;
  if (!validMonth(rule.first_month) || rule.first_month < "1900-01" || rule.first_month > "9998-12" ||
      !day(rule.due_day) || (rule.kind === "credit" ? !day(rule.statement_day) : rule.statement_day !== null) ||
      !Number.isInteger(rule.remind_days) || rule.remind_days < 0 || rule.remind_days > 29) {
    throw problem("schedule.fields");
  }
  const dates = cycleDates(rule, rule.first_month);
  if (rule.end_date !== null && (!validDate(rule.end_date) || rule.end_date < dates.due_date)) {
    throw problem("schedule.end");
  }
  validatePlan({ ...rule, ...dates, plan_id: rule.rule_id, paid_cents: 0, covered_by: null });
}

const readRule = (db, userId, id) => db.get("SELECT * FROM recurring_rules WHERE user_id = ? AND rule_id = ?", [userId, id]);
const compare = (a, b) => ["credit_id", ...ruleFields].every(k => a[k] === b[k]);
const touch = (userId, rule) => ({
  sql: `UPDATE recurring_rules SET ${nextRevision} WHERE user_id = ? AND rule_id = ?`,
  params: [rule.revision, userId, rule.rule_id],
});

async function readCycles(db, userId, id) {
  return db.all(`SELECT c.*, b.title, b.due_date, b.statement_date, b.amount_cents, b.revision,
    CASE WHEN b.paid_cents > 0 OR b.covered_by IS NOT NULL
      OR EXISTS (SELECT 1 FROM bill_payments p WHERE p.user_id=c.user_id AND p.plan_id=c.plan_id)
      OR EXISTS (SELECT 1 FROM bill_plans f WHERE f.user_id=c.user_id AND f.covered_by=c.plan_id)
      THEN 1 ELSE 0 END AS locked
    FROM bill_cycles c LEFT JOIN bill_plans b ON b.user_id=c.user_id AND b.plan_id=c.plan_id
    WHERE c.user_id = ? AND c.rule_id = ?`, [userId, id]);
}

// A skipped month still owns its slot. An already registered credit bill
// takes precedence over an estimate, even if its due day was moved by a bank.
async function materialize(db, userId, rule, cycles, today, editing = false) {
  const byMonth = new Map(cycles.map(c => [c.cycle_month, c]));
  const manual = rule.credit_id ? await db.all(`SELECT b.due_date FROM bill_plans b
    LEFT JOIN bill_cycles c ON c.user_id=b.user_id AND c.plan_id=b.plan_id
    WHERE b.user_id=? AND b.credit_id=? AND (c.rule_id IS NULL OR c.rule_id<>?)`, [userId, rule.credit_id, rule.rule_id]) : [];
  const occupied = new Set(manual.map(b => b.due_date.slice(0, 7)));
  const changes = [];
  // Preserve overdue items, per-occurrence overrides and payment history.
  if (editing) for (const c of cycles) {
    if (!c.plan_id || c.due_date < today || Number(c.locked)) continue;
    const dates = cycleDates(rule, c.cycle_month);
    const due = c.customized ? c.due_date : dates.due_date;
    if (rule.stopped_on || (rule.end_date && due > rule.end_date)) {
      changes.push(
        { sql: `UPDATE bill_plans SET ${nextRevision} WHERE user_id=? AND plan_id=?`, params: [c.revision, userId, c.plan_id] },
        { sql: "DELETE FROM bill_cycles WHERE user_id=? AND plan_id=?", params: [userId, c.plan_id] },
        { sql: "DELETE FROM bill_plans WHERE user_id=? AND plan_id=?", params: [userId, c.plan_id] },
      );
    } else if (!c.customized && (c.title !== rule.title || c.amount_cents !== rule.amount_cents ||
        c.due_date !== due || c.statement_date !== dates.statement_date)) {
      changes.push({
        sql: `UPDATE bill_plans SET title=?, amount_cents=?, due_date=?, statement_date=?, ${nextRevision}
          WHERE user_id=? AND plan_id=?`,
        params: [rule.title, rule.amount_cents, due, dates.statement_date, c.revision, userId, c.plan_id],
      });
    }
  }
  if (rule.stopped_on) return changes;
  const horizon = shiftMonth(today.slice(0, 7), 2);
  const last = rule.first_month > horizon ? rule.first_month : horizon;
  for (let month = rule.first_month; month <= last; month = shiftMonth(month, 1)) {
    if (byMonth.has(month) || occupied.has(month)) continue;
    const { due_date, statement_date } = cycleDates(rule, month);
    if (rule.end_date && due_date > rule.end_date) break;
    const id = randomUUID();
    changes.push({
      sql: `INSERT INTO bill_plans (user_id,plan_id,kind,title,due_date,statement_date,credit_id,amount_cents)
        VALUES (?,?,?,?,?,?,?,?)`,
      params: [userId, id, rule.kind, rule.title, due_date, statement_date, rule.credit_id, rule.amount_cents],
    }, {
      sql: "INSERT INTO bill_cycles (user_id,rule_id,cycle_month,plan_id) VALUES (?,?,?,?)",
      params: [userId, rule.rule_id, month, id],
    });
  }
  return changes;
}

// Refresh on real ledger access, independently of any historical dashboard
// date. A concurrent edit/skip/stop invalidates the whole computed batch.
export async function ensureRecurring(db, userId, today = getLocalDateString(), retry = true) {
  const rules = await db.all("SELECT * FROM recurring_rules WHERE user_id=? AND stopped_on IS NULL ORDER BY rule_id", [userId]);
  if (!rules.length) return;
  const cycles = await db.all("SELECT rule_id,cycle_month FROM bill_cycles WHERE user_id=?", [userId]);
  const batch = [];
  for (const rule of rules) {
    const changes = await materialize(db, userId, rule, cycles.filter(c => c.rule_id === rule.rule_id), today);
    if (changes.length) batch.push(touch(userId, rule), ...changes);
  }
  if (!batch.length) return;
  try {
    await runPlanBatch(db, batch);
  } catch (error) {
    if (retry && error.status === 409) return ensureRecurring(db, userId, today, false);
    throw error;
  }
}

async function skipOnce(db, userId, rule, body, cycles) {
  const c = cycles.find(row => row.cycle_month === body.cycle_month);
  if (!validKey(body.plan_id) || !c) throw conflict();
  if (c.skipped_plan_id === body.plan_id) return { ok: true, deduplicated: true };
  if (c.plan_id !== body.plan_id || c.revision !== body.plan_revision || rule.revision !== body.revision) throw conflict();
  if (Number(c.locked)) throw problem("schedule.skip");
  await runPlanBatch(db, [
    touch(userId, rule),
    { sql: `UPDATE bill_plans SET ${nextRevision} WHERE user_id=? AND plan_id=?`, params: [c.revision, userId, c.plan_id] },
    { sql: "UPDATE bill_cycles SET skipped_plan_id=plan_id, plan_id=NULL, customized=0 WHERE user_id=? AND plan_id=?",
      params: [userId, c.plan_id] },
    { sql: "DELETE FROM bill_plans WHERE user_id=? AND plan_id=?", params: [userId, c.plan_id] },
  ]);
  return { ok: true };
}

export async function saveRecurring(userId, body, method) {
  const db = await getDb();
  const today = getLocalDateString();
  const id = body.rule_id;
  if (!validKey(id)) throw problem("schedule.id");
  const current = await readRule(db, userId, id);
  if (!current && method !== "POST") throw conflict();
  const stop = method === "DELETE";
  if (stop && current.stopped_on) return { ok: true, deduplicated: true };
  if (method === "PATCH") return skipOnce(db, userId, current, body, await readCycles(db, userId, id));
  if (current?.stopped_on) throw conflict();
  const rule = stop ? { ...current, stopped_on: today } : {
    rule_id: id, title: String(body.title ?? "").trim(), kind: body.kind, amount_cents: planMoney(body.amount_yuan),
    credit_id: body.credit_id ? Number(body.credit_id) : null, first_month: body.first_month,
    due_day: body.due_day, statement_day: body.statement_day ?? null, remind_days: body.remind_days ?? 3,
    end_date: body.end_date || null, stopped_on: null,
  };
  validateRule(rule);
  if (current && !stop && compare(current, rule)) return { ok: true, rule_id: id, deduplicated: true };
  if (current && (method === "POST" || body.revision !== current.revision ||
      current.first_month !== rule.first_month || current.kind !== rule.kind || current.credit_id !== rule.credit_id)) throw conflict();
  if (rule.credit_id && !stop) {
    if (!await db.get("SELECT id FROM credit_accounts WHERE user_id=? AND id=?", [userId, rule.credit_id])) {
      throw problem("plan.credit");
    }
    if (await db.get("SELECT rule_id FROM recurring_rules WHERE user_id=? AND credit_id=? AND stopped_on IS NULL AND rule_id<>?",
        [userId, rule.credit_id, id])) throw problem("schedule.exists");
  }
  const values = ruleFields.map(k => rule[k]);
  const head = current ? {
    sql: `UPDATE recurring_rules SET ${ruleFields.map(k => k + "=?").join(",")}, stopped_on=?, ${nextRevision}
      WHERE user_id=? AND rule_id=?`,
    params: [...values, rule.stopped_on, current.revision, userId, id],
  } : {
    sql: `INSERT INTO recurring_rules (user_id,rule_id,credit_id,${ruleFields.join(",")}) VALUES (?,?,?,${values.map(() => "?")})`,
    params: [userId, id, rule.credit_id, ...values],
  };
  const cycles = current ? await readCycles(db, userId, id) : [];
  const changes = await materialize(db, userId, rule, cycles, today, !!current);
  try {
    await runPlanBatch(db, [head, ...changes]);
  } catch (error) {
    const saved = await readRule(db, userId, id);
    if (saved && (stop ? saved.stopped_on : !saved.stopped_on && compare(saved, rule))) return { ok: true, rule_id: id, deduplicated: true };
    throw error;
  }
  return { ok: true, rule_id: id };
}
