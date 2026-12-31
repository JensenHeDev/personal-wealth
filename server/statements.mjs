import { problem } from "./messages.mjs";
import { createHash } from "node:crypto";
import { appendJournal, changeAccount, deltas, expenseCategories } from "./cash.mjs";
import { getDb } from "./db.mjs";
import { getLocalDateString, getNowTimestampString, validDate } from "./money.mjs";
import { conflict, runPlanBatch, validKey } from "./planning.mjs";

const sources = ["wechat", "alipay", "bank"];
const hashKey = key => typeof key === "string" && /^[0-9a-f]{64}$/.test(key);
const positive = value => Number.isSafeInteger(value) && value > 0;
const txId = (batch, line) => "stmt:" + batch + ":" + line;
const fingerprint = (source, rows) => createHash("sha256").update(JSON.stringify([source, rows.map(r =>
  [r.line_no, r.row_key, r.kind, r.posted_on, r.amount_cents, r.category, r.note, r.mode])])).digest("hex");
const insertBatch = (user, b) => ({
  sql: `INSERT INTO statement_batches (user_id,batch_id,source,fingerprint,row_count,created_at,reversed_on)
    VALUES (?,?,?,?,?,?,?)`,
  params: [user, b.batch_id, b.source, b.fingerprint, b.row_count, b.created_at, b.reversed_on],
});
const insertRow = (user, r) => ({
  sql: `INSERT INTO statement_rows (user_id,batch_id,line_no,row_key,transaction_id,active) VALUES (?,?,?,?,?,?)`,
  params: [user, r.batch_id, r.line_no, r.row_key, r.transaction_id, r.active],
});

function prepare(body, today) {
  const { rows, batch_id, source } = body;
  if (body.confirmed !== true || !sources.includes(source) || !Array.isArray(rows) || !rows.length || rows.length > 1000) {
    throw problem("statement.confirm");
  }
  const keys = new Set(), lines = new Set(), similar = new Set();
  const totals = { expense: 0, income: 0 };
  return rows.map(r => {
    const { line_no, row_key, kind, posted_on, amount_cents, category, note, mode, match_count } = r;
    if (!positive(line_no) || !hashKey(row_key) || keys.has(row_key) || lines.has(line_no)) {
      throw problem("statement.id");
    }
    keys.add(row_key);
    lines.add(line_no);
    if (!validDate(posted_on) || posted_on > today || !positive(amount_cents) || !["expense", "income"].includes(kind) ||
        !expenseCategories.includes(category) || (kind === "income" && category !== "other") ||
        !["account", "stats"].includes(mode) || typeof note !== "string" || note.length > 200 || note.includes("\0") ||
        !Number.isSafeInteger(match_count) || match_count < 0 || !Number.isSafeInteger(totals[kind] + amount_cents)) {
      throw problem("statement.row", { line_no });
    }
    totals[kind] += amount_cents;
    const signature = [posted_on, kind, amount_cents].join("/");
    if ((match_count || similar.has(signature)) && r.allow_similar !== true) throw problem("statement.duplicates");
    similar.add(signature);
    const account = mode === "account";
    return { batch_id, line_no, row_key, match_count, transaction_id: txId(batch_id, line_no), active: 1,
      kind, posted_on, amount_cents, category, note, mode, is_large: 0,
      fund_id: account ? body.fund_id ?? null : null, credit_id: account ? body.credit_id ?? null : null };
  }).sort((a, b) => a.line_no - b.line_no);
}

// Compare the preview to the live ledger *inside* the write transaction.
// Expenses include legacy entries and the budget projections of actual payments.
function matchGuard(user, row) {
  const query = row.kind === "expense"
    ? "SELECT COUNT(*) FROM daily_expenses WHERE user_id=? AND expense_date=? AND amount_cents=?"
    : "SELECT COUNT(*) FROM cash_transactions WHERE user_id=? AND posted_on=? AND amount_cents=? AND kind='income' AND reversed_on IS NULL";
  return {
    sql: `UPDATE statement_batches SET row_count=CASE WHEN (${query})=? THEN row_count ELSE NULL END
      WHERE user_id=? AND batch_id=?`,
    params: [user, row.posted_on, row.amount_cents, row.match_count, user, row.batch_id],
  };
}

async function postRows(db, statements, user, body, rows, reverse, today, now) {
  const linked = rows.filter(r => r.mode === "account");
  if (linked.length) {
    const { fund_id, credit_id } = linked[0];
    if ((fund_id !== null && !positive(fund_id)) || (credit_id !== null && !positive(credit_id)) ||
        !!fund_id === !!credit_id || linked.some(r => (credit_id && r.kind !== "expense") || (!reverse && r.posted_on !== today))) {
      throw problem("statement.today");
    }
    const total = linked.reduce((sum, r) => sum + (credit_id ? deltas(r).debt : deltas(r).fund), 0);
    if (reverse && ((body.fund_id ?? null) !== fund_id || (body.credit_id ?? null) !== credit_id)) throw conflict();
    await changeAccount(db, statements, user, !!credit_id, credit_id || fund_id,
      credit_id ? body.credit_revision : body.fund_revision, reverse ? -total : total, false, now);
  } else if (body.fund_id != null || body.credit_id != null) throw problem("statement.account");
  for (const r of rows) {
    if (reverse && r.refunded_cents) throw problem("statement.refunds");
    const { fund, debt } = deltas(r);
    appendJournal(statements, user, r, reverse, today, now, reverse ? -fund : fund, 0, reverse ? -debt : debt);
    if (!reverse) statements.push(insertRow(user, r));
  }
}

