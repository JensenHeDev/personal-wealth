// 只绑定由 AndroidX WebKit 按源注入的消息端口。Capacitor.Plugins 本身不是授权凭证。
window.ledgerAndroidReady = (async () => {
  const port = window.LedgerPort;
  const origin = "https://ledger.localhost";
  const page = location.href;
  const ledger = page === origin + "/ledger.html";
  const connection = ["/", "/index.html", "/?reset=1", "/index.html?reset=1"].some((path) => page === origin + path);
  if ((!connection && !ledger) || window.top !== window || typeof port?.postMessage !== "function" ||
      window.Capacitor?.getPlatform?.() !== "android") return null;

  let serial = 0;
  let live = true;
  let busy = false;
  const pending = new Map();
  const listeners = new Set();
  const queued = [];
  const failure = (code) => ({ ok: false, code });
  const current = () => live && location.href === page && window.LedgerPort === port && window.top === window;
  const post = (message) => port.postMessage(JSON.stringify(message));
  function request(action, fields = {}) {
    if (!current()) return Promise.resolve(failure("PERMISSION_DENIED"));
    const id = ++serial;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        try { post({ action: action === "init" ? "release" : "cancel", id }); } catch { /* 端口不可用 */ }
        finish(failure("FAILED"));
      }, action === "init" ? 4000 : 180000);
      function finish(result) {
        clearTimeout(timeout);
        pending.delete(id);
        resolve(current() ? result : failure("PERMISSION_DENIED"));
      }
      pending.set(id, finish);
      try { post({ id, action, ...fields }); } catch { finish(failure("FAILED")); }
    });
  }

  function dispatch(action) {
    if (!current()) return false;
    if (connection) {
      const input = document.getElementById("server-url");
      if (action === "open-settings") input?.focus();
      if (action !== "back" || !input || document.activeElement !== input) return false;
      input.blur();
      return true;
    }
    if (!listeners.size && action !== "back") {
      if (queued.length < 4) queued.push(action);
      return false;
    }
    for (const listener of [...listeners]) {
      try {
        if (listener(action, "") === true && action === "back") return true;
      } catch { /* 一个订阅者不能阻断系统返回或其他订阅 */ }
    }
    return false;
  }
  port.onmessage = ({ data }) => {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (!Number.isSafeInteger(message?.id)) return;
    if (message.event === "back") {
      const handled = dispatch("back");
      if (current()) post({ action: "backResult", id: message.id, handled });
    } else if (connection && current() && message.event === "connection-error") {
      document.getElementById("err").textContent = /^zh(?:-|$)/i.test(navigator.language)
        ? "暂时无法连接账本，请检查网络和服务地址后重试。"
        : "Couldn’t connect. Check your network and service address, then try again.";
    } else if (["quick-checkin", "open-settings", "reminder-click"].includes(message.event)) {
      dispatch(message.event);
    } else if (typeof message.ok === "boolean") {
      pending.get(message.id)?.(message);
    }
  };
  window.addEventListener("pagehide", () => {
    try { post({ action: "release", id: ++serial }); } catch { /* 端口可能已撤销 */ }
    live = false;
    port.onmessage = null;
    listeners.clear();
    queued.length = 0;
    for (const finish of pending.values()) finish(failure("PERMISSION_DENIED"));
  }, { once: true });

  const ready = await request("init");
  if (!ready.ok || !current()) return null;
  async function operate(action, fields) {
    if (!current() || navigator.userActivation?.isActive !== true) return failure("PERMISSION_DENIED");
    if (busy) return failure("BUSY");
    busy = true;
    try { return await request(action, fields); } finally { busy = false; }
  }
  if (connection) {
    if (!navigator.userActivation) return null;
    return {
      defaultUrl: ready.value,
      openService: (url) => typeof url === "string" && url && serviceUrl(url) === url
        ? operate("openService", { url }) : Promise.resolve(failure("INVALID_PAYLOAD")),
    };
  }

  function checkBackup(text) {
    if (typeof text !== "string") return "INVALID_FILE";
    const limit = 5 * 1024 * 1024;
    if (text.length > limit || new TextEncoder().encode(text).length > limit) return "TOO_LARGE";
    try {
      const data = JSON.parse(text);
      if (Array.isArray(data?.fundAccounts) && Array.isArray(data?.creditAccounts)) return null;
    } catch { /* 无效备份 */ }
    return "INVALID_FILE";
  }
  const caps = { ...ready.value };
  if (!navigator.userActivation) caps.showReminder = false;
  if (!navigator.userActivation || typeof TextEncoder !== "function") caps.openBackup = caps.saveBackup = false;
  window.ledgerAndroid = Object.freeze({
    getCapabilities: () => current() ? { ...caps } : {},
    onNativeAction(listener) {
      listeners.add(listener);
      if (queued.length) queueMicrotask(() => {
        if (listeners.size) for (const action of queued.splice(0)) dispatch(action);
      });
      return () => listeners.delete(listener);
    },
    async invokeNative(action, payload) {
      if (!["showReminder", "openBackup", "saveBackup"].includes(action) || caps?.[action] !== true) {
        return failure("UNSUPPORTED");
      }
      if (action === "saveBackup") {
        const code = checkBackup(payload?.text);
        if (code) return failure(code);
      }
      const result = await operate(action, action === "saveBackup" ? { text: payload.text } : {});
      if (result.ok && action === "openBackup") {
        const code = checkBackup(result.value);
        if (code) return failure(code);
      }
      return result;
    },
  });
  return true;
})().catch(() => null);
