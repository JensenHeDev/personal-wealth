import { validateInvestments } from "./investment-backup.mjs";
import { containsFullCardNumber } from "./account-fields.mjs";
import { validateItems } from "./item-backup.mjs";
import { validateReviewSettings } from "./review-settings.mjs";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { validDate } from "./money.mjs";
import { validateCashBackup } from "./cash-backup.mjs";
import { validateStatements } from "./statements.mjs";
import { validatePlanningBackup } from "./plan-backup.mjs";
export { validDate } from "./money.mjs";

export const MAX_RESTORE_BYTES = 32 * 1024 * 1024;
const fields = {
  fundAccounts: ["balance_cents", "daily_pnl_cents"],
  creditAccounts: ["credit_limit_cents", "current_debt_cents"],
  expenseRecords: ["amount_cents"],
  woolRecords: ["cost_cents", "face_value_cents", "actual_income_cents"],
  stockpileItems: ["cost_unit_price_cents", "current_unit_price_cents"],
  snapshots: ["net_worth_cents", "total_funds_cents", "total_debt_cents", "stockpile_value_cents"],
};

const v4Fields = {
  ...fields,
  monthlyBudgets: ["amount_cents"],
  billPlans: ["amount_cents", "paid_cents"],
  billPayments: ["amount_cents"],
};
const v5Fields = { ...v4Fields, cashTransactions: ["amount_cents", "ledger_delta_cents"] };
const v7Fields = { ...v5Fields, recurringRules: ["amount_cents"], billCycles: [], entryTemplates: ["amount_cents"] };
const v8Fields = { ...v7Fields, statementBatches: ["row_count"], statementRows: ["line_no", "active"] };
const v9Fields = { ...v8Fields, investmentEvents: ["seq_no","units","price","amount_cents","basis_cents","fee_cents","position_cents"] };
const v10Fields = { ...v9Fields, itemEvents: ["seq_no","units","amount_cents","basis_cents"],
  valuationChanges: ["seq_no","cost_cents","market_cents","delta_cents"] };
const v11Fields = { ...v10Fields, reviewGoals: ["worth_cents","surplus_cents","revision"] };
const v12Fields = { ...v11Fields, archiveRuns:["attempts"] };
const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export function makeBackup(payload) {
  const data = {
    schemaVersion: 12,
    homeLayout: payload.homeLayout,
    exportedAt: new Date().toISOString(),
    username: payload.user.username,
    stockpileValuationMode: payload.user.stockpile_valuation_mode,
    monthlyBudgetCents: payload.user.monthly_budget_cents,
    reserveCents: payload.forecast.reserveCents,
    counts: {},
  };
  for (const key of Object.keys(v12Fields)) {
    data[key] = payload[key];
    data.counts[key] = payload[key].length;
  }
  return { ...data, checksum: digest(data) };
}

export function packBackup(data) {
  const raw = JSON.stringify(data);
  if (Buffer.byteLength(raw) > MAX_RESTORE_BYTES) throw Error("当前账本超出可回退大小，已停止覆盖");
  return gzipSync(raw).toString("base64");
}

export function unpackBackup(blob) {
  try {
    const json = gunzipSync(Buffer.from(blob, "base64"), { maxOutputLength: MAX_RESTORE_BYTES });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
  } catch {
    throw Error("备份压缩数据损坏或解压后超过 32 MiB");
  }
}

