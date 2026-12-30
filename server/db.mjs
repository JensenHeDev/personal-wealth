import fs from "node:fs";
import path from "node:path";
import { migrate } from "./migrations.mjs";
import { libsqlRestore, postgresRestore } from "./restore-batch.mjs";

/**
 * 多引擎异步数据库适配层：
 * 1. 云端 Neon PostgreSQL（自动识别 DATABASE_URL / POSTGRES_URL，Vercel Storage 一键接入）
 * 2. 云端 Turso SQLite（自动识别 TURSO_DATABASE_URL + TURSO_AUTH_TOKEN）
 * 3. 本地 Node 22 原生 SQLite（默认 ./data/wealth.db 或测试 :memory:）
 */

let dbPromise = null;

const NUMERIC_COLS = new Set([
  "id",
  "user_id",
  "credit_id",
  "fund_id",
  "to_fund_id",
  "changed",
  "row_count",
  "line_no",
  "active",
  "cnt",
  "attempts",
  "window_start",
  "revision",
  "due_day",
  "statement_day",
  "remind_days",
  "customized",
  "deleted",
  "sort_order",
  "quantity", "opening_units", "stock_revision", "home_revision",
  "is_large",
  "shares", "shares_micros", "seq_no", "units", "price", "cash_id",
  "quote_nav_micros",
  "quote_change_pct",
  "auto_sync",
]);

export function normalizeRow(row) {
  if (!row || typeof row !== "object") return undefined;
  const target = Object.isFrozen(row) ? { ...row } : row;
  for (const k in target) {
    const v = target[k];
    if (v !== null && v !== undefined && typeof v !== "number" && (NUMERIC_COLS.has(k) || k.endsWith("_cents"))) {
      target[k] = Number(v);
    }
  }
  return target;
}

