import { getDb } from "./db.mjs";
import { getLocalDateString, getNowTimestampString, validDate } from "./money.mjs";
import { conflict, draftGuard, nextRevision, planMoney, runPlanBatch, validKey } from "./planning.mjs";

export const expenseCategories = ["dining", "shopping", "transport", "housing", "entertainment", "medical", "social", "other"];
export const isCash = fund => ["debit_card", "wechat_pay", "other"].includes(fund?.category);
export const billKind = kind => ({ credit: "repayment", fixed: "expense", income: "income" })[kind];
export const netDebt = c => c.current_debt_cents - c.surplus_cents;
const getAccount = (db, user, credit, id) => db.get(
  `SELECT * FROM ${credit ? "credit_accounts" : "fund_accounts"} WHERE user_id = ? AND id = ?`, [user, id]);
export const getTransaction = (db, user, id) => db.get(
  "SELECT * FROM cash_transactions WHERE user_id = ? AND transaction_id = ?", [user, id]);

export async function enableLedger(userId, body) {
  const db = await getDb();
  const credit = body.credit_id != null;
  if (credit === (body.fund_id != null)) throw new Error("请选择一个账户");
  const row = await getAccount(db, userId, credit, Number(credit ? body.credit_id : body.fund_id));
  if (!row || (!credit && !isCash(row))) throw new Error("请选择现金或信用账户");
  const opening = planMoney(body.opening_yuan);
  const replay = current => {
    if (current?.ledger_since === body.ledger_since && current?.opening_cents === opening) return { ok: true, deduplicated: true };
    throw conflict();
  };
  if (row.ledger_since) return replay(row);
  if (body.ledger_since !== getLocalDateString()) throw new Error("请刷新后按北京时间今天开启流水");
  if (row.revision !== (credit ? body.credit_revision : body.fund_revision) ||
      opening !== (credit ? netDebt(row) : row.balance_cents)) throw conflict();
  if (credit && row.category === "credit_card" && row.credit_limit_cents - row.remaining_limit_cents !== opening) {
    throw new Error("授信、剩余额度和欠款不一致，请先核对信用卡");
  }
  const updated = await db.run(`UPDATE ${credit ? "credit_accounts" : "fund_accounts"} SET ledger_since = ?, opening_cents = ?,
    revision = revision + 1, updated_at = ? WHERE user_id = ? AND id = ? AND revision = ? AND ledger_since IS NULL`,
    [body.ledger_since, opening, getNowTimestampString(), userId, row.id, row.revision]);
  return updated.changes ? { ok: true } : replay(await getAccount(db, userId, credit, row.id));
}

// Debt is positive when owed. A refund after repayment can leave a credit
// balance, kept separately from both outstanding debt and spendable cash.
export function deltas(tx) {
  const amount = tx.amount_cents;
  const change = tx.kind === "adjustment" ? tx.observed_cents - tx.before_cents
    : ["income", "refund"].includes(tx.kind) ? amount : -amount;
  return {
    fund: tx.fund_id ? change : 0,
    target: tx.to_fund_id ? amount : 0,
    debt: !tx.credit_id ? 0 : tx.kind === "adjustment" ? change : tx.kind === "expense" ? amount : -amount,
  };
}

export async function changeAccount(db, statements, userId, credit, id, revision, delta, allowManual, now, repayment = false) {
  if (!id) return 0;
  const row = await getAccount(db, userId, credit, id);
  if (!row || (!credit && !isCash(row))) throw new Error("请选择有效的现金或信用账户");
  if (!allowManual && !row.ledger_since) throw new Error("请先为账户开启流水，或选择仅统计");
  if (row.revision !== revision) throw conflict();
  const balance = (credit ? netDebt(row) : row.balance_cents) + delta;
  if (!Number.isSafeInteger(balance) || (!credit && balance < 0)) throw new Error("账户可用余额不足或金额超出范围");
  if (credit) {
    const card = row.category === "credit_card";
    const remaining = card ? Math.max(0, row.credit_limit_cents - balance) : 0;
    if (!Number.isSafeInteger(remaining) || (card && row.ledger_since && balance > row.credit_limit_cents)) {
      throw new Error("超出信用卡可用额度，请先核对欠款");
    }
    if (balance < 0 && (!row.ledger_since || repayment)) throw new Error("还款超过账户欠款，请先核对负债余额");
    statements.push({
      sql: `UPDATE credit_accounts SET current_debt_cents = ?, surplus_cents = ?, remaining_limit_cents = ?,
        updated_at = ?, ${nextRevision} WHERE user_id = ? AND id = ?`,
      params: [Math.max(0, balance), Math.max(0, -balance), remaining, now, revision, userId, id],
    });
  } else {
    statements.push({
      sql: `UPDATE fund_accounts SET balance_cents = ?, updated_at = ?, ${nextRevision} WHERE user_id = ? AND id = ?`,
      params: [balance, now, revision, userId, id],
    });
  }
  return row.ledger_since ? delta : 0;
}