export async function saveStatement(user, body, reverse) {
  const db = await getDb(), id = body.batch_id;
  if (!validKey(id)) throw problem("statement.batch");
  const now = getNowTimestampString(), today = now.slice(0, 10);
  const rows = reverse ? null : prepare(body, today);
  const digest = reverse ? null : fingerprint(body.source, rows);
  const read = () => db.get("SELECT * FROM statement_batches WHERE user_id=? AND batch_id=?", [user, id]);
  const details = () => db.all(`SELECT t.* FROM statement_rows s JOIN cash_transactions t
    ON s.user_id=t.user_id AND s.transaction_id=t.transaction_id WHERE s.user_id=? AND s.batch_id=? ORDER BY s.line_no`, [user, id]);
  async function replay(batch) {
    if (!reverse) {
      if (batch.reversed_on || batch.fingerprint !== digest) throw conflict();
      const account = (await details()).find(r => r.mode === "account");
      if ((account?.fund_id ?? null) !== (body.fund_id ?? null) || (account?.credit_id ?? null) !== (body.credit_id ?? null)) throw conflict();
    }
    return { ok: true, batch_id: id, count: batch.row_count, deduplicated: true };
  }
  const saved = await read();
  if (reverse && !saved) throw conflict();
  if (saved && (!reverse || saved.reversed_on)) return replay(saved);
  const statements = [];
  try {
    if (reverse) {
      const entries = await details();
      if (entries.length !== saved.row_count || entries.some(t => t.reversed_on)) throw conflict();
      statements.push({
        sql: `UPDATE statement_batches SET reversed_on=?,row_count=CASE WHEN reversed_on IS NULL THEN row_count ELSE NULL END
          WHERE user_id=? AND batch_id=?`, params: [today, user, id],
      }, { sql: "UPDATE statement_rows SET active=0 WHERE user_id=? AND batch_id=?", params: [user, id] });
      await postRows(db, statements, user, body, entries, true, today, now);
    } else {
      statements.push(insertBatch(user, { batch_id: id, source: body.source, fingerprint: digest,
        row_count: rows.length, created_at: now, reversed_on: null }));
      for (const row of rows) statements.push(matchGuard(user, row));
      await postRows(db, statements, user, body, rows, false, today, now);
    }
    await runPlanBatch(db, statements);
  } catch (err) {
    const winner = await read();
    if (winner && (!reverse || winner.reversed_on)) return replay(winner);
    if (/row_count|statement_rows/i.test(err.message)) throw conflict();
    throw err;
  }
  return { ok: true, batch_id: id, count: reverse ? saved.row_count : rows.length };
}

export function validateStatements(data) {
  const ensure = ok => { if (!ok) throw problem("backup.statements"); };
  const pending = new Map((data.cashTransactions ?? []).filter(t => t.transaction_id.startsWith("stmt:")).map(t => [t.transaction_id, t]));
  if (!(data.schemaVersion >= 8)) return ensure(!pending.size && data.statementBatches === undefined && data.statementRows === undefined);
  const today = getLocalDateString(), active = new Set(), groups = new Map();
  for (const b of data.statementBatches) {
    ensure(validKey(b.batch_id) && !groups.has(b.batch_id) && sources.includes(b.source) && positive(b.row_count) &&
      b.row_count <= 1000 && hashKey(b.fingerprint) && typeof b.created_at === "string" &&
      /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(b.created_at) &&
      validDate(b.created_at.slice(0,10)) && b.created_at.slice(0,10) <= today &&
      (b.reversed_on === null || (validDate(b.reversed_on) && b.reversed_on >= b.created_at.slice(0,10) && b.reversed_on <= today)));
    groups.set(b.batch_id, { batch: b, rows: [], keys: new Set() });
  }
  for (const r of data.statementRows) {
    const group = groups.get(r.batch_id), tx = pending.get(r.transaction_id);
    ensure(group && tx && positive(r.line_no) && r.transaction_id === txId(r.batch_id, r.line_no) && hashKey(r.row_key) &&
      !group.keys.has(r.row_key) && r.active === Number(!group.batch.reversed_on) && !(r.active && active.has(r.row_key)) &&
      tx.reversed_on === group.batch.reversed_on && tx.created_at === group.batch.created_at &&
      ["expense","income"].includes(tx.kind) && tx.claim === null && !tx.is_large && tx.note.length <= 200 &&
      tx.posted_on <= tx.created_at.slice(0,10) && (tx.mode === "stats" || tx.posted_on === tx.created_at.slice(0,10)));
    group.keys.add(r.row_key);
    if (r.active) active.add(r.row_key);
    pending.delete(r.transaction_id);
    group.rows.push({ ...tx, line_no: r.line_no, row_key: r.row_key });
  }
  ensure(pending.size === 0);
  for (const { batch, rows } of groups.values()) {
    const linked = rows.filter(r => r.mode === "account");
    ensure(rows.length === batch.row_count && linked.every(r => r.fund_id === linked[0].fund_id && r.credit_id === linked[0].credit_id) &&
      fingerprint(batch.source, rows.sort((a,b) => a.line_no - b.line_no)) === batch.fingerprint);
  }
}

export function restoreStatements(data, user) {
  return [...(data.statementBatches ?? []).map(b => insertBatch(user, b)), ...(data.statementRows ?? []).map(r => insertRow(user, r))];
}