export function convertQuestionMarksToPg(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

const SQLITE_DDL = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    stockpile_valuation_mode TEXT NOT NULL DEFAULT 'cost' CHECK(stockpile_valuation_mode IN ('cost', 'market')),
    monthly_budget_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS restore_points (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    backup_gzip TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    attempt_key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS credit_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('credit_card', 'huabei', 'baitiao', 'other')),
    bank_or_platform TEXT NOT NULL,
    card_alias TEXT NOT NULL DEFAULT '',
    credit_limit_cents INTEGER NOT NULL DEFAULT 0,
    remaining_limit_cents INTEGER NOT NULL DEFAULT 0,
    current_debt_cents INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_credit_accounts_user ON credit_accounts(user_id)`,
  `CREATE TABLE IF NOT EXISTS fund_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('stock', 'fund', 'debit_card', 'wechat_pay', 'other')),
    name TEXT NOT NULL,
    balance_cents INTEGER NOT NULL DEFAULT 0,
    daily_pnl_cents INTEGER NOT NULL DEFAULT 0,
    ticker TEXT NOT NULL DEFAULT '',
    shares REAL NOT NULL DEFAULT 0,
    quote_nav_micros INTEGER NOT NULL DEFAULT 0,
    quote_change_pct REAL NOT NULL DEFAULT 0,
    quote_source TEXT NOT NULL DEFAULT '',
    quote_updated_at TEXT NOT NULL DEFAULT '',
    auto_sync INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fund_accounts_user ON fund_accounts(user_id)`,
  `CREATE TABLE IF NOT EXISTS wool_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    record_date TEXT NOT NULL,
    item_name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('instant_discount', 'coupon', 'resale', 'cashback', 'other')),
    cost_cents INTEGER NOT NULL DEFAULT 0,
    face_value_cents INTEGER NOT NULL DEFAULT 0,
    actual_income_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sold', 'expired')),
    actual_pnl_cents INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_wool_records_user_date ON wool_records(user_id, record_date DESC)`,
  `CREATE TABLE IF NOT EXISTS stockpile_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT '件',
    cost_unit_price_cents INTEGER NOT NULL DEFAULT 0,
    current_unit_price_cents INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_stockpile_items_user ON stockpile_items(user_id)`,
  `CREATE TABLE IF NOT EXISTS daily_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    snapshot_date TEXT NOT NULL,
    total_funds_cents INTEGER NOT NULL,
    total_debt_cents INTEGER NOT NULL,
    stockpile_cost_cents INTEGER NOT NULL,
    stockpile_market_cents INTEGER NOT NULL,
    stockpile_value_cents INTEGER NOT NULL,
    stockpile_mode_used TEXT NOT NULL CHECK(stockpile_mode_used IN ('cost', 'market')),
    net_worth_cents INTEGER NOT NULL,
    net_worth_change_cents INTEGER,
    prev_snapshot_date TEXT,
    daily_investment_pnl_cents INTEGER NOT NULL,
    wool_daily_balance_cents INTEGER NOT NULL,
    daily_expense_cents INTEGER NOT NULL DEFAULT 0,
    detail_json TEXT NOT NULL DEFAULT '{}',
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, snapshot_date)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_snapshots_user_date ON daily_snapshots(user_id, snapshot_date ASC)`,
  `CREATE TABLE IF NOT EXISTS daily_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expense_date TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('dining', 'shopping', 'transport', 'housing', 'entertainment', 'medical', 'social', 'other')),
    amount_cents INTEGER NOT NULL DEFAULT 0,
    is_large INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_expenses_user_date ON daily_expenses(user_id, expense_date DESC)`,
];

const POSTGRES_DDL = [
  `CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    stockpile_valuation_mode TEXT NOT NULL DEFAULT 'cost' CHECK(stockpile_valuation_mode IN ('cost', 'market')),
    monthly_budget_cents BIGINT NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS monthly_budget_cents BIGINT`,
  `UPDATE users SET monthly_budget_cents = 0 WHERE monthly_budget_cents IS NULL`,
  `ALTER TABLE users ALTER COLUMN monthly_budget_cents SET DEFAULT 0`,
  `ALTER TABLE users ALTER COLUMN monthly_budget_cents SET NOT NULL`,
  `CREATE TABLE IF NOT EXISTS restore_points (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    backup_gzip TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    attempt_key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL DEFAULT 0,
    window_start BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS credit_accounts (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('credit_card', 'huabei', 'baitiao', 'other')),
    bank_or_platform TEXT NOT NULL,
    card_alias TEXT NOT NULL DEFAULT '',
    credit_limit_cents BIGINT NOT NULL DEFAULT 0,
    remaining_limit_cents BIGINT NOT NULL DEFAULT 0,
    current_debt_cents BIGINT NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `ALTER TABLE credit_accounts ADD COLUMN IF NOT EXISTS remaining_limit_cents BIGINT`,
  `UPDATE credit_accounts SET remaining_limit_cents = CASE WHEN category = 'credit_card' THEN GREATEST(0, credit_limit_cents - current_debt_cents) ELSE 0 END WHERE remaining_limit_cents IS NULL`,
  `ALTER TABLE credit_accounts ALTER COLUMN remaining_limit_cents SET DEFAULT 0`,
  `ALTER TABLE credit_accounts ALTER COLUMN remaining_limit_cents SET NOT NULL`,
  `ALTER TABLE credit_accounts ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS idx_credit_accounts_user ON credit_accounts(user_id)`,
  `CREATE TABLE IF NOT EXISTS fund_accounts (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('stock', 'fund', 'debit_card', 'wechat_pay', 'other')),
    name TEXT NOT NULL,
    balance_cents BIGINT NOT NULL DEFAULT 0,
    daily_pnl_cents BIGINT NOT NULL DEFAULT 0,
    ticker TEXT NOT NULL DEFAULT '',
    shares DOUBLE PRECISION NOT NULL DEFAULT 0,
    quote_nav_micros BIGINT NOT NULL DEFAULT 0,
    quote_change_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
    quote_source TEXT NOT NULL DEFAULT '',
    quote_updated_at TEXT NOT NULL DEFAULT '',
    auto_sync INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS ticker TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS shares DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS quote_nav_micros BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS quote_change_pct DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS quote_source TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS quote_updated_at TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS auto_sync INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE fund_accounts ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS idx_fund_accounts_user ON fund_accounts(user_id)`,
  `CREATE TABLE IF NOT EXISTS wool_records (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    record_date TEXT NOT NULL,
    item_name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('instant_discount', 'coupon', 'resale', 'cashback', 'other')),
    cost_cents BIGINT NOT NULL DEFAULT 0,
    face_value_cents BIGINT NOT NULL DEFAULT 0,
    actual_income_cents BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sold', 'expired')),
    actual_pnl_cents BIGINT NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_wool_records_user_date ON wool_records(user_id, record_date DESC)`,
  `CREATE TABLE IF NOT EXISTS stockpile_items (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    quantity DOUBLE PRECISION NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT '件',
    cost_unit_price_cents BIGINT NOT NULL DEFAULT 0,
    current_unit_price_cents BIGINT NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_stockpile_items_user ON stockpile_items(user_id)`,
  `CREATE TABLE IF NOT EXISTS daily_snapshots (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    snapshot_date TEXT NOT NULL,
    total_funds_cents BIGINT NOT NULL,
    total_debt_cents BIGINT NOT NULL,
    stockpile_cost_cents BIGINT NOT NULL,
    stockpile_market_cents BIGINT NOT NULL,
    stockpile_value_cents BIGINT NOT NULL,
    stockpile_mode_used TEXT NOT NULL CHECK(stockpile_mode_used IN ('cost', 'market')),
    net_worth_cents BIGINT NOT NULL,
    net_worth_change_cents BIGINT,
    prev_snapshot_date TEXT,
    daily_investment_pnl_cents BIGINT NOT NULL,
    wool_daily_balance_cents BIGINT NOT NULL,
    daily_expense_cents BIGINT NOT NULL DEFAULT 0,
    detail_json TEXT NOT NULL DEFAULT '{}',
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, snapshot_date)
  )`,
  `ALTER TABLE daily_snapshots ADD COLUMN IF NOT EXISTS daily_expense_cents BIGINT`,
  `UPDATE daily_snapshots SET daily_expense_cents = 0 WHERE daily_expense_cents IS NULL`,
  `ALTER TABLE daily_snapshots ALTER COLUMN daily_expense_cents SET DEFAULT 0`,
  `ALTER TABLE daily_snapshots ALTER COLUMN daily_expense_cents SET NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_daily_snapshots_user_date ON daily_snapshots(user_id, snapshot_date ASC)`,
  `CREATE TABLE IF NOT EXISTS daily_expenses (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expense_date TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('dining', 'shopping', 'transport', 'housing', 'entertainment', 'medical', 'social', 'other')),
    amount_cents BIGINT NOT NULL DEFAULT 0,
    is_large INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_expenses_user_date ON daily_expenses(user_id, expense_date DESC)`,
];

