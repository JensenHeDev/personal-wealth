import { problem } from "./messages.mjs";
import { translator } from "../public/js/i18n.js";
import { revised, shift, summaryFields } from "./archive.mjs";
import { validDate } from "./money.mjs";
import { validMonth } from "./planning.mjs";
import { EXPENSE_CATEGORY_LABELS, WOOL_TYPE_LABELS } from "../public/js/format.js";

const size = 10;
function pagination({cnt},requested) {
  const total = Number(cnt), totalPages = Math.max(1,Math.ceil(total/size));
  const page = Math.max(1,Math.min(totalPages,Math.trunc(Number(requested)) || 1));
  const startIdx = (page-1)*size;
  return {total,totalPages,page,startIdx,endIdx:Math.min(startIdx+size,total)};
}
function filters(today,q,defaultRange) {
  const month = q.get("month") || today.slice(0,7), range = q.get("range") || defaultRange;
  const day = q.get("day") || today;
  if (!validDate(day) || !validMonth(month)) throw problem("filter.date");
  const days = Number(range.replace(/d$/,""));
  if (!["all","month","date","today","7","14","30","7d","14d","30d"].includes(range)) throw problem("filter.range");
  const dates = range === "month" ? [month+"-01",month+"-31"] :
    range === "date" ? [day,day] : range === "today" ? [today,today] :
    [7,14,30].includes(days) ? [shift(today,1-days),today] : ["0000-01-01","9999-12-31"];
  return {month,day,dates,search:(q.get("q") || "").trim().toLowerCase()};
}
const matches = (db,field) => db.dialect === "postgres" ?
  `STRPOS(LOWER(${field}),?)>0` : `INSTR(LOWER(${field}),?)>0`;
// Search both languages regardless of the display preference. Only these
// catalog constants enter the CASE expressions. The user's query stays bound.
const english = translator("en");
const bilingual = (zh, en) => Object.fromEntries(Object.entries(zh).map(([key,value]) =>
  [key, value + " " + en[key]]));
const expenseTerms = bilingual(EXPENSE_CATEGORY_LABELS,
  Object.fromEntries(Object.keys(EXPENSE_CATEGORY_LABELS).map(key => [key, english("category." + key)])));
const rewardTerms = bilingual(WOOL_TYPE_LABELS, {
  instant_discount:"Instant discount", coupon:"Coupon", resale:"Resale", cashback:"Cashback", other:"Other rewards",
});
const labels = (field,map) => `CASE ${field} ${Object.entries(map).map(([k,v]) =>
  `WHEN '${k}' THEN '${v.replaceAll("'", "''")}'`).join(" ")} ELSE '' END`;

export async function archiveHealth(db,user,today,detail=false) {
  const [stats, recent] = await Promise.all([
    db.get(`SELECT SUBSTR(created_at,1,10) AS joined,
      (SELECT updated_at FROM daily_snapshots WHERE user_id=users.id AND snapshot_date=?) AS today_saved,
      (SELECT MIN(archive_date) FROM archive_runs WHERE user_id=users.id) AS attempted,
      (SELECT MIN(snapshot_date) FROM daily_snapshots WHERE user_id=users.id) AS first_day,
      (SELECT COUNT(*) FROM daily_snapshots WHERE user_id=users.id AND snapshot_date<?) AS cnt
      FROM users WHERE id=?`,[today,today,user]),
    db.all(`SELECT archive_date,method,status,updated_at,attempts FROM archive_runs
      WHERE user_id=? ${detail ? "" : "AND archive_date=?"} ORDER BY archive_date DESC LIMIT 10`,detail ? [user] : [user,today]),
  ]);
  const start = [stats.joined,stats.first_day,stats.attempted,today].filter(validDate).sort()[0];
  const missing = Math.max(0,(Date.parse(today)-Date.parse(start))/86400000-stats.cnt);
  const gaps = [];
  if (missing && detail) {
    // Only return the newest gaps. A years-long outage costs one date pair.
    const nextDay = db.dialect === "postgres" ?
      "CAST(CAST(prev AS DATE)+1 AS TEXT)" : "date(prev,'+1 day')";
    const edges = await db.all(`WITH days AS (
      SELECT snapshot_date AS day FROM daily_snapshots WHERE user_id=? AND snapshot_date<?
      UNION ALL SELECT CAST(? AS TEXT) UNION ALL SELECT CAST(? AS TEXT)
    ), pairs AS (SELECT day,LAG(day) OVER (ORDER BY day) AS prev FROM days)
    SELECT day,prev FROM pairs WHERE ${nextDay}<day ORDER BY day DESC LIMIT 8`,
    [user,today,shift(start,-1),today]);
    for (const r of edges) gaps.push({from:shift(r.prev,1),to:shift(r.day,-1)});
  }
  return {missing,gaps,recent,todaySaved:stats.today_saved,failed:recent.some(r => r.archive_date === today && r.status === "failed")};
}

