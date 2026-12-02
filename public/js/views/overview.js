import { apiFetch } from "../api.js";
import { renderDonutChart, renderNetWorthChart } from "../chart.js";
import { mountAssetFlowGraph, mountSpatialHeroCard } from "../effects.js";
import { escapeHtml, formatMoney, pillClassForDelta, pnlClass } from "../format.js";
import { icons } from "../icons.js";
import { openCustomSnapshotModal, openSnapshotDetailModal } from "../modals/system.js";
import { SNAPSHOT_PAGE_SIZE, appActions, setEffectCleanup, state } from "../state.js";
import { bindSafeClick, confirmDialog, showToast } from "../ui.js";

export function renderOverviewTab(container) {
  const { metrics, snapshots, today } = state.dashboard;
  const masked = state.masked;
  const modeLabel = metrics.valuationMode === "market" ? "当前估值" : "成本价";

  const grossPositive = Math.max(
    metrics.totalFundsCents + metrics.stockpileActiveValueCents,
    1
  );
  const fundsPct = Math.round((metrics.totalFundsCents / grossPositive) * 100);
  const stockpilePct = Math.max(0, 100 - fundsPct);

  const deltaPillHtml =
    metrics.netWorthChangeCents !== null
      ? `<span class="pill num ${pillClassForDelta(metrics.netWorthChangeCents)}">
          ${formatMoney(metrics.netWorthChangeCents, { masked, showSign: true })}
          <span>· 较 ${escapeHtml((metrics.prevSnapshotDate || "").slice(5))} 快照</span>
        </span>`
      : `<span class="pill pill-neutral">保存两日以上快照后自动对比较昨日变化</span>`;

  const reversedSnapshots = [...snapshots].reverse();

  // 走势图按时间范围裁剪（按时间升序取最近 N 条）
  const chartSnapshots =
    state.chartRange === "all"
      ? snapshots
      : snapshots.slice(-Number(state.chartRange || 30));

  // 快照明细：提取可用月份列表（降序）
  const snapshotMonths = [];
  const monthSet = new Set();
  for (const s of reversedSnapshots) {
    const ym = String(s.snapshot_date || "").slice(0, 7);
    if (ym && !monthSet.has(ym)) {
      monthSet.add(ym);
      snapshotMonths.push(ym);
    }
  }

  // 若选中的月份已不存在，回退到近 7 天
  if (
    state.snapshotRange === "month" &&
    (!state.snapshotMonth || !monthSet.has(state.snapshotMonth))
  ) {
    state.snapshotRange = "7";
    state.snapshotMonth = "";
    state.snapshotPage = 1;
  }

  let filteredSnapshots = reversedSnapshots;
  let snapshotRangeLabel = "全部记录";
  if (state.snapshotRange === "7") {
    filteredSnapshots = reversedSnapshots.slice(0, 7);
    snapshotRangeLabel = "近 7 天";
  } else if (state.snapshotRange === "30") {
    filteredSnapshots = reversedSnapshots.slice(0, 30);
    snapshotRangeLabel = "近 30 天";
  } else if (state.snapshotRange === "month" && state.snapshotMonth) {
    filteredSnapshots = reversedSnapshots.filter((s) =>
      String(s.snapshot_date || "").startsWith(state.snapshotMonth)
    );
    snapshotRangeLabel = `${state.snapshotMonth} 月度`;
  }

  const totalFilteredSnapshots = filteredSnapshots.length;
  const totalSnapshotPages = Math.max(
    1,
    Math.ceil(totalFilteredSnapshots / SNAPSHOT_PAGE_SIZE)
  );
  if (state.snapshotPage > totalSnapshotPages) {
    state.snapshotPage = totalSnapshotPages;
  }
  if (state.snapshotPage < 1) {
    state.snapshotPage = 1;
  }
  const pageStartIdx = (state.snapshotPage - 1) * SNAPSHOT_PAGE_SIZE;
  const pagedSnapshots = filteredSnapshots.slice(
    pageStartIdx,
    pageStartIdx + SNAPSHOT_PAGE_SIZE
  );
  const rangeDeltaCents =
    filteredSnapshots.length >= 2
      ? filteredSnapshots[0].net_worth_cents -
        filteredSnapshots[filteredSnapshots.length - 1].net_worth_cents
      : null;

  container.innerHTML = `
    <!-- 第 1 行：首屏 Bento 双区（左 Hero 主卡 + 右 3 张紧凑独立流量卡） -->
    <section class="bento-hero-row">
      <div class="spatial-hero-stage">
        <section class="card hero-card spatial-hero" id="hero-spatial-card">
        <div class="hero-spatial-sheen" aria-hidden="true"></div>
        <div class="hero-spatial-orb ${
          metrics.netWorthCents < 0 ? "is-loss" : ""
        }" aria-hidden="true">
          <div class="hero-spatial-orb-shadow"></div>
          <div class="hero-spatial-orb-core"></div>
        </div>
        <div class="hero-top hero-layer-front">
        <div>
          <div class="hero-eyebrow">
            <span>当前净资产</span>
            <span class="pill pill-neutral pill-clickable" id="hero-toggle-mode" title="点击切换囤货计入净资产的统计口径">
              囤货按${modeLabel}计入 ${icons.swap}
            </span>
          </div>
          <div class="hero-networth num ${
            metrics.netWorthCents < 0 ? "text-loss" : ""
          }">${formatMoney(metrics.netWorthCents, { masked })}</div>
          <div class="hero-delta-row">
            ${deltaPillHtml}
            <span class="text-subtle" style="font-size:12px;">
              公式：资金总额 − 负债总额 + 囤货(${modeLabel})
            </span>
          </div>
        </div>

        <div style="text-align:right;">
          <div class="text-subtle" style="font-size:12px;">今日快照状态</div>
          <div style="margin-top:4px;font-size:13px;font-weight:500;color:${
            metrics.hasTodaySnapshot ? "var(--gain)" : "var(--muted)"
          };">
            ${metrics.hasTodaySnapshot ? "今日已归档" : "今日待归档"}
          </div>
          ${
            metrics.todaySnapshotUpdatedAt
              ? `<div class="num text-subtle" style="font-size:11.5px;margin-top:2px;">更新于 ${escapeHtml(
                  metrics.todaySnapshotUpdatedAt.slice(11, 16)
                )}</div>`
              : ""
          }
        </div>
      </div>

      <div class="ratio-bar hero-layer-mid" title="资产结构：资金账户 ${fundsPct}% / 囤货 ${stockpilePct}%">
        <div class="ratio-seg-funds" style="width:${fundsPct}%"></div>
        <div class="ratio-seg-stockpile" style="width:${stockpilePct}%"></div>
      </div>

      <div class="formula-strip hero-layer-mid">
        <div class="formula-item">
          <div class="formula-label">
            <span>资金总额</span>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="accounts" style="padding:2px 6px;font-size:11.5px;">管理 →</button>
          </div>
          <div class="formula-value num">${formatMoney(metrics.totalFundsCents, {
            masked,
          })}</div>
          <div class="formula-meta num">
            投资 ${formatMoney(metrics.stockBalanceCents + metrics.fundBalanceCents, {
              masked,
            })} · 现金 ${formatMoney(metrics.cashBalanceCents, { masked })}
          </div>
        </div>

        <div class="formula-item">
          <div class="formula-label">
            <span>− 负债总额</span>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="accounts" style="padding:2px 6px;font-size:11.5px;">管理 →</button>
          </div>
          <div class="formula-value num ${
            metrics.totalDebtCents > 0 ? "text-loss" : ""
          }">${
    metrics.totalDebtCents > 0
      ? "-" + formatMoney(metrics.totalDebtCents, { masked })
      : formatMoney(0, { masked })
  }</div>
          <div class="formula-meta num">
            信用卡总授信 ${formatMoney(metrics.totalCreditLimitCents, {
              masked,
            })}（仅展示，不计负债）
          </div>
        </div>

        <div class="formula-item">
          <div class="formula-label">
            <span>+ 囤货总额（${modeLabel}）</span>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="stockpile" style="padding:2px 6px;font-size:11.5px;">切换/管理 →</button>
          </div>
          <div class="formula-value num">${formatMoney(
            metrics.stockpileActiveValueCents,
            { masked }
          )}</div>
          <div class="formula-meta num">
            账面浮盈亏 <span class="${pnlClass(
              metrics.stockpileUnrealizedPnlCents
            )}">${formatMoney(metrics.stockpileUnrealizedPnlCents, {
    masked,
    showSign: true,
  })}</span>
          </div>
        </div>
      </div>
      </section>
      </div>

      <!-- 右侧：今日独立流量指标（紧凑竖排，不与净资产变化混同） -->
      <div class="bento-flow-stack">
        <div class="card card-compact">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span class="text-muted" style="font-size:12px;font-weight:500;">当日投资盈亏（股票 + 基金）</span>
            <span class="pill pill-neutral" style="font-size:11px;padding:1px 7px;">独立展示</span>
          </div>
          <div class="metric-big num ${pnlClass(metrics.dailyInvestmentPnlCents)}">
            ${formatMoney(metrics.dailyInvestmentPnlCents, { masked, showSign: true })}
          </div>
          <div class="metric-foot num">
            <span>股票：<strong class="${pnlClass(
              metrics.stockDailyPnlCents
            )}">${formatMoney(metrics.stockDailyPnlCents, {
    masked,
    showSign: true,
  })}</strong></span>
            <span>基金：<strong class="${pnlClass(
              metrics.fundDailyPnlCents
            )}">${formatMoney(metrics.fundDailyPnlCents, {
    masked,
    showSign: true,
  })}</strong></span>
          </div>
        </div>

        <div class="card card-compact">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span class="text-muted" style="font-size:12px;font-weight:500;">今日消费支出</span>
            <button type="button" class="btn btn-ghost btn-sm" data-goto="expenses" style="padding:2px 6px;font-size:11.5px;">记一笔 →</button>
          </div>
          <div class="metric-big num ${metrics.expenseTodayCents > 0 ? "text-loss" : ""}">
            ${
              metrics.expenseTodayCents > 0
                ? "-" + formatMoney(metrics.expenseTodayCents, { masked })
                : formatMoney(0, { masked })
            }
          </div>
          <div class="metric-foot num">
            <span>本月已花：<strong>${formatMoney(metrics.expenseMonthTotalCents, {
              masked,
            })}</strong></span>
            <span>日常日均：<strong>${formatMoney(metrics.expenseMonthDailyAvgCents, {
              masked,
            })}</strong></span>
          </div>
        </div>

        <div class="card card-compact">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span class="text-muted" style="font-size:12px;font-weight:500;">羊毛当日结余（已兑现盈亏）</span>
            <span class="pill pill-neutral" style="font-size:11px;padding:1px 7px;">不计净资产</span>
          </div>
          <div class="metric-big num ${pnlClass(metrics.woolTodayBalanceCents)}">
            ${formatMoney(metrics.woolTodayBalanceCents, { masked, showSign: true })}
          </div>
          <div class="metric-foot num">
            <span>累计落袋：<strong class="${pnlClass(
              metrics.woolTotalRealizedPnlCents
            )}">${formatMoney(metrics.woolTotalRealizedPnlCents, {
    masked,
    showSign: true,
  })}</strong></span>
            <span>待用面值：<strong>${formatMoney(metrics.woolPendingFaceValueCents, {
              masked,
            })}</strong></span>
          </div>
        </div>
      </div>
    </section>

    <!-- 第 2 行：双核心图表并排（资产结构分布环形图 + 每日净资产趋势） -->
    <section class="bento-charts-row">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">资产结构分布</h2>
            <p class="card-subtitle">悬停或点击图例查看各类正资产（${modeLabel}）占比</p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-goto="accounts">管理账户 →</button>
        </div>
        <div id="asset-donut-mount"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">每日净资产趋势</h2>
            <p class="card-subtitle">悬停数据点查看当日快照详情与口径</p>
          </div>
          <div class="header-controls">
            <div class="segmented segmented-sm" role="group" aria-label="走势图时间范围">
              <button type="button" class="segmented-btn ${
                state.chartRange === "14" ? "active" : ""
              }" data-chart-range="14">14天</button>
              <button type="button" class="segmented-btn ${
                state.chartRange === "30" ? "active" : ""
              }" data-chart-range="30">30天</button>
              <button type="button" class="segmented-btn ${
                state.chartRange === "90" ? "active" : ""
              }" data-chart-range="90">90天</button>
              <button type="button" class="segmented-btn ${
                state.chartRange === "all" ? "active" : ""
              }" data-chart-range="all">全部</button>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-custom-snapshot">
              ${icons.plus} 补录快照
            </button>
          </div>
        </div>
        <div id="chart-mount"></div>
      </div>
    </section>

    <!-- 资产结构与资金流向（弹性贝塞尔节点光流） -->
    <section class="card flow-card">
      <div class="card-header">
        <div>
          <h2 class="card-title">资产结构与资金流向</h2>
          <p class="card-subtitle">支持拖动任意节点自由排布，曲线保持切线顺滑；光点示意资产汇总与负债消费去向</p>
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
          <div class="flow-node-meta num">今日盈亏 <span class="${pnlClass(
            metrics.dailyInvestmentPnlCents
          )}">${formatMoney(metrics.dailyInvestmentPnlCents, {
            masked,
            showSign: true,
          })}</span></div>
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
          <div class="flow-node-meta num">浮盈亏 <span class="${pnlClass(
            metrics.stockpileUnrealizedPnlCents
          )}">${formatMoney(metrics.stockpileUnrealizedPnlCents, {
            masked,
            showSign: true,
          })}</span></div>
          <span class="flow-port flow-port-out" aria-hidden="true"></span>
        </div>

        <div class="flow-node flow-node-hub" data-node-id="hub">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-hub">当前净资产枢纽</span>
          </div>
          <div class="flow-node-val flow-node-val-lg num ${
            metrics.netWorthCents < 0 ? "text-loss" : ""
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
          <div class="flow-node-val num ${
            metrics.totalDebtCents > 0 ? "text-loss" : ""
          }">${
            metrics.totalDebtCents > 0
              ? "-" + formatMoney(metrics.totalDebtCents, { masked })
              : formatMoney(0, { masked })
          }</div>
          <div class="flow-node-meta">从正资产中扣减</div>
        </div>

        <div class="flow-node" data-node-id="expense">
          <span class="flow-port flow-port-in" aria-hidden="true"></span>
          <div class="flow-node-head">
            <span class="flow-node-tag flow-tag-loss">本月消费</span>
            <button type="button" class="flow-node-link" data-goto="expenses" title="前往每日消费">→</button>
          </div>
          <div class="flow-node-val num ${
            metrics.expenseMonthTotalCents > 0 ? "text-loss" : ""
          }">${
            metrics.expenseMonthTotalCents > 0
              ? "-" + formatMoney(metrics.expenseMonthTotalCents, { masked })
              : formatMoney(0, { masked })
          }</div>
          <div class="flow-node-meta num">羊毛落袋 <span class="${pnlClass(
            metrics.woolTotalRealizedPnlCents
          )}">${formatMoney(metrics.woolTotalRealizedPnlCents, {
            masked,
            showSign: true,
          })}</span></div>
        </div>
      </div>
    </section>

    <!-- 每日快照历史明细表 -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">每日资产快照记录</h2>
          <p class="card-subtitle">同日多次保存自动覆盖更新；每晚 23 点档系统将自动兜底归档当日快照</p>
        </div>
        ${
          reversedSnapshots.length > 0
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
      ${
        reversedSnapshots.length === 0
          ? `<div class="empty-box">暂无快照记录。点击右上角「记录今日快照」生成你的第一条资产基准线。</div>`
          : `<div class="snapshot-summary-bar">
              <span class="text-muted">当前视图：<strong style="color:var(--ink);">${escapeHtml(
                snapshotRangeLabel
              )}</strong> · 共 <span class="num">${totalFilteredSnapshots}</span> 条（总计 <span class="num">${
                reversedSnapshots.length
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
                          ${escapeHtml(s.snapshot_date)}
                          ${
                            s.snapshot_date === today
                              ? `<span class="pill pill-neutral" style="margin-left:6px;padding:1px 7px;font-size:11px;">今日</span>`
                              : ""
                          }
                        </div>
                        ${
                          s.note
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
                        ${formatMoney(s.daily_investment_pnl_cents, { masked, showSign: true })}
                      </td>
                      <td class="right num ${
                        Number(s.daily_expense_cents || 0) > 0 ? "text-loss" : ""
                      }">
                        ${
                          Number(s.daily_expense_cents || 0) > 0
                            ? "-" + formatMoney(s.daily_expense_cents, { masked })
                            : formatMoney(0, { masked })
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
                        }" title="删除该日快照">${icons.trash}</button>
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
                      <span class="num mobile-record-title">${escapeHtml(s.snapshot_date)}</span>
                      ${
                        s.snapshot_date === today
                          ? `<span class="pill pill-neutral" style="padding:1px 6px;font-size:10.5px;">今日</span>`
                          : ""
                      }
                      ${
                        s.note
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
                    <span>资金 ${formatMoney(s.total_funds_cents, { masked })}</span>
                    <span class="${s.total_debt_cents > 0 ? "text-loss" : ""}">负债 ${formatMoney(
                      s.total_debt_cents,
                      { masked }
                    )}</span>
                    <span>囤货 ${formatMoney(s.stockpile_value_cents, { masked })}</span>
                  </div>
                  <div class="mobile-record-foot">
                    <div class="mobile-record-sub num">
                      <span>盈亏 <strong class="${pnlClass(s.daily_investment_pnl_cents)}">${formatMoney(
                        s.daily_investment_pnl_cents,
                        { masked, showSign: true }
                      )}</strong></span>
                      ${
                        Number(s.daily_expense_cents || 0) > 0
                          ? `<span>消费 <strong class="text-loss">-${formatMoney(s.daily_expense_cents, {
                              masked,
                            })}</strong></span>`
                          : ""
                      }
                    </div>
                    <div class="mobile-record-actions">
                      <button type="button" class="btn btn-secondary btn-sm" data-view-snapshot="${s.id}">明细</button>
                      <button type="button" class="btn btn-danger-ghost btn-sm" data-del-snapshot="${s.id}" title="删除该日快照">${icons.trash}</button>
                    </div>
                  </div>
                </div>`
                )
                .join("")}
            </div>
            ${
              filteredSnapshots.length > 6
                ? `<div class="scroll-hint num"><span>共 ${filteredSnapshots.length} 条快照记录</span><span>框内上下滑动查看全部</span></div>`
                : ""
            }`
      }
    </section>
  `;

  renderDonutChart(container.querySelector("#asset-donut-mount"), {
    centerLabel: "正资产合计",
    masked,
    emptyText: "录入股票、基金、现金或囤货后，这里将展示资产配置占比。",
    segments: [
      { label: "股票持仓", valueCents: metrics.stockBalanceCents, color: "#1e40af" },
      { label: "公募基金", valueCents: metrics.fundBalanceCents, color: "#0284c7" },
      { label: "现金/储蓄", valueCents: metrics.cashBalanceCents, color: "#059669" },
      { label: `囤货 (${modeLabel})`, valueCents: metrics.stockpileActiveValueCents, color: "#d97706" },
    ],
  });

  renderNetWorthChart(
    container.querySelector("#chart-mount"),
    chartSnapshots,
    masked
  );

  setEffectCleanup("heroSpatial", mountSpatialHeroCard(
    container.querySelector("#hero-spatial-card")
  ));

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

  container.querySelectorAll("[data-chart-range]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.chartRange = btn.getAttribute("data-chart-range");
      renderOverviewTab(container);
    });
  });

  container.querySelectorAll("[data-snapshot-range]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.snapshotRange = btn.getAttribute("data-snapshot-range");
      state.snapshotMonth = "";
      state.snapshotPage = 1;
      renderOverviewTab(container);
    });
  });

  const monthSelect = container.querySelector("#snapshot-month-select");
  if (monthSelect) {
    monthSelect.addEventListener("change", () => {
      const val = monthSelect.value;
      if (val) {
        state.snapshotRange = "month";
        state.snapshotMonth = val;
      } else {
        state.snapshotRange = "7";
        state.snapshotMonth = "";
      }
      state.snapshotPage = 1;
      renderOverviewTab(container);
    });
  }

  const prevBtn = container.querySelector("#btn-snap-prev");
  if (prevBtn) {
    prevBtn.addEventListener("click", () => {
      if (state.snapshotPage > 1) {
        state.snapshotPage -= 1;
        renderOverviewTab(container);
      }
    });
  }

  const nextBtn = container.querySelector("#btn-snap-next");
  if (nextBtn) {
    nextBtn.addEventListener("click", () => {
      if (state.snapshotPage < totalSnapshotPages) {
        state.snapshotPage += 1;
        renderOverviewTab(container);
      }
    });
  }

  container.querySelector("#hero-toggle-mode").addEventListener("click", async () => {
    const nextMode = metrics.valuationMode === "cost" ? "market" : "cost";
    await appActions.toggleValuationMode(nextMode);
  });

  container.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.getAttribute("data-goto");
      appActions.renderMainApp();
    });
  });

  container.querySelector("#btn-custom-snapshot").addEventListener("click", () => {
    openCustomSnapshotModal();
  });

  container.querySelectorAll("[data-view-snapshot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-view-snapshot"));
      const snap = snapshots.find((x) => Number(x.id) === id);
      if (snap) openSnapshotDetailModal(snap);
    });
  });

  container.querySelectorAll("[data-del-snapshot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-snapshot");
      const ok = await confirmDialog({
        title: "删除该日期的资产快照？",
        message: "删除后相邻日期的较前次变化将自动重新计算。",
        confirmText: "确认删除",
      });
      if (!ok) return;
      const prevSnaps = state.dashboard.snapshots;
      state.dashboard.snapshots = prevSnaps.filter((x) => String(x.id) !== String(id));
      renderOverviewTab(container);
      showToast("快照已删除");
      try {
        await apiFetch(`/api/snapshots?id=${id}`, { method: "DELETE" });
        await appActions.refreshDashboard();
      } catch (err) {
        state.dashboard.snapshots = prevSnaps;
        renderOverviewTab(container);
        showToast(err.message, true);
      }
    });
  });
}
