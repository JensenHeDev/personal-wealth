import { t } from "../i18n.js";
import { applyMessages, languagePicker } from "../language.js";
import { renderInstallOption } from "../pwa.js";
import { bindRestore } from "./restore.js";
import { apiFetch, newBusinessId } from "../api.js";
import {
  CREDIT_CATEGORY_LABELS,
  FUND_CATEGORY_LABELS,
  centsToInputYuan,
  escapeHtml,
  formatMoney,
  pnlClass,
} from "../format.js";
import { icons } from "../icons.js";
import { serviceInfo, serviceLabelKey } from "../ledger-host.js";
import { appActions, setThemePreference, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, closeModal, modalRoot, setModalDirty, showToast } from "../ui.js";

export const snapshotOrigin = s => ({
  checkin:t("forms.verifiedBalances"),copy:t("forms.currentBalancesCopied"),backfill:t("forms.backdated"),unknown:t("forms.unknownSource"),
})[s.origin] || t("forms.unknownSource");

export function openCustomSnapshotModal(day=state.dashboard.today) {
  const today=state.dashboard.today, batch_id=newBusinessId();
  const inputs = [["funds",t("forms.fundsInclOverpayments")],["debt",t("forms.totalLiabilities")],["cost",t("review.cost")],["market",t("forms.inventoryValue")]];
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel plan-sheet">
    <div class="modal-header"><h3 class="modal-title">${t("forms.backdateSnapshot")}</h3>
      <button type="button" class="tool" id="modal-close" aria-label="${t("dialog.close")}">${icons.close}</button></div>
    <form id="snap-form" class="plan-form">
      <label class="form-field">${t("forms.snapshotDate")}<input type="date" class="input num" name="snapshot_date" required max="${today}" value="${escapeHtml(day)}"></label>
      <label class="form-field">${t("forms.source")}<select class="select" name="origin">
        <option value="backfill">${t("forms.backfillFromHistoricalRecords")}</option><option value="copy">${t("forms.copyCurrentBalances")}</option>
      </select></label>
      <div id="backfill-fields">
        <div class="archive-fields">${inputs.map(([key,title])=>`<label class="form-field">${title}${t("forms.cny")}
          <input class="input num" name="${key}_yuan" inputmode="decimal" required placeholder="0.00"></label>`).join("")}</div>
        <label class="form-field">${t("forms.inventoryBasisAtTheTime")}<select name="mode" class="select"><option value="cost">${t("overview.cost")}</option><option value="market">${t("overview.currentValue")}</option></select></label>
      </div>
      <p class="plan-help" id="snap-explain" aria-live="polite"></p>
      <label class="form-field">${t("investments.noteOptional")}<input name="note" class="input" placeholder="${t("forms.eGMonthEndStatement")}"></label>
      <div class="plan-error" role="alert" id="modal-err" tabindex="-1"></div>
      <div class="modal-footer"><button type="button" class="btn btn-secondary" id="modal-cancel">${t("dialog.cancel")}</button>
        <button class="btn btn-primary" type="submit">${t("nav.snapshotSave")}</button></div>
    </form></section></div>`;
  bindModalDismiss();
  const form = document.getElementById("snap-form"), fields = form.elements;
  const sync = () => {
    const copy = fields.origin.value === "copy";
    form.querySelector("#backfill-fields").hidden = copy;
    for (const input of form.querySelectorAll("#backfill-fields input, #backfill-fields select")) input.disabled = copy;
    form.querySelector("#snap-explain").textContent = (copy ?
      t("forms.copiesCurrentAccountsAndInventory") :
      t("forms.enterVerifiedTotalsFromThe")) +
      t("forms.savingAgainUpdatesTheSnapshot");
  };
  fields.origin.onchange = sync;
  sync();
  bindSafeSubmit(form, async () => {
    const error = form.querySelector("#modal-err");
    const body = {...Object.fromEntries(new FormData(form)),batch_id,posted_on:today};
    try {
      await apiFetch("/api/snapshots",{method:"POST",body});
      closeModal(true);
      showToast(t("forms.snapshotSaved"));
      Object.assign(state,{snapshotRange:"month",snapshotMonth:body.snapshot_date.slice(0,7),snapshotPage:1});
      await appActions.refreshPage("history");
    } catch (err) { error.textContent=err.message; error.focus(); }
  });
}

function revisionSummary(snap,masked) {
  const money = amount => amount == null ? t("report.unknown") : formatMoney(amount,{masked});
  const first = snap.first_json && JSON.parse(snap.first_json);
  const original = first && JSON.parse(first.detail_json || "{}");
  const flows = [["expense",t("cash.expense"),"daily_expense_cents"],["income",t("cash.income"),"daily_income_cents"],["wool",t("forms.netRewards"),"wool_daily_balance_cents"]];
  return `<section class="archive-summary">
    <strong>${snapshotOrigin(snap)} · ${snap.changes.length ? t("forms.transactionTotalsRevised") : t("forms.savedVsLatest")}</strong>
    <p>${snap.origin==="copy" ? t("forms.assetsReflectBalancesWhenSaved") : snap.origin==="unknown" ? t("forms.sourceUnavailableForThisOlder") : ""}${t("forms.backdatedEntriesRefundsAndReversals")}</p>
    <div class="archive-values"><span>${t("forms.item")}</span><span>${t("forms.saved")}</span><span>${t("forms.latest")}</span>
      ${flows.map(([k,label,field])=>`<span>${label}${snap.changes.includes(k) ? ` ${t("forms.revised")}` : ""}</span>
        <span class="num">${money(snap[field])}</span><b class="num">${money(snap.latest[k+"_cents"])}</b>`).join("")}</div>
    ${first ? `<details><summary>${t("forms.updated")} ${snap.revision} ${t("forms.timesViewOriginal")}</summary>
      <p>${escapeHtml(first.updated_at)} · ${snapshotOrigin(first)}${!masked && first.note ? " · "+escapeHtml(first.note) : ""}</p>
      <p>${t("forms.originalNetWorth")} ${money(first.net_worth_cents)} ${t("forms.funds")} ${money(first.total_funds_cents)} ${t("forms.liabilities")} ${money(first.total_debt_cents)} ${t("forms.inventory")} ${money(first.stockpile_value_cents)}</p>
      <p>${flows.map(([,label,field])=>label+" "+money(first[field])).join(" · ")}</p>
      ${[...(original.funds || []),...(original.debts || [])].map(r=>
        `<p>${escapeHtml(r.name || r.card_alias || r.bank_or_platform)} · ${money(r.balance_cents ?? r.current_debt_cents)}</p>`).join("")}</details>` : ""}
    </section>`;
}

// 7.65 历史快照时光机详情弹窗
export function openSnapshotDetailModal(snap) {
  if (!snap) return;
  const masked = state.masked;
  let detail = {};
  try {
    detail = typeof snap.detail_json === "string" ? JSON.parse(snap.detail_json || "{}") : snap.detail_json || {};
  } catch {
    detail = {};
  }
  const funds = Array.isArray(detail.funds) ? detail.funds : [];
  const debts = Array.isArray(detail.debts) ? detail.debts : [];
  const modeLabel = snap.stockpile_mode_used === "market" ? t("overview.currentValue") : t("overview.cost");

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel wide">
        <div class="modal-header">
          <div>
            <h3 class="modal-title num">${escapeHtml(snap.snapshot_date)} ${t("forms.snapshotDetails")}</h3>
            <div class="text-subtle" style="font-size:12px;margin-top:2px;">
              ${t("forms.inventoryBasis")}${modeLabel}${snap.note && !masked ? ` · ${escapeHtml(snap.note)}` : ""}
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close" aria-label="${t("dialog.close")}">${icons.close}</button>
        </div>

        ${revisionSummary(snap,masked)}
        <div class="grid-4" style="margin-bottom:18px;">
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">${t("archive.netWorthLabel")}</div>
            <div class="num" style="font-size:17px;font-weight:650;margin-top:4px;">${formatMoney(
              snap.net_worth_cents,
              { masked }
            )}</div>
          </div>
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">${t("overview.totalFunds")}</div>
            <div class="num" style="font-size:17px;font-weight:650;margin-top:4px;">${formatMoney(
              snap.total_funds_cents,
              { masked }
            )}</div>
          </div>
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">${t("accounts.totalLiabilities")}</div>
            <div class="num ${
              snap.total_debt_cents > 0 ? "text-loss" : ""
            }" style="font-size:17px;font-weight:650;margin-top:4px;">${formatMoney(
    snap.total_debt_cents,
    { masked }
  )}</div>
          </div>
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">${t("archive.return")}</div>
            <div class="num ${pnlClass(
              snap.daily_investment_pnl_cents
            )}" style="font-size:17px;font-weight:650;margin-top:4px;">${snap.origin==="backfill" ? t("report.unknown") : formatMoney(
    snap.daily_investment_pnl_cents,
    { masked, showSign: true }
  )}</div>
          </div>
        </div>

        ${
          funds.length === 0 && debts.length === 0
            ? `<div class="empty-box" style="padding:20px;">${t("forms.onlyTotalsWereSavedFor")}</div>`
            : `<div class="grid-2" style="align-items:start;">
                <div>
                  <div style="font-size:12.5px;font-weight:600;color:var(--ink-secondary);margin-bottom:8px;">${t("forms.fundsAndInvestments")}${funds.length})</div>
                  <div class="account-list">
                    ${funds
                      .map(
                        (f) => `
                      <div class="account-row" style="padding:8px 10px;">
                        <div>
                          <div style="font-size:13px;font-weight:500;">${escapeHtml(f.name)}</div>
                          <div class="text-subtle" style="font-size:11px;">${escapeHtml(
                            FUND_CATEGORY_LABELS[f.category] || f.category
                          )}</div>
                        </div>
                        <div class="right num">
                          <div style="font-size:13px;font-weight:600;">${formatMoney(f.balance_cents, {
                            masked,
                          })}</div>
                          ${
                            f.category === "stock" || f.category === "fund"
                              ? `<div class="${pnlClass(f.daily_pnl_cents)}" style="font-size:11px;">${f.pnl_pending ? t("forms.checkReturns") : `${t("forms.daily")} `+formatMoney(
                                  f.daily_pnl_cents,
                                  { masked, showSign: true }
                                )}</div>`
                              : ""
                          }
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>
                </div>
                <div>
                  <div style="font-size:12.5px;font-weight:600;color:var(--ink-secondary);margin-bottom:8px;">${t("forms.creditAndDebt")}${debts.length})</div>
                  <div class="account-list">
                    ${debts
                      .map(
                        (d) => `
                      <div class="account-row" style="padding:8px 10px;">
                        <div>
                          <div style="font-size:13px;font-weight:500;">${escapeHtml(
                            d.bank_or_platform
                          )}${d.card_alias ? ` · ${escapeHtml(d.card_alias)}` : ""}</div>
                          <div class="text-subtle" style="font-size:11px;">${escapeHtml(
                            CREDIT_CATEGORY_LABELS[d.category] || d.category
                          )}</div>
                        </div>
                        <div class="right num ${
                          Number(d.current_debt_cents) > 0 ? "text-loss" : ""
                        }" style="font-size:13px;font-weight:600;">
                          ${d.surplus_cents ? `${t("entry.overpaid")} `+formatMoney(d.surplus_cents,{masked}) : formatMoney(d.current_debt_cents, { masked })}
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>
                </div>
              </div>`
        }

        <div class="modal-footer">
          <button type="button" class="btn btn-primary" id="modal-cancel">${t("goals.close")}</button>
        </div>
      </div>
    </div>
  `;
  bindModalDismiss();
}

