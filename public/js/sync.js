import { apiFetch, setLedgerOwner } from "./api.js";
import { clearDashboardHistory, confirmDashboardHistory, prepareNavigation } from "./pages.js";
import { glyph } from "./art.js";
import { state, appActions } from "./state.js";
import { escapeHtml as esc, formatMoney, EXPENSE_CATEGORY_LABELS } from "./format.js";
import { bindModalDismiss, closeModal, confirmDialog, dialogOpen, modalRoot, setModalDirty, showToast } from "./ui.js";
import { createDraftScope, decideDraftReplay } from "./offline-draft-policy.js";
import { serviceInfo } from "./ledger-host.js";
import { editUnsentDraft, entryDraft, listDrafts, replayDraft, reviewDraft, sameDraft, updateDraft } from "./draft-queue.js";

let scope, sessionMarker, epoch = 0, checkId = 0, readId = 0;
let refreshed, pendingRefresh, disconnected, storageError, count = 0;
let checkTimer, checking, suspended = false;
const busy = () => document.getElementById("app")?.matches("[aria-busy],[data-refreshing]");
const editing = () => dialogOpen() ||
  document.activeElement?.matches("#tab-content :is(input,textarea,select,[contenteditable])");

function scheduleCheck(delay = navigator.connection?.saveData ? 15000 : 5000) {
  clearTimeout(checkTimer);
  if (suspended || document.hidden || !scope || !state.authenticated || !navigator.onLine) return;
  checkTimer = setTimeout(async () => {
    if (checking || busy()) return scheduleCheck(500);
    checking = true;
    try { await checkForeground(delay >= 5000); }
    finally {
      checking = false;
      scheduleCheck(disconnected ? 15000 : undefined);
    }
  }, delay);
}
const session = () => ({
  authenticated:state.authenticated, userId:state.dashboard?.user.id, online:navigator.onLine,
  serviceUrl:new URL(".", location.href).href, epoch,
});
const active = live => live.epoch === epoch && !!scope && scope === createDraftScope(session()) &&
  scope === createDraftScope(live) && state.authenticated;
const money = cents => formatMoney(cents, { masked:state.masked });
const time = value => new Date(value).toLocaleTimeString("zh-CN", {
  timeZone:"Asia/Shanghai", hour:"2-digit", minute:"2-digit", hour12:false,
});
const labels = { expense:"支出", income:"收入", transfer:"转账", repayment:"还款" };
const states = { pending:"待确认", retry:"待查回执", unknown:"结果未知", failed:"未入账",
  sending:"核对中", conflict:"有冲突" };

// An opaque reference shared by operations for this login and service only.
export function ledgerSession() {
  return active(session()) ? sessionMarker : null;
}

export function resetSync() {
  clearTimeout(checkTimer);
  ++epoch;
  ++checkId;
  ++readId;
  setLedgerOwner(null);
  scope = null;
  sessionMarker = null;
  appActions.host?.update();
  refreshed = null;
  count = 0;
  pendingRefresh = disconnected = storageError = false;
}

function expire() {
  closeModal(true);
  state.authenticated = false;
  appActions.render();
  showToast("登录已失效或账本已切换，请重新登录", true);
}

export function renderSync() {
  const el = document.getElementById("ledger-sync");
  if (!el || !state.dashboard) return;
  const offline = disconnected || !navigator.onLine;
  const status = offline ? "离线" : pendingRefresh ? "账本有更新" : "已刷新";
  const user = state.masked ? "当前账本" : state.dashboard.user.username;
  const detail = storageError ? "草稿不可用" : count ? count + " 笔待核对" : "本机草稿";
  el.classList.toggle("attention", !!(offline || pendingRefresh || count || storageError));
  el.innerHTML = `<span><span>${serviceInfo(location.href).label} · ${esc(user)}</span>
    <span>${status} ${refreshed ? time(refreshed) : ""}</span></span><b>${detail} ${glyph("arrow")}</b>`;
  el.onclick = openDrafts;
  const note = modalRoot.querySelector("[data-sync-note]");
  if (note) note.textContent = (offline ? "当前离线，" : pendingRefresh ? "账本有更新，" : "") +
    "断网时仅存本机草稿，需手动确认入账。";
}

async function rowsFor(live) {
  if (!active(live)) return [];
  const rows = await listDrafts(scope);
  return active(live) ? rows.filter(r => decideDraftReplay(r,live).action !== "hide")
    .sort((a,b) => b.created-a.created) : [];
}

