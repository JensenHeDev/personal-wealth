import { problem } from "./messages.mjs";
import { billKind, deltas, expenseCategories, isCash, netDebt, transactionFields, validAccounts } from "./cash.mjs";
import { importPaymentHistory } from "./migrations.mjs";
import { getLocalDateString, validDate } from "./money.mjs";
import { indexAccounts } from "./plan-backup.mjs";
import { validKey } from "./planning.mjs";

function ensure(condition) {
  if (!condition) throw problem("backup.cash");
}

// A v5 repayment already changed the debt. Attach its credit ID without
// replaying money or treating that account as an activated ledger.
function transactions(data) {
  if (data.schemaVersion >= 6) return data.cashTransactions;
  const plans = new Map(data.billPlans.map(p => [p.plan_id, p.credit_id]));
  const credits = new Map(data.billPayments.map(p => [p.payment_id, plans.get(p.plan_id)]));
  return data.cashTransactions.map(tx => {
    ensure(["expense", "income", "repayment"].includes(tx.kind) && (tx.kind !== "repayment" || tx.bill_payment_id) &&
      tx.credit_id == null && tx.to_fund_id == null && tx.original_id == null && tx.claim == null);
    return { ...tx, credit_id: credits.get(tx.bill_payment_id) ?? null, to_fund_id: null, original_id: null,
      before_cents: null, observed_cents: null, claim: null, revision: 0, refunded_cents: 0, to_delta_cents: 0, debt_delta_cents: 0 };
  });
}

function validateClaim(tx) {
  if (tx.claim === null) {
    ensure(tx.kind !== "adjustment" && tx.before_cents === null && tx.observed_cents === null);
    return;
  }
  const diff = tx.observed_cents - tx.before_cents;
  ensure(Number.isSafeInteger(tx.observed_cents) && Number.isSafeInteger(tx.before_cents) &&
    tx.mode === "account" && !tx.bill_payment_id && tx.note.trim() && Math.abs(diff) === tx.amount_cents &&
    (tx.credit_id || (tx.observed_cents >= 0 && tx.before_cents >= 0)));
  if (tx.claim === "adjustment") ensure(tx.kind === "adjustment");
  else ensure(tx.claim === "missing" && !(tx.credit_id && diff < 0) &&
    tx.kind === (diff < 0 || tx.credit_id ? "expense" : "income"));
}

