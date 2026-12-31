import { problem } from "./messages.mjs";
import { appendMovement, billKind, getTransaction } from "./cash.mjs";
import { getDb } from "./db.mjs";
import { getLocalDateString } from "./money.mjs";
import { conflict, draftGuard, nextRevision, planMoney, runPlanBatch, validKey } from "./planning.mjs";

export async function settlePlan(userId, body, reverse = false, sync = null) {
  const db = await getDb();
  const { plan_id: planId, payment_id: paymentId } = body;
  if (!validKey(paymentId) || !validKey(planId)) throw problem("payment.id");
  const [plan, saved] = await Promise.all([
    db.get("SELECT * FROM bill_plans WHERE user_id = ? AND plan_id = ?", [userId, planId]),
    db.get("SELECT * FROM bill_payments WHERE user_id = ? AND payment_id = ?", [userId, paymentId]),
  ]);
  if (sync?.probe && !saved) return { found: false };
  if (!plan || plan.covered_by || (reverse && !saved) || (saved && saved.plan_id !== planId)) throw conflict();
  const mode = reverse ? saved.mode : body.mode;
  const fundId = reverse ? saved.fund_id : (body.fund_id ? Number(body.fund_id) : null);
  const amount = reverse ? saved.amount_cents : planMoney(body.amount_yuan);
  if (!["account", "counted"].includes(mode) || (mode === "account" ? !Number.isSafeInteger(fundId) : fundId !== null)) {
    throw problem("payment.account");
  }
  if (saved && (!reverse || saved.reversed_on)) {
    if (saved.mode !== mode || saved.fund_id !== fundId || saved.amount_cents !== amount || (!reverse && saved.reversed_on)) throw conflict();
    return { ok: true, deduplicated: true };
  }
  if (!reverse && plan.kind === "income" && body.received !== true &&
      await db.get("SELECT rule_id FROM bill_cycles WHERE user_id=? AND plan_id=?", [userId, planId])) {
    throw problem("payment.confirm");
  }
  if (plan.revision !== body.revision) throw conflict();
  const delta = reverse ? -amount : amount;
  const paid = plan.paid_cents + delta;
  if (!amount || paid < 0 || paid > plan.amount_cents) throw problem("payment.amount");

  const today = getLocalDateString();
  const statements = [
    ...draftGuard(userId, sync, today, mode),
    { sql: `UPDATE bill_plans SET paid_cents = ?, ${nextRevision} WHERE user_id = ? AND plan_id = ?`,
      params: [paid, plan.revision, userId, planId] },
    reverse ? {
      sql: "UPDATE bill_payments SET reversed_on = ? WHERE user_id = ? AND payment_id = ?",
      params: [today, userId, paymentId],
    } : {
      sql: `INSERT INTO bill_payments (user_id, payment_id, plan_id, amount_cents, posted_on, mode, fund_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [userId, paymentId, planId, amount, today, mode, fundId],
    },
  ];
  try {
    if (mode === "account") {
      const tx = reverse ? await getTransaction(db, userId, "bill:" + paymentId) : {
        transaction_id: "bill:" + paymentId, bill_payment_id: paymentId, kind: billKind(plan.kind),
        fund_id: fundId, credit_id: plan.credit_id, mode, posted_on: today, amount_cents: amount,
        category: "other", is_large: 0, note: plan.title,
      };
      if (!tx) throw conflict();
      await appendMovement(db, statements, userId, tx, body, reverse, today);
    }
    await runPlanBatch(db, statements);
  } catch (error) {
    const winner = await db.get("SELECT * FROM bill_payments WHERE user_id = ? AND payment_id = ?", [userId, paymentId]);
    if (winner && !!winner.reversed_on === reverse && winner.plan_id === planId && winner.mode === mode &&
        winner.fund_id === fundId && winner.amount_cents === amount) return { ok: true, deduplicated: true };
    throw error;
  }
  return { ok: true };
}
