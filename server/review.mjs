import { getDb } from "./db.mjs";
import { portfolio } from "./portfolio.mjs";
import { validPeriod } from "./review-settings.mjs";
import { safeInteger } from "../public/js/position.js";
import { reviewLabels } from "../public/js/review-model.js";
import { EXPENSE_CATEGORY_LABELS } from "../public/js/format.js";

const sum = values => values.reduce((s,n) => safeInteger(s + n), 0);
const previous = day => new Date(Date.parse(day) - 86400000).toISOString().slice(0,10);
function range(period, today) {
  if (!validPeriod(period) || period > today.slice(0,period.length)) throw new Error("请选择有效的月份或年份，不能晚于当前期间");
  const annual = period.length === 4;
  const start = period + (annual ? "-01-01" : "-01");
  const last = annual || period.endsWith("-12") ? period.slice(0,4) + "-12-31"
    : previous(period.slice(0,5) + String(Number(period.slice(5))+1).padStart(2,"0") + "-01");
  return { period, start, baseline:previous(start), end:last > today ? today : last, live:last >= today };
}

const investmentKinds = { opening:"期初", deposit:"入金", withdraw:"出金", buy:"买入", sell:"卖出",
  dividend:"分红", fee:"费用", manual:"手工盘点", confirmed:"确认净值", estimate:"估值", market:"证券行情" };
const cashKinds = { expense:"消费", income:"收入", refund:"退款", repayment:"信用还款", transfer:"内部转账", adjustment:"余额调整" };
const point = s => ({ date:s.snapshot_date, worth:s.net_worth_cents, funds:s.total_funds_cents,
  debt:s.total_debt_cents, stock:s.stockpile_value_cents, cost:s.stockpile_cost_cents, mode:s.stockpile_mode_used });

// A snapshot is an end-of-day observation. Only compare (previous, current].
// Cash and book cost are separate legs, even when a purchase nets to zero.
function compare(a,b,entries) {
  const change = safeInteger(b.worth - a.worth);
  const funds = safeInteger(b.funds - a.funds), debt = safeInteger(b.debt - a.debt);
  const basis = safeInteger(b.cost - a.cost);
  const premium = sum([b.stock,-b.cost,-a.stock,a.cost,-sum(entries.filter(e => e.key === "switch").map(e => e.cents))]);
  const costGap = safeInteger(basis - sum(entries.filter(e => e.cost).map(e => e.cents)));
  const observed = safeInteger(funds - debt);
  const accountGap = safeInteger(observed - sum(entries.filter(e => !e.cost && e.key !== "switch").map(e => e.cents)));
  const gap = safeInteger(accountGap + costGap);
  return { from:a.date, to:b.date, change, funds, debt, basis, premium, accountGap, costGap, gap };
}