export function validateCashBackup(data) {
  const v6 = data.schemaVersion >= 6;
  if (!v6) ensure(data.creditAccounts.every(c => c.ledger_since == null && c.opening_cents == null && !c.surplus_cents));
  if (!v6 && data.schemaVersion !== 5) {
    ensure(data.cashTransactions === undefined && data.fundAccounts.every(f => f.ledger_since == null && f.opening_cents == null)
      && data.expenseRecords.every(e => e.transaction_id == null));
    return;
  }
  const today = getLocalDateString();
  const funds = new Map(data.fundAccounts.map(f => [f.id, f]));
  const credits = new Map(data.creditAccounts.map(c => [c.id, c]));
  const balances = new Map();
  for (const row of [...funds.values(), ...credits.values()]) {
    const credit = credits.get(row.id) === row;
    if (credit && v6) ensure(Number.isSafeInteger(row.surplus_cents) && row.surplus_cents >= 0 &&
      row.current_debt_cents >= 0 && (!row.surplus_cents || (!row.current_debt_cents && row.ledger_since)));
    if ((credit && !v6) || (row.ledger_since === null && row.opening_cents === null)) continue;
    ensure(validDate(row.ledger_since) && row.ledger_since <= today && Number.isSafeInteger(row.opening_cents) && row.opening_cents >= 0);
    if (!credit) ensure(isCash(row) && !row.auto_sync && row.balance_cents >= 0);
    else {
      ensure(["credit_card", "huabei", "baitiao", "other"].includes(row.category));
      if (row.category === "credit_card") ensure(row.credit_limit_cents >= row.opening_cents &&
        row.remaining_limit_cents >= 0 && row.credit_limit_cents - row.remaining_limit_cents === netDebt(row));
      else ensure(row.credit_limit_cents === 0 && row.remaining_limit_cents === 0);
    }
    balances.set(row, BigInt(row.opening_cents));
  }
  const plans = new Map(data.billPlans.map(p => [p.plan_id, p]));
  const payments = new Map(data.billPayments.filter(p => p.mode === "account").map(p => [p.payment_id, p]));
  const expenses = new Map(), refunds = new Map();
  const rows = transactions(data);
  const byId = new Map(rows.map(tx => [tx.transaction_id, tx]));
  ensure(byId.size === rows.length);
  for (const tx of rows) {
    const { transaction_id: id, bill_payment_id: bill, posted_on: date, reversed_on: reversed } = tx;
    ensure(typeof tx.created_at === "string" && validDate(date) && date <= today && tx.amount_cents > 0 && typeof tx.note === "string" &&
      (reversed === null || (validDate(reversed) && reversed >= date && reversed <= today)) &&
      Number.isSafeInteger(tx.revision) && tx.revision >= 0 && validAccounts(tx));
    ensure(expenseCategories.includes(tx.category) && [0, 1].includes(tx.is_large) &&
      ((["expense", "refund"].includes(tx.kind) && !bill) || (tx.category === "other" && !tx.is_large)));
    validateClaim(tx);
    if (bill !== null) {
      const p = payments.get(bill);
      const plan = p && plans.get(p.plan_id);
      ensure(p && id === "bill:" + bill && tx.mode === "account" && tx.kind === billKind(plan.kind) &&
        plan.credit_id === tx.credit_id && p.fund_id === tx.fund_id && p.posted_on === date &&
        p.reversed_on === reversed && p.amount_cents === tx.amount_cents);
      payments.delete(bill);
    } else ensure((validKey(id) || (data.schemaVersion >= 10 && /^(perk|lot):/.test(id)) ||
      (data.schemaVersion >= 9 && typeof id === "string" && id.startsWith("inv:")) || (data.schemaVersion >= 8 && typeof id === "string" && id.startsWith("stmt:"))) &&
      ["expense", "income", "transfer", "repayment", "refund", "adjustment"].includes(tx.kind));

    const original = byId.get(tx.original_id);
    if (tx.kind === "refund") {
      ensure(original?.kind === "expense" && original.posted_on <= date &&
        (!original.reversed_on || (reversed && reversed <= original.reversed_on)) &&
        ["mode", "fund_id", "credit_id", "category", "is_large"].every(key => tx[key] === original[key]));
      if (!reversed) refunds.set(tx.original_id, (refunds.get(tx.original_id) ?? 0) + tx.amount_cents);
    } else ensure(tx.original_id === null);
    function checkLeg(accounts, accountId, delta, signed) {
      if (accountId === null) return ensure(delta === 0);
      const row = accounts.get(accountId);
      ensure(row && (accounts !== funds || isCash(row)));
      if (tx.claim && accounts === credits && row.category === "credit_card") {
        ensure(tx.before_cents <= row.credit_limit_cents && tx.observed_cents <= row.credit_limit_cents);
      }
      const start = row.ledger_since;
      const manual = bill || original?.bill_payment_id;
      if (!start) return ensure(manual && delta === 0);
      // A same-day bill can be on either side of activation.
      if (!manual || date > start) ensure(date >= start && delta === (reversed ? 0 : signed));
      else if (!reversed) ensure(delta === 0 || (date === start && delta === signed));
      else if (reversed < start) ensure(delta === 0);
      else ensure(delta === -signed || ((date === start || reversed === start) && delta === 0));
      balances.set(row, balances.get(row) + BigInt(delta));
    }
    const { fund, target, debt } = deltas(tx);
    checkLeg(funds, tx.fund_id, tx.ledger_delta_cents, fund);
    checkLeg(funds, tx.to_fund_id, tx.to_delta_cents, target);
    checkLeg(credits, tx.credit_id, tx.debt_delta_cents, debt);
    if (!reversed && ["expense", "refund"].includes(tx.kind)) expenses.set(id, tx);
  }
  for (const tx of rows) ensure(tx.refunded_cents === (refunds.get(tx.transaction_id) ?? 0) && tx.refunded_cents <= tx.amount_cents);
  for (const row of data.expenseRecords) {
    if (row.transaction_id == null) {
      ensure(row.bill_payment_id == null);
      continue;
    }
    const tx = expenses.get(row.transaction_id);
    ensure(tx && tx.posted_on === row.expense_date && (tx.kind === "refund" ? -tx.amount_cents : tx.amount_cents) === row.amount_cents &&
      tx.category === row.category && tx.is_large === row.is_large && tx.note === row.note && tx.bill_payment_id === row.bill_payment_id);
    expenses.delete(row.transaction_id);
  }
  ensure(!payments.size && !expenses.size);
  for (const [row, balance] of balances) ensure(balance === BigInt(credits.get(row.id) === row ? netDebt(row) : row.balance_cents));
}

export function restoreCash(data, userId) {
  if (data.schemaVersion === 4) return [
    { sql: importPaymentHistory + " AND p.user_id = ?", params: [userId] },
    { sql: `UPDATE cash_transactions SET credit_id = (SELECT b.credit_id FROM bill_plans b JOIN bill_payments p
        ON b.user_id = p.user_id AND b.plan_id = p.plan_id WHERE p.user_id = ? AND p.payment_id = cash_transactions.bill_payment_id)
        WHERE user_id = ? AND kind = 'repayment'`, params: [userId, userId] },
  ];
  if (!(data.schemaVersion >= 5)) return [];
  const funds = indexAccounts(data.fundAccounts), credits = indexAccounts(data.creditAccounts);
  return [...transactions(data)].sort((a,b) => Number(!!a.original_id) - Number(!!b.original_id)).map(tx => {
    const params = [userId, ...transactionFields.map(key => tx[key])];
    function lookup(id, credit = false) {
      if (id === null) return "NULL";
      params.push(userId, (credit ? credits : funds).get(id));
      return `(SELECT id FROM ${credit ? "credit_accounts" : "fund_accounts"} WHERE user_id = ? ORDER BY id LIMIT 1 OFFSET ?)`;
    }
    return {
      sql: `INSERT INTO cash_transactions (user_id, ${transactionFields.join(", ")}, fund_id, to_fund_id, credit_id)
        VALUES (?, ${transactionFields.map(() => "?").join(", ")}, ${lookup(tx.fund_id)}, ${lookup(tx.to_fund_id)}, ${lookup(tx.credit_id, true)})`,
      params,
    };
  });
}
