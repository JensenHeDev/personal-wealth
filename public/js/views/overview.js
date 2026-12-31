import { t } from "../i18n.js";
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
  const mode = m.valuationMode === "cost" ? t("overview.cost") : t("overview.currentValue");
  const rows = dateRange(snapshots, today, chartRange);
  const hasAssets = m.totalFundsCents + m.stockpileActiveValueCents > 0;
  const pending = m.staleInvestmentCount;
  const assetRows = [
    [t("overview.cashAndSavings"),m.cashBalanceCents,"#1a9982"],
    [t("overview.stocks"),m.stockBalanceCents,"#5677d3"],
    [t("overview.mutualFunds"),m.fundBalanceCents,"#9880d9"],
    [t("overview.inventory"),m.stockpileActiveValueCents,"#e4a34a"],
  ];
  const issues = f.checks.filter(c => c.reason !== "unbilled").length;
  const shortfall = f.availableCents < 0;
  const next = f.nextReminder || f.upcoming[0];
  const stats = [
    ["wallet",shortfall?t("overview.cashShortfall"):t("overview.availableCash"),money(Math.abs(f.availableCents)),"bills",
      issues ? `${issues} ${t("overview.toCheckViewReserves")}` : `${t("overview.cash")} ${money(m.cashBalanceCents)}`,shortfall],
    ["budget",spent>budget && budget?t("overview.overBudgetThisMonth"):t("overview.budgetLeftThisMonth"),budget ? money(Math.abs(m.budgetRemainingCents)) : t("overview.setBudget"),
      budget?"expenses":"budget",`${t("overview.used")} ${money(spent)}`,budget && spent>budget],
    ["navAccounts",t("overview.currentLiabilities"),money(m.totalDebtCents),"accounts",`${f.estimatedCreditCents ? t("overview.reserve30") : t("overview.due30")} ${money(f.creditCents)}`],
    ["rise",t("overview.investments"),money(investments),"accounts",m.dailyInvestmentCount ?
      `${t("overview.recordedToday")} ${money(m.dailyInvestmentPnlCents,true)}${pending ? " · "+pending+` ${t("overview.toCheck")}` : ""}` :
      m.referenceCount ? `${t("overview.valueChange")} `+money(m.referenceChangeCents,true) : pending ? t("overview.checkHoldingsOrPrices") : t("overview.viewReturnsCalendar")],
  ];
  const visibleStats = stats.filter((_,i) => show(["cash","budget","debt","investments"][i]));
  const goals = show("goals") ? reviewGoals.filter(g => g.worth_cents || g.surplus_cents) : [];
  const panels = ["charts","recent","extras"].filter(show);
  container.innerHTML = `
    <section class="balance-band">
      ${contours}
      <div class="balance-lead">
        <span>${t("overview.netWorth")} <small>${t("overview.cny")}</small></span>
        <strong class="num">${money(m.netWorthCents)}</strong>
        <div class="balance-meta">${change === null ? t("overview.saveSnapshotsOnDifferentDays") : `${t("overview.vs")} ${escapeHtml(m.prevSnapshotDate)} <b>${money(change,true)}</b>`}</div>
      </div>
      <div class="balance-side">
        <div><span>${t("overview.totalFunds")}</span><strong class="num">${money(m.totalFundsCents)}</strong></div>
        <div><span>${t("overview.inventory")}</span><strong class="num">${money(m.stockpileActiveValueCents)}</strong></div>
        <button type="button" id="hero-toggle-mode" title="${t("overview.changeInventoryValuation")}">${t("overview.basisName", {mode})} ${glyph("swap")}</button>
      </div>
      <button type="button" data-goto="history" class="snapshot-status">${glyph(m.hasTodaySnapshot?"check":"camera")} ${m.hasTodaySnapshot ? `${t("overview.savedToday")} `+escapeHtml(m.todaySnapshotUpdatedAt?.slice(11,16)) : t("overview.noSnapshotToday")} ${glyph("arrow")}</button>
    </section>
    <div class="home-review-tools">
      <button class="text-action" data-review="${today.slice(0,7)}">${glyph("budget")}${t("overview.monthlyReview")}</button>
      <button class="text-action" data-review="${today.slice(0,4)}">${t("overview.annualReview")}</button>
      <button class="text-action" id="home-layout">${glyph("sliders")}${homeLayout.compact ? t("overview.compactView") : t("overview.homeCards")}</button>
    </div>
    ${goals.map(g => `<button class="home-goal" data-review="${g.period}">
      <b>${g.period.length === 4 ? t("overview.annual") : t("overview.thisMonths")}${t("overview.goals")}</b>
      ${g.worth_cents ? `<span>${t("report.worth")} ${money(m.netWorthCents)} / ${money(g.worth_cents)}</span>` : ""}
      ${g.surplus_cents ? `<span>${t("overview.surplus")} ${money(goalSurplus[g.period])} / ${money(g.surplus_cents)}</span>` : ""}
      ${glyph("arrow")}</button>`).join("")}
    <div class="home-metrics review-count-${visibleStats.length}">
      ${visibleStats.map(([icon,label,value,tab,hint,warn])=>`<button type="button" class="card statistic" data-goto="${tab}">
        <span class="stat-label"><i>${glyph(icon)}</i>${label}${glyph("arrow")}</span>
        <strong class="num ${warn?"text-loss":""}">${value}</strong><span class="stat-hint">${hint}</span></button>`).join("")}
    </div>
    ${show("agenda") ? `<button type="button" class="agenda-link" data-goto="bills">
      ${glyph("calendar")}<b>${f.overdue ? f.overdue+` ${t("overview.overdue")}` : f.reminderCount ? t("overview.reminders", {count:f.reminderCount}) : t("overview.comingUp")}</b>
      <span>${next ? `${next.due_date===today?t("overview.today"):next.due_date.slice(5)} · ${escapeHtml(next.title)}` : issues ? t("overview.addBillsAndCheckReserves") : t("overview.addRepaymentsRentOrPaydays")}</span>
      ${next ? `<strong class="num">${next.kind==="income"?`${t("overview.receivable")} `:""}${money(next.remaining)}</strong>` : ""}
      ${glyph("arrow")}
    </button>` : ""}
    ${state.dashboard.archive?.missing || state.dashboard.archive?.failed ? `<button type="button" class="agenda-link" data-goto="history">
      ${glyph("history")}<b>${state.dashboard.archive.failed ? t("overview.snapshotFailedToday") : t("overview.missingDays", {count:state.dashboard.archive.missing})}</b>
      <span>${t("overview.checkSnapshotHistory")}</span>${glyph("arrow")}</button>` : ""}
    ${show("alerts") && m.woolExpiring ? `<button type="button" class="agenda-link" data-goto="wool">${glyph("navWool")}<b>${m.woolExpiring} ${t("overview.rewardsExpiring")}</b>
      <span>${t("overview.nextExpiry")} ${escapeHtml(m.woolFirstExpiry)}</span>${glyph("arrow")}</button>` : ""}
    ${show("alerts") && m.stockExpiring + m.stockExpired ? `<button type="button" class="agenda-link" data-goto="stockpile">${glyph("navStockpile")}<b>${t("overview.inventoryAlerts")}</b>
      <span>${t("overview.dueWithin",{due:m.stockExpiring,expired:m.stockExpired})}</span>${glyph("arrow")}</button>` : ""}
    <div class="home-grid ${panels.map(key => "with-"+key).join(" ")}">
      <section class="card trend-panel">
        <div class="panel-top"><h2>${t("overview.netWorthTrend")}</h2>
          <div class="intervals" role="group" aria-label="${t("overview.chartDateRange")}">
            ${["14","30","90","all"].map(key=>`<button type="button" data-chart-range="${key}" aria-pressed="${chartRange===key}">${key==="all"?t("overview.all"):key+t("overview.d")}</button>`).join("")}
          </div>
        </div>
        <div id="chart-mount"></div>
        <button class="text-action" data-goto="history">${t("overview.viewSnapshots")} ${glyph("arrow")}</button>
      </section>
      <section class="card allocation-panel">
        <div class="panel-top"><h2>${t("overview.assetMix")}</h2><button class="text-action" data-goto="flow">${t("nav.flow")} ${glyph("arrow")}</button></div>
        <div id="asset-donut-mount"></div>
      </section>
      <section class="card home-recent">
        <div class="panel-top"><h2>${t("overview.recentSpending")}</h2><button class="text-action" data-goto="expenses">${t("overview.allExpenses")} ${glyph("arrow")}</button></div>
        ${expenseRecords.length ? expenseRecords.slice(0,5).map(r=>`<div class="recent-line">
          <span class="category-chip">${escapeHtml(EXPENSE_CATEGORY_LABELS[r.category])}</span>
          <span>${escapeHtml(r.note || t("overview.noNote"))}</span>
          <time>${escapeHtml(r.expense_date.slice(5))}</time><b class="num">${money(-r.amount_cents)}</b>
        </div>`).join("") : `<div class="welcome-empty">${glyph("navExpenses")}<p>${t("overview.noExpensesThisMonth")}</p><button class="text-action" id="first-expense">${t("overview.addExpense")}</button></div>`}
      </section>
      <section class="card home-extras">
        <div class="panel-top"><h2>${t("overview.monthlyBudget")}</h2><button class="text-action" id="set-budget">${budget?t("overview.editBudget"):t("overview.setBudget")} ${glyph("arrow")}</button></div>
        <p class="budget-money">${budget ? (spent>budget?`${t("overview.overBy")} `:`${t("overview.remaining")} `)+money(Math.abs(budget-spent)) : t("overview.noBudgetSet")}</p>
        <div class="budget-line"><span style="width:${masked ? 0 : Math.min(100,ratio)}%;background:var(--${ratio>=85?"loss":"accent"})"></span></div>
        <div class="budget-copy">${budget ? `${t("overview.used")} ${masked ? "••" : ratio+"%"} ${t("overview.budget")} ${money(budget)}` : t("overview.setALimitToTrack")}</div>
        <button type="button" class="reward-row" data-goto="wool">${glyph("navWool")}<span>${t("overview.rewardsToday")}</span><b class="${pnlClass(m.woolTodayBalanceCents)}">${money(m.woolTodayBalanceCents,true)}</b>${glyph("arrow")}</button>
        <button type="button" class="reward-row" data-goto="stockpile">${glyph("navStockpile")}<span>${t("overview.inventoryGainOrLoss")}</span><b class="${pnlClass(m.stockpileUnrealizedPnlCents)}">${money(m.stockpileUnrealizedPnlCents,true)}</b>${glyph("arrow")}</button>
      </section>
    </div>`;

  const donut = container.querySelector("#asset-donut-mount");
  if (hasAssets) {
    renderDonutChart(donut, {
      centerLabel: t("overview.totalAssets"), masked,
      segments: assetRows.map(([label,valueCents,color])=>({label,valueCents,color})),
    });
  } else {
    donut.innerHTML = `<div class="welcome-empty"><span class="ring-empty">${glyph("wallet")}</span><p>${t("overview.addBalancesToSeeYour")}</p><button class="btn btn-secondary" id="first-balance">${t("overview.checkBalances")}</button></div>`;
    donut.querySelector("button").onclick = openQuickCheckinModal;
  }

  renderNetWorthChart(container.querySelector("#chart-mount"), rows, masked);
  if (!rows.length) {
    container.querySelector("#chart-mount").innerHTML = `<div class="welcome-empty">
      ${glyph("rise")}<p>${snapshots.length ? t("overview.noSnapshotsInThisRange") : t("overview.saveASnapshotToStart")}</p>
      <button class="btn btn-secondary" id="first-snapshot">${m.hasTodaySnapshot?t("nav.updateSnapshot"):t("nav.snapshot")}</button></div>`;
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
