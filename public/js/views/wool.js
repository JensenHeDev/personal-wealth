import { apiFetch } from "../api.js";
import { WOOL_STATUS_LABELS, WOOL_TYPE_LABELS, escapeHtml, formatMoney, pnlClass } from "../format.js";
import { icons } from "../icons.js";
import { openWoolModal } from "../modals/records.js";
import { appActions, state } from "../state.js";
import { bindImeSafeSearch, bindPaginationEvents, bindSafeClick, confirmDialog, paginateList, renderPaginationHtml, showToast } from "../ui.js";

export function renderWoolTab(container) {
  const { woolRecords, metrics, today } = state.dashboard;
  const masked = state.masked;
  const filterDate = state.woolFilterDate;
  const quickRange = state.woolQuickRange || (filterDate ? "date" : "all");
  const statusFilter = state.woolStatusFilter || "all";
  const searchQuery = (state.woolSearch || "").trim().toLowerCase();

  function woolCutoff(days) {
    const d = new Date(`${today}T12:00:00+08:00`);
    d.setDate(d.getDate() - (days - 1));
    return d.toISOString().slice(0, 10);
  }

  const filtered = woolRecords.filter((r) => {
    if (quickRange === "date" && filterDate && r.record_date !== filterDate) return false;
    if (quickRange === "today" && r.record_date !== today) return false;
    if (quickRange === "7d" && r.record_date < woolCutoff(7)) return false;
    if (quickRange === "30d" && r.record_date < woolCutoff(30)) return false;
    if (statusFilter === "pending" && r.status !== "pending") return false;
    if (statusFilter === "sold" && r.status !== "sold") return false;
    if (searchQuery) {
      const hay = `${r.item_name || ""} ${r.note || ""} ${WOOL_TYPE_LABELS[r.type] || r.type}`.toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  });

  const pageMeta = paginateList(filtered, state.woolPage, 10);
  state.woolPage = pageMeta.page;

  // 按类型统计已兑现盈亏 + 兑现转化率
  const typePnlMap = {};
  let soldCount = 0;
  let pendingCount = 0;
  for (const r of woolRecords) {
    if (r.status === "sold") {
      soldCount++;
      typePnlMap[r.type] = (typePnlMap[r.type] || 0) + Number(r.actual_pnl_cents || 0);
    } else if (r.status === "pending") {
      pendingCount++;
    }
  }
  const typeBreakdown = Object.entries(typePnlMap).sort((a, b) => b[1] - a[1]);
  const maxTypePnl = Math.max(...typeBreakdown.map(([, v]) => Math.abs(v)), 100);
  const convertPct =
    woolRecords.length > 0 ? Math.round((soldCount / woolRecords.length) * 100) : 0;

  // 计算所选日期（或今日）的当天结余
  const targetDay = filterDate || today;
  let daySettledBalanceCents = 0;
  let dayPendingFaceCents = 0;
  for (const r of woolRecords) {
    if (r.record_date === targetDay) {
      if (r.status === "sold" || r.status === "expired") {
        daySettledBalanceCents += Number(r.actual_pnl_cents);
      } else {
        dayPendingFaceCents += Number(r.face_value_cents);
      }
    }
  }

  container.innerHTML = `
    <div class="notice-banner">
      <span>口径说明：优惠券/立减金未兑现前仅记录「面值」，不当作现金；已兑现/已售出的钱已进入资金账户，此处「当日结余」仅作独立流量统计，<strong>不重复计入净资产</strong>。</span>
    </div>

    <section class="grid-3">
      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">${escapeHtml(
          targetDay
        )} 当天结余（已兑现盈亏）</div>
        <div class="metric-big num ${pnlClass(daySettledBalanceCents)}">
          ${formatMoney(daySettledBalanceCents, { masked, showSign: true })}
        </div>
        <div class="text-subtle num" style="font-size:11.5px;margin-top:4px;">
          该日待兑现面值 ${formatMoney(dayPendingFaceCents, { masked })}
        </div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">累计已实现羊毛总盈亏</div>
        <div class="metric-big num ${pnlClass(metrics.woolTotalRealizedPnlCents)}">
          ${formatMoney(metrics.woolTotalRealizedPnlCents, { masked, showSign: true })}
        </div>
        <div class="text-subtle" style="font-size:11.5px;margin-top:4px;">
          仅统计「已售出 / 已兑现 / 已过期」记录
        </div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">待用优惠面值（未兑现 · 不当现金）</div>
        <div class="metric-big num" style="color:var(--ink-secondary);">
          ${formatMoney(metrics.woolPendingFaceValueCents, { masked })}
        </div>
        <div class="text-subtle num" style="font-size:11.5px;margin-top:4px;">
          未售在途垫付成本 ${formatMoney(metrics.woolPendingCostCents, { masked })}
        </div>
      </div>
    </section>

    <section class="bento-charts-even">
      <div class="card card-compact">
        <div style="font-size:13.5px;font-weight:600;color:var(--ink);margin-bottom:12px;">
          羊毛类型落袋收益分布
        </div>
        ${
          typeBreakdown.length === 0
            ? `<div class="empty-box" style="padding:18px;">暂无已兑现收益记录。</div>`
            : `<div class="bar-compare-list">
                ${typeBreakdown
                  .map(([type, pnl]) => {
                    const pct = Math.max(6, Math.round((Math.abs(pnl) / maxTypePnl) * 100));
                    return `
                      <div class="bar-compare-row">
                        <div class="bar-compare-head num">
                          <span style="color:var(--ink-secondary);">${escapeHtml(
                            WOOL_TYPE_LABELS[type] || type
                          )}</span>
                          <strong class="${pnlClass(pnl)}">${formatMoney(pnl, {
                            masked,
                            showSign: true,
                          })}</strong>
                        </div>
                        <div class="bar-track">
                          <div class="bar-fill" style="width:${pct}%;background:${
                            pnl >= 0 ? "var(--gain)" : "var(--loss)"
                          };"></div>
                        </div>
                      </div>`;
                  })
                  .join("")}
              </div>`
        }
      </div>

      <div class="card card-compact" style="display:flex;flex-direction:column;justify-content:space-between;">
        <div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;">
            <span style="font-size:13.5px;font-weight:600;color:var(--ink);">兑现转化进度</span>
            <span class="num" style="font-size:13px;font-weight:600;color:var(--gain);">${convertPct}% 已落袋</span>
          </div>
          <div class="bar-track" style="height:10px;">
            <div class="bar-fill" style="width:${convertPct}%;background:var(--gain);"></div>
          </div>
        </div>
        <div class="num" style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:16px;padding-top:12px;border-top:1px solid var(--border);font-size:12px;">
          <div><div class="text-subtle">总记录</div><strong style="font-size:16px;color:var(--ink);">${woolRecords.length}</strong> 笔</div>
          <div><div class="text-subtle">已兑现</div><strong style="font-size:16px;color:var(--gain);">${soldCount}</strong> 笔</div>
          <div><div class="text-subtle">待兑现</div><strong style="font-size:16px;color:var(--ink-secondary);">${pendingCount}</strong> 笔</div>
        </div>
      </div>
    </section>

    <section class="card card-fill">
      <div class="card-header">
        <div>
          <h2 class="card-title">薅羊毛账本明细</h2>
          <p class="card-subtitle">固定快捷周期 + 状态筛选，点击「兑现」可快速转入已售出状态</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-wool">
          ${icons.plus} 新增羊毛记录
        </button>
      </div>

      <div class="filter-toolbar">
        <div class="filter-group">
          <button type="button" class="btn ${
            quickRange === "all" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="all">全部 (${woolRecords.length})</button>
          <button type="button" class="btn ${
            quickRange === "today" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="today">今天</button>
          <button type="button" class="btn ${
            quickRange === "7d" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="7d">近 7 天</button>
          <button type="button" class="btn ${
            quickRange === "30d" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="30d">近 30 天</button>
          <input type="date" id="wool-date-picker" class="input input-sm num date-input-mobile" data-empty="${
            quickRange === "date" && filterDate ? "false" : "true"
          }" style="width:auto;" value="${escapeHtml(
            quickRange === "date" ? filterDate : ""
          )}" title="按具体某天筛选" />
        </div>
        <div class="filter-group">
          <input type="search" id="wool-search-input" data-search-input class="input input-sm" style="width:168px;" value="${escapeHtml(
            state.woolSearch || ""
          )}" placeholder="搜索项目/备注 (/)" />
          <button type="button" class="btn ${
            statusFilter === "all" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-status="all">全部状态</button>
          <button type="button" class="btn ${
            statusFilter === "pending" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-status="pending">待兑现 (${pendingCount})</button>
          <button type="button" class="btn ${
            statusFilter === "sold" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-status="sold">已兑现 (${soldCount})</button>
        </div>
      </div>

      ${
        filtered.length === 0
          ? `<div class="empty-box">${
              filterDate ? `${escapeHtml(filterDate)} 暂无薅羊毛记录` : "暂无薅羊毛记录，点击右上角「新增羊毛记录」开始记一笔。"
            }</div>`
          : `<div class="table-wrap scroll-box desktop-table-only">
              <table class="clean-table">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>项目 / 物品</th>
                    <th>类型</th>
                    <th>状态</th>
                    <th class="right">成本</th>
                    <th class="right">标称面值</th>
                    <th class="right">实际兑现收入</th>
                    <th class="right">实际盈亏</th>
                    <th class="right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered
                    .map((w) => {
                      const statusBadge =
                        w.status === "sold"
                          ? `<span class="pill pill-gain">已售出/已兑现</span>`
                          : w.status === "expired"
                          ? `<span class="pill pill-loss">已过期</span>`
                          : `<span class="pill pill-neutral">未兑现/未售</span>`;
                      return `
                        <tr>
                          <td class="num">${escapeHtml(w.record_date)}</td>
                          <td>
                            <div style="font-weight:500;color:var(--ink);">${escapeHtml(
                              w.item_name
                            )}</div>
                            ${
                              w.note
                                ? `<div class="text-subtle" style="font-size:11.5px;">${escapeHtml(
                                    w.note
                                  )}</div>`
                                : ""
                            }
                          </td>
                          <td>${escapeHtml(WOOL_TYPE_LABELS[w.type] || w.type)}</td>
                          <td>${statusBadge}</td>
                          <td class="right num">${formatMoney(w.cost_cents, { masked })}</td>
                          <td class="right num text-muted">
                            ${
                              w.face_value_cents > 0
                                ? formatMoney(w.face_value_cents, { masked })
                                : "—"
                            }
                          </td>
                          <td class="right num">
                            ${
                              w.status === "sold"
                                ? formatMoney(w.actual_income_cents, { masked })
                                : `<span class="text-subtle">待兑现</span>`
                            }
                          </td>
                          <td class="right num ${
                            w.status === "pending" ? "text-subtle" : pnlClass(w.actual_pnl_cents)
                          }" style="font-weight:600;">
                            ${
                              w.status === "pending"
                                ? "¥0.00 (未兑现)"
                                : formatMoney(w.actual_pnl_cents, { masked, showSign: true })
                            }
                          </td>
                          <td class="right" style="white-space:nowrap;">
                            ${
                              w.status === "pending"
                                ? `<button type="button" class="btn btn-secondary btn-sm" data-settle-wool="${w.id}" style="margin-right:4px;">兑现</button>`
                                : ""
                            }
                            <button type="button" class="btn btn-ghost btn-sm" data-edit-wool="${
                              w.id
                            }" title="编辑">${icons.edit}</button>
                            <button type="button" class="btn btn-danger-ghost btn-sm" data-del-wool="${
                              w.id
                            }" title="删除">${icons.trash}</button>
                          </td>
                        </tr>
                      `;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>
            <div class="mobile-card-list">
              ${filtered
                .map((w) => {
                  const statusBadge =
                    w.status === "sold"
                      ? `<span class="pill pill-gain" style="font-size:11px;padding:1px 7px;">已兑现</span>`
                      : w.status === "expired"
                      ? `<span class="pill pill-loss" style="font-size:11px;padding:1px 7px;">已过期</span>`
                      : `<span class="pill pill-neutral" style="font-size:11px;padding:1px 7px;">待兑现</span>`;
                  return `
                    <div class="mobile-record-card">
                      <div class="mobile-record-top">
                        <div class="mobile-record-title-wrap">
                          <span class="mobile-record-title">${escapeHtml(w.item_name)}</span>
                          ${statusBadge}
                        </div>
                        <div class="num mobile-record-amt ${
                          w.status === "pending" ? "text-subtle" : pnlClass(w.actual_pnl_cents)
                        }">
                          ${
                            w.status === "pending"
                              ? w.face_value_cents > 0
                                ? `面值 ${formatMoney(w.face_value_cents, { masked })}`
                                : "待兑现"
                              : formatMoney(w.actual_pnl_cents, { masked, showSign: true })
                          }
                        </div>
                      </div>
                      ${
                        w.note
                          ? `<div class="text-subtle" style="font-size:11.5px;margin-top:2px;">${escapeHtml(w.note)}</div>`
                          : ""
                      }
                      <div class="mobile-record-foot">
                        <span class="text-subtle num" style="font-size:12px;">${escapeHtml(
                          w.record_date
                        )} · ${escapeHtml(WOOL_TYPE_LABELS[w.type] || w.type)}${
                    w.cost_cents > 0 ? ` · 成本 ${formatMoney(w.cost_cents, { masked })}` : ""
                  }</span>
                        <div class="mobile-record-actions">
                          ${
                            w.status === "pending"
                              ? `<button type="button" class="btn btn-secondary btn-sm" data-settle-wool="${w.id}">兑现</button>`
                              : ""
                          }
                          <button type="button" class="btn btn-ghost btn-sm" data-edit-wool="${w.id}" title="编辑">${icons.edit}</button>
                          <button type="button" class="btn btn-danger-ghost btn-sm" data-del-wool="${w.id}" title="删除">${icons.trash}</button>
                        </div>
                      </div>
                    </div>`;
                })
                .join("")}
            </div>
            ${
              filtered.length > 6
                ? `<div class="scroll-hint num"><span>共 ${filtered.length} 条羊毛记录</span><span>框内上下滑动查看全部</span></div>`
                : ""
            }`
      }
    </section>
  `;

  container.querySelector("#btn-add-wool").addEventListener("click", () => {
    openWoolModal(null, filterDate || today);
  });

  bindImeSafeSearch(container.querySelector("#wool-search-input"), (val, pos) => {
    state.woolSearch = val;
    state.woolPage = 1;
    renderWoolTab(container);
    const nextInput = container.querySelector("#wool-search-input");
    if (nextInput) {
      nextInput.focus();
      if (pos !== null) nextInput.setSelectionRange(pos, pos);
    }
  });

  bindPaginationEvents(container, "wool", pageMeta, (nextPage) => {
    state.woolPage = nextPage;
    renderWoolTab(container);
  });

  container.querySelectorAll("[data-wool-range]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-wool-range") || "all";
      state.woolQuickRange = next;
      state.woolFilterDate = next === "today" ? today : "";
      state.woolPage = 1;
      renderWoolTab(container);
    });
  });

  container.querySelectorAll("[data-wool-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.woolStatusFilter = btn.getAttribute("data-wool-status") || "all";
      state.woolPage = 1;
      renderWoolTab(container);
    });
  });

  container.querySelector("#wool-date-picker").addEventListener("change", (e) => {
    const d = e.target.value || "";
    state.woolFilterDate = d;
    state.woolQuickRange = d ? "date" : "all";
    state.woolPage = 1;
    renderWoolTab(container);
  });

  container.querySelectorAll("[data-settle-wool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-settle-wool"));
      const rec = woolRecords.find((x) => x.id === id);
      if (rec) {
        openWoolModal({
          ...rec,
          status: "sold",
          actual_income_cents:
            rec.actual_income_cents > 0 ? rec.actual_income_cents : rec.face_value_cents,
        });
      }
    });
  });

  container.querySelectorAll("[data-edit-wool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-edit-wool"));
      const rec = woolRecords.find((x) => x.id === id);
      if (rec) openWoolModal(rec);
    });
  });

  container.querySelectorAll("[data-del-wool]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-wool");
      const ok = await confirmDialog({
        title: "删除这条薅羊毛记录？",
        message: "删除后该记录的盈亏或待兑现面值将从统计中移除。",
        confirmText: "确认删除",
      });
      if (!ok) return;
      const prevWools = state.dashboard.woolRecords;
      state.dashboard.woolRecords = prevWools.filter((x) => String(x.id) !== String(id));
      renderWoolTab(container);
      showToast("记录已删除");
      try {
        await apiFetch(`/api/wool-records?id=${id}`, { method: "DELETE" });
        await appActions.refreshDashboard();
      } catch (err) {
        state.dashboard.woolRecords = prevWools;
        renderWoolTab(container);
        showToast(err.message, true);
      }
    });
  });
}
