import "./isolated-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCapabilities, invokeNative, onNativeAction } from "../public/js/platform/native.js";
import { attachConnection, attachLedger, webUrl } from "../desktop/native.mjs";

const origin = "http://127.0.0.1:45213";
const text = JSON.stringify({ fundAccounts: [], creditAccounts: [], expenseRecords: [] });
const unsupported = { ok: false, code: "UNSUPPORTED" };
const denied = { ok: false, code: "PERMISSION_DENIED" };
const success = { ok: true, value: null };

function mockPage(t, ledgerNative) {
  globalThis.window = { ledgerNative };
  t.after(() => { delete globalThis.window; });
}

test("无窗口、连接桥、旧版桥和断开的桥均可安全回退", async (t) => {
  const expected = { onNativeAction: false, showReminder: false, openBackup: false, saveBackup: false };
  assert.deepEqual(getCapabilities(), expected);
  mockPage(t);
  window.desktopBridge = { getConfig: () => assert.fail("不应读取连接配置") };
  for (const bridge of [undefined, {}, { getCapabilities: () => ({ showReminder: true }) },
    { getCapabilities() { throw new Error(); } }]) {
    window.ledgerNative = bridge;
    assert.deepEqual(getCapabilities(), expected);
    const off = onNativeAction(() => assert.fail());
    off();
    off();
    assert.deepEqual(await invokeNative("showReminder"), unsupported);
  }
});

test("模拟平台只转发已声明操作，过滤额外参数和系统错误", async (t) => {
  let calls = 0;
  const native = {
    getCapabilities: () => ({ showReminder: true, openBackup: true, saveBackup: true, unknown: true }),
    invokeNative: async () => { calls++; return { ok: false, code: "CANCELLED", detail: "omit" }; },
  };
  mockPage(t, native);
  for (const action of ["unknown", "constructor", "tab", "desktop:get-config", "readFile", "onNativeAction"]) {
    assert.deepEqual(await invokeNative(action), unsupported);
  }
  for (const [action, payload] of [["showReminder", { body: "omit" }], ["openBackup", { path: "omit" }],
    ["saveBackup", { text, path: "omit" }], ["saveBackup", {}]]) {
    assert.equal((await invokeNative(action, payload)).code, "INVALID_PAYLOAD");
  }
  assert.equal(calls, 0);
  assert.deepEqual(await invokeNative("openBackup"), { ok: false, code: "CANCELLED" });
  native.invokeNative = async () => ({ ok: true, value: text, path: "omit" });
  assert.deepEqual(await invokeNative("openBackup"), { ok: true, value: text });
  assert.deepEqual(await invokeNative("saveBackup", { text }), success);
  native.invokeNative = async () => denied;
  assert.deepEqual(await invokeNative("showReminder"), denied);
  for (const result of [null, { ok: false, code: "omit" }, { ok: true, value: { path: "omit" } }]) {
    native.invokeNative = async () => result;
    assert.deepEqual(await invokeNative("openBackup"), { ok: false, code: "FAILED" });
  }
  native.invokeNative = async () => { throw new Error("omit"); };
  assert.deepEqual(await invokeNative("openBackup"), { ok: false, code: "FAILED" });
});

test("模拟快捷事件只提供白名单字段，退订可重复调用且不会继续触发", (t) => {
  let emit, removed = 0;
  mockPage(t, {
    getCapabilities: () => ({ onNativeAction: true }),
    onNativeAction(fn) { emit = fn; return () => { removed++; }; },
  });
  const actions = [];
  const stop = onNativeAction((event) => actions.push(event));
  emit("tab", "accounts");
  emit("tab", "unknown");
  emit("unlisted", "");
  emit("reminder-click", { detail: "omit" });
  emit("quick-checkin", "");
  stop();
  stop();
  emit("save-snapshot");
  assert.equal(removed, 1);
  assert.deepEqual(actions, [
    { action: "tab", payload: "accounts" }, { action: "reminder-click", payload: "" },
    { action: "quick-checkin", payload: "" },
  ]);
});

