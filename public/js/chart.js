import { t } from "./i18n.js";
import { deltaArrow, escapeHtml, formatMoney, pnlClass } from "./format.js";

// 外层 SVG 使用 CSS 像素，只有曲线路径随容器缩放。日期和数据点共用横坐标。
function dateTicks(dates, xAt, endLabel) {
  const last = dates.length - 1;
  const indices = new Set([0, last]);
  if (last >= 2) indices.add(Math.round(last / 2));
  if (last >= 4) {
    indices.add(Math.round(last / 4));
    indices.add(Math.round(last * 3 / 4));
  }
  return [...indices].sort((a, b) => a - b).map((i) => {
    const edge = last > 0 && (i === 0 || i === last);
    const anchor = !edge ? "middle" : i === 0 ? "start" : "end";
    const extra = !edge && i !== Math.round(last / 2);
    const label = i === last && endLabel ? endLabel : dates[i].slice(5);
    return `<text class="chart-tick num${extra ? " chart-tick-extra" : ""}" x="${xAt(i)}%" y="190"
      text-anchor="${anchor}">${escapeHtml(label)}</text>`;
  }).join("");
}

function renderTrend(container, { title, calloutId, svgClass, dates, endLabel, initial, xAt, plot, describe }) {
  const last = dates.length - 1;
  const controls = last > 0 ? `
    <div class="chart-controls">
      <button type="button" class="chart-step" data-step="-1" aria-label="${title}${t("chart.previousEntry")}">←</button>
      <span class="num chart-position"></span>
      <button type="button" class="chart-step" data-step="1" aria-label="${title}${t("chart.nextEntry")}">→</button>
    </div>` : "";
  container.innerHTML = `
    <div class="trend-chart">
      <div class="chart-heading">
        <div id="${calloutId}" class="chart-callout num" aria-atomic="true"></div>
        ${controls}
      </div>
      <div class="chart-plot" ${last > 0 ? `role="slider" tabindex="0" aria-label="${title}${t("chart.selectDate")}"
        aria-valuemin="1" aria-valuemax="${dates.length}" aria-describedby="${calloutId}-hint"` : ""}>
        <svg class="${svgClass}" width="100%" height="198" aria-hidden="true">
          ${plot}
          ${dateTicks(dates, xAt, endLabel)}
        </svg>
      </div>
      ${last > 0 ? `<div id="${calloutId}-hint" class="chart-hint">${t("chart.selectAPointOrUse")}</div>` : ""}
    </div>`;

  const chart = container.querySelector(".chart-plot");
  const callout = container.querySelector(".chart-callout");
  const position = container.querySelector(".chart-position");
  const buttons = container.querySelectorAll(".chart-step");
  const marks = chart.querySelectorAll("[data-idx]");
  let selected = initial;
  let shown = -1;
  function show(i) {
    if (shown === i) return;
    marks[shown]?.classList.remove("is-current");
    marks[i].classList.add("is-current");
    shown = i;
    callout.innerHTML = describe(i);
    if (!last) return;
    position.textContent = `${i + 1} / ${dates.length}`;
    chart.setAttribute("aria-valuenow", i + 1);
    const summary = callout.textContent.trim().replace(/\s+/g, " ");
    chart.setAttribute("aria-valuetext", summary.replaceAll(formatMoney(0, { masked: true }), t("chart.amountHidden")));
    buttons[0].setAttribute("aria-disabled", i === 0);
    buttons[1].setAttribute("aria-disabled", i === last);
  }
  show(selected);
  if (!last) return;

  function select(i) {
    selected = Math.max(0, Math.min(last, i));
    show(selected);
  }

  // 悬停只预览，离开时恢复点击或键盘选定的日期。
  for (const mark of marks) {
    const i = Number(mark.dataset.idx);
    mark.addEventListener("mouseenter", () => show(i));
    mark.addEventListener("click", () => select(i));
  }
  chart.addEventListener("mouseleave", () => show(selected));
  chart.addEventListener("focus", () => show(selected));
  chart.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const keys = {
      ArrowLeft: selected - 1, ArrowDown: selected - 1,
      ArrowRight: selected + 1, ArrowUp: selected + 1,
      Home: 0, End: last,
    };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    select(keys[event.key]);
  });
  for (const button of buttons) {
    button.addEventListener("focus", () => callout.setAttribute("aria-live", "polite"));
    button.addEventListener("blur", () => callout.removeAttribute("aria-live"));
    button.addEventListener("click", () => {
      select(selected + Number(button.dataset.step));
    });
  }
}

