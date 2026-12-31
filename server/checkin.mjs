import { problem } from "./messages.mjs";
import { snapshotBatch, recordFailure } from "./archive.mjs";
import { createHash, randomUUID } from "node:crypto";
import { appendMovement, expenseCategories, netDebt } from "./cash.mjs";
import { getDb } from "./db.mjs";
import { getLocalDateString, getNowTimestampString, yuanToCents } from "./money.mjs";
import { conflict, nextRevision, planMoney, runPlanBatch, validKey } from "./planning.mjs";

function reconciliation(row, input, credit, observed, today) {
  const before = credit ? netDebt(row) : row.balance_cents;
  const diff = observed - before;
  const { claim } = input;
  if (!diff) return null;
  if (!["missing", "adjustment"].includes(claim) || !Number.isSafeInteger(diff)) {
    throw problem("checkin.claim");
  }
  if (claim === "missing" && credit && diff < 0) throw problem("checkin.debt");
  const kind = claim === "adjustment" ? "adjustment" : diff < 0 || credit ? "expense" : "income";
  const category = kind === "expense" ? input.category ?? "other" : "other";
  if (!expenseCategories.includes(category)) throw problem("cash.category");
  const note = String(input.note ?? "").trim();
  if (!note) throw problem("checkin.reason");
  return { transaction_id: randomUUID(), kind, mode: "account", posted_on: today, amount_cents: Math.abs(diff),
    fund_id: credit ? null : row.id, credit_id: credit ? row.id : null, category, is_large: 0, note,
    claim, before_cents: before, observed_cents: observed };
}

export async function applyCheckin(userId, body) {
  const db = await getDb();
  const batchId = body.batch_id ?? randomUUID();
  if (!validKey(batchId)) throw problem("checkin.id");
  // Receipts are local to this set of generated account IDs. An import resets
  // them, while the reconciliation evidence travels with the journal.
  const fingerprint = createHash("sha256").update(JSON.stringify(body, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)).digest("hex");
  const replay = async () => {
    const row = await db.get("SELECT * FROM checkin_receipts WHERE user_id = ? AND batch_id = ?", [userId, batchId]);
    if (!row) return null;
    if (row.fingerprint !== fingerprint) throw conflict();
    return { changed: row.changed, deduplicated: true };
  };
  const saved = await replay();
  if (saved) return saved;
  const statements = [], guards = [], guardParams = [];
  const today = getLocalDateString(), now = getNowTimestampString();
  if (body.posted_on != null && body.posted_on !== today) throw problem("checkin.date");
  let changed = 0;
  try {
    for (const key of ["funds", "credits"]) {
      const rows = body[key] ?? [];
      if (!Array.isArray(rows)) throw problem("checkin.list");
      if (!rows.length) continue;
      const credit = key === "credits";
      const table = credit ? "credit_accounts" : "fund_accounts";
      const entries = await db.all(`SELECT * FROM ${table} WHERE user_id = ?`, [userId]);
      const existing = new Map(entries.map(row => [row.id, row]));
      for (const input of rows) {
        const row = existing.get(Number(input.id));
        if (!row) throw conflict();
        existing.delete(row.id);
        if (row.investment_since) throw problem("checkin.price");
        if (row.ledger_since && input.revision == null) throw problem("checkin.version");
        // Legacy clients can initialize untouched accounts only.
        if ((input.revision ?? 0) !== row.revision) throw conflict();
        const card = credit && row.category === "credit_card";
        const useRemaining = card && input.remaining_limit_yuan !== undefined;
        const amount = !credit ? input.balance_yuan : useRemaining ? input.remaining_limit_yuan : input.current_debt_yuan;
        const signed = credit && row.ledger_since && !card && String(amount).trim().startsWith("-");
        const value = signed ? -planMoney(String(amount).trim().slice(1)) : planMoney(amount);
        const rest = card ? row.credit_limit_cents - value : 0;
        if (row.ledger_since) {
          const tx = reconciliation(row, input, credit, useRemaining ? rest : value, today);
          if (!tx) continue;
          if (!body.batch_id || body.posted_on !== today) throw problem("checkin.confirm");
          await appendMovement(db, statements, userId, tx, { [credit ? "credit_revision" : "fund_revision"]: row.revision }, false, today);
        } else {
          const invested = row.category === "stock" || row.category === "fund";
          const fields = credit ? "remaining_limit_cents = ?, current_debt_cents = ?" : "balance_cents = ?, daily_pnl_cents = ?";
          const params = credit ? [card ? (useRemaining ? value : Math.max(0, rest)) : 0, useRemaining ? Math.max(0, rest) : value]
            : [value, invested ? yuanToCents(input.daily_pnl_yuan, true) : 0];
          statements.push({
            sql: `UPDATE ${table} SET ${fields}, ${invested ? "price_kind='manual', price_day=?, value_change_cents=?, quote_nav_micros=0, quote_change_pct=0, quote_source='', quote_updated_at='', fetched_at=''," : ""} updated_at = ?, ${nextRevision} WHERE id = ? AND user_id = ?`,
            params: [...params, ...(invested ? [today, value - row.balance_cents] : []), now, row.revision, row.id, userId],
          });
          // A concurrent deletion otherwise turns an UPDATE into a silent no-op.
          guards.push(`EXISTS (SELECT 1 FROM ${table} WHERE user_id = ? AND id = ? AND revision = ?)`);
          guardParams.push(userId, row.id, row.revision + 1);
        }
        changed++;
      }
    }
    if (changed || body.saveSnapshot) {
      statements.push({
        sql: `INSERT INTO checkin_receipts (user_id, batch_id, fingerprint, changed)
          VALUES (?, ?, ?, ${guards.length ? "CASE WHEN " + guards.join(" AND ") + " THEN CAST(? AS INTEGER) ELSE NULL END" : "?"})`,
        params: [userId, batchId, fingerprint, ...guardParams, changed],
      });
      if (body.saveSnapshot) statements.push(...await snapshotBatch(db,userId,today,"checkin"));
      await runPlanBatch(db, statements);
    }
  } catch (error) {
    const winner = await replay();
    if (winner) return winner;
    if (body.saveSnapshot && statements.some(s => s.sql.includes("INSERT INTO daily_snapshots")) && error.status !== 409) {
      await recordFailure(db,userId,today,"checkin");
      throw problem("checkin.save");
    }
    throw error;
  }
  return { changed };
}
