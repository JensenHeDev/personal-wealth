import { fetchPage } from "../pages.js";
import { cashAction, cashRows } from "./cash.js";
import { journalDefaults } from "../ledger.js";
import { mountJournal } from "../components/ledger.js";
import { apiFetch } from "../api.js";
import { renderDonutChart, renderExpenseBarChart } from "../chart.js";
import { EXPENSE_CATEGORY_LABELS, escapeHtml, formatMoney } from "../format.js";
import { icons } from "../icons.js";
import { budgetFor, openBudgetModal, openExpenseModal } from "../modals/records.js";
import { openStatements } from "../modals/statements.js";
import { appActions, setEffectCleanup, state } from "../state.js";
import { confirmDialog, showToast } from "../ui.js";

export function renderExpensesTab(container) {
  const { expenseSummary:{categories,byDay:expenseRecords,income}, today } = state.dashboard;
  const masked = state.masked;
  const activeMonth = state.expenseFilterMonth || today.slice(0, 7);
  const filterDate = state.expenseFilterDate;
  const catFilter = state.expenseCategoryFilter || "";
  setEffectCleanup("journal", null);

  const metadata = () => ({ ...state.dashboard.page, items:cashRows(state.dashboard) });
  const incomeTotal = income.total_cents ?? 0, incomePosted = income.posted_cents ?? 0;
  const targetDay = filterDate || today;
  const target = expenseRecords.find(r=>r.expense_date===targetDay);
  const targetDayTotalCents = target?.amount_cents ?? 0, targetDayCount = target?.cnt ?? 0;
  const selectedMonthTotalCents = categories.reduce((s,r)=>s+r.total_cents,0);
  const selectedMonthRegularCents = categories.reduce((s,r)=>s+r.regular_cents,0);
  const catSums = Object.fromEntries(categories.map(r=>[r.category,r.total_cents]));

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

  const budgetCents = budgetFor(activeMonth);
  const budgetUsedPct =
    budgetCents > 0
      ? Math.max(0, Math.min(100, Math.round((selectedMonthTotalCents / budgetCents) * 100)))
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
      <div class="text-subtle num" style="font-size:12px;margin-top:6px;">
        预计月底 ${formatMoney(projectedCents, { masked })} · ${
          projectedDiff >= 0
            ? `预计结余 <span style="color:var(--gain);">${formatMoney(projectedDiff, { masked })}</span>`
            : `预计超支 <span class="text-loss">${formatMoney(Math.abs(projectedDiff), { masked })}</span>`
        }
      </div>
    `;
  }

  const sortedCats = Object.entries(catSums).sort((a, b) => b[1] - a[1]);
  container.innerHTML = `
    <div class="notice-banner">
      <span>往日补记只参与统计。账单收付请在「账单与计划」撤销。</span>
      <div class="statement-tools">
      <button type="button" class="btn btn-secondary btn-sm" id="btn-import-statement">导入账单</button>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-set-budget">
        ${icons.sliders} ${
    budgetCents > 0
      ? `月度预算：${formatMoney(budgetCents, { masked })}`
      : "设置月度预算"
  }
      </button>
      </div>
    </div>

    <section class="grid-4">
      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">${escapeHtml(
          targetDay
        )} 当日消费</div>
        <div class="metric-big num ${targetDayTotalCents > 0 ? "text-loss" : ""}">
          ${
            formatMoney(-targetDayTotalCents, { masked, showSign:targetDayTotalCents<0 })
          }
        </div>
        <div class="text-subtle num" style="font-size:12px;margin-top:4px;">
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
        <div class="text-subtle num" style="font-size:12px;margin-top:4px;">
          日常日均 ${formatMoney(selectedMonthAvgCents, { masked })}/天（已剔除大额偶发）
        </div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;display:flex;justify-content:space-between;">
          <span>${escapeHtml(activeMonth)} 预算</span>
          ${
            budgetCents > 0 && !masked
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
                }" style="width:${masked ? 0 : budgetUsedPct}%"></div>
              </div>
              ${budgetForecastHtml}
            `
            : `
              <div style="margin-top:10px;">
                <button type="button" class="btn btn-secondary btn-sm" id="btn-empty-budget">
                  设置当月预算
                </button>
              </div>
              <div class="text-subtle" style="font-size:12px;margin-top:8px;">
                设好后超过 85% 自动红色预警
              </div>
            `
        }
      </div>
      <div class="card card-compact">
        <div class="text-muted">${escapeHtml(activeMonth)} 月度收入</div>
        <div class="metric-big num text-gain" id="cash-income">${formatMoney(incomeTotal, { masked })}</div>
        <div class="text-subtle journal-posted">其中同步余额 ${formatMoney(incomePosted, { masked })}</div>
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

    <section class="card card-fill journal-card" id="journal" aria-labelledby="journal-heading"></section>
  `;

  container.querySelector("#btn-import-statement").onclick = openStatements;
  container.querySelector("#btn-set-budget").addEventListener("click", () => {
    openBudgetModal(activeMonth);
  });
  const emptyBudgetBtn = container.querySelector("#btn-empty-budget");
  if (emptyBudgetBtn) {
    emptyBudgetBtn.addEventListener("click", () => openBudgetModal(activeMonth));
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
        update({...Object.fromEntries(Object.keys(filters).map(key=>[key,state[key]])),transactionFilter:"all",expensePage:1,
          expenseCategoryFilter:state.expenseCategoryFilter === seg.key ? "" : seg.key}).catch(()=>{});
      },
    });
  }

  renderExpenseBarChart(container.querySelector("#expense-bar-mount"), {
    records: expenseRecords,
    today,
    masked,
  });

  const filters = Object.fromEntries(Object.keys(journalDefaults()).map(key => [key, state[key]]));
  async function update(next) {
    const rebuild = (next.expenseFilterMonth || today.slice(0,7)) !== activeMonth ||
      (next.expenseFilterDate || today) !== targetDay || next.expenseCategoryFilter !== catFilter;
    try {
      if (!await fetchPage("expenses",next,next.expenseSearch!==state.expenseSearch ? 200 : 0)) return;
      if (!rebuild) return metadata();
      const active = document.activeElement;
      const legend = [...container.querySelectorAll(".donut-legend-item")].indexOf(active);
      const range = active.dataset.expRange;
      renderExpensesTab(container);
      const control = range ? container.querySelector('[data-exp-range="' + range + '"]') : document.getElementById(active.id);
      const item = container.querySelectorAll(".donut-legend-item")[legend];
      (item || control || container.querySelector("#transaction-filter"))?.focus({ preventScroll: true });
    } catch (err) {
      showToast(err.message,true);
      throw err;
    }
  }
  setEffectCleanup("journal", mountJournal(container.querySelector("#journal"), {
    initial:metadata(), today, masked, filters,
    add: () => openExpenseModal(null, state.expenseFilterDate || today),
    update,
    async action(type, row) {
      if (type === "edit") return openExpenseModal(row);
      if (type !== "delete") return cashAction(type, row);
      if (!await confirmDialog({
        title: "删除这笔消费记录？",
        message: "删除后本月消费统计与预算进度将同步更新。",
        confirmText: "确认删除",
      })) return;
      try {
        await apiFetch("/api/expenses?id=" + row.id, { method: "DELETE" });
        showToast("消费记录已删除");
        await appActions.refreshPage("expenses");
      } catch (err) { showToast(err.message, true); }
    },
  }));
}
