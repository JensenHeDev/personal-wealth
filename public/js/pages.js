import { t } from "./i18n.js";
import { apiFetch } from "./api.js";
import { appActions, state } from "./state.js";
import { journalDefaults } from "./ledger.js";

export function pageQuery(tab, s=state) {
  if (tab === "overview" && s.chartRange === "all") return "&trend=all";
  const fields = tab === "expenses" ? {
    page:s.expensePage, month:s.expenseFilterMonth, day:s.expenseFilterDate, range:s.expenseQuickRange,
    kind:s.transactionFilter,category:s.expenseCategoryFilter,q:s.expenseSearch,
  } : tab === "wool" ? {
    page:s.woolPage,range:s.woolQuickRange,day:s.woolFilterDate,status:s.woolStatusFilter,q:s.woolSearch,
  } : tab === "history" ? {page:s.snapshotPage,range:s.snapshotRange,month:s.snapshotMonth} : null;
  return fields ? "&"+new URLSearchParams(fields) : "";
}

export function dashboardUrl(tab, period = state.reviewPeriod) {
  const scope = tab === "overview" && state.chartRange === "all" ? "history" : tab;
  const query = tab === "review" && period ? "&period=" + encodeURIComponent(period) : "";
  return "/api/dashboard?scope=" + scope + query;
}

// In-memory only. Never use the mounted (mutable) view as a copy of a different
// page. Each snapshot is scoped to one login, owner, day, revision and query.
const recent = new Map();
const sources = new WeakMap();
const lifetime = 90000;
const overview = "/api/dashboard?scope=overview";
const journal = "/api/dashboard?scope=expenses&";
const primary = new Set(["accounts","bills","flow"].map(tab => "/api/dashboard?scope=" + tab));
const beijing = new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Shanghai"});
let warming;
export function clearDashboardHistory() {
  warming?.abort();
  warming = null;
  recent.clear();
}

function matches(entry, db) {
  return entry && entry.expires > Date.now() && entry.owner === db?.user.id &&
    entry.today === db.today && entry.version === db.ledgerVersion;
}

// Extend only copies confirmed by a fresh server watermark. Inactive tabs
// without network access still age out, even when clicked repeatedly.
export function confirmDashboardHistory(db) {
  for (const entry of recent.values()) {
    if (entry.owner === db.user.id && entry.version === db.ledgerVersion && entry.today === db.today) {
      entry.expires = Date.now() + lifetime;
    }
  }
}

function lookup(url, db) {
  // Saving a current-month entry from a different page explicitly sets the
  // month. The default journal in the overview represents that same query.
  if (url.startsWith(journal) && db?.today &&
      url === dashboardUrl("expenses") + pageQuery("expenses",journalDefaults(db.today.slice(0,7)))) {
    return recent.get(url) ?? recent.get(dashboardUrl("expenses") + pageQuery("expenses",journalDefaults()));
  }
  return recent.get(url);
}

function copyView(entry) {
  const view = JSON.parse(entry.json);
  sources.set(view, entry);
  return view;
}

export function preparedDashboard(tab, period) {
  if (!state.authenticated || document.hidden) return;
  const entry = lookup(dashboardUrl(tab, period) + pageQuery(tab), state.dashboard);
  if (matches(entry, state.dashboard) && entry.today === beijing.format(new Date())) {
    return copyView(entry);
  }
}

function remember(url, data) {
  if (!data.user || !data.today || !Number.isSafeInteger(data.ledgerVersion)) return;
  const json = JSON.stringify(data);
  if (json.length > 512 * 1024) return;
  recent.delete(url);
  if (recent.size >= 12) recent.delete(recent.keys().next().value);
  const entry = {owner:data.user.id, today:data.today, version:data.ledgerVersion,
    expires:Date.now()+lifetime, json};
  recent.set(url, entry);
  sources.set(data, entry);
}

