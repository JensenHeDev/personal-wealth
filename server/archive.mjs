import { createHash } from "node:crypto";
import { getDb } from "./db.mjs";
import { cleanRestoreUploads } from "./restore-schema.mjs";
import { getLocalDateString, getNowTimestampString, validDate } from "./money.mjs";
import { planMoney, conflict, validKey } from "./planning.mjs";
import { stockTotals } from "./items.mjs";
import { syncUserMarketAccounts } from "./market.mjs";

export const shift = (day,n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0,10);
export const originNames = { checkin:"真实盘点", copy:"当前值复制", backfill:"事后补录", unknown:"来源未知" };
const fields = ["total_funds_cents","total_debt_cents","stockpile_cost_cents","stockpile_market_cents",
  "stockpile_value_cents","stockpile_mode_used","net_worth_cents","daily_investment_pnl_cents",
  "wool_daily_balance_cents","daily_expense_cents","daily_income_cents","detail_json","note","updated_at","origin"];
export const summaryFields = ["id","snapshot_date","net_worth_change_cents","prev_snapshot_date","revision",
  ...fields.filter(k => k !== "detail_json")].join(",");

// Re-evaluate both neighbours inside the write batch, after the new balances
// and journal projections. Serialize snapshot changes per owner on Postgres.
const lock = user => ({ sql:"UPDATE users SET stock_revision=stock_revision WHERE id=?", params:[user] });
function repair(user, day, deleted = false) {
  const previous = field => `(SELECT p.${field} FROM daily_snapshots p WHERE p.user_id=daily_snapshots.user_id
    AND p.snapshot_date<daily_snapshots.snapshot_date ORDER BY p.snapshot_date DESC LIMIT 1)`;
  return { sql:`UPDATE daily_snapshots SET prev_snapshot_date=${previous("snapshot_date")},
    net_worth_change_cents=net_worth_cents-${previous("net_worth_cents")}
    WHERE user_id=? AND snapshot_date IN (SELECT snapshot_date FROM daily_snapshots
      WHERE user_id=? AND snapshot_date${deleted ? ">" : ">="}? ORDER BY snapshot_date LIMIT ${deleted ? 1 : 2})`,
    params:[user,user,day] };
}

function outcome(user, day, method, status) {
  // An automatic attempt never claims a manual capture, even if the first
  // check was made before another request saved or deleted that day.
  const auto = method === "auto";
  const guard = auto || status === "deleted" ? `WHERE NOT EXISTS
    (SELECT 1 FROM daily_snapshots WHERE user_id=? AND snapshot_date=?)` : "";
  const update = auto ? "WHERE archive_runs.status='failed'" :
    status === "failed" ? "WHERE archive_runs.status<>'deleted'" : "";
  return { sql:`INSERT INTO archive_runs(user_id,archive_date,method,status,attempts,updated_at)
    SELECT ?,?,?,?,1,? ${guard} ON CONFLICT(user_id,archive_date) DO UPDATE SET
    attempts=archive_runs.attempts+1, method=excluded.method, status=excluded.status, updated_at=excluded.updated_at
    ${update}`,
    params:[user,day,method,status,getNowTimestampString(),...(guard ? [user,day] : [])] };
}

export async function removeSnapshot(db, user, id) {
  const row = await db.get("SELECT snapshot_date FROM daily_snapshots WHERE user_id=? AND id=?", [user,id]);
  if (!row) return false;
  const day = row.snapshot_date;
  const changes = await db.batch([lock(user), {sql:"DELETE FROM daily_snapshots WHERE user_id=? AND id=?", params:[user,id]},
    repair(user,day,true),outcome(user,day,"manual","deleted")]);
  return changes[1] === 1;
}

// The same effective date rules feed the capture and subsequent comparisons.
// Reversals remove a projection or set reversed_on. Never add both copies.
export function dayFlows(user, day) {
  return {
    sql:`COALESCE((SELECT SUM(amount_cents) FROM daily_expenses WHERE user_id=? AND expense_date=?),0) AS expense_cents,
      COALESCE((SELECT SUM(amount_cents) FROM cash_transactions WHERE user_id=? AND posted_on=?
        AND kind='income' AND reversed_on IS NULL),0) AS income_cents,
      COALESCE((SELECT SUM(CASE WHEN status='sold' THEN actual_pnl_cents ELSE -cost_cents END)
        FROM wool_records WHERE user_id=? AND deleted=0 AND (
        (status='sold' AND COALESCE(redeemed_on,record_date)=?) OR (status!='sold' AND expires_on=?)
        OR (status='expired' AND expires_on IS NULL AND record_date=?))),0) AS wool_cents`,
    params:[user,day,user,day,user,day,shift(day,-1),day],
  };
}

