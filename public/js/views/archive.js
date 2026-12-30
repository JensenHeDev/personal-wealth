import { chartChange, chartOutflow } from "../chart.js";
import { apiFetch } from "../api.js";
import { fetchPage } from "../pages.js";
import { mountAssetFlowGraph } from "../effects.js";
import { escapeHtml, formatMoney, pnlClass } from "../format.js";
import { icons } from "../icons.js";
import { openCustomSnapshotModal, openSnapshotDetailModal, snapshotOrigin } from "../modals/system.js";
import { appActions, setEffectCleanup, state } from "../state.js";
import { confirmDialog, showToast, renderPaginationHtml, bindPaginationEvents } from "../ui.js";

export function renderFlow(container) {
  const { metrics } = state.dashboard;
  const masked = state.masked;
  container.innerHTML = `
    <section class="card flow-card">
      <div class="card-header">
        <div>
          <h2 class="card-title">资产结构与资金流向</h2>
          <p class="card-subtitle">投资、现金和囤货汇总后扣除负债。消费单独列示。</p>
          <p class="card-subtitle" id="flow-help">实线表示有余额或支出。可拖动节点，或聚焦后用方向键移动，Home 复位。</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-flow">
          重置布局
        </button>
      </div>
      <div class="flow-stage" id="asset-flow-stage">
        <svg class="flow-svg" aria-hidden="true"></svg>

        <div class="flow-node" data-node-id="invest">
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-sky">投资账户</span>
            <button type="button" class="flow-node-link" data-goto="accounts" title="前往资金与负债">→</button>
          </div>
          <div class="flow-node-val num">${formatMoney(
            metrics.stockBalanceCents + metrics.fundBalanceCents,
            { masked }
          )}</div>
          <div class="flow-node-meta num">今日盈亏 ${chartChange(metrics.dailyInvestmentPnlCents, masked)}</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node" data-node-id="cash">
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-sky">流动现金</span>
            <button type="button" class="flow-node-link" data-goto="accounts" title="前往资金与负债">→</button>
          </div>
          <div class="flow-node-val num">${formatMoney(metrics.cashBalanceCents, {
            masked,
          })}</div>
          <div class="flow-node-meta">储蓄卡 · 微信 · 余额宝</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node" data-node-id="stockpile">
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-gain">囤货资产</span>
            <button type="button" class="flow-node-link" data-goto="stockpile" title="前往囤货估值">→</button>
          </div>
          <div class="flow-node-val num">${formatMoney(
            metrics.stockpileActiveValueCents,
            { masked }
          )}</div>
          <div class="flow-node-meta num">浮盈亏 ${chartChange(metrics.stockpileUnrealizedPnlCents, masked)}</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node flow-node-hub" data-node-id="hub">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-hub">当前净资产枢纽</span>
          </div>
          <div class="flow-node-val flow-node-val-lg num ${
            !masked && metrics.netWorthCents < 0 ? "text-loss" : ""
          }">${formatMoney(metrics.netWorthCents, { masked })}</div>
          <div class="flow-node-meta num">总正资产 ${formatMoney(
            metrics.totalFundsCents + metrics.stockpileActiveValueCents,
            { masked }
          )}</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node" data-node-id="debt">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-loss">信用负债</span>
            <button type="button" class="flow-node-link" data-goto="accounts" title="前往负债管理">→</button>
          </div>
          <div class="flow-node-val num">${chartOutflow(metrics.totalDebtCents, masked)}</div>
          <div class="flow-node-meta">从正资产中扣减</div>
        </div>

        <div class="flow-node" data-node-id="expense">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-loss">本月消费</span>
            <button type="button" class="flow-node-link" data-goto="expenses" title="前往每日消费">→</button>
          </div>
          <div class="flow-node-val num">${chartOutflow(metrics.expenseMonthTotalCents, masked)}</div>
          <div class="flow-node-meta num">羊毛落袋 ${chartChange(metrics.woolTotalRealizedPnlCents, masked)}</div>
        </div>
      </div>
    </section>

  `;
  const flowController = mountAssetFlowGraph(
    container.querySelector("#asset-flow-stage"),
    [
      {
        from: "invest",
        to: "hub",
        tone: "sky",
        active: metrics.stockBalanceCents + metrics.fundBalanceCents > 0,
      },
      {
        from: "cash",
        to: "hub",
        tone: "sky",
        active: metrics.cashBalanceCents > 0,
      },
      {
        from: "stockpile",
        to: "hub",
        tone: "gain",
        active: metrics.stockpileActiveValueCents > 0,
      },
      {
        from: "hub",
        to: "debt",
        tone: "loss",
        active: metrics.totalDebtCents > 0,
      },
      {
        from: "hub",
        to: "expense",
        tone: "loss",
        active: metrics.expenseMonthTotalCents > 0,
      },
    ]
  );
  setEffectCleanup("flowGraph", flowController.destroy);

  const resetFlowBtn = container.querySelector("#btn-reset-flow");
  if (resetFlowBtn) {
    resetFlowBtn.addEventListener("click", () => {
      flowController.resetLayout();
    });
  }

  container.querySelectorAll("[data-goto]").forEach(btn => {
    btn.onclick = () => appActions.navigate(btn.dataset.goto);
  });
}