function createLocalSqliteAdapter(rawDb) {
  rawDb.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  for (const ddl of SQLITE_DDL) {
    rawDb.exec(ddl);
  }
  const cols = rawDb.prepare("PRAGMA table_info(credit_accounts)").all();
  if (!cols.some(c => c.name === "revision")) {
    rawDb.exec("ALTER TABLE credit_accounts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0");
  }
  if (!cols.some((c) => c.name === "remaining_limit_cents")) {
    rawDb.exec("ALTER TABLE credit_accounts ADD COLUMN remaining_limit_cents INTEGER;");
    rawDb.exec(
      "UPDATE credit_accounts SET remaining_limit_cents = CASE WHEN category = 'credit_card' THEN MAX(0, credit_limit_cents - current_debt_cents) ELSE 0 END WHERE remaining_limit_cents IS NULL;"
    );
  }
  const userCols = rawDb.prepare("PRAGMA table_info(users)").all();
  if (!userCols.some((c) => c.name === "monthly_budget_cents")) {
    rawDb.exec("ALTER TABLE users ADD COLUMN monthly_budget_cents INTEGER NOT NULL DEFAULT 0;");
  }
  const snapCols = rawDb.prepare("PRAGMA table_info(daily_snapshots)").all();
  if (!snapCols.some((c) => c.name === "daily_expense_cents")) {
    rawDb.exec(
      "ALTER TABLE daily_snapshots ADD COLUMN daily_expense_cents INTEGER NOT NULL DEFAULT 0;"
    );
  }
  const fundCols = rawDb.prepare("PRAGMA table_info(fund_accounts)").all();
  const fundColNames = new Set(fundCols.map((c) => c.name));
  const fundColDefs = [
    ["revision", "INTEGER NOT NULL DEFAULT 0"],
    ["ticker", "TEXT NOT NULL DEFAULT ''"],
    ["shares", "REAL NOT NULL DEFAULT 0"],
    ["quote_nav_micros", "INTEGER NOT NULL DEFAULT 0"],
    ["quote_change_pct", "REAL NOT NULL DEFAULT 0"],
    ["quote_source", "TEXT NOT NULL DEFAULT ''"],
    ["quote_updated_at", "TEXT NOT NULL DEFAULT ''"],
    ["auto_sync", "INTEGER NOT NULL DEFAULT 0"],
  ];
  for (const [colName, colDef] of fundColDefs) {
    if (!fundColNames.has(colName)) {
      rawDb.exec(`ALTER TABLE fund_accounts ADD COLUMN ${colName} ${colDef};`);
    }
  }
  const stmtCache = new Map();
  const prepareStmt = (sql) => {
    let stmt = stmtCache.get(sql);
    if (!stmt) {
      if (stmtCache.size >= 256) stmtCache.clear();
      stmt = rawDb.prepare(sql);
      stmtCache.set(sql, stmt);
    }
    return stmt;
  };
  return {
    dialect: "sqlite",
    raw: rawDb,
    async get(sql, params = []) {
      const row = prepareStmt(sql).get(...params);
      return normalizeRow(row);
    },
    async all(sql, params = []) {
      const rows = prepareStmt(sql).all(...params);
      for (let i = 0; i < rows.length; i++) {
        rows[i] = normalizeRow(rows[i]);
      }
      return rows;
    },
    async run(sql, params = []) {
      const res = prepareStmt(sql).run(...params);
      return {
        changes: Number(res.changes ?? 0),
        lastInsertRowid: Number(res.lastInsertRowid ?? 0),
      };
    },
    async batch(statements) {
      rawDb.exec("BEGIN");
      try {
        const changes = [];
        for (const stmt of statements) {
          changes.push(Number(prepareStmt(stmt.sql).run(...(stmt.params || [])).changes));
        }
        rawDb.exec("COMMIT");
        return changes;
      } catch (err) {
        rawDb.exec("ROLLBACK");
        throw err;
      }
    },
    close() {
      stmtCache.clear();
      rawDb.close();
    },
  };
}

