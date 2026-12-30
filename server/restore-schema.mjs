// A revision covers every table read or replaced by a restore. It changes in
// the writer's transaction, including writes from other processes and cron.
export const restoredTables = {
  fundAccounts:"fund_accounts", creditAccounts:"credit_accounts", expenseRecords:"daily_expenses",
  snapshots:"daily_snapshots", woolRecords:"wool_records", stockpileItems:"stockpile_items",
  monthlyBudgets:"monthly_budgets", billPlans:"bill_plans", billPayments:"bill_payments",
  cashTransactions:"cash_transactions", recurringRules:"recurring_rules", billCycles:"bill_cycles",
  entryTemplates:"entry_templates", statementBatches:"statement_batches", statementRows:"statement_rows",
  investmentEvents:"investment_events", itemEvents:"item_events", valuationChanges:"valuation_changes",
  reviewGoals:"review_goals", archiveRuns:"archive_runs",
};
const tables = [...Object.values(restoredTables), "cash_reserves", "checkin_receipts"];
const settings = "UPDATE OF stockpile_valuation_mode, monthly_budget_cents, home_layout";
export function cleanRestoreUploads(db) {
  return db.run("DELETE FROM restore_uploads WHERE expires_at<=?", [Date.now()]);
}
const bump = ref => `INSERT INTO ledger_versions(user_id,revision) VALUES (${ref},1)
  ON CONFLICT(user_id) DO UPDATE SET revision=ledger_versions.revision+1`;

export function restoreSchema(dialect) {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS ledger_versions (
      user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, revision BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS restore_uploads (
      user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      upload_id TEXT NOT NULL, byte_count BIGINT NOT NULL, digest TEXT NOT NULL,
      expires_at BIGINT NOT NULL, proof TEXT, preview_revision BIGINT,
      UNIQUE(user_id,upload_id)
    )`,
    `CREATE TABLE IF NOT EXISTS restore_parts (
      user_id BIGINT NOT NULL, upload_id TEXT NOT NULL, part_no INTEGER NOT NULL,
      encoded TEXT NOT NULL, PRIMARY KEY(user_id,upload_id,part_no),
      FOREIGN KEY(user_id,upload_id) REFERENCES restore_uploads(user_id,upload_id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS restore_receipts (
      user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      upload_id TEXT NOT NULL, proof TEXT NOT NULL, result_json TEXT NOT NULL
    )`,
    "CREATE INDEX IF NOT EXISTS idx_restore_expiry ON restore_uploads(expires_at)",
  ];
  if (dialect === "postgres") {
    return [...ddl,
      `CREATE OR REPLACE FUNCTION bump_ledger_version() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE owner_id BIGINT;
        BEGIN
          IF TG_TABLE_NAME='users' THEN owner_id := NEW.id;
          ELSIF TG_OP='DELETE' THEN owner_id := OLD.user_id;
          ELSE owner_id := NEW.user_id;
          END IF;
          IF EXISTS (SELECT 1 FROM users WHERE id=owner_id) THEN
            ${bump("owner_id")};
          END IF;
          RETURN NULL;
        END; $$`,
      ...[...tables, "users"].map(table => `CREATE TRIGGER version_${table}
        AFTER ${table === "users" ? settings : "INSERT OR UPDATE OR DELETE"} ON ${table}
        FOR EACH ROW EXECUTE FUNCTION bump_ledger_version()`),
    ];
  }
  for (const table of [...tables, "users"]) {
    for (const action of table === "users" ? [settings] : ["INSERT", "UPDATE", "DELETE"]) {
      const ref = table === "users" ? "NEW.id" : action === "DELETE" ? "OLD.user_id" : "NEW.user_id";
      ddl.push(`CREATE TRIGGER IF NOT EXISTS version_${table}_${action.split(" ")[0]}
        AFTER ${action} ON ${table} WHEN EXISTS (SELECT 1 FROM users WHERE id=${ref})
        BEGIN ${bump(ref)}; END`);
    }
  }
  return ddl;
}
