import { journalDefaults } from "../ledger.js";
import { renderDonutChart, renderNetWorthChart } from "../chart.js";
import { contours, glyph } from "../art.js";
import { escapeHtml, formatMoney, EXPENSE_CATEGORY_LABELS, pnlClass } from "../format.js";
import { appActions, state } from "../state.js";
import { openBudgetModal, openExpenseModal } from "../modals/records.js";
import { openQuickCheckinModal } from "../modals/accounts.js";
import { dateRange } from "../ranges.js";
import { openHomeLayout } from "../modals/review.js";

export function renderOverviewTab(container) {
  const { metrics: m, snapshots, today, expenseRecords, forecast: f } = state.dashboard;
  const { masked, chartRange } = state;
  const { homeLayout, reviewGoals, goalSurplus } = state.dashboard;
  const show = key => !homeLayout.hidden.includes(key) &&
    (!homeLayout.compact || ["cash","budget","agenda","alerts","goals"].includes(key));
  const money = (cents, showSign = false) => formatMoney(cents, {masked, showSign});
  const change = m.netWorthChangeCents;
  const budget = m.monthlyBudgetCents;
  const spent = m.expenseMonthTotalCents;
  const ratio = budget ? Math.round(spent / budget * 100) : 0;
  const investments = m.stockBalanceCents + m.fundBalanceCents;
  const mode = m.valuationMode === "cost" ? "成本价" : "当前估值";
  const rows = dateRange(snapshots, today, chartRange);
  const hasAssets = m.totalFundsCents + m.stockpileActiveValueCents > 0;
  const pending = m.staleInvestmentCount;
  const assetRows = [
    ["现金与储蓄",m.cashBalanceCents,"#1a9982"],
    ["股票持仓",m.stockBalanceCents,"#5677d3"],
    ["公募基金",m.fundBalanceCents,"#9880d9"],
    ["囤货资产",m.stockpileActiveValueCents,"#e4a34a"],
  ];
  const issues = f.checks.filter(c => c.reason !== "unbilled").length;
  const shortfall = f.availableCents < 0;
  const next = f.nextReminder || f.upcoming[0];
  const stats = [
    ["wallet",shortfall?"30 天现金缺口":"30 天可用现金",money(Math.abs(f.availableCents)),"bills",
      issues ? `${issues} 项待核对 · 查看预留` : `现金 ${money(m.cashBalanceCents)}`,shortfall],
    ["budget",spent>budget && budget?"本月超支":"本月预算剩余",budget ? money(Math.abs(m.budgetRemainingCents)) : "设置预算",
      budget?"expenses":"budget",`已用 ${money(spent)}`,budget && spent>budget],
    ["navAccounts","当前负债",money(m.totalDebtCents),"accounts",`30 天${f.estimatedCreditCents ? "信用预留" : "待还"} ${money(f.creditCents)}`],
    ["rise","投资账户",money(investments),"accounts",m.dailyInvestmentCount ?
      `今日已记 ${money(m.dailyInvestmentPnlCents,true)}${pending ? " · "+pending+" 项待核对" : ""}` :
      m.referenceCount ? "市值变化 "+money(m.referenceChangeCents,true) : pending ? "待核对持仓或价格" : "查看收益日历"],
  ];
  const visibleStats = stats.filter((_,i) => show(["cash","budget","debt","investments"][i]));
  const goals = show("goals") ? reviewGoals.filter(g => g.worth_cents || g.surplus_cents) : [];
  const panels = ["charts","recent","extras"].filter(show);
  container.innerHTML = `
    <section class="balance-band">
      ${contours}
      <div class="balance-lead">
        <span>当前净资产 <small>人民币</small></span>
        <strong class="num">${money(m.netWorthCents)}</strong>
        <div class="balance-meta">${change === null ? "保存不同日期的快照后即可查看变化" : `较 ${escapeHtml(m.prevSnapshotDate)} <b>${money(change,true)}</b>`}</div>
      </div>
      <div class="balance-side">
        <div><span>资金总额</span><strong class="num">${money(m.totalFundsCents)}</strong></div>
        <div><span>囤货资产</span><strong class="num">${money(m.stockpileActiveValueCents)}</strong></div>
        <button type="button" id="hero-toggle-mode" title="切换囤货估值方式">按${mode}计入 ${glyph("swap")}</button>
      </div>
      <button type="button" data-goto="history" class="snapshot-status">${glyph(m.hasTodaySnapshot?"check":"camera")} ${m.hasTodaySnapshot ? "今日已归档 · "+escapeHtml(m.todaySnapshotUpdatedAt?.slice(11,16)) : "今日待归档"} ${glyph("arrow")}</button>
    </section>
    <div class="home-review-tools">
      <button class="text-action" data-review="${today.slice(0,7)}">${glyph("budget")}月度复盘</button>
      <button class="text-action" data-review="${today.slice(0,4)}">年度复盘</button>
      <button class="text-action" id="home-layout">${glyph("sliders")}${homeLayout.compact ? "精简视图" : "主页卡片"}</button>
    </div>
    ${goals.map(g => `<button class="home-goal" data-review="${g.period}">
      <b>${g.period.length === 4 ? "年度" : "本月"}目标</b>
      ${g.worth_cents ? `<span>净资产 ${money(m.netWorthCents)} / ${money(g.worth_cents)}</span>` : ""}
      ${g.surplus_cents ? `<span>结余 ${money(goalSurplus[g.period])} / ${money(g.surplus_cents)}</span>` : ""}
      ${glyph("arrow")}</button>`).join("")}
    <div class="home-metrics review-count-${visibleStats.length}">
      ${visibleStats.map(([icon,label,value,tab,hint,warn])=>`<button type="button" class="card statistic" data-goto="${tab}">
        <span class="stat-label"><i>${glyph(icon)}</i>${label}${glyph("arrow")}</span>
        <strong class="num ${warn?"text-loss":""}">${value}</strong><span class="stat-hint">${hint}</span></button>`).join("")}
    </div>
    ${show("agenda") ? `<button type="button" class="agenda-link" data-goto="bills">
      ${glyph("calendar")}<b>${f.overdue ? f.overdue+" 笔逾期" : f.reminderCount ? f.reminderCount + " 项到期提醒" : "近期事项"}</b>
      <span>${next ? `${next.due_date===today?"今天":next.due_date.slice(5)} · ${escapeHtml(next.title)}` : issues ? "补充账单，核对预留" : "添加还款日、房租或工资"}</span>
      ${next ? `<strong class="num">${next.kind==="income"?"待收 ":""}${money(next.remaining)}</strong>` : ""}
      ${glyph("arrow")}
    </button>` : ""}
    ${state.dashboard.archive?.missing || state.dashboard.archive?.failed ? `<button type="button" class="agenda-link" data-goto="history">
      ${glyph("history")}<b>${state.dashboard.archive.failed ? "今日归档失败" : "截至昨日缺少 "+state.dashboard.archive.missing+" 天快照"}</b>
      <span>核对归档记录</span>${glyph("arrow")}</button>` : ""}
    ${show("alerts") && m.woolExpiring ? `<button type="button" class="agenda-link" data-goto="wool">${glyph("navWool")}<b>${m.woolExpiring} 项权益临期</b>
      <span>最近到期日 ${escapeHtml(m.woolFirstExpiry)}</span>${glyph("arrow")}</button>` : ""}
    ${show("alerts") && m.stockExpiring + m.stockExpired ? `<button type="button" class="agenda-link" data-goto="stockpile">${glyph("navStockpile")}<b>库存提醒</b>
      <span>7 天内到期 ${m.stockExpiring} 批 · 已过期 ${m.stockExpired} 批</span>${glyph("arrow")}</button>` : ""}
    <div class="home-grid ${panels.map(key => "with-"+key).join(" ")}">
      <section class="card trend-panel">
        <div class="panel-top"><h2>净资产趋势</h2>
          <div class="intervals" role="group" aria-label="走势图时间范围">
            ${["14","30","90","all"].map(key=>`<button type="button" data-chart-range="${key}" aria-pressed="${chartRange===key}">${key==="all"?"全部":key+"天"}</button>`).join("")}
          </div>
        </div>
        <div id="chart-mount"></div>
        <button class="text-action" data-goto="history">查看历史快照 ${glyph("arrow")}</button>
      </section>
      <section class="card allocation-panel">
        <div class="panel-top"><h2>资产构成</h2><button class="text-action" data-goto="flow">资金流向 ${glyph("arrow")}</button></div>
        <div id="asset-donut-mount"></div>
      </section>
      <section class="card home-recent">
        <div class="panel-top"><h2>最近消费</h2><button class="text-action" data-goto="expenses">全部消费 ${glyph("arrow")}</button></div>
        ${expenseRecords.length ? expenseRecords.slice(0,5).map(r=>`<div class="recent-line">
          <span class="category-chip">${escapeHtml(EXPENSE_CATEGORY_LABELS[r.category])}</span>
          <span>${escapeHtml(r.note || "未填写备注")}</span>
          <time>${escapeHtml(r.expense_date.slice(5))}</time><b class="num">${money(-r.amount_cents)}</b>
        </div>`).join("") : `<div class="welcome-empty">${glyph("navExpenses")}<p>本月还没有消费记录</p><button class="text-action" id="first-expense">记一笔消费</button></div>`}
      </section>
      <section class="card home-extras">
        <div class="panel-top"><h2>本月预算</h2><button class="text-action" id="set-budget">${budget?"调整预算":"设置预算"} ${glyph("arrow")}</button></div>
        <p class="budget-money">${budget ? (spent>budget?"已超支 ":"剩余 ")+money(Math.abs(budget-spent)) : "尚未设置预算"}</p>
        <div class="budget-line"><span style="width:${masked ? 0 : Math.min(100,ratio)}%;background:var(--${ratio>=85?"loss":"accent"})"></span></div>
        <div class="budget-copy">${budget ? `已用 ${masked ? "••" : ratio+"%"} · 预算 ${money(budget)}` : "设置上限后，可跟踪本月的可用额度"}</div>
        <button type="button" class="reward-row" data-goto="wool">${glyph("navWool")}<span>今日羊毛结余</span><b class="${pnlClass(m.woolTodayBalanceCents)}">${money(m.woolTodayBalanceCents,true)}</b>${glyph("arrow")}</button>
        <button type="button" class="reward-row" data-goto="stockpile">${glyph("navStockpile")}<span>囤货账面差额</span><b class="${pnlClass(m.stockpileUnrealizedPnlCents)}">${money(m.stockpileUnrealizedPnlCents,true)}</b>${glyph("arrow")}</button>
      </section>
    </div>`;

  const donut = container.querySelector("#asset-donut-mount");
  if (hasAssets) {
    renderDonutChart(donut, {
      centerLabel: "正资产合计", masked,
      segments: assetRows.map(([label,valueCents,color])=>({label,valueCents,color})),
    });
  } else {
    donut.innerHTML = `<div class="welcome-empty"><span class="ring-empty">${glyph("wallet")}</span><p>添加余额后查看资产分布</p><button class="btn btn-secondary" id="first-balance">开始盘点</button></div>`;
    donut.querySelector("button").onclick = openQuickCheckinModal;
  }

  renderNetWorthChart(container.querySelector("#chart-mount"), rows, masked);
  if (!rows.length) {
    container.querySelector("#chart-mount").innerHTML = `<div class="welcome-empty">
      ${glyph("rise")}<p>${snapshots.length ? "所选时段没有快照" : "保存第一条快照，开始追踪净资产"}</p>
      <button class="btn btn-secondary" id="first-snapshot">${m.hasTodaySnapshot?"更新今日快照":"记录今日快照"}</button></div>`;
    container.querySelector("#first-snapshot").onclick = () => document.getElementById("btn-save-snapshot").click();
  }
  container.querySelectorAll("[data-chart-range]").forEach(btn => btn.onclick = async () => {
    const old = state.chartRange;
    state.chartRange = btn.dataset.chartRange;
    if (state.chartRange === "all" && state.dashboard.scope !== "history") {
      if (!await appActions.refreshDashboard()) state.chartRange = old;
    } else {
      renderOverviewTab(container);
    }
    if (!btn.isConnected) container.querySelector('[data-chart-range="' + state.chartRange + '"]')?.focus({preventScroll:true});
  });
  container.querySelector("#home-layout").onclick = openHomeLayout;
  container.querySelectorAll("[data-review]").forEach(btn => btn.onclick = () => appActions.navigate("review",btn.dataset.review));
  container.querySelectorAll("[data-goto]").forEach(btn => btn.onclick = () => {
    const tab = btn.dataset.goto;
    if (tab === "budget") return openBudgetModal();
    if (tab === "bills") state.billFilter = "open";
    if (tab === "expenses") Object.assign(state, journalDefaults());
    appActions.navigate(tab);
  });
  container.querySelector("#hero-toggle-mode").onclick = () => appActions.toggleValuationMode(m.valuationMode === "cost" ? "market" : "cost");
  container.querySelector("#set-budget").onclick = () => openBudgetModal();
  container.querySelector("#first-expense")?.addEventListener("click", () => openExpenseModal());
}
