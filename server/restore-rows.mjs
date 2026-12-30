import { VALID_CREDIT_CATEGORIES, VALID_FUND_CATEGORIES } from "./account-fields.mjs";
import { restoreItems } from "./item-backup.mjs";
import { restoreReviewSettings } from "./review-settings.mjs";
import { quantize } from "../public/js/position.js";
import { insertEvent } from "./investments.mjs";
import { indexAccounts, restorePlanning } from "./plan-backup.mjs";
import { expenseCategories as VALID_EXPENSE_CATEGORIES } from "./cash.mjs";
import { restoreCash } from "./cash-backup.mjs";
import { restoreStatements } from "./statements.mjs";
import { getLocalDateString } from "./money.mjs";

// Recreate projections and historical links without applying payments twice.
export function restoreRows(user, body, now) {
  const { fundAccounts, creditAccounts, expenseRecords, snapshots } = body;
  const mode = body.stockpileValuationMode;
  const budgetCents = body.monthlyBudgetCents;
  const stmts = [
    {
      sql: "UPDATE users SET stockpile_valuation_mode = ?, monthly_budget_cents = ? WHERE id = ?",
      params: [mode, budgetCents, user.id],
    },
    ...restoreReviewSettings(user.id, body),
    ...["archive_runs", "item_events", "valuation_changes", "investment_events", "checkin_receipts", "statement_rows", "statement_batches", "cash_transactions", "bill_payments", "bill_cycles", "recurring_rules",
      "entry_templates", "bill_plans", "monthly_budgets", "cash_reserves"].map(table => ({
      sql: `DELETE FROM ${table} WHERE user_id = ?`, params: [user.id],
    })),
    { sql: "DELETE FROM fund_accounts WHERE user_id = ?", params: [user.id] },
    { sql: "DELETE FROM credit_accounts WHERE user_id = ?", params: [user.id] },
    { sql: "DELETE FROM daily_expenses WHERE user_id = ?", params: [user.id] },
    { sql: "DELETE FROM wool_records WHERE user_id = ?", params: [user.id] },
    { sql: "DELETE FROM stockpile_items WHERE user_id = ?", params: [user.id] },
    { sql: "DELETE FROM daily_snapshots WHERE user_id = ?", params: [user.id] },
  ];

  for (const f of fundAccounts) {
    const cat = VALID_FUND_CATEGORIES.includes(f.category) ? f.category : "other";
    const name = String(f.name || "未命名账户").trim();
    stmts.push({
      sql: `INSERT INTO fund_accounts
        (user_id, category, name, balance_cents, daily_pnl_cents, ticker, shares,
         quote_nav_micros, quote_change_pct, quote_source, quote_updated_at, auto_sync, sort_order, updated_at, ledger_since, opening_cents,
         shares_micros, investment_since, price_kind, price_day, fetched_at, value_change_cents, pnl_day)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        user.id,
        cat,
        name,
        Math.round(Number(f.balance_cents || 0)),
        Math.round(Number(f.daily_pnl_cents || 0)),
        String(f.ticker || ""),
        Number(f.shares || 0),
        Math.round(Number(f.quote_nav_micros || 0)),
        Number(f.quote_change_pct || 0),
        String(f.quote_source || ""),
        String(f.quote_updated_at || ""),
        Number(f.auto_sync) ? 1 : 0,
        Math.round(Number(f.sort_order || 0)),
        String(f.updated_at || now),
        f.ledger_since ?? null, f.opening_cents ?? null,
        body.schemaVersion >= 9 ? f.shares_micros : quantize(f.shares || 0, 6),
        ...(body.schemaVersion >= 9 ? [f.investment_since, f.price_kind, f.price_day, f.fetched_at,
          f.value_change_cents ?? null, f.pnl_day] : [null, "", "", "", null, ""]),
      ],
    });
  }

  for (const c of creditAccounts) {
    const cat = VALID_CREDIT_CATEGORIES.includes(c.category) ? c.category : "other";
    const bank = String(c.bank_or_platform || "未命名机构").trim();
    const alias = String(c.card_alias || "").trim();
    stmts.push({
      sql: `INSERT INTO credit_accounts
        (user_id, category, bank_or_platform, card_alias, credit_limit_cents, remaining_limit_cents, current_debt_cents, sort_order, updated_at, ledger_since, opening_cents, surplus_cents)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        user.id,
        cat,
        bank,
        alias,
        Math.max(0, Math.round(Number(c.credit_limit_cents || 0))),
        Math.max(0, Math.round(Number(c.remaining_limit_cents || 0))),
        Math.max(0, Math.round(Number(c.current_debt_cents || 0))),
        Math.round(Number(c.sort_order || 0)),
        String(c.updated_at || now),
        c.ledger_since ?? null, c.opening_cents ?? null, c.surplus_cents ?? 0,
      ],
    });
  }

  stmts.push(...restorePlanning(body, user.id));
  for (const exp of expenseRecords) {
    const cat = VALID_EXPENSE_CATEGORIES.includes(exp.category) ? exp.category : "other";
    const dt = String(exp.expense_date || getLocalDateString()).slice(0, 10);
    stmts.push({
      sql: `INSERT INTO daily_expenses (user_id, expense_date, category, amount_cents, is_large, note, created_at, bill_payment_id, transaction_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        user.id,
        dt,
        cat,
        exp.amount_cents,
        Number(exp.is_large) ? 1 : 0,
        String(exp.note || ""),
        String(exp.created_at || now),
        exp.bill_payment_id ?? null,
        exp.transaction_id ?? (exp.bill_payment_id ? "bill:" + exp.bill_payment_id : null),
      ],
    });
  }

  stmts.push(...restoreCash(body, user.id));
  if (body.investmentEvents?.length) {
    const offsets = indexAccounts(fundAccounts);
    for (const e of body.investmentEvents) stmts.push(insertEvent(user.id, e, offsets));
  }
  stmts.push(...restoreStatements(body, user.id));
  stmts.push(...restoreItems(body, user.id, now));

  for (const r of body.archiveRuns || []) {
    stmts.push({sql:`INSERT INTO archive_runs(user_id,archive_date,status,method,attempts,updated_at)
      VALUES (?,?,?,?,?,?)`,params:[user.id,r.archive_date,r.status,r.method,r.attempts,r.updated_at]});
  }
  const ordered = [...snapshots].sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date));
  for (const [index, s] of ordered.entries()) {
    const dt = s.snapshot_date;
    const prev = ordered[index - 1];
    stmts.push({
      sql: `INSERT INTO daily_snapshots (
        user_id, snapshot_date, total_funds_cents, total_debt_cents,
        stockpile_cost_cents, stockpile_market_cents, stockpile_value_cents, stockpile_mode_used,
        net_worth_cents, daily_investment_pnl_cents, wool_daily_balance_cents, daily_expense_cents,
        detail_json, note, updated_at, prev_snapshot_date, net_worth_change_cents,
        origin, revision, first_json, daily_income_cents
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        user.id,
        dt,
        Math.round(Number(s.total_funds_cents || 0)),
        Math.round(Number(s.total_debt_cents || 0)),
        Math.round(Number(s.stockpile_cost_cents || 0)),
        Math.round(Number(s.stockpile_market_cents || 0)),
        Math.round(Number(s.stockpile_value_cents || 0)),
        s.stockpile_mode_used === "market" ? "market" : "cost",
        Math.round(Number(s.net_worth_cents || 0)),
        Math.round(Number(s.daily_investment_pnl_cents || 0)),
        Math.round(Number(s.wool_daily_balance_cents || 0)),
        Math.round(Number(s.daily_expense_cents || 0)),
        typeof s.detail_json === "string" ? s.detail_json : JSON.stringify(s.detail_json || {}),
        String(s.note || ""),
        String(s.updated_at || now),
        prev?.snapshot_date ?? null,
        prev ? s.net_worth_cents - prev.net_worth_cents : null,
        ...(body.schemaVersion >= 12 ? [s.origin,s.revision,s.first_json,s.daily_income_cents] : ["unknown",0,null,null]),
      ],
    });
  }
  return stmts;
}