export function chartChange(cents, masked) {
  const direction = masked ? "" : deltaArrow(cents);
  return `<strong class="${masked ? "" : pnlClass(cents)}">${direction}${formatMoney(cents, { masked, showSign: true })}</strong>`;
}

export function chartOutflow(cents, masked) {
  return `<strong class="${!masked && cents > 0 ? "text-loss" : ""}">${formatMoney(-cents, { masked })}</strong>`;
}

function snapshotDetails(s, masked) {
  const change = s.net_worth_change_cents == null
    ? t("chart.firstSnapshot")
    : `${t("overview.vs")}${s.prev_snapshot_date ? " " + escapeHtml(s.prev_snapshot_date.slice(5)) : t("chart.previousSnapshot")} ${chartChange(s.net_worth_change_cents, masked)}`;
  return `
    <div class="chart-summary">
      <span>${escapeHtml(s.snapshot_date)}</span>
      <strong class="chart-amount">${formatMoney(s.net_worth_cents, { masked })}</strong>
      <span>${change}</span>
    </div>
    <div class="chart-breakdown">
      <span>${t("chart.investmentReturn")} ${chartChange(s.daily_investment_pnl_cents, masked)}</span>
      <span>${t("chart.dailySpending")} ${chartOutflow(s.daily_expense_cents || 0, masked)}</span>
      <span>${t("chart.netRewards")} ${chartChange(s.wool_daily_balance_cents, masked)}</span>
      <span>${t("chart.inventoryBasis")} ${s.stockpile_mode_used === "market" ? t("overview.currentValue") : t("overview.cost")}</span>
    </div>`;
}

export function renderNetWorthChart(container, snapshots, masked) {
  if (!container) return;
  if (!snapshots?.length) {
    container.innerHTML = `
      <div class="empty-box">
        <div style="font-weight:500;color:var(--ink);margin-bottom:4px;">${t("chart.noDailySnapshotsYet")}</div>
        <div>${t("chart.enterYourBalancesAndSave")}</div>
      </div>`;
    return;
  }

  // 时间范围由总览选择器决定，避免将「90 天」和「全部」再次截成 30 条。
  const last = snapshots.length - 1;
  const values = snapshots.map((s) => Number(s.net_worth_cents));
  const min = Math.min(...values);
  const span = Math.max(...values) - min;
  // 按真实日期间隔定位，缺失日不补数据。
  const times = snapshots.map((s) => Date.parse(s.snapshot_date));
  const duration = times[last] - times[0];
  const xAt = (i) => duration ? (times[i] - times[0]) * 100 / duration : 50;
  const points = values.map((value, i) => ({
    x: xAt(i), y: span ? 150 - ((value - min) / span) * 124 : 88,
  }));
  const line = points.map(({ x, y }) => `${x},${y}`).join(" ");
  const edge = (i) => i <= 0 ? 0 : i > last ? 100 : (xAt(i - 1) + xAt(i)) / 2;
  const plot = `
    <defs>
      <linearGradient id="nwGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--chart-line)" stop-opacity="0.1"/>
        <stop offset="100%" stop-color="var(--chart-line)" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${[8, 88, 168].map((y) => `<line x2="100%" y1="${y}" y2="${y}" stroke="var(--chart-grid)" stroke-dasharray="${y === 168 ? "none" : "3 3"}"/>`).join("")}
    ${last ? `<svg viewBox="0 0 100 168" width="100%" height="168" preserveAspectRatio="none">
      <polygon points="${line} 100,168 0,168" fill="url(#nwGrad)"/>
      <polyline points="${line}" vector-effect="non-scaling-stroke" fill="none" stroke="var(--chart-line)" stroke-width="2" stroke-linejoin="round"/>
    </svg>` : ""}
    ${points.map(({ x, y }, i) => `
      <g class="nw-pt" data-idx="${i}">
        <line class="chart-cursor" x1="${x}%" x2="${x}%" y1="8" y2="168"/>
        <circle class="nw-dot" cx="${x}%" cy="${y}" r="${last > 30 ? 0 : 2.8}"/>
        <rect x="${edge(i)}%" width="${edge(i + 1) - edge(i)}%" height="100%" fill="transparent"/>
      </g>`).join("")}`;
  renderTrend(container, {
    title: t("chart.dailyNetWorth"), calloutId: "chart-callout", svgClass: "nw-svg", initial: last,
    dates: snapshots.map((s) => s.snapshot_date), xAt, plot,
    describe: (i) => snapshotDetails(snapshots[i], masked),
  });
}

