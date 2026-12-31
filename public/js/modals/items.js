import { t } from "../i18n.js";
import { apiFetch, newBusinessId } from "../api.js";
import { centsToInputYuan as yuan, escapeHtml as esc, formatMoney, WOOL_TYPE_LABELS } from "../format.js";
import { icons } from "../icons.js";
import { ledgerCents } from "../ledger.js";
import { fixed, rounded } from "../position.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, closeModal, confirmDialog, modalRoot, showToast } from "../ui.js";

export const actions = {
  get in() { return t("actions.in"); },
  get sale() { return t("actions.sale"); },
  get consume() { return t("actions.consume"); },
  get saving() { return t("actions.saving"); },
  get cashback() { return t("actions.cashback"); }
};
export const purposes = {
  get personal() { return t("purposes.personal"); },
  get resale() { return t("purposes.resale"); },
  get unknown() { return t("purposes.unknown"); }
};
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
const accountOptions = () => Object.fromEntries([["",t("forms.recordOnlyKeepBalance")], ...state.dashboard.fundAccounts
  .filter(f => f.ledger_since).map(f => [f.id, f.name + " · " + money(f.balance_cents)])]);

export function openItemForm(wool, item, action, defaultDate) {
  const today = state.dashboard.today, move = ["sale","consume"].includes(action);
  const purchase = !wool && !move && !item, locked = item?.opening_units != null;
  const title = move ? actions[action] + " · " + item.name : wool ?
    (action === "redeem" ? t("forms.redeemReward") : item ? t("forms.editReward") : t("wool.addReward")) : item ? t("forms.editBatch") : t("stockpile.addBatch");
  const date = 'type="date" required max="' + today + '"', lock = locked ? "readonly" : "";
  const expiry = field("expires_on",t("forms.expiryDateOptional"),item?.expires_on || "",'type="date"');
  const todayOrExpiry = item?.expires_on && item.expires_on < today ? item.expires_on : today;
  const legacy = wool && item?.status === "sold" && !item.benefit_kind;
  const fields = wool ? [
    field("item_name",t("forms.rewardName"),item?.item_name,"required"),
    select("type",t("forms.type"),WOOL_TYPE_LABELS,item?.type || "coupon"),
    field("record_date",legacy ? t("forms.originalEntryDate") : t("forms.dateReceived"),item?.record_date || defaultDate || today,date),expiry,
    amount("face_value_yuan",t("forms.faceValueCny"),item ? yuan(item.face_value_cents) : "0"),
    amount("cost_yuan",t("forms.acquisitionCostCnyStatisticsOnly"),yuan(item?.cost_cents)),
    select("status",t("forms.status"),{pending:t("wool.pending"),sold:t("wool.redeemed"),expired:t("forms.expiredOrVoid")},
      action === "redeem" ? "sold" : item?.status || "pending"),
    select("benefit_kind",t("forms.redemptionMethod"),{...(legacy ? {legacy:t("forms.keepOriginal")} : {}),saving:t("forms.savingsOnSpending"),cashback:t("forms.cashbackOrProceeds")},
      legacy ? "legacy" : item?.type === "cashback" || item?.type === "resale" ? "cashback" : "saving"),
    field("redeemed_on",t("forms.redemptionDate"),item?.redeemed_on || todayOrExpiry,date),
    amount("actual_income_yuan",t("forms.actualAmountCny"),legacy ? yuan(item.actual_income_cents) : ""),
  ] : move ? [
    field("posted_on",actions[action] + t("bills.day"),today,date),
    amount("quantity",t("forms.quantityIn", {action:actions[action], unit:esc(item.unit)})),
    ...(action === "sale" ? [amount("amount_yuan",t("forms.totalProceedsCny"))] : []),
  ] : [
    field("name",t("forms.itemName"),item?.name,"required"),
    select("purpose",t("forms.use"),purposes,item?.purpose || "personal"),
    field("received_on",t("forms.dateReceivedLabel"),item ? item.received_on || "" : today,
      (item && !item.received_on ? 'type="date"' : date) + " " + lock),expiry,
    amount("quantity",locked ? t("forms.remainingQuantity") : t("forms.quantityUpTo6Decimal"),item?.quantity ?? "1",lock),
    field("unit",t("forms.unit"),item?.unit || t("forms.pcs"),"required " + lock),
    amount("cost_unit_price_yuan",t("forms.unitCostCny"),item ? yuan(item.cost_unit_price_cents) : "",lock),
    field("current_unit_price_yuan",t("forms.estimatedUnitValueCny"),item ? yuan(item.current_unit_price_cents) : "",
      `inputmode="decimal" placeholder="${t("forms.leaveBlankToUseCost")}"`),
  ];
  const event_id = newBusinessId(), owner = state.dashboard.user.id;
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><div class="modal-panel item-dialog">
    <div class="modal-header"><h3 class="modal-title">${esc(title)}</h3><button class="btn btn-ghost" id="modal-close">${icons.close}</button></div>
    <form id="${wool ? "wool" : move ? "move" : "stockpile"}-form" class="form-grid ${state.masked ? "item-masked" : ""}">
      <div class="plan-error full" role="alert" tabindex="-1"></div>
      ${fields.join("")}
      ${wool || purchase || action === "sale" ? select("cash_id",purchase ? t("forms.paymentAccount") : t("forms.receivingAccount"),accountOptions(),"") : ""}
      ${field("note",t("investments.noteOptional"),move ? "" : item?.note)}
      <p class="full plan-help"></p><output class="full plan-total" aria-live="polite"></output>
      <div class="full modal-footer"><button type="button" class="btn btn-secondary" id="modal-cancel">${t("dialog.cancel")}</button>
        <button type="submit" class="btn btn-primary">${move ? t("forms.confirm") + actions[action] : purchase ? t("forms.confirmReceipt") : t("goals.save")}</button></div>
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
      kind === "saving" ? t("forms.actualSavingsCny") : t("forms.amountRedeemedCny");
    help.textContent = wool ? sold ? kind === "saving" ? t("forms.savingsCountOnlyAsDiscounts") :
      kind === "legacy" ? t("forms.olderRecordsCombineSavingsAnd") : t("forms.confirmReceiptFirstChooseRecord") :
      t("forms.usableThroughTheExpiryDate") :
      move ? `${t("forms.remainingInBatch")} ` + item.quantity + " " + item.unit + t("forms.thisReducesInventoryProceedsAre") :
      purchase ? t("forms.eachDeliveryIsTrackedSeparately") :
      locked ? t("forms.youCanEditValueName") : t("forms.existingInventoryKeepsItsOriginal");
    if (cash) help.textContent += day !== today ? ` ${t("forms.backdatedEntriesLeaveBalancesUnchanged")}` :
      ` ${t("forms.onlyCashAccountsWithPosting")}`;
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
    preview.textContent = cash ? (purchase ? `${t("forms.acquisitionCost")} ` : `${t("forms.proceeds")} `) + (value == null ? t("forms.awaitingInput") : money(value)) +
      (bank && value != null ? ` ${t("forms.newBalance")} ` + money(bank.balance_cents + (purchase ? -value : value)) : ` ${t("forms.balanceUnchanged")}`) : "";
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
      if (state.dashboard.user.id !== owner) throw Error(t("entry.ledgerChangedReopenTheForm"));
      await apiFetch("/api/" + (move ? "item-events" : wool ? "wool-records" : "stockpile-items"),
        { method: item && !move ? "PUT" : "POST", body });
      if (!form.isConnected) return;
      closeModal(true);
      showToast(move ? t("forms.recorded") + actions[action] : wool ? t("forms.rewardSaved") : t("forms.batchSaved"));
      await appActions.refreshPage(wool ? "wool" : "stockpile");
    } catch (error) {
      err.textContent = error.message;
      if (error.status === 409 && await appActions.refreshDashboard() && form.isConnected) {
        const current = (wool ? state.dashboard.woolRecords : state.dashboard.stockpileItems).find(r => r.item_key === item?.item_key);
        if (item && current?.revision !== item.revision && (!move || !current)) {
          err.textContent = t("forms.thisEntryChangedOrWas");
        } else {
          if (move) item = current;
          const bank = bankFor(body.cash_id);
          if (bank) get("cash_id").selectedOptions[0].textContent = bank.name + " · " + money(bank.balance_cents);
          sync();
          err.textContent = t("forms.balancesAndQuantitiesRefreshedYour");
        }
      }
      err.focus();
    }
  });
}

