import { listenForTests } from "../tests/isolated-env.mjs";
import { createAppServer } from "../server/index.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { BrowserWindow } from "electron";
import { attachConnection, attachLedger } from "./native.mjs";

// 使用正式窗口的安全选项与预加载脚本，强制换成临时配置内的内存分区。
export async function checkNativeWindows({ main, connect, remote, origin }) {
  const fileUrl = new URL("./connect.html", import.meta.url).href;
  const windows = [];
  function hidden(options, partition, allowed = origin) {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { ...options.webPreferences, partition, backgroundThrottling: false },
    });
    windows.push(win);
    win.webContents.session.webRequest.onBeforeRequest(({ url }, callback) => {
      callback({ cancel: !(url === fileUrl || url.startsWith(allowed + "/") || url.startsWith("data:")) });
    });
    return win;
  }
  try {
    const settings = hidden(connect, "native-connect");
    let closed = 0;
    attachConnection(settings, fileUrl, {
      "desktop:get-config": () => ({ mode: "local", cloudUrl: "" }),
      "desktop:save-config": ({ mode }) => ({ ok: mode === "local" }),
      "desktop:close-connect": () => { closed++; },
    });
    await settings.loadURL(fileUrl);
    assert.deepEqual(await settings.webContents.executeJavaScript(`(async () => {
      const bridge = window.desktopBridge;
      const { mode } = await bridge.getConfig();
      const { ok } = await bridge.saveConfig({ mode, cloudUrl: "" });
      await bridge.closeWindow();
      return [mode, ok, typeof window.ledgerNative, typeof require];
    })()`), ["local", true, "undefined", "undefined"]);
    assert.equal(closed, 1);

    const win = hidden(main, "native-local");
    const contents = win.webContents;
    const run = (script, gesture = false) => contents.executeJavaScript(script, gesture);
    let prompts = 0;
    let pickers = 0;
    let savedPreference;
    const language = { text: (zh, en) => savedPreference === "en" ? en : zh, read: () => savedPreference, write: value => { savedPreference = value; } };
    const menu = attachLedger(win, {
      language,
      url: origin, local: true,
      Notification: { isSupported: () => true },
      dialog: {
        showMessageBox: async (_, options) => { assert.equal(options.buttons[0], "Allow"); prompts++; return { response: 1 }; },
        showOpenDialog: async (_, options) => { assert.match(options.title, /Choose/); pickers++; return { canceled: true }; },
        showSaveDialog: async (_, options) => { assert.match(options.title, /Save/); pickers++; return { canceled: true }; },
      },
    });
    await win.loadURL(origin);
    const waitForPicker = `(async () => {
      for (let i = 0; i < 200; i++) {
        if (document.querySelector("#auth-language")) return true;
        await new Promise(resolve => setTimeout(resolve,25));
      }
      return false;
    })()`;
    assert.equal(await run(waitForPicker),true);
    await run(`const picker = document.querySelector("#auth-language");
      picker.value = "en"; picker.dispatchEvent(new Event("change",{bubbles:true})); void 0`);
    for (let i = 0; i < 100 && !savedPreference; i++) await new Promise(resolve => setTimeout(resolve,10));
    assert.equal(savedPreference,"en");
    // The next local launch uses another origin and a fresh storage partition.
    const second = createAppServer();
    await listenForTests(second);
    try {
      const next = "http://127.0.0.1:" + second.address().port;
      const prefs = main.webPreferences;
      const restarted = hidden({ webPreferences: { ...prefs,
        additionalArguments: prefs.additionalArguments.map(arg =>
          arg.startsWith("--ledger-origin=") ? "--ledger-origin=" + next : arg),
      } }, "native-restarted", next);
      attachLedger(restarted,{url:next,local:true,language,dialog:{},Notification:{isSupported:()=>false}});
      await restarted.loadURL(next);
      assert.equal(await restarted.webContents.executeJavaScript(waitForPicker),true);
      assert.deepEqual(await restarted.webContents.executeJavaScript(
        '[document.documentElement.lang, document.querySelector("#auth-language").value, localStorage.getItem("pw_language")]'
      ),["en","en","en"]);
      restarted.destroy();
    } finally {
      second.closeAllConnections();
      await new Promise(resolve => second.close(resolve));
    }
    const loadAdapter = `(async () => {
      window.adapter = await import(location.origin + "/js/platform/native.js");
      return adapter.getCapabilities();
    })()`;
    assert.deepEqual(await run(loadAdapter), {
      onNativeAction: true, showReminder: true, openBackup: true, saveBackup: true,
    });
    assert.deepEqual(await run(`[typeof window.desktopBridge, typeof require, typeof process,
      Object.keys(window.ledgerNative).sort()]`), ["undefined", "undefined", "undefined",
      ["getCapabilities", "invokeNative", "onNativeAction"]]);
    assert.equal(await run("navigator.userActivation.isActive"), false);
    assert.equal((await run('adapter.invokeNative("openBackup")')).code, "PERMISSION_DENIED");
    assert.equal(pickers, 0);
    assert.equal((await run('adapter.invokeNative("showReminder")')).code, "PERMISSION_DENIED");
    assert.equal(prompts, 1);
    assert.equal((await run('adapter.invokeNative("openBackup")', true)).code, "CANCELLED");
    assert.equal((await run(`adapter.invokeNative("saveBackup", {
      text: JSON.stringify({ fundAccounts: [], creditAccounts: [] })
    })`, true)).code, "CANCELLED");
    assert.equal(pickers, 2);
    await run(`window.legacy = []; window.events = [];
      window.__pwMenuAction = (...args) => legacy.push(args);
      window.off = adapter.onNativeAction(event => events.push(event)); void 0`);
    menu("quick-checkin", "");
    assert.deepEqual(await run("[legacy, events]"), [
      [["quick-checkin", ""]], [{ action: "quick-checkin", payload: "" }],
    ]);
    await run("off(); off()");
    menu("tab", "expenses");
    assert.deepEqual(await run("[legacy.length, events.length]"), [2, 1]);
    assert.equal(await run("window.open('/index.html') === null"), true);
    const attempt = once(contents, "will-frame-navigate");
    await run("location.assign('http://127.0.0.1:1/')");
    const [navigation] = await attempt;
    assert.ok(navigation.defaultPrevented && contents.getURL() === origin + "/");
    await run("history.replaceState({}, '', '/index.html?outside=1')");
    assert.equal((await run("adapter.getCapabilities()")).openBackup, false);
    assert.equal((await run("ledgerNative.invokeNative('openBackup')", true)).code, "PERMISSION_DENIED");
    await win.loadURL(origin + "/offline.html");
    assert.equal(await run("typeof window.ledgerNative"), "undefined");

    // 相同回环地址充当配置的远端。模式决定是否加载桥，不能仅凭主机名判断。
    const cloud = hidden(remote, "native-remote");
    const cloudMenu = attachLedger(cloud, { url: origin, local: false });
    await cloud.loadURL(origin);
    const fallback = await cloud.webContents.executeJavaScript(loadAdapter);
    assert.ok(Object.values(fallback).every((value) => value === false));
    assert.deepEqual(await cloud.webContents.executeJavaScript(`(async () => {
      const stop = adapter.onNativeAction(() => {});
      stop(); stop();
      window.legacy = [];
      window.__pwMenuAction = (...args) => legacy.push(args);
      return [typeof window.desktopBridge, typeof window.ledgerNative, await adapter.invokeNative("openBackup")];
    })()`), ["undefined", "undefined", { ok: false, code: "UNSUPPORTED" }]);
    cloudMenu("tab", "overview");
    assert.deepEqual(await cloud.webContents.executeJavaScript("legacy"), [["tab", "overview"]]);
    console.log("PASS  真实预加载与窗口 IPC、快捷操作和退订、拒绝、取消、导航隔离及无桥接回退");
  } finally {
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
  }
}