async function recount(reauth = false) {
  const live = session(), ticket = ++readId;
  try {
    if (reauth && active(live)) {
      for (const row of await listDrafts(scope)) {
        if (row.state === "auth" && active(live)) await updateDraft(row, current =>
          active(live) && sameDraft(current,row) ? { ...row, state:"retry" } : undefined);
      }
    }
    const rows = await rowsFor(live);
    if (!active(live) || ticket !== readId) return;
    count = rows.length;
    storageError = false;
  } catch {
    if (!active(live) || ticket !== readId) return;
    storageError = true;
  }
  renderSync();
}

export function dashboardLoaded() {
  const next = createDraftScope(session());
  const changed = scope !== next;
  if (changed) resetSync();
  scope = next;
  if (changed) sessionMarker = {};
  setLedgerOwner(state.dashboard.user.id);
  ++checkId;
  pendingRefresh = false;
  scheduleCheck();
  disconnected = false;
  refreshed = Date.now();
  renderSync();
  recount(changed);
}

export async function checkForeground(periodic = false) {
  const live = session(), db = state.dashboard;
  if (!active(live) || document.hidden) return;
  const id = ++checkId;
  try {
    if (!live.online) throw Error();
    const v = await apiFetch("/api/sync/version", { cache:"no-store", signal:AbortSignal.timeout(12000) });
    if (id !== checkId || !active(live)) return;
    if (v.owner !== live.userId) return expire();
    const recovering = disconnected;
    const notified = pendingRefresh;
    disconnected = false;
    pendingRefresh = db.ledgerVersion !== v.version || db.today !== v.today;
    if (!pendingRefresh) {
      confirmDashboardHistory(db);
      if (periodic && !recovering && !notified) return;
      prepareNavigation();
      await recount();
    } else {
      clearDashboardHistory();
      if (!editing() && !busy()) {
        await appActions.refreshDashboard();
      } else if (!notified && editing()) {
        showToast("账本有更新，已保留正在填写的内容，请核对后保存");
      }
    }
  } catch (error) {
    if (id !== checkId || !active(live)) return;
    if (error.status === 401 || error.status === 403) return expire();
    disconnected = true;
  }
  renderSync();
}

export function initSync() {
  // Android can fire pageshow, focus and visibilitychange for one resume.
  // Collapse that burst while invalidating replies from the previous foreground.
  const resume = () => { suspended = false; scheduleCheck(80); };
  const suspend = () => { suspended = true; clearTimeout(checkTimer); ++checkId; };
  for (const event of ["online","pageshow","focus"]) window.addEventListener(event,resume);
  window.addEventListener("pagehide", suspend);
  document.addEventListener("visibilitychange", () => document.hidden ? suspend() : resume());
  window.addEventListener("offline", () => { suspend(); disconnected = true; renderSync(); });
  const afterEdit = () => { if (pendingRefresh) scheduleCheck(80); };
  document.addEventListener("ledger-modal-closed", afterEdit);
  document.addEventListener("focusout", afterEdit);
  // Only relay an invalidation. Each tab verifies its own session and version.
  if ("BroadcastChannel" in window) {
    try {
      const updates = new BroadcastChannel("ledger-updates");
      window.addEventListener("ledger-write", () => updates.postMessage("changed"));
      updates.onmessage = () => scheduleCheck(80);
    } catch {
      // Storage-restricted WebViews can still use the foreground check.
    }
  }
}

// Explicit saves and uncertain responses retain only a whitelisted command.
// A deterministic rejection stays in the original form for correction.
export async function submitEntry(url, body, dashboard, saveOnly = false) {
  const live = session();
  if (!active(live) || dashboard.user.id !== live.userId) throw Error("账本已切换，请重新打开");
  const attempted = !saveOnly && live.online;
  if (attempted) {
    try {
      const result = await apiFetch(url, { method:"POST", body, signal:AbortSignal.timeout(15000), redirect:"error" });
      if (result.ok === true && (body.payment_id || result.transaction_id === body.transaction_id)) return "";
    } catch (error) {
      if (error.status === 401 && active(live)) expire();
      if (error.status && error.status < 500 && ![408,429].includes(error.status)) throw error;
    }
  }
  if (!active(live)) throw Error("账本已切换，请核对原记录");
  const row = entryDraft(live,dashboard,body,attempted);
  await updateDraft(row, current => {
    if (!active(live) || current) throw Error("请先核对本机原草稿");
    return row;
  });
  if (attempted) disconnected = true;
  await recount();
  return attempted ? "结果待确认，已存本机草稿。请先查回执，勿重复记账" : "已存本机草稿，尚未入账";
}