export async function revised(db,user,rows) {
  if (!rows.length) return rows;
  const queries = rows.map(s => dayFlows(user,s.snapshot_date));
  const flows = await db.all(queries.map((q,i) => "SELECT "+i+" AS sort_order,"+q.sql).join(" UNION ALL ")+
    " ORDER BY sort_order", queries.flatMap(q => q.params));
  return rows.map((r,i) => {
    const {sort_order,...now} = flows[i];
    const changes = ["expense","income","wool"].filter(k => {
      const original = r[k === "wool" ? "wool_daily_balance_cents" : "daily_"+k+"_cents"];
      return original != null && original !== now[k+"_cents"];
    });
    return { ...r, latest:now, changes };
  });
}

function manualAmounts(body) {
  const values = ["funds","debt","cost","market"].map(key => planMoney(body[key+"_yuan"]));
  if (!["cost","market"].includes(body.mode)) throw Error("请选择补录时的库存口径");
  const active = values[body.mode === "cost" ? 2 : 3];
  if (!Number.isSafeInteger(values[0]-values[1]+active)) throw Error("补录净资产超出范围");
  return [...values,active,body.mode,values[0]-values[1]+active];
}

// Derive account slices and totals in one SQL statement. Both see the exact
// post-checkin rows, including credit surpluses. Stock cost keeps the existing
// BigInt rounding and is guarded by the user's inventory revision.
export async function snapshotBatch(db,user,day,method,body = {}) {
  const auto = method === "auto", backfill = method === "manual" && body.origin === "backfill";
  const origin = backfill ? "backfill" : method === "checkin" ? "checkin" : "copy";
  if (!validDate(day) || day > getLocalDateString() || (method !== "manual" && day !== getLocalDateString()))
    throw Error("只能归档今天，往日请在历史页明确补录或复制");
  const note = String(body.note ?? "").trim();
  const pg = db.dialect === "postgres";
  const obj = pg ? "json_build_object" : "json_object";
  const array = pg ? "json_agg" : "json_group_array";
  // SQLite 3.54 returns plain text across the scalar subquery boundary.
  // Restore JSON type at the outer object, including for empty arrays.
  const asJson = pg ? "" : "json";
  const json = names => names.map(name => `'${name}',daily_snapshots.${name}`).join(",");
  const first = `CAST(${obj}(${json(fields)}) AS TEXT)`;
  const flows = dayFlows(user,day);
  const params = [...flows.params];
  let amounts, cte = "", from = "";
  if (backfill) {
    amounts = `${Array(5).fill("CAST(? AS BIGINT)").join(",")},CAST(? AS TEXT),CAST(? AS BIGINT),0`;
    params.push(user,day,...manualAmounts(body));
  } else {
    const {stock_revision} = await db.get("SELECT stock_revision FROM users WHERE id=?", [user]);
    const {cost,market} = stockTotals(await db.all("SELECT * FROM stockpile_items WHERE user_id=? AND deleted=0",[user]));
    cte = `, funds AS (SELECT *,CASE WHEN (investment_since IS NOT NULL AND pnl_day=?)
        OR (investment_since IS NULL AND (price_kind='manual' OR (price_kind='' AND auto_sync=0))
          AND COALESCE(NULLIF(price_day,''),SUBSTR(updated_at,1,10))=?)
        THEN daily_pnl_cents ELSE 0 END AS pnl FROM fund_accounts WHERE user_id=? ORDER BY sort_order,id),
      debts AS (SELECT * FROM credit_accounts WHERE user_id=? ORDER BY sort_order,id),
      balances AS (SELECT COALESCE((SELECT SUM(balance_cents) FROM funds),0)+COALESCE((SELECT SUM(surplus_cents) FROM debts),0) AS cash,
        COALESCE((SELECT SUM(current_debt_cents) FROM debts),0) AS debt,
        CASE WHEN stock_revision=? THEN CAST(? AS BIGINT) ELSE NULL END AS cost,
        CAST(? AS BIGINT) AS market, stockpile_valuation_mode AS mode FROM users WHERE id=?),
      assets AS (SELECT *,CASE WHEN mode='market' THEN market ELSE cost END AS active FROM balances)`;
    from = " CROSS JOIN assets";
    amounts = `cash,debt,cost,market,active,mode,cash-debt+active,
      COALESCE((SELECT SUM(pnl) FROM funds WHERE category IN ('fund','stock')),0)`;
    params.push(day,day,user,user,stock_revision,cost,market,user,user,day);
  }
  const details = backfill ? "'{}'" : `CAST(${obj}(
    'funds',${asJson}((SELECT COALESCE(${array}(${obj}('name',name,'category',category,'balance_cents',balance_cents,
      'daily_pnl_cents',pnl,'price_day',price_day,'price_kind',price_kind,'quote_source',quote_source,
      'pnl_pending',CASE WHEN category IN ('stock','fund') AND (balance_cents<>0 OR ticker<>'') AND
      ((investment_since IS NULL AND pnl=0) OR (investment_since IS NOT NULL AND (pnl_day<>? OR (shares_micros<>0 AND price_day<>?)))) THEN 1 ELSE 0 END)),'[]') FROM funds)),
    'debts',${asJson}((SELECT COALESCE(${array}(${obj}('bank_or_platform',bank_or_platform,'card_alias',card_alias,
      'category',category,'credit_limit_cents',credit_limit_cents,'remaining_limit_cents',remaining_limit_cents,
      'current_debt_cents',current_debt_cents,'surplus_cents',surplus_cents)),'[]') FROM debts))) AS TEXT)`;
  if (!backfill) params.push(day,day);
  params.push(auto ? "自动归档" : note,getNowTimestampString(),origin);
  if (auto) params.push(user,day);
  const update = fields.map(k => k === "note" ?
    "note=CASE WHEN excluded.note='' THEN daily_snapshots.note ELSE excluded.note END" : k+"=excluded."+k);
  const sql = `WITH flow AS (SELECT ${flows.sql}) ${cte}
    INSERT INTO daily_snapshots(user_id,snapshot_date,${fields.join(",")})
    SELECT CAST(? AS BIGINT),CAST(? AS TEXT),${amounts},wool_cents,expense_cents,income_cents,${details},?,?,?
    FROM flow${from} WHERE ${auto ? "NOT EXISTS (SELECT 1 FROM archive_runs WHERE user_id=? AND archive_date=? AND status='deleted')" : "1=1"}
    ON CONFLICT(user_id,snapshot_date) DO ${auto ? "NOTHING" :
      "UPDATE SET first_json=COALESCE(daily_snapshots.first_json,"+first+"),revision=daily_snapshots.revision+1,"+update.join(",")}`;
  if (method !== "manual" && day !== getLocalDateString()) throw Error("已跨日，请刷新后再盘点");
  const saved = outcome(user,day,method,"saved");
  return auto ? [lock(user),saved,{sql,params},repair(user,day)] :
    [lock(user),{sql,params},repair(user,day),saved];
}

