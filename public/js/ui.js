import { clearModalRequestKey, resetModalRequestKey } from "./api.js";
import { escapeHtml } from "./format.js";

export const appRoot = document.getElementById("app");
export const modalRoot = document.getElementById("modal-root");
export const toastRoot = document.getElementById("toast-root");

export function showToast(message, isError = false) {
  const el = document.createElement("div");
  el.className = `toast ${isError ? "error" : ""}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 2800);
}

// Capture a logical control as well as its DOM node. Dashboard refreshes can
// replace a row while a modal is open, including during a conflict recheck.
export function rememberFocus(root = appRoot) {
  const node = document.activeElement;
  if (!node || !root.contains(node)) return () => {};
  const key = [...node.attributes].find(a => /^data-(refund|reverse-cash|edit-exp|del-exp|edit-plan|pay|edit-rule|tab)$/.test(a.name));
  const selector = node.dataset.itemAction ? `[data-item="${node.closest("[data-item]").dataset.item}"] [data-item-action="${node.dataset.itemAction}"]` : node.id ? "#" + CSS.escape(node.id) : key ? "[" + key.name + '="' + CSS.escape(key.value) + '"]' : "";
  const position = node instanceof HTMLInputElement ? [node.selectionStart, node.selectionEnd] : [];
  return () => {
    if (root.inert) return;
    const target = node.isConnected ? node : (selector && root.querySelector(selector)) ||
      root.querySelector(".journal-list, .workspace-title h1, .modal-title");
    target?.focus({ preventScroll: true });
    if (position[0] != null && target instanceof HTMLInputElement) target.setSelectionRange(...position);
  };
}

const focusSelector = 'a[href],button,input,select,textarea,summary,[tabindex],[contenteditable="true"]';
function trapTab(event, dialog) {
  if (event.key !== "Tab" || !dialog) return;
  const controls = [...dialog.querySelectorAll(focusSelector)].filter(el =>
    el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") && el.getClientRects().length &&
    getComputedStyle(el).visibility !== "hidden" &&
    (el.type !== "radio" || el.checked || !el.form?.elements.namedItem(el.name)?.value));
  const index = controls.indexOf(document.activeElement);
  if (index < 0 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
    event.preventDefault();
    (controls[event.shiftKey ? controls.length - 1 : 0] || dialog).focus();
  }
}

let restoreModalFocus = null;
let unmountModal = null;
let modalDirty = false;
let modalCloseTimer = null;

export function setModalDirty(flag) {
  modalDirty = Boolean(flag);
  const note = modalRoot.querySelector("[data-sync-note]");
  if (note) note.dataset.dirty = String(modalDirty);
}

function skipExitAnimation() {
  return matchMedia("(max-width: 768px), (pointer: coarse), (prefers-reduced-motion: reduce)").matches;
}

function disposeModal() {
  const dispose = unmountModal;
  unmountModal = null;
  try {
    dispose?.();
  } catch {
    // A failed widget teardown must never leave the whole workspace inert.
    showToast("弹窗清理未完成，请重新打开后检查", true);
  }
}

export function closeModal(immediate = false) {
  activeConfirmClose?.();
  modalDirty = false;
  clearModalRequestKey();
  if (modalCloseTimer) {
    clearTimeout(modalCloseTimer);
    modalCloseTimer = null;
  }
  const bg = modalRoot.querySelector(".modal-backdrop");
  function finish() {
    disposeModal();
    modalRoot.replaceChildren();
    modalCloseTimer = null;
    modalRoot.inert = appRoot.inert = !!activeConfirmClose;
    const restore = restoreModalFocus;
    restoreModalFocus = null;
    try {
      restore?.();
    } finally {
      document.dispatchEvent(new Event("ledger-modal-closed"));
    }
  }
  // The next touch may arrive before a closing animation or timer runs.
  if (!bg || immediate || skipExitAnimation()) return finish();
  bg.classList.add("is-closing");
  modalCloseTimer = setTimeout(finish, 115);
}

export function bindSafeSubmit(formEl, asyncHandler, loadingText = "正在保存…") {
  if (!formEl) return;
  formEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (formEl.dataset.submitting === "1") return;
    formEl.dataset.submitting = "1";
    formEl.setAttribute("aria-busy", "true");

    const submitBtn = e.submitter || formEl.querySelector('button[type="submit"]');
    const origHtml = submitBtn ? submitBtn.innerHTML : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = loadingText;
    }

    try {
      await asyncHandler(e);
    } finally {
      formEl.dataset.submitting = "0";
      formEl.removeAttribute("aria-busy");
      if (submitBtn && submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = origHtml;
        resetModalRequestKey();
      }
    }
  });
}

export function bindSafeClick(btnEl, asyncHandler) {
  if (!btnEl) return;
  btnEl.addEventListener("click", async (e) => {
    if (btnEl.dataset.busy === "1") return;
    const focused = document.activeElement === btnEl;
    btnEl.dataset.busy = "1";
    btnEl.disabled = true;
    try {
      await asyncHandler(e);
    } finally {
      btnEl.dataset.busy = "0";
      if (btnEl.isConnected) {
        btnEl.disabled = false;
        if (focused && document.activeElement === document.body) btnEl.focus({ preventScroll: true });
      }
    }
  });
}

let activeConfirmClose = null;
export function dialogOpen() {
  return !!activeConfirmClose || !!modalRoot.firstElementChild;
}

/**
 * 统一自定义确认弹窗（替代浏览器原生丑陋的 window.confirm）
 */
export function confirmDialog({
  title = "确认操作",
  message = "",
  confirmText = "确定删除",
  cancelText = "取消",
  danger = true,
} = {}) {
  if (activeConfirmClose) return Promise.resolve(false);
  const restore = rememberFocus(modalRoot.firstElementChild ? modalRoot : appRoot);
  return new Promise((resolve) => {
    const host = document.createElement("div");
    const iconSvg = danger
      ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>`
      : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>`;

    host.innerHTML = `
      <div class="modal-backdrop confirm-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
        <div class="modal-panel confirm-panel">
          <div class="confirm-head">
            <div class="confirm-icon ${danger ? "" : "info"}">${iconSvg}</div>
            <div style="min-width:0;flex:1;">
              <h3 class="confirm-title" id="confirm-dialog-title">${escapeHtml(title)}</h3>
              ${message ? `<p class="confirm-desc">${escapeHtml(message)}</p>` : ""}
            </div>
          </div>
          <div class="modal-footer" style="margin-top:20px;">
            <button type="button" class="btn btn-secondary" data-confirm-cancel>${escapeHtml(
              cancelText
            )}</button>
            <button type="button" class="btn ${
              danger ? "btn-danger" : "btn-primary"
            }" data-confirm-ok>${escapeHtml(confirmText)}</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(host);
    appRoot.inert = modalRoot.inert = true;

    const bg = host.querySelector(".confirm-backdrop");
    const cancelBtn = host.querySelector("[data-confirm-cancel]");
    const okBtn = host.querySelector("[data-confirm-ok]");
    let settled = false;

    function finish(result) {
      if (settled) return;
      settled = true;
      activeConfirmClose = null;
      window.removeEventListener("keydown", onKey, true);
      bg.classList.add("is-closing");
      host.inert = true;
      bg.removeAttribute("aria-modal");
      bg.querySelector(".confirm-title").removeAttribute("id");
      modalRoot.inert = false;
      appRoot.inert = !!modalRoot.firstElementChild;
      if (skipExitAnimation()) host.remove();
      else setTimeout(() => host.remove(), 115);
      resolve(result);
      restore();
    }

    function onKey(e) {
      if (e.isComposing) return;
      trapTab(e, bg);
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    }

    activeConfirmClose = () => finish(false);
    window.addEventListener("keydown", onKey, true);
    cancelBtn.addEventListener("click", () => finish(false));
    okBtn.addEventListener("click", () => finish(true));
    bg.addEventListener("mousedown", (e) => {
      if (e.target === bg) finish(false);
    });
    (danger ? cancelBtn : okBtn).focus();
  });
}

