import { apiFetch } from "../api.js";
import { renderDonutChart, renderExpenseBarChart } from "../chart.js";
import { EXPENSE_CATEGORY_LABELS, escapeHtml, formatMoney } from "../format.js";
import { icons } from "../icons.js";
import { openBudgetModal, openExpenseModal } from "../modals/records.js";
import { appActions, state } from "../state.js";
import { bindImeSafeSearch, bindPaginationEvents, bindSafeClick, confirmDialog, paginateList, renderPaginationHtml, showToast } from "../ui.js";

export function renderExpensesTab(container) {
  const { expenseRecords = [], metrics, today } = state.dashboard;
  const masked = state.masked;
  const activeMonth = state.expenseFilterMonth || today.slice(0, 7);
  const filterDate = state.expenseFilterDate;
  const quickRange = state.expenseQuickRange || (filterDate ? "date" : "month");
  const catFilter = state.expenseCategoryFilter || "";
  const searchQuery = (state.expenseSearch || "").trim().toLowerCase();

  function cutoffDate(days) {
    const d = new Date(`${today}T12:00:00+08:00`);
    d.setDate(d.getDate() - (days - 1));
    return d.toISOString().slice(0, 10);
  }

  const monthRecords = expenseRecords.filter((r) =>
    r.expense_date.startsWith(activeMonth)
  );
  let displayedRecords = monthRecords;
  if (quickRange === "date" && filterDate) {
    displayedRecords = expenseRecords.filter((r) => r.expense_date === filterDate);
  } else if (quickRange === "today") {
    displayedRecords = expenseRecords.filter((r) => r.expense_date === today);
  } else if (quickRange === "7d") {
    const start = cutoffDate(7);
    displayedRecords = expenseRecords.filter((r) => r.expense_date >= start && r.expense_date <= today);
  } else if (quickRange === "14d") {
    const start = cutoffDate(14);
    displayedRecords = expenseRecords.filter((r) => r.expense_date >= start && r.expense_date <= today);
  }
  if (catFilter) {
    displayedRecords = displayedRecords.filter((r) => r.category === catFilter);
  }
  if (searchQuery) {
    displayedRecords = displayedRecords.filter((r) => {
      const hay = `${r.note || ""} ${EXPENSE_CATEGORY_LABELS[r.category] || r.category} ${r.expense_date}`.toLowerCase();
      return hay.includes(searchQuery);
    });
  }

  const pageMeta = paginateList(displayedRecords, state.expensePage, 10);
  state.expensePage = pageMeta.page;

  const targetDay = filterDate || today;
  let targetDayTotalCents = 0;
  let targetDayCount = 0;
  for (const r of expenseRecords) {
    if (r.expense_date === targetDay) {
      targetDayTotalCents += Number(r.amount_cents);
      targetDayCount++;
    }
  }

  let selectedMonthTotalCents = 0;
  let selectedMonthRegularCents = 0;
  const catSums = {};
  for (const r of monthRecords) {
    const amt = Number(r.amount_cents);
    selectedMonthTotalCents += amt;
    if (!Number(r.is_large)) {
      selectedMonthRegularCents += amt;
    }
    catSums[r.category] = (catSums[r.category] || 0) + amt;
  }

  // 计算所选月份经过天数（若为当前月按今日号数，若为历史月按当月总天数）
  let divisorDays = 30;
  if (activeMonth === today.slice(0, 7)) {
    divisorDays = Math.max(1, Number(today.slice(8, 10)) || 1);
  } else {
    const [yy, mm] = activeMonth.split("-").map(Number);
    if (yy && mm) {
      divisorDays = new Date(yy, mm, 0).getDate();
    }
  }
  const selectedMonthAvgCents = Math.round(selectedMonthRegularCents / divisorDays);

  const budgetCents = Number(metrics.monthlyBudgetCents || 0);
  const budgetUsedPct =
    budgetCents > 0
      ? Math.min(100, Math.round((selectedMonthTotalCents / budgetCents) * 100))
      : 0;
  const budgetRemainingCents = budgetCents - selectedMonthTotalCents;

  // 当前月月底预测：已花 + 日常日均 × 剩余天数
  let budgetForecastHtml = "";
  if (budgetCents > 0 && activeMonth === today.slice(0, 7)) {
    const [yy, mm] = activeMonth.split("-").map(Number);
    const totalDaysInMonth = yy && mm ? new Date(yy, mm, 0).getDate() : 30;
    const remainDays = Math.max(0, totalDaysInMonth - divisorDays);
    const projectedCents = selectedMonthTotalCents + selectedMonthAvgCents * remainDays;
    const projectedDiff = budgetCents - projectedCents;
    budgetForecastHtml = `
      <div class="text-subtle num" style="font-size:11.5px;margin-top:6px;">
        预计月底 ${formatMoney(projectedCents, { masked })} · ${
          projectedDiff >= 0
            ? `预计结余 <span style="color:var(--gain);">${formatMoney(projectedDiff, { masked })}</span>`
            : `预计超支 <span class="text-loss">${formatMoney(Math.abs(projectedDiff), { masked })}</span>`
        }
      </div>
    `;
  }

  const sortedCats = Object.entries(catSums).sort((a, b) => b[1] - a[1]);
  const barShades =
    state.theme === "dark"
      ? [
          "#e2e8f0",
          "#cbd5e1",
          "#94a3b8",
          "#64748b",
          "#475569",
          "#334155",
          "#263449",
          "#1e293b",
        ]
      : [
          "#0f172a",
          "#334155",
          "#475569",
          "#64748b",
          "#94a3b8",
          "#cbd5e1",
          "#e2e8f0",
          "#f1f5f9",
        ];

  const recentMonthDates = [...new Set(monthRecords.map((r) => r.expense_date))].slice(
    0,
    6
  );

  container.innerHTML = `
    <div class="notice-banner">
      <span>口径说明：消费流水用于追踪日常花销去向与预算进度，由于支出已反映在微信/储蓄卡余额或信用卡剩余额度中，此处<strong>不二次扣减净资产</strong>。</span>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-set-budget">
        ${icons.sliders} ${
    budgetCents > 0
      ? `月度预算：${formatMoney(budgetCents, { masked })}`
      : "设置月度预算"
  }
      </button>
    </div>

    <section class="grid-3">
      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">${escapeHtml(
          targetDay
        )} 当日消费</div>
        <div class="metric-big num ${targetDayTotalCents > 0 ? "text-loss" : ""}">
          ${
            targetDayTotalCents > 0
              ? "-" + formatMoney(targetDayTotalCents, { masked })
              : formatMoney(0, { masked })
          }
        </div>
        <div class="text-subtle num" style="font-size:11.5px;margin-top:4px;">
          当日共记 ${targetDayCount} 笔
        </div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">${escapeHtml(
          activeMonth
        )} 月度累计消费</div>
        <div class="metric-big num ${selectedMonthTotalCents > 0 ? "text-loss" : ""}">
          ${formatMoney(selectedMonthTotalCents, { masked })}
        </div>
        <div class="text-subtle num" style="font-size:11.5px;margin-top:4px;">
          日常日均 ${formatMoney(selectedMonthAvgCents, { masked })}/天（已剔除大额偶发）
        </div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;display:flex;justify-content:space-between;">
          <span>月度预算执行</span>
          ${
            budgetCents > 0
              ? `<span class="num">${Math.round(
                  (selectedMonthTotalCents / budgetCents) * 100
                )}%</span>`
              : ""
          }
        </div>
        ${
          budgetCents > 0
            ? `
              <div class="metric-big num ${budgetRemainingCents < 0 ? "text-loss" : ""}">
                ${
                  budgetRemainingCents >= 0
                    ? `剩余 ${formatMoney(budgetRemainingCents, { masked })}`
                    : `超支 ${formatMoney(Math.abs(budgetRemainingCents), { masked })}`
                }
              </div>
              <div class="util-bar" style="width:100%;height:6px;margin-top:9px;">
                <div class="util-fill ${
                  selectedMonthTotalCents >= budgetCents * 0.85 ? "high" : ""
                }" style="width:${budgetUsedPct}%"></div>
              </div>
              ${budgetForecastHtml}
            `
            : `
              <div style="margin-top:10px;">
                <button type="button" class="btn btn-secondary btn-sm" id="btn-empty-budget">
                  点击设置每月消费预算上限
                </button>
              </div>
              <div class="text-subtle" style="font-size:11.5px;margin-top:8px;">
                设好后超过 85% 自动红色预警
              </div>
            `
        }
      </div>
    </section>

    <section class="bento-charts-even">
      <div class="card card-compact">
        <div style="font-size:13.5px;font-weight:600;color:var(--ink);margin-bottom:14px;">
          ${escapeHtml(activeMonth)} 消费分类构成
        </div>
        <div id="expense-donut-mount"></div>
      </div>

      <div class="card card-compact">
        <div style="font-size:13.5px;font-weight:600;color:var(--ink);margin-bottom:10px;">
          近 14 天每日消费趋势
        </div>
        <div id="expense-bar-mount"></div>
      </div>
    </section>

    <section class="card card-fill">
      <div class="card-header">
        <div>
          <h2 class="card-title">每日消费明细</h2>
          <p class="card-subtitle">固定快捷周期筛选 + 按月/指定日精准定位，告别日期按钮刷屏</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-expense">
          ${icons.plus} 记一笔消费
        </button>
      </div>

      <div class="filter-toolbar">
        <div class="filter-group">
          <input type="month" id="expense-month-picker" class="input input-sm num" style="width:auto;" value="${escapeHtml(
            activeMonth
          )}" title="切换统计月份" />
          <button type="button" class="btn ${
            quickRange === "month" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-exp-range="month">当月全部 (${monthRecords.length})</button>
          <button type="button" class="btn ${
            quickRange === "today" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-exp-range="today">今天</button>
          <button type="button" class="btn ${
            quickRange === "7d" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-exp-range="7d">近 7 天</button>
          <button type="button" class="btn ${
            quickRange === "14d" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-exp-range="14d">近 14 天</button>
        </div>
        <div class="filter-group">
          ${
            catFilter
              ? `<button type="button" class="btn btn-primary btn-sm" id="btn-clear-exp-cat" title="点击取消分类筛选">
                  分类：${escapeHtml(EXPENSE_CATEGORY_LABELS[catFilter] || catFilter)} ×
                </button>`
              : ""
          }
          <input type="search" id="expense-search-input" data-search-input class="input input-sm" style="width:168px;" value="${escapeHtml(
            state.expenseSearch || ""
          )}" placeholder="搜索备注/分类 (/)" />
          <input type="date" id="expense-date-picker" class="input input-sm num date-input-mobile" data-empty="${
            quickRange === "date" && filterDate ? "false" : "true"
          }" style="width:auto;" value="${escapeHtml(
            quickRange === "date" ? filterDate : ""
          )}" title="按具体某天筛选" />
        </div>
      </div>

      ${
        displayedRecords.length === 0
          ? `<div class="empty-box">${
              filterDate
                ? `${escapeHtml(filterDate)} 暂无消费记录`
                : `${escapeHtml(activeMonth)} 暂无消费记录，点击右上角「记一笔消费」开始记录。`
            }</div>`
          : `<div class="table-wrap scroll-box desktop-table-only">
              <table class="clean-table">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>分类</th>
                    <th>说明 / 备注</th>
                    <th class="right">支出金额</th>
                    <th class="right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${displayedRecords
                    .map(
                      (r) => `
                    <tr>
                      <td class="num">${escapeHtml(r.expense_date)}</td>
                      <td>
                        <span class="pill pill-neutral">${escapeHtml(
                          EXPENSE_CATEGORY_LABELS[r.category] || r.category
                        )}</span>
                      </td>
                      <td>
                        <span style="color:var(--ink);font-weight:${
                          r.note ? "500" : "400"
                        };">${escapeHtml(
                        r.note || EXPENSE_CATEGORY_LABELS[r.category] || "日常消费"
                      )}</span>
                        ${
                          Number(r.is_large)
                            ? `<span class="pill pill-neutral" style="margin-left:6px;padding:1px 7px;font-size:11px;">大额/偶发</span>`
                            : ""
                        }
                      </td>
                      <td class="right num text-loss" style="font-weight:600;">
                        -${formatMoney(r.amount_cents, { masked })}
                      </td>
                      <td class="right" style="white-space:nowrap;">
                        <button type="button" class="btn btn-ghost btn-sm" data-edit-exp="${
                          r.id
                        }" title="编辑">${icons.edit}</button>
                        <button type="button" class="btn btn-danger-ghost btn-sm" data-del-exp="${
                          r.id
                        }" title="删除">${icons.trash}</button>
                      </td>
                    </tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            </div>
            <div class="mobile-card-list">
              ${displayedRecords
                .map(
                  (r) => `
                <div class="mobile-record-card">
                  <div class="mobile-record-top">
                    <div class="mobile-record-title-wrap">
                      <span class="pill pill-neutral" style="font-size:11px;padding:1px 7px;">${escapeHtml(
                        EXPENSE_CATEGORY_LABELS[r.category] || r.category
                      )}</span>
                      <span class="mobile-record-title">${escapeHtml(
                        r.note || EXPENSE_CATEGORY_LABELS[r.category] || "日常消费"
                      )}</span>
                      ${
                        Number(r.is_large)
                          ? `<span class="pill pill-neutral" style="padding:1px 6px;font-size:10.5px;">大额</span>`
                          : ""
                      }
                    </div>
                    <div class="num text-loss mobile-record-amt">-${formatMoney(r.amount_cents, { masked })}</div>
                  </div>
                  <div class="mobile-record-foot">
                    <span class="text-subtle num" style="font-size:12px;">${escapeHtml(r.expense_date)}</span>
                    <div class="mobile-record-actions">
                      <button type="button" class="btn btn-ghost btn-sm" data-edit-exp="${r.id}" title="编辑">${icons.edit}</button>
                      <button type="button" class="btn btn-danger-ghost btn-sm" data-del-exp="${r.id}" title="删除">${icons.trash}</button>
                    </div>
                  </div>
                </div>`
                )
                .join("")}
            </div>
            ${
              displayedRecords.length > 6
                ? `<div class="scroll-hint num"><span>共 ${displayedRecords.length} 条消费记录</span><span>框内上下滑动查看全部</span></div>`
                : ""
            }`
      }
    </section>
  `;

  container.querySelector("#btn-set-budget").addEventListener("click", () => {
    openBudgetModal();
  });
  const emptyBudgetBtn = container.querySelector("#btn-empty-budget");
  if (emptyBudgetBtn) {
    emptyBudgetBtn.addEventListener("click", () => openBudgetModal());
  }

  const expenseDonutMount = container.querySelector("#expense-donut-mount");
  if (expenseDonutMount) {
    renderDonutChart(expenseDonutMount, {
      centerLabel: `${activeMonth} 支出`,
      totalCents: selectedMonthTotalCents,
      masked,
      selectedKey: catFilter,
      emptyText: `${activeMonth} 暂无消费记录，记一笔即可生成分类占比图。`,
      segments: sortedCats.map(([cat, amt]) => ({
        key: cat,
        label: EXPENSE_CATEGORY_LABELS[cat] || cat,
        valueCents: amt,
      })),
      onSelect: (seg) => {
        state.expenseCategoryFilter = state.expenseCategoryFilter === seg.key ? "" : seg.key;
        state.expensePage = 1;
        renderExpensesTab(container);
      },
    });
  }

  const clearCatBtn = container.querySelector("#btn-clear-exp-cat");
  if (clearCatBtn) {
    clearCatBtn.addEventListener("click", () => {
      state.expenseCategoryFilter = "";
      state.expensePage = 1;
      renderExpensesTab(container);
    });
  }

  bindImeSafeSearch(container.querySelector("#expense-search-input"), (val, pos) => {
    state.expenseSearch = val;
    state.expensePage = 1;
    renderExpensesTab(container);
    const nextInput = container.querySelector("#expense-search-input");
    if (nextInput) {
      nextInput.focus();
      if (pos !== null) nextInput.setSelectionRange(pos, pos);
    }
  });

  renderExpenseBarChart(container.querySelector("#expense-bar-mount"), {
    records: expenseRecords,
    today,
    masked,
  });

  container.querySelector("#btn-add-expense").addEventListener("click", () => {
    openExpenseModal(null, filterDate || today);
  });

  bindPaginationEvents(container, "exp", pageMeta, (nextPage) => {
    state.expensePage = nextPage;
    renderExpensesTab(container);
  });

  container.querySelector("#expense-month-picker").addEventListener("change", (e) => {
    state.expenseFilterMonth = e.target.value || today.slice(0, 7);
    state.expenseFilterDate = "";
    state.expenseQuickRange = "month";
    state.expensePage = 1;
    renderExpensesTab(container);
  });

  container.querySelectorAll("[data-exp-range]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-exp-range") || "month";
      state.expenseQuickRange = next;
      state.expenseFilterDate = next === "today" ? today : "";
      if (next === "today") state.expenseFilterMonth = today.slice(0, 7);
      state.expensePage = 1;
      renderExpensesTab(container);
    });
  });

  container.querySelector("#expense-date-picker").addEventListener("change", (e) => {
    const d = e.target.value || "";
    state.expenseFilterDate = d;
    state.expenseQuickRange = d ? "date" : "month";
    if (d) state.expenseFilterMonth = d.slice(0, 7);
    state.expensePage = 1;
    renderExpensesTab(container);
  });

  container.querySelectorAll("[data-edit-exp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-edit-exp"));
      const item = expenseRecords.find((x) => x.id === id);
      if (item) openExpenseModal(item);
    });
  });

  container.querySelectorAll("[data-del-exp]").forEach((btn) => {
    bindSafeClick(btn, async () => {
      const id = btn.getAttribute("data-del-exp");
      const ok = await confirmDialog({
        title: "删除这笔消费记录？",
        message: "删除后本月消费统计与预算进度将同步更新。",
        confirmText: "确认删除",
      });
      if (!ok) return;
      const prevExpenses = state.dashboard.expenseRecords;
      state.dashboard.expenseRecords = prevExpenses.filter((x) => String(x.id) !== String(id));
      renderExpensesTab(container);
      showToast("消费记录已删除");
      try {
        await apiFetch(`/api/expenses?id=${id}`, { method: "DELETE" });
        await appActions.refreshDashboard();
      } catch (err) {
        state.dashboard.expenseRecords = prevExpenses;
        renderExpensesTab(container);
        showToast(err.message, true);
      }
    });
  });
}
