import { problem } from "./messages.mjs";
import { randomUUID } from "node:crypto";
import { getLocalDateString, validDate } from "./money.mjs";
import { indexAccounts } from "./plan-backup.mjs";
import { validKey } from "./planning.mjs";
import { decimal } from "../public/js/position.js";
import { benefits, cashKey, changeFields, eventFields, insertRow, purposes, stockFields, stockTotals,
  stockValue, woolFields, woolPnl, woolTypes } from "./items.mjs";

function ensure(ok) {
  if (!ok) throw problem("backup.inventory");
}
const natural = n => Number.isSafeInteger(n) && n >= 0;
const dateOf = stamp => typeof stamp === "string" && stamp.slice(0,10);

export function validateItems(data) {
  if (!(data.schemaVersion >= 10)) {
    ensure(data.itemEvents === undefined && data.valuationChanges === undefined &&
      [...data.woolRecords, ...data.stockpileItems].every(r => r.item_key == null && r.opening_units == null && r.redeemed_on == null));
    return;
  }
  const today = getLocalDateString(), ids = new Set(), keys = new Set(), events = new Map();
  const cash = new Map(data.cashTransactions.filter(t => /^(perk|lot):/.test(t.transaction_id)).map(t => [t.transaction_id,t]));
  for (const e of data.itemEvents) {
    ensure(validKey(e.event_id) && !ids.has(e.event_id) && e.seq_no > 0 && natural(e.units) &&
      natural(e.amount_cents) && natural(e.basis_cents) && typeof e.note === "string" &&
      validDate(e.posted_on) && validDate(dateOf(e.created_at)) && e.posted_on <= dateOf(e.created_at) &&
      dateOf(e.created_at) <= today && (e.reversed_on === null || (validDate(e.reversed_on) &&
        e.reversed_on >= dateOf(e.created_at) && e.reversed_on <= today)));
    ids.add(e.event_id);
    if (e.cash_id !== null) {
      const key = cashKey(e), tx = cash.get(key);
      ensure(["in","sale","cashback"].includes(e.kind) && tx && tx.mode === "account" &&
        tx.fund_id === e.cash_id && tx.posted_on === e.posted_on && tx.posted_on === dateOf(e.created_at) &&
        tx.reversed_on === e.reversed_on && tx.amount_cents === e.amount_cents &&
        (e.kind === "cashback" ? tx.kind === "income" : tx.kind === "adjustment" &&
          tx.observed_cents - tx.before_cents === (e.kind === "in" ? -e.amount_cents : e.amount_cents)));
      cash.delete(key);
    }
    if (!events.has(e.item_key)) events.set(e.item_key, []);
    events.get(e.item_key).push(e);
  }
  ensure(!cash.size);
  function rows(r, wool) {
    const prefix = wool ? /^(w-|legacy-wool_records-)/ : /^(s-|legacy-stockpile_items-)/;
    ensure(validKey(r.item_key) && prefix.test(r.item_key) && !keys.has(r.item_key) &&
      natural(r.revision) && [0,1].includes(r.deleted) && typeof r.note === "string" &&
      (r.expires_on === null || validDate(r.expires_on)));
    keys.add(r.item_key);
    const list = (events.get(r.item_key) ?? []).sort((a,b) => a.seq_no - b.seq_no);
    events.delete(r.item_key);
    ensure(list.every((e,i) => e.seq_no <= r.revision + 1 && (!i || e.seq_no > list[i-1].seq_no) &&
      (e.reversed_on || !r.deleted)));
    return list;
  }
  for (const r of data.woolRecords) {
    const list = rows(r,true), live = list.filter(e => !e.reversed_on);
    ensure(woolTypes.includes(r.type) && ["pending","expired","sold"].includes(r.status) &&
      typeof r.item_name === "string" && r.item_name.trim() && typeof r.created_at === "string" &&
      natural(r.cost_cents) && natural(r.face_value_cents) && natural(r.actual_income_cents) &&
      (r.expires_on === null || r.expires_on >= r.record_date) &&
      r.actual_pnl_cents === woolPnl(r.status, r.cost_cents, r.actual_income_cents) &&
      list.every(e => benefits.includes(e.kind) && !e.units));
    if (r.benefit_kind === null) ensure(!live.length && r.redeemed_on === null);
    else {
      const e = live[0];
      ensure(live.length === 1 && r.status === "sold" && e.kind === r.benefit_kind &&
        r.redeemed_on === e.posted_on && e.posted_on >= r.record_date && (!r.expires_on || e.posted_on <= r.expires_on) &&
        e.amount_cents === r.actual_income_cents && e.basis_cents === r.cost_cents);
    }
  }
  for (const r of data.stockpileItems) {
    const list = rows(r,false);
    ensure(typeof r.name === "string" && r.name.trim() && typeof r.unit === "string" && r.unit.trim() &&
      typeof r.updated_at === "string" && purposes.includes(r.purpose) && natural(r.cost_unit_price_cents) &&
      natural(r.current_unit_price_cents) && (r.received_on === null || (validDate(r.received_on) && r.received_on <= today &&
        (!r.expires_on || r.expires_on >= r.received_on))));
    if (r.opening_units === null) { ensure(!list.length && r.units === null); continue; }
    ensure(natural(r.opening_units) && r.opening_units > 0 && natural(r.units) && r.quantity === Number(decimal(r.units)) && list.length);
    let left = r.opening_units, day = r.received_on || "";
    const value = units => stockValue(units, r.cost_unit_price_cents);
    for (const [i,e] of list.entries()) {
      ensure(e.units > 0 && e.posted_on >= day);
      if (e.kind === "in") {
        ensure(!i && e.posted_on === r.received_on && e.units === left && e.basis_cents === value(left) &&
          e.amount_cents === e.basis_cents && !!e.reversed_on === !!r.deleted);
        if (e.reversed_on) left = 0;
      } else {
        ensure((e.kind === "sale" ? e.amount_cents > 0 : e.kind === "consume" && !e.amount_cents));
        if (!e.reversed_on) {
          ensure(left >= e.units && e.basis_cents === value(left) - value(left - e.units));
          left -= e.units;
          day = e.posted_on;
        }
      }
    }
    ensure(left === r.units);
  }
  ensure(!events.size);
  stockTotals(data.stockpileItems);
  let prior;
  for (const v of [...data.valuationChanges].sort((a,b) => a.seq_no - b.seq_no)) {
    ensure(v.seq_no > (prior?.seq_no ?? 0) && validDate(dateOf(v.changed_at)) && dateOf(v.changed_at) <= today &&
      ["market","cost"].includes(v.mode) && v.mode !== prior?.mode && natural(v.cost_cents) && natural(v.market_cents) &&
      v.delta_cents === (v.mode === "market" ? 1 : -1) * (v.market_cents - v.cost_cents));
    prior = v;
  }
  ensure(!prior || prior.mode === data.stockpileValuationMode);
}