export async function requestCloseModal() {
  if (activeConfirmClose) return activeConfirmClose();
  if (modalCloseTimer || !modalRoot.firstElementChild) return;
  if (modalRoot.querySelector('[aria-busy="true"], [data-busy="1"], .statement-stage[inert]')) {
    showToast("正在处理，请稍候");
    return;
  }
  if (modalDirty) {
    const ok = await confirmDialog({
      title: "放弃未保存的修改？",
      message: "当前填写的内容尚未保存，关闭弹窗将丢失已输入的内容。",
      confirmText: "放弃并关闭",
      cancelText: "继续编辑",
      danger: true,
    });
    if (!ok) return;
  }
  closeModal();
}

window.addEventListener("keydown", (e) => {
  if (e.isComposing || activeConfirmClose || !modalRoot.firstElementChild || e.defaultPrevented) return;
  trapTab(e, modalRoot.querySelector(".modal-panel"));
  if (e.key === "Escape") {
    e.preventDefault();
    requestCloseModal();
  }
});

export function bindModalDismiss(dispose = null) {
  disposeModal();
  unmountModal = dispose;
  restoreModalFocus ||= rememberFocus();
  appRoot.inert = true;
  if (modalCloseTimer) {
    clearTimeout(modalCloseTimer);
    modalCloseTimer = null;
  }
  modalDirty = false;
  resetModalRequestKey();
  const bg = document.getElementById("modal-bg");
  const panel = modalRoot.querySelector(".modal-panel");
  const closeBtn = document.getElementById("modal-close");
  const cancelBtn = document.getElementById("modal-cancel");

  if (closeBtn) closeBtn.setAttribute("aria-label", "关闭对话框");
  if (panel) {
    panel.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    const title = panel.querySelector(".modal-title");
    if (title) {
      title.tabIndex = -1;
      title.id ||= "current-dialog-title";
      panel.setAttribute("aria-labelledby", title.id);
    }
    panel.querySelectorAll("input.num:not([type])").forEach(el => {
      if (!el.hasAttribute("inputmode") && !el.hasAttribute("data-qfund-pnl") && !el.name.includes("pnl")) el.inputMode = "decimal";
    });
    panel.querySelectorAll(".form-field").forEach((group, index) => {
      const label = group.querySelector(":scope > label.form-label");
      const input = group.querySelector("input,textarea,select");
      if (label && input && !label.htmlFor) {
        input.id ||= "dialog-field-" + index;
        label.htmlFor = input.id;
      }
    });
    if (!panel.querySelector(".sheet-grabber")) {
      const grabber = document.createElement("div");
      grabber.className = "sheet-grabber";
      grabber.setAttribute("aria-hidden", "true");
      panel.prepend(grabber);
    }

    // 拖动只从抽屉顶部开始，表单滚动、横滑和系统取消手势都不能触发关闭。
    let start = null;
    let distance = 0;
    function endDrag(event) {
      if (!start) return;
      start = null;
      panel.style.transition = "";
      panel.style.transform = "";
      if (event.type === "touchend" && distance > 82) requestCloseModal();
      distance = 0;
    }

    panel.addEventListener("touchstart", (event) => {
      if (start) endDrag(event);
      if (window.innerWidth > 640 || event.touches.length !== 1 || panel.scrollTop > 0) return;
      if (!event.target.closest(".sheet-grabber, .modal-header") || event.target.closest("button")) return;
      const touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY };
    }, { passive: true });

    panel.addEventListener("touchmove", (event) => {
      if (!start) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || panel.scrollTop > 0) return endDrag(event);
      const dy = touch.clientY - start.y;
      if (dy < 0 || Math.abs(touch.clientX - start.x) > dy) return endDrag(event);
      distance = dy;
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        panel.style.transition = "none";
        panel.style.transform = `translateY(${Math.min(dy * 0.72, 220)}px)`;
      }
    }, { passive: true });

    panel.addEventListener("touchend", endDrag, { passive: true });
    panel.addEventListener("touchcancel", endDrag, { passive: true });

    const markDirty = (event) => {
      if (event.target.type === "search") return;
      setModalDirty(true);
    };
    panel.addEventListener("input", markDirty);
    panel.addEventListener("change", markDirty);
    // Give explicit field focus from the caller priority over the heading.
    queueMicrotask(() => {
      const active = document.activeElement;
      const protectAmount = document.documentElement.dataset.masked === "true" && active.matches("input.num") && active.value;
      if (panel.isConnected && (protectAmount || !panel.contains(active)) && !activeConfirmClose) {
        (title || panel).focus({ preventScroll: true });
      }
    });
  }

  if (bg && panel) {
    bg.addEventListener("mousedown", (e) => {
      if (e.target === bg) {
        panel.classList.remove("nudge");
        void panel.offsetWidth;
        panel.classList.add("nudge");
        setTimeout(() => panel.classList.remove("nudge"), 170);
      }
    });
  }
  if (closeBtn) closeBtn.addEventListener("click", requestCloseModal);
  if (cancelBtn) cancelBtn.addEventListener("click", requestCloseModal);
}