export async function removeItem(item, wool, entry) {
  const bank = bankFor(entry?.cash_id);
  const title = entry ? t("investments.undo") + actions[entry.kind] : t("forms.deleteRecord");
  if (!await confirmDialog({ title: t("forms.confirmAction", {action:title}), confirmText: t("forms.confirm") + title,
    message: (item.name || item.item_name) + " · " + (bank ? bank.name + ` ${t("forms.will")}` + (entry.kind === "in" ? `${t("forms.refund")} ` : `${t("forms.deduct")} `) +
      money(entry.amount_cents) : t("forms.cashBalanceUnchanged")) + t("common.period") +
      (entry ? wool ? t("forms.theRewardWillReturnTo") : entry.kind === "in" ? t("forms.thisBatchWillBeRemoved") : t("forms.theQuantityWillReturnTo") : t("forms.thisRemovesTheRecordFrom")) })) return;
  try {
    if (entry) await apiFetch("/api/item-events",{method:"DELETE",body:{event_id:entry.event_id,
      item_key:item.item_key,revision:item.revision,cash_revision:bank?.revision}});
    else await apiFetch("/api/" + (wool ? "wool-records" : "stockpile-items") + "?id=" + item.id + "&revision=" + item.revision,{method:"DELETE"});
    showToast(entry ? t("bills.reversed") : t("archive.deleted"));
    await appActions.refreshPage(wool ? "wool" : "stockpile");
  } catch (err) {
    showToast(err.message,true);
    if (err.status === 409) await appActions.refreshPage(wool ? "wool" : "stockpile");
  }
}
