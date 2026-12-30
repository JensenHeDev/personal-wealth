const commands = new Set(["openBackup", "saveBackup", "showReminder"]);
const errors = new Set([
  "UNSUPPORTED", "PERMISSION_DENIED", "CANCELLED", "BUSY", "INVALID_PAYLOAD",
  "INVALID_FILE", "TOO_LARGE", "FILE_EXISTS", "FAILED",
]);
const maxBytes = 5 * 1024 * 1024;
const noop = () => {};

function failure(code, action) {
  const result = { ok: false, code: errors.has(code) ? code : "FAILED" };
  // Only offer a separate user-operated control. Never click it here.
  if (code === "UNSUPPORTED") {
    if (action === "openBackup") result.web = "file-input";
    if (action === "saveBackup") result.web = "download";
  }
  return result;
}

function checkBackup(text) {
  if (typeof text !== "string") return failure("INVALID_FILE");
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) {
    return failure("TOO_LARGE");
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return failure("INVALID_FILE");
  }
  if (!Array.isArray(parsed?.fundAccounts) || !Array.isArray(parsed?.creditAccounts)) {
    return failure("INVALID_FILE");
  }
  return { ok: true, parsed };
}

async function withTimeout(request, timeoutMs) {
  let timer;
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(failure("FAILED")), timeoutMs);
    });
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// One instance per page. getContext returns a fresh snapshot with a stable,
// non-secret session marker that changes on login or service switch.
export function createNativeActionPolicy({
  bridge, getContext, previewBackup, onAction, onBack, timeoutMs = 120000,
}) {
  let busy = false;
  let subscription;

  function contextError(context) {
    if (!["web", "desktop", "android"].includes(context?.runtime) ||
        context.authenticated !== true || context.session == null) return "PERMISSION_DENIED";
    if (context.runtime === "android" && context.androidReady !== true) return "BUSY";
    return null;
  }

  function current({ runtime, session }) {
    const next = getContext();
    return !contextError(next) && next.runtime === runtime && next.session === session;
  }

  function capable(context, action) {
    if (context.runtime === "web" || !bridge) return false;
    const caps = bridge.getCapabilities();
    if (typeof caps?.[action] !== "boolean") throw new TypeError();
    return caps[action];
  }

  function check(action, context) {
    const code = contextError(context);
    if (code) return failure(code);
    if (busy) return failure("BUSY");
    if (!capable(context, action)) return failure("UNSUPPORTED", action);
    if (typeof bridge.invokeNative !== "function" ||
        (action === "openBackup" && typeof previewBackup !== "function")) return failure("FAILED");
    return { ok: true };
  }

  function availability(action) {
    if (!commands.has(action)) return failure("UNSUPPORTED");
    try {
      return check(action, getContext());
    } catch {
      return failure("FAILED");
    }
  }

  async function invoke(action, ...args) {
    if (!commands.has(action)) return failure("UNSUPPORTED");
    let context;
    try {
      context = { ...getContext() };
      const status = check(action, context);
      if (!status.ok) return status;
      if (context.userActive !== true) return failure("PERMISSION_DENIED");
    } catch {
      return failure("FAILED");
    }

    busy = true;
    try {
      let request;
      // No await before invocation: the OS picker needs the original user activation.
      if (action === "saveBackup") {
        const payload = args[0];
        if (args.length !== 1 || !payload || typeof payload !== "object" ||
            Reflect.ownKeys(payload).length !== 1 || !Object.hasOwn(payload, "text")) {
          return failure("INVALID_PAYLOAD");
        }
        const { text } = payload;
        if (typeof text !== "string") return failure("INVALID_PAYLOAD");
        const checked = checkBackup(text);
        if (!checked.ok) return checked;
        request = bridge.invokeNative(action, { text });
      } else {
        if (args.length) return failure("INVALID_PAYLOAD");
        request = bridge.invokeNative(action);
      }

      const response = await withTimeout(request, timeoutMs);
      if (!current(context)) return failure("PERMISSION_DENIED");
      if (response?.ok === false) return failure(response.code, action);
      if (response?.ok !== true) return failure("FAILED");
      if (action !== "openBackup") {
        return response.value === null ? { ok: true, value: null } : failure("FAILED");
      }
      const checked = checkBackup(response.value);
      if (!checked.ok) return checked;
      const previewed = await previewBackup(checked.parsed);
      if (!current(context)) return failure("PERMISSION_DENIED");
      if (previewed === false) return failure("CANCELLED");
      return previewed === true ? { ok: true, value: "previewed" } : failure("FAILED");
    } catch {
      return failure("FAILED");
    } finally {
      busy = false;
    }
  }

  function handleEvent(owner, event) {
    try {
      if (subscription !== owner || !current(owner) || !capable(owner, "onNativeAction")) return false;
      if (event?.payload !== "") return false;
      const { action } = event;
      // Desktop tab, quick-checkin, save-snapshot, toggle-mask and open-settings
      // already ran via __pwMenuAction. Only the reminder click is new there.
      if (action !== "reminder-click" && !(owner.runtime === "android" &&
          ["quick-checkin", "open-settings", "back"].includes(action))) return false;
      const result = action === "back" ? onBack?.() : onAction?.(action);
      if (result?.then) Promise.resolve(result).catch(noop);
      return action === "back" && result === true;
    } catch {
      return false;
    }
  }

  function subscribe() {
    try {
      const context = getContext();
      if (contextError(context) || !capable(context, "onNativeAction")) {
        subscription?.stop();
        return noop;
      }
      const { runtime, session } = context;
      if (subscription?.runtime === runtime && subscription.session === session) return subscription.stop;
      subscription?.stop();
      const owner = { runtime, session };
      owner.stop = () => {
        if (subscription !== owner) return;
        subscription = undefined;
        try { owner.unsubscribe?.(); } catch { /* A stale listener stays inert. */ }
      };
      subscription = owner;
      owner.unsubscribe = bridge.onNativeAction(event => handleEvent(owner, event));
      if (typeof owner.unsubscribe !== "function") owner.stop();
      return owner.stop;
    } catch {
      subscription?.stop();
      return noop;
    }
  }

  return { availability, invoke, subscribe };
}
