const { contextBridge, ipcRenderer } = require("electron");

function argument(name) {
  const prefix = "--ledger-" + name + "=";
  return process.argv.findLast((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

const origin = argument("origin");
function localHome() {
  return process.isMainFrame && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin) &&
    (location.href === origin + "/" || location.href === origin + "/index.html");
}

if (process.isMainFrame && location.protocol === "file:" && location.href === argument("connect")) {
  contextBridge.exposeInMainWorld("desktopBridge", {
    getConfig: () => ipcRenderer.invoke("desktop:get-config"),
    saveConfig: (payload) => ipcRenderer.invoke("desktop:save-config", payload),
    closeWindow: () => ipcRenderer.invoke("desktop:close-connect"),
  });
} else if (localHome()) {
  // A new loopback port has a different storage origin. Mirror only this enum
  // to the local desktop profile, without adding an API to the page bridge.
  const key = "pw_language";
  let changed = false;
  window.addEventListener("change", (event) => {
    if (!localHome() || !event.target.matches?.("select[data-language]")) return;
    const value = event.target.value;
    if (!["system", "zh-CN", "en"].includes(value)) return;
    changed = true;
    ipcRenderer.invoke("ledger:language", value).catch(() => {
      window.dispatchEvent(new Event("ledger-language-unsaved"));
    });
  }, true);
  ipcRenderer.invoke("ledger:language").then(value => {
    if (changed || !localHome() || !["system", "zh-CN", "en"].includes(value)) return;
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  }).catch(() => { /* An older host can still use origin-local storage. */ });

  contextBridge.exposeInMainWorld("ledgerNative", {
    getCapabilities: () => localHome() ? {
      onNativeAction: true, showReminder: argument("reminders") === "1", openBackup: true, saveBackup: true,
    } : {},
    onNativeAction(listener) {
      if (!localHome() || typeof listener !== "function") return;
      const receive = (_event, action, payload) => {
        if (localHome()) listener(action, payload);
      };
      ipcRenderer.on("ledger:action", receive);
      return () => { ipcRenderer.removeListener("ledger:action", receive); };
    },
    async invokeNative(action, payload) {
      if (!["showReminder", "openBackup", "saveBackup"].includes(action)) return { ok: false, code: "UNSUPPORTED" };
      if (!localHome() || (action !== "showReminder" && !navigator.userActivation.isActive)) {
        return { ok: false, code: "PERMISSION_DENIED" };
      }
      return ipcRenderer.invoke("ledger:invoke", action, payload);
    },
  });
}