async function history(db,user,today,q) {
  const {dates} = filters(today,q,"all");
  const where = "FROM daily_snapshots WHERE user_id=? AND snapshot_date BETWEEN ? AND ?";
  const args = [user,...dates];
  const [bounds,months,health] = await Promise.all([
    db.get(`SELECT COUNT(*) AS cnt, MIN(snapshot_date) AS first_day,MAX(snapshot_date) AS last_day ${where}`,args),
    db.all(`SELECT SUBSTR(snapshot_date,1,7) AS month,COUNT(*) AS cnt FROM daily_snapshots
      WHERE user_id=? GROUP BY SUBSTR(snapshot_date,1,7) ORDER BY month DESC`,[user]),
    archiveHealth(db,user,today,true),
  ]);
  const page = pagination(bounds,q.get("page"));
  const [items,ends] = await Promise.all([
    db.all(`SELECT ${summaryFields} ${where} ORDER BY snapshot_date DESC LIMIT ? OFFSET ?`,[...args,size,page.startIdx]),
    page.total < 2 ? [] : db.all(`SELECT net_worth_cents FROM daily_snapshots WHERE user_id=?
      AND snapshot_date IN (?,?) ORDER BY snapshot_date`,[user,bounds.first_day,bounds.last_day]),
  ]);
  return {page,archive:health,snapshots:await revised(db,user,items),months:months.map(m=>m.month),
    count:months.reduce((s,m)=>s+m.cnt,0),delta:ends.length === 2 ? ends[1].net_worth_cents-ends[0].net_worth_cents : null};
}

async function wool(db,user,today,q) {
  const {day,dates,search} = filters(today,q,"all");
  const status = q.get("status") || "all";
  const tomorrow = db.dialect === "postgres" ? "CAST(CAST(expires_on AS DATE)+1 AS TEXT)" : "date(expires_on,'+1 day')";
  const common = `WITH current_claims AS (SELECT *,CASE WHEN status='pending' AND expires_on<? THEN 'expired'
    ELSE status END AS effective_status FROM wool_records WHERE user_id=? AND deleted=0),
    claims AS (SELECT *,CASE WHEN effective_status='expired' THEN -cost_cents ELSE actual_pnl_cents END AS effective_pnl_cents,
    COALESCE(redeemed_on,CASE WHEN effective_status='expired' THEN ${tomorrow} END,record_date) AS effective_day FROM current_claims)`;
  let where = "FROM claims WHERE effective_day BETWEEN ? AND ?";
  const args = [today,user,...dates];
  if (status === "due") {
    where += " AND effective_status='pending' AND expires_on<=?";
    args.push(shift(today,7));
  } else if (status !== "all") { where += " AND effective_status=?"; args.push(status); }
  if (search) {
    where += " AND "+matches(db,`item_name||' '||note||' '||item_key||' '||${labels("type",rewardTerms)}`);
    args.push(search);
  }
  const [totals,types] = await Promise.all([
    db.get(`${common} SELECT COUNT(*) AS cnt,COALESCE(SUM(effective_pnl_cents),0) AS net_cents ${where}`,args),
    db.all(`${common} SELECT type,effective_status,COUNT(*) AS cnt,SUM(effective_pnl_cents) AS net_cents,
      SUM(CASE WHEN effective_day=? THEN effective_pnl_cents ELSE 0 END) AS day_cents,
      SUM(CASE WHEN effective_day=? THEN face_value_cents ELSE 0 END) AS face_cents
      FROM claims GROUP BY type,effective_status`,[today,user,day,day]),
  ]);
  const page = pagination(totals,q.get("page"));
  const woolRecords = await db.all(`${common} SELECT * ${where} ORDER BY effective_day DESC,id DESC LIMIT ? OFFSET ?`,
    [...args,size,page.startIdx]);
  const keys = woolRecords.map(r=>r.item_key);
  const itemEvents = !keys.length ? [] : await db.all(`SELECT * FROM item_events WHERE user_id=?
    AND item_key IN (${keys.map(()=>"?").join(",")}) AND kind IN ('saving','cashback') ORDER BY item_key,seq_no`,[user,...keys]);
  return {page,woolRecords,itemEvents,types,filteredNet:totals.net_cents};
}

