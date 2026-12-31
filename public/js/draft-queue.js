import { t } from "./i18n.js";
import { createDraftScope, decideDraftReplay, mergeDraftResult } from "./offline-draft-policy.js";
import { amountError, ledgerCents } from "./ledger.js";
import { EXPENSE_CATEGORY_LABELS } from "./format.js";

const fields = ["amount_yuan","mode","fund_id","fund_revision","credit_id","credit_revision"];
const cashFields = [...fields,"transaction_id","kind","posted_on","category","note","is_large","to_fund_id","to_fund_revision"];
const paymentFields = [...fields,"payment_id","plan_id","revision","received"];

// Only business entries with a durable receipt belong here. Never persist a
// URL, headers, authentication state, a dashboard or an arbitrary HTTP request.
export function entryDraft(context, dashboard, body, attempted = false) {
  const scope = createDraftScope(context);
  const payment = !!body.payment_id;
  const requestId = payment ? body.payment_id : body.transaction_id;
  const plan = payment && [...(dashboard.billPlans || []), ...dashboard.openCreditBills]
    .find(p => p.plan_id === body.plan_id);
  if (!scope || !context.authenticated || dashboard.user.id !== context.userId ||
      !Number.isSafeInteger(dashboard.ledgerVersion) ||
      (payment ? !plan || body.transaction_id || !["account","counted"].includes(body.mode)
        : !["expense","income","transfer","repayment"].includes(body.kind) || !["account","stats"].includes(body.mode))) {
    throw Error(t("forms.cannotVerifyDraftSourceRefresh"));
  }
  const entry = Object.fromEntries((payment ? paymentFields : cashFields)
    .filter(key => body[key] !== undefined).map(key => [key,body[key]]));
  const revisions = {};
  if (plan) {
    revisions["plan:" + plan.plan_id] = entry.revision;
    if (entry.mode === "account" && plan.credit_id) entry.credit_id = plan.credit_id;
  }
  for (const field of ["fund","to_fund","credit"]) {
    const id = entry[field + "_id"];
    if (id) revisions[(field === "credit" ? "credit:" : "fund:") + id] = entry[field + "_revision"];
  }
  const row = {
    scope, requestId, entry, version: dashboard.ledgerVersion, mode: entry.mode, revisions,
    posted_on: payment ? dashboard.today : entry.posted_on, amount_cents: ledgerCents(entry.amount_yuan),
    state: attempted ? "retry" : "pending", attempt: attempted ? 1 : 0, editVersion: 1,
    ...(attempted ? {sentEditVersion:1} : {}), created: Date.now(),
  };
  const decision = decideDraftReplay(row, { ...context, online:true, today:dashboard.today, revisions });
  if (decision.action !== "send") throw Error(t("forms.checkAmountDateAndAccount"));
  return row;
}

export function editUnsentDraft(current, expected, amount, note, category) {
  if (!sameDraft(current,expected) || current.attempt) throw Error(t("forms.draftChangedOrUnderReview"));
  const cents = ledgerCents(amount);
  if (cents === null) throw Error(amountError());
  const entry = { ...current.entry, amount_yuan:amount.trim() };
  if (entry.kind === "expense" && category !== undefined) {
    if (typeof category !== "string" || !Object.hasOwn(EXPENSE_CATEGORY_LABELS, category)) throw Error(t("forms.selectAnExpenseCategoryAgain"));
    entry.category = category;
  }
  if (!entry.payment_id) entry.note = note.trim();
  return { ...current, amount_cents:cents, entry, editVersion:current.editVersion + 1 };
}

// Return a candidate only. Never install newer versions until the user has
// seen the current accounts, date and bill and explicitly accepted the change.
export function reviewDraft(row, context, db) {
  if (!context.authenticated || row.scope !== createDraftScope(context) || context.userId !== db.user.id)
    throw Error(t("nav.changed"));
  const entry = { ...row.entry };
  const accounts = [];
  const plans = db.billPlans || db.openCreditBills;
  const plan = entry.payment_id && plans.find(p => p.plan_id === entry.plan_id);
  if (entry.payment_id) {
    if (!plan || plan.covered_by || (entry.mode === "account" && (plan.credit_id || null) !== (entry.credit_id || null)))
      throw Error(t("forms.billChangedReviewItUnder"));
    entry.revision = plan.revision;
  }
  for (const field of ["fund","to_fund","credit"]) {
    const id = entry[field + "_id"];
    if (!id) continue;
    const credit = field === "credit";
    const account = (credit ? db.creditAccounts : db.fundAccounts).find(a => a.id === Number(id));
    if (!account) throw Error(t("forms.originalAccountUnavailableSelectAn"));
    accounts.push({ field, account });
    entry[field + "_revision"] = account.revision;
  }
  if ((row.mode !== "stats" && row.posted_on !== db.today) || row.posted_on > db.today)
    throw Error(t("forms.ledgerDateChangedCheckThe"));
  const candidate = entryDraft(context, db, entry);
  if (candidate.requestId !== row.requestId || candidate.amount_cents !== row.amount_cents ||
      candidate.posted_on !== row.posted_on || candidate.mode !== row.mode) throw Error(t("forms.inconsistentDraftCheckTheOriginal"));
  const live = { ...context, today:db.today, revisions:candidate.revisions };
  const changed = row.version !== candidate.version || row.state === "conflict" ||
    decideDraftReplay({ ...row, state:"pending" }, live).action !== "send";
  return { accounts, plan, changed, live, candidate: { ...row, entry, revisions:candidate.revisions,
    version:candidate.version, state:"pending" } };
}

