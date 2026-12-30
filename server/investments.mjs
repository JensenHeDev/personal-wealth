import { randomUUID } from "node:crypto";
import { getDb } from "./db.mjs";
import { getLocalDateString, getNowTimestampString, validDate } from "./money.mjs";
import { appendMovement, getTransaction } from "./cash.mjs";
import { conflict, nextRevision, planMoney, runPlanBatch, validKey } from "./planning.mjs";
import { decimal, fixed, marketCents, quantize, valuation } from "../public/js/position.js";
import { actions, isInvestment, portfolio, quoteKind, quotes, trades, transfers, validateEvent } from "./portfolio.mjs";

export const eventFields = ["event_id", "seq_no", "trade_day", "kind", "units", "price", "amount_cents",
  "fee_cents", "position_cents", "basis_cents", "source", "quote_time", "created_at", "note", "reversed_on"];
export function insertEvent(user, row, offsets) {
  const params = [user, ...eventFields.map(k => row[k])];
  function account(id) {
    if (id == null) return "NULL";
    if (!offsets) { params.push(id); return "?"; }
    params.push(user, offsets.get(id));
    return "(SELECT id FROM fund_accounts WHERE user_id=? ORDER BY id LIMIT 1 OFFSET ?)";
  }
  const sql = `INSERT INTO investment_events(user_id,${eventFields},fund_id,cash_id)
    VALUES (?,${eventFields.map(() => "?")},${account(row.fund_id)},${account(row.cash_id)})`;
  return { sql, params };
}

const history = (db, user, id) => db.all("SELECT * FROM investment_events WHERE user_id=? AND fund_id=? ORDER BY seq_no", [user, id]);
function blank(account, rows, now) {
  return { fund_id: account.id, seq_no: (rows.at(-1)?.seq_no || 0) + 1, created_at: now, reversed_on: null,
    units: 0, price: 0, amount_cents: 0, fee_cents: 0, position_cents: 0, basis_cents: 0,
    cash_id: null, source: "", quote_time: "", note: "" };
}

function parse(account, rows, body, now) {
  const { kind, trade_day, event_id } = body;
  if (!actions.includes(kind)) throw new Error("请选择投资操作");
  const e = { ...blank(account, rows, now), event_id, trade_day, kind, note: String(body.note ?? "").trim() };
  if (kind === "opening") {
    e.units = fixed(body.shares);
    e.basis_cents = planMoney(body.cost_yuan);
    e.amount_cents = planMoney(body.cash_yuan);
    e.position_cents = account.balance_cents - e.amount_cents;
  } else if (trades.includes(kind)) {
    e.units = fixed(body.shares);
    e.price = fixed(body.price, 4);
    e.amount_cents = marketCents(e.units, e.price);
    e.fee_cents = planMoney(body.fee_yuan ?? "0");
  } else if (kind === "manual") {
    e.price = fixed(body.price, 4);
  } else {
    e.amount_cents = planMoney(body.amount_yuan);
    if (body.cash_id != null) e.cash_id = Number(body.cash_id);
  }
  if (body.cash_id != null && !transfers.includes(kind)) throw new Error("只有出入金可以关联现金账户");
  return e;
}

function projection(account, result, now) {
  const { mark, units, balance, since, calendar } = result;
  const quote = quotes.includes(mark.kind);
  const day = calendar.at(-1);
  return {
    sql: `UPDATE fund_accounts SET shares_micros=?, shares=?, balance_cents=?, investment_since=?,
      daily_pnl_cents=?, pnl_day=?, price_day=?, price_kind=?, quote_nav_micros=?, quote_source=?, quote_updated_at=?,
      fetched_at=?, value_change_cents=NULL, quote_change_pct=0, updated_at=?, ${nextRevision} WHERE user_id=? AND id=?`,
    params: [units, Number(decimal(units)), balance, since, day.pnl, day.day, mark.trade_day, mark.kind, mark.price,
      mark.source, mark.quote_time, quote ? mark.created_at : "", now, account.revision, account.user_id, account.id],
  };
}

async function cashLeg(db, statements, user, row, body, reverse, today) {
  if (!row.cash_id) return;
  const id = "inv:" + row.event_id;
  let tx = await getTransaction(db, user, id);
  if (!reverse) {
    const bank = await db.get("SELECT * FROM fund_accounts WHERE user_id=? AND id=?", [user, row.cash_id]);
    if (!bank?.ledger_since || row.trade_day !== today) throw new Error("仅当天出入金可关联已开启流水的现金账户");
    const delta = row.kind === "deposit" ? -row.amount_cents : row.amount_cents;
    tx = { transaction_id: id, kind: "adjustment", mode: "account", posted_on: today,
      fund_id: bank.id, amount_cents: row.amount_cents, before_cents: bank.balance_cents,
      observed_cents: bank.balance_cents + delta, claim: "adjustment", category: "other", is_large: 0,
      note: delta < 0 ? "证券入金" : "证券出金" };
  }
  if (!tx) throw conflict();
  await appendMovement(db, statements, user, tx, { fund_revision: body.cash_revision }, reverse, today);
}

