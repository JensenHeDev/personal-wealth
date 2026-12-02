import { apiFetch } from "../api.js";
import {
  CREDIT_CATEGORY_LABELS,
  FUND_CATEGORY_LABELS,
  centsToInputYuan,
  escapeHtml,
  formatMoney,
  pnlClass,
} from "../format.js";
import { icons } from "../icons.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeClick, bindSafeSubmit, closeModal, confirmDialog, modalRoot, setModalDirty, showToast } from "../ui.js";

export function openCustomSnapshotModal() {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel">
        <div class="modal-header">
          <h3 class="modal-title">归档指定日期快照</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="snap-form" style="display:flex;flex-direction:column;gap:14px;">
          <div class="form-field">
            <label class="form-label">快照日期</label>
            <input type="date" class="input num" name="snapshot_date" required value="${escapeHtml(
              state.dashboard.today
            )}" />
            <span class="form-hint">将以当前各账户余额、负债与囤货口径保存至所选日期（若该日已有记录则覆盖更新）。</span>
          </div>
          <div class="form-field">
            <label class="form-label">快照备注（可选）</label>
            <input class="input" name="note" placeholder="如：发薪日、月度盘点" />
          </div>
          <div id="modal-err"></div>
          <div class="modal-footer" style="margin-top:4px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存快照</button>
          </div>
        </form>
      </div>
    </div>
  `;

  bindModalDismiss();
  bindSafeSubmit(document.getElementById("snap-form"), async (e) => {
    const fd = new FormData(e.target);
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";
    try {
      await apiFetch("/api/snapshots", {
        method: "POST",
        body: {
          snapshot_date: fd.get("snapshot_date"),
          note: fd.get("note"),
        },
      });
      closeModal();
      showToast("资产快照已保存");
      await appActions.refreshDashboard();
    } catch (err) {
      errEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
    }
  });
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
              囤货口径：${modeLabel}${snap.note ? ` · ${escapeHtml(snap.note)}` : ""}
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>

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
            )}" style="font-size:17px;font-weight:650;margin-top:4px;">${formatMoney(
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
                              ? `<div class="${pnlClass(f.daily_pnl_cents)}" style="font-size:11px;">当日 ${formatMoney(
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
                          ${formatMoney(d.current_debt_cents, { masked })}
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

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel">
        <div class="modal-header">
          <h3 class="modal-title">设置、备份与隐私安全</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:20px;">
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
          <form id="settings-budget-form" style="padding-bottom:16px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:13px;font-weight:600;">月度消费预算上限（元，填 0 关闭提醒）</div>
            <div style="display:flex;gap:8px;align-items:center;">
              <input class="input input-sm num" name="monthly_budget_yuan" value="${
                metrics.monthlyBudgetCents > 0
                  ? centsToInputYuan(metrics.monthlyBudgetCents)
                  : "0"
              }" placeholder="如 4000" style="max-width:200px;" />
              <button type="submit" class="btn btn-secondary btn-sm">保存预算</button>
            </div>
          </form>

          <!-- 数据导出与恢复备份 -->
          <div style="padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div style="font-size:13px;font-weight:600;margin-bottom:4px;">个人数据导出与一键恢复</div>
            <p class="text-muted" style="margin:0 0 10px;font-size:12px;">
              定期下载 JSON 或 CSV 备份；迁移设备或回滚时可直接导入 JSON 备份覆写恢复当前账号全部数据。
            </p>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              <a href="/api/export?format=json" class="btn btn-secondary btn-sm" style="text-decoration:none;">
                ${icons.download} 导出全量 JSON 备份
              </a>
              <a href="/api/export?format=csv" class="btn btn-secondary btn-sm" style="text-decoration:none;">
                ${icons.download} 导出 Excel 友好 CSV
              </a>
              <label class="btn btn-secondary btn-sm" style="cursor:pointer;margin:0;">
                <span>导入 JSON 恢复</span>
                <input type="file" id="import-json-file" accept=".json,application/json" style="display:none;" />
              </label>
            </div>
            <div id="import-msg" style="margin-top:8px;"></div>
          </div>

          <!-- 修改登录密码 -->
          <form id="pwd-form" style="padding-bottom:16px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:10px;">
            <div style="font-size:13px;font-weight:600;">修改密码（当前账号：${escapeHtml(
              user.username
            )}）</div>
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
              快捷键：<code>1–5</code> 切页 · <code>M</code> 防窥打码 · <code>/</code> 聚焦搜索 · <code>Esc</code> 关弹窗
            </span>
            <button type="button" class="btn btn-danger-ghost btn-sm" id="btn-logout" style="color:var(--loss);">退出登录</button>
          </div>
        </div>
      </div>
    </div>
  `;

  bindModalDismiss();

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
          body: { monthly_budget_yuan: fd.get("monthly_budget_yuan") },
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

  const importInput = document.getElementById("import-json-file");
  if (importInput) {
    importInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const msgEl = document.getElementById("import-msg");
      msgEl.innerHTML = "";
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed.fundAccounts) || !Array.isArray(parsed.creditAccounts)) {
          throw new Error("备份文件格式不匹配：请确认选择的是本系统导出的 JSON 文件");
        }
        const ok = await confirmDialog({
          title: `从「${file.name}」恢复全量数据？`,
          message: "当前账号下的资金账户、负债、消费、羊毛、囤货与历史快照将被该备份内容完整覆盖。",
          confirmText: "确认覆盖恢复",
          danger: true,
        });
        if (!ok) {
          importInput.value = "";
          return;
        }
        const res = await apiFetch("/api/import", {
          method: "POST",
          body: parsed,
        });
        setModalDirty(false);
        closeModal();
        showToast(
          `数据已恢复（资金 ${res.restored.fundAccounts} · 快照 ${res.restored.snapshots} · 囤货 ${res.restored.stockpileItems}）`
        );
        await appActions.refreshDashboard();
      } catch (err) {
        msgEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
      } finally {
        importInput.value = "";
      }
    });
  }

  document.getElementById("btn-logout").addEventListener("click", async () => {
    await apiFetch("/api/auth/logout", { method: "POST" });
    closeModal();
    state.authenticated = false;
    state.dashboard = null;
    appActions.render();
  });
}
