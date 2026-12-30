import { randomUUID } from "node:crypto";
import { getDb } from "./db.mjs";
import { appendMovement, getTransaction } from "./cash.mjs";
import { conflict, nextRevision, planMoney, runPlanBatch, validKey } from "./planning.mjs";
import { getNowTimestampString, validDate } from "./money.mjs";
import { decimal, fixed, quantize, rounded, safeInteger } from "../public/js/position.js";

export const woolTypes = ["instant_discount", "coupon", "resale", "cashback", "other"];
export const benefits = ["saving", "cashback"];
export const purposes = ["personal", "resale", "unknown"];
export const woolFields = ["item_key","revision","deleted","record_date","expires_on","redeemed_on","benefit_kind",
  "item_name","type","cost_cents","face_value_cents","actual_income_cents","actual_pnl_cents","status","note","created_at"];
export const stockFields = ["item_key","revision","deleted","received_on","expires_on","purpose","name","quantity","unit",
  "opening_units","units","cost_unit_price_cents","current_unit_price_cents","note","updated_at"];
export const eventFields = ["event_id","item_key","seq_no","kind","posted_on","units","amount_cents","basis_cents","note","created_at","reversed_on"];
export const changeFields = ["seq_no","mode","changed_at","cost_cents","market_cents","delta_cents"];
export function insertRow(user, table, fields, row, offsets) {
  const params = [user, ...fields.map(k => row[k])];
  let extra = "";
  if (table === "item_events" && row.cash_id !== null) {
    fields = [...fields, "cash_id"];
    if (offsets) {
      params.push(user, offsets.get(row.cash_id));
      extra = ",(SELECT id FROM fund_accounts WHERE user_id=? ORDER BY id LIMIT 1 OFFSET ?)";
    } else { params.push(row.cash_id); extra = ",?"; }
  }
  const count = fields.length - (extra ? 1 : 0);
  return { sql: `INSERT INTO ${table}(user_id,${fields}) VALUES (?${",?".repeat(count)}${extra})`, params };
}

export const woolPnl = (status, cost, actual) => status === "sold" ? actual - cost : status === "expired" ? -cost : 0;
export const stockValue = (units, cents) => rounded(BigInt(units) * BigInt(cents), 1000000n);
export function stockTotals(items) {
  let cost = 0, market = 0;
  for (const row of items) {
    if (row.deleted) continue;
    const value = price => row.units == null ? Math.round(row.quantity * price) : stockValue(row.units, price);
    cost = safeInteger(cost + value(row.cost_unit_price_cents));
    market = safeInteger(market + value(row.current_unit_price_cents));
  }
  return { cost, market };
}

// Serialise mode changes with stock edits so the recorded difference is the exact
// change in net worth at the switch, even if a sale arrives concurrently.
export async function switchValuation(db, user, mode) {
  const current = await db.get("SELECT stock_revision,stockpile_valuation_mode FROM users WHERE id=?", [user]);
  if (current.stockpile_valuation_mode === mode) return;
  const { cost, market } = stockTotals(await db.all("SELECT * FROM stockpile_items WHERE user_id=? AND deleted=0", [user]));
  const row = { seq_no: current.stock_revision + 1, changed_at: getNowTimestampString(), mode,
    cost_cents: cost, market_cents: market, delta_cents: mode === "market" ? market - cost : cost - market };
  await runPlanBatch(db, [
    { sql: `UPDATE users SET stockpile_valuation_mode=?,
      stock_revision=CASE WHEN stock_revision=? THEN stock_revision+1 ELSE NULL END WHERE id=?`,
      params: [mode, current.stock_revision, user] },
    insertRow(user, "valuation_changes", changeFields, row),
  ]);
}