function describe(row) {
  const kind = row.entry.payment_id ? "账单收付" : labels[row.entry.kind];
  const category = row.entry.kind === "expense" && !state.masked && Object.hasOwn(EXPENSE_CATEGORY_LABELS, row.entry.category)
    ? " · " + EXPENSE_CATEGORY_LABELS[row.entry.category] : "";
  return kind + category + " · " + money(row.amount_cents) + " · " + row.posted_on;
}

function reviewMessage(row, review) {
  const lines = [describe(row)];
  if (review.changed) lines.push("账本版本已变化，请按下列最新信息核对。");
  if (row.mode === "stats") lines.push("仅统计，不改变账户余额");
  if (row.mode === "counted") lines.push("余额已盘点，仅登记账单");
  if (review.plan) lines.push(review.plan.title + " · 待结算 " + money(review.plan.amount_cents - review.plan.paid_cents));
  for (const {field,account:a} of review.accounts) {
    lines.push(field === "credit" ? (a.card_alias || a.bank_or_platform) + " · 欠款 " + money(a.current_debt_cents-a.surplus_cents)
      : (field === "to_fund" ? "转入 " : "") + a.name + " · 余额 " + money(a.balance_cents));
  }
  if (row.entry.note) lines.push(row.entry.note);
  return lines.join("。");
}

async function processRow(row, live) {
  if (!live.online) throw Error("当前离线，已保留本机草稿");
  const deps = { session };
  if (row.attempt) {
    const outcome = await replayDraft(row,null,live,deps);
    if (outcome !== "missing") return outcome;
    row = (await rowsFor(live)).find(r => r.requestId === row.requestId);
    if (!row || row.state !== "retry") throw Error("草稿已变化，请重新打开");
  }
  const db = await apiFetch("/api/dashboard?scope=bills", { cache:"no-store", signal:AbortSignal.timeout(15000) });
  if (!active(live)) return;
  if (db.user.id !== live.userId) return "auth";
  let review;
  try { review = reviewDraft(row,live,db); }
  catch (error) {
    await updateDraft(row, current => active(live) && sameDraft(current,row) ? {...row,state:"conflict"} : undefined);
    throw error;
  }
  if (state.masked) throw Error("请先显示金额，再核对入账");
  const yes = await confirmDialog({ title:review.changed ? "账本有变化，请重新核对" : "核对这笔草稿",
    message:reviewMessage(row,review), confirmText:"确认入账", danger:false });
  if (!yes || !active(live)) return;
  return replayDraft(row,review.candidate,review.live,deps);
}