const DONUT_PALETTE = [
  "#1e40af",
  "#059669",
  "#0284c7",
  "#d97706",
  "#7c3aed",
  "#e11d48",
  "#0d9488",
  "#64748b",
];

/**
 * 通用原生 SVG 交互环形图（资产结构分布 / 月度消费分类构成）
 */
export function renderDonutChart(
  container,
  {
    segments = [],
    totalCents = 0,
    centerLabel = t("chart.total"),
    masked = false,
    emptyText = t("chart.noData"),
    selectedKey = "",
    onSelect = null,
  }
) {
  if (!container) return;
  const activeSegs = segments.filter((s) => Number(s.valueCents) > 0);
  const sum =
    totalCents > 0
      ? totalCents
      : activeSegs.reduce((acc, s) => acc + Number(s.valueCents), 0);

  if (activeSegs.length === 0 || sum <= 0) {
    container.innerHTML = `<div class="empty-box" style="padding:20px 14px;">${escapeHtml(
      emptyText
    )}</div>`;
    return;
  }

  const size = 176;
  const r = 64;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;

  let offset = 0;
  const arcs = activeSegs.map((seg, idx) => {
    const val = Number(seg.valueCents);
    const ratio = val / sum;
    const len = ratio * circumference;
    const color = seg.color || DONUT_PALETTE[idx % DONUT_PALETTE.length];
    const item = {
      ...seg,
      val,
      pct: (ratio * 100).toFixed(1),
      color,
      dashArray: `${Math.max(0, len - 2).toFixed(2)} ${circumference.toFixed(2)}`,
      dashOffset: (-offset).toFixed(2),
    };
    offset += len;
    return item;
  });

  const selected = selectedKey
    ? arcs.findIndex((a) => String(a.key ?? a.label) === String(selectedKey))
    : -1;
  container.innerHTML = `
    <div class="donut-layout">
      <div class="donut-svg-wrap">
        <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-muted)" stroke-width="18"/>
          <g transform="rotate(-90 ${cx} ${cy})">
            ${arcs.map((a, i) => `
              <circle class="donut-seg" data-idx="${i}" cx="${cx}" cy="${cy}" r="${r}"
                fill="none" stroke="${a.color}" stroke-width="18"
                stroke-dasharray="${a.dashArray}" stroke-dashoffset="${a.dashOffset}"/>`).join("")}
          </g>
        </svg>
        <div class="donut-center num">
          <div class="donut-center-label"></div>
          <div class="donut-center-value"></div>
        </div>
      </div>
      <div class="donut-legend" role="group" aria-label="${escapeHtml(centerLabel)}${onSelect ? t("chart.filterByCategory") : t("chart.selectASegment")}">
        ${arcs.map((a, i) => `
          <button type="button" class="donut-legend-item" data-idx="${i}" aria-pressed="${i === selected}">
            <span class="donut-name">
              <span class="donut-dot" style="background:${a.color}" aria-hidden="true"></span>
              ${escapeHtml(a.label)}
            </span>
            <span class="donut-figures num">
              <strong>${formatMoney(a.val, { masked })}</strong>
              <span>${a.pct}%</span>
            </span>
          </button>`).join("")}
      </div>
    </div>`;

  const labelEl = container.querySelector(".donut-center-label");
  const valEl = container.querySelector(".donut-center-value");
  const segmentEls = container.querySelectorAll(".donut-seg");
  const buttons = container.querySelectorAll(".donut-legend-item");
  let pinned = selected;

  function highlight(index) {
    const target = arcs[index];
    labelEl.textContent = target ? `${target.label} · ${target.pct}%` : centerLabel;
    valEl.textContent = formatMoney(target ? target.val : sum, { masked });
    segmentEls.forEach((el, i) => {
      el.setAttribute("stroke-width", target ? (i === index ? "22" : "16") : "18");
      el.style.opacity = !target || i === index ? "1" : "0.45";
      buttons[i].classList.toggle("active", i === index);
    });
  }
  function activate(index) {
    if (onSelect) {
      const restoreFocus = document.activeElement === buttons[index];
      onSelect(arcs[index]);
      // 分类筛选可能同步重建整个消费页。仅在图例原本有焦点时归还焦点。
      if (restoreFocus && !container.isConnected && container.id) {
        document.getElementById(container.id)?.querySelectorAll(".donut-legend-item")[index]?.focus({ preventScroll: true });
      }
      return;
    }
    pinned = pinned === index ? -1 : index;
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", i === pinned));
    highlight(pinned);
  }
  highlight(pinned);
  buttons.forEach((button, i) => {
    for (const el of [button, segmentEls[i]]) {
      el.addEventListener("mouseenter", () => highlight(i));
      el.addEventListener("mouseleave", () => highlight(pinned));
      el.addEventListener("click", () => activate(i));
    }
    button.addEventListener("focus", () => highlight(i));
    button.addEventListener("blur", () => highlight(pinned));
  });
}

