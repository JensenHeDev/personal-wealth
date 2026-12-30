import { apiFetch, newBusinessId } from "../api.js";
import { centsToInputYuan as yuan, escapeHtml as esc, formatMoney, WOOL_TYPE_LABELS } from "../format.js";
import { icons } from "../icons.js";
import { ledgerCents } from "../ledger.js";
import { fixed, rounded } from "../position.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, closeModal, confirmDialog, modalRoot, showToast } from "../ui.js";

export const actions = { in: "入库", sale: "售出", consume: "消耗", saving: "节省", cashback: "实际返现" };
export const purposes = { personal: "自用", resale: "待售", unknown: "未分类" };
const money = cents => formatMoney(cents, { masked: state.masked });
const bankFor = id => state.dashboard.fundAccounts.find(a => a.id === Number(id));
const field = (name, label, value = "", attrs = "") =>
  `<label class="form-field"><span class="form-label">${label}</span><input class="input" autocomplete="off"
    name="${name}" value="${esc(value)}" ${attrs}></label>`;
const amount = (name, label, value = "", attrs = "") =>
  field(name,label,value,'required inputmode="decimal" ' + attrs);
const select = (name,label,values,current) =>
  `<label class="form-field"><span class="form-label">${label}</span><select class="select" name="${name}">
    ${Object.entries(values).map(([k,v]) => `<option value="${esc(k)}" ${k === current ? "selected" : ""}>${esc(v)}</option>`).join("")}
  </select></label>`;
const accountOptions = () => Object.fromEntries([["","仅登记 · 不改余额"], ...state.dashboard.fundAccounts
  .filter(f => f.ledger_since).map(f => [f.id, f.name + " · " + money(f.balance_cents)])]);

