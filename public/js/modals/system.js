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
import { serviceInfo } from "../ledger-host.js";
import { appActions, setThemePreference, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, closeModal, modalRoot, setModalDirty, showToast } from "../ui.js";

export const snapshotOrigin = s => ({
  checkin:"真实盘点",copy:"当前值复制",backfill:"事后补录",unknown:"来源未知",
})[s.origin] || "来源未知";

export function openCustomSnapshotModal(day=state.dashboard.today) {
  const today=state.dashboard.today, batch_id=newBusinessId();
  const inputs = [["funds","资金合计（含溢缴款）"],["debt","负债合计"],["cost","库存成本"],["market","库存估值"]];
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel plan-sheet">
    <div class="modal-header"><h3 class="modal-title">补录资产快照</h3>
      <button type="button" class="tool" id="modal-close" aria-label="关闭对话框">${icons.close}</button></div>
    <form id="snap-form" class="plan-form">
      <label class="form-field">快照日期<input type="date" class="input num" name="snapshot_date" required max="${today}" value="${escapeHtml(day)}"></label>
      <label class="form-field">数据来源<select class="select" name="origin">
        <option value="backfill">事后补录 · 按历史凭据填写</option><option value="copy">当前值复制 · 使用目前余额</option>
      </select></label>
      <div id="backfill-fields">
        <div class="archive-fields">${inputs.map(([key,title])=>`<label class="form-field">${title}（元）
          <input class="input num" name="${key}_yuan" inputmode="decimal" required placeholder="0.00"></label>`).join("")}</div>
        <label class="form-field">当时的库存口径<select name="mode" class="select"><option value="cost">成本价</option><option value="market">当前估值</option></select></label>
      </div>
      <p class="plan-help" id="snap-explain" aria-live="polite"></p>
      <label class="form-field">备注（选填）<input name="note" class="input" placeholder="如月末对账单"></label>
      <div class="plan-error" role="alert" id="modal-err" tabindex="-1"></div>
      <div class="modal-footer"><button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
        <button class="btn btn-primary" type="submit">保存快照</button></div>
    </form></section></div>`;
  bindModalDismiss();
  const form = document.getElementById("snap-form"), fields = form.elements;
  const sync = () => {
    const copy = fields.origin.value === "copy";
    form.querySelector("#backfill-fields").hidden = copy;
    for (const input of form.querySelectorAll("#backfill-fields input, #backfill-fields select")) input.disabled = copy;
    form.querySelector("#snap-explain").textContent = (copy ?
      "复制现在的账户与库存，无法还原当时余额。历史页会标为当前值复制。" :
      "只记录当时的汇总金额。无库存填 0。金额无法核实时，请暂不补录。不会推算账户或投资盈亏。") +
      "同日保存会更新快照并保留首次原值，不改变账户余额。";
  };
  fields.origin.onchange = sync;
  sync();
  bindSafeSubmit(form, async () => {
    const error = form.querySelector("#modal-err");
    const body = {...Object.fromEntries(new FormData(form)),batch_id,posted_on:today};
    try {
      await apiFetch("/api/snapshots",{method:"POST",body});
      closeModal(true);
      showToast("资产快照已保存");
      Object.assign(state,{snapshotRange:"month",snapshotMonth:body.snapshot_date.slice(0,7),snapshotPage:1});
      await appActions.refreshPage("history");
    } catch (err) { error.textContent=err.message; error.focus(); }
  });
}

function revisionSummary(snap,masked) {
  const money = amount => amount == null ? "未知" : formatMoney(amount,{masked});
  const first = snap.first_json && JSON.parse(snap.first_json);
  const original = first && JSON.parse(first.detail_json || "{}");
  const flows = [["expense","消费","daily_expense_cents"],["income","收入","daily_income_cents"],["wool","权益净额","wool_daily_balance_cents"]];
  return `<section class="archive-summary">
    <strong>${snapshotOrigin(snap)} · ${snap.changes.length ? "流水汇总已修订" : "归档与最新汇总"}</strong>
    <p>${snap.origin==="copy" ? "资产取自保存时的当前余额。" : snap.origin==="unknown" ? "旧记录无法确认来源。" : ""}补记、退款和撤销只更新流水汇总，资产原值保留。</p>
    <div class="archive-values"><span>项目</span><span>归档时</span><span>最新</span>
      ${flows.map(([k,label,field])=>`<span>${label}${snap.changes.includes(k) ? " · 已修订" : ""}</span>
        <span class="num">${money(snap[field])}</span><b class="num">${money(snap.latest[k+"_cents"])}</b>`).join("")}</div>
    ${first ? `<details><summary>更新过 ${snap.revision} 次 · 查看首次原值</summary>
      <p>${escapeHtml(first.updated_at)} · ${snapshotOrigin(first)}${!masked && first.note ? " · "+escapeHtml(first.note) : ""}</p>
      <p>首次净资产 ${money(first.net_worth_cents)} · 资金 ${money(first.total_funds_cents)} · 负债 ${money(first.total_debt_cents)} · 库存 ${money(first.stockpile_value_cents)}</p>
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
  const modeLabel = snap.stockpile_mode_used === "market" ? "当前估值" : "成本价";

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel wide">
        <div class="modal-header">
          <div>
            <h3 class="modal-title num">${escapeHtml(snap.snapshot_date)} · 当日资产时光机</h3>
            <div class="text-subtle" style="font-size:12px;margin-top:2px;">
              囤货口径：${modeLabel}${snap.note && !masked ? ` · ${escapeHtml(snap.note)}` : ""}
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close" aria-label="关闭对话框">${icons.close}</button>
        </div>

        ${revisionSummary(snap,masked)}
        <div class="grid-4" style="margin-bottom:18px;">
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">当日净资产</div>
            <div class="num" style="font-size:17px;font-weight:650;margin-top:4px;">${formatMoney(
              snap.net_worth_cents,
              { masked }
            )}</div>
          </div>
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">资金总额</div>
            <div class="num" style="font-size:17px;font-weight:650;margin-top:4px;">${formatMoney(
              snap.total_funds_cents,
              { masked }
            )}</div>
          </div>
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">负债总额</div>
            <div class="num ${
              snap.total_debt_cents > 0 ? "text-loss" : ""
            }" style="font-size:17px;font-weight:650;margin-top:4px;">${formatMoney(
    snap.total_debt_cents,
    { masked }
  )}</div>
          </div>
          <div class="card card-compact" style="padding:12px 14px;">
            <div class="text-subtle" style="font-size:11.5px;">当日投资盈亏</div>
            <div class="num ${pnlClass(
              snap.daily_investment_pnl_cents
            )}" style="font-size:17px;font-weight:650;margin-top:4px;">${snap.origin==="backfill" ? "未知" : formatMoney(
    snap.daily_investment_pnl_cents,
    { masked, showSign: true }
  )}</div>
          </div>
        </div>

        ${
          funds.length === 0 && debts.length === 0
            ? `<div class="empty-box" style="padding:20px;">该历史快照仅保留了当日汇总指标，未记录逐账户切片明细。</div>`
            : `<div class="grid-2" style="align-items:start;">
                <div>
                  <div style="font-size:12.5px;font-weight:600;color:var(--ink-secondary);margin-bottom:8px;">资金与理财切片 (${funds.length})</div>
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
                              ? `<div class="${pnlClass(f.daily_pnl_cents)}" style="font-size:11px;">${f.pnl_pending ? "收益待核对" : "当日 "+formatMoney(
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
                  <div style="font-size:12.5px;font-weight:600;color:var(--ink-secondary);margin-bottom:8px;">信用与负债切片 (${debts.length})</div>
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
                          ${d.surplus_cents ? "溢缴 "+formatMoney(d.surplus_cents,{masked}) : formatMoney(d.current_debt_cents, { masked })}
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>
                </div>
              </div>`
        }

        <div class="modal-footer">
          <button type="button" class="btn btn-primary" id="modal-cancel">关闭</button>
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
  const ledger = state.masked ? "当前账本" : user.username;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel ledger-settings">
        <div class="modal-header">
          <h3 class="modal-title">设置、备份与隐私安全</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close" aria-label="关闭对话框">${icons.close}</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:20px;">
          <section class="ledger-service" aria-label="当前服务与账本">
            <strong>${service.label} · <bdi>${escapeHtml(service.address)}</bdi></strong>
            <span>${state.masked ? "账本名称已隐藏" : "当前账本 · <bdi>" + escapeHtml(ledger) + "</bdi>"}</span>
            ${service.insecure ? '<span class="service-warning">连接未加密，请先确认服务地址。</span>' : ""}
            <span>切换服务不会迁移或合并账本。未提交的草稿只留在原设备和服务下。</span>
          </section>
          <div style="padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div style="font-size:13px;font-weight:600;margin-bottom:6px;">外观模式</div>
            <div class="segmented full" role="group" aria-label="外观模式选择">
              <button type="button" class="segmented-btn" data-set-theme="system">跟随系统</button>
              <button type="button" class="segmented-btn" data-set-theme="light">浅色</button>
              <button type="button" class="segmented-btn" data-set-theme="dark">深色</button>
            </div>
          </div>

          <div id="pwa-install" hidden></div>
          <div id="device-reminder" class="device-block" hidden>
            <button type="button" class="btn btn-secondary btn-sm" id="send-reminder">发送一次系统提醒</button>
            <p>立即发送，不含金额或账号。点开后可手动记账。</p>
            <p id="reminder-result" role="status"></p>
          </div>
          <!-- 估值口径 -->
          <div style="padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div style="font-size:13px;font-weight:600;margin-bottom:6px;">囤货计入净资产口径</div>
            <div class="segmented full">
              <button type="button" class="segmented-btn ${
                metrics.valuationMode === "cost" ? "active" : ""
              }" data-set-mode="cost">成本价口径（默认稳健）</button>
              <button type="button" class="segmented-btn ${
                metrics.valuationMode === "market" ? "active" : ""
              }" data-set-mode="market">当前估值口径</button>
            </div>
          </div>

          <!-- 月度消费预算 -->
          ${state.masked ? '<div class="text-muted">显示金额后可查看和修改月预算。</div>' : `
          <form id="settings-budget-form" style="padding-bottom:16px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:8px;">
            <label for="settings-budget" style="font-size:13px;font-weight:600;">${state.dashboard.today.slice(0,7)} 消费预算（元，填 0 关闭当月提醒）</label>
            <div style="display:flex;gap:8px;align-items:center;">
              <input class="input input-sm num" required id="settings-budget" name="monthly_budget_yuan" value="${
                metrics.monthlyBudgetCents > 0
                  ? centsToInputYuan(metrics.monthlyBudgetCents)
                  : "0"
              }" placeholder="如 4000" style="max-width:200px;" />
              <button type="submit" class="btn btn-secondary btn-sm">保存预算</button>
            </div>
          </form>`}

          <!-- 数据导出与恢复备份 -->
          <div class="ledger-backup" style="padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div style="font-size:13px;font-weight:600;margin-bottom:4px;">备份与恢复</div>
            <p>导出为明文，不含本机草稿。选取备份后会上传至当前服务预检，暂存 1 小时。确认差异后才会覆盖账本。</p>
            <div id="device-backup" class="device-block" hidden>
              <strong>系统文件选择器 · JSON 上限 5 MiB</strong>
              <div class="device-buttons">
                <button type="button" class="btn btn-secondary btn-sm" id="prepare-backup" hidden>准备系统备份</button>
                <button type="button" class="btn btn-primary btn-sm" id="save-backup" hidden>另存到设备</button>
                <button type="button" class="btn btn-ghost btn-sm" id="discard-backup" hidden>放弃副本</button>
                <button type="button" class="btn btn-secondary btn-sm" id="open-backup" hidden>从设备选取并预检</button>
              </div>
              <p id="device-result" role="status"></p>
            </div>
            <p>网页导入支持 48 MiB 以内的 JSON，去除排版后最多 32 MiB。</p>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              <a href="/api/export?format=json" class="btn btn-secondary btn-sm" style="text-decoration:none;">
                ${icons.download} 导出全量 JSON 备份
              </a>
              <a href="/api/export?format=csv" class="btn btn-secondary btn-sm" style="text-decoration:none;">
                ${icons.download} 导出 Excel 友好 CSV
              </a>
              <button type="button" id="import-select" class="btn btn-secondary btn-sm">导入 JSON 恢复</button>
              <input type="file" id="import-json-file" accept=".json,application/json" hidden />
            </div>
            <div class="restore-box">
              <a id="rollback-link" href="/api/export?format=rollback" hidden>下载上次恢复前的副本</a>
              <p id="import-msg" role="status" aria-live="polite"></p>
              <progress id="import-progress" aria-label="分块上传进度" hidden></progress>
              <div id="import-preview"></div>
              <div class="restore-actions">
                <button type="button" class="btn btn-secondary" id="import-cancel" hidden>取消导入</button>
                <button type="button" class="btn btn-primary" id="import-retry" hidden>重试上传</button>
                <button type="button" class="btn btn-danger" id="import-apply" hidden>覆盖恢复…</button>
              </div>
            </div>
          </div>

          <!-- 修改登录密码 -->
          <form id="pwd-form" style="padding-bottom:16px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:10px;">
            <div style="font-size:13px;font-weight:600;">修改密码</div>
            <div class="form-grid">
              <input type="password" class="input input-sm" name="currentPassword" required placeholder="原密码" autocomplete="current-password" />
              <input type="password" class="input input-sm" name="newPassword" required minlength="8" placeholder="新密码（至少8位）" autocomplete="new-password" />
            </div>
            <div id="pwd-msg"></div>
            <div>
              <button type="submit" class="btn btn-secondary btn-sm">更新密码</button>
            </div>
          </form>

          <!-- 快捷键提示 & 退出登录 -->
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
            <span class="text-subtle" style="font-size:11.5px;">
              <code>Ctrl K</code> 搜索账本 · <code>1–9</code> 切页 · <code>M</code> 防窥打码 · <code>/</code> 聚焦搜索 · <code>Esc</code> 关弹窗
            </span>
            <button type="button" class="btn btn-danger-ghost btn-sm" id="btn-logout" style="color:var(--loss);">退出登录</button>
          </div>
        </div>
      </div>
    </div>
  `;

  bindModalDismiss(bindRestore(modalRoot, ledger, service.address));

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
        showToast("月度预算已保存");
        await appActions.refreshDashboard();
      } catch (err) {
        showToast(err.message, true);
      }
    },
    "保存中…"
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
        showToast("登录密码已更新");
      } catch (err) {
        msgEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
      }
    },
    "正在更新…"
  );

  document.getElementById("btn-logout").addEventListener("click", async () => {
    await apiFetch("/api/auth/logout", { method: "POST" });
    closeModal(true);
    state.authenticated = false;
    state.dashboard = null;
    appActions.render();
  });
}
