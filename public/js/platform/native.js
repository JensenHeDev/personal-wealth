import { t } from "../i18n.js";
// 可选平台入口。页面可直接在普通浏览器中导入，不依赖预加载脚本的执行顺序。
const commands = ["showReminder", "openBackup", "saveBackup"];
const tabs = ["overview", "accounts", "expenses", "wool", "stockpile"];
const shortcuts = ["quick-checkin", "save-snapshot", "toggle-mask", "open-settings"];
const errors = [
  "UNSUPPORTED", "PERMISSION_DENIED", "CANCELLED", "BUSY", "INVALID_PAYLOAD",
  "INVALID_FILE", "TOO_LARGE", "FILE_EXISTS", "FAILED",
];

function bridge() {
  const view = globalThis.window;
  if (view?.Capacitor || view?.LedgerPort) {
    if (view.top !== view || view.location?.href !== "https://ledger.localhost/ledger.html" ||
        view.Capacitor?.getPlatform?.() !== "android" || typeof view.LedgerPort?.postMessage !== "function") return;
    return view.ledgerAndroid;
  }
  return view?.ledgerNative;
}

export function getCapabilities() {
  const result = { onNativeAction: false, showReminder: false, openBackup: false, saveBackup: false };
  try {
    const native = bridge();
    const available = native?.getCapabilities?.();
    result.onNativeAction = available?.onNativeAction === true && typeof native.onNativeAction === "function";
    for (const action of commands) {
      result[action] = available?.[action] === true && typeof native.invokeNative === "function";
    }
  } catch {
    // 旧版或已断开的桥接可继续使用网页功能。
    for (const key of Object.keys(result)) result[key] = false;
  }
  return result;
}

export function onNativeAction(listener) {
  let active = true;
  let unsubscribe;
  try {
    if (typeof listener === "function" && getCapabilities().onNativeAction) {
      const source = bridge();
      unsubscribe = source.onNativeAction((action, payload) => {
        if (!active) return;
        if (action === "back" && source === globalThis.window?.ledgerAndroid) {
          return listener({ action, payload: "" }) === true;
        }
        if (action === "tab" && tabs.includes(payload)) listener({ action, payload });
        if (shortcuts.includes(action) || action === "reminder-click") listener({ action, payload: "" });
      });
    }
  } catch {
    active = false;
  }
  return () => {
    if (!active) return;
    active = false;
    try { unsubscribe?.(); } catch { /* 窗口可能已经关闭 */ }
  };
}

export async function invokeNative(action, payload) {
  if (!commands.includes(action) || !getCapabilities()[action]) return { ok: false, code: "UNSUPPORTED" };
  try {
    if (action === "saveBackup") {
      if (typeof payload?.text !== "string" || Object.keys(payload).length !== 1 || !Object.hasOwn(payload, "text")) {
        return { ok: false, code: "INVALID_PAYLOAD" };
      }
      if (payload.text.length > 5 * 1024 * 1024) return { ok: false, code: "TOO_LARGE" };
      payload = { text: payload.text };
    } else if (payload !== undefined) {
      return { ok: false, code: "INVALID_PAYLOAD" };
    }
    const result = await bridge().invokeNative(action, payload);
    if (result?.ok === true) {
      if (action !== "openBackup") return { ok: true, value: null };
      if (typeof result.value === "string") return { ok: true, value: result.value };
    }
    if (result?.ok === false && errors.includes(result.code)) return { ok: false, code: result.code };
  } catch {
    // 不把 IPC 细节、系统错误或文件路径传给页面。
  }
  return { ok: false, code: "FAILED" };
}