export function expenseChartDays(records, today) {
  const days = [];
  const baseDate = new Date(`${today}T00:00:00Z`);
  for (let i = 13; i >= 0; i--) {
    const d = new Date(baseDate);
    d.setUTCDate(d.getUTCDate() - i);
    const iso = d.toISOString().slice(0, 10);
    days.push({ date: iso, totalCents: 0, count: 0 });
  }
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const r of records) {
    const bucket = byDate.get(r.expense_date);
    if (bucket) {
      bucket.totalCents += Number(r.amount_cents || 0);
      bucket.count += Number(r.cnt ?? 1);
    }
  }

  return days;
}

export function renderExpenseBarChart(container, { records = [], today, masked = false }) {
  if (!container) return;
  const days = expenseChartDays(records, today);
  const total14 = days.reduce((acc, d) => acc + d.totalCents, 0);
  if (total14 <= 0) {
    container.innerHTML = `<div class="empty-box" style="padding:28px 14px;">${t("chart.noSpendingInThePast")}</div>`;
    return;
  }

  const xAt = (i) => (i + 0.5) * 100 / days.length;
  const maxCents = Math.max(...days.map((d) => d.totalCents), 100);
  const avgCents = Math.round(total14 / days.length);
  const avgY = 168 - (avgCents / maxCents) * 150;
  const plot = `
    <line x2="100%" y1="168" y2="168" stroke="var(--chart-grid)"/>
    ${days.map((d, i) => {
      const h = d.totalCents ? Math.max(4, d.totalCents / maxCents * 150) : 2;
      const fill = d.totalCents ? (d.date === today ? "var(--loss-ink)" : "var(--accent)") : "var(--border-strong)";
      return `
        <g class="exp-bar-g" data-idx="${i}">
          <line class="chart-cursor" x1="${xAt(i)}%" x2="${xAt(i)}%" y1="8" y2="168"/>
          <rect class="bar-col-rect" x="${(i + 0.16) * 100 / days.length}%" y="${168 - h}"
            width="${68 / days.length}%" height="${h}" rx="3" fill="${fill}"/>
          <rect x="${i * 100 / days.length}%" width="${100 / days.length}%" height="100%" fill="transparent"/>
        </g>`;
    }).join("")}
    <line x2="100%" y1="${avgY}" y2="${avgY}" stroke="var(--ink)" stroke-dasharray="4 3" pointer-events="none"/>`;

  renderTrend(container, {
    title: t("chart.dailySpendingOver14Days"), calloutId: "exp-bar-callout", svgClass: "bar-chart-svg", endLabel: t("chart.today"),
    dates: days.map((d) => d.date), initial: days.findLastIndex((d) => d.totalCents > 0), xAt, plot,
    describe(i) {
      const d = days[i];
      return `
        <div class="chart-summary">
          <span>${escapeHtml(d.date)}${d.date === today ? t("chart.todayLabel") : ""}</span>
          ${chartOutflow(d.totalCents, masked)}
          <span>${d.count} ${t("chart.entries")}</span>
        </div>
        <div class="chart-breakdown">
          <span>${t("chart.fortnight")} <strong>${formatMoney(total14, { masked })}</strong></span>
          <span>${t("chart.dailyAverageDashed")} ${formatMoney(avgCents, { masked })}</span>
        </div>`;
    },
  });
}