export async function captureSnapshotForDate(user,day,note,options={}) {
  const db = await getDb();
  const method = options.isAuto ? "auto" : "manual";
  // A lost response must not turn a retry into an extra revision. Check-in
  // identifiers cannot contain a colon, so the two receipt keys are disjoint.
  const key = options.batch_id;
  if (key != null && !validKey(key)) throw Error("归档编号无效");
  const fingerprint = key && createHash("sha256").update(JSON.stringify([
    day,note,options.origin,options.mode,options.funds_yuan,options.debt_yuan,options.cost_yuan,options.market_yuan,
  ])).digest("hex");
  const replay = async () => {
    const r = await db.get("SELECT fingerprint FROM checkin_receipts WHERE user_id=? AND batch_id=?",
      [user.id,"snapshot:"+key]);
    if (r && r.fingerprint !== fingerprint) throw conflict();
    return Boolean(r);
  };
  if (key && await replay()) return false;
  if (options.posted_on != null && options.posted_on !== getLocalDateString()) throw Error("已跨日，请刷新后再归档");
  const statements = await snapshotBatch(db,user.id,day,method,{...options,note});
  if (key) statements.push({sql:"INSERT INTO checkin_receipts(user_id,batch_id,fingerprint,changed) VALUES (?,?,?,1)",
    params:[user.id,"snapshot:"+key,fingerprint]});
  try {
    const changes = await db.batch(statements);
    return changes[method === "auto" ? 2 : 1] === 1;
  }
  catch (err) {
    if (key && await replay()) return false;
    if (method === "manual") await recordFailure(db,user.id,day,method);
    if (/stockpile_cost_cents/.test(err.message)) throw conflict();
    throw err;
  }
}

export async function recordFailure(db,user,day,method) {
  const stmt = outcome(user,day,method,"failed");
  await db.run(stmt.sql,stmt.params).catch(() => {});
}

export async function runAutoDailySnapshots(day = getLocalDateString()) {
  if (day !== getLocalDateString()) throw Error("自动归档只允许北京时间当天，停机期间的余额无法推断");
  const db = await getDb();
  await cleanRestoreUploads(db);
  const users = await db.all("SELECT id FROM users ORDER BY id");
  const result = { date:day,processedUsers:users.length,saved:0,skipped:0,failed:0 };
  for (const user of users) {
    for (let attempt=0; attempt<2; attempt++) {
      try {
        const existing = await db.get(`SELECT 1 AS cnt FROM daily_snapshots WHERE user_id=? AND snapshot_date=?
          UNION ALL SELECT 1 FROM archive_runs WHERE user_id=? AND archive_date=? AND status='deleted'`,[user.id,day,user.id,day]);
        if (existing) { result.skipped++; break; }
        if (day !== getLocalDateString()) throw Error("归档已跨日");
        if (!attempt) await syncUserMarketAccounts(user.id,{skipCache:true}).catch(() => {});
        const saved = await captureSnapshotForDate(user,day,"",{isAuto:true});
        result[saved ? "saved" : "skipped"]++;
        break;
      } catch {
        await recordFailure(db,user.id,day,"auto");
        if (attempt) result.failed++;
      }
    }
  }
  return result;
}