export function validateBackup(backup) {
  if (!backup || typeof backup !== "object") throw new Error("无效的备份文件");
  if (backup.schemaVersion === undefined && ("counts" in backup || "checksum" in backup)) {
    throw Error("备份缺少版本信息");
  }
  if (backup.schemaVersion !== undefined) {
    if (![3, 4, 5, 6, 7, 8, 9, 10, 11, 12].includes(backup.schemaVersion)) throw new Error("不支持此备份版本，请先更新应用");
    const { checksum, ...data } = backup;
    if (!checksum || checksum !== digest(data)) throw new Error("备份完整性校验失败，未修改当前账本");
  }
  if (!["cost", "market"].includes(backup.stockpileValuationMode) ||
      !Number.isSafeInteger(backup.monthlyBudgetCents) || backup.monthlyBudgetCents < 0) {
    throw new Error("备份的预算或估值设置不完整");
  }
  const dates = new Set();
  if (!(backup.schemaVersion >= 7) && (backup.recurringRules || backup.billCycles || backup.entryTemplates ||
      backup.billPlans?.some(p => p.rule_id != null || p.cycle_month != null))) {
    throw new Error("周期或模板备份缺少对应版本，已停止恢复");
  }
  const collections = backup.schemaVersion === 12 ? v12Fields : backup.schemaVersion === 11 ? v11Fields : backup.schemaVersion === 10 ? v10Fields : backup.schemaVersion === 9 ? v9Fields : backup.schemaVersion === 8 ? v8Fields : backup.schemaVersion === 7 ? v7Fields : backup.schemaVersion >= 5 ? v5Fields :
    backup.schemaVersion === 4 ? v4Fields : fields;
  if (backup.schemaVersion && (!backup.counts || Array.isArray(backup.counts) ||
      Object.keys(backup.counts).some(k => !Object.hasOwn(collections,k)))) throw Error("备份记录数清单与版本不符");
  const owners = new Set();
  for (const [table, required] of Object.entries(collections)) {
    const ids = new Set();
    const rows = backup[table];
    if (!Array.isArray(rows) || (backup.schemaVersion && backup.counts?.[table] !== rows.length)) {
      throw new Error(`备份缺少 ${table} 或记录数不符，已停止恢复`);
    }
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row) || required.some(key => !Number.isSafeInteger(row[key])) ||
          Object.entries(row).some(([k, v]) => k.endsWith("_cents") && v !== null && !Number.isSafeInteger(v))) {
        throw new Error(`${table} 金额格式异常，已停止恢复`);
      }
      if (row.user_id != null) {
        owners.add(row.user_id);
        if (!Number.isSafeInteger(row.user_id) || row.user_id < 1 || owners.size > 1) throw Error("备份记录所属账本不一致");
      }
      if (row.id != null) {
        if (!Number.isSafeInteger(row.id) || row.id < 1 || ids.has(row.id)) throw Error("备份记录编号无效或重复");
        ids.add(row.id);
      }
      if ((table === "fundAccounts" && containsFullCardNumber(row.name)) ||
          (table === "creditAccounts" && [row.bank_or_platform,row.card_alias].some(containsFullCardNumber))) {
        throw Error("账户名称疑似包含完整银行卡号，已停止恢复");
      }
      if (table === "snapshots") {
        if (!validDate(row.snapshot_date) || dates.has(row.snapshot_date)) throw new Error("备份包含重复或无效快照日期");
        dates.add(row.snapshot_date);
        if (row.net_worth_cents !== row.total_funds_cents - row.total_debt_cents + row.stockpile_value_cents) {
          throw new Error("快照金额不平，请核对原始备份");
        }
        if (typeof row.detail_json === "string") JSON.parse(row.detail_json || "{}");
      }
      if ((table === "expenseRecords" && (!validDate(row.expense_date) || (row.amount_cents <= 0 && !(backup.schemaVersion >= 6 && row.transaction_id && row.amount_cents < 0)))) ||
          (table === "woolRecords" && !validDate(row.record_date)) ||
          (table === "stockpileItems" && (!Number.isFinite(row.quantity) || row.quantity < 0))) {
        throw new Error(`${table} 日期、数量或金额无效`);
      }
    }
  }
  if (backup.schemaVersion >= 4) validatePlanningBackup(backup);
  else if (backup.billPlans || backup.monthlyBudgets || backup.billPayments || backup.reserveCents != null ||
      backup.expenseRecords.some(row => row.bill_payment_id != null)) {
    throw new Error("账单备份缺少版本信息，已停止恢复");
  }
  if (backup.schemaVersion >= 12) {
    const seen = new Set();
    const validSource = r => {
      if (!["checkin","copy","backfill","unknown"].includes(r.origin) ||
          typeof r.detail_json !== "string" || typeof r.note !== "string" || typeof r.updated_at !== "string" ||
          !["total_funds_cents","total_debt_cents","stockpile_cost_cents","stockpile_market_cents",
            "stockpile_value_cents","net_worth_cents","daily_expense_cents","daily_investment_pnl_cents",
            "wool_daily_balance_cents"].every(k => Number.isSafeInteger(r[k])) ||
          !(Number.isSafeInteger(r.daily_income_cents) || (r.origin==="unknown" && r.daily_income_cents===null)) ||
          !["cost","market"].includes(r.stockpile_mode_used)) return false;
      const detail = JSON.parse(r.detail_json || "{}");
      if (!detail || typeof detail !== "object" || Array.isArray(detail) ||
          !["funds","debts"].every(k => detail[k] == null ||
            (Array.isArray(detail[k]) && detail[k].every(a => a && typeof a==="object")))) return false;
      return r.origin === "unknown" || (r.stockpile_value_cents === r["stockpile_"+r.stockpile_mode_used+"_cents"] &&
        (r.origin === "backfill" ? !detail.funds && !detail.debts && r.daily_investment_pnl_cents === 0 :
          Array.isArray(detail.funds) && Array.isArray(detail.debts) &&
          detail.funds.reduce((n,a)=>n+a.balance_cents,0)+detail.debts.reduce((n,a)=>n+a.surplus_cents,0)===r.total_funds_cents &&
          detail.debts.reduce((n,a)=>n+a.current_debt_cents,0)===r.total_debt_cents));
    };
    for (const r of backup.snapshots) {
      if (!validSource(r) || !Number.isSafeInteger(r.revision) || r.revision < 0 ||
          (r.daily_income_cents !== null && !Number.isSafeInteger(r.daily_income_cents)) ||
          (r.revision === 0 ? r.first_json !== null : typeof r.first_json !== "string")) throw Error("快照来源或版本有误");
      if (r.revision) {
        const first = JSON.parse(r.first_json);
        if (!first || !validSource(first) ||
            first.net_worth_cents !== first.total_funds_cents-first.total_debt_cents+first.stockpile_value_cents)
          throw Error("快照原始金额或来源有误");
      }
    }
    for (const r of backup.archiveRuns) {
      if (!validDate(r.archive_date) || seen.has(r.archive_date) || !["auto","manual","checkin"].includes(r.method) ||
        !["saved","failed","deleted"].includes(r.status) || (r.status !== "failed" && (r.status === "saved") !== dates.has(r.archive_date)) ||
        r.attempts < 1 || typeof r.updated_at !== "string") throw Error("归档任务与快照不一致");
      seen.add(r.archive_date);
    }
  } else if (backup.archiveRuns != null) throw Error("归档任务缺少版本信息");
  validateReviewSettings(backup);
  validateCashBackup(backup);
  validateStatements(backup);
  validateInvestments(backup);
  validateItems(backup);
  return backup;
}