async function createTursoAdapter(url, authToken) {
  const { createClient } = await import("@libsql/client/web");
  return initializeLibsql(createClient({ url, authToken }));
}

export async function initializeLibsql(client) {
  await client.batch(
    ["PRAGMA foreign_keys = ON", ...SQLITE_DDL].map((sql) => ({ sql, args: [] })),
    "write"
  );
  const [info, userInfo, snapInfo, fundInfo] = await Promise.all([
    client.execute("PRAGMA table_info(credit_accounts)"),
    client.execute("PRAGMA table_info(users)"),
    client.execute("PRAGMA table_info(daily_snapshots)"),
    client.execute("PRAGMA table_info(fund_accounts)"),
  ]);
  const migs = [];
  if (!info.rows.some(c => c.name === "revision")) {
    migs.push({ sql: "ALTER TABLE credit_accounts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0", args: [] });
  }
  if (!info.rows.some((r) => r.name === "remaining_limit_cents")) {
    migs.push(
      { sql: "ALTER TABLE credit_accounts ADD COLUMN remaining_limit_cents INTEGER", args: [] },
      {
        sql: "UPDATE credit_accounts SET remaining_limit_cents = CASE WHEN category = 'credit_card' THEN MAX(0, credit_limit_cents - current_debt_cents) ELSE 0 END WHERE remaining_limit_cents IS NULL",
        args: [],
      }
    );
  }
  if (!userInfo.rows.some((r) => r.name === "monthly_budget_cents")) {
    migs.push({
      sql: "ALTER TABLE users ADD COLUMN monthly_budget_cents INTEGER NOT NULL DEFAULT 0",
      args: [],
    });
  }
  if (!snapInfo.rows.some((r) => r.name === "daily_expense_cents")) {
    migs.push({
      sql: "ALTER TABLE daily_snapshots ADD COLUMN daily_expense_cents INTEGER NOT NULL DEFAULT 0",
      args: [],
    });
  }
  const tursoFundCols = new Set(fundInfo.rows.map((r) => r.name));
  const tursoFundDefs = [
    ["revision", "INTEGER NOT NULL DEFAULT 0"],
    ["ticker", "TEXT NOT NULL DEFAULT ''"],
    ["shares", "REAL NOT NULL DEFAULT 0"],
    ["quote_nav_micros", "INTEGER NOT NULL DEFAULT 0"],
    ["quote_change_pct", "REAL NOT NULL DEFAULT 0"],
    ["quote_source", "TEXT NOT NULL DEFAULT ''"],
    ["quote_updated_at", "TEXT NOT NULL DEFAULT ''"],
    ["auto_sync", "INTEGER NOT NULL DEFAULT 0"],
  ];
  for (const [colName, colDef] of tursoFundDefs) {
    if (!tursoFundCols.has(colName)) {
      migs.push({
        sql: `ALTER TABLE fund_accounts ADD COLUMN ${colName} ${colDef}`,
        args: [],
      });
    }
  }
  if (migs.length > 0) {
    await client.batch(migs, "write");
  }
  return {
    dialect: "turso",
    restoreBatch: statements => libsqlRestore(client, statements),
    async readBatch(statements) {
      const results = await client.batch(statements.map(({sql,params}) => ({sql,args:params})), "read");
      return results.map(result => result.rows.map(normalizeRow));
    },
    async get(sql, params = []) {
      const res = await client.execute({ sql, args: params });
      return normalizeRow(res.rows[0]);
    },
    async all(sql, params = []) {
      const res = await client.execute({ sql, args: params });
      return res.rows.map((r) => normalizeRow(r));
    },
    async run(sql, params = []) {
      const res = await client.execute({ sql, args: params });
      return {
        changes: Number(res.rowsAffected ?? 0),
        lastInsertRowid: Number(res.lastInsertRowid ?? 0),
      };
    },
    async batch(statements) {
      const results = await client.batch(
        statements.map((s) => ({ sql: s.sql, args: s.params || [] })),
        "write"
      );
      return results.map(r => Number(r.rowsAffected));
    },
    close() {
      client.close();
    },
  };
}