async function openDrafts() {
  const live = session();
  if (!active(live)) return;
  const host = document.createElement("div");
  host.className = "modal-backdrop";
  host.id = "modal-bg";
  host.innerHTML = `<section class="modal-panel plan-sheet">
    <div class="modal-header"><h3 class="modal-title">本机草稿</h3>
      <button id="modal-close" class="tool" aria-label="关闭对话框">${glyph("close")}</button></div>
    <div class="plan-help sync-info">${state.masked ? "当前账本" : esc(state.dashboard.user.username)} · ${esc(serviceInfo(location.href,state.masked).address)}
      <br>最近刷新 ${new Date(refreshed).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}（北京）
      <br>仅保存在此浏览器，退出后保留。切换服务或账号后草稿不会跟随。清除网站数据会删除草稿。</div>
    <div class="draft-list"></div>
    <p class="plan-error" role="alert" tabindex="-1"></p>
    <button id="sync-check" class="btn btn-secondary">刷新账本</button>
    </section>`;
  modalRoot.replaceChildren(host);
  bindModalDismiss();
  const list = host.querySelector(".draft-list"), error = host.querySelector(".plan-error");
  const current = () => host.isConnected && active(live);
  const refresh = host.querySelector("#sync-check");
  function edit(row) {
    refresh.hidden = true;
    list.onclick = null;
    list.innerHTML = `<form class="draft-edit"><strong>修改本机草稿 · ${esc(row.posted_on)}</strong>
      <label>金额（元）<input class="input" name="amount" inputmode="decimal" required value="${esc(row.entry.amount_yuan)}"></label>
      ${row.entry.kind === "expense" ? `<label>消费分类<select name="category" class="select" required>
        ${Object.entries(EXPENSE_CATEGORY_LABELS).map(([key, label]) =>
          `<option value="${key}" ${row.entry.category === key ? "selected" : ""}>${label}</option>`).join("")}
      </select></label>` : ""}
      ${row.entry.payment_id ? "" : `<label>备注<input class="input" name="note" value="${esc(row.entry.note)}"></label>`}
      <button class="btn btn-primary" type="submit">保存修改</button>
      <button class="btn btn-secondary" type="button">取消修改</button></form>`;
    const form = list.querySelector("form");
    const finish = () => {
      setModalDirty(false);
      refresh.hidden = false;
      run(async () => {});
    };
    form.querySelector('[type="button"]').onclick = finish;
    form.onsubmit = async event => {
      event.preventDefault();
      if (form.getAttribute("aria-busy") === "true") return;
      form.setAttribute("aria-busy","true");
      const data = new FormData(form);
      try {
        await updateDraft(row, saved => {
          if (!current()) throw Error("账本已切换");
          return editUnsentDraft(saved,row,data.get("amount"),data.get("note"),data.get("category"));
        });
        if (current()) finish();
      } catch (e) {
        error.textContent = e.message;
        error.focus();
      } finally { form.removeAttribute("aria-busy"); }
    };
    form.elements.amount.focus();
  }
  const display = async () => {
    const rows = await rowsFor(live);
    if (!current()) return;
    list.innerHTML = rows.map((r,i) => `<article>
      <strong>${esc(describe(r))}</strong>
      <span>${esc(states[r.state])} · ${r.mode === "stats" ? "仅统计" : r.mode === "counted" ? "已盘点" : "联动账户"}
      ${!state.masked && r.entry.note ? " · " + esc(r.entry.note) : ""}</span>
      <div>${!state.masked && !r.attempt ? `<button class="btn btn-secondary" data-edit="${i}">修改</button>` : ""}
      <button class="btn btn-secondary" data-delete="${i}">删除草稿</button>
      <button class="btn btn-primary" data-review="${i}">${r.attempt ? "查回执并核对" : "核对入账"}</button></div></article>`).join("") ||
      '<p class="plan-help">暂无草稿。可在「记一笔」或登记账单收付时存到本机。</p>';
    list.onclick = event => {
      const button = event.target.closest("button");
      if (!button || host.getAttribute("aria-busy") === "true") return;
      if (button.hasAttribute("data-edit")) return edit(rows[Number(button.dataset.edit)]);
      const del = button.hasAttribute("data-delete");
      const row = rows[Number(del ? button.dataset.delete : button.dataset.review)];
      run(async () => {
        if (del) {
          if (await confirmDialog({title:"删除这笔本机草稿？",message:"只删除本机副本，不会撤销已入账的流水。结果未知时请先查回执。"})) {
            await updateDraft(row, saved => {
              if (!current() || !sameDraft(saved,row) || (saved.state === "sending" && saved.until > Date.now()))
                throw Error("草稿正在核对或已变更");
              return null;
            });
          }
          return;
        }
        const result = await processRow(row,session());
        if (!current()) return;
        if (result === "auth") return expire();
        if (result === "confirmed") {
          showToast("已核实入账，草稿已移除");
          await appActions.refreshDashboard();
        } else if (result) throw Error(({conflict:"版本冲突或原记录已撤销，请核对账本", failed:"入账未通过，请核对金额、账户和账单"})[result]
          || "未能确认入账，已保留草稿，请稍后再查回执");
      });
    };
  };
  async function run(action) {
    if (host.getAttribute("aria-busy") === "true") return;
    host.setAttribute("aria-busy","true");
    error.textContent = "";
    try { await action(); }
    catch (e) {
      if (current() && [401,403].includes(e.status)) return expire();
      error.textContent = e.message;
    } finally {
      if (current()) {
        try { await display(); await recount(); } catch { error.textContent = "无法读取本机草稿，请检查存储权限"; }
        host.removeAttribute("aria-busy");
        if (error.textContent) error.focus();
      }
    }
  }
  refresh.onclick = () => run(async () => {
    if (await appActions.refreshDashboard() && current()) {
      closeModal(true);
      showToast("账本已刷新");
    } else throw Error("刷新失败，已保留本机草稿");
  });
  await run(async () => {});
}