// 主进程与 Electron 的交界只用窗口、对话框和通知替身。文件读写限于每例新建的合成目录。
function fixture(href = origin + "/") {
  const handlers = new Map();
  const sent = [];
  const contents = Object.assign(new EventEmitter(), {
    ipc: { handle: (name, fn) => handlers.set(name, fn) },
    mainFrame: { url: href },
    getURL: () => href,
    isDestroyed: () => false,
    setWindowOpenHandler(fn) { this.popup = fn; },
    session: {
      setPermissionCheckHandler(fn) { this.check = fn; },
      setPermissionRequestHandler(fn) { this.request = fn; },
    },
    send: (...args) => sent.push(args),
  });
  const win = {
    webContents: contents, isMinimized: () => true,
    restore() { this.restored = true; }, focus() { this.focused = true; },
  };
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const invoke = (action, payload, source = event) => handlers.get("ledger:invoke")(source, action, payload);
  const dialog = {};
  const notices = [];
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) {
      super();
      this.options = options;
      notices.push(this);
    }
    show() { this.emit("show"); }
    close() { this.closed = true; }
  }
  const options = { url: origin, local: true, dialog, Notification };
  return { win, event, contents, handlers, invoke, dialog, sent, notices, options, Notification };
}

test("连接桥仅允许准确的设置文件与顶层窗口，配置网址只允许无凭据的 HTTP(S)", () => {
  for (const url of ["https://ledger.invalid/app", origin]) assert.equal(webUrl(url).origin, new URL(url).origin);
  for (const url of ["file:///fixture", "javascript:void(0)", "https://", "http:///host",
    "https://demo@ledger.invalid", "https://bad host", "https://host:99999", null]) assert.equal(webUrl(url), null);
  const file = "file:///fixture/connect.html";
  const { win, handlers, event, contents } = fixture(file);
  let calls = 0;
  attachConnection(win, file, { "desktop:close-connect": () => calls++ });
  const close = handlers.get("desktop:close-connect");
  close(event);
  assert.throws(() => close({ ...event, senderFrame: { url: file } }), /PERMISSION_DENIED/);
  contents.mainFrame.url += "?other";
  assert.throws(() => close(event), /PERMISSION_DENIED/);
  assert.equal(calls, 1);
  assert.ok(!handlers.has("ledger:invoke"));
});

test("云端即使同址也没有 IPC，拒绝弹窗、跨源导航、重定向、子框架和网页授权", () => {
  const { win, contents, handlers, options } = fixture();
  attachLedger(win, { ...options, local: false });
  assert.equal(handlers.size, 0);
  assert.equal(contents.popup({ url: origin }).action, "deny");
  for (const name of ["will-frame-navigate", "will-redirect"]) {
    for (const [url, isMainFrame, expected] of [[origin, true, false], [origin, false, true],
      ["http://127.0.0.1:45214/", true, true], ["file:///fixture", true, true]]) {
      let stopped = false;
      contents.emit(name, { isMainFrame, url, preventDefault() { stopped = true; } });
      assert.equal(stopped, expected);
    }
  }
  assert.equal(contents.session.check(), false);
  let permission;
  contents.session.request(contents, "notifications", (value) => { permission = value; });
  assert.equal(permission, false);
  assert.throws(() => attachLedger(win, { ...options, url: "https://ledger.invalid" }), /回环/);
});

test("本地 IPC 同时核验窗口、顶层帧和当前页面，不接受未知命令或任意路径", async () => {
  const { win, event, invoke, options, handlers } = fixture();
  attachLedger(win, options);
  assert.deepEqual([...handlers.keys()], ["ledger:invoke"]);
  for (const source of [{ ...event, sender: {} }, { ...event, senderFrame: null },
    { ...event, senderFrame: { ...event.senderFrame } }]) {
    assert.deepEqual(await invoke("openBackup", undefined, source), denied);
  }
  assert.deepEqual(await invoke("readFile"), unsupported);
  for (const action of ["showReminder", "openBackup", "saveBackup"]) {
    assert.equal((await invoke(action, { path: "omit", text })).code, "INVALID_PAYLOAD");
  }
  for (const url of [origin + "/offline.html", origin + "/?other", "http://127.0.0.1:45214/"]) {
    event.senderFrame.url = url;
    assert.deepEqual(await invoke("showReminder"), denied);
  }
});

