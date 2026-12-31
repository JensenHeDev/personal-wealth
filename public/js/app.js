import { applyMessages, initLanguage } from "./language.js";
import { currentLanguage, t, translator } from "./i18n.js";
import { initPwa, renderInstallOption } from "./pwa.js";
import { dashboardUrl, readDashboardPage, invalidatePages, clearDashboardHistory, pendingFilter,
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
  ["overview","nav.overview","navOverview",renderOverviewTab,"short.overview"],
  ["accounts","nav.accounts","navAccounts",renderAccountsTab,"short.accounts"],
  ["expenses","nav.expenses","navExpenses",renderExpensesTab,"short.expenses"],
  ["bills","nav.bills","calendar",renderBillsTab,"short.bills"],
  ["wool","nav.wool","navWool",renderWoolTab,"short.wool"],
  ["stockpile","nav.stockpile","navStockpile",renderStockpileTab,"short.stockpile"],
  ["history","nav.history","history",renderArchive],
  ["flow","nav.flow","flow",renderFlow],
  ["review","nav.review","budget",renderReview],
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
    if (controller.signal.aborted) throw Error(t("nav.timeout"));
    if (state.dashboard && payload.user.id !== state.dashboard.user.id) {
      throw Object.assign(Error(t("nav.changed")), {status:401});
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
      const message = controller.signal.aborted ? t("nav.slow") :
        !navigator.onLine || err instanceof TypeError ? t("nav.offline") : err.message;
      if (destination) {
        destination.error = message;
        renderDestination();
      } else if (state.dashboard && state.activeTab === tab && document.getElementById("tab-content")) {
        const note = document.createElement("div");
        note.id = "refresh-error";
        note.setAttribute("role","alert");
        note.innerHTML = `<span>${t("nav.previous")}</span><button type="button" class="btn btn-secondary" id="retry-tab">${t("nav.retry")}</button>`;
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
        title:button.title + (currentLanguage() === "en" ? "?" : "？"), message:t("nav.snapshotConfirm"),
        confirmText:t("nav.snapshotSave"), danger:false,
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
  document.title = t("app.title");
  renderAuth();
}

function render() {
  cleanupViewEffects();
  if (!state.authenticated) return renderAuthRoute();
  if (state.dashboard) renderMainApp();
}

function updateNavigation(tab) {
  const title = t(tabByKey(tab)[1]);
  document.title = title + " · Personal Ledger";
  appRoot.querySelector(".workspace-title h1").textContent = title;
  for (const button of appRoot.querySelectorAll(".rail [data-tab], .phone-tabs button")) {
    if (button.dataset.tab) {
      const [,name,,,short] = tabByKey(button.dataset.tab);
      button.title = t(name);
      button.setAttribute("aria-label", t(name));
      button.querySelector("span").textContent = t(button.closest(".phone-tabs") ? short : name);
    }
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
      <button type="button" class="btn btn-secondary" id="retry-tab">${t("nav.reload")}</button></div>` :
    `<div class="tab-status" role="status">${t("nav.loading", { page:t(tabByKey(tab)[1]) })}</div>`;
  if (error) el.querySelector("button").onclick = () => navigate(tab, period);
}

function mountTab(selection) {
  cleanupViewEffects();
  const el = document.getElementById("tab-content");
  el.dataset.view = state.activeTab;
  tabByKey(state.activeTab)[3](el, selection);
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
  snapshot.innerHTML = glyph(saved ? "check" : "camera") + `<span>${saved ? t("nav.updateSnapshot") : t("nav.snapshot")}</span>`;
  snapshot.title = saved ? t("nav.updateSnapshot") : t("nav.snapshot");
  snapshot.setAttribute("aria-label", snapshot.title);
  document.querySelector(".workspace-date").textContent = today.replaceAll("-", " / ");
}

function renderMainApp() {
  invalidatePages();
  const restore = rememberFocus();
  document.documentElement.dataset.masked = String(state.masked);
  const { user } = state.dashboard;
  const nav = (a,b,phone = false) => tabs.slice(a,b).map(([key,name,icon,,short]) =>
    `<button type="button" data-tab="${key}" title="${t(name)}" aria-label="${t(name)}">
      ${glyph(icon)}<span>${t(phone ? short : name)}</span></button>`).join("");
  const button = (id,icon,key) => `<button type="button" id="${id}" class="tool" data-msg-aria-label="${key}" data-msg-title="${key}">${glyph(icon)}</button>`;
  appRoot.innerHTML = `<div class="workspace ${compact ? "rail-small" : ""}">
    <aside class="rail">
      <div class="rail-brand">${brand}<span>Personal Ledger</span></div>
      <nav data-msg-aria-label="nav.main">
        <small data-msg="nav.ledger"></small>${nav(0,4)}
        <small data-msg="nav.special"></small>${nav(4,6)}
        <small data-msg="nav.analysis"></small>${nav(6)}
      </nav>
      <div class="rail-footer">
        <button type="button" id="rail-toggle" data-msg-title="${compact?"nav.expand":"nav.collapse"}" data-msg-aria-label="${compact?"nav.expand":"nav.collapse"}">${glyph(compact?"expand":"collapse")}<span data-msg="nav.collapse"></span></button>
        <button type="button" class="user-chip" id="user-settings" data-msg-aria-label="nav.account">
          <span class="initial">${state.masked ? "•" : escapeHtml([...user.username][0].toUpperCase())}</span>
          <span>${state.masked ? '<span data-msg="settings.current"></span>' : escapeHtml(user.username)}<small data-msg="nav.account"></small></span>${glyph("settings")}</button>
      </div>
    </aside>
    <div class="workspace-body">
      <header class="workspace-header">
        <div class="workspace-title">${brand}<h1 tabindex="-1"></h1><span class="workspace-date"></span></div>
        <div class="workspace-tools">
          <button type="button" id="find-ledger" class="tool finder" data-msg-aria-label="nav.find">${glyph("search")}<span data-msg="nav.search"></span><kbd>Ctrl K</kbd></button>
          ${button("btn-toggle-theme",state.theme === "dark"?"sun":"moon",state.theme === "dark"?"nav.light":"nav.dark")}
          ${button("btn-toggle-mask",state.masked?"eyeOff":"eye",state.masked?"nav.show":"nav.hide")}
          ${button("btn-open-settings","settings","nav.preferences")}
        </div>
      </header>
      <div class="workspace-inner">
        <button type="button" id="ledger-sync" aria-live="polite" aria-haspopup="dialog"></button>
        <div class="workspace-actions">
          <button class="btn btn-primary" id="add-anywhere">${glyph("plus")}<span data-msg="nav.add"></span></button>
          <button class="btn btn-secondary" id="btn-quick-checkin" data-msg-aria-label="nav.checkin">${glyph("sliders")}<span data-msg="nav.checkin"></span></button>
          <button class="btn btn-secondary" id="btn-save-snapshot"></button>
        </div>
        <main class="page-container" id="tab-content"></main>
      </div>
      <nav class="phone-tabs" data-msg-aria-label="nav.mobile">${nav(0,4,true)}
        <button type="button" id="more-pages" aria-haspopup="dialog">${glyph("menu")}<span data-msg="nav.more"></span></button>
      </nav>
    </div></div>`;
  applyMessages(appRoot);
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
      <div class="modal-header"><h3 class="modal-title">${t("nav.morePages")}</h3><button class="tool" id="modal-close">${glyph("close")}</button></div>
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
      showToast(saved ? t("nav.updated") : t("nav.saved"));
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
  const alternate = translator(currentLanguage() === "en" ? "zh-CN" : "en");
  const command = (key,icon,action) => [t(key),icon,action,alternate(key)];
  const entries = tabs.map(([key,name,icon]) => command(name,icon,()=>navigate(key)));
  entries.push(command("nav.record","plus",()=>openExpenseModal()), command("nav.checkin","sliders",openQuickCheckinModal),
    command("nav.budget","budget",openBudgetModal), command("nav.backup","settings",openSettingsModal));
  for (const acc of state.dashboard.fundAccounts) {
    entries.push([[acc.name,acc.ticker].filter(Boolean).join(" · "),"wallet",()=>{
      state.accountsFundSearch = acc.name;
      state.accountCategoryFilter = "all";
      state.collapsedAccountGroups = {};
      navigate("accounts");
    }]);
  }
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><section class="modal-panel command-panel">
    <div class="modal-header"><h3 class="modal-title">${t("nav.find")}</h3><button class="tool" id="modal-close">${glyph("close")}</button></div>
    <input id="ledger-search" type="search" class="input" aria-label="${t("nav.find")}" placeholder="${t("nav.prompt")}" autocomplete="off">
    <div class="command-list"></div></section></div>`;
  bindModalDismiss();
  const input = document.getElementById("ledger-search");
  const list = modalRoot.querySelector(".command-list");
  const filter = () => {
    const query = input.value.trim().toLowerCase();
    const matched = entries.filter(([name,,,alias]) =>
      name.toLowerCase().includes(query) || alias?.toLowerCase().includes(query));
    list.innerHTML = matched.map(([name,icon])=>`<button type="button">${glyph(icon)}${escapeHtml(name)}${glyph("arrow")}</button>`).join("") || `<p class="text-muted">${t("nav.empty")}</p>`;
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
      showToast(mode === "market" ? t("nav.market") : t("nav.cost"));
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
  appRoot.innerHTML = `<div class="boot-screen"><p>${escapeHtml(err.message)}</p><button class="btn btn-primary">${t("nav.reconnect")}</button></div>`;
  appRoot.querySelector("button").onclick = bootstrap;
}

function updateThemeButton() {
  const button = document.getElementById("btn-toggle-theme");
  if (!button) return;
  const dark = state.theme === "dark";
  button.innerHTML = glyph(dark ? "sun" : "moon");
  const key = dark ? "nav.light" : "nav.dark";
  button.dataset.msgTitle = button.dataset.msgAriaLabel = key;
  button.title = t(key);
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

window.addEventListener("ledger-language-change", async () => {
  if (!state.authenticated) document.title = t("app.title");
  renderInstallOption();
  clearDashboardHistory();
  if (!state.dashboard || !state.authenticated) return;
  // Preserve the open dialog and the underlying filter controls. Replace
  // translated shell labels in place, without aborting pending writes.
  updateNavigation(destination?.tab ?? state.activeTab);
  updateControls();
  updateThemeButton();
  renderSync();
  if (destination || state.activeTab === "review") return void refreshDashboard();
  const tab = state.activeTab, owner = state.dashboard, language = currentLanguage();
  for (let wait; (wait = pendingFilter(tab));) {
    await wait;
    if (destination || state.activeTab !== tab || state.dashboard !== owner || currentLanguage() !== language) return;
  }
  // Re-render only the tab. The dialog (including passwords and unsaved fields)
  // lives outside this root. Keep local calendar selection and keyboard focus.
  const restore = rememberFocus();
  const selection = state.activeTab === "bills" ? {
    month: document.getElementById("plan-month")?.value,
    day: document.querySelector("#plan-rows [data-date][aria-pressed=true]")?.dataset.date,
  } : undefined;
  mountTab(selection);
  restore();
});
initLanguage(showToast);
bootstrap();
initPwa();
