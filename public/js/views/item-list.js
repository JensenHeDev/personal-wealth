import { escapeHtml as esc, formatMoney, WOOL_TYPE_LABELS } from "../format.js";
import { decimal } from "../position.js";
import { actions, openItemForm, purposes, removeItem } from "../modals/items.js";
import { state } from "../state.js";
import { renderPaginationHtml } from "../ui.js";

const money = (cents,showSign=false) => formatMoney(cents,{masked:state.masked,showSign});
const button = (name,title,primary=false) =>
  `<button type="button" class="btn btn-sm ${primary ? "btn-secondary" : "btn-ghost"}" data-item-action="${name}">${title}</button>`;
export function expiryText(item) {
  if (!item.expires_on) return "";
  const days = (Date.parse(item.expires_on) - Date.parse(state.dashboard.today))/86400000;
  const active = item.effective_status ? item.effective_status === "pending" : item.quantity > 0;
  return `<span class="${active && days <= 7 ? "text-loss" : ""}">${active && days <= 7 ?
    days < 0 ? "已过期 · " : days ? "还剩 " + days + " 天 · " : "今天到期 · " : ""}${esc(item.expires_on)} 到期</span>`;
}

function history(rows) {
  return rows.length ? `<details class="item-history"><summary>操作记录 · ${rows.length} 笔</summary>
    ${[...rows].reverse().map(e => {
      const bank = state.dashboard.fundAccounts.find(a => a.id === e.cash_id);
      return `<p>${esc(e.posted_on)} · ${actions[e.kind]}${e.units ? " " + decimal(e.units) : ""}
        · ${e.kind === "consume" ? "成本 " + money(e.basis_cents) : money(e.amount_cents)}
        ${e.kind === "sale" ? " · 售出盈亏 " + money(e.amount_cents-e.basis_cents,true) : ""}
        · ${bank ? esc(bank.name) : "仅登记"} ${e.reversed_on ? " · 已撤销 " + esc(e.reversed_on) : ""}
        ${!state.masked && e.note ? " · " + esc(e.note) : ""}</p>`;
    }).join("")}</details>` : "";
}
function benefit(w, live) {
  const sold = w.effective_status === "sold", pending = w.effective_status === "pending";
  const status = sold ? actions[w.benefit_kind] || "旧版已兑现" : pending ? "待兑现" : "已过期或作废";
  const date = w.item_key.startsWith("legacy-") || (sold && !w.redeemed_on) ? "原记录 " : "领取 ";
  return `<div class="item-main"><div><b>${esc(w.item_name)}</b><span class="pill pill-neutral">${status}</span></div>
    <p>${WOOL_TYPE_LABELS[w.type]} · ${date}${esc(w.record_date)} ${expiryText(w)}
    ${w.redeemed_on ? " · " + esc(w.redeemed_on) + " 兑现" : ""}</p></div>
    <div class="item-value num"><b>${sold ? status + " " + money(w.actual_income_cents) : "面值 " + money(w.face_value_cents)}</b>
    <p>成本 ${money(w.cost_cents)} · ${pending ? "待用面值 " + money(w.face_value_cents) : "净额 " + money(w.effective_pnl_cents,true)}</p></div>
    <div class="item-actions">${w.status === "pending" ? button("redeem",pending ? "兑现" : "补记兑现",true) : ""}
      ${live ? button("undo","撤销兑现",true) : button("edit","编辑") + button("delete","删除")}</div>`;
}
function batch(r, live) {
  const market = state.dashboard.metrics.valuationMode === "market";
  return `<div class="item-main"><div><b>${esc(r.name)} · ${r.quantity} ${esc(r.unit)}</b>
    <span class="pill pill-neutral">${r.quantity ? purposes[r.purpose] : "已出清"}</span></div>
    <p>批次 ${esc(r.item_key.slice(-6))} · ${r.received_on ? esc(r.received_on) + " 入库" : "原库存 · 入库日未知"} ${expiryText(r)}</p></div>
    <div class="item-value num"><b>计入 ${money(market ? r.rowMarket : r.rowCost)}</b>
    <p>成本 ${money(r.rowCost)} · 估值 ${money(r.rowMarket)}</p>
    <p>单价 ${money(r.cost_unit_price_cents)} → ${money(r.current_unit_price_cents)}</p></div>
    <div class="item-actions">${r.quantity ? button("consume","消耗",true) + button("sale","售出",true) : ""}
      ${button("edit","编辑")}${live ? button("undo","撤销" + actions[live.kind]) : button("delete","删除")}</div>`;
}

export function itemList(meta,wool) {
  const byItem = new Map();
  for (const e of state.dashboard.itemEvents) {
    if (!byItem.has(e.item_key)) byItem.set(e.item_key,[]);
    byItem.get(e.item_key).push(e);
  }
  if (!meta.total) return '<div class="empty-box">暂无匹配记录，可添加一条或调整筛选条件。</div>';
  return `<div class="item-list">${meta.items.map(item => {
    const rows = byItem.get(item.item_key) || [], live = rows.findLast(e => !e.reversed_on);
    return `<article data-item="${item.id}">${(wool ? benefit : batch)(item,live)}
      ${item.note && !state.masked ? "<p class='item-note'>" + esc(item.note) + "</p>" : ""}
      ${history(rows)}</article>`;
  }).join("")}</div>${renderPaginationHtml(meta,wool ? "wool" : "stock")}`;
}

export function bindItems(container,wool) {
  const {itemEvents,woolRecords,stockpileItems} = state.dashboard;
  for (const btn of container.querySelectorAll("[data-item-action]")) {
    btn.onclick = () => {
      const action = btn.dataset.itemAction;
      const row = (wool ? woolRecords : stockpileItems).find(r => r.id === Number(btn.closest("article").dataset.item));
      if (action === "undo") return removeItem(row,wool,itemEvents.findLast(e => e.item_key === row.item_key && !e.reversed_on));
      if (action === "delete") return removeItem(row,wool);
      openItemForm(wool,row,action);
    };
  }
}
