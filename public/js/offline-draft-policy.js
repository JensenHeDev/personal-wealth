// Only the live session supplies the service base and dashboard.user.id.
// A missing identity must never become a shared "anonymous" queue.
export function createDraftScope(context) {
  const { serviceUrl, userId } = context ?? {};
  if (!Number.isSafeInteger(userId) || userId <= 0 || typeof serviceUrl !== "string") return null;
  const base = serviceUrl.trim();
  if (!/^https?:\/\/[^/]/i.test(base) || /[\\?#\x00-\x1f\x7f]/.test(base)) return null;
  try {
    const url = new URL(base);
    if (url.username || url.password) return null;
    return JSON.stringify([url.origin + url.pathname.replace(/\/+$/, ""), userId]);
  } catch {
    return null;
  }
}

function hiddenReason(draft, context) {
  if (context?.authenticated !== true) return "auth";
  const scope = createDraftScope(context);
  if (!scope || draft?.scope !== scope) return "scope";
  if (draft.state === "auth") return "auth";
  return null;
}

const counter = value => Number.isSafeInteger(value) && value >= 0;
const validDay = day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function validIdentity(draft) {
  return typeof draft.requestId === "string" && /^[\w-]{8,80}$/.test(draft.requestId) &&
    counter(draft.editVersion) && counter(draft.attempt) &&
    (draft.attempt === 0 || counter(draft.sentEditVersion));
}

// Index revisions by resource identity, e.g. fund:7 and fund:8 for one transfer.
// Version zero is a real version. Missing records cannot be treated as zero.
function revisionIssue(draft, current) {
  if (!record(draft.revisions)) return "invalid";
  const expected = Object.entries(draft.revisions);
  if (!expected.length && draft.mode !== "stats") return "invalid";
  for (const [key, version] of expected) {
    if (!key.trim() || !counter(version)) return "invalid";
    if (!record(current) || !Object.hasOwn(current, key) || !counter(current[key])) return "unverified";
    if (current[key] !== version) return "conflict";
  }
  return null;
}

// Only "send" authorizes a replay. Apply the patch atomically before dispatch
// and keep its ticket with the request, separate from the editable draft.
export function decideDraftReplay(draft, context) {
  const hidden = hiddenReason(draft, context);
  if (hidden) return { action: "hide", reason: hidden };
  const wait = reason => ({ action: "wait", reason });
  if (!validIdentity(draft) || draft.attempt === Number.MAX_SAFE_INTEGER) return wait("invalid");
  // A timeout may hide a committed write. Never replay edited content under
  // that same key until the original operation has been reconciled.
  if (draft.attempt > 0 && draft.sentEditVersion !== draft.editVersion) return wait("edited");
  if (["sending", "conflict", "failed", "unknown"].includes(draft.state)) return wait(draft.state);
  if (!["pending", "retry"].includes(draft.state) || !Number.isSafeInteger(draft.amount_cents) ||
      draft.amount_cents <= 0 || !validDay(draft.posted_on) ||
      !["account", "stats", "counted"].includes(draft.mode)) return wait("invalid");
  if (context.online !== true) return wait("offline");
  if (!validDay(context.today)) return wait("unverified");
  if (draft.posted_on > context.today || (draft.mode !== "stats" && draft.posted_on !== context.today)) {
    return wait("date");
  }
  const issue = revisionIssue(draft, context.revisions);
  if (issue) return wait(issue);

  const { scope, requestId, editVersion } = draft;
  const attempt = draft.attempt + 1;
  return {
    action: "send",
    ticket: { scope, requestId, editVersion, attempt },
    patch: { state: "sending", attempt, sentEditVersion: editVersion },
  };
}

// A transport error, an empty response and a short-lived duplicate lock are
// not proof of a write. Only pass receipts from a durable business operation.
function resultState(result, requestId) {
  if (result?.kind === "timeout" || result?.kind === "network") return "retry";
  if (result?.kind !== "http") return "unknown";
  const { status, data } = result;
  if (!Number.isInteger(status)) return "unknown";
  if (status === 401 || status === 403) return "auth";
  if (status === 409 || status === 412) return "conflict";
  if (status === 408 || status === 429 || (status >= 500 && status < 600)) return "retry";
  if (status >= 400 && status < 500) return "failed";
  if (status !== 200 || !record(data) || !Object.hasOwn(data, "ok") ||
      data.ok !== true || Object.hasOwn(data, "error")) return "unknown";
  if (Object.hasOwn(data, "deduplicated") && typeof data.deduplicated !== "boolean") return "unknown";
  for (const key of ["transaction_id", "payment_id", "requestId"]) {
    if (Object.hasOwn(data, key) && data[key] !== requestId) return "unknown";
  }
  return "confirmed";
}

// Re-read the current row and session at completion. A late response cannot
// remove a newer edit or overwrite the outcome of a later attempt.
export function mergeDraftResult(draft, context, ticket, result) {
  if (hiddenReason(draft, context) || draft.state !== "sending" || !validIdentity(draft) ||
      draft.attempt === 0 || draft.sentEditVersion !== draft.editVersion ||
      ticket?.scope !== draft.scope || ticket.requestId !== draft.requestId ||
      ticket.editVersion !== draft.editVersion || ticket.attempt !== draft.attempt) {
    return { action: "ignore" };
  }
  const state = resultState(result, ticket.requestId);
  if (state === "confirmed") return { action: "remove", deduplicated: result.data.deduplicated === true };
  return { action: "keep", patch: { state } };
}
