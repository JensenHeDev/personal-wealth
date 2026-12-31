import { problem } from "./messages.mjs";
import { marketCents, rounded, safeInteger } from "../public/js/position.js";
import { validDate } from "./money.mjs";
import { validKey } from "./planning.mjs";

export const quotes = ["estimate", "confirmed", "market"];
export const transfers = ["deposit", "withdraw"];
export const trades = ["buy", "sell"];
export const actions = ["opening", ...transfers, ...trades, "dividend", "fee", "manual"];
export const isInvestment = f => ["stock", "fund"].includes(f?.category);
export const quoteKind = (category, q) => category === "stock" ? "market" : q.estimated ? "estimate" : "confirmed";
const positive = n => Number.isSafeInteger(n) && n > 0;

export function validateEvent(e, today) {
  const { kind, units, price, amount_cents: amount, fee_cents: fee, position_cents: position, basis_cents: basis } = e;
  const opening = kind === "opening", trade = trades.includes(kind), quote = quotes.includes(kind);
  if (!validKey(e.event_id) || !positive(e.seq_no) || !validDate(e.trade_day) || e.trade_day > today ||
      typeof e.created_at !== "string" || !validDate(e.created_at.slice(0,10)) || e.trade_day > e.created_at.slice(0,10) || e.created_at.slice(0,10) > today ||
      (e.reversed_on !== null && (opening || !actions.includes(kind) || !validDate(e.reversed_on) || e.reversed_on < e.created_at.slice(0,10) || e.reversed_on > today)) ||
      typeof e.note !== "string" || e.note.length > 200 || typeof e.source !== "string" || typeof e.quote_time !== "string" ||
      (quote ? (!e.source || e.quote_time.slice(0,10) !== e.trade_day) : e.source || e.quote_time) ||
      (!quote && !actions.includes(kind)) ||
      ![units, price, amount, fee, position, basis].every(n => n === 0 || positive(n)) ||
      (e.cash_id !== null && (!transfers.includes(kind) || !positive(e.cash_id) || e.trade_day !== e.created_at.slice(0,10))) ||
      (trade ? !units : !opening && units) || ((quote || trade || kind === "manual") ? !price : price) ||
      (opening ? (!!units !== !!basis || !!units !== !!position) : basis || position) ||
      (trade ? amount !== marketCents(units, price) || !amount : fee ||
        (transfers.includes(kind) || ["fee","dividend"].includes(kind) ? !amount : !opening && amount))) {
    throw problem("trade.fields");
  }
}

// 同日先结算成交与现金，再用最后的盘点/报价重估剩余份额。晚到净值按业务日重算，
// 不得让后到的估值覆盖确认净值，或让较早的行情覆盖较晚的交易日。
export function portfolio(events) {
  const rows = events.filter(e => !e.reversed_on).sort((a,b) => a.trade_day.localeCompare(b.trade_day) || a.seq_no - b.seq_no);
  if (!rows.length) return null;
  const first = rows[0];
  if (first.kind !== "opening") throw problem("trade.opening");
  let units = first.units, cost = first.basis_cents, cash = first.amount_cents, value = first.position_cents;
  let realized = 0, mark = first, deposits = 0, withdrawals = 0, dividends = 0, fees = 0;
  const calendar = [];
  for (let i = 0; i < rows.length;) {
    const day = rows[i].trade_day, prior = safeInteger(cash + value), priorRealized = realized;
    const from = mark.trade_day;
    let flow = 0, closing = null, traded = false;
    const ids = [];
    while (i < rows.length && rows[i].trade_day === day) {
      const e = rows[i++], { kind, amount_cents: amount, fee_cents: fee } = e;
      ids.push(e.event_id);
      if (kind === "opening") {
        if (e !== first) throw problem("trade.exists");
      } else if (kind === "deposit" || kind === "withdraw") {
        const delta = kind === "deposit" ? amount : -amount;
        flow = safeInteger(flow + delta);
        cash = safeInteger(cash + delta);
        if (delta > 0) deposits = safeInteger(deposits + amount);
        else withdrawals = safeInteger(withdrawals + amount);
      } else if (kind === "fee" || kind === "dividend") {
        const delta = kind === "fee" ? -amount : amount;
        cash = safeInteger(cash + delta);
        realized = safeInteger(realized + delta);
        if (delta > 0) dividends = safeInteger(dividends + amount);
        else fees = safeInteger(fees + amount);
      } else if (trades.includes(kind)) {
        fees = safeInteger(fees + fee);
        if (kind === "buy") {
          const paid = safeInteger(amount + fee);
          cash -= paid;
          units = safeInteger(units + e.units);
          cost = safeInteger(cost + paid);
        } else {
          if (e.units > units) throw problem("trade.sell");
          const removed = rounded(BigInt(cost) * BigInt(e.units), BigInt(units));
          const net = amount - fee;
          cash = safeInteger(cash + net);
          units -= e.units;
          cost -= removed;
          realized = safeInteger(realized + safeInteger(net - removed));
        }
        mark = e;
        traded = true;
      } else {
        if (closing?.kind === "confirmed" && kind === "estimate") continue;
        if (closing?.kind === kind && closing.quote_time > e.quote_time) continue;
        closing = e;
      }
      if (cash < 0) throw problem("trade.funds");
    }
    if (closing) mark = closing;
    if (closing || traded) value = marketCents(units, mark.price);
    const balance = safeInteger(cash + value);
    const pnl = safeInteger(balance - prior - flow);
    const current = mark.trade_day === day;
    calendar.push({ day, from, pnl, flow, balance, realized: realized - priorRealized, ids,
      markId: current ? mark.event_id : null, priceKind: current ? mark.kind : null, price: current ? mark.price : null,
      source: current ? mark.source : "", pending: !!units && !current });
  }
  const unrealized = value - cost;
  return { since: first.trade_day, units, cost, cash, value, realized, unrealized,
    total: safeInteger(realized + unrealized), deposits, withdrawals, fees, dividends,
    balance: cash + value, mark, calendar };
}