function requireValue(ok, message) { if (!ok) throw new Error(message); }
function amount(value) { return planMoney(value === "" || value == null ? "0" : value); }
function count(value) {
  requireValue(/^\d+(?:\.\d{1,6})?$/.test(String(value ?? "").trim()), "数量最多保留六位小数");
  const units = fixed(value);
  requireValue(units > 0 && quantize(Number(decimal(units)), 6) === units, "请填写有效的正数量");
  return units;
}
const same = (a, b, fields) => fields.every(key => a[key] === b[key]);
const findEvent = (db, user, id) => db.get("SELECT * FROM item_events WHERE user_id=? AND event_id=?", [user, id]);
const findKey = (db, user, table, key) => db.get(`SELECT * FROM ${table} WHERE user_id=? AND item_key=?`, [user, key]);
const history = (db, user, key) => db.all("SELECT * FROM item_events WHERE user_id=? AND item_key=? ORDER BY seq_no", [user, key]);
const stockChanged = user => ({ sql: "UPDATE users SET stock_revision=stock_revision+1 WHERE id=?", params: [user] });
function update(user, table, old, row, keys) {
  return { sql: `UPDATE ${table} SET ${keys.map(k => k + "=?")},${nextRevision} WHERE user_id=? AND item_key=?`,
    params: [...keys.map(k => row[k]), old.revision, user, old.item_key] };
}
function event(body, item, kind, posted_on, units, amount_cents, basis_cents, now) {
  const cash_id = body.cash_id == null ? null : Number(body.cash_id);
  requireValue(validKey(body.event_id), "请提供有效的操作编号");
  requireValue(cash_id === null || (Number.isSafeInteger(cash_id) && cash_id > 0 &&
    ["in","sale","cashback"].includes(kind) && amount_cents > 0), "只有实际付款、收款或返现可关联现金");
  return { event_id: body.event_id, item_key: item.item_key, seq_no: item.revision + 1, kind, posted_on,
    units, amount_cents, basis_cents, cash_id, note: String(body.note ?? "").trim(), created_at: now, reversed_on: null };
}
function replay(saved, requested) {
  if (!saved || saved.reversed_on || !same(saved, requested,
    ["item_key","kind","posted_on","amount_cents","cash_id","units","note"])) throw conflict();
  return { ok: true, event_id: saved.event_id, deduplicated: true };
}

export const cashKey = e => (e.kind === "cashback" ? "perk:" : "lot:") + e.event_id;
async function appendEvent(db, batch, user, e, body, today, reverse = false) {
  batch.push(reverse ? { sql: "UPDATE item_events SET reversed_on=? WHERE user_id=? AND event_id=?",
    params: [today, user, e.event_id] } : insertRow(user, "item_events", eventFields, e));
  if (e.cash_id === null) return;
  const id = cashKey(e);
  let tx;
  if (reverse) {
    tx = await getTransaction(db, user, id);
    if (!tx || tx.fund_id !== e.cash_id) throw conflict();
  } else {
    const bank = await db.get("SELECT * FROM fund_accounts WHERE user_id=? AND id=?", [user, e.cash_id]);
    requireValue(e.posted_on === today && bank?.ledger_since, "仅当天可关联已开启流水的现金账户，补记请选择仅登记");
    tx = { transaction_id: id, kind: "income", mode: "account", posted_on: today, fund_id: bank.id,
      amount_cents: e.amount_cents, category: "other", is_large: 0, note: "权益返现" };
    if (e.kind !== "cashback") {
      const buying = e.kind === "in";
      Object.assign(tx, { kind: "adjustment", claim: "adjustment", note: buying ? "库存入库" : "库存售出",
        before_cents: bank.balance_cents, observed_cents: bank.balance_cents + (buying ? -e.amount_cents : e.amount_cents) });
    }
  }
  await appendMovement(db, batch, user, tx, { fund_revision: body.cash_revision }, reverse, today);
}

