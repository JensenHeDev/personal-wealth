import { t } from "../i18n.js";
import { apiFetch } from "../api.js";
import { glyph } from "../art.js";
import { centsToInputYuan, formatMoney } from "../format.js";
import { ledgerCents, amountError } from "../ledger.js";
import { homeCards } from "../review-model.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, closeModal, modalRoot, showToast } from "../ui.js";

function settingsSheet(title, content, initialRevision, url, collect, latest) {
  let revision = initialRevision;
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel plan-sheet">
    <div class="modal-header"><h3 class="modal-title">${title}</h3>
      <button type="button" class="tool" id="modal-close" aria-label="${t("goals.close")}">${glyph("close")}</button></div>
    <form class="plan-form">${content}
      <div class="plan-error" role="alert" tabindex="-1"></div>
      <div class="modal-footer"><button class="btn btn-secondary" type="button" id="modal-cancel">${t("dialog.cancel")}</button>
        <button class="btn btn-primary" type="submit">${t("goals.save")}</button></div>
    </form></section></div>`;
  bindModalDismiss();
  const form = modalRoot.querySelector("form");
  const error = form.querySelector(".plan-error");
  bindSafeSubmit(form, async () => {
    error.textContent = "";
    for (const field of form.querySelectorAll("input.num")) {
      if (ledgerCents(field.value,true) !== null) continue;
      error.textContent = amountError(true);
      error.id = "review-error";
      field.setAttribute("aria-invalid","true");
      field.setAttribute("aria-describedby",error.id);
      field.addEventListener("input", () => {
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-describedby");
        error.textContent = "";
      }, { once:true });
      field.focus();
      return;
    }
    try {
      await apiFetch(url,{ method:"PUT",body:{ revision,...collect(new FormData(form)) } });
      closeModal(true);
      showToast(t("archive.saved") + title);
      await appActions.refreshDashboard();
    } catch (err) {
      error.textContent = err.message;
      if (err.status === 409) {
        try {
          const fresh = await latest();
          revision = fresh.revision;
          error.textContent = t("goals.anotherDeviceMadeChangesCurrently") + fresh.description + t("goals.yourEntriesAreIntactSaving");
          form.querySelector('[type="submit"]').textContent = t("goals.reviewAndSave");
        } catch {
          error.textContent = t("goals.unableToRetrieveChangesYour");
        }
      }
      error.focus();
    }
  });
  return form;
}

export function openGoals() {
  const { goal:g, period } = state.dashboard.review;
  const fields = [["worth",t("review.closingNetWorth")],["surplus",t("report.surplus")]];
  const desc = g => fields.map(([k,label]) => label + (g[k+"_cents"] ?
    formatMoney(g[k+"_cents"],{masked:state.masked}) : t("report.unset"))).join(t("common.separator"));
  settingsSheet(period+` ${t("goals.financialGoals")}`,`
    ${fields.map(([key,label]) => `<div class="form-field">
      <label class="form-label" for="target-${key}">${label}${t("goals.goalsCny")}</label>
      <input class="input num" id="target-${key}" inputmode="decimal" name="${key}_yuan" required
        value="${centsToInputYuan(g[key+"_cents"])}"></div>`).join("")}
    <p class="plan-help">${t("goals.forThisPeriodOnlyEnter")}</p>`,
    g.revision,"/api/review-goals", data => ({period,...Object.fromEntries(data)}), async () => {
      const { goal } = await apiFetch("/api/review?period="+period);
      return {revision:goal.revision,description:desc(goal)};
    });
}

export function openHomeLayout() {
  const { homeLayout:current, homeRevision } = state.dashboard;
  const form = settingsSheet(t("overview.homeCards"),`
    <label class="home-check"><input type="checkbox" name="compact" ${current.compact ? "checked" : ""}>${t("overview.compactView")}</label>
    <p class="plan-help">${t("goals.compactViewKeepsNetWorth")}</p>
    <fieldset class="home-choices"><legend>${t("goals.showTheseCards")}</legend>
      ${Object.entries(homeCards).map(([key,label]) => `<label class="home-check">
        <input type="checkbox" name="${key}" ${current.hidden.includes(key) ? "" : "checked"}>${label}</label>`).join("")}
    </fieldset><button type="button" class="text-action" id="reset-home">${t("goals.restoreDefaults")}</button>`,
    homeRevision,"/api/home-layout",data => ({layout:{compact:data.has("compact"),hidden:Object.keys(homeCards).filter(k => !data.has(k))}}),
    async () => {
      const {homeLayout:l,homeRevision:revision} = await apiFetch("/api/dashboard?scope=overview");
      const hidden = l.hidden.map(k => homeCards[k]).join(t("common.separator"));
      return {revision,description:(l.compact ? t("overview.compactView") : t("goals.fullView")) + (hidden ? t("goals.hidden") + hidden : t("goals.allSelected"))};
    });
  form.querySelector("#reset-home").onclick = () => {
    for (const input of form.querySelectorAll("input")) input.checked = input.name !== "compact";
    form.elements.compact.dispatchEvent(new Event("change",{bubbles:true}));
  };
}