test("提醒需要明确许可，只用固定文案，限制频次并在换页后撤销", async () => {
  const { win, dialog, contents, invoke, options, notices, sent, Notification } = fixture();
  let prompts = 0;
  dialog.showMessageBox = async () => ({ response: ++prompts === 1 ? 1 : 0 });
  attachLedger(win, options);
  assert.deepEqual(await invoke("showReminder"), denied);
  assert.deepEqual(await invoke("showReminder"), denied);
  assert.equal(notices.length, 0);
  assert.equal(prompts, 1);
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.deepEqual(await invoke("showReminder"), success);
  assert.deepEqual(notices[0].options, { title: "个人账本", body: "记得打开账本，完成今日记录。", silent: true });
  assert.equal((await invoke("showReminder")).code, "BUSY");
  notices[0].emit("click");
  assert.ok(win.restored && win.focused);
  assert.deepEqual(sent, [["ledger:action", "reminder-click", ""]]);
  contents.emit("did-start-navigation", { isMainFrame: true });
  Notification.prototype.show = function () { this.emit("failed"); };
  assert.equal((await invoke("showReminder")).code, "FAILED");
  assert.ok(notices.every((item) => item.closed));
  Notification.isSupported = () => false;
  assert.deepEqual(await invoke("showReminder"), unsupported);
});

test("原生请求串行处理，选取时页面变化则撤销，系统错误不回显", async () => {
  const { win, dialog, contents, invoke, options } = fixture();
  attachLedger(win, options);
  let finish;
  dialog.showSaveDialog = () => new Promise((resolve) => { finish = resolve; });
  const pending = invoke("saveBackup", { text });
  assert.equal((await invoke("openBackup")).code, "BUSY");
  contents.emit("did-start-navigation", { isMainFrame: true });
  finish({ canceled: false });
  assert.deepEqual(await pending, denied);
  dialog.showOpenDialog = async () => { throw Object.assign(new Error("omit"), { code: "EACCES" }); };
  assert.deepEqual(await invoke("openBackup"), denied);
  dialog.showOpenDialog = async () => { throw new Error("omit"); };
  assert.deepEqual(await invoke("openBackup"), { ok: false, code: "FAILED" });
});

test("临时目录中只读写选定的 JSON 备份，不覆盖，不返回路径，拒绝多选、错误编码和超限", async (t) => {
  const { win, dialog, invoke, options } = fixture();
  attachLedger(win, options);
  const dir = await mkdtemp(join(tmpdir(), "ledger-backup-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "synthetic.json");
  dialog.showSaveDialog = async () => ({ canceled: true });
  dialog.showOpenDialog = async () => ({ canceled: true });
  for (const result of [await invoke("openBackup"), await invoke("saveBackup", { text })]) {
    assert.deepEqual(result, { ok: false, code: "CANCELLED" });
  }
  assert.deepEqual(await readdir(dir), []);
  dialog.showSaveDialog = async () => ({ filePath: file, canceled: false });
  assert.equal((await invoke("saveBackup", { text: "{}" })).code, "INVALID_FILE");
  assert.equal((await invoke("saveBackup", { text: "汉".repeat(2 * 1024 * 1024) })).code, "TOO_LARGE");
  assert.deepEqual(await invoke("saveBackup", { text }), success);
  assert.equal((await invoke("saveBackup", { text: text + " " })).code, "FILE_EXISTS");
  assert.equal(await readFile(file, "utf8"), text);
  for (const filePaths of [[], [file, file], [file + ".txt"], ["relative.json"]]) {
    dialog.showOpenDialog = async () => ({ filePaths, canceled: false });
    assert.equal((await invoke("openBackup")).code, "INVALID_FILE");
  }
  dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false });
  assert.deepEqual(await invoke("openBackup"), { ok: true, value: text });
  for (const input of ["{}", Buffer.from([0xff]), "{", '{"fundAccounts":[],"creditAccounts":false}']) {
    await writeFile(file, input);
    assert.equal((await invoke("openBackup")).code, "INVALID_FILE");
  }
  await writeFile(file, Buffer.alloc(5 * 1024 * 1024 + 1));
  assert.equal((await invoke("openBackup")).code, "TOO_LARGE");
});
