import { archiveHealth, readPage } from "./pages.mjs";
import { summaryFields } from "./archive.mjs";
import { portfolio } from "./portfolio.mjs";
import { getDb } from "./db.mjs";
import { getLocalDateString, getNowTimestampString } from "./money.mjs";
import { forecastCash, readPlanning } from "./planning.mjs";
import { ensureRecurring } from "./recurring.mjs";

import { stockTotals } from "./items.mjs";
export { woolPnl as computeWoolActualPnl } from "./items.mjs";

const offsetDay = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0,10);

// An unused benefit remains valid through its expiry date. On the following
// Beijing day recognise the cost once, without mutating the claim or its backup.
async function benefitTotals(db, user, today, horizon) {
  return db.get(`SELECT
    SUM(CASE WHEN usable=1 THEN face_value_cents ELSE 0 END) AS pending_cents,
    SUM(CASE WHEN usable=1 THEN cost_cents ELSE 0 END) AS pending_cost_cents,
    SUM(CASE WHEN usable=1 AND expires_on<=? THEN 1 ELSE 0 END) AS cnt,
    MIN(CASE WHEN usable=1 THEN expires_on END) AS first_expiry,
    SUM(CASE WHEN benefit_kind='saving' THEN actual_income_cents ELSE 0 END) AS saving_cents,
    SUM(CASE WHEN benefit_kind='cashback' THEN actual_income_cents ELSE 0 END) AS cashback_cents,
    SUM(CASE WHEN usable=1 THEN 0 WHEN status='sold' THEN actual_pnl_cents ELSE -cost_cents END) AS realized_cents,
    SUM(CASE WHEN status='sold' AND COALESCE(redeemed_on,record_date)=? THEN actual_pnl_cents
      WHEN status!='sold' AND (expires_on=? OR (status='expired' AND expires_on IS NULL AND record_date=?))
      THEN -cost_cents ELSE 0 END) AS today_cents
    FROM (SELECT *, CASE WHEN status='pending' AND (expires_on IS NULL OR expires_on>=?) THEN 1 ELSE 0 END AS usable
      FROM wool_records WHERE user_id=? AND deleted=0) AS claims`,
    [horizon,today,offsetDay(today,-1),today,today,user]);
}

function woolMetrics(wo) {
  return {
    woolTodayBalanceCents: wo.today_cents ?? 0,
    woolTotalRealizedPnlCents: wo.realized_cents ?? 0,
    woolPendingFaceValueCents: wo.pending_cents ?? 0,
    woolPendingCostCents: wo.pending_cost_cents ?? 0,
    woolSavingCents: wo.saving_cents ?? 0, woolCashbackCents: wo.cashback_cents ?? 0,
    woolExpiring: wo.cnt ?? 0, woolFirstExpiry: wo.cnt ? wo.first_expiry : null,
  };
}

// A page write invalidates its result and the balance versions used by the
// next entry form. No trend, inventory, forecast or statement history here.
export async function getPageUpdate(adapter,user,today,scope,query) {
  const db = adapter.readBatch ? dashboardReader(adapter) : adapter;
  const page = await readPage(db,user,today,scope,query);
  if (query.get("refresh") !== "1") return page;
  if (scope === "history") return {...page,metrics:{
    hasTodaySnapshot:!!page.archive.todaySaved,todaySnapshotUpdatedAt:page.archive.todaySaved,
  }};
  const [funds,credits,claims,bills,budgets] = await Promise.all([
    db.all("SELECT id,revision,balance_cents,updated_at FROM fund_accounts WHERE user_id=? AND ledger_since IS NOT NULL",[user]),
    db.all("SELECT id,revision,current_debt_cents,remaining_limit_cents,surplus_cents,updated_at FROM credit_accounts WHERE user_id=? AND ledger_since IS NOT NULL",[user]),
    scope==="wool" ? benefitTotals(db,user,today,offsetDay(today,7)) : null,
    scope==="expenses" ? db.all(`SELECT plan_id,credit_id,title,due_date,revision,amount_cents-paid_cents AS remaining_cents
      FROM bill_plans WHERE user_id=? AND kind='credit' AND amount_cents>paid_cents ORDER BY due_date,plan_id`,[user]) : null,
    scope==="expenses" ? db.all("SELECT month,amount_cents FROM monthly_budgets WHERE user_id=? ORDER BY month",[user]) : null,
  ]);
  const budget = budgets?.find(b=>b.month===today.slice(0,7));
  return {...page,balances:{funds,credits},metrics:claims ? woolMetrics(claims) :
    (budget ? {monthlyBudgetCents:budget.amount_cents} : {}),...(bills ? {openCreditBills:bills,monthlyBudgets:budgets} : {})};
}