export function renderArchive(container) {
  const { months:snapshotMonths, count, archive } = state.dashboard;
  const types = {auto:"自动归档",manual:"手动归档",checkin:"盘点"};
  const statuses = {saved:"已保存",failed:"失败",deleted:"已删除"};
  container.innerHTML = `
    <div class="archive-caption"><span>查看过去的资产、负债与估值口径</span>
      <button class="btn btn-secondary" id="btn-custom-snapshot">${icons.plus} 补录快照</button></div>
    ${archive.missing || archive.recent.length ? `<section class="card archive-health">
      ${archive.failed ? `<div role="alert">今日归档失败。${archive.todaySaved ? "此前保存的快照已保留。" : ""}${archive.recent[0]?.method==="checkin" ?
        "请重新核对盘点。" : "可按当前余额再试。"} <button class="btn btn-secondary" id="retry-snapshot">${archive.recent[0]?.method==="checkin" ? "重新盘点" : "重试今日归档"}</button></div>` : ""}
      ${archive.missing ? `<details open><summary>截至昨日缺少 ${archive.missing} 天快照</summary>
        <p>仅列最近 8 段。历史余额无法推算，有当日凭据时可补录。</p>
        <div class="archive-gaps">${archive.gaps.map(g=>`<button type="button" class="text-action" data-gap="${g.to}">
          ${g.from}${g.from===g.to ? "" : " 至 "+g.to} · 补录</button>`).join("")}</div></details>` : ""}
      ${archive.recent.length ? `<details><summary>最近归档记录 · ${archive.recent[0].archive_date} ${statuses[archive.recent[0].status]}</summary>
      ${archive.recent.map(r=>`<p>${r.archive_date} · ${types[r.method]}${statuses[r.status]} · ${r.attempts} 次操作 · ${escapeHtml(r.updated_at)}</p>`).join("")}</details>` : ""}
    </section>` : ""}
    <!-- 每日快照历史明细表 -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">每日资产快照记录</h2>
          <p class="card-subtitle">表中为归档原值，明细可对照最新收支。北京时间 23:50 服务在线时尝试归档，已有快照会保留。</p>
        </div>
        ${
          count > 0
            ? `<div class="header-controls">
                <div class="segmented segmented-sm" role="group" aria-label="快照筛选范围">
                  <button type="button" class="segmented-btn ${
                    state.snapshotRange === "7" ? "active" : ""
                  }" data-snapshot-range="7">近 7 天</button>
                  <button type="button" class="segmented-btn ${
                    state.snapshotRange === "30" ? "active" : ""
                  }" data-snapshot-range="30">近 30 天</button>
                  <button type="button" class="segmented-btn ${
                    state.snapshotRange === "all" ? "active" : ""
                  }" data-snapshot-range="all">全部</button>
                </div>
                ${
                  snapshotMonths.length > 0
                    ? `<select id="snapshot-month-select" class="input select-sm" aria-label="按月筛选快照">
                        <option value="">按月筛选…</option>
                        ${snapshotMonths
                          .map(
                            (m) =>
                              `<option value="${escapeHtml(m)}" ${
                                state.snapshotRange === "month" && state.snapshotMonth === m
                                  ? "selected"
                                  : ""
                              }>${escapeHtml(m)}</option>`
                          )
                          .join("")}
                      </select>`
                    : ""
                }
              </div>`
            : ""
        }
      </div>
      <div class="archive-results"></div>
    </section>
  `;
  for (const btn of container.querySelectorAll("[data-gap]")) btn.onclick = () => openCustomSnapshotModal(btn.dataset.gap);
  const retry = container.querySelector("#retry-snapshot");
  if (retry) retry.onclick = () => document.getElementById(archive.recent[0]?.method==="checkin" ?
    "btn-quick-checkin" : "btn-save-snapshot")?.click();
  container.querySelector("#btn-custom-snapshot").onclick = () => openCustomSnapshotModal();
  const select = container.querySelector("#snapshot-month-select");
  function syncFilters() {
    if (select) select.value = state.snapshotRange === "month" ? state.snapshotMonth : "";
    for (const btn of container.querySelectorAll("[data-snapshot-range]")) {
      const active = state.snapshotRange === btn.dataset.snapshotRange;
      btn.classList.toggle("active",active);
      btn.setAttribute("aria-pressed",String(active));
    }
  }
  const results = container.querySelector(".archive-results");
  let request = 0;
  async function update(changes) {
    const id = ++request;
    results.setAttribute("aria-busy","true");
    try {
      if (!await fetchPage("history",{snapshotPage:1,...changes})) return;
      // Another device may have changed which months or gaps are available.
      if (count !== state.dashboard.count || JSON.stringify(archive) !== JSON.stringify(state.dashboard.archive)) {
        renderArchive(container);
      } else {
        syncFilters();
        renderArchiveResults(results,update);
      }
      if (changes.snapshotPage) {
        const summary = container.querySelector(".snapshot-summary-bar");
        summary?.focus({preventScroll:true});
        summary?.scrollIntoView({block:"start"});
      }
    } catch (err) {
      syncFilters();
      showToast(err.message,true);
    } finally {
      if (id === request) results.removeAttribute("aria-busy");
    }
  }
  for (const btn of container.querySelectorAll("[data-snapshot-range]"))
    btn.onclick = () => update({snapshotRange:btn.dataset.snapshotRange,snapshotMonth:""});
  if (select) select.onchange = () => update({snapshotMonth:select.value,snapshotRange:select.value ? "month" : "7"});
  syncFilters();
  renderArchiveResults(results,update);
}