function storeView(url, data) {
  const {navigation, ...view} = data;
  if (navigation && view.scope === "overview") {
    let selected;
    remember(overview, view);
    for (const tab of ["accounts","expenses","bills","flow"]) {
      const part = navigation[tab];
      if (!part || (tab === "expenses" && (part.owner !== view.user.id || part.today !== view.today))) continue;
      const key = tab === "expenses" && url.startsWith(journal) ? url :
        dashboardUrl(tab) + (tab === "expenses" ? pageQuery(tab, journalDefaults()) : "");
      const copy = {...view,...part,scope:tab};
      remember(key, copy);
      if (key === url) selected = copy;
    }
    if (url === overview) return view;
    if (!selected) throw Error(t("pages.pageDataMissingReloadTo"));
    return selected;
  }
  remember(url, view);
  // The review picker stores the server's resolved month after the first visit.
  if (url === "/api/dashboard?scope=review" && view.review?.period) {
    remember(dashboardUrl("review", view.review.period), view);
  }
  return view;
}

function requestUrl(url, bundle = false) {
  if (url === overview || (bundle && primary.has(url))) return overview + "&navigation=1";
  if (bundle && url.startsWith(journal)) return overview + "&navigation=journal&" + url.slice(journal.length);
  return url;
}

// Fetch secondary views in the background, at most two at once. A prefetch
// must never change the active view, revive a cleared login or overwrite a save.
export function prepareNavigation() {
  if (warming || !state.authenticated || !state.dashboard || document.hidden ||
      navigator.connection?.saveData || !navigator.onLine) return;
  const {user, today, ledgerVersion} = state.dashboard;
  const controller = warming = new AbortController();
  const current = () => !controller.signal.aborted && state.authenticated &&
    state.dashboard?.user.id === user.id && state.dashboard.today === today &&
    state.dashboard.ledgerVersion === ledgerVersion && !document.hidden;
  const queue = ["overview","accounts","expenses","bills","flow","wool","stockpile","history","review"];
  async function warm(tab) {
    if (!current() || tab === state.activeTab) return;
    const url = dashboardUrl(tab) + pageQuery(tab);
    if (matches(lookup(url, state.dashboard), state.dashboard)) return;
    try {
      const data = await apiFetch(requestUrl(url), {
        signal:AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]), priority:"low",
      });
      if (!current()) return;
      if (data.user?.id !== user.id || data.today !== today || data.ledgerVersion !== ledgerVersion) {
        clearDashboardHistory();
        return;
      }
      if (data.scope === new URL(url, location.href).searchParams.get("scope")) storeView(url, data);
    } catch (err) {
      if (current() && (err.status === 401 || err.status === 403)) clearDashboardHistory();
      // Other prefetch failures can be retried by normal navigation.
    }
  }
  async function run() {
    // Overview can supply all four primary tabs in one response.
    await warm(queue.shift());
    while (current() && queue.length) await Promise.all(queue.splice(0,2).map(warm));
  }
  run().finally(() => { if (warming === controller) warming = null; });
}

async function readView(url, current, signal, reuse) {
  if (!url.startsWith("/api/dashboard?")) return apiFetch(url, {signal});
  const before = state.dashboard;
  const cached = reuse && lookup(url, before);
  const valid = matches(cached, before);
  const headers = valid ? {"X-Dashboard-Version":cached.today + "/" + cached.version} : {};
  // On a cold start or after saving, replenish all primary tabs together.
  // Older servers may return a plain overview. Never mount it as another tab.
  const target = valid ? url : requestUrl(url, state.authenticated && (!reuse || !before));
  let data = await apiFetch(target, {signal, headers});
  if (current() && !signal?.aborted && url !== overview && target !== url && !data.navigation) {
    if (before && data.user?.id !== before.user.id) throw Object.assign(Error(t("nav.changed")), {status:401});
    data = await apiFetch(url, {signal});
  }
  if (!current() || signal?.aborted) return;
  if (data.unchanged) {
    if (!valid || data.owner !== cached.owner || data.today !== cached.today || data.version !== cached.version) {
      throw Object.assign(Error(t("nav.changed")), {status:401});
    }
    confirmDashboardHistory(before);
    return sources.get(before) === cached ? before : copyView(cached);
  }
  if (before && data.user && data.user.id !== before.user.id) throw Object.assign(Error(t("nav.changed")), {status:401});
  return storeView(url, data);
}