export function restoreItems(data, user, now) {
  const batch = [], legacy = !(data.schemaVersion >= 10);
  const base = table => ({ item_key: "legacy-" + table + "-" + randomUUID(), revision: 0, deleted: 0, expires_on: null });
  for (const r of data.woolRecords) {
    const status = ["pending","sold","expired"].includes(r.status) ? r.status : "pending";
    const cost = Math.max(0, r.cost_cents), actual = Math.max(0, r.actual_income_cents);
    batch.push(insertRow(user, "wool_records", woolFields, legacy ? { ...base("wool_records"), status,
      item_name: String(r.item_name || "").trim() || "羊毛记录", type: woolTypes.includes(r.type) ? r.type : "other",
      record_date: r.record_date, cost_cents: cost, face_value_cents: Math.max(0,r.face_value_cents),
      actual_income_cents: actual, actual_pnl_cents: woolPnl(status,cost,actual), redeemed_on: null, benefit_kind: null,
      note: String(r.note || ""), created_at: String(r.created_at || now) } : r));
  }
  for (const r of data.stockpileItems) {
    batch.push(insertRow(user, "stockpile_items", stockFields, legacy ? { ...base("stockpile_items"),
      name: String(r.name || "").trim() || "未命名囤货", unit: String(r.unit || "").trim() || "件",
      quantity: r.quantity, units: null, opening_units: null, received_on: null, purpose: "unknown",
      cost_unit_price_cents: Math.max(0,r.cost_unit_price_cents), current_unit_price_cents: Math.max(0,r.current_unit_price_cents),
      note: String(r.note || ""), updated_at: String(r.updated_at || now) } : r));
  }
  if (!legacy) {
    const offsets = indexAccounts(data.fundAccounts);
    for (const e of data.itemEvents) batch.push(insertRow(user,"item_events",eventFields,e,offsets));
    for (const v of data.valuationChanges) batch.push(insertRow(user,"valuation_changes",changeFields,v));
  }
  const seq = (data.valuationChanges ?? []).reduce((n,v) => Math.max(n, v.seq_no), 0);
  batch.push({ sql: "UPDATE users SET stock_revision=CASE WHEN stock_revision>? THEN stock_revision+1 ELSE ? END WHERE id=?",
    params: [seq,seq+1,user] });
  return batch;
}