// 7.7 设置、数据备份导出与账号安全弹窗
export function openSettingsModal() {
  const { user, metrics } = state.dashboard;
  const service = serviceInfo(location.href, state.masked);
  const ledger = state.masked ? t("settings.current") : user.username;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel ledger-settings">
        <div class="modal-header">
          <h3 class="modal-title" data-msg="settings.title"></h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close" data-msg-aria-label="dialog.close">${icons.close}</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:20px;">
          <section class="ledger-service" data-msg-aria-label="settings.service">
            <strong><span data-msg="${serviceLabelKey(location.href)}"></span> · <bdi${state.masked ? ' data-msg="service.hidden"' : ""}>${escapeHtml(service.address)}</bdi></strong>
            <span>${state.masked ? '<span data-msg="settings.hidden"></span>' : '<span data-msg="settings.current"></span> · <bdi>' + escapeHtml(ledger) + "</bdi>"}</span>
            ${service.insecure ? '<span class="service-warning" data-msg="service.insecure"></span>' : ""}
            <span><span data-msg="service.switch"></span> <span data-msg="settings.drafts"></span></span>
          </section>
          ${languagePicker("settings-language")}
          <div style="padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div style="font-size:13px;font-weight:600;margin-bottom:6px;" data-msg="settings.theme"></div>
            <div class="segmented full" role="group" data-msg-aria-label="settings.chooseTheme">
              <button type="button" class="segmented-btn" data-set-theme="system" data-msg="language.system"></button>
              <button type="button" class="segmented-btn" data-set-theme="light" data-msg="settings.light"></button>
              <button type="button" class="segmented-btn" data-set-theme="dark" data-msg="settings.dark"></button>
            </div>
          </div>

          <div id="pwa-install" hidden></div>
          <div id="device-reminder" class="device-block" hidden>
            <button type="button" class="btn btn-secondary btn-sm" id="send-reminder" data-msg="settings.notify"></button>
            <p data-msg="settings.reminder"></p>
            <p id="reminder-result" role="status"></p>
          </div>
          <!-- 估值口径 -->
          <div style="padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div style="font-size:13px;font-weight:600;margin-bottom:6px;" data-msg="settings.valuation"></div>
            <div class="segmented full">
              <button type="button" class="segmented-btn ${
                metrics.valuationMode === "cost" ? "active" : ""
              }" data-set-mode="cost" data-msg="settings.cost"></button>
              <button type="button" class="segmented-btn ${
                metrics.valuationMode === "market" ? "active" : ""
              }" data-set-mode="market" data-msg="settings.market"></button>
            </div>
          </div>

          <!-- 月度消费预算 -->
          ${state.masked ? '<div class="text-muted" data-msg="settings.unmask"></div>' : `
          <form id="settings-budget-form" style="padding-bottom:16px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:8px;">
            <label for="settings-budget" style="font-size:13px;font-weight:600;" data-msg="settings.budget" data-month="${state.dashboard.today.slice(0,7)}"></label>
            <div style="display:flex;gap:8px;align-items:center;">
              <input class="input input-sm num" required id="settings-budget" name="monthly_budget_yuan" value="${
                metrics.monthlyBudgetCents > 0
                  ? centsToInputYuan(metrics.monthlyBudgetCents)
                  : "0"
              }" data-msg-placeholder="settings.example" style="max-width:200px;" />
              <button type="submit" class="btn btn-secondary btn-sm" data-msg="settings.saveBudget"></button>
            </div>
          </form>`}

          <!-- 数据导出与恢复备份 -->
          <div class="ledger-backup" style="padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div style="font-size:13px;font-weight:600;margin-bottom:4px;" data-msg="backup.title"></div>
            <p data-msg="backup.explain"></p>
            <div id="device-backup" class="device-block" hidden>
              <strong data-msg="backup.picker"></strong>
              <div class="device-buttons">
                <button type="button" class="btn btn-secondary btn-sm" id="prepare-backup" hidden data-msg="backup.prepare"></button>
                <button type="button" class="btn btn-primary btn-sm" id="save-backup" hidden data-msg="backup.save"></button>
                <button type="button" class="btn btn-ghost btn-sm" id="discard-backup" hidden data-msg="backup.discard"></button>
                <button type="button" class="btn btn-secondary btn-sm" id="open-backup" hidden data-msg="backup.open"></button>
              </div>
              <p id="device-result" role="status"></p>
            </div>
            <p data-msg="backup.limit"></p>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              <a href="/api/export?format=json" class="btn btn-secondary btn-sm" style="text-decoration:none;">
                ${icons.download} <span data-msg="backup.json"></span>
              </a>
              <a data-export-csv href="/api/export?format=csv" class="btn btn-secondary btn-sm" style="text-decoration:none;">
                ${icons.download} <span data-msg="backup.csv"></span>
              </a>
              <button type="button" id="import-select" class="btn btn-secondary btn-sm" data-msg="backup.restore"></button>
              <input type="file" id="import-json-file" accept=".json,application/json" hidden />
            </div>
            <div class="restore-box">
              <a id="rollback-link" href="/api/export?format=rollback" hidden data-msg="backup.rollback"></a>
              <p id="import-msg" role="status" aria-live="polite"></p>
              <progress id="import-progress" data-msg-aria-label="backup.progress" hidden></progress>
              <div id="import-preview"></div>
              <div class="restore-actions">
                <button type="button" class="btn btn-secondary" id="import-cancel" hidden data-msg="backup.cancel"></button>
                <button type="button" class="btn btn-primary" id="import-retry" hidden data-msg="backup.retry"></button>
                <button type="button" class="btn btn-danger" id="import-apply" hidden data-msg="backup.apply"></button>
              </div>
            </div>
          </div>

          <!-- 修改登录密码 -->
          <form id="pwd-form" style="padding-bottom:16px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:10px;">
            <div style="font-size:13px;font-weight:600;" data-msg="settings.password"></div>
            <div class="form-grid">
              <input type="password" class="input input-sm" name="currentPassword" required data-msg-aria-label="settings.currentPassword" data-msg-placeholder="settings.currentPassword" autocomplete="current-password" />
              <input type="password" class="input input-sm" name="newPassword" required minlength="8" data-msg-aria-label="settings.newPassword" data-msg-placeholder="settings.newPassword" autocomplete="new-password" />
            </div>
            <div id="pwd-msg"></div>
            <div>
              <button type="submit" class="btn btn-secondary btn-sm" data-msg="settings.updatePassword"></button>
            </div>
          </form>

          <!-- 快捷键提示 & 退出登录 -->
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
            <span class="text-subtle" style="font-size:11.5px;">
              <code>Ctrl K</code> <span data-msg="settings.search"></span> · <code>1–9</code> <span data-msg="settings.pages"></span> · <code>M</code> <span data-msg="settings.mask"></span> · <code>/</code> <span data-msg="settings.focus"></span> · <code>Esc</code> <span data-msg="settings.close"></span>
            </span>
            <button type="button" class="btn btn-danger-ghost btn-sm" id="btn-logout" style="color:var(--loss);" data-msg="settings.logout"></button>
          </div>
        </div>
      </div>
    </div>
  `;

  bindModalDismiss(bindRestore(modalRoot, ledger, service.address));

  applyMessages(modalRoot);
  renderInstallOption();
  const themeButtons = modalRoot.querySelectorAll("[data-set-theme]");
  function syncThemeButtons() {
    for (const button of themeButtons) {
      const selected = button.dataset.setTheme === state.themePreference;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
  }
  syncThemeButtons();
  themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      setThemePreference(btn.dataset.setTheme);
      syncThemeButtons();
    });
  });

  modalRoot.querySelectorAll("[data-set-mode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const m = btn.getAttribute("data-set-mode");
      await appActions.toggleValuationMode(m);
      closeModal();
    });
  });

  bindSafeSubmit(
    document.getElementById("settings-budget-form"),
    async (e) => {
      const fd = new FormData(e.target);
      try {
        await apiFetch("/api/settings", {
          method: "PATCH",
          body: { budget_month: state.dashboard.today.slice(0,7), monthly_budget_yuan: fd.get("monthly_budget_yuan") },
        });
        setModalDirty(false);
        showToast(t("settings.budgetSaved"));
        await appActions.refreshDashboard();
      } catch (err) {
        showToast(err.message, true);
      }
    },
    () => t("settings.saving")
  );

  bindSafeSubmit(
    document.getElementById("pwd-form"),
    async (e) => {
      const fd = new FormData(e.target);
      const msgEl = document.getElementById("pwd-msg");
      msgEl.innerHTML = "";
      try {
        await apiFetch("/api/settings", {
          method: "PATCH",
          body: {
            currentPassword: fd.get("currentPassword"),
            newPassword: fd.get("newPassword"),
          },
        });
        e.target.reset();
        setModalDirty(false);
        showToast(t("settings.passwordSaved"));
      } catch (err) {
        msgEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
      }
    },
    () => t("settings.updating")
  );

  document.getElementById("btn-logout").addEventListener("click", async () => {
    await apiFetch("/api/auth/logout", { method: "POST" });
    closeModal(true);
    state.authenticated = false;
    state.dashboard = null;
    appActions.render();
  });
}