export function openItemForm(wool, item, action, defaultDate) {
  const today = state.dashboard.today, move = ["sale","consume"].includes(action);
  const purchase = !wool && !move && !item, locked = item?.opening_units != null;
  const title = move ? actions[action] + " · " + item.name : wool ?
    (action === "redeem" ? "兑现权益" : item ? "编辑权益" : "领取权益") : item ? "编辑批次" : "新批次入库";
  const date = 'type="date" required max="' + today + '"', lock = locked ? "readonly" : "";
  const expiry = field("expires_on","到期日（选填）",item?.expires_on || "",'type="date"');
  const todayOrExpiry = item?.expires_on && item.expires_on < today ? item.expires_on : today;
  const legacy = wool && item?.status === "sold" && !item.benefit_kind;
  const fields = wool ? [
    field("item_name","权益名称",item?.item_name,"required"),
    select("type","类型",WOOL_TYPE_LABELS,item?.type || "coupon"),
    field("record_date",legacy ? "原记录日" : "领取日",item?.record_date || defaultDate || today,date),expiry,
    amount("face_value_yuan","面值（元）",item ? yuan(item.face_value_cents) : "0"),
    amount("cost_yuan","领取成本（元，仅统计）",yuan(item?.cost_cents)),
    select("status","当前状态",{pending:"待兑现",sold:"已兑现",expired:"过期或作废"},
      action === "redeem" ? "sold" : item?.status || "pending"),
    select("benefit_kind","兑现方式",{...(legacy ? {legacy:"沿用旧记录"} : {}),saving:"消费节省",cashback:"实际返现或收款"},
      legacy ? "legacy" : item?.type === "cashback" || item?.type === "resale" ? "cashback" : "saving"),
    field("redeemed_on","兑现日",item?.redeemed_on || todayOrExpiry,date),
    amount("actual_income_yuan","实际金额（元）",legacy ? yuan(item.actual_income_cents) : ""),
  ] : move ? [
    field("posted_on",actions[action] + "日",today,date),
    amount("quantity",actions[action] + "数量（" + esc(item.unit) + "）"),
    ...(action === "sale" ? [amount("amount_yuan","实际收款总额（元）")] : []),
  ] : [
    field("name","物品名称",item?.name,"required"),
    select("purpose","用途",purposes,item?.purpose || "personal"),
    field("received_on","入库日",item ? item.received_on || "" : today,
      (item && !item.received_on ? 'type="date"' : date) + " " + lock),expiry,
    amount("quantity",locked ? "剩余数量" : "数量（最多六位小数）",item?.quantity ?? "1",lock),
    field("unit","单位",item?.unit || "件","required " + lock),
    amount("cost_unit_price_yuan","成本单价（元）",item ? yuan(item.cost_unit_price_cents) : "",lock),
    field("current_unit_price_yuan","估值单价（元）",item ? yuan(item.current_unit_price_cents) : "",
      'inputmode="decimal" placeholder="留空按成本"'),
  ];
  const event_id = newBusinessId(), owner = state.dashboard.user.id;
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><div class="modal-panel item-dialog">
    <div class="modal-header"><h3 class="modal-title">${esc(title)}</h3><button class="btn btn-ghost" id="modal-close">${icons.close}</button></div>
    <form id="${wool ? "wool" : move ? "move" : "stockpile"}-form" class="form-grid ${state.masked ? "item-masked" : ""}">
      <div class="plan-error full" role="alert" tabindex="-1"></div>
      ${fields.join("")}
      ${wool || purchase || action === "sale" ? select("cash_id",purchase ? "付款账户" : "收款账户",accountOptions(),"") : ""}
      ${field("note","备注（选填）",move ? "" : item?.note)}
      <p class="full plan-help"></p><output class="full plan-total" aria-live="polite"></output>
      <div class="full modal-footer"><button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
        <button type="submit" class="btn btn-primary">${move ? "确认" + actions[action] : purchase ? "确认入库" : "保存"}</button></div>
    </form></div></div>`;
  bindModalDismiss();
  const form = modalRoot.querySelector("form"), get = name => form.elements.namedItem(name);
  const err = form.querySelector("[role=alert]"), help = form.querySelector("p"), preview = form.querySelector("output");
  function visible(key, show) {
    const input = get(key);
    if (!input) return;
    input.disabled = !show;
    input.closest("label").hidden = !show;
    if (!show && key === "cash_id") input.value = "";
  }
  function sync() {
    const sold = get("status")?.value === "sold", kind = get("benefit_kind")?.value;
    const day = get(wool ? "redeemed_on" : move ? "posted_on" : "received_on")?.value;
    const cash = (sold && kind === "cashback") || purchase || action === "sale";
    visible("benefit_kind",sold);
    visible("actual_income_yuan",sold);
    visible("redeemed_on",sold && kind !== "legacy");
    visible("cash_id",cash && day === today);
    if (wool) get("actual_income_yuan").previousElementSibling.textContent =
      kind === "saving" ? "实际节省（元）" : "实际兑现（元）";
    help.textContent = wool ? sold ? kind === "saving" ? "节省只计优惠，消费请按实付金额登记。" :
      kind === "legacy" ? "旧记录未区分节省与返现。保持原样不会补记现金。" : "请确认款项已到账。已记过收入时选择仅登记。" :
      "到期当天仍可使用。未兑换的权益次日自动过期，领取成本只在权益中统计。" :
      move ? "本批剩余 " + item.quantity + " " + item.unit + "。出库会减少库存，售款不计普通收入。" :
      purchase ? "每次入库独立核算。关联付款后只扣一次现金，不占用消费预算。" :
      locked ? "已登记批次可更新估值、名称、用途和到期日。数量与成本需从批次流水更正。" : "旧库存按原盘点保留，编辑不联动现金。";
    if (cash) help.textContent += day !== today ? " 补记往日只登记，不改余额。" :
      " 仅可关联已开启流水的现金账户。";
    const bank = bankFor(get("cash_id")?.value);
    let value = null;
    if (cash && !purchase) value = ledgerCents(get(wool ? "actual_income_yuan" : "amount_yuan").value,true);
    if (purchase) {
      const price = ledgerCents(get("cost_unit_price_yuan").value,true);
      try {
        if (price != null) value = rounded(BigInt(fixed(get("quantity").value)) * BigInt(price),1000000n);
      } catch { value = null; }
    }
    preview.hidden = !cash;
    preview.textContent = cash ? (purchase ? "入库成本 " : "实收 ") + (value == null ? "待填写" : money(value)) +
      (bank && value != null ? " · 余额将变为 " + money(bank.balance_cents + (purchase ? -value : value)) : " · 不改余额") : "";
  }
  form.addEventListener("input",sync);
  form.addEventListener("change",sync);
  sync();
  bindSafeSubmit(form, async () => {
    err.textContent = "";
    const body = Object.fromEntries(new FormData(form));
    if (item) Object.assign(body,{id:item.id,revision:item.revision,item_key:item.item_key});
    if (move) body.kind = action;
    if (body.benefit_kind === "legacy") delete body.benefit_kind;
    else body.event_id = event_id;
    if (body.cash_id) body.cash_revision = bankFor(body.cash_id)?.revision;
    else delete body.cash_id;
    try {
      if (state.dashboard.user.id !== owner) throw Error("账本已切换，请重新打开");
      await apiFetch("/api/" + (move ? "item-events" : wool ? "wool-records" : "stockpile-items"),
        { method: item && !move ? "PUT" : "POST", body });
      if (!form.isConnected) return;
      closeModal(true);
      showToast(move ? "已登记" + actions[action] : wool ? "权益已保存" : "批次已保存");
      await appActions.refreshPage(wool ? "wool" : "stockpile");
    } catch (error) {
      err.textContent = error.message;
      if (error.status === 409 && await appActions.refreshDashboard() && form.isConnected) {
        const current = (wool ? state.dashboard.woolRecords : state.dashboard.stockpileItems).find(r => r.item_key === item?.item_key);
        if (item && current?.revision !== item.revision && (!move || !current)) {
          err.textContent = "这条记录已变更或撤销。请保留需要的内容，关闭后核对最新记录。";
        } else {
          if (move) item = current;
          const bank = bankFor(body.cash_id);
          if (bank) get("cash_id").selectedOptions[0].textContent = bank.name + " · " + money(bank.balance_cents);
          sync();
          err.textContent = "已刷新可用余额与数量，输入已保留。请核对后再提交。";
        }
      }
      err.focus();
    }
  });
}

export async function removeItem(item, wool, entry) {
  const bank = bankFor(entry?.cash_id);
  const title = entry ? "撤销" + actions[entry.kind] : "删除记录";
  if (!await confirmDialog({ title: title + "？", confirmText: "确认" + title,
    message: (item.name || item.item_name) + " · " + (bank ? bank.name + " 将" + (entry.kind === "in" ? "退回 " : "扣回 ") +
      money(entry.amount_cents) : "本次不改现金余额") + "。" +
      (entry ? wool ? "权益将恢复为未兑现状态，已到期的会显示过期。" : entry.kind === "in" ? "该批次将从库存中移除。" : "数量将退回原批次。" : "删除后从统计中移除。") })) return;
  try {
    if (entry) await apiFetch("/api/item-events",{method:"DELETE",body:{event_id:entry.event_id,
      item_key:item.item_key,revision:item.revision,cash_revision:bank?.revision}});
    else await apiFetch("/api/" + (wool ? "wool-records" : "stockpile-items") + "?id=" + item.id + "&revision=" + item.revision,{method:"DELETE"});
    showToast(entry ? "已撤销" : "已删除");
    await appActions.refreshPage(wool ? "wool" : "stockpile");
  } catch (err) {
    showToast(err.message,true);
    if (err.status === 409) await appActions.refreshPage(wool ? "wool" : "stockpile");
  }
}
