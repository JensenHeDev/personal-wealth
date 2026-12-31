import { t } from "./i18n.js";
import { createNativeActionPolicy } from "./native-action-policy.js";

export function serviceLabelKey(href) {
  const url = new URL(href);
  if (url.origin === "https://ledger.localhost") return "service.packaged";
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? "service.local" : "service.remote";
}

// Show the API origin, never URL credentials, paths, queries or fragments.
// A loopback address tells us where the service listens, not where it stores data.
export function serviceInfo(href, masked = false) {
  const url = new URL(href);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return {
    label: t(serviceLabelKey(href)),
    address: masked ? t("service.hidden") : url.origin,
    insecure: !local && url.protocol === "http:",
  };
}

// These hints only decide whether to look for the optional module. The host
// and its capability table remain authoritative, even on a loopback URL.
export function pageRuntime(browser) {
  const { href } = browser.location;
  if (browser.top !== browser.self) return "web";
  if (href === "https://ledger.localhost/ledger.html") return "android";
  if (/^http:\/\/127\.0\.0\.1:\d+\/(index\.html)?$/.test(href) &&
      /\bElectron\//.test(browser.navigator.userAgent)) return "desktop";
  return "web";
}

const menuTabs = new Set(["overview", "accounts", "expenses", "wool", "stockpile"]);
const menuActions = new Set(["quick-checkin", "save-snapshot", "toggle-mask", "open-settings"]);

export function createLedgerHost({
  browser, getSession, onAction, onBack, load = () => import("./platform/native.js"),
}) {
  const runtime = pageRuntime(browser);
  const { href } = browser.location;
  let fixedUrl = runtime !== "web";
  let policy, unsubscribe, preview, userActive = false, suspended = false;
  const session = () => !suspended && (!fixedUrl || href === browser.location.href)
    ? getSession() : null;

  function update() {
    if (!session()) {
      unsubscribe?.();
      unsubscribe = null;
    } else if (policy) unsubscribe = policy.subscribe();
  }

  async function connect() {
    if (runtime === "web") return;
    try {
      if (runtime === "android") {
        const handshake = browser.ledgerAndroidReady;
        if (typeof handshake?.then !== "function" || (await handshake) === false) return;
      }
      const bridge = await load();
      if (href !== browser.location.href) return;
      const caps = bridge.getCapabilities();
      if (!["onNativeAction","openBackup","saveBackup","showReminder"].some(key => caps?.[key] === true)) return;
      policy = createNativeActionPolicy({
        bridge, onAction, onBack,
        getContext: () => {
          const owner = session();
          return { runtime, session:owner, authenticated:!!owner, androidReady:runtime === "android", userActive };
        },
        previewBackup: parsed => preview?.(parsed),
      });
      update();
    } catch { /* Optional asset or handshake unavailable. Keep the web controls. */ }
    finally {
      // A browser built on Electron or an unprivileged remote window can also
      // have an Electron user agent. Keep ordinary hash links in that case.
      if (runtime === "desktop" && !policy) fixedUrl = false;
    }
  }

  const ready = connect(); // Never block login or ordinary file controls on a platform handshake.
  const available = action => policy?.availability(action).ok === true;
  async function invoke(event, action, argument) {
    if (!policy) return { ok:false, code:"UNSUPPORTED" };
    const status = policy.availability(action);
    if (!status.ok) return status;
    if (action === "openBackup" && typeof argument !== "function") return { ok:false, code:"INVALID_PAYLOAD" };
    userActive = event?.isTrusted === true && browser.navigator.userActivation?.isActive === true;
    preview = action === "openBackup" ? argument : undefined;
    try {
      // Nothing asynchronous between the trusted click and the system request.
      const request = action === "saveBackup" ? policy.invoke(action, { text:argument }) : policy.invoke(action);
      userActive = false;
      return await request;
    } finally {
      userActive = false;
      preview = undefined;
    }
  }

  return {
    ready, available, invoke, update, session,
    // Restricted document URLs may not gain a fragment when switching tabs.
    get fixedUrl() { return fixedUrl; },
    suspend(value) { suspended = value; update(); },
    menu(action, payload = "") {
      if (runtime === "android" || !session()) return;
      if (action === "tab" ? menuTabs.has(payload) : menuActions.has(action) && payload === "") {
        return onAction(action, payload);
      }
    },
  };
}