export async function buildReview(payload, requested) {
  const { today, metrics:m, user:{ id:user }, fundAccounts, creditAccounts } = payload;
  const dates = range(requested ?? today.slice(0,7),today);
  const { period, start, baseline, end, live } = dates;
  const db = await getDb();
  const args = [user,start,end];
  const [goal, snapshots, transactions, legacy, counted, investments, items, switches] = await Promise.all([
    db.get("SELECT period,worth_cents,surplus_cents,revision FROM review_goals WHERE user_id=? AND period=?", [user,period]),
    db.all(`SELECT snapshot_date,origin,net_worth_cents,total_funds_cents,total_debt_cents,
      stockpile_cost_cents,stockpile_value_cents,stockpile_mode_used FROM daily_snapshots
      WHERE user_id=? AND snapshot_date BETWEEN ? AND ? ORDER BY snapshot_date`, [user,baseline,end]),
    db.all(`SELECT * FROM cash_transactions WHERE user_id=? AND posted_on BETWEEN ? AND ? AND reversed_on IS NULL`,args),
    db.all(`SELECT expense_date,category,amount_cents,note FROM daily_expenses WHERE user_id=?
      AND expense_date BETWEEN ? AND ? AND transaction_id IS NULL AND bill_payment_id IS NULL`,args),
    db.all(`SELECT p.posted_on,p.amount_cents,b.kind,b.title FROM bill_payments p JOIN bill_plans b
      ON b.user_id=p.user_id AND b.plan_id=p.plan_id WHERE p.user_id=? AND p.posted_on BETWEEN ? AND ?
      AND p.reversed_on IS NULL AND p.mode='counted'`,args),
    // Replay from opening so an earlier cost basis or a late price can affect the selected period.
    db.all(`SELECT * FROM investment_events WHERE user_id=? AND trade_day<=? AND reversed_on IS NULL
      ORDER BY fund_id,seq_no`,[user,end]),
    db.all(`SELECT e.*,s.name,w.item_name FROM item_events e
      LEFT JOIN stockpile_items s ON s.user_id=e.user_id AND s.item_key=e.item_key
      LEFT JOIN wool_records w ON w.user_id=e.user_id AND w.item_key=e.item_key
      WHERE e.user_id=? AND e.posted_on BETWEEN ? AND ? AND e.reversed_on IS NULL`,args),
    db.all(`SELECT * FROM valuation_changes WHERE user_id=? AND changed_at>=? AND changed_at<? ORDER BY seq_no`,
      [user,start,end + " 24:00:00"]),
  ]);

  const points = snapshots.filter(s => !live || s.snapshot_date < end).map(point);
  if (live) points.push({ date:end, worth:m.netWorthCents, funds:m.totalFundsCents, debt:m.totalDebtCents,
    stock:m.stockpileActiveValueCents, cost:m.stockpileCostCents, mode:m.valuationMode });
  const opening = points[0]?.date === baseline ? points[0] : null;
  const closing = points.at(-1)?.date === end ? points.at(-1) : null;
  const names = new Map(fundAccounts.map(a => [a.id,a.name]));
  const cards = new Map(creditAccounts.map(a => [a.id,a.card_alias || a.bank_or_platform]));
  const entries = [], evidence = [];
  const add = (key,date,label,cents,extra) => entries.push({ key,date,label,cents,...extra });
  const reference = (date,label,cents) => evidence.push({ date,label,cents });
  const join = (...parts) => parts.filter(Boolean).join(" · ");
  const category = x => EXPENSE_CATEGORY_LABELS[x] || "其他";
  for (const t of transactions) {
    const { posted_on:day, amount_cents:n, kind, transaction_id:id } = t;
    if (/^(lot|inv):/.test(id)) continue; // Paired business events below are the only source.
    const label = join(cashKinds[kind],names.get(t.fund_id),cards.get(t.credit_id),names.get(t.to_fund_id),
      kind === "expense" && category(t.category),t.note);
    if (kind === "transfer" || kind === "repayment") reference(day,label,n);
    else if (kind === "adjustment") add("adjustment",day,label,(t.observed_cents-t.before_cents)*(t.credit_id ? -1 : 1));
    else {
      const signed = kind === "expense" ? -n : n;
      if (t.mode === "stats") reference(day,join("仅统计",label),signed);
      else add(kind === "income" ? "income" : "spending",day,label,signed);
    }
  }
  for (const e of legacy) reference(e.expense_date,join("旧消费 · 仅统计",category(e.category),e.note),-e.amount_cents);
  for (const b of counted) reference(b.posted_on,join("已盘点 · 仅登记",b.title),b.kind === "income" ? b.amount_cents : -b.amount_cents);

  const books = new Map();
  for (const e of investments) {
    if (!books.has(e.fund_id)) books.set(e.fund_id,[]);
    books.get(e.fund_id).push(e);
    if (e.trade_day < start || !["deposit","withdraw"].includes(e.kind)) continue;
    const signed = e.kind === "deposit" ? e.amount_cents : -e.amount_cents;
    const label = join(names.get(e.fund_id),investmentKinds[e.kind],names.get(e.cash_id),e.note);
    if (e.cash_id) reference(e.trade_day,join("内部划转",label),signed);
    else add("funding",e.trade_day,label,signed);
  }
  for (const [id,events] of books) {
    const byId = new Map(events.map(e => [e.event_id,e]));
    for (const d of portfolio(events).calendar) {
      if (d.day < start) continue;
      const actions = [...new Set(d.ids.map(k => investmentKinds[byId.get(k).kind]))];
      if (!d.pnl && actions.every(x => ["期初","入金","出金"].includes(x))) continue;
      add("investment",d.day,join(names.get(id),actions.join("、"),d.pending && "持仓价格待更新",d.source),
        d.pnl,{ realized:d.realized });
    }
  }
  for (const e of items) {
    const { posted_on:day, amount_cents:n, kind, basis_cents:basis } = e;
    if (kind === "saving" || kind === "cashback") {
      if (!e.cash_id) reference(day,join(kind === "saving" ? "权益节省" : "返现仅登记",e.item_name),n);
      continue; // perk: is already included in confirmed income.
    }
    const label = join(({ in:"入库", sale:"售出", consume:"消耗" })[kind],e.name,e.note);
    add("stock",day,join(label,"库存成本",!e.cash_id && kind !== "consume" && "仅登记"),kind === "in" ? basis : -basis,{ cost:true });
    if (e.cash_id) add("stock",day,join(label,kind === "in" ? "支付" : "收款",names.get(e.cash_id)),kind === "in" ? -n : n);
  }
  for (const s of switches) add("switch",s.changed_at.slice(0,10),s.mode === "market" ? "切换至估值" : "切换至成本",s.delta_cents);

  const byDate = (a,b) => a.date.localeCompare(b.date);
  entries.sort(byDate);
  const intervals = [];
  let cursor = 0;
  for (let i=1; i<points.length; i++) {
    const a = points[i-1], b = points[i];
    while (entries[cursor]?.date <= a.date) cursor++;
    const first = cursor;
    while (entries[cursor]?.date <= b.date) cursor++;
    intervals.push(compare(a,b,entries.slice(first,cursor)));
  }
  const total = opening && closing ? compare(opening,closing,entries) : null;
  if (total) {
    for (const span of intervals) if (span.premium) add("premium",span.to,"较 " + span.from + " 的库存估值差变化",span.premium);
  }
  const groups = Object.keys(reviewLabels).map(key => {
    const rows = entries.filter(e => e.key === key).sort(byDate).reverse();
    return { key, rows, cents:key === "premium" && !total ? null : sum(rows.map(r => r.cents)) };
  });
  const values = Object.fromEntries(groups.map(g => [g.key,g.cents]));
  const explained = sum(groups.map(g => g.cents ?? 0));
  if (total && safeInteger(explained + total.gap) !== total.change) throw new Error("金额无法对平，请核对快照");
  const warnings = [];
  const references = snapshots.filter(s => (!live || s.snapshot_date < end) && s.origin !== "checkin");
  if (references.length) warnings.push("区间含 " + references.length + " 条复制、补录或来源未知的快照，请核对历史依据。");
  if (!opening) warnings.push("缺少 " + baseline + " 的期初快照");
  if (!closing) warnings.push("缺少 " + end + " 的期末快照");
  if (!total) warnings.push("仅汇总已有记录，净资产变化和整期待核对差额未知。");
  if (fundAccounts.some(a => ["stock","fund"].includes(a.category) && !a.investment_since && (a.balance_cents || a.ticker))) {
    warnings.push("有投资账户尚未确认成本。盘点市值变化不计为投资收益。");
  }
  if (live && m.staleInvestmentCount) warnings.push("部分持仓价格待更新，当前净资产沿用账面值。");
  return { ...dates, opening, closing, total, intervals:intervals.reverse(), groups, explained,
    surplus:sum([values.income,values.spending]), realized:sum(entries.map(r => r.realized ?? 0)),
    evidence:evidence.sort(byDate).reverse(), warnings, goal:goal ?? { period, worth_cents:0, surplus_cents:0, revision:0 } };
}
