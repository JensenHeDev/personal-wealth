import { apiFetch } from "./api.js";
import { state } from "./state.js";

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

let pending;
export function invalidatePages() {
  pending?.controller.abort();
  pending = null;
}

// A save can finish while a filter is being edited, or a new search can start
// while updated account versions are in flight. Keep the new balances and the
// latest successful filter together. Never install an old page under new controls.
export async function readDashboardPage(tab, url, current, signal, delay = 0) {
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
      const query = pageQuery(tab);
      const data = await wait(apiFetch(url + query, {signal}));
      while (current() && pending?.tab === tab) await wait(pending.done);
      if (query === pageQuery(tab)) return data;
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
    const data = await apiFetch("/api/pages?scope="+tab+pageQuery(tab,{...state,...changes}),{signal});
    if (!current()) return false;
    if (data.owner !== before.user.id || data.today !== before.today) throw Error("日期或账本已变化，请刷新后再试");
    Object.assign(before,data);
    Object.assign(state,changes);
    state[{history:"snapshotPage",expenses:"expensePage",wool:"woolPage"}[tab]] = data.page.page;
    return true;
  } catch (err) {
    if (current()) throw err;
    return false;
  } finally {
    if (pending?.controller === controller) pending = null;
    finish();
  }
}