async function createNeonPostgresAdapter(connectionString) {
  const { neon, Client } = await import("@neondatabase/serverless");
  return initializePostgres(neon(connectionString), () => new Client({ connectionString }));
}

export async function initializePostgres(sqlClient, connect) {
  await sqlClient.transaction((txn) => POSTGRES_DDL.map((ddl) => txn.query(ddl)));

  return {
    dialect: "postgres",
    async readBatch(statements) {
      const results = await sqlClient.transaction(txn =>
        statements.map(({sql,params}) => txn.query(convertQuestionMarksToPg(sql),params)),
        {readOnly:true}
      );
      return results.map(rows => rows.map(normalizeRow));
    },
    async restoreBatch(statements) {
      let bytes = 0;
      for (const stmt of statements) {
        bytes += Buffer.byteLength(JSON.stringify(stmt));
        if (bytes > 4 * 1024 * 1024 && connect) {
          return postgresRestore(connect(), statements, convertQuestionMarksToPg);
        }
      }
      return this.batch(statements);
    },
    async get(sql, params = []) {
      const pgSql = convertQuestionMarksToPg(sql);
      const rows = await sqlClient.query(pgSql, params);
      return normalizeRow(rows[0]);
    },
    async all(sql, params = []) {
      const pgSql = convertQuestionMarksToPg(sql);
      const rows = await sqlClient.query(pgSql, params);
      return rows.map((r) => normalizeRow(r));
    },
    async run(sql, params = []) {
      const pgSql = convertQuestionMarksToPg(sql);
      const res = await sqlClient.query(pgSql, params, { fullResults: true });
      return {
        changes: Number(res.rowCount ?? 0),
      };
    },
    async batch(statements) {
      if (statements.length === 0) return [];
      const results = await sqlClient.transaction((txn) =>
        statements.map((s) => txn.query(convertQuestionMarksToPg(s.sql), s.params || [])),
        { fullResults: true }
      );
      return results.map(r => Number(r.rowCount));
    },
    close() {},
  };
}

async function initDbAdapter() {
  if (process.env.NODE_TEST_CONTEXT || process.env.LEDGER_ISOLATED === "1") {
    const { DatabaseSync } = await import("node:sqlite");
    return createLocalSqliteAdapter(new DatabaseSync(":memory:"));
  }
  const pgUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
  if (pgUrl.startsWith("postgres://") || pgUrl.startsWith("postgresql://")) {
    return createNeonPostgresAdapter(pgUrl);
  }

  const tursoUrl = process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL || "";
  if (tursoUrl) {
    return createTursoAdapter(tursoUrl, process.env.TURSO_AUTH_TOKEN);
  }

  if (process.env.VERCEL) {
    throw new Error(
      "尚未连接云数据库：请在 Vercel 项目顶部的 Storage 选项卡点击 Create Database，选择 Neon (Postgres) 或 Turso 连接至本项目，然后重新部署（Redeploy）。"
    );
  }

  const { DatabaseSync } = await import("node:sqlite");
  const configured = process.env.DATABASE_PATH || "./data/wealth.db";
  const dbPath =
    configured === ":memory:"
      ? ":memory:"
      : path.isAbsolute(configured)
      ? configured
      : path.resolve(process.cwd(), configured);

  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  return createLocalSqliteAdapter(new DatabaseSync(dbPath));
}

export function getDb() {
  if (!dbPromise) {
    dbPromise = initDbAdapter().then(migrate).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export function resetDbForTesting(customRawSqliteDb) {
  dbPromise = customRawSqliteDb
    ? migrate(createLocalSqliteAdapter(customRawSqliteDb))
    : null;
}
