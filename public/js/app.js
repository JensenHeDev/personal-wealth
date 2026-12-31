import { initPwa } from "./pwa.js";
import { dashboardUrl, readDashboardPage, invalidatePages, clearDashboardHistory,
  preparedDashboard, prepareNavigation } from "./pages.js";
import { dashboardLoaded, initSync, ledgerSession, renderSync, resetSync } from "./sync.js";
import { createLedgerHost } from "./ledger-host.js";
import { routeFromHash } from "./ledger.js";
import { apiFetch, newBusinessId } from "./api.js";
import { escapeHtml } from "./format.js";
import { brand, glyph } from "./art.js";
import { openQuickCheckinModal } from "./modals/accounts.js";
import { openSettingsModal } from "./modals/system.js";
import { openExpenseModal, openBudgetModal } from "./modals/records.js";
import { appActions, cleanupViewEffects, resetSession, state, toggleTheme } from "./state.js";
import { appRoot, bindSafeClick, modalRoot, showToast, bindModalDismiss, closeModal, confirmDialog, dialogOpen, requestCloseModal, rememberFocus } from "./ui.js";
import { renderAccountsTab } from "./views/accounts.js";
import { renderBillsTab } from "./views/bills.js";
import { renderAuth } from "./views/auth.js";
import { renderExpensesTab } from "./views/expenses.js";
import { renderOverviewTab } from "./views/overview.js";
import { renderReview } from "./views/review.js";
import { renderArchive, renderFlow } from "./views/archive.js";
import { renderStockpileTab } from "./views/stockpile.js";
import { renderWoolTab } from "./views/wool.js";

const tabs = [
  ["overview","财务总览","navOverview",renderOverviewTab,"总览"],
  ["accounts","资金与负债","navAccounts",renderAccountsTab,"账户"],
  ["expenses","日常收支","navExpenses",renderExpensesTab,"收支"],
  ["bills","账单与计划","calendar",renderBillsTab,"账单"],
  ["wool","薅羊毛","navWool",renderWoolTab,"羊毛"],
  ["stockpile","囤货估值","navStockpile",renderStockpileTab,"囤货"],
  ["history","资产快照","history",renderArchive],
  ["flow","资金流向","flow",renderFlow],
  ["review","财务复盘","budget",renderReview],
];
const tabByKey = key => tabs.find(t => t[0] === key);
const routeKeys = tabs.map(([key]) => key);
const host = createLedgerHost({
  browser:window, getSession:ledgerSession, onAction:handleNativeAction,
  onBack() {
    if (!dialogOpen()) return false;
    requestCloseModal();
    return true;
  },
});
appActions.host = host;
window.__pwMenuAction = host.menu;
window.addEventListener("pagehide", () => host.suspend(true));
window.addEventListener("pageshow", () => host.suspend(false));
const currentRoute = () => host.fixedUrl
  ? (tabByKey(history.state?.ledgerTab)?.[0] || "overview") : routeFromHash(location.hash, routeKeys);
function setRoute(method, tab) {
  if (host.fixedUrl) history[method]({ ledgerTab:tab }, "");
  else history[method](null, "", "#" + tab);
}
let loadId = 0;
let activeRead;
// A cold destination has no matching data yet. A prepared destination becomes
// the active page synchronously, while its request continues in the background.
let destination, warmTimer;
let compact = localStorage.getItem("pw_rail") === "compact";

// A successful write can affect balances, budgets, forecasts and other pages.
// Reload the exact active query at a fresh watermark, preserving the shell.
function refreshPage() {
  return refreshDashboard();
}

function refreshDashboard(tab = state.activeTab, period = state.reviewPeriod, reuse = false) {
  // A write finishing during navigation needs a fresh read of the destination.
  // Only dashboard GETs share this controller. Never reuse a pre-write read.
  if (destination) {
    ({tab, period} = destination);
  }
  clearTimeout(warmTimer);
  if (!reuse) clearDashboardHistory();
  const delay = activeRead && destination ? 75 : 0;
  activeRead?.controller.abort();
  const request = {id:++loadId, controller:new AbortController(), tab, period, pushed:destination?.pushed};
  activeRead = request;
  request.done = loadDashboard(request, delay, reuse);
  return request.done;
}

