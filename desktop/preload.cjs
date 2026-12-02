const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopBridge", {
  getConfig: () => ipcRenderer.invoke("desktop:get-config"),
  saveConfig: (payload) => ipcRenderer.invoke("desktop:save-config", payload),
  closeWindow: () => ipcRenderer.invoke("desktop:close-connect"),
});
