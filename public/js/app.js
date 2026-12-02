import { apiFetch } from "./api.js";
import { escapeHtml } from "./format.js";
import { icons } from "./icons.js";
import { openQuickCheckinModal } from "./modals/accounts.js";
import { openSettingsModal } from "./modals/system.js";
import { appActions, cleanupViewEffects, state, toggleTheme } from "./state.js";
import { appRoot, bindSafeClick, modalRoot, showToast } from "./ui.js";
import { renderAccountsTab } from "./views/accounts.js";
import { renderAuth } from "./views/auth.js";
import { renderExpensesTab } from "./views/expenses.js";
import { renderOverviewTab } from "./views/overview.js";
import { renderStockpileTab } from "./views/stockpile.js";
import { renderWoolTab } from "./views/wool.js";

async function toggleValuationMode(mode) {
  try {
    await apiFetch("/api/settings", {
      method: "PATCH",
      body: { stockpile_valuation_mode: mode },
    });
    showToast(mode === "market" ? "已切换为「当前估值」口径" : "已切换为「成本价」口径");
    await refreshDashboard();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function refreshDashboard() {
  try {
    state.dashboard = await apiFetch("/api/dashboard");
    if (state.authenticated && document.getElementById("tab-content")) {
      const snapBtn = document.getElementById("btn-save-snapshot");
      if (snapBtn && state.dashboard?.metrics) {
        const hasToday = Boolean(state.dashboard.metrics.hasTodaySnapshot);
        snapBtn.innerHTML = `${hasToday ? icons.check : icons.camera}<span>${
          hasToday ? "更新今日快照" : "记录今日快照"
        }</span>`;
      }
      mountActiveTab(false);
    } else {
      render();
    }
  } catch (err) {
    if (err.status === 401) {
      state.authenticated = false;
      state.dashboard = null;
      render();
      return;
    }
    showToast(err.message, true);
  }
}

function render() {
  if (!state.authenticated || !state.dashboard) {
    renderAuth();
    return;
  }
  renderMainApp();
}

function mountActiveTab(animate = false) {
  cleanupViewEffects();
  const tabContainer = document.getElementById("tab-content");
  if (!tabContainer) return;

  appRoot.querySelectorAll("[data-tab]").forEach((btn) => {
    const isActive = btn.getAttribute("data-tab") === state.activeTab;
    btn.classList.toggle("active", isActive);
    if (isActive) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  });

  tabContainer.classList.toggle("tab-fixed-viewport", state.activeTab !== "overview");

  if (animate) {
    tabContainer.classList.remove("tab-panel-enter");
    void tabContainer.offsetWidth;
    tabContainer.classList.add("tab-panel-enter");
  }

  if (state.activeTab === "overview") {
    renderOverviewTab(tabContainer);
  } else if (state.activeTab === "accounts") {
    renderAccountsTab(tabContainer);
  } else if (state.activeTab === "expenses") {
    renderExpensesTab(tabContainer);
  } else if (state.activeTab === "wool") {
    renderWoolTab(tabContainer);
  } else if (state.activeTab === "stockpile") {
    renderStockpileTab(tabContainer);
  }
}

function renderMainApp() {
  cleanupViewEffects();
  const { user, today, metrics } = state.dashboard;

  appRoot.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand-group">
          <div class="brand-mark">${icons.ledger}</div>
          <div>
            <div class="brand-title">Personal Ledger</div>
            <div class="brand-sub num">${escapeHtml(today)} · ${escapeHtml(user.username)}</div>
          </div>
        </div>

        <nav class="segmented" aria-label="主导航">
          <button type="button" class="segmented-btn ${
            state.activeTab === "overview" ? "active" : ""
          }" data-tab="overview">总览与快照</button>
          <button type="button" class="segmented-btn ${
            state.activeTab === "accounts" ? "active" : ""
          }" data-tab="accounts">资金与负债</button>
          <button type="button" class="segmented-btn ${
            state.activeTab === "expenses" ? "active" : ""
          }" data-tab="expenses">每日消费</button>
          <button type="button" class="segmented-btn ${
            state.activeTab === "wool" ? "active" : ""
          }" data-tab="wool">薅羊毛</button>
          <button type="button" class="segmented-btn ${
            state.activeTab === "stockpile" ? "active" : ""
          }" data-tab="stockpile">囤货估值</button>
        </nav>

        <div class="topbar-actions">
          <button type="button" id="btn-toggle-theme" class="btn btn-ghost" title="${
            state.theme === "dark" ? "切换到白天模式" : "切换到黑夜模式"
          }" aria-label="${state.theme === "dark" ? "切换到白天模式" : "切换到黑夜模式"}">
            ${state.theme === "dark" ? icons.sun : icons.moon}
          </button>
          <button type="button" id="btn-toggle-mask" class="btn btn-ghost ${
            state.masked ? "btn-mask-active" : ""
          }" title="${
            state.masked ? "显示真实金额" : "隐藏全站金额（防窥屏）"
          }" aria-label="${state.masked ? "显示真实金额" : "隐藏全站金额"}">
            ${state.masked ? icons.eyeOff : icons.eye}
          </button>
          <button type="button" id="btn-quick-checkin" class="btn btn-secondary">
            ${icons.sliders}
            <span>快速盘点</span>
          </button>
          <button type="button" id="btn-save-snapshot" class="btn btn-primary">
            ${metrics.hasTodaySnapshot ? icons.check : icons.camera}
            <span>${metrics.hasTodaySnapshot ? "更新今日快照" : "记录今日快照"}</span>
          </button>
          <button type="button" id="btn-open-settings" class="btn btn-ghost" title="偏好设置、数据备份与账号" aria-label="偏好设置、数据备份与账号">
            ${icons.settings}
          </button>
        </div>
      </div>
    </header>

    <main class="page-container" id="tab-content"></main>

    <nav class="mobile-bottom-nav" aria-label="移动端主导航">
      <button type="button" class="mobile-nav-item ${
        state.activeTab === "overview" ? "active" : ""
      }" data-tab="overview">
        <span class="mobile-nav-icon">${icons.navOverview}</span>
        <span class="mobile-nav-label">总览</span>
      </button>
      <button type="button" class="mobile-nav-item ${
        state.activeTab === "accounts" ? "active" : ""
      }" data-tab="accounts">
        <span class="mobile-nav-icon">${icons.navAccounts}</span>
        <span class="mobile-nav-label">资金</span>
      </button>
      <button type="button" class="mobile-nav-item ${
        state.activeTab === "expenses" ? "active" : ""
      }" data-tab="expenses">
        <span class="mobile-nav-icon">${icons.navExpenses}</span>
        <span class="mobile-nav-label">消费</span>
      </button>
      <button type="button" class="mobile-nav-item ${
        state.activeTab === "wool" ? "active" : ""
      }" data-tab="wool">
        <span class="mobile-nav-icon">${icons.navWool}</span>
        <span class="mobile-nav-label">羊毛</span>
      </button>
      <button type="button" class="mobile-nav-item ${
        state.activeTab === "stockpile" ? "active" : ""
      }" data-tab="stockpile">
        <span class="mobile-nav-icon">${icons.navStockpile}</span>
        <span class="mobile-nav-label">囤货</span>
      </button>
    </nav>
  `;

  appRoot.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.getAttribute("data-tab");
      if (nextTab === state.activeTab) return;
      state.activeTab = nextTab;
      mountActiveTab(true);
      if (window.innerWidth <= 768) {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    });
  });

  document.getElementById("btn-toggle-theme").addEventListener("click", toggleTheme);

  document.getElementById("btn-toggle-mask").addEventListener("click", () => {
    state.masked = !state.masked;
    localStorage.setItem("pw_masked", state.masked ? "1" : "0");
    renderMainApp();
  });

  document.getElementById("btn-quick-checkin").addEventListener("click", () => {
    openQuickCheckinModal();
  });

  bindSafeClick(document.getElementById("btn-save-snapshot"), async () => {
    try {
      await apiFetch("/api/snapshots", {
        method: "POST",
        body: { snapshot_date: today },
      });
      showToast(metrics.hasTodaySnapshot ? "已更新今日资产快照" : "已保存今日资产快照");
      await refreshDashboard();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("btn-open-settings").addEventListener("click", () => {
    openSettingsModal();
  });

  mountActiveTab(false);
}

appActions.render = render;
appActions.renderMainApp = renderMainApp;
appActions.refreshDashboard = refreshDashboard;
appActions.toggleValuationMode = toggleValuationMode;

const TAB_KEYS = ["overview", "accounts", "expenses", "wool", "stockpile"];
window.addEventListener("keydown", (e) => {
  if (!state.authenticated || !state.dashboard) return;
  if (modalRoot.innerHTML) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) {
    return;
  }

  if (e.key >= "1" && e.key <= "5") {
    const nextTab = TAB_KEYS[Number(e.key) - 1];
    if (nextTab && nextTab !== state.activeTab) {
      e.preventDefault();
      state.activeTab = nextTab;
      mountActiveTab(true);
    }
    return;
  }

  if (e.key === "m" || e.key === "M") {
    e.preventDefault();
    state.masked = !state.masked;
    localStorage.setItem("pw_masked", state.masked ? "1" : "0");
    renderMainApp();
    showToast(state.masked ? "已开启防窥隐藏金额" : "已恢复显示真实金额");
    return;
  }

  if (e.key === "/") {
    const searchEl = document.querySelector("[data-search-input]");
    if (searchEl) {
      e.preventDefault();
      searchEl.focus();
      searchEl.select();
    }
  }
});

async function bootstrap() {
  try {
    const status = await apiFetch("/api/auth/status");
    state.authChecked = true;
    state.authenticated = status.authenticated;
    state.allowRegistration = status.allowRegistration;
    state.hasAnyUser = status.hasAnyUser;
    state.authMode = status.hasAnyUser ? "login" : "register";

    if (state.authenticated) {
      await refreshDashboard();
    } else {
      render();
    }
  } catch (err) {
    appRoot.innerHTML = `<div class="boot-screen"><div class="error-box">${escapeHtml(
      err.message
    )}</div></div>`;
  }
}

bootstrap();

if (
  "serviceWorker" in navigator &&
  (location.protocol === "https:" ||
    location.hostname === "localhost" ||
    location.hostname === "127.0.0.1")
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
