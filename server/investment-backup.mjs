import { problem } from "./messages.mjs";
import { getLocalDateString } from "./money.mjs";
import { isInvestment, portfolio, quotes, validateEvent } from "./portfolio.mjs";
import { decimal } from "../public/js/position.js";

function ensure(ok) {
  if (!ok) throw problem("backup.investments");
}

export function validateInvestments(data) {
  if (!(data.schemaVersion >= 9)) {
    ensure(data.investmentEvents === undefined && data.fundAccounts.every(f => !f.investment_since));
    return;
  }
  const today = getLocalDateString(), funds = new Map(data.fundAccounts.map(f => [f.id, f]));
  const linked = new Map(data.cashTransactions.filter(t => t.transaction_id.startsWith("inv:")).map(t => [t.transaction_id.slice(4), t]));
  const seen = new Set(), groups = new Map();
  for (const e of data.investmentEvents) {
    validateEvent(e, today);
    const f = funds.get(e.fund_id);
    ensure(f?.investment_since && isInvestment(f) && !seen.has(e.event_id) && e.trade_day >= f.investment_since);
    if (quotes.includes(e.kind)) ensure((e.kind === "market") === (f.category === "stock"));
    seen.add(e.event_id);
    if (e.cash_id !== null) {
      const t = linked.get(e.event_id);
      ensure(t && t.kind === "adjustment" && t.fund_id === e.cash_id && t.posted_on === e.trade_day &&
        t.amount_cents === e.amount_cents && t.reversed_on === e.reversed_on &&
        t.observed_cents - t.before_cents === (e.kind === "deposit" ? -e.amount_cents : e.amount_cents));
      linked.delete(e.event_id);
    }
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(e);
  }
  ensure(!linked.size);
  for (const f of data.fundAccounts) {
    ensure(Number.isSafeInteger(f.shares_micros) && f.shares_micros >= 0 && Number.isSafeInteger(f.quote_nav_micros) &&
      typeof f.price_kind === "string" && typeof f.price_day === "string" && typeof f.fetched_at === "string" &&
      typeof f.pnl_day === "string" && (f.investment_since === null || isInvestment(f)));
    if (!f.investment_since) continue;
    const rows = groups.get(f)?.sort((a,b) => a.seq_no - b.seq_no);
    ensure(rows?.every((e,i) => e.seq_no === i + 1 && (i || e.kind === "opening") && (i === 0 || e.kind !== "opening")));
    const b = portfolio(rows);
    ensure(b && b.since === f.investment_since && b.balance === f.balance_cents && b.units === f.shares_micros &&
      Number(decimal(b.units)) === f.shares && b.mark.kind === f.price_kind && b.mark.trade_day === f.price_day &&
      b.mark.price === f.quote_nav_micros && b.mark.source === f.quote_source && b.mark.quote_time === f.quote_updated_at &&
      b.calendar.at(-1).day === f.pnl_day && b.calendar.at(-1).pnl === f.daily_pnl_cents);
  }
}