async function loadDashboard({id:requestId, controller, tab, period}, delay, reuse) {
  const current = () => requestId === loadId && state.authenticated;
  const timeout = setTimeout(() => controller.abort(), 12000);
  const preview = reuse && destination && preparedDashboard(tab, period);
  const url = dashboardUrl(tab, period);
  document.getElementById("refresh-error")?.remove();
  try {
    if (preview) {
      appRoot.removeAttribute("aria-busy");
      appRoot.dataset.refreshing = "true";
      installDashboard(tab, preview, true);
    } else {
      delete appRoot.dataset.refreshing;
      appRoot.setAttribute("aria-busy", "true");
      if (destination) {
        destination.error = "";
        renderDestination();
      }
    }
    const payload = await readDashboardPage(tab, url, current, controller.signal, delay, reuse);
    if (!current()) return false;
    if (controller.signal.aborted) throw Error("请求超时");
    if (state.dashboard && payload.user.id !== state.dashboard.user.id) {
      throw Object.assign(Error("账本已切换"), {status:401});
    }
    // Keep the already interactive DOM, including any focus or filter edits,
    // when the server confirms the exact snapshot displayed on the first frame.
    if ((reuse && payload === state.dashboard && state.activeTab === tab) ||
        (preview && state.dashboard === preview && payload.ledgerVersion === preview.ledgerVersion &&
          payload.today === preview.today)) dashboardLoaded();
    else installDashboard(tab, payload, false);
    warmTimer = setTimeout(prepareNavigation, 180);
    return true;
  } catch (err) {
    if (requestId !== loadId) return false;
    if (err.status === 401 || err.status === 403) {
      state.authenticated = false;
      state.dashboard = null;
      closeModal(true);
      render();
    } else {
      const message = controller.signal.aborted ? "加载超时，请检查网络后重试" :
        !navigator.onLine || err instanceof TypeError ? "暂时无法连接账本，请检查网络后重试" : err.message;
      if (destination) {
        destination.error = message;
        renderDestination();
      } else if (state.dashboard && state.activeTab === tab && document.getElementById("tab-content")) {
        const note = document.createElement("div");
        note.id = "refresh-error";
        note.setAttribute("role","alert");
        note.innerHTML = '<span>更新失败，当前显示上次数据</span><button type="button" class="btn btn-secondary" id="retry-tab">重试</button>';
        note.querySelector("button").onclick = () => refreshDashboard(tab, period);
        document.getElementById("tab-content").before(note);
      } else {
        showToast(message, true);
        if (!state.dashboard) showRetry({message});
      }
    }
    return false;
  } finally {
    clearTimeout(timeout);
    if (requestId === loadId) {
      activeRead = null;
      delete appRoot.dataset.refreshing;
      appRoot.removeAttribute("aria-busy");
    }
  }
}

function installDashboard(tab, payload, preview) {
  const restore = rememberFocus();
  state.activeTab = tab;
  if (tab === "review") state.reviewPeriod = payload.review.period;
  state.dashboard = payload;
  if (payload.page) state[{history:"snapshotPage",expenses:"expensePage",wool:"woolPage"}[tab]] = payload.page.page;
  if (!preview) dashboardLoaded();
  destination = null;
  if (!document.getElementById("tab-content")) {
    renderMainApp();
    window.scrollTo(0, 0);
    document.querySelector(".workspace-title h1")?.focus({ preventScroll: true });
  } else {
    updateNavigation(tab);
    updateControls();
    mountTab();
    restore();
  }
  host.update();
}