export const transactionFields = ["transaction_id", "kind", "mode", "posted_on", "amount_cents", "category",
  "note", "is_large", "bill_payment_id", "original_id", "claim", "before_cents", "observed_cents",
  "ledger_delta_cents", "to_delta_cents", "debt_delta_cents", "created_at", "reversed_on", "refunded_cents", "revision"];

// Build one batch with any bill, reconciliation or refund updates. Only
// movements after activation count towards the opening-balance invariant.
export async function appendMovement(db, statements, userId, tx, versions, reverse, today) {
  const timestamp = new Date();
  const now = getNowTimestampString(timestamp) + "." + String(timestamp.getMilliseconds()).padStart(3, "0");
  const factor = reverse ? -1 : 1;
  const { fund, target, debt } = deltas(tx);
  if (reverse && tx.reversed_on) throw conflict();
  if (reverse && tx.refunded_cents) throw new Error("请先撤销原消费的所有退款");
  if (reverse && versions.transaction_revision != null && tx.revision !== versions.transaction_revision) throw conflict();
  if (tx.kind === "refund") {
    const original = await getTransaction(db, userId, tx.original_id);
    if (!original || original.reversed_on || original.kind !== "expense") throw conflict();
    if (versions.original_revision != null && versions.original_revision !== original.revision) throw conflict();
    const total = original.refunded_cents + tx.amount_cents * factor;
    if (total > original.amount_cents || total < 0) throw new Error("累计退款不能超过原消费金额");
    statements.push({
      sql: `UPDATE cash_transactions SET refunded_cents = ?, ${nextRevision} WHERE user_id = ? AND transaction_id = ?`,
      params: [total, original.revision, userId, original.transaction_id],
    });
  }
  const cashDelta = await changeAccount(db, statements, userId, false, tx.fund_id, versions.fund_revision,
    factor * fund, !!tx.bill_payment_id || tx.kind === "refund", now);
  const targetDelta = await changeAccount(db, statements, userId, false, tx.to_fund_id, versions.to_fund_revision,
    factor * target, false, now);
  const debtDelta = await changeAccount(db, statements, userId, true, tx.credit_id, versions.credit_revision,
    factor * debt, !!tx.bill_payment_id, now, tx.kind === "repayment" && !reverse);
  appendJournal(statements, userId, tx, reverse, today, now, cashDelta, targetDelta, debtDelta);
}

