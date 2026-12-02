/* ==========================================================================
 * Optical & Spatial UI Effects for Personal Ledger
 * 1. Fluted / Reeded Glass SVG Displacement Filter (cos(phase * 2π))
 * 2. Magnetic Dot Vector Field (Gaussian falloff Canvas for Auth Screen)
 * 3. VisionOS 3-Plane Spatial Depth Controller (for Overview Hero Card)
 * ========================================================================== */

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function hasFinePointer() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  );
}

/**
 * 1. 长虹压纹玻璃 SVG 光学折射滤镜
 * 按固定竖条周期用 cos(phase * 2π) 计算横向折射偏移，混合轻微纵向柔焦，
 * 生成真实竖条光学错位切片效果（用于隐私模式金额遮罩）。
 */
export function ensureFlutedGlassSvgFilter() {
  if (typeof document === "undefined") return;
  if (document.getElementById("pw-optical-defs")) return;

  const width = 240;
  const height = 24;
  const period = 10; // 竖条棱纹周期（px）

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const imgData = ctx.createImageData(width, height);
  const data = imgData.data;

  for (let x = 0; x < width; x++) {
    const phase = (x % period) / period;
    // cos(phase * 2π) 控制横向光学折射偏移
    const offset = Math.cos(phase * Math.PI * 2);
    // 映射到 0..255，128 为零偏移中心
    const r = Math.max(0, Math.min(255, Math.round(128 + offset * 116)));
    // 极轻微纵向折射波动
    const g = Math.max(0, Math.min(255, Math.round(128 + Math.sin(phase * Math.PI * 2) * 18)));

    for (let y = 0; y < height; y++) {
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  let dataUrl = "";
  try {
    dataUrl = canvas.toDataURL("image/png");
  } catch {
    return;
  }

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("id", "pw-optical-defs");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText =
    "position:fixed;width:0;height:0;overflow:hidden;pointer-events:none;opacity:0;";

  svg.innerHTML = `
    <defs>
      <filter id="pw-fluted-glass-filter" x="-8%" y="-15%" width="116%" height="130%" color-interpolation-filters="sRGB">
        <feImage href="${dataUrl}" x="0" y="0" width="${width}" height="${height}" result="flutedMap" preserveAspectRatio="none" />
        <feTile in="flutedMap" result="tiledMap" />
        <feDisplacementMap in="SourceGraphic" in2="tiledMap" scale="11" xChannelSelector="R" yChannelSelector="G" result="refracted" />
        <feGaussianBlur in="refracted" stdDeviation="0.45 1.35" result="softened" />
      </filter>
    </defs>
  `;

  document.body.appendChild(svg);
}

/**
 * 2. 登录页磁力微点向量场
 * 在 Canvas 上排布均匀点阵，按各点到指针的高斯衰减距离沿单位向量轻柔外推，
 * 同步平滑放大点半径并过渡至天蓝高亮色。无指针操作时由隐形光点柔和巡航。
 */
export function mountMagneticDotField(canvas) {
  if (!canvas) return () => {};
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  const reduced = prefersReducedMotion();
  let width = 0;
  let height = 0;
  let dpr = 1;
  let dots = [];
  let rafId = 0;
  let destroyed = false;

  const pointer = {
    active: false,
    x: 0,
    y: 0,
    tx: 0,
    ty: 0,
  };

  function buildGrid() {
    const rect = canvas.parentElement
      ? canvas.parentElement.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };
    width = Math.max(320, Math.round(rect.width));
    height = Math.max(320, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 约 44px 间距，常见视口下呈现克制的 150~360 颗微粒点阵
    const spacing = width < 640 ? 38 : 46;
    const cols = Math.floor(width / spacing);
    const rows = Math.floor(height / spacing);
    const offsetX = (width - (cols - 1) * spacing) / 2;
    const offsetY = (height - (rows - 1) * spacing) / 2;

    dots = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        dots.push({
          ox: offsetX + c * spacing,
          oy: offsetY + r * spacing,
        });
      }
    }

    if (!pointer.active) {
      pointer.x = width * 0.5;
      pointer.y = height * 0.45;
      pointer.tx = pointer.x;
      pointer.ty = pointer.y;
    }
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function draw(now) {
    if (destroyed) return;

    const isDark = document.documentElement.dataset.theme === "dark";
    ctx.clearRect(0, 0, width, height);

    if (!reduced) {
      if (!pointer.active) {
        // 隐形光点柔和巡航（利萨如曲线）
        const t = now * 0.00042;
        pointer.tx = width * (0.5 + 0.3 * Math.sin(t * 1.15));
        pointer.ty = height * (0.48 + 0.24 * Math.cos(t * 0.85));
      }
      pointer.x = lerp(pointer.x, pointer.tx, 0.09);
      pointer.y = lerp(pointer.y, pointer.ty, 0.09);
    }

    const sigma = width < 640 ? 105 : 145;
    const twoSigmaSq = 2 * sigma * sigma;
    const maxPush = 14;
    const baseR = 1.45;
    const maxExtraR = 2.15;

    // 主题适配色值：静息灰蓝 -> 激活天蓝
    const baseRgb = isDark ? [148, 163, 184] : [100, 116, 139];
    const accentRgb = isDark ? [56, 189, 248] : [2, 132, 199];
    const baseAlpha = isDark ? 0.22 : 0.2;
    const peakAlpha = isDark ? 0.88 : 0.72;

    for (let i = 0; i < dots.length; i++) {
      const dot = dots[i];
      let x = dot.ox;
      let y = dot.oy;
      let w = 0;

      if (!reduced) {
        const dx = dot.ox - pointer.x;
        const dy = dot.oy - pointer.y;
        const distSq = dx * dx + dy * dy;
        if (distSq < twoSigmaSq * 4.5) {
          w = Math.exp(-distSq / twoSigmaSq);
          const dist = Math.sqrt(distSq) || 1;
          const push = maxPush * w * (1 - Math.exp(-dist / 28));
          x += (dx / dist) * push;
          y += (dy / dist) * push;
        }
      }

      const r = baseR + maxExtraR * w;
      const cr = Math.round(lerp(baseRgb[0], accentRgb[0], w));
      const cg = Math.round(lerp(baseRgb[1], accentRgb[1], w));
      const cb = Math.round(lerp(baseRgb[2], accentRgb[2], w));
      const alpha = lerp(baseAlpha, peakAlpha, w);

      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
      ctx.fill();

      // 高亮微粒外圈柔光
      if (w > 0.38) {
        ctx.beginPath();
        ctx.arc(x, y, r + 3.2 * w, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, ${(
          w * (isDark ? 0.14 : 0.1)
        ).toFixed(3)})`;
        ctx.fill();
      }
    }

    if (!reduced) {
      rafId = window.requestAnimationFrame(draw);
    }
  }

  function onPointerMove(e) {
    const rect = canvas.getBoundingClientRect();
    pointer.active = true;
    pointer.tx = e.clientX - rect.left;
    pointer.ty = e.clientY - rect.top;
  }

  function onPointerLeave() {
    pointer.active = false;
  }

  function onResize() {
    buildGrid();
    if (reduced) draw(0);
  }

  buildGrid();
  window.addEventListener("resize", onResize, { passive: true });
  if (!reduced) {
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });
    rafId = window.requestAnimationFrame(draw);
  } else {
    draw(0);
  }

  return () => {
    destroyed = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerleave", onPointerLeave);
  };
}

/**
 * 3. 总资产 Hero 主卡 · VisionOS 三层空间景深
 * 开启 900px 透视与 preserve-3d，将底板、中层空间光球、前景大字分在 3 个 Z 轴平面，
 * 并让中层投影随倾角反向微移；同时克制倾角幅度（±4°），保证财务数字清晰易读。
 */
export function mountSpatialHeroCard(cardEl) {
  if (!cardEl || prefersReducedMotion() || !hasFinePointer()) {
    return () => {};
  }

  let rafId = 0;
  let active = false;
  let targetRx = 0;
  let targetRy = 0;
  let curRx = 0;
  let curRy = 0;
  let hx = 50;
  let hy = 35;

  const maxTilt = 3.2;

  function step() {
    curRx += (targetRx - curRx) * 0.14;
    curRy += (targetRy - curRy) * 0.14;

    cardEl.style.setProperty("--rx", `${curRx.toFixed(3)}deg`);
    cardEl.style.setProperty("--ry", `${curRy.toFixed(3)}deg`);
    cardEl.style.setProperty("--hx", `${hx.toFixed(1)}%`);
    cardEl.style.setProperty("--hy", `${hy.toFixed(1)}%`);
    // 中层光球与投影反向微移（2D 视差，避免文字所在层发生 3D 拉伸模糊）
    cardEl.style.setProperty("--ox", `${(curRy * 1.6).toFixed(2)}px`);
    cardEl.style.setProperty("--oy", `${(-curRx * 1.6).toFixed(2)}px`);
    cardEl.style.setProperty("--sx", `${(-curRy * 2.6).toFixed(2)}px`);
    cardEl.style.setProperty("--sy", `${(curRx * 2.6 + 10).toFixed(2)}px`);

    const settled =
      !active && Math.abs(curRx) < 0.02 && Math.abs(curRy) < 0.02;

    if (settled) {
      cardEl.classList.remove("is-spatial-active");
      cardEl.style.removeProperty("--rx");
      cardEl.style.removeProperty("--ry");
      cardEl.style.removeProperty("--ox");
      cardEl.style.removeProperty("--oy");
      cardEl.style.removeProperty("--sx");
      cardEl.style.removeProperty("--sy");
      rafId = 0;
      return;
    }

    rafId = window.requestAnimationFrame(step);
  }

  function kick() {
    if (!rafId) rafId = window.requestAnimationFrame(step);
  }

  function onPointerMove(e) {
    const rect = cardEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    hx = nx * 100;
    hy = ny * 100;
    targetRy = (nx - 0.5) * 2 * maxTilt;
    targetRx = -(ny - 0.5) * 2 * maxTilt;
    active = true;
    cardEl.classList.add("is-tilting", "is-spatial-active");
    kick();
  }

  function onPointerLeave() {
    active = false;
    targetRx = 0;
    targetRy = 0;
    cardEl.classList.remove("is-tilting");
    kick();
  }

  cardEl.addEventListener("pointermove", onPointerMove, { passive: true });
  cardEl.addEventListener("pointerleave", onPointerLeave, { passive: true });

  return () => {
    if (rafId) window.cancelAnimationFrame(rafId);
    cardEl.classList.remove("is-tilting", "is-spatial-active");
    cardEl.removeEventListener("pointermove", onPointerMove);
    cardEl.removeEventListener("pointerleave", onPointerLeave);
  };
}

/**
 * 4. 弹性贝塞尔节点光流（资产结构与资金流向拓扑）
 * 节点端口用 3 次贝塞尔相连并锁定水平控制柄跨度，确保任意拖拽角度切线都不折角；
 * 信号光点直接按贝塞尔参数方程匀速流动并在两端平滑淡入淡出。
 */
export function mountAssetFlowGraph(stageEl, edges = []) {
  if (!stageEl) {
    return { destroy: () => {}, resetLayout: () => {} };
  }

  const svg = stageEl.querySelector(".flow-svg");
  const nodeEls = Array.from(stageEl.querySelectorAll(".flow-node[data-node-id]"));
  if (!svg || nodeEls.length === 0) {
    return { destroy: () => {}, resetLayout: () => {} };
  }

  const svgNS = "http://www.w3.org/2000/svg";
  const reduced = prefersReducedMotion();

  const DEFAULT_LAYOUT = {
    invest: { x: 0.145, y: 0.21 },
    cash: { x: 0.145, y: 0.51 },
    stockpile: { x: 0.145, y: 0.81 },
    hub: { x: 0.5, y: 0.51 },
    debt: { x: 0.855, y: 0.31 },
    expense: { x: 0.855, y: 0.71 },
  };

  const nodeMap = new Map();
  const customOffsets = new Map();
  let stageW = 0;
  let stageH = 0;
  let rafId = 0;
  let destroyed = false;
  let hoveredNodeId = null;

  svg.innerHTML = "";
  const edgeGroup = document.createElementNS(svgNS, "g");
  const pulseGroup = document.createElementNS(svgNS, "g");
  svg.appendChild(edgeGroup);
  svg.appendChild(pulseGroup);

  const edgeItems = edges.map((edge, idx) => {
    const pathEl = document.createElementNS(svgNS, "path");
    pathEl.setAttribute("class", `flow-edge flow-edge-${edge.tone || "sky"}`);
    pathEl.setAttribute("fill", "none");
    edgeGroup.appendChild(pathEl);

    const pulses = [0, 1].map((pIdx) => {
      const halo = document.createElementNS(svgNS, "circle");
      halo.setAttribute("class", `flow-pulse-halo flow-pulse-${edge.tone || "sky"}`);
      halo.setAttribute("r", "7.5");

      const core = document.createElementNS(svgNS, "circle");
      core.setAttribute("class", `flow-pulse-core flow-pulse-${edge.tone || "sky"}`);
      core.setAttribute("r", "3.1");

      pulseGroup.appendChild(halo);
      pulseGroup.appendChild(core);
      return {
        halo,
        core,
        phaseOffset: (idx * 0.17 + pIdx * 0.5) % 1,
      };
    });

    return {
      ...edge,
      pathEl,
      pulses,
      curve: { x1: 0, y1: 0, cx1: 0, cy1: 0, cx2: 0, cy2: 0, x2: 0, y2: 0 },
    };
  });

  function isCompactMode() {
    return window.innerWidth <= 820;
  }

  function applyNodePositions() {
    if (isCompactMode()) {
      nodeEls.forEach((el) => {
        el.style.left = "";
        el.style.top = "";
      });
      return;
    }

    const rect = stageEl.getBoundingClientRect();
    stageW = Math.max(320, rect.width);
    stageH = Math.max(240, rect.height);
    svg.setAttribute("viewBox", `0 0 ${stageW} ${stageH}`);

    nodeEls.forEach((el) => {
      const id = el.getAttribute("data-node-id");
      const base = DEFAULT_LAYOUT[id] || { x: 0.5, y: 0.5 };
      const nw = el.offsetWidth || 180;
      const nh = el.offsetHeight || 68;
      const offset = customOffsets.get(id) || { dx: 0, dy: 0 };

      const rawLeft = base.x * stageW - nw / 2 + offset.dx;
      const rawTop = base.y * stageH - nh / 2 + offset.dy;
      const clampedLeft = Math.max(10, Math.min(stageW - nw - 10, rawLeft));
      const clampedTop = Math.max(10, Math.min(stageH - nh - 10, rawTop));

      el.style.left = `${clampedLeft}px`;
      el.style.top = `${clampedTop}px`;
      nodeMap.set(id, {
        el,
        left: clampedLeft,
        top: clampedTop,
        width: nw,
        height: nh,
      });
    });

    recomputeCurves();
  }

  function recomputeCurves() {
    if (isCompactMode()) return;

    for (const item of edgeItems) {
      const from = nodeMap.get(item.from);
      const to = nodeMap.get(item.to);
      if (!from || !to) continue;

      const x1 = from.left + from.width;
      const y1 = from.top + from.height * 0.5;
      const x2 = to.left;
      const y2 = to.top + to.height * 0.5;

      // 锁定水平控制柄跨度，保证任意拖拽角度切线顺滑不折角
      const span = Math.max(52, Math.min(136, Math.abs(x2 - x1) * 0.46));
      const cx1 = x1 + span;
      const cy1 = y1;
      const cx2 = x2 - span;
      const cy2 = y2;

      item.curve = { x1, y1, cx1, cy1, cx2, cy2, x2, y2 };
      item.pathEl.setAttribute(
        "d",
        `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
      );

      if (hoveredNodeId) {
        const related = item.from === hoveredNodeId || item.to === hoveredNodeId;
        item.pathEl.classList.toggle("is-highlight", related);
        item.pathEl.classList.toggle("is-dimmed", !related);
      } else {
        item.pathEl.classList.remove("is-highlight", "is-dimmed");
      }
    }
  }

  function cubicPoint(c, t) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
      x: uuu * c.x1 + 3 * uu * t * c.cx1 + 3 * u * tt * c.cx2 + ttt * c.x2,
      y: uuu * c.y1 + 3 * uu * t * c.cy1 + 3 * u * tt * c.cy2 + ttt * c.y2,
    };
  }

  function animate(now) {
    if (destroyed) return;

    if (!isCompactMode()) {
      const cycleMs = 3100;
      const baseT = reduced ? 0.5 : (now % cycleMs) / cycleMs;

      for (const item of edgeItems) {
        const isActive = item.active !== false;
        const related =
          !hoveredNodeId || item.from === hoveredNodeId || item.to === hoveredNodeId;

        for (let i = 0; i < item.pulses.length; i++) {
          const p = item.pulses[i];
          if (!isActive || (reduced && i > 0)) {
            p.halo.setAttribute("opacity", "0");
            p.core.setAttribute("opacity", "0");
            continue;
          }

          const t = reduced ? 0.5 : (baseT + p.phaseOffset) % 1;
          const pt = cubicPoint(item.curve, t);
          const edgeFade =
            Math.min(1, t / 0.14) * Math.min(1, (1 - t) / 0.14);
          const dimFactor = related ? 1 : 0.18;
          const coreAlpha = edgeFade * dimFactor;
          const haloAlpha = edgeFade * dimFactor * 0.28;

          p.halo.setAttribute("cx", pt.x.toFixed(1));
          p.halo.setAttribute("cy", pt.y.toFixed(1));
          p.halo.setAttribute("opacity", haloAlpha.toFixed(3));

          p.core.setAttribute("cx", pt.x.toFixed(1));
          p.core.setAttribute("cy", pt.y.toFixed(1));
          p.core.setAttribute("opacity", coreAlpha.toFixed(3));
        }
      }
    }

    if (!reduced) {
      rafId = window.requestAnimationFrame(animate);
    }
  }

  const listeners = [];
  nodeEls.forEach((el) => {
    const id = el.getAttribute("data-node-id");

    const onEnter = () => {
      hoveredNodeId = id;
      recomputeCurves();
    };
    const onLeave = () => {
      if (hoveredNodeId === id) {
        hoveredNodeId = null;
        recomputeCurves();
      }
    };
    el.addEventListener("pointerenter", onEnter);
    el.addEventListener("pointerleave", onLeave);
    listeners.push([el, "pointerenter", onEnter], [el, "pointerleave", onLeave]);

    const onPointerDown = (e) => {
      if (isCompactMode() || e.button !== 0) return;
      if (e.target.closest("button, a, [data-goto]")) return;

      const startX = e.clientX;
      const startY = e.clientY;
      const initialOffset = customOffsets.get(id) || { dx: 0, dy: 0 };
      let moved = false;

      el.setPointerCapture(e.pointerId);
      el.classList.add("is-dragging");

      const onMove = (me) => {
        const dx = me.clientX - startX;
        const dy = me.clientY - startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        if (!moved) return;
        customOffsets.set(id, {
          dx: initialOffset.dx + dx,
          dy: initialOffset.dy + dy,
        });
        applyNodePositions();
      };

      const onUp = (ue) => {
        el.classList.remove("is-dragging");
        try {
          el.releasePointerCapture(ue.pointerId);
        } catch {}
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onUp);
      };

      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onUp);
    };

    el.addEventListener("pointerdown", onPointerDown);
    listeners.push([el, "pointerdown", onPointerDown]);
  });

  const onResize = () => applyNodePositions();
  window.addEventListener("resize", onResize, { passive: true });

  applyNodePositions();
  if (!reduced) {
    rafId = window.requestAnimationFrame(animate);
  } else {
    animate(0);
  }

  return {
    resetLayout() {
      customOffsets.clear();
      applyNodePositions();
    },
    destroy() {
      destroyed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
      listeners.forEach(([target, evt, fn]) => target.removeEventListener(evt, fn));
    },
  };
}
