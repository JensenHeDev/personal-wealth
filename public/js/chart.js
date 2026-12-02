import { escapeHtml, formatMoney, pnlClass } from "./format.js";

export function renderNetWorthChart(container, snapshots, masked) {
  if (!container) return;

  if (!snapshots || snapshots.length === 0) {
    container.innerHTML = `
      <div class="empty-box">
        <div style="font-weight:500;color:var(--ink);margin-bottom:4px;">尚未生成每日资产快照</div>
        <div>录入账户余额后点击右上角「记录今日快照」，这里将自动绘制净资产长期走势曲线。</div>
      </div>
    `;
    return;
  }

  const recent = snapshots.slice(-30);
  const width = 820;
  const height = 220;
  const padLeft = 14;
  const padRight = 14;
  const padTop = 22;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const vals = recent.map((s) => Number(s.net_worth_cents));
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const span = maxVal - minVal;
  const safeSpan = span === 0 ? Math.max(Math.abs(maxVal) * 0.1, 10000) : span;
  const yMin = span === 0 ? minVal - safeSpan / 2 : minVal - safeSpan * 0.14;
  const yMax = span === 0 ? maxVal + safeSpan / 2 : maxVal + safeSpan * 0.14;

  const getX = (i) =>
    recent.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (recent.length - 1)) * plotW;
  const getY = (val) => padTop + plotH - ((val - yMin) / (yMax - yMin)) * plotH;

  const points = recent.map((snap, i) => ({
    x: getX(i),
    y: getY(Number(snap.net_worth_cents)),
    snap,
  }));

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");

  const areaPath =
    points.length > 1
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(
          1
        )} L ${points[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : "";

  const hitW = recent.length > 1 ? plotW / recent.length : plotW;

  const xLabels = points
    .map((p, idx) => {
      const show =
        points.length <= 7 ||
        idx === 0 ||
        idx === points.length - 1 ||
        idx === Math.floor(points.length / 2);
      if (!show) return "";
      const anchor =
        idx === 0 && points.length > 1
          ? "start"
          : idx === points.length - 1 && points.length > 1
          ? "end"
          : "middle";
      return `<text x="${p.x.toFixed(1)}" y="${
        height - 7
      }" text-anchor="${anchor}" fill="var(--chart-label)" font-size="11" class="num">${escapeHtml(
        p.snap.snapshot_date.slice(5)
      )}</text>`;
    })
    .join("");

  container.innerHTML = `
    <div id="chart-callout" style="display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:12px;padding:0 2px;"></div>
    <div style="width:100%;overflow:hidden;">
      <svg id="nw-svg" viewBox="0 0 ${width} ${height}" style="width:100%;height:215px;display:block;user-select:none;">
        <defs>
          <linearGradient id="nwGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--chart-line)" stop-opacity="0.1"/>
            <stop offset="100%" stop-color="var(--chart-line)" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <line x1="${padLeft}" x2="${width - padRight}" y1="${padTop}" y2="${padTop}" stroke="var(--chart-grid)" stroke-dasharray="3 3" stroke-width="1"/>
        <line x1="${padLeft}" x2="${width - padRight}" y1="${padTop + plotH / 2}" y2="${padTop + plotH / 2}" stroke="var(--chart-grid)" stroke-dasharray="3 3" stroke-width="1"/>
        <line x1="${padLeft}" x2="${width - padRight}" y1="${padTop + plotH}" y2="${padTop + plotH}" stroke="var(--chart-grid)" stroke-width="1"/>
        ${areaPath ? `<path d="${areaPath}" fill="url(#nwGrad)"/>` : ""}
        ${
          points.length > 1
            ? `<path d="${linePath}" fill="none" stroke="var(--chart-line)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
            : ""
        }
        <line id="nw-cursor-line" x1="0" x2="0" y1="${padTop}" y2="${padTop + plotH}" stroke="var(--chart-cursor)" stroke-dasharray="3 3" stroke-width="1"/>
        ${points
          .map(
            (p, idx) => `
          <g class="nw-pt" data-idx="${idx}">
            <circle class="nw-dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3" fill="var(--chart-dot-fill)" stroke="var(--chart-line)" stroke-width="1.6"/>
            <rect x="${(p.x - hitW / 2).toFixed(1)}" y="0" width="${hitW.toFixed(1)}" height="${height}" fill="transparent" style="cursor:pointer;"/>
          </g>`
          )
          .join("")}
        ${xLabels}
      </svg>
    </div>
  `;

  const callout = container.querySelector("#chart-callout");
  const cursorLine = container.querySelector("#nw-cursor-line");
  const dots = container.querySelectorAll(".nw-dot");

  function setActive(idx) {
    const pt = points[idx] || points[points.length - 1];
    const s = pt.snap;
    cursorLine.setAttribute("x1", pt.x.toFixed(1));
    cursorLine.setAttribute("x2", pt.x.toFixed(1));

    dots.forEach((d, i) => {
      if (i === idx) {
        d.setAttribute("r", "4.8");
        d.setAttribute("fill", "var(--chart-line)");
      } else {
        d.setAttribute("r", "2.8");
        d.setAttribute("fill", "var(--chart-dot-fill)");
      }
    });

    const deltaHtml =
      s.net_worth_change_cents !== null
        ? `<span class="num ${pnlClass(s.net_worth_change_cents)}" style="font-size:12.5px;font-weight:500;">
            ${formatMoney(s.net_worth_change_cents, { masked, showSign: true })}
            ${s.prev_snapshot_date ? `(较 ${escapeHtml(s.prev_snapshot_date.slice(5))})` : ""}
           </span>`
        : `<span class="text-subtle" style="font-size:12px;">首条基准快照</span>`;

    callout.innerHTML = `
      <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;">
        <span class="num text-muted" style="font-size:12.5px;font-weight:500;">${escapeHtml(
          s.snapshot_date
        )}</span>
        <span class="num" style="font-size:19px;font-weight:650;letter-spacing:-0.02em;">${formatMoney(
          s.net_worth_cents,
          { masked }
        )}</span>
        ${deltaHtml}
      </div>
      <div class="num" style="display:flex;align-items:center;gap:14px;font-size:12px;color:var(--muted);flex-wrap:wrap;">
        <span>投资盈亏(独立): <strong class="${pnlClass(
          s.daily_investment_pnl_cents
        )}">${formatMoney(s.daily_investment_pnl_cents, { masked, showSign: true })}</strong></span>
        <span>当日消费(独立): <strong class="${
          Number(s.daily_expense_cents || 0) > 0 ? "text-loss" : ""
        }">${
          Number(s.daily_expense_cents || 0) > 0
            ? "-" + formatMoney(s.daily_expense_cents, { masked })
            : formatMoney(0, { masked })
        }</strong></span>
        <span>羊毛结余(独立): <strong class="${pnlClass(
          s.wool_daily_balance_cents
        )}">${formatMoney(s.wool_daily_balance_cents, { masked, showSign: true })}</strong></span>
        <span>囤货口径: <strong style="color:var(--ink-secondary);">${
          s.stockpile_mode_used === "market" ? "当前估值" : "成本价"
        }</strong></span>
      </div>
    `;
  }

  setActive(points.length - 1);

  container.querySelectorAll(".nw-pt").forEach((el) => {
    const idx = Number(el.getAttribute("data-idx"));
    el.addEventListener("mouseenter", () => setActive(idx));
    el.addEventListener("click", () => setActive(idx));
  });

  const svg = container.querySelector("#nw-svg");
  svg.addEventListener("mouseleave", () => setActive(points.length - 1));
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
    centerLabel = "合计",
    masked = false,
    emptyText = "暂无数据",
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

  container.innerHTML = `
    <div class="donut-layout">
      <div class="donut-svg-wrap">
        <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${escapeHtml(
          centerLabel
        )}">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-muted)" stroke-width="18"/>
          <g transform="rotate(-90 ${cx} ${cy})">
            ${arcs
              .map(
                (a, i) => `
              <circle class="donut-seg" data-idx="${i}" cx="${cx}" cy="${cy}" r="${r}"
                fill="none" stroke="${a.color}" stroke-width="18"
                stroke-dasharray="${a.dashArray}" stroke-dashoffset="${a.dashOffset}"
                stroke-linecap="butt"/>`
              )
              .join("")}
          </g>
        </svg>
        <div class="donut-center">
          <div class="donut-center-label" id="donut-center-label">${escapeHtml(centerLabel)}</div>
          <div class="donut-center-value num" id="donut-center-val">${formatMoney(sum, {
            masked,
          })}</div>
        </div>
      </div>
      <div class="donut-legend">
        ${arcs
          .map(
            (a, i) => `
          <div class="donut-legend-item" data-idx="${i}" tabindex="0" role="button">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
              <span class="donut-dot" style="background:${a.color};"></span>
              <span style="font-size:13px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(
                a.label
              )}</span>
            </div>
            <div class="num" style="display:flex;align-items:baseline;gap:8px;flex-shrink:0;">
              <span style="font-size:13px;font-weight:600;color:var(--ink);">${formatMoney(
                a.val,
                { masked }
              )}</span>
              <span style="font-size:11.5px;color:var(--muted);min-width:42px;text-align:right;">${
                a.pct
              }%</span>
            </div>
          </div>`
          )
          .join("")}
      </div>
    </div>
  `;

  const labelEl = container.querySelector("#donut-center-label");
  const valEl = container.querySelector("#donut-center-val");
  const segEls = container.querySelectorAll(".donut-seg");
  const legendEls = container.querySelectorAll(".donut-legend-item");

  const defaultSelectedIdx = selectedKey
    ? arcs.findIndex((a) => String(a.key ?? a.label) === String(selectedKey))
    : -1;

  function highlight(idx) {
    const resolvedIdx = idx === null ? (defaultSelectedIdx >= 0 ? defaultSelectedIdx : null) : idx;
    if (resolvedIdx === null || !arcs[resolvedIdx]) {
      labelEl.textContent = centerLabel;
      valEl.textContent = formatMoney(sum, { masked });
      segEls.forEach((el) => {
        el.setAttribute("stroke-width", "18");
        el.style.opacity = "1";
      });
      legendEls.forEach((el) => el.classList.remove("active"));
      return;
    }
    const target = arcs[resolvedIdx];
    labelEl.textContent = `${target.label} · ${target.pct}%`;
    valEl.textContent = formatMoney(target.val, { masked });
    segEls.forEach((el, i) => {
      el.setAttribute("stroke-width", i === resolvedIdx ? "22" : "16");
      el.style.opacity = i === resolvedIdx ? "1" : "0.45";
    });
    legendEls.forEach((el, i) => el.classList.toggle("active", i === resolvedIdx));
  }

  if (defaultSelectedIdx >= 0) {
    highlight(defaultSelectedIdx);
  }

  segEls.forEach((el) => {
    const idx = Number(el.getAttribute("data-idx"));
    el.addEventListener("mouseenter", () => highlight(idx));
    el.addEventListener("mouseleave", () => highlight(null));
    el.addEventListener("click", () => {
      if (onSelect && arcs[idx]) {
        onSelect(arcs[idx]);
      } else {
        highlight(idx);
      }
    });
  });
  legendEls.forEach((el) => {
    const idx = Number(el.getAttribute("data-idx"));
    el.addEventListener("mouseenter", () => highlight(idx));
    el.addEventListener("mouseleave", () => highlight(null));
    el.addEventListener("focus", () => highlight(idx));
    el.addEventListener("blur", () => highlight(null));
    el.addEventListener("click", () => {
      if (onSelect && arcs[idx]) {
        onSelect(arcs[idx]);
      } else {
        highlight(idx);
      }
    });
  });
}

/**
 * 原生 SVG 近 14 天每日消费趋势柱状图（带日均虚线与悬停联动）
 */
export function renderExpenseBarChart(container, { records = [], today, masked = false }) {
  if (!container) return;

  const days = [];
  const baseDate = new Date(`${today}T12:00:00+08:00`);
  for (let i = 13; i >= 0; i--) {
    const d = new Date(baseDate);
    d.setDate(d.getDate() - i);
    const iso = d.toISOString().slice(0, 10);
    days.push({ date: iso, label: iso.slice(5), totalCents: 0, count: 0 });
  }
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const r of records) {
    const bucket = byDate.get(r.expense_date);
    if (bucket) {
      bucket.totalCents += Number(r.amount_cents || 0);
      bucket.count += 1;
    }
  }

  const total14 = days.reduce((acc, d) => acc + d.totalCents, 0);
  if (total14 <= 0) {
    container.innerHTML = `<div class="empty-box" style="padding:28px 14px;">近 14 天暂无消费记录，记一笔后将自动绘制每日支出柱状图。</div>`;
    return;
  }

  const maxCents = Math.max(...days.map((d) => d.totalCents), 100);
  const avgCents = Math.round(total14 / 14);
  const width = 560;
  const height = 196;
  const padL = 8;
  const padR = 8;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const slotW = plotW / days.length;
  const barW = Math.max(12, Math.min(26, slotW - 10));
  const avgY = padT + plotH - (avgCents / maxCents) * plotH;

  container.innerHTML = `
    <div id="exp-bar-callout" class="num" style="display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;font-size:12.5px;"></div>
    <svg class="bar-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="近14天每日消费趋势">
      <line x1="${padL}" x2="${width - padR}" y1="${padT + plotH}" y2="${padT + plotH}" stroke="var(--chart-grid)" stroke-width="1"/>
      <line x1="${padL}" x2="${width - padR}" y1="${avgY.toFixed(1)}" y2="${avgY.toFixed(1)}" stroke="var(--accent)" stroke-dasharray="4 3" stroke-width="1.2" opacity="0.7"/>
      ${days
        .map((d, i) => {
          const cx = padL + i * slotW + slotW / 2;
          const x = cx - barW / 2;
          const h = d.totalCents > 0 ? Math.max(4, (d.totalCents / maxCents) * plotH) : 2;
          const y = padT + plotH - h;
          const isToday = i === days.length - 1;
          const fill = d.totalCents > 0 ? (isToday ? "var(--loss)" : "var(--accent)") : "var(--surface-muted)";
          const showLbl = i === 0 || i === 4 || i === 9 || i === days.length - 1;
          return `
            <g class="exp-bar-g" data-idx="${i}">
              <rect x="${(cx - slotW / 2).toFixed(1)}" y="0" width="${slotW.toFixed(1)}" height="${height}" fill="transparent" style="cursor:pointer;"/>
              <rect class="bar-col-rect" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${fill}" opacity="${d.totalCents > 0 ? "0.88" : "0.6"}"/>
              ${
                showLbl
                  ? `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="var(--chart-label)" font-size="10.5" class="num">${escapeHtml(
                      d.label
                    )}</text>`
                  : ""
              }
            </g>
          `;
        })
        .join("")}
    </svg>
  `;

  const callout = container.querySelector("#exp-bar-callout");
  const barRects = container.querySelectorAll(".bar-col-rect");

  function setFocus(idx) {
    const d = days[idx] || days[days.length - 1];
    barRects.forEach((r, i) => {
      r.setAttribute("opacity", i === idx ? "1" : days[i].totalCents > 0 ? "0.6" : "0.45");
    });
    callout.innerHTML = `
      <div style="display:flex;align-items:baseline;gap:8px;">
        <span class="text-muted">${escapeHtml(d.date)}</span>
        <strong class="${d.totalCents > 0 ? "text-loss" : ""}" style="font-size:15px;">${
      d.totalCents > 0 ? "-" + formatMoney(d.totalCents, { masked }) : formatMoney(0, { masked })
    }</strong>
        <span class="text-subtle">${d.count} 笔</span>
      </div>
      <div class="text-subtle">14日合计 <strong style="color:var(--ink-secondary);">${formatMoney(
        total14,
        { masked }
      )}</strong> · 日均 ${formatMoney(avgCents, { masked })}</div>
    `;
  }

  let defaultIdx = days.length - 1;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].totalCents > 0) {
      defaultIdx = i;
      break;
    }
  }
  setFocus(defaultIdx);

  container.querySelectorAll(".exp-bar-g").forEach((g) => {
    const idx = Number(g.getAttribute("data-idx"));
    g.addEventListener("mouseenter", () => setFocus(idx));
    g.addEventListener("click", () => setFocus(idx));
  });
}
