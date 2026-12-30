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
      <button type="button" class="tool" id="modal-close" aria-label="关闭">${glyph("close")}</button></div>
    <form class="plan-form">${content}
      <div class="plan-error" role="alert" tabindex="-1"></div>
      <div class="modal-footer"><button class="btn btn-secondary" type="button" id="modal-cancel">取消</button>
        <button class="btn btn-primary" type="submit">保存</button></div>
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
      showToast("已保存" + title);
      await appActions.refreshDashboard();
    } catch (err) {
      error.textContent = err.message;
      if (err.status === 409) {
        try {
          const fresh = await latest();
          revision = fresh.revision;
          error.textContent = "另一端已修改。当前保存的是" + fresh.description + "。已保留你的输入，核对后再次保存将覆盖当前设置。";
          form.querySelector('[type="submit"]').textContent = "核对后保存";
        } catch {
          error.textContent = "未能获取另一端的修改。已保留输入，请联网后重试。";
        }
      }
      error.focus();
    }
  });
  return form;
}

export function openGoals() {
  const { goal:g, period } = state.dashboard.review;
  const fields = [["worth","期末净资产"],["surplus","确认收支结余"]];
  const desc = g => fields.map(([k,label]) => label + (g[k+"_cents"] ?
    formatMoney(g[k+"_cents"],{masked:state.masked}) : "未设置")).join("、");
  settingsSheet(period+" 财务目标",`
    ${fields.map(([key,label]) => `<div class="form-field">
      <label class="form-label" for="target-${key}">${label}目标（元）</label>
      <input class="input num" id="target-${key}" inputmode="decimal" name="${key}_yuan" required
        value="${centsToInputYuan(g[key+"_cents"])}"></div>`).join("")}
    <p class="plan-help">仅适用于所选期间，填 0 取消对应目标。结余只算已联动账户的收入、支出和退款。</p>`,
    g.revision,"/api/review-goals", data => ({period,...Object.fromEntries(data)}), async () => {
      const { goal } = await apiFetch("/api/review?period="+period);
      return {revision:goal.revision,description:desc(goal)};
    });
}

export function openHomeLayout() {
  const { homeLayout:current, homeRevision } = state.dashboard;
  const form = settingsSheet("主页卡片",`
    <label class="home-check"><input type="checkbox" name="compact" ${current.compact ? "checked" : ""}>精简视图</label>
    <p class="plan-help">精简时保留净资产与复盘入口，仅展示勾选的可用现金、预算剩余、目标和提醒。关闭后恢复完整选择。</p>
    <fieldset class="home-choices"><legend>显示这些卡片</legend>
      ${Object.entries(homeCards).map(([key,label]) => `<label class="home-check">
        <input type="checkbox" name="${key}" ${current.hidden.includes(key) ? "" : "checked"}>${label}</label>`).join("")}
    </fieldset><button type="button" class="text-action" id="reset-home">恢复默认选择</button>`,
    homeRevision,"/api/home-layout",data => ({layout:{compact:data.has("compact"),hidden:Object.keys(homeCards).filter(k => !data.has(k))}}),
    async () => {
      const {homeLayout:l,homeRevision:revision} = await apiFetch("/api/dashboard?scope=overview");
      const hidden = l.hidden.map(k => homeCards[k]).join("、");
      return {revision,description:(l.compact ? "精简视图" : "完整视图") + (hidden ? "，已隐藏" + hidden : "，已勾选全部")};
    });
  form.querySelector("#reset-home").onclick = () => {
    for (const input of form.querySelectorAll("input")) input.checked = input.name !== "compact";
    form.elements.compact.dispatchEvent(new Event("change",{bubbles:true}));
  };
}