function renderArchiveResults(container,update) {
  const { snapshots:filteredSnapshots, today, page, count, delta:rangeDeltaCents } = state.dashboard;
  const masked = state.masked;
  const totalFilteredSnapshots = page.total;
  const snapshotRangeLabel = ({"7":"近 7 天","30":"近 30 天",month:state.snapshotMonth+" 月度"})[state.snapshotRange] || "全部记录";
  const annotation = s => `<small class="archive-source">${snapshotOrigin(s)}${s.revision ? " · 已更新" : ""}${s.changes.length ? " · 流水已修订" : ""}</small>`;
  container.innerHTML = `
      ${
        count === 0
          ? `<div class="empty-box">暂无快照记录。点击右上角「记录今日快照」生成你的第一条资产基准线。</div>`
          : `<div class="snapshot-summary-bar" role="status" tabindex="-1">
              <span class="text-muted">当前视图：<strong style="color:var(--ink);">${escapeHtml(
                snapshotRangeLabel
              )}</strong> · 共 <span class="num">${totalFilteredSnapshots}</span> 条（总计 <span class="num">${
                count
              }</span> 条）</span>
              ${
                rangeDeltaCents !== null
                  ? `<span class="num text-muted">区间净值变化：<strong class="${pnlClass(
                      rangeDeltaCents
                    )}">${formatMoney(rangeDeltaCents, {
                      masked,
                      showSign: true,
                    })}</strong></span>`
                  : ""
              }
            </div>
            ${!page.total ? '<div class="empty-box">此区间没有快照，可切换月份或查看全部。</div>' : ""}
            <div class="table-wrap scroll-box desktop-table-only">
              <table class="clean-table table-compact">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th class="right">当日净资产</th>
                    <th class="right">较前次变化</th>
                    <th class="right">资金总额</th>
                    <th class="right">负债总额</th>
                    <th class="right">囤货总额(口径)</th>
                    <th class="right">当日投资盈亏</th>
                    <th class="right">当日消费</th>
                    <th class="right">当日羊毛结余</th>
                    <th class="right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredSnapshots
                    .map(
                      (s) => `
                    <tr>
                      <td class="num" style="font-weight:500;color:var(--ink);">
                        <div>
                          ${escapeHtml(s.snapshot_date)}${annotation(s)}
                          ${
                            s.snapshot_date === today
                              ? `<span class="pill pill-neutral" style="margin-left:6px;padding:1px 7px;font-size:11px;">今日</span>`
                              : ""
                          }
                        </div>
                        ${
                          s.note && !masked
                            ? `<div class="text-subtle" style="font-size:11px;font-weight:400;margin-top:2px;">${escapeHtml(
                                s.note
                              )}</div>`
                            : ""
                        }
                      </td>
                      <td class="right num" style="font-weight:600;color:var(--ink);">
                        ${formatMoney(s.net_worth_cents, { masked })}
                      </td>
                      <td class="right num ${pnlClass(s.net_worth_change_cents)}">
                        ${
                          s.net_worth_change_cents !== null
                            ? `${formatMoney(s.net_worth_change_cents, {
                                masked,
                                showSign: true,
                              })}${
                                s.prev_snapshot_date
                                  ? `<div class="text-subtle" style="font-size:11px;">较 ${escapeHtml(
                                      s.prev_snapshot_date.slice(5)
                                    )}</div>`
                                  : ""
                              }`
                            : `<span class="text-subtle">—</span>`
                        }
                      </td>
                      <td class="right num">${formatMoney(s.total_funds_cents, { masked })}</td>
                      <td class="right num ${
                        s.total_debt_cents > 0 ? "text-loss" : ""
                      }">${formatMoney(s.total_debt_cents, { masked })}</td>
                      <td class="right num">
                        ${formatMoney(s.stockpile_value_cents, { masked })}
                        <div class="text-subtle" style="font-size:11px;">${
                          s.stockpile_mode_used === "market" ? "当前估值" : "成本价"
                        }</div>
                      </td>
                      <td class="right num ${pnlClass(s.daily_investment_pnl_cents)}">
                        ${s.origin==="backfill" ? "未知" : formatMoney(s.daily_investment_pnl_cents, { masked, showSign: true })}
                      </td>
                      <td class="right num ${
                        Number(s.daily_expense_cents || 0) > 0 ? "text-loss" : ""
                      }">
                        ${
                          formatMoney(-s.daily_expense_cents,{masked,showSign:true})
                        }
                      </td>
                      <td class="right num ${pnlClass(s.wool_daily_balance_cents)}">
                        ${formatMoney(s.wool_daily_balance_cents, { masked, showSign: true })}
                      </td>
                      <td class="right" style="white-space:nowrap;">
                        <button type="button" class="btn btn-secondary btn-sm" data-view-snapshot="${
                          s.id
                        }" title="查看当日资产切片明细" style="margin-right:4px;">明细</button>
                        <button type="button" class="btn btn-danger-ghost btn-sm" data-del-snapshot="${
                          s.id
                        }" aria-label="删除该日快照" title="删除该日快照">${icons.trash}</button>
                      </td>
                    </tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            </div>
            <div class="mobile-card-list">
              ${filteredSnapshots
                .map(
                  (s) => `
                <div class="mobile-record-card">
                  <div class="mobile-record-top">
                    <div class="mobile-record-title-wrap">
                      <span class="num mobile-record-title">${escapeHtml(s.snapshot_date)}${annotation(s)}</span>
                      ${
                        s.snapshot_date === today
                          ? `<span class="pill pill-neutral" style="padding:1px 6px;font-size:10.5px;">今日</span>`
                          : ""
                      }
                      ${
                        s.note && !masked
                          ? `<span class="text-subtle" style="font-size:11px;">${escapeHtml(s.note)}</span>`
                          : ""
                      }
                    </div>
                    <div class="mobile-record-amt-wrap">
                      <div class="num mobile-record-amt">${formatMoney(s.net_worth_cents, { masked })}</div>
                      ${
                        s.net_worth_change_cents !== null
                          ? `<div class="num ${pnlClass(s.net_worth_change_cents)}" style="font-size:11.5px;">${formatMoney(
                              s.net_worth_change_cents,
                              { masked, showSign: true }
                            )}</div>`
                          : ""
                      }
                    </div>
                  </div>
                  <div class="mobile-record-meta num">
                    ${s.prev_snapshot_date ? `<span>较 ${s.prev_snapshot_date}</span>` : ""}
                    <span>资金 ${formatMoney(s.total_funds_cents, { masked })}</span>
                    <span class="${s.total_debt_cents > 0 ? "text-loss" : ""}">负债 ${formatMoney(
                      s.total_debt_cents,
                      { masked }
                    )}</span>
                    <span>囤货 ${formatMoney(s.stockpile_value_cents, { masked })}</span>
                  </div>
                  <div class="mobile-record-foot">
                    <div class="mobile-record-sub num">
                      <span>盈亏 <strong class="${pnlClass(s.daily_investment_pnl_cents)}">${s.origin==="backfill" ? "未知" : formatMoney(
                        s.daily_investment_pnl_cents,
                        { masked, showSign: true }
                      )}</strong></span>
                      ${
                        s.daily_expense_cents ? `<span>消费 <strong>${formatMoney(-s.daily_expense_cents,{masked,showSign:true})}</strong></span>` : ""
                      }
                    </div>
                    <div class="mobile-record-actions">
                      <button type="button" class="btn btn-secondary btn-sm" data-view-snapshot="${s.id}">明细</button>
                      <button type="button" class="btn btn-danger-ghost btn-sm" data-del-snapshot="${s.id}" aria-label="删除该日快照" title="删除该日快照">${icons.trash}</button>
                    </div>
                  </div>
                </div>`
                )
                .join("")}
            </div>
            ${renderPaginationHtml(page,"snap")}`
      }
  `;
  bindPaginationEvents(container,"snap",page,snapshotPage=>update({snapshotPage}));

  container.querySelectorAll("[data-view-snapshot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const snap = await apiFetch("/api/snapshots?id=" + Number(btn.dataset.viewSnapshot));
        if (state.activeTab === "history" && btn.isConnected) openSnapshotDetailModal(snap);
      } catch (err) { showToast(err.message, true); }
    });
  });

  container.querySelectorAll("[data-del-snapshot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-snapshot");
      const ok = await confirmDialog({
        title: "删除该日期的资产快照？",
        message: "删除将同时移除该日首次原值，下一条快照会重新计算差额。",
        confirmText: "确认删除",
      });
      if (!ok) return;
      try {
        await apiFetch(`/api/snapshots?id=${id}`, { method: "DELETE" });
        showToast("快照已删除");
        await appActions.refreshPage("history");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}
