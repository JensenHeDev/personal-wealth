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

let modalDirty = false;
let modalCloseTimer = null;

export function setModalDirty(flag) {
  modalDirty = Boolean(flag);
}

export function closeModal(immediate = false) {
  modalDirty = false;
  clearModalRequestKey();
  if (modalCloseTimer) {
    clearTimeout(modalCloseTimer);
    modalCloseTimer = null;
  }
  const bg = modalRoot.querySelector(".modal-backdrop");
  if (!bg || immediate) {
    modalRoot.innerHTML = "";
    return;
  }
  bg.classList.add("is-closing");
  modalCloseTimer = setTimeout(() => {
    modalRoot.innerHTML = "";
    modalCloseTimer = null;
  }, 115);
}

export function bindSafeSubmit(formEl, asyncHandler, loadingText = "正在保存…") {
  if (!formEl) return;
  formEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (formEl.dataset.submitting === "1") return;
    formEl.dataset.submitting = "1";

    const submitBtn = formEl.querySelector('button[type="submit"]');
    const origHtml = submitBtn ? submitBtn.innerHTML : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = loadingText;
    }

    try {
      await asyncHandler(e);
    } finally {
      formEl.dataset.submitting = "0";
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
    btnEl.dataset.busy = "1";
    btnEl.disabled = true;
    try {
      await asyncHandler(e);
    } finally {
      btnEl.dataset.busy = "0";
      if (btnEl.isConnected) {
        btnEl.disabled = false;
      }
    }
  });
}

let activeConfirmClose = null;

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
      setTimeout(() => {
        host.remove();
        resolve(result);
      }, 115);
    }

    function onKey(e) {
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
    okBtn.focus();
  });
}

export async function requestCloseModal() {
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
  if (e.key === "Escape" && !activeConfirmClose && modalRoot.innerHTML) {
    requestCloseModal();
  }
});

export function bindModalDismiss() {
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

  if (panel) {
    const markDirty = () => {
      modalDirty = true;
    };
    panel.addEventListener("input", markDirty);
    panel.addEventListener("change", markDirty);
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
export function paginateList(items, currentPage = 1, pageSize = 10) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Number(currentPage) || 1), totalPages);
  const startIdx = (page - 1) * pageSize;
  return {
    items: items.slice(startIdx, startIdx + pageSize),
    page,
    totalPages,
    total,
    startIdx,
    endIdx: Math.min(startIdx + pageSize, total),
  };
}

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
