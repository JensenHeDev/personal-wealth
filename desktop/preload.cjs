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