let pending;

// Finish or roll back a debounced filter before remounting the translated view.
export function pendingFilter(tab) {
  return pending?.tab === tab ? pending.done : undefined;
}
export function invalidatePages() {
  pending?.controller.abort();
  pending = null;
}

// A save can finish while a filter is being edited, or a new search can start
// while updated account versions are in flight. Keep the new balances and the
// latest successful filter together. Never install an old page under new controls.
export async function readDashboardPage(tab, url, current, signal, delay = 0, reuse = false) {
  const abortError = () => signal.reason || new DOMException("Aborted", "AbortError");
  if (signal?.aborted) throw abortError();
  if (pending && (pending.tab !== tab || pending.base !== pageQuery(tab))) invalidatePages();
  // A transport can finish after abort. Also stop waiting on a separate filter
  // without cancelling that filter when the caller is a same-page refresh.
  let cancel, timer;
  const cancelled = new Promise((_, reject) => {
    cancel = () => reject(abortError());
  });
  signal?.addEventListener("abort", cancel, {once:true});
  const wait = operation => Promise.race([operation, cancelled]);
  try {
    if (delay) await wait(new Promise(resolve => { timer = setTimeout(resolve, delay); }));
    while (current() && !signal?.aborted) {
      const query = pageQuery(tab), base = state.dashboard;
      const data = await wait(readView(url + query, current, signal, reuse));
      while (current() && pending?.tab === tab) await wait(pending.done);
      if (base === state.dashboard && query === pageQuery(tab)) return data;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// Keep in-flight results scoped to the exact screen and ledger that asked for
// them. Commit filters and data together so a failed fetch retains the last page.
export async function fetchPage(tab, changes, delay=0) {
  const before = state.dashboard;
  if (!before || state.activeTab !== tab) return false;
  if (pending?.tab === tab && pending.before === before) changes = {...pending.changes,...changes};
  invalidatePages();
  const controller = new AbortController();
  const {signal} = controller;
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  signal.addEventListener("abort",finish,{once:true});
  pending = {tab,before,base:pageQuery(tab),changes,controller,done};
  const current = () => !signal.aborted && state.dashboard === before && state.activeTab === tab;
  try {
    if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
    if (!current()) return false;
    const query = pageQuery(tab,{...state,...changes});
    const options = {signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])};
    const {version, ...data} = await apiFetch("/api/pages?scope="+tab+query,options);
    if (!current()) return false;
    if (data.owner !== before.user.id || data.today !== before.today) throw Error(t("pages.theDateOrLedgerChanged"));
    if (Number.isSafeInteger(version) && Number.isSafeInteger(before.ledgerVersion) && version !== before.ledgerVersion) {
      // A different device wrote between page loads. Replace the entire view
      // only after the same filter, balances and summary arrive together.
      clearDashboardHistory();
      const url = dashboardUrl(tab) + query;
      const fresh = await apiFetch(url,options);
      if (!current()) return false;
      if (fresh.user?.id !== before.user.id || fresh.today !== before.today || fresh.scope !== tab ||
          !fresh.page || !Number.isSafeInteger(fresh.ledgerVersion) || fresh.ledgerVersion < version) {
        throw Error(t("pages.ledgerChangedRefreshAndTry"));
      }
      const view = storeView(url,fresh);
      Object.assign(state,changes);
      appActions.installDashboard(tab,view,false);
      return false; // The old page's controls have been unmounted.
    }
    sources.delete(before);
    Object.assign(before,data);
    Object.assign(state,changes);
    state[{history:"snapshotPage",expenses:"expensePage",wool:"woolPage"}[tab]] = data.page.page;
    // Only combine a filtered page with balances from the same revision.
    if (Number.isSafeInteger(version) && version === before.ledgerVersion) {
      remember(dashboardUrl(tab) + pageQuery(tab), before);
    }
    return true;
  } catch (err) {
    if (current()) throw err.name === "TimeoutError" ? Error(t("nav.slow")) : err;
    return false;
  } finally {
    if (pending?.controller === controller) pending = null;
    finish();
  }
}