export async function saveInvestment(user, body, reverse) {
  const db = await getDb(), now = getNowTimestampString(), today = now.slice(0,10);
  if (!validKey(body.event_id)) throw new Error("投资流水编号无效");
  const account = await db.get("SELECT * FROM fund_accounts WHERE user_id=? AND id=?", [user, Number(body.fund_id)]);
  if (!isInvestment(account)) throw new Error("请选择股票或基金账户");
  const rows = await history(db, user, account.id);
  const requested = reverse ? null : parse(account, rows, body, now);
  const find = () => db.get("SELECT * FROM investment_events WHERE user_id=? AND event_id=?", [user, body.event_id]);
  function replay(saved) {
    if (saved.fund_id !== account.id || (reverse ? !saved.reversed_on : saved.reversed_on ||
        ["kind","trade_day","units","price","amount_cents","fee_cents","basis_cents","cash_id","note"].some(k => saved[k] !== requested[k]))) throw conflict();
    return { ok: true, event_id: saved.event_id, deduplicated: true };
  }
  const saved = await find();
  if (saved && (!reverse || saved.reversed_on)) return replay(saved);
  if (account.revision !== body.fund_revision) throw conflict();
  const statements = [];
  try {
    if (reverse) {
      if (!saved || saved.fund_id !== account.id || !actions.includes(saved.kind) ||
          rows.findLast(r => !r.reversed_on && actions.includes(r.kind))?.event_id !== saved.event_id) {
        throw new Error("请从最后登记的投资操作开始撤销");
      }
      if (saved.kind === "opening") throw new Error("已确认的期初不能直接撤销");
      rows.find(r => r.event_id === saved.event_id).reversed_on = today;
      statements.push({ sql: "UPDATE investment_events SET reversed_on=? WHERE user_id=? AND event_id=?",
        params: [today, user, saved.event_id] });
    } else {
      validateEvent(requested, today);
      if (requested.kind === "opening" && account.shares_micros && account.shares_micros !== requested.units) {
        throw new Error("期初份额与当前持仓不同，请先核对账户");
      }
      if (requested.kind !== "opening" && (!account.investment_since || requested.trade_day < account.investment_since)) {
        throw new Error("请先确认期初，交易日不能早于期初");
      }
      if (requested.kind === "manual" && !portfolio([...rows.filter(e => e.trade_day <= requested.trade_day)])?.units) {
        throw new Error("该交易日没有持仓，无需盘点单价");
      }
      rows.push(requested);
      statements.push(insertEvent(user, requested));
    }
    const result = portfolio(rows);
    statements.push(projection(account, result, now));
    await cashLeg(db, statements, user, saved ?? requested, body, reverse, today);
    await runPlanBatch(db, statements);
  } catch (error) {
    const winner = await find();
    if (winner && (!reverse || winner.reversed_on)) return replay(winner);
    throw error;
  }
  return { ok: true, event_id: body.event_id };
}

export async function applyQuote(db, account, quote) {
  const now = getNowTimestampString(), day = quote.quoteTime?.slice(0,10) ?? "";
  const units = account.shares_micros || quantize(account.shares, 6);
  const val = valuation(units, quote), kind = quoteKind(account.category, quote);
  if (!validDate(day) || day > getLocalDateString()) throw new Error("行情交易日无效，已保留原值");
  if (account.investment_since) {
    if (day < account.investment_since) throw new Error("报价早于期初，已保留原值");
    const rows = await history(db, account.user_id, account.id);
    const sameDay = rows.filter(e => e.trade_day === day && quotes.includes(e.kind));
    const last = sameDay.at(-1);
    if (last && ((sameDay.some(e => e.kind === "confirmed") && kind === "estimate") ||
        (last.kind === kind && last.quote_time > quote.quoteTime))) throw new Error("已有更新或已确认的行情");
    const e = { ...blank(account, rows, now), event_id: randomUUID(), kind, trade_day: day,
      price: val.navMicros, source: quote.source, quote_time: quote.quoteTime };
    const statements = [];
    if (!last || ["kind","price","source","quote_time"].some(k => e[k] !== last[k])) {
      statements.push(insertEvent(account.user_id, e));
      rows.push(e);
    } else {
      last.created_at = now;
      statements.push({ sql: "UPDATE investment_events SET created_at=? WHERE user_id=? AND event_id=?",
        params: [now, account.user_id, last.event_id] });
    }
    const result = portfolio(rows);
    statements.push(projection(account, result, now));
    await runPlanBatch(db, statements);
    return { ...val, balanceCents: result.balance, dailyPnlCents: result.calendar.find(d => d.day === day)?.pnl };
  }
  if ((account.price_day > day && (account.price_kind !== "manual" || account.balance_cents)) ||
      (account.price_day === day && ((account.price_kind === "confirmed" && kind === "estimate") ||
      (account.price_kind === kind && account.quote_updated_at > quote.quoteTime)))) throw new Error("已有更新或已确认的行情");
  const r = await db.run(`UPDATE fund_accounts SET revision=revision+1, shares_micros=?, balance_cents=?,
    daily_pnl_cents=0, value_change_cents=?, quote_nav_micros=?, quote_change_pct=?, price_kind=?, price_day=?,
    quote_source=?, quote_updated_at=?, fetched_at=?, updated_at=? WHERE id=? AND user_id=? AND revision=?`,
    [units, val.balanceCents, val.valueChangeCents, val.navMicros, val.changePct, kind, day, quote.source, quote.quoteTime,
      now, now, account.id, account.user_id, account.revision]);
  if (!r.changes) throw conflict();
  return { ...val, dailyPnlCents: null };
}