function woolInput(body, base, old, now) {
  const today = now.slice(0, 10), { type, status } = body;
  const record_date = body.record_date, expires_on = body.expires_on || null;
  const item_name = String(body.item_name ?? "").trim(), cost = amount(body.cost_yuan);
  requireValue(item_name && woolTypes.includes(type) && ["pending","sold","expired"].includes(status), "请核对权益名称、类型和状态");
  requireValue(validDate(record_date) && record_date <= today && (!expires_on || (validDate(expires_on) &&
    expires_on >= record_date)), "领取日不能晚于今天或到期日");
  const sold = status === "sold", actual = sold ? amount(body.actual_income_yuan) : 0;
  const kind = sold ? body.benefit_kind ?? null : null;
  const redeemed_on = sold && kind ? body.redeemed_on : null;
  requireValue(!kind || (benefits.includes(kind) && validDate(redeemed_on) && redeemed_on >= record_date &&
    redeemed_on <= today && (!expires_on || redeemed_on <= expires_on)), "兑现日应在领取日与到期日之间，且不能晚于今天");
  requireValue(!sold || kind || (!body.event_id && !body.redeemed_on && !expires_on), "请选择节省或实际返现");
  requireValue(status !== "expired" || !expires_on || expires_on < today, "到期当天仍可使用，过期后再标记");
  requireValue(kind === "cashback" || body.cash_id == null, "只有实际返现可关联现金账户");
  const row = { ...base, record_date, item_name, type, status, expires_on, redeemed_on, benefit_kind: kind,
    cost_cents: cost, face_value_cents: amount(body.face_value_yuan), actual_income_cents: actual,
    actual_pnl_cents: woolPnl(status, cost, actual), created_at: old?.created_at || now };
  return { row, entry: kind && event(body, row, kind, redeemed_on, 0, actual, cost, now) };
}

function stockInput(body, base, old, now) {
  const name = String(body.name ?? "").trim(), unit = String(body.unit ?? "").trim() || "件";
  const received_on = body.received_on || null, expires_on = body.expires_on || null;
  const purpose = body.purpose ?? "unknown";
  requireValue(name && purposes.includes(purpose), "请填写物品名称和用途");
  requireValue((!received_on || (validDate(received_on) && received_on <= now.slice(0,10))) &&
    (!expires_on || (validDate(expires_on) && (!received_on || expires_on >= received_on))), "请核对入库日和到期日，不能提前入库");
  const cost = amount(body.cost_unit_price_yuan);
  const price = body.current_unit_price_yuan === "" || body.current_unit_price_yuan == null ? cost : amount(body.current_unit_price_yuan);
  const units = old?.units === 0 && String(body.quantity) === "0" ? 0 : count(body.quantity);
  const row = { ...base, name, unit, purpose, received_on, expires_on, quantity: Number(decimal(units)), units,
    opening_units: old?.opening_units ?? units, cost_unit_price_cents: cost, current_unit_price_cents: price, updated_at: now };
  const basis = stockValue(units, cost);
  stockValue(units, price);
  if (old) {
    requireValue(body.cash_id == null, "请从入库或售出操作关联现金");
    if (old.opening_units !== null && (!same(row, old, ["units","unit","cost_unit_price_cents","received_on"]))) {
      throw new Error("已登记批次不能改写数量、单位、入库日或成本，请先撤销");
    }
    if (old.opening_units === null) row.opening_units = row.units = null;
    return { row };
  }
  requireValue(received_on || (!body.event_id && body.cash_id == null), "请选择入库日期");
  if (!received_on) row.opening_units = row.units = null;
  return { row, entry: received_on && event(body, row, "in", received_on, units, basis, basis, now) };
}

export async function saveItem(user, wool, body, method) {
  const db = await getDb(), now = getNowTimestampString(), today = now.slice(0,10);
  const table = wool ? "wool_records" : "stockpile_items", fields = wool ? woolFields : stockFields;
  const create = method === "POST", remove = method === "DELETE";
  const old = create ? null : await db.get(`SELECT * FROM ${table} WHERE user_id=? AND id=?`, [user, Number(body.id)]);
  if (!create && (!old || old.deleted)) throw conflict();
  const key = old?.item_key ?? (wool ? "w-" : "s-") + (body.event_id ?? randomUUID());
  if (body.event_id != null && !validKey(body.event_id)) throw new Error("操作编号无效");
  const rows = old ? await history(db, user, key) : [];
  const active = rows.findLast(e => !e.reversed_on);
  const base = { item_key: key, revision: old?.revision ?? 0, deleted: 0, note: String(body.note ?? "").trim() };
  const { row, entry } = remove ? { row: { deleted: 1 } } : (wool ? woolInput : stockInput)(body, base, old, now);
  if (entry) entry.seq_no = rows.length + 1;
  async function retry() {
    const saved = await findKey(db, user, table, key);
    if (!saved) return;
    if (saved.deleted || !same(saved, row, fields.filter(k => !["revision","created_at","updated_at"].includes(k)))) throw conflict();
    if (entry) replay(await findEvent(db, user, entry.event_id), entry);
    return { ok: true, id: saved.id, deduplicated: true };
  }
  if (create || (entry && await findEvent(db, user, entry.event_id))) {
    const result = await retry();
    if (result) return result;
  }
  if (old && old.revision !== (body.revision ?? 0)) throw conflict();
  if (active && (wool || remove)) throw new Error("请先撤销关联操作，避免重复改变余额");
  const batch = create ? [insertRow(user, table, fields, row)] : [update(user, table, old, row,
    remove ? ["deleted"] : fields.filter(k => !["item_key","revision","deleted"].includes(k)))];
  if (!wool) batch.unshift(stockChanged(user));
  try {
    if (entry) await appendEvent(db, batch, user, entry, body, today);
    await runPlanBatch(db, batch);
  } catch (err) {
    if (create || (entry && await findEvent(db, user, entry.event_id))) {
      const result = await retry();
      if (result) return result;
    }
    throw err;
  }
  return { ok: true, id: old?.id ?? (await findKey(db, user, table, key)).id, event_id: entry?.event_id };
}