export function investmentDay(account) {
  if (account.investment_since) return account.pnl_day;
  if (account.price_day) return account.price_day;
  const time = Number(account.auto_sync) ? account.quote_updated_at : account.updated_at;
  return String(time || "").slice(0, 10);
}

export async function seedDefaultAccountsForNewUser(userId) {
  const db = await getDb();
  const now = getNowTimestampString();
  await db.batch([
    {
      sql: `INSERT INTO credit_accounts
        (user_id, category, bank_or_platform, card_alias, credit_limit_cents, current_debt_cents, sort_order, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
      params: [userId, "huabei", "花呗", "蚂蚁花呗", 10, now],
    },
    {
      sql: `INSERT INTO credit_accounts
        (user_id, category, bank_or_platform, card_alias, credit_limit_cents, current_debt_cents, sort_order, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
      params: [userId, "baitiao", "京东白条", "京东白条", 20, now],
    },
    {
      sql: `INSERT INTO fund_accounts
        (user_id, category, name, balance_cents, daily_pnl_cents, sort_order, updated_at)
       VALUES (?, ?, ?, 0, 0, ?, ?)`,
      params: [userId, "stock", "股票账户", 10, now],
    },
    {
      sql: `INSERT INTO fund_accounts
        (user_id, category, name, balance_cents, daily_pnl_cents, sort_order, updated_at)
       VALUES (?, ?, ?, 0, 0, ?, ?)`,
      params: [userId, "fund", "支付宝基金", 20, now],
    },
    {
      sql: `INSERT INTO fund_accounts
        (user_id, category, name, balance_cents, daily_pnl_cents, sort_order, updated_at)
       VALUES (?, ?, ?, 0, 0, ?, ?)`,
      params: [userId, "debit_card", "储蓄卡", 30, now],
    },
    {
      sql: `INSERT INTO fund_accounts
        (user_id, category, name, balance_cents, daily_pnl_cents, sort_order, updated_at)
       VALUES (?, ?, ?, 0, 0, ?, ?)`,
      params: [userId, "wechat_pay", "微信零钱", 40, now],
    },
  ]);
}

// All backup collections use stable ordering. Bound remote query responses
// without truncating a full export. The caller verifies the ledger revision.
function backupReader(source) {
  return { ...source, async all(sql, params) {
    const rows = [];
    const pageSize = sql.includes("FROM daily_snapshots") ? 64 : 512;
    for (;;) {
      const page = await source.all(sql + " LIMIT ? OFFSET ?", [...params,pageSize,rows.length]);
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  } };
}

// Each dashboard gets its own queue. Independent SELECTs issued in the same
// turn share one remote round trip. Dependent pagination reads run afterwards.
function dashboardReader(db) {
  let queue = [];
  async function flush() {
    const batch = queue;
    queue = [];
    try {
      const rows = batch.length === 1 ? [await db.all(batch[0].sql, batch[0].params)] :
        await db.readBatch(batch);
      if (rows.length !== batch.length) throw Error("账本查询结果不完整");
      batch.forEach(({resolve}, i) => resolve(rows[i]));
    } catch (error) {
      for (const item of batch) item.reject(error);
    }
  }
  const all = (sql, params = []) => new Promise((resolve,reject) => {
    queue.push({sql,params,resolve,reject});
    if (queue.length === 1) queueMicrotask(flush);
  });
  return {dialect:db.dialect, all, get:async (sql,params) => (await all(sql,params))[0]};
}

export async function getDashboardPayload(user, targetDate, scope = "full", query = new URLSearchParams(), source) {
  const adapter = source ?? await getDb();
  const batchable = ["overview","accounts","expenses","bills","history","wool","stockpile","flow","review"].includes(scope);
  const db = batchable && adapter.readBatch ? dashboardReader(adapter) :
    scope === "backup" && adapter.dialect !== "sqlite" ? backupReader(adapter) : adapter;
  const today = targetDate || getLocalDateString();

  const full = scope === "full" || scope === "backup";
  // Read the primary screens at one watermark. A write from the journal
  // can request its exact filters instead of the default first page.
  const navigation = scope === "overview" && !targetDate && ["1","journal"].includes(query.get("navigation"));
  const loadRules = navigation || full || scope === "bills";
  if (scope !== "capture" && scope !== "backup") await ensureRecurring(adapter, user.id);
  const history = scope === "history" && query.get("trend") === "all";
  const paged = (scope === "history" && !history) || scope === "wool" || (scope === "expenses" && query.has("page"));
  const context = scope === "statements";
  const loadExpenses = full || context || (scope === "expenses" && !paged);
  const limit = full || context ? "" : " LIMIT 10";
  const loadWool = full;
  const loadStock = full || scope === "stockpile";
  const horizon = offsetDay(today, 7);
  const [
    accountOwner,
    creditAccounts,
    fundAccounts,
    woolRecords,
    stockpileItems,
    expenseRecords,
    snapshots,
    planning,
    recurringRules,
    billCycles,
    entryTemplates,
    cashTransactions,
    statementBatches,
    statementRows,
    income, investmentEvents, wo, itemEvents, valuationChanges, reviewGoals, expense, pageData, archive, firstJournal,
  ] = await Promise.all([
    db.get("SELECT id, username, stockpile_valuation_mode, monthly_budget_cents, home_layout, home_revision FROM users WHERE id = ?", [user.id]),
    db.all(
      `SELECT * FROM credit_accounts
       WHERE user_id = ?
       ORDER BY
         CASE category
           WHEN 'credit_card' THEN 1
           WHEN 'huabei' THEN 2
           WHEN 'baitiao' THEN 3
           ELSE 4
         END,
         sort_order ASC, id ASC`,
      [user.id]
    ),
    db.all(
      `SELECT * FROM fund_accounts
       WHERE user_id = ?
       ORDER BY
         CASE category
           WHEN 'stock' THEN 1
           WHEN 'fund' THEN 2
           WHEN 'debit_card' THEN 3
           WHEN 'wechat_pay' THEN 4
           ELSE 5
         END,
         sort_order ASC, id ASC`,
      [user.id]
    ),
    loadWool ? db.all(
      `SELECT * FROM wool_records WHERE user_id=? ${full ? "" : "AND deleted=0"}
       ORDER BY COALESCE(redeemed_on,record_date) DESC,id DESC`, [user.id]) : [],
    db.all(`SELECT * FROM stockpile_items WHERE user_id=? ${full ? "" : "AND deleted=0"} ORDER BY id DESC`, [user.id]),
    paged ? [] : db.all(
      `SELECT ${context ? "expense_date,amount_cents,note" : "*"} FROM daily_expenses WHERE user_id=?
        ${loadExpenses ? "" : "AND expense_date BETWEEN ? AND ?"}
        ORDER BY expense_date DESC,id DESC ${loadExpenses ? limit : "LIMIT 5"}`,
      loadExpenses ? [user.id] : [user.id,today.slice(0,7)+"-01",today.slice(0,7)+"-31"]),
    db.all(
      `SELECT ${full ? "*" : history ? "id,snapshot_date,net_worth_cents,net_worth_change_cents,prev_snapshot_date,daily_investment_pnl_cents,daily_expense_cents,wool_daily_balance_cents,updated_at" : summaryFields}
       FROM daily_snapshots WHERE user_id=?
       ${full || history ? "ORDER BY snapshot_date ASC" : "AND snapshot_date<=? ORDER BY snapshot_date DESC LIMIT "+(scope==="overview" ? 90 : 2)}`,
      full || history ? [user.id] : [user.id,today]),
    readPlanning(db, user.id, today, full ? "full" : navigation ? "bills" : scope),
    loadRules ? db.all("SELECT * FROM recurring_rules WHERE user_id=? ORDER BY stopped_on, title, rule_id", [user.id]) : [],
    loadRules ? db.all("SELECT * FROM bill_cycles WHERE user_id=? ORDER BY rule_id, cycle_month", [user.id]) : [],
    scope === "capture" ? [] : db.all(`SELECT * FROM entry_templates WHERE user_id=? ${full ? "" : "AND deleted=0"}
      ORDER BY title, template_id`, [user.id]),
    loadExpenses ? db.all(`SELECT ${context ? "transaction_id,kind,mode,posted_on,amount_cents,note,fund_id,credit_id,reversed_on" : "*"} FROM cash_transactions WHERE user_id = ?
      ORDER BY posted_on DESC, created_at DESC, transaction_id${limit}`, [user.id]) : [],
    loadExpenses ? db.all("SELECT * FROM statement_batches WHERE user_id=? ORDER BY created_at DESC, batch_id"+limit, [user.id]) : [],
    loadExpenses ? db.all("SELECT * FROM statement_rows WHERE user_id=? ORDER BY batch_id, line_no"+limit, [user.id]) : [],
    db.get(`SELECT SUM(amount_cents) AS total_cents,
      SUM(CASE WHEN posted_on = ? THEN amount_cents ELSE 0 END) AS today_cents
      FROM cash_transactions WHERE user_id = ? AND kind = 'income' AND reversed_on IS NULL
      AND posted_on >= ? AND posted_on < ?`, [today, user.id, today.slice(0, 7) + "-01", today.slice(0, 7) + "-32"]),
    navigation || full || scope === "accounts" || scope === "capture" ?
      db.all("SELECT * FROM investment_events WHERE user_id=? ORDER BY fund_id,seq_no", [user.id]) : [],
    benefitTotals(db, user.id, today, horizon),
    loadStock || loadWool ? db.all(`SELECT * FROM item_events WHERE user_id=?
      ${full ? "" : loadWool ? "AND kind IN ('saving','cashback')" : "AND kind IN ('in','consume','sale')"}
      ORDER BY item_key,seq_no`, [user.id]) : [],
    loadStock ? db.all("SELECT * FROM valuation_changes WHERE user_id=? ORDER BY seq_no DESC", [user.id]) : [],
    full || history || scope === "overview" ? db.all(`SELECT period,worth_cents,surplus_cents,revision
      FROM review_goals WHERE user_id=? ${full ? "" : "AND period IN (?,?)"} ORDER BY period`,
      full ? [user.id] : [user.id, today.slice(0,4), today.slice(0,7)]) : [],
    db.get(`SELECT SUM(CASE WHEN expense_date=? THEN amount_cents ELSE 0 END) AS today_cents,
      SUM(amount_cents) AS total_cents,SUM(CASE WHEN is_large=0 THEN amount_cents ELSE 0 END) AS regular_cents
      FROM daily_expenses WHERE user_id=? AND expense_date BETWEEN ? AND ?`,
      [today,user.id,today.slice(0,7)+"-01",today.slice(0,7)+"-31"]),
    paged ? readPage(db,user.id,today,scope,query) : null,
    scope==="overview" || history ? archiveHealth(db,user.id,today) : null,
    navigation ? readPage(db,user.id,today,"expenses",query.get("navigation") === "journal" ? query : new URLSearchParams()) : null,
  ]);

  const freshUser = accountOwner || user;
  const goalSurplus = {};
  if ((scope === "overview" || history) && reviewGoals.some(g => g.surplus_cents)) {
    const year = today.slice(0,4), month = today.slice(0,7);
    const totals = await db.get(`SELECT SUM(net) AS year_cents,
      SUM(CASE WHEN posted_on>=? THEN net ELSE 0 END) AS month_cents
      FROM (SELECT posted_on,CASE WHEN kind='expense' THEN -amount_cents ELSE amount_cents END AS net
        FROM cash_transactions WHERE user_id=? AND posted_on BETWEEN ? AND ? AND reversed_on IS NULL
        AND mode='account' AND kind IN ('income','expense','refund')) AS confirmed`,
      [month+"-01",user.id,year+"-01-01",today]);
    goalSurplus[year] = totals.year_cents ?? 0;
    goalSurplus[month] = totals.month_cents ?? 0;
  }
  const byFund = new Map();
  for (const event of investmentEvents) {
    if (!byFund.has(event.fund_id)) byFund.set(event.fund_id, []);
    byFund.get(event.fund_id).push(event);
  }
  const portfolios = [];
  if (!full && !history) snapshots.reverse();

  let totalDebtCents = 0;
  let creditSurplusCents = 0;
  let totalCreditLimitCents = 0;
  let totalCreditRemainingCents = 0;
  for (const acc of creditAccounts) {
    totalDebtCents += Number(acc.current_debt_cents);
    creditSurplusCents += acc.surplus_cents;
    if (acc.category === "credit_card") {
      totalCreditLimitCents += Number(acc.credit_limit_cents);
      totalCreditRemainingCents += Number(acc.remaining_limit_cents ?? 0);
    }
  }

  let totalFundsCents = creditSurplusCents;
  let dailyInvestmentPnlCents = 0;
  let staleInvestmentCount = 0;
  let dailyInvestmentCount = 0;
  let referenceChangeCents = 0, referenceCount = 0;
  let stockBalanceCents = 0;
  let stockDailyPnlCents = 0;
  let fundBalanceCents = 0;
  let fundDailyPnlCents = 0;
  let cashBalanceCents = 0;

  for (const acc of fundAccounts) {
    const bal = Number(acc.balance_cents);
    const invested = acc.category === "stock" || acc.category === "fund";
    const tracked = !!acc.investment_since;
    const book = tracked && byFund.has(acc.id) ? portfolio(byFund.get(acc.id)) : null;
    if (book) portfolios.push({ fund_id: acc.id, ...book });
    const day = book?.calendar.find(d => d.day === today);
    const manual = !tracked && (acc.price_kind === "manual" || (!acc.price_kind && !acc.auto_sync));
    const current = investmentDay(acc) === today;
    // Older date-filtered full requests retain explicitly reported manual P&L.
    const reported = manual && (current || (targetDate && full)) && acc.daily_pnl_cents !== 0;
    const stale = invested && !reported && (tracked ?
      (book ? !day || day.pending : !current || (acc.shares_micros && acc.price_day !== today)) : true);
    const pnl = tracked ? day?.pnl ?? (current ? acc.daily_pnl_cents : 0) : reported ? acc.daily_pnl_cents : 0;
    const pending = Boolean(stale && (acc.shares_micros || (!tracked && (bal || acc.ticker))));
    if (pending) staleInvestmentCount++;
    if (invested && (reported || (tracked && (day || current) && (!pending || pnl)))) dailyInvestmentCount++;
    if (invested && !tracked && !reported && current && acc.value_change_cents != null) {
      referenceChangeCents += acc.value_change_cents;
      referenceCount++;
    }
    if (!full) {
      acc.pnl_pending = pending;
      acc.daily_pnl_cents = pnl;
    }
    totalFundsCents += bal;
    if (acc.category === "stock") {
      stockBalanceCents += bal;
      stockDailyPnlCents += pnl;
      dailyInvestmentPnlCents += pnl;
    } else if (acc.category === "fund") {
      fundBalanceCents += bal;
      fundDailyPnlCents += pnl;
      dailyInvestmentPnlCents += pnl;
    } else {
      cashBalanceCents += bal;
    }
  }

  const { cost: stockpileCostCents, market: stockpileMarketCents } = stockTotals(stockpileItems);
  const near = [];
  for (const item of stockpileItems) {
    if (item.deleted) continue;
    if (loadStock) {
      const { cost, market } = stockTotals([item]);
      item.rowCost = cost;
      item.rowMarket = market;
    }
    if (item.quantity > 0 && item.expires_on && item.expires_on <= horizon) near.push(item.expires_on);
  }
  const valuationMode = freshUser.stockpile_valuation_mode;
  const stockpileActiveValueCents =
    valuationMode === "market" ? stockpileMarketCents : stockpileCostCents;
  const stockpileUnrealizedPnlCents = stockpileMarketCents - stockpileCostCents;

  for (const w of woolRecords) {
    const expired = w.status === "pending" && w.expires_on && w.expires_on < today;
    w.effective_status = expired ? "expired" : w.status;
    w.effective_pnl_cents = expired ? -w.cost_cents : w.actual_pnl_cents;
    w.effective_day = w.redeemed_on || (w.effective_status === "expired" && w.expires_on
      ? offsetDay(w.expires_on,1) : w.record_date);
  }

  const netWorthCents = totalFundsCents - totalDebtCents + stockpileActiveValueCents;

  // 每日消费（独立流量指标，不二次扣减净资产）
  const currentMonth = today.slice(0, 7);
  const expenseTodayCents = expense.today_cents ?? 0;
  const expenseMonthTotalCents = expense.total_cents ?? 0;
  const expenseMonthRegularCents = expense.regular_cents ?? 0;

  const daysElapsed = Math.max(1, Number(today.slice(8, 10)) || 1);
  const expenseMonthDailyAvgCents = Math.round(expenseMonthRegularCents / daysElapsed);
  const defaultBudgetCents = Number(freshUser.monthly_budget_cents ?? 0);
  const monthlyBudgetCents = planning.monthlyBudgets.find(row => row.month === currentMonth)?.amount_cents ?? defaultBudgetCents;
  const forecast = forecastCash(today, cashBalanceCents, creditAccounts, planning);

  let prevSnapshot = null;
  let todaySnapshot = null;
  for (const snap of snapshots) {
    if (snap.snapshot_date < today) {
      prevSnapshot = snap;
    } else if (snap.snapshot_date === today) {
      todaySnapshot = snap;
    }
  }

  const netWorthChangeCents = prevSnapshot
    ? netWorthCents - Number(prevSnapshot.net_worth_cents)
    : null;
  const prevSnapshotDate = prevSnapshot ? prevSnapshot.snapshot_date : null;

  return {
    user: {
      id: Number(freshUser.id),
      username: freshUser.username,
      stockpile_valuation_mode: valuationMode,
      monthly_budget_cents: defaultBudgetCents,
    },
    today,
    scope,
    homeLayout: JSON.parse(freshUser.home_layout),
    homeRevision: freshUser.home_revision,
    reviewGoals, goalSurplus,
    ...(full ? { archiveRuns: await db.all("SELECT archive_date,method,status,attempts,updated_at FROM archive_runs WHERE user_id=? ORDER BY archive_date",[user.id]) } : {}),
    ...(full || scope === "accounts" ? { investmentEvents, portfolios } : {}),
    ...(loadWool || loadStock ? { itemEvents } : {}),
    ...(loadStock ? { valuationChanges } : {}),
    ...(loadExpenses ? { cashTransactions, statementBatches, statementRows } : {}),
    forecast,
    openCreditBills: planning.billPlans.filter(p => p.kind === "credit" && p.amount_cents > p.paid_cents)
      .map(({ plan_id, credit_id, title, due_date, revision, amount_cents, paid_cents }) =>
        ({ plan_id, credit_id, title, due_date, revision, remaining_cents: amount_cents - paid_cents })),
    monthlyBudgets: planning.monthlyBudgets,
    entryTemplates,
    ...(navigation ? {navigation:{
      accounts:{investmentEvents, portfolios},
      bills:{billPlans:planning.billPlans, billPayments:planning.billPayments, recurringRules, billCycles},
      expenses:firstJournal,
      flow:{},
    }} : loadRules ? { billPlans: planning.billPlans, billPayments: planning.billPayments, recurringRules, billCycles } : {}),
    creditAccounts,
    fundAccounts,
    woolRecords: loadWool ? woolRecords : [],
    stockpileItems: loadStock ? stockpileItems : [],
    expenseRecords,
    snapshots,
    ...(archive ? {archive} : {}),
    ...pageData,
    metrics: {
      totalFundsCents,
      totalDebtCents,
      creditSurplusCents,
      totalCreditLimitCents,
      totalCreditRemainingCents,
      dailyInvestmentPnlCents,
      staleInvestmentCount, dailyInvestmentCount, referenceChangeCents, referenceCount,
      stockBalanceCents,
      stockDailyPnlCents,
      fundBalanceCents,
      fundDailyPnlCents,
      cashBalanceCents,
      stockpileCostCents,
      stockpileMarketCents,
      stockpileActiveValueCents,
      stockpileUnrealizedPnlCents,
      valuationMode,
      netWorthCents,
      netWorthChangeCents,
      prevSnapshotDate,
      hasTodaySnapshot: Boolean(todaySnapshot),
      todaySnapshotUpdatedAt: todaySnapshot?.updated_at || null,
      ...woolMetrics(wo),
      stockExpiring: near.filter(day => day >= today).length, stockExpired: near.filter(day => day < today).length,
      incomeTodayCents: income.today_cents ?? 0,
      incomeMonthTotalCents: income.total_cents ?? 0,
      expenseTodayCents,
      expenseMonthTotalCents,
      expenseMonthRegularCents,
      expenseMonthDailyAvgCents,
      monthlyBudgetCents,
      budgetRemainingCents: monthlyBudgetCents ? monthlyBudgetCents - expenseMonthTotalCents : null,
    },
  };
}
