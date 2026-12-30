import { restoreSchema } from "./restore-schema.mjs";

// Older bill payments already affected balances. Only build their audit trail.
export const importPaymentHistory = `INSERT INTO cash_transactions
  (user_id, transaction_id, kind, mode, fund_id, posted_on, amount_cents, category, note,
   is_large, bill_payment_id, reversed_on, ledger_delta_cents, created_at)
  SELECT p.user_id, 'bill:' || p.payment_id,
    CASE b.kind WHEN 'fixed' THEN 'expense' WHEN 'credit' THEN 'repayment' ELSE 'income' END,
    'account', p.fund_id, p.posted_on, p.amount_cents, 'other', COALESCE(e.note, b.title),
    0, p.payment_id, p.reversed_on, 0, COALESCE(e.created_at, p.posted_on)
  FROM bill_payments p JOIN bill_plans b ON b.user_id = p.user_id AND b.plan_id = p.plan_id
  LEFT JOIN daily_expenses e ON e.user_id = p.user_id AND e.bill_payment_id = p.payment_id
  WHERE p.mode = 'account'`;

// New migrations run in one transaction per version on SQLite, libSQL and Neon.
// The pre-versioned bootstrap in db.mjs is retained for older installations.
const migrations = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS monthly_budgets (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        month TEXT NOT NULL, amount_cents BIGINT NOT NULL CHECK(amount_cents >= 0),
        PRIMARY KEY (user_id, month)
      )`,
      `CREATE TABLE IF NOT EXISTS cash_reserves (
        user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        amount_cents BIGINT NOT NULL CHECK(amount_cents >= 0)
      )`,
      `CREATE TABLE IF NOT EXISTS bill_plans (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        plan_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('credit','fixed','income')),
        title TEXT NOT NULL, due_date TEXT NOT NULL, statement_date TEXT,
        credit_id BIGINT REFERENCES credit_accounts(id),
        covered_by TEXT, amount_cents BIGINT NOT NULL CHECK(amount_cents > 0),
        paid_cents BIGINT NOT NULL DEFAULT 0 CHECK(paid_cents BETWEEN 0 AND amount_cents),
        revision INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, plan_id),
        UNIQUE (user_id, credit_id, due_date),
        FOREIGN KEY (user_id, covered_by) REFERENCES bill_plans(user_id, plan_id),
        CHECK ((kind = 'credit') = (credit_id IS NOT NULL)),
        CHECK (covered_by IS NULL OR (kind = 'fixed' AND paid_cents = 0))
      )`,
      "CREATE INDEX IF NOT EXISTS idx_bill_due ON bill_plans(user_id, due_date)",
      `CREATE TABLE IF NOT EXISTS bill_payments (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        payment_id TEXT NOT NULL, plan_id TEXT NOT NULL,
        amount_cents BIGINT NOT NULL CHECK(amount_cents > 0),
        posted_on TEXT NOT NULL, reversed_on TEXT,
        mode TEXT NOT NULL CHECK(mode IN ('counted','account')),
        fund_id BIGINT REFERENCES fund_accounts(id),
        PRIMARY KEY (user_id, payment_id),
        FOREIGN KEY (user_id, plan_id) REFERENCES bill_plans(user_id, plan_id),
        CHECK ((mode = 'account') = (fund_id IS NOT NULL))
      )`,
      "CREATE INDEX IF NOT EXISTS idx_bill_payments_plan ON bill_payments(user_id, plan_id)",
      "ALTER TABLE daily_expenses ADD COLUMN bill_payment_id TEXT",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_payment ON daily_expenses(user_id, bill_payment_id)",
    ],
  },
  {
    version: 2,
    statements: [
      "ALTER TABLE fund_accounts ADD COLUMN ledger_since TEXT",
      "ALTER TABLE fund_accounts ADD COLUMN opening_cents BIGINT",
      "ALTER TABLE daily_expenses ADD COLUMN transaction_id TEXT",
      "CREATE UNIQUE INDEX idx_expense_transaction ON daily_expenses(user_id, transaction_id)",
      `CREATE TABLE cash_transactions (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        transaction_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('expense','income','repayment')),
        mode TEXT NOT NULL CHECK(mode IN ('stats','account')),
        fund_id BIGINT REFERENCES fund_accounts(id),
        posted_on TEXT NOT NULL, created_at TEXT NOT NULL, amount_cents BIGINT NOT NULL CHECK(amount_cents > 0),
        category TEXT NOT NULL, note TEXT NOT NULL, is_large INTEGER NOT NULL CHECK(is_large IN (0,1)),
        bill_payment_id TEXT, reversed_on TEXT, ledger_delta_cents BIGINT NOT NULL,
        PRIMARY KEY (user_id, transaction_id),
        UNIQUE (user_id, bill_payment_id),
        FOREIGN KEY (user_id, bill_payment_id) REFERENCES bill_payments(user_id, payment_id),
        CHECK ((mode = 'account') = (fund_id IS NOT NULL)),
        CHECK (kind <> 'repayment' OR bill_payment_id IS NOT NULL)
      )`,
      "CREATE INDEX idx_cash_date ON cash_transactions(user_id, posted_on DESC)",
      "CREATE INDEX idx_cash_fund ON cash_transactions(user_id, fund_id)",
      importPaymentHistory,
      "UPDATE daily_expenses SET transaction_id = 'bill:' || bill_payment_id WHERE bill_payment_id IS NOT NULL",
    ],
  },
  {
    version: 3,
    statements: [
      "ALTER TABLE credit_accounts ADD COLUMN ledger_since TEXT",
      "ALTER TABLE credit_accounts ADD COLUMN opening_cents BIGINT",
      "ALTER TABLE credit_accounts ADD COLUMN surplus_cents BIGINT NOT NULL DEFAULT 0 CHECK(surplus_cents >= 0)",
      // Rebuild the v2 table to relax its single-fund checks on all three engines.
      `CREATE TABLE journal_v3 (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        transaction_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('expense','income','repayment','transfer','refund','adjustment')),
        mode TEXT NOT NULL CHECK(mode IN ('stats','account')),
        fund_id BIGINT REFERENCES fund_accounts(id), to_fund_id BIGINT REFERENCES fund_accounts(id),
        credit_id BIGINT REFERENCES credit_accounts(id), original_id TEXT,
        posted_on TEXT NOT NULL, created_at TEXT NOT NULL, amount_cents BIGINT NOT NULL CHECK(amount_cents > 0),
        category TEXT NOT NULL, note TEXT NOT NULL, is_large INTEGER NOT NULL CHECK(is_large IN (0,1)),
        bill_payment_id TEXT, reversed_on TEXT, ledger_delta_cents BIGINT NOT NULL,
        to_delta_cents BIGINT NOT NULL DEFAULT 0, debt_delta_cents BIGINT NOT NULL DEFAULT 0,
        refunded_cents BIGINT NOT NULL DEFAULT 0 CHECK(refunded_cents BETWEEN 0 AND amount_cents),
        revision INTEGER NOT NULL DEFAULT 0, claim TEXT, before_cents BIGINT, observed_cents BIGINT,
        PRIMARY KEY (user_id, transaction_id), UNIQUE (user_id, bill_payment_id),
        FOREIGN KEY (user_id, bill_payment_id) REFERENCES bill_payments(user_id, payment_id),
        FOREIGN KEY (user_id, original_id) REFERENCES journal_v3(user_id, transaction_id),
        CHECK ((mode = 'account') = (fund_id IS NOT NULL OR credit_id IS NOT NULL)),
        CHECK ((kind = 'transfer') = (to_fund_id IS NOT NULL)),
        CHECK (to_fund_id IS NULL OR to_fund_id <> fund_id),
        CHECK ((kind = 'refund') = (original_id IS NOT NULL)),
        CHECK (claim IS NULL OR claim IN ('missing','adjustment'))
      )`,
      `INSERT INTO journal_v3 (user_id, transaction_id, kind, mode, fund_id, posted_on, amount_cents,
         category, note, is_large, bill_payment_id, reversed_on, ledger_delta_cents, created_at, credit_id)
       SELECT t.user_id,t.transaction_id,t.kind,t.mode,t.fund_id,t.posted_on,t.amount_cents,
         t.category,t.note,t.is_large,t.bill_payment_id,t.reversed_on,t.ledger_delta_cents,t.created_at,b.credit_id
       FROM cash_transactions t LEFT JOIN bill_payments p ON p.user_id=t.user_id AND p.payment_id=t.bill_payment_id
       LEFT JOIN bill_plans b ON b.user_id=p.user_id AND b.plan_id=p.plan_id`,
      "DROP TABLE cash_transactions",
      "ALTER TABLE journal_v3 RENAME TO cash_transactions",
      "CREATE INDEX idx_cash_date ON cash_transactions(user_id, posted_on DESC)",
      "CREATE INDEX idx_cash_fund ON cash_transactions(user_id, fund_id)",
      "CREATE INDEX idx_cash_credit ON cash_transactions(user_id, credit_id)",
      "CREATE INDEX idx_cash_original ON cash_transactions(user_id, original_id)",
      `CREATE TABLE checkin_receipts (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL, fingerprint TEXT NOT NULL, changed INTEGER NOT NULL,
        PRIMARY KEY (user_id, batch_id)
      )`,
    ],
  },
  {
    version: 4,
    statements: [
      `CREATE TABLE recurring_rules (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        rule_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('credit','fixed','income')),
        title TEXT NOT NULL, credit_id BIGINT REFERENCES credit_accounts(id),
        amount_cents BIGINT NOT NULL CHECK(amount_cents > 0),
        first_month TEXT NOT NULL, due_day INTEGER NOT NULL CHECK(due_day BETWEEN 1 AND 31),
        statement_day INTEGER CHECK(statement_day BETWEEN 1 AND 31),
        remind_days INTEGER NOT NULL CHECK(remind_days BETWEEN 0 AND 29),
        end_date TEXT, stopped_on TEXT, revision INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(user_id, rule_id),
        CHECK ((kind = 'credit') = (credit_id IS NOT NULL)),
        CHECK ((kind = 'credit') = (statement_day IS NOT NULL))
      )`,
      `CREATE UNIQUE INDEX idx_active_credit_rule ON recurring_rules(user_id, credit_id) WHERE stopped_on IS NULL`,
      `CREATE TABLE bill_cycles (
        user_id BIGINT NOT NULL, rule_id TEXT NOT NULL, cycle_month TEXT NOT NULL,
        plan_id TEXT, skipped_plan_id TEXT, customized INTEGER NOT NULL DEFAULT 0 CHECK(customized IN (0,1)),
        PRIMARY KEY(user_id, rule_id, cycle_month), UNIQUE(user_id, plan_id),
        FOREIGN KEY(user_id, rule_id) REFERENCES recurring_rules(user_id, rule_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id, plan_id) REFERENCES bill_plans(user_id, plan_id),
        CHECK ((plan_id IS NULL) <> (skipped_plan_id IS NULL))
      )`,
      `CREATE TABLE entry_templates (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        template_id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('expense','income')),
        amount_cents BIGINT NOT NULL CHECK(amount_cents > 0), category TEXT NOT NULL,
        is_large INTEGER NOT NULL CHECK(is_large IN (0,1)), note TEXT NOT NULL,
        fund_id BIGINT REFERENCES fund_accounts(id), credit_id BIGINT REFERENCES credit_accounts(id),
        deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)), revision INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(user_id, template_id), CHECK(fund_id IS NULL OR credit_id IS NULL)
      )`,
    ],
  },
  {
    version: 5,
    statements: [
      `CREATE TABLE statement_batches (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('wechat','alipay','bank')),
        fingerprint TEXT NOT NULL, row_count INTEGER NOT NULL CHECK(row_count > 0),
        created_at TEXT NOT NULL, reversed_on TEXT,
        PRIMARY KEY(user_id, batch_id)
      )`,
      `CREATE TABLE statement_rows (
        user_id BIGINT NOT NULL, batch_id TEXT NOT NULL, line_no INTEGER NOT NULL CHECK(line_no > 0),
        row_key TEXT NOT NULL, transaction_id TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)),
        PRIMARY KEY(user_id, batch_id, line_no), UNIQUE(user_id, transaction_id),
        FOREIGN KEY(user_id, batch_id) REFERENCES statement_batches(user_id, batch_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id, transaction_id) REFERENCES cash_transactions(user_id, transaction_id) ON DELETE CASCADE
      )`,
      "CREATE UNIQUE INDEX idx_statement_active ON statement_rows(user_id, row_key) WHERE active = 1",
    ],
  },
  {
    version: 6,
    statements: [
      "ALTER TABLE fund_accounts ADD COLUMN shares_micros BIGINT NOT NULL DEFAULT 0",
      "ALTER TABLE fund_accounts ADD COLUMN investment_since TEXT",
      "ALTER TABLE fund_accounts ADD COLUMN price_kind TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE fund_accounts ADD COLUMN pnl_day TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE fund_accounts ADD COLUMN price_day TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE fund_accounts ADD COLUMN fetched_at TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE fund_accounts ADD COLUMN value_change_cents BIGINT",
      `UPDATE fund_accounts SET shares_micros = CAST(ROUND(shares * 1000000) AS BIGINT)
        WHERE shares > 0 AND shares <= 9007199254.74099`,
      `CREATE TABLE investment_events (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        fund_id BIGINT NOT NULL REFERENCES fund_accounts(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL, seq_no BIGINT NOT NULL, trade_day TEXT NOT NULL,
        kind TEXT NOT NULL, units BIGINT NOT NULL, price BIGINT NOT NULL,
        amount_cents BIGINT NOT NULL, fee_cents BIGINT NOT NULL, position_cents BIGINT NOT NULL, basis_cents BIGINT NOT NULL,
        cash_id BIGINT REFERENCES fund_accounts(id), source TEXT NOT NULL, quote_time TEXT NOT NULL,
        created_at TEXT NOT NULL, note TEXT NOT NULL, reversed_on TEXT,
        PRIMARY KEY(user_id,event_id), UNIQUE(user_id,fund_id,seq_no)
      )`,
    ],
  },
  {
    version: 7,
    statements: [
      "ALTER TABLE users ADD COLUMN stock_revision BIGINT NOT NULL DEFAULT 0",
      ...["wool_records", "stockpile_items"].flatMap(table => [
        `ALTER TABLE ${table} ADD COLUMN item_key TEXT`,
        `ALTER TABLE ${table} ADD COLUMN revision BIGINT NOT NULL DEFAULT 0`,
        `ALTER TABLE ${table} ADD COLUMN expires_on TEXT`,
        `ALTER TABLE ${table} ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0`,
        `UPDATE ${table} SET item_key='legacy-${table}-' || id`,
        `CREATE UNIQUE INDEX idx_${table}_key ON ${table}(user_id,item_key)`,
      ]),
      "ALTER TABLE wool_records ADD COLUMN redeemed_on TEXT",
      "ALTER TABLE wool_records ADD COLUMN benefit_kind TEXT",
      "CREATE INDEX idx_wool_expiry ON wool_records(user_id,status,expires_on)",
      "ALTER TABLE stockpile_items ADD COLUMN received_on TEXT",
      "ALTER TABLE stockpile_items ADD COLUMN purpose TEXT NOT NULL DEFAULT 'unknown'",
      "ALTER TABLE stockpile_items ADD COLUMN opening_units BIGINT",
      "ALTER TABLE stockpile_items ADD COLUMN units BIGINT",
      `CREATE TABLE item_events (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL, item_key TEXT NOT NULL, seq_no BIGINT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('in','consume','sale','saving','cashback')),
        posted_on TEXT NOT NULL, units BIGINT NOT NULL, amount_cents BIGINT NOT NULL,
        basis_cents BIGINT NOT NULL, cash_id BIGINT REFERENCES fund_accounts(id),
        note TEXT NOT NULL, created_at TEXT NOT NULL, reversed_on TEXT,
        PRIMARY KEY(user_id,event_id), UNIQUE(user_id,item_key,seq_no)
      )`,
      `CREATE TABLE valuation_changes (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        seq_no BIGINT NOT NULL, mode TEXT NOT NULL, changed_at TEXT NOT NULL,
        cost_cents BIGINT NOT NULL, market_cents BIGINT NOT NULL, delta_cents BIGINT NOT NULL,
        PRIMARY KEY(user_id,seq_no)
      )`,
    ],
  },
  {
    version: 8,
    statements: [
      "ALTER TABLE users ADD COLUMN home_layout TEXT NOT NULL DEFAULT '{\"compact\":false,\"hidden\":[]}'",
      "ALTER TABLE users ADD COLUMN home_revision BIGINT NOT NULL DEFAULT 0",
      `CREATE TABLE review_goals (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        period TEXT NOT NULL, worth_cents BIGINT NOT NULL CHECK(worth_cents >= 0),
        surplus_cents BIGINT NOT NULL CHECK(surplus_cents >= 0),
        revision BIGINT NOT NULL, PRIMARY KEY(user_id, period)
      )`,
      "CREATE INDEX idx_review_items ON item_events(user_id,posted_on)",
      "CREATE INDEX idx_review_modes ON valuation_changes(user_id,changed_at)",
    ],
  },
  {
    version: 9,
    statements: [
      "ALTER TABLE daily_snapshots ADD COLUMN origin TEXT NOT NULL DEFAULT 'unknown' CHECK(origin IN ('checkin','copy','backfill','unknown'))",
      "ALTER TABLE daily_snapshots ADD COLUMN revision BIGINT NOT NULL DEFAULT 0",
      "ALTER TABLE daily_snapshots ADD COLUMN first_json TEXT",
      "ALTER TABLE daily_snapshots ADD COLUMN daily_income_cents BIGINT",
      `CREATE TABLE archive_runs (
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, archive_date TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('saved','failed','deleted')),
        method TEXT NOT NULL CHECK(method IN ('auto','manual','checkin')),
        attempts BIGINT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(user_id,archive_date)
      )`,
      "CREATE INDEX idx_history_expenses ON daily_expenses(user_id,expense_date,created_at,id)",
      "CREATE INDEX idx_history_cash ON cash_transactions(user_id,posted_on,created_at,transaction_id)",
      "CREATE INDEX idx_history_claims ON wool_records(user_id,deleted,record_date,id)",
      "CREATE INDEX idx_history_redeemed ON wool_records(user_id,redeemed_on)",
      "CREATE INDEX idx_statement_tx ON statement_rows(user_id,transaction_id)",
    ],
  },
  { version: 10, statements: restoreSchema },
];

export async function migrate(db) {
  await db.run("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const installed = new Set((await db.all("SELECT version FROM schema_migrations")).map(row => Number(row.version)));
  for (const { version, statements } of migrations) {
    if (installed.has(version)) continue;
    try {
      await db.batch([
        ...(typeof statements === "function" ? statements(db.dialect) : statements).map(sql => ({ sql })),
        { sql: "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", params: [version, new Date().toISOString()] },
      ]);
    } catch (error) {
      // Two cold starts may race. Only a committed copy of this exact migration wins.
      if (!await db.get("SELECT version FROM schema_migrations WHERE version = ?", [version])) throw error;
    }
  }
  return db;
}