export async function moveItem(user, body, reverse) {
  const db = await getDb(), now = getNowTimestampString(), today = now.slice(0,10);
  requireValue(validKey(body.event_id), "操作编号无效");
  const saved = await findEvent(db, user, body.event_id);
  if (reverse && (!saved || saved.item_key !== body.item_key)) throw conflict();
  if (reverse && saved.reversed_on) return { ok: true, deduplicated: true };
  const wool = reverse && benefits.includes(saved.kind);
  const table = wool ? "wool_records" : "stockpile_items";
  const old = await findKey(db, user, table, body.item_key);
  if (!old || old.deleted) throw conflict();
  const rows = await history(db, user, old.item_key);
  const latest = rows.findLast(e => !e.reversed_on);
  let e = saved, changes;
  if (reverse) {
    if (latest?.event_id !== saved.event_id) throw new Error("请从该批次最后登记的操作开始撤销");
    if (wool) changes = { status: "pending", benefit_kind: null, redeemed_on: null, actual_income_cents: 0, actual_pnl_cents: 0 };
    else if (e.kind === "in") changes = { deleted: 1, quantity: 0, units: 0, updated_at: now };
    else {
      const units = safeInteger(old.units + e.units);
      changes = { units, quantity: Number(decimal(units)), updated_at: now };
    }
  } else {
    const { kind, posted_on } = body;
    requireValue(["sale","consume"].includes(kind) && validDate(posted_on) && posted_on <= today, "请选择消耗或售出，日期不能晚于今天");
    const units = count(body.quantity), amountCents = amount(body.amount_yuan);
    requireValue(kind === "sale" ? amountCents > 0 : !amountCents, "售出需填写实际收款，消耗不能收款");
    e = event(body, old, kind, posted_on, units, amountCents, 0, now);
    e.seq_no = rows.length + 1;
    if (saved) return replay(saved, e);
    if (old.revision !== body.revision) throw conflict();
    requireValue(posted_on >= (latest?.posted_on || old.received_on || ""), "日期不能早于入库或上次出库");
    const before = old.units ?? quantize(old.quantity, 6);
    requireValue(before >= units, "该批次剩余数量不足");
    requireValue(old.units !== null || Number(decimal(before)) === old.quantity, "旧数量超过六位小数，请先编辑并核对");
    const left = before - units;
    e.basis_cents = stockValue(before, old.cost_unit_price_cents) - stockValue(left, old.cost_unit_price_cents);
    changes = { opening_units: old.opening_units ?? before, units: left, quantity: Number(decimal(left)), updated_at: now };
  }
  if (old.revision !== body.revision) throw conflict();
  const batch = [update(user, table, old, changes, Object.keys(changes))];
  if (!wool) batch.unshift(stockChanged(user));
  try {
    await appendEvent(db, batch, user, e, body, today, reverse);
    await runPlanBatch(db, batch);
  } catch (err) {
    const winner = await findEvent(db, user, e.event_id);
    if (winner && !reverse) return replay(winner, e);
    if (reverse && winner?.reversed_on) return { ok: true, deduplicated: true };
    throw err;
  }
  return { ok: true, event_id: e.event_id };
}