function navigate(tab, period = state.reviewPeriod) {
  if (!tabByKey(tab) || dialogOpen() || !state.authenticated) return false;
  if (activeRead?.tab === tab && activeRead.period === period) return activeRead.done;
  // A burst of taps should occupy one history entry. Back still reaches
  // the last settled screen, including while a slow request is pending.
  const replacing = activeRead?.pushed;
  const pushed = currentRoute() !== tab;
  if (pushed) setRoute(replacing ? "replaceState" : "pushState", tab);
  return openTab(tab, period, pushed);
}

function openTab(tab, period, pushed = false) {
  if (state.dashboard && (destination || state.activeTab !== tab)) {
    invalidatePages();
    cleanupViewEffects();
    destination = {tab, period, pushed};
  }
  const changing = !!destination;
  const done = refreshDashboard(tab, period, true);
  if (changing) {
    window.scrollTo(0, 0);
    document.querySelector(".workspace-title h1")?.focus({preventScroll:true});
  }
  return done;
}

async function loadRoute() {
  const tab = currentRoute();
  const request = loadId + 1;
  const ok = await openTab(tab, state.reviewPeriod);
  if (request !== loadId || !state.dashboard) return;
  // Keep the address and the visible page in sync after failed history loads.
  const key = ok ? tab : destination?.tab ?? state.activeTab;
  if (host.fixedUrl ? currentRoute() !== key : (location.hash || key !== "overview") && location.hash !== "#" + key) {
    setRoute("replaceState", key);
  }
}

async function handleNativeAction(action, payload) {
  const owner = ledgerSession();
  if (!owner || dialogOpen()) return;
  switch (action) {
    case "tab": return navigate(payload);
    case "open-settings": return openSettingsModal();
    case "quick-checkin": return openQuickCheckinModal();
    case "toggle-mask": return toggleMask();
    case "reminder-click": return openExpenseModal();
    case "save-snapshot": {
      const button = document.getElementById("btn-save-snapshot");
      if (!button || button.disabled) return;
      const confirmed = await confirmDialog({
        title:button.title + "？", message:"将当前账本的资产余额记入今日快照。",
        confirmText:"保存快照", danger:false,
      });
      if (confirmed && owner === ledgerSession() && button.isConnected && !dialogOpen()) button.click();
    }
  }
}

function renderAuthRoute() {
  clearTimeout(warmTimer);
  delete appRoot.dataset.refreshing;
  clearDashboardHistory();
  resetSync();
  invalidatePages();
  loadId++;
  activeRead?.controller.abort();
  activeRead = destination = null;
  appRoot.removeAttribute("aria-busy");
  resetSession();
  document.title = "Personal Ledger · 个人资产仪表盘";
  renderAuth();
}

function render() {
  cleanupViewEffects();
  if (!state.authenticated) return renderAuthRoute();
  if (state.dashboard) renderMainApp();
}

