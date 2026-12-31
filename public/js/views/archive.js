import { t } from "../i18n.js";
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
          <h2 class="card-title">${t("archive.assetsAndCashFlow")}</h2>
          <p class="card-subtitle">${t("archive.investmentsCashAndInventoryLess")}</p>
          <p class="card-subtitle" id="flow-help">${t("archive.solidLinesIndicateBalancesOr")}</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-flow">
          ${t("archive.resetLayout")}
        </button>
      </div>
      <div class="flow-stage" id="asset-flow-stage">
        <svg class="flow-svg" aria-hidden="true"></svg>

        <div class="flow-node" data-node-id="invest">
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-sky">${t("overview.investments")}</span>
            <button type="button" class="flow-node-link" data-goto="accounts" title="${t("archive.goToAccounts")}">→</button>
          </div>
          <div class="flow-node-val num">${formatMoney(
            metrics.stockBalanceCents + metrics.fundBalanceCents,
            { masked }
          )}</div>
          <div class="flow-node-meta num">${t("archive.returnToday")} ${chartChange(metrics.dailyInvestmentPnlCents, masked)}</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node" data-node-id="cash">
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-sky">${t("archive.liquidCash")}</span>
            <button type="button" class="flow-node-link" data-goto="accounts" title="${t("archive.goToAccounts")}">→</button>
          </div>
          <div class="flow-node-val num">${formatMoney(metrics.cashBalanceCents, {
            masked,
          })}</div>
          <div class="flow-node-meta">${t("archive.debitCardsWechatYueBao")}</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node" data-node-id="stockpile">
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-gain">${t("overview.inventory")}</span>
            <button type="button" class="flow-node-link" data-goto="stockpile" title="${t("archive.goToInventoryValuation")}">→</button>
          </div>
          <div class="flow-node-val num">${formatMoney(
            metrics.stockpileActiveValueCents,
            { masked }
          )}</div>
          <div class="flow-node-meta num">${t("archive.unrealized")} ${chartChange(metrics.stockpileUnrealizedPnlCents, masked)}</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node flow-node-hub" data-node-id="hub">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-hub">${t("archive.netWorth")}</span>
          </div>
          <div class="flow-node-val flow-node-val-lg num ${
            !masked && metrics.netWorthCents < 0 ? "text-loss" : ""
          }">${formatMoney(metrics.netWorthCents, { masked })}</div>
          <div class="flow-node-meta num">${t("archive.totalAssets")} ${formatMoney(
            metrics.totalFundsCents + metrics.stockpileActiveValueCents,
            { masked }
          )}</div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node" data-node-id="debt">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-loss">${t("archive.creditDebt")}</span>
            <button type="button" class="flow-node-link" data-goto="accounts" title="${t("archive.manageDebt")}">→</button>
          </div>
          <div class="flow-node-val num">${chartOutflow(metrics.totalDebtCents, masked)}</div>
          <div class="flow-node-meta">${t("archive.deductedFromAssets")}</div>
        </div>

        <div class="flow-node" data-node-id="expense">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-loss">${t("archive.spendingThisMonth")}</span>
            <button type="button" class="flow-node-link" data-goto="expenses" title="${t("archive.goToSpending")}">→</button>
          </div>
          <div class="flow-node-val num">${chartOutflow(metrics.expenseMonthTotalCents, masked)}</div>
          <div class="flow-node-meta num">${t("archive.rewardsReceived")} ${chartChange(metrics.woolTotalRealizedPnlCents, masked)}</div>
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
  const types = {auto:t("archive.automatic"),manual:t("archive.manual"),checkin:t("archive.reconciliation")};
  const statuses = {saved:t("archive.saved"),failed:t("archive.failed"),deleted:t("archive.deleted")};
  container.innerHTML = `
    <div class="archive-caption"><span>${t("archive.reviewPastAssetsLiabilitiesAnd")}</span>
      <button class="btn btn-secondary" id="btn-custom-snapshot">${icons.plus} ${t("archive.backdateSnapshot")}</button></div>
    ${archive.missing || archive.recent.length ? `<section class="card archive-health">
      ${archive.failed ? `<div role="alert">${t("archive.todaysSnapshotFailed")}${archive.todaySaved ? t("archive.yourPreviousSnapshotWasKept") : ""}${archive.recent[0]?.method==="checkin" ?
        t("archive.checkTheBalancesAgain") : t("archive.tryAgainWithCurrentBalances")} <button class="btn btn-secondary" id="retry-snapshot">${archive.recent[0]?.method==="checkin" ? t("archive.checkAgain") : t("archive.retrySnapshot")}</button></div>` : ""}
      ${archive.missing ? `<details open><summary>${t("overview.missingDays", {count:archive.missing})}</summary>
        <p>${t("archive.showingUpTo8Recent")}</p>
        <div class="archive-gaps">${archive.gaps.map(g=>`<button type="button" class="text-action" data-gap="${g.to}">
          ${g.from}${g.from===g.to ? "" : ` ${t("review.to")} `+g.to} ${t("archive.backfill")}</button>`).join("")}</div></details>` : ""}
      ${archive.recent.length ? `<details><summary>${t("archive.recentSnapshotHistory")} ${archive.recent[0].archive_date} ${statuses[archive.recent[0].status]}</summary>
      ${archive.recent.map(r=>`<p>${r.archive_date} · ${types[r.method]} · ${statuses[r.status]} · ${r.attempts} ${t("archive.actions")} ${escapeHtml(r.updated_at)}</p>`).join("")}</details>` : ""}
    </section>` : ""}
    <!-- 每日快照历史明细表 -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">${t("archive.dailySnapshots")}</h2>
          <p class="card-subtitle">${t("archive.originalValuesAreShownCompare")}</p>
        </div>
        ${
          count > 0
            ? `<div class="header-controls">
                <div class="segmented segmented-sm" role="group" aria-label="${t("archive.snapshotRange")}">
                  <button type="button" class="segmented-btn ${
                    state.snapshotRange === "7" ? "active" : ""
                  }" data-snapshot-range="7">${t("wool.last7Days")}</button>
                  <button type="button" class="segmented-btn ${
                    state.snapshotRange === "30" ? "active" : ""
                  }" data-snapshot-range="30">${t("wool.last30Days")}</button>
                  <button type="button" class="segmented-btn ${
                    state.snapshotRange === "all" ? "active" : ""
                  }" data-snapshot-range="all">${t("overview.all")}</button>
                </div>
                ${
                  snapshotMonths.length > 0
                    ? `<select id="snapshot-month-select" class="input select-sm" aria-label="${t("archive.filterByMonth")}">
                        <option value="">${t("archive.selectMonth")}</option>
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
  const snapshotRangeLabel = ({"7":t("wool.last7Days"),"30":t("wool.last30Days"),month:state.snapshotMonth+` ${t("review.monthly")}`})[state.snapshotRange] || t("archive.allRecords");
  const annotation = s => `<small class="archive-source">${snapshotOrigin(s)}${s.revision ? ` ${t("archive.updated")}` : ""}${s.changes.length ? ` ${t("archive.transactionsRevised")}` : ""}</small>`;
  container.innerHTML = `
      ${
        count === 0
          ? `<div class="empty-box">${t("archive.noSnapshotsYetSaveTodays")}</div>`
          : `<div class="snapshot-summary-bar" role="status" tabindex="-1">
              <span class="text-muted">${t("archive.view")}<strong style="color:var(--ink);">${escapeHtml(
                snapshotRangeLabel
              )}</strong> ${t("archive.showing")} <span class="num">${totalFilteredSnapshots}</span> ${t("archive.entriesTotal")} <span class="num">${
                count
              }</span> ${t("archive.entries")}</span>
              ${
                rangeDeltaCents !== null
                  ? `<span class="num text-muted">${t("archive.changeInNetWorth")}<strong class="${pnlClass(
                      rangeDeltaCents
                    )}">${formatMoney(rangeDeltaCents, {
                      masked,
                      showSign: true,
                    })}</strong></span>`
                  : ""
              }
            </div>
            ${!page.total ? `<div class="empty-box">${t("archive.noSnapshotsForThisPeriod")}</div>` : ""}
            <div class="table-wrap scroll-box desktop-table-only">
              <table class="clean-table table-compact">
                <thead>
                  <tr>
                    <th>${t("report.date")}</th>
                    <th class="right">${t("archive.netWorthLabel")}</th>
                    <th class="right">${t("archive.change")}</th>
                    <th class="right">${t("overview.totalFunds")}</th>
                    <th class="right">${t("accounts.totalLiabilities")}</th>
                    <th class="right">${t("archive.inventoryBasis")}</th>
                    <th class="right">${t("archive.return")}</th>
                    <th class="right">${t("chart.dailySpending")}</th>
                    <th class="right">${t("archive.netRewards")}</th>
                    <th class="right">${t("investments.action")}</th>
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
                              ? `<span class="pill pill-neutral" style="margin-left:6px;padding:1px 7px;font-size:11px;">${t("chart.today")}</span>`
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
                                  ? `<div class="text-subtle" style="font-size:11px;">${t("overview.vs")} ${escapeHtml(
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
                          s.stockpile_mode_used === "market" ? t("overview.currentValue") : t("overview.cost")
                        }</div>
                      </td>
                      <td class="right num ${pnlClass(s.daily_investment_pnl_cents)}">
                        ${s.origin==="backfill" ? t("report.unknown") : formatMoney(s.daily_investment_pnl_cents, { masked, showSign: true })}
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
                        }" title="${t("archive.viewSnapshotDetails")}" style="margin-right:4px;">${t("report.detail")}</button>
                        <button type="button" class="btn btn-danger-ghost btn-sm" data-del-snapshot="${
                          s.id
                        }" aria-label="${t("archive.deleteSnapshot")}" title="${t("archive.deleteSnapshot")}">${icons.trash}</button>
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
                          ? `<span class="pill pill-neutral" style="padding:1px 6px;font-size:10.5px;">${t("chart.today")}</span>`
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
                    ${s.prev_snapshot_date ? `<span>${t("overview.vs")} ${s.prev_snapshot_date}</span>` : ""}
                    <span>${t("archive.funds")} ${formatMoney(s.total_funds_cents, { masked })}</span>
                    <span class="${s.total_debt_cents > 0 ? "text-loss" : ""}">${t("report.debt")} ${formatMoney(
                      s.total_debt_cents,
                      { masked }
                    )}</span>
                    <span>${t("archive.inventory")} ${formatMoney(s.stockpile_value_cents, { masked })}</span>
                  </div>
                  <div class="mobile-record-foot">
                    <div class="mobile-record-sub num">
                      <span>${t("archive.returnLabel")} <strong class="${pnlClass(s.daily_investment_pnl_cents)}">${s.origin==="backfill" ? t("report.unknown") : formatMoney(
                        s.daily_investment_pnl_cents,
                        { masked, showSign: true }
                      )}</strong></span>
                      ${
                        s.daily_expense_cents ? `<span>${t("cash.expense")} <strong>${formatMoney(-s.daily_expense_cents,{masked,showSign:true})}</strong></span>` : ""
                      }
                    </div>
                    <div class="mobile-record-actions">
                      <button type="button" class="btn btn-secondary btn-sm" data-view-snapshot="${s.id}">${t("report.detail")}</button>
                      <button type="button" class="btn btn-danger-ghost btn-sm" data-del-snapshot="${s.id}" aria-label="${t("archive.deleteSnapshot")}" title="${t("archive.deleteSnapshot")}">${icons.trash}</button>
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
        title: t("archive.deleteThisSnapshot"),
        message: t("archive.thisAlsoRemovesTheOriginal"),
        confirmText: t("expenses.delete"),
      });
      if (!ok) return;
      try {
        await apiFetch(`/api/snapshots?id=${id}`, { method: "DELETE" });
        showToast(t("archive.snapshotDeleted"));
        await appActions.refreshPage("history");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}