async function expenses(db,user,today,q) {
  const {month,dates,day,search} = filters(today,q,"month");
  const kind = q.get("kind") || "all", category = q.get("category");
  const start = month+"-01", end = month+"-31";
  const bounds = dates;
  // Keep only one row per movement. A linked expense is its budget projection.
  const base = `WITH journal AS (
    SELECT id,transaction_id,expense_date,created_at,'expense' AS kind,category,note,amount_cents,
      NULL AS reversed_on, NULL AS fund_id,NULL AS to_fund_id,NULL AS credit_id,NULL AS original_id
      FROM daily_expenses WHERE user_id=? AND transaction_id IS NULL AND expense_date BETWEEN ? AND ?
    UNION ALL
    SELECT NULL,transaction_id,posted_on,created_at,kind,category,note,amount_cents,
      reversed_on,fund_id,to_fund_id,credit_id,original_id
      FROM cash_transactions WHERE user_id=? AND posted_on BETWEEN ? AND ?
    )`;
  let where = " FROM journal j";
  const args = [user,...bounds,user,...bounds];
  if (search) {
    where += ` LEFT JOIN fund_accounts f ON f.user_id=? AND j.fund_id=f.id
      LEFT JOIN fund_accounts t ON t.user_id=? AND j.to_fund_id=t.id
      LEFT JOIN credit_accounts c ON c.user_id=? AND j.credit_id=c.id
      LEFT JOIN cash_transactions o ON o.user_id=? AND j.original_id=o.transaction_id
      LEFT JOIN statement_rows sr ON sr.user_id=? AND j.transaction_id=sr.transaction_id
      LEFT JOIN statement_batches b ON b.user_id=sr.user_id AND b.batch_id=sr.batch_id`;
    args.push(user,user,user,user,user);
  }
  const condition = kind === "reversed" ? "j.reversed_on IS NOT NULL" :
    "j.reversed_on IS NULL"+(kind === "all" ? "" : " AND j.kind=?");
  if (!["all","reversed"].includes(kind)) args.push(kind);
  where += " WHERE "+condition;
  const monthlyArgs = [user,start,end,user,start,end,...(!["all","reversed"].includes(kind) ? [kind] : []),start,end];
  where += " AND j.expense_date BETWEEN ? AND ?";
  args.push(...dates);
  if (category) { where += " AND j.kind IN ('expense','refund') AND j.category=?"; args.push(category); }
  if (search) {
    const text = `j.note||' '||j.expense_date||' '||COALESCE(f.name,'')||' '||COALESCE(t.name,'')||' '||
      COALESCE(c.bank_or_platform,'')||' '||COALESCE(c.card_alias,'')||' '||COALESCE(o.note,'')||' '||
      COALESCE(sr.batch_id,'')||' '||${labels("b.source",{wechat:"微信导入 WeChat import",alipay:"支付宝导入 Alipay import",bank:"银行导入 Bank import"})}||
      CASE WHEN j.fund_id IS NULL AND j.credit_id IS NULL THEN ' 仅统计 Statistics only' ELSE '' END||
      CASE WHEN j.kind='expense' THEN ' 支出 消费 Expense '||${labels("j.category",expenseTerms)}
      ELSE ${labels("j.kind",{income:"收入 Income",refund:"退款 Refund",transfer:"转账 Transfer",repayment:"还款 Repayment",adjustment:"余额调整 Balance adjustment"})} END`;
    where += " AND "+matches(db,text);
    args.push(search);
  }
  // Page one always starts at zero, even when empty. Select its IDs alongside
  // the totals instead of spending another remote round trip on the common path.
  const selectIds = offset => db.all(`${base} SELECT j.id,j.transaction_id ${where}
    ORDER BY j.expense_date DESC,j.created_at DESC,j.id DESC NULLS LAST,j.transaction_id LIMIT ? OFFSET ?`,[...args,size,offset]);
  const [totals,monthly,categories,byDay,income,firstIds] = await Promise.all([
    db.get(`${base} SELECT COUNT(*) AS cnt,COALESCE(SUM(CASE WHEN j.reversed_on IS NOT NULL THEN 0 WHEN j.kind='expense' THEN -j.amount_cents
      WHEN j.kind IN ('income','refund') THEN j.amount_cents ELSE 0 END),0) AS net_cents ${where}`,args),
    db.get(`${base} SELECT COUNT(*) AS cnt FROM journal j WHERE ${condition} AND j.expense_date BETWEEN ? AND ?`,monthlyArgs),
    db.all(`SELECT category,SUM(amount_cents) AS total_cents,SUM(CASE WHEN is_large=0 THEN amount_cents ELSE 0 END) AS regular_cents
      FROM daily_expenses WHERE user_id=? AND expense_date BETWEEN ? AND ? GROUP BY category`,[user,start,end]),
    db.all(`SELECT expense_date,SUM(amount_cents) AS amount_cents,COUNT(*) AS cnt FROM daily_expenses
      WHERE user_id=? AND (expense_date BETWEEN ? AND ? OR expense_date=?) GROUP BY expense_date`,[user,shift(today,-13),today,day]),
    db.get(`SELECT SUM(amount_cents) AS total_cents,SUM(CASE WHEN mode='account' THEN amount_cents ELSE 0 END) AS posted_cents
      FROM cash_transactions WHERE user_id=? AND posted_on BETWEEN ? AND ? AND kind='income' AND reversed_on IS NULL`,[user,start,end]),
    Number(q.get("page")) <= 1 ? selectIds(0) : null,
  ]);
  const page = {...pagination(totals,q.get("page")),monthly:monthly.cnt,net:totals.net_cents};
  const ids = firstIds ?? await selectIds(page.startIdx);
  const old = ids.filter(r=>r.id).map(r=>r.id), tx = ids.filter(r=>r.transaction_id).map(r=>r.transaction_id);
  const list = rows => rows.map(()=>"?").join(",");
  const [expenseRecords,cashTransactions] = await Promise.all([
    !old.length ? [] : db.all(`SELECT * FROM daily_expenses WHERE user_id=? AND id IN (${list(old)}) ORDER BY expense_date DESC,created_at DESC,id DESC`,[user,...old]),
    !tx.length ? [] : db.all(`SELECT c.*,o.note AS original_note,o.posted_on AS original_day,
      r.batch_id,r.line_no,b.source AS batch_source,e.item_key
      FROM cash_transactions c LEFT JOIN cash_transactions o ON o.user_id=c.user_id AND o.transaction_id=c.original_id
      LEFT JOIN statement_rows r ON r.user_id=c.user_id AND r.transaction_id=c.transaction_id
      LEFT JOIN statement_batches b ON b.user_id=r.user_id AND b.batch_id=r.batch_id
      LEFT JOIN item_events e ON e.user_id=c.user_id AND c.transaction_id LIKE 'perk:%' AND e.event_id=SUBSTR(c.transaction_id,6) AND e.kind='cashback'
      WHERE c.user_id=? AND c.transaction_id IN (${list(tx)}) ORDER BY c.posted_on DESC,c.created_at DESC,c.transaction_id`,[user,...tx]),
  ]);
  return {page,expenseRecords,cashTransactions,expenseSummary:{categories,byDay,income}};
}

export async function readPage(db,user,today,scope,q) {
  const fn = {history,wool,expenses}[scope];
  if (!["history","wool","expenses"].includes(scope)) throw problem("filter.type");
  return {owner:user,today,...await fn(db,user,today,q)};
}