function updateNavigation(tab) {
  const title = tabByKey(tab)[1];
  document.title = title + " · Personal Ledger";
  appRoot.querySelector(".workspace-title h1").textContent = title;
  for (const button of appRoot.querySelectorAll(".rail [data-tab], .phone-tabs button")) {
    const selected = button.id === "more-pages" ? tabs.slice(4).some(([key]) => key === tab) : button.dataset.tab === tab;
    button.classList.toggle("selected", selected);
    if (selected) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function renderDestination() {
  const {tab, period, error} = destination;
  updateNavigation(tab);
  const el = document.getElementById("tab-content");
  delete el.dataset.view;
  el.innerHTML = error ?
    `<div class="tab-status"><p role="alert">${escapeHtml(error)}</p>
      <button type="button" class="btn btn-secondary" id="retry-tab">重新加载</button></div>` :
    `<div class="tab-status" role="status">正在加载${tabByKey(tab)[1]}…</div>`;
  if (error) el.querySelector("button").onclick = () => navigate(tab, period);
}

function mountTab() {
  cleanupViewEffects();
  const el = document.getElementById("tab-content");
  el.dataset.view = state.activeTab;
  tabByKey(state.activeTab)[3](el);
}

function toggleMask() {
  state.masked = !state.masked;
  localStorage.setItem("pw_masked", state.masked ? "1" : "0");
  renderMainApp();
}

function updateControls() {
  const { metrics, today } = state.dashboard;
  const saved = metrics.hasTodaySnapshot;
  const snapshot = document.getElementById("btn-save-snapshot");
  snapshot.innerHTML = glyph(saved ? "check" : "camera") + `<span>${saved ? "更新今日快照" : "记录今日快照"}</span>`;
  snapshot.title = saved ? "更新今日快照" : "记录今日快照";
  snapshot.setAttribute("aria-label", snapshot.title);
  document.querySelector(".workspace-date").textContent = today.replaceAll("-", " / ");
}

function renderMainApp() {
  invalidatePages();
  const restore = rememberFocus();
  document.documentElement.dataset.masked = String(state.masked);
  const { user } = state.dashboard;
  const nav = (a,b,phone = false) => tabs.slice(a,b).map(([key,name,icon,,short]) =>
    `<button type="button" data-tab="${key}" title="${name}" aria-label="${name}">
      ${glyph(icon)}<span>${phone ? short : name}</span></button>`).join("");
  const button = (id,icon,label,extra = "") => `<button type="button" id="${id}" class="tool ${extra}" aria-label="${label}" title="${label}">${glyph(icon)}</button>`;
  appRoot.innerHTML = `<div class="workspace ${compact ? "rail-small" : ""}">
    <aside class="rail">
      <div class="rail-brand">${brand}<span>Personal Ledger</span></div>
      <nav aria-label="主导航">
        <small>我的账本</small>${nav(0,4)}
        <small>专项账本</small>${nav(4,6)}
        <small>资产分析</small>${nav(6)}
      </nav>
      <div class="rail-footer">
        <button type="button" id="rail-toggle" title="${compact?"展开导航":"折叠导航"}" aria-label="${compact?"展开导航":"折叠导航"}">${glyph(compact?"expand":"collapse")}<span>折叠导航</span></button>
        <button type="button" class="user-chip" id="user-settings" aria-label="账号与设置">
          <span class="initial">${state.masked ? "•" : escapeHtml([...user.username][0].toUpperCase())}</span>
          <span>${state.masked ? "当前账本" : escapeHtml(user.username)}<small>账号与设置</small></span>${glyph("settings")}</button>
      </div>
    </aside>
    <div class="workspace-body">
      <header class="workspace-header">
        <div class="workspace-title">${brand}<h1 tabindex="-1"></h1><span class="workspace-date"></span></div>
        <div class="workspace-tools">
          <button type="button" id="find-ledger" class="tool finder" aria-label="搜索账本与操作">${glyph("search")}<span>搜索</span><kbd>Ctrl K</kbd></button>
          ${button("btn-toggle-theme",state.theme === "dark"?"sun":"moon",state.theme === "dark"?"切换浅色":"切换深色")}
          ${button("btn-toggle-mask",state.masked?"eyeOff":"eye",state.masked?"显示金额":"隐藏金额")}
          ${button("btn-open-settings","settings","偏好设置、数据备份与账号")}
        </div>
      </header>
      <div class="workspace-inner">
        <button type="button" id="ledger-sync" aria-live="polite" aria-haspopup="dialog"></button>
        <div class="workspace-actions">
          <button class="btn btn-primary" id="add-anywhere">${glyph("plus")}记一笔</button>
          <button class="btn btn-secondary" id="btn-quick-checkin" aria-label="快速盘点">${glyph("sliders")}<span>快速盘点</span></button>
          <button class="btn btn-secondary" id="btn-save-snapshot"></button>
        </div>
        <main class="page-container" id="tab-content"></main>
      </div>
      <nav class="phone-tabs" aria-label="移动端主导航">${nav(0,4,true)}
        <button type="button" id="more-pages" aria-haspopup="dialog">${glyph("menu")}<span>更多</span></button>
      </nav>
    </div></div>`;
  appRoot.querySelectorAll("[data-tab]").forEach(btn => btn.onclick = () => navigate(btn.dataset.tab));
  // Chromium can consider a field visible even when the fixed phone navigation covers it.
  const phoneTabs = appRoot.querySelector(".phone-tabs");
  appRoot.querySelector("#tab-content").addEventListener("focusin", ({ target }) => {
    if (!phoneTabs.offsetHeight || !target.matches("button, input, select, textarea, summary, [tabindex]")) return;
    const box = target.getBoundingClientRect();
    if (box.bottom > phoneTabs.getBoundingClientRect().top && box.top < innerHeight) {
      target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    }
  });
  renderSync();
  const bind = (id, fn) => { document.getElementById(id).onclick = fn; };
  bind("rail-toggle", () => {
    compact = !compact;
    localStorage.setItem("pw_rail", compact ? "compact" : "expanded");
    renderMainApp();
  });
  document.getElementById("btn-toggle-mask").setAttribute("aria-pressed", String(state.masked));
  bind("btn-toggle-mask", toggleMask);
  bind("btn-toggle-theme", toggleTheme);
  bind("user-settings", openSettingsModal);
  bind("btn-open-settings", openSettingsModal);
  bind("add-anywhere", () => openExpenseModal());
  bind("btn-quick-checkin", openQuickCheckinModal);
  bind("find-ledger", openFinder);
  bind("more-pages", () => {
    modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel page-menu">
      <div class="modal-header"><h3 class="modal-title">更多账本与分析</h3><button class="tool" id="modal-close">${glyph("close")}</button></div>
      <div class="command-list">${nav(4)}</div></section></div>`;
    bindModalDismiss();
    modalRoot.querySelectorAll("[data-tab]").forEach(btn => {
      if (btn.dataset.tab === (destination?.tab ?? state.activeTab)) {
        btn.classList.add("selected");
        btn.setAttribute("aria-current", "page");
      }
      btn.onclick = () => { closeModal(true); navigate(btn.dataset.tab); };
    });
    modalRoot.querySelector("[data-tab]").focus();
  });
  let snapshotRequest;
  bindSafeClick(document.getElementById("btn-save-snapshot"), async () => {
    try {
      const saved = state.dashboard.metrics.hasTodaySnapshot;
      const day = state.dashboard.today;
      snapshotRequest ??= {origin:"copy",posted_on:day,snapshot_date:day,batch_id:newBusinessId()};
      await apiFetch("/api/snapshots", { method:"POST", body:snapshotRequest });
      snapshotRequest = null;
      showToast(saved ? "已更新今日资产快照" : "已保存今日资产快照");
      await refreshPage("history");
    } catch (err) {
      if (err.status) snapshotRequest = null;
      showToast(err.message, true);
    }
  });
  updateControls();
  if (destination) renderDestination();
  else {
    updateNavigation(state.activeTab);
    mountTab();
  }
  restore();
}

function openFinder() {
  const entries = tabs.map(([key,name,icon]) => [name,icon,()=>navigate(key)]);
  entries.push(["记一笔收入或支出","plus",()=>openExpenseModal()], ["快速盘点","sliders",openQuickCheckinModal],
    ["设置月度预算","budget",openBudgetModal], ["偏好设置与备份","settings",openSettingsModal]);
  for (const acc of state.dashboard.fundAccounts) {
    entries.push([[acc.name,acc.ticker].filter(Boolean).join(" · "),"wallet",()=>{
      state.accountsFundSearch = acc.name;
      state.accountCategoryFilter = "all";
      state.collapsedAccountGroups = {};
      navigate("accounts");
    }]);
  }
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel command-panel">
    <div class="modal-header"><h3 class="modal-title">搜索账本与操作</h3><button class="tool" id="modal-close">${glyph("close")}</button></div>
    <input id="ledger-search" type="search" class="input" aria-label="搜索账本与操作" placeholder="输入页面、功能、资金账户或代码" autocomplete="off">
    <div class="command-list"></div></section></div>`;
  bindModalDismiss();
  const input = document.getElementById("ledger-search");
  const list = modalRoot.querySelector(".command-list");
  const filter = () => {
    const matched = entries.filter(([name]) => name.toLowerCase().includes(input.value.trim().toLowerCase()));
    list.innerHTML = matched.map(([name,icon])=>`<button type="button">${glyph(icon)}${escapeHtml(name)}${glyph("arrow")}</button>`).join("") || '<p class="text-muted">未找到匹配的账户或操作</p>';
    list.querySelectorAll("button").forEach((btn, i) => btn.onclick = () => { closeModal(true); matched[i][2](); });
  };
  input.oninput = e => { if (!e.isComposing) filter(); };
  input.oncompositionend = filter;
  list.onkeydown = e => {
    if (e.isComposing || !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const choices = [...list.querySelectorAll("button")];
    const index = choices.indexOf(e.target);
    const next = e.key === "Home" ? 0 : e.key === "End" ? choices.length - 1 : index + (e.key === "ArrowDown" ? 1 : -1);
    (choices[next] || input).focus();
  };
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Enter") list.querySelector("button")?.click();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      (e.key === "ArrowDown" ? list.firstElementChild : list.lastElementChild)?.focus();
    }
  };
  filter();
  input.focus();
}

Object.assign(appActions, { render, renderMainApp, installDashboard, refreshDashboard, refreshPage, navigate, loadRoute,
  async toggleValuationMode(mode) {
    try {
      await apiFetch("/api/settings", {method:"PATCH", body:{stockpile_valuation_mode:mode}});
      await refreshDashboard();
      showToast(mode === "market" ? "已切换为当前估值" : "已切换为成本价");
    } catch(err) { showToast(err.message,true); }
  },
});

window.addEventListener("keydown", e => {
  if (!state.authenticated || !state.dashboard || dialogOpen() || e.isComposing || e.repeat || e.defaultPrevented) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    openFinder();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input,textarea,select,[contenteditable]")) return;
  if (/^[1-9]$/.test(e.key)) navigate(tabs[Number(e.key)-1][0]);
  if (e.key.toLowerCase() === "m") toggleMask();
  if (e.key === "/") {
    e.preventDefault();
    const search = document.querySelector("[data-search-input]");
    if (search) { search.focus(); search.select(); } else openFinder();
  }
});
window.addEventListener("popstate", () => {
  if (!state.authenticated) return;
  if (dialogOpen()) {
    // Back first dismisses the top layer. If a draft is dirty the user may
    // continue editing, with both the current route and data left untouched.
    setRoute("pushState", destination?.tab ?? state.activeTab);
    requestCloseModal();
    return;
  }
  loadRoute();
});
initSync();
function showRetry(err) {
  appRoot.innerHTML = `<div class="boot-screen"><p>${escapeHtml(err.message)}</p><button class="btn btn-primary">重新连接</button></div>`;
  appRoot.querySelector("button").onclick = bootstrap;
}

function updateThemeButton() {
  const button = document.getElementById("btn-toggle-theme");
  if (!button) return;
  const dark = state.theme === "dark";
  button.innerHTML = glyph(dark ? "sun" : "moon");
  button.title = dark ? "切换浅色" : "切换深色";
  button.setAttribute("aria-label", button.title);
}
window.addEventListener("ledger-theme-change", updateThemeButton);

async function bootstrap() {
  try {
    const status = await apiFetch("/api/auth/status");
    state.authChecked = true;
    state.authenticated = status.authenticated;
    state.allowRegistration = status.allowRegistration;
    state.hasAnyUser = status.hasAnyUser;
    state.authMode = status.hasAnyUser ? "login" : "register";

    if (state.authenticated) {
      await loadRoute();
    } else {
      render();
    }
  } catch (err) {
    showRetry(err);
  }
}

bootstrap();
initPwa();