let database;
function openStore() {
  if (!database) database = new Promise((resolve,reject) => {
    const request = indexedDB.open("personal-ledger-drafts", 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("entries", { keyPath:["scope","requestId"] });
      store.createIndex("scope", "scope");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = null; };
      resolve(db);
    };
    request.onerror = request.onblocked = () => reject(Error(t("forms.draftStorageUnavailable")));
  }).catch(() => { database = null; throw Error(t("forms.cannotOpenLocalDraftsCheck")); });
  return database;
}

// IndexedDB serializes overlapping read/write transactions across tabs.
// Resolve only after commit, never on the earlier put success event.
async function transact(read, update) {
  const db = await openStore();
  return new Promise((resolve,reject) => {
    const tx = db.transaction("entries", update ? "readwrite" : "readonly");
    const store = tx.objectStore("entries");
    let value, failure;
    const request = read(store);
    request.onsuccess = () => {
      try { value = update ? update(store,request.result) : request.result; }
      catch (error) { failure = error instanceof DOMException ? null : error; tx.abort(); }
    };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(failure || Error(t("forms.draftNotSavedCheckAvailable")));
  });
}

export const listDrafts = scope => scope ? transact(store => store.index("scope").getAll(scope)) : Promise.resolve([]);
export function updateDraft(row, change) {
  const key = [row.scope,row.requestId];
  return transact(store => store.get(key), (store,current) => {
    const next = change(current);
    if (next === null) store.delete(key);
    else if (next) store.put(next);
    return next;
  });
}
export function sameDraft(current, expected) {
  return current?.editVersion === expected.editVersion && current.attempt === expected.attempt &&
    current.state === expected.state && current.created === expected.created;
}

export async function sendDraft(row, live, probe, transport = fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await transport("/api/sync/entries", {
      method:"POST", credentials:"same-origin", redirect:"error", cache:"no-store", signal:controller.signal,
      headers:{"Content-Type":"application/json","X-Requested-With":"PersonalWealth","X-Ledger-Owner":String(live.userId)},
      body:JSON.stringify({ owner:live.userId, version:row.version, day:row.posted_on, entry:row.entry, probe }),
    });
    const data = await resp.json().catch(() => null);
    if (resp.status === 200 && (data?.requestId !== row.requestId || data?.owner !== live.userId)) return { kind:"unknown" };
    return { kind:"http", status:resp.status, data };
  } catch {
    return { kind:controller.signal.aborted ? "timeout" : "network" };
  } finally { clearTimeout(timeout); }
}

// An interrupted send must be probed before a retry, even after a day change.
// The server checks the original body and business ID without posting anything.
export async function replayDraft(original, candidate, live, { session, update = updateDraft, send = sendDraft }) {
  const probe = !candidate;
  const active = () => {
    const ctx = session();
    return ctx.authenticated && createDraftScope(ctx) === original.scope && ctx.epoch === live.epoch;
  };
  let ticket;
  const sending = await update(original, current => {
    if (!active() || !sameDraft(current,original) || !session().online) throw Error(t("forms.draftOrConnectionChangedReview"));
    if (current.state === "sending" && current.until > Date.now()) throw Error(t("forms.beingCheckedOnAnotherPage"));
    if (probe) {
      ticket = { scope:current.scope, requestId:current.requestId, editVersion:current.editVersion, attempt:current.attempt + 1 };
      return { ...current, state:"sending", attempt:ticket.attempt, sentEditVersion:current.editVersion, until:Date.now()+20000 };
    }
    const decision = decideDraftReplay(candidate,live);
    if (decision.action !== "send") throw Error(t("forms.checkTheDateAccountAnd"));
    ticket = decision.ticket;
    return { ...candidate, ...decision.patch, until:Date.now()+20000 };
  });
  if (!active()) return;
  const result = await send(sending,live,probe);
  let outcome;
  await update(original, current => {
    if (!active()) return;
    const missing = probe && result.status === 200 && result.data?.found === false && !result.data.ok;
    const merged = mergeDraftResult(current,session(),ticket,missing ? {kind:"network"} : result);
    if (merged.action === "ignore") return;
    if (merged.action === "remove") { outcome = "confirmed"; return null; }
    outcome = missing ? "missing" : merged.patch.state;
    return { ...current, ...merged.patch, until:0 };
  });
  return outcome;
}