/**
 * 通用列表分页切片与分页栏渲染（统一控制所有长表格高度，每页默认 10 条）
 */
export { paginateList } from "./ledger.js";

export function renderPaginationHtml(meta, prefix) {
  if (!meta || meta.totalPages <= 1) return "";
  return `
    <div class="pagination-bar">
      <span class="text-subtle num">显示第 ${meta.startIdx + 1}–${meta.endIdx} 条，共 ${meta.total} 条</span>
      <div class="pagination-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="btn-${prefix}-prev" ${
          meta.page <= 1 ? "disabled" : ""
        }>上一页</button>
        <span class="pagination-indicator num">第 ${meta.page} / ${meta.totalPages} 页</span>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-${prefix}-next" ${
          meta.page >= meta.totalPages ? "disabled" : ""
        }>下一页</button>
      </div>
    </div>
  `;
}

export function bindPaginationEvents(container, prefix, meta, onPageChange) {
  const prevBtn = container.querySelector(`#btn-${prefix}-prev`);
  const nextBtn = container.querySelector(`#btn-${prefix}-next`);
  if (prevBtn) {
    prevBtn.addEventListener("click", () => {
      if (meta.page > 1) onPageChange(meta.page - 1);
    });
  }
  if (nextBtn) {
    nextBtn.addEventListener("click", () => {
      if (meta.page < meta.totalPages) onPageChange(meta.page + 1);
    });
  }
}

/**
 * 中文输入法（IME）安全搜索绑定：拼拼音期间不触发重绘，选词上屏后再更新列表
 */
export function bindImeSafeSearch(inputEl, onCommit) {
  if (!inputEl) return;
  let composing = false;
  inputEl.addEventListener("compositionstart", () => {
    composing = true;
  });
  inputEl.addEventListener("compositionend", (e) => {
    composing = false;
    onCommit(e.target.value, e.target.selectionStart);
  });
  inputEl.addEventListener("input", (e) => {
    if (composing || e.isComposing) return;
    onCommit(e.target.value, e.target.selectionStart);
  });
}
