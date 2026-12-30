function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * 登录页磁力微点向量场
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
 * 弹性贝塞尔节点光流（资产结构与资金流向拓扑）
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
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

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
  let focusedNodeId = null;

  svg.innerHTML = "";
  const edgeGroup = document.createElementNS(svgNS, "g");
  const pulseGroup = document.createElementNS(svgNS, "g");
  svg.appendChild(edgeGroup);
  svg.appendChild(pulseGroup);

  const edgeItems = edges.map((edge, idx) => {
    const pathEl = document.createElementNS(svgNS, "path");
    pathEl.setAttribute("class", `flow-edge flow-edge-${edge.tone || "sky"}`);
    pathEl.classList.toggle("is-inactive", edge.active === false);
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
        el.removeAttribute("tabindex");
        el.removeAttribute("aria-describedby");
      });
      return;
    }

    stageW = stageEl.clientWidth;
    stageH = stageEl.clientHeight;
    svg.setAttribute("viewBox", `0 0 ${stageW} ${stageH}`);

    nodeEls.forEach((el) => {
      el.tabIndex = 0;
      el.setAttribute("aria-describedby", "flow-help");
      const id = el.getAttribute("data-node-id");
      const base = DEFAULT_LAYOUT[id] || { x: 0.5, y: 0.5 };
      const nw = el.offsetWidth || 180;
      const nh = el.offsetHeight || 68;
      const offset = customOffsets.get(id) || { dx: 0, dy: 0 };

      const rawLeft = base.x * stageW - nw / 2 + offset.dx;
      const rawTop = base.y * stageH - nh / 2 + offset.dy;
      const clampedLeft = Math.max(10, Math.min(stageW - nw - 10, rawLeft));
      const clampedTop = Math.max(10, Math.min(stageH - nh - 10, rawTop));

      // 按键触边后，反向移动应从当前可见位置开始。
      if (customOffsets.has(id)) {
        customOffsets.set(id, {
          dx: clampedLeft - base.x * stageW + nw / 2,
          dy: clampedTop - base.y * stageH + nh / 2,
        });
      }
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

      const activeId = hoveredNodeId || focusedNodeId;
      if (activeId) {
        const related = item.from === activeId || item.to === activeId;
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
    if (destroyed || motion.matches || isCompactMode()) return;
    const cycleMs = 3100;
    const baseT = (now % cycleMs) / cycleMs;
    const activeId = hoveredNodeId || focusedNodeId;

    for (const item of edgeItems) {
      const isActive = item.active !== false;
      const related = !activeId || item.from === activeId || item.to === activeId;

      for (let i = 0; i < item.pulses.length; i++) {
        const p = item.pulses[i];
        if (!isActive) {
          p.halo.setAttribute("opacity", "0");
          p.core.setAttribute("opacity", "0");
          continue;
        }

        const t = (baseT + p.phaseOffset) % 1;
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
    rafId = window.requestAnimationFrame(animate);
  }

  const listeners = [];
  nodeEls.forEach((el) => {
    const id = el.getAttribute("data-node-id");
    const name = el.querySelector(".flow-node-tag").textContent;
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", name);
    const link = el.querySelector(".flow-node-link");
    if (link) link.setAttribute("aria-label", `${name}，${link.title}`);

    const onFocus = () => {
      focusedNodeId = id;
      recomputeCurves();
    };
    const onBlur = () => {
      focusedNodeId = null;
      recomputeCurves();
    };
    const onKeyDown = (event) => {
      if (isCompactMode() || event.target !== el || event.altKey || event.metaKey || event.ctrlKey) return;
      const offsets = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] };
      if (event.key === "Home") {
        customOffsets.delete(id);
      } else if (Object.hasOwn(offsets, event.key)) {
        const [dx, dy] = offsets[event.key];
        const previous = customOffsets.get(id) || { dx: 0, dy: 0 };
        customOffsets.set(id, { dx: previous.dx + dx, dy: previous.dy + dy });
      } else {
        return;
      }
      event.preventDefault();
      applyNodePositions();
    };
    el.addEventListener("focusin", onFocus);
    el.addEventListener("focusout", onBlur);
    el.addEventListener("keydown", onKeyDown);
    listeners.push([el, "focusin", onFocus], [el, "focusout", onBlur], [el, "keydown", onKeyDown]);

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

  function syncLayout() {
    applyNodePositions();
    if (rafId) window.cancelAnimationFrame(rafId);
    const paused = motion.matches || isCompactMode();
    pulseGroup.setAttribute("visibility", paused ? "hidden" : "visible");
    rafId = paused ? 0 : window.requestAnimationFrame(animate);
  }
  // The rail and the surrounding cards can change width independently of the viewport.
  const observer = new ResizeObserver(syncLayout);
  observer.observe(stageEl);
  window.addEventListener("resize", syncLayout, { passive: true });
  motion.addEventListener("change", syncLayout);
  syncLayout();

  return {
    resetLayout() {
      customOffsets.clear();
      applyNodePositions();
    },
    destroy() {
      destroyed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", syncLayout);
      motion.removeEventListener("change", syncLayout);
      listeners.forEach(([target, evt, fn]) => target.removeEventListener(evt, fn));
    },
  };
}