// A statement changes a single account once, but still posts each journal entry
// and budget projection through the same path as a manual movement.
export function appendJournal(statements, userId, tx, reverse, today, now, cashDelta, targetDelta, debtDelta) {
  const id = tx.transaction_id;
  if (reverse) {
    statements.push({
      sql: `UPDATE cash_transactions SET reversed_on = ?, ledger_delta_cents = ledger_delta_cents + ?,
        to_delta_cents = to_delta_cents + ?, debt_delta_cents = debt_delta_cents + ?, ${nextRevision}
        WHERE user_id = ? AND transaction_id = ?`,
      params: [today, cashDelta, targetDelta, debtDelta, tx.revision, userId, id],
    });
  } else {
    const row = { ...tx, ledger_delta_cents: cashDelta, to_delta_cents: targetDelta, debt_delta_cents: debtDelta,
      created_at: now, refunded_cents: 0, revision: 0 };
    const fields = [...transactionFields, "fund_id", "to_fund_id", "credit_id"];
    statements.push({
      sql: `INSERT INTO cash_transactions (user_id, ${fields.join(", ")}) VALUES (?, ${fields.map(() => "?").join(", ")})`,
      params: [userId, ...fields.map(key => row[key] ?? null)],
    });
  }
  if (tx.kind === "expense" || tx.kind === "refund") {
    statements.push(reverse ? {
      sql: "DELETE FROM daily_expenses WHERE user_id = ? AND transaction_id = ?", params: [userId, id],
    } : {
      sql: `INSERT INTO daily_expenses (user_id, expense_date, category, amount_cents, note, is_large,
        created_at, bill_payment_id, transaction_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [userId, tx.posted_on, tx.category, tx.kind === "refund" ? -tx.amount_cents : tx.amount_cents,
        tx.note, tx.is_large, now, tx.bill_payment_id ?? null, id],
    });
  }
}

function accountId(value) {
  if (value == null) return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("无效的账户编号");
  return id;
}

async function manualTransaction(db, userId, body, today, retry) {
  const { transaction_id, kind, posted_on } = body;
  const amount = planMoney(body.amount_yuan);
  if (!amount || !["expense", "income", "refund", "repayment", "transfer"].includes(kind)) {
    throw new Error("请选择收支类型并填写大于 0 的金额");
  }
  if (!validDate(posted_on) || posted_on > today) throw new Error("日期无效，未来收支请先登记计划");
  const tx = { transaction_id, kind, posted_on, mode: body.mode, fund_id: accountId(body.fund_id),
    to_fund_id: accountId(body.to_fund_id), credit_id: accountId(body.credit_id), amount_cents: amount,
    note: String(body.note ?? "").trim(), category: kind === "expense" ? body.category : "other",
    is_large: kind === "expense" && body.is_large ? 1 : 0, bill_payment_id: null, original_id: body.original_id ?? null, claim: null };
  if (kind === "refund") {
    if (typeof tx.original_id !== "string") throw new Error("请选择原消费");
    const original = await getTransaction(db, userId, tx.original_id);
    if (!original || original.kind !== "expense" || original.reversed_on || posted_on < original.posted_on) {
      throw new Error("原消费不存在、已撤销或退款早于消费");
    }
    for (const key of ["fund_id", "credit_id", "mode"]) {
      if (tx[key] != null && tx[key] !== original[key]) throw new Error("退款只能原路退回");
      tx[key] = original[key];
    }
    tx.category = original.category;
    tx.is_large = original.is_large;
  } else if (tx.original_id !== null) throw new Error("只有退款可以关联原消费");
  if (!expenseCategories.includes(tx.category)) throw new Error("无效的消费分类");
  if (tx.mode === "account" && !retry && posted_on !== today) throw new Error("补记往日收支请选择仅统计，避免重复改变余额");
  if (!validAccounts(tx)) throw new Error("请选择匹配的流水账户，转出和转入账户必须不同");
  return tx;
}

export function validAccounts(tx) {
  const { fund_id: fund, to_fund_id: target, credit_id: credit, kind, mode } = tx;
  if (mode === "stats") return !fund && !target && !credit && ["expense", "income", "refund"].includes(kind);
  if (mode !== "account") return false;
  if (kind === "transfer") return !!fund && !!target && fund !== target && !credit;
  if (target) return false;
  if (kind === "repayment") return !!fund && !!credit;
  if (kind === "income") return !!fund && !credit;
  return !!fund !== !!credit;
}

export async function recordCash(userId, body, reverse = false, sync = null) {
  const db = await getDb();
  const id = body.transaction_id;
  if (!validKey(id)) throw new Error("请提供有效的流水编号，账单收付请从账单页撤销");
  const today = getLocalDateString();
  const saved = await getTransaction(db, userId, id);
  if (sync?.probe && !saved) return { found: false };
  const tx = reverse ? saved : await manualTransaction(db, userId, body, today, !!saved);
  if (!tx || tx.bill_payment_id) throw conflict();
  function replay(row) {
    if (reverse ? !row.reversed_on : row.reversed_on || Object.keys(tx).some(key => row[key] !== tx[key])) throw conflict();
    return { ok: true, transaction_id: id, deduplicated: true };
  }
  if (saved && (!reverse || saved.reversed_on)) return replay(saved);
  const statements = draftGuard(userId, sync, today, tx.mode);
  try {
    await appendMovement(db, statements, userId, tx, body, reverse, today);
    await runPlanBatch(db, statements);
  } catch (error) {
    const winner = await getTransaction(db, userId, id);
    if (winner && (!reverse || winner.reversed_on)) return replay(winner);
    throw error;
  }
  return { ok: true, transaction_id: id };
}
