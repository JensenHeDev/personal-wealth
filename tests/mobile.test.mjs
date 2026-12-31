import "./isolated-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext, runInNewContext } from "node:vm";
import serviceUrl from "../mobile/www/service.js";
import { getCapabilities, invokeNative, onNativeAction } from "../public/js/platform/native.js";

const source = (name) => readFileSync(new URL("../mobile/" + name, import.meta.url), "utf8");
const origin = "https://ledger.localhost";
const ledger = origin + "/ledger.html";
const backup = JSON.stringify({ fundAccounts: [], creditAccounts: [] });
const none = { onNativeAction: false, showReminder: false, openBackup: false, saveBackup: false };
const all = { onNativeAction: true, showReminder: true, openBackup: true, saveBackup: true };
const failure = (code) => ({ ok: false, code });
const unsupported = failure("UNSUPPORTED");

function config(value) {
  const module = {};
  runInNewContext(source("capacitor.config.js"), {
    process: { env: { APP_SERVER_URL: value } }, module,
    require(name) { assert.equal(name, "./www/service.js"); return serviceUrl; },
  });
  return JSON.parse(JSON.stringify(module.exports));
}

test("正式包内置与桌面端相同的 HTTPS 账本，原生桥只绑定本地页面", () => {
  const cloud = "https://personal-wealth-liart.vercel.app";
  assert.ok(source("../desktop/main.mjs").includes('cloudUrl: "' + cloud + '"'));
  for (const [raw, expected] of [
    [undefined, cloud], ["  ", cloud], [" https://UNIT.invalid:443/test/// ", "https://unit.invalid/test"],
  ]) {
    const value = config(raw);
    assert.deepEqual(value.server, { hostname: "ledger.localhost", androidScheme: "https", cleartext: false });
    assert.equal(value.plugins.LedgerShell.defaultUrl, expected);
    assert.equal(value.android.allowMixedContent, false);
    assert.equal(value.android.webContentsDebuggingEnabled, false);
  }
  assert.throws(() => config("http://unit.invalid"), /^Error: APP_SERVER_URL/);
  for (const raw of ["file:///sample", "javascript:void(0)", "intent://sample", "//unit.invalid",
    "https://unit.invalid:65536", "https://@unit.invalid", "https://sample@unit.invalid", "https://unit.invalid?x",
    "https://unit.invalid/#", "https://unit.invalid\\path", "https://u\nnit.invalid", "https:///unit.invalid",
    origin, origin + "./ledger.html", "https://%6cedger.localhost/", "https://unit.invalid/" + "a".repeat(2048)]) {
    assert.equal(serviceUrl(raw), "");
    assert.throws(() => config(raw), /^Error: APP_SERVER_URL/);
  }
});

// 真实移动脚本运行在独立上下文中。只有合成 WebKit 消息，永不打开 URL、系统通知或文件。
async function page(t, options = {}) {
  const url = new URL(options.href ?? ledger);
  const messages = [], redirects = [], stored = [], timers = new Set();
  const handlers = {};
  const fields = { "btn-go": {}, err: {} };
  const input = fields["server-url"] = {
    value: "", focus() { document.activeElement = input; }, blur() { document.activeElement = null; },
    setAttribute() {}, removeAttribute() {}, addEventListener(name, fn) { handlers[name] = fn; },
  };
  const document = {
    documentElement: { lang: "zh-CN" },
    getElementById: (id) => fields[id],
    querySelector: (name) => name === ".hint" ? {} : { addEventListener(name, fn) { handlers[name] = fn; } },
  };
  const send = (message) => port.onmessage?.({ data: JSON.stringify(message) });
  const port = {
    postMessage(raw) {
      const message = JSON.parse(raw);
      messages.push(message);
      if (message.action === "init" && !options.silent) {
        send({ id: message.id, ok: true, value: options.ready ?? all });
      }
    },
  };
  const context = createContext({
    document, URL, URLSearchParams, TextEncoder, queueMicrotask,
    location: { href: url.href, hostname: url.hostname, search: url.search, replace: (s) => redirects.push(s) },
    navigator: { language: options.locale ?? "zh-CN", userActivation: options.old ? undefined : { isActive: true } },
    localStorage: {
      getItem() { if (options.storageError) throw new Error(); return options.saved; },
      setItem(key, value) { assert.equal(key, "personal_ledger_server_url"); stored.push(value); },
    },
    Capacitor: options.plain ? undefined : { getPlatform: () => options.platform ?? "android" },
    LedgerPort: options.plain || options.noPort ? undefined : port,
    addEventListener(name, fn) { handlers[name] = fn; },
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  });
  context.window = context;
  context.top = options.frame ? {} : context;
  globalThis.window = runInContext("window", context);
  t.after(() => { delete globalThis.window; });
  for (const name of ["service", "android", ...(options.form ? ["connect"] : [])]) {
    runInContext(source("www/" + name + ".js"), context);
  }
  if (options.silent) for (const timer of timers) timer();
  const ready = await context.ledgerAndroidReady;
  await Promise.resolve();
  return {
    context, ready, messages, send, handlers, input, fields, stored, redirects, timers, document,
    submit: () => handlers.submit({ preventDefault() {} }),
    reply: (result) => send({ id: messages.at(-1).id, ...result }),
  };
}

test("无桥、非 Android、子框架、同名远端、地址变化与握手超时都关闭能力", async (t) => {
  for (const opts of [{ plain: true }, { noPort: true }, { frame: true }, { platform: "ios" },
    { href: "https://ledger.localhost.invalid/ledger.html" }, { href: "http://ledger.localhost/ledger.html" },
    { href: origin + ":444/ledger.html" }, { href: ledger + "#x" }, { href: ledger + "?x=1" },
    { href: origin + "/other" }, { silent: true }]) {
    const p = await page(t, opts);
    assert.equal(p.ready, null);
    assert.deepEqual(p.messages.map((m) => m.action), opts.silent ? ["init", "release"] : []);
    assert.deepEqual(getCapabilities(), none);
    assert.deepEqual(await invokeNative("openBackup"), unsupported);
  }
  await page(t, { old: true });
  assert.deepEqual(getCapabilities(), { ...none, onNativeAction: true });
  const p = await page(t, { ready: { onNativeAction: true, openBackup: true, saveBackup: "yes" } });
  assert.deepEqual(getCapabilities(), { ...none, onNativeAction: true, openBackup: true });
  assert.deepEqual(await invokeNative("showReminder"), unsupported);
  p.context.location.href = origin + "/";
  assert.deepEqual(getCapabilities(), none);
});

test("Android connection follows the device locale without granting ledger capabilities", async t => {
  const p = await page(t, { href: origin + "/", form: true, locale: "fr-FR", ready: "https://unit.invalid" });
  assert.equal(p.document.documentElement.lang, "en");
  assert.equal(p.fields["btn-go"].textContent, "Connect");
  assert.deepEqual(getCapabilities(), none);
  p.input.value = "http://unit.invalid";
  await p.submit();
  assert.match(p.fields.err.textContent, /^Enter a valid HTTPS/);
  p.send({ event:"connection-error", id:0 });
  assert.match(p.fields.err.textContent, /network/);
});

test("Android 连接设置可重试，使用独立账本视图且不授予原生桥能力", async (t) => {
  const p = await page(t, { href: origin + "/", form: true, saved: "file:///fixture", ready: "https://unit.invalid" });
  assert.equal(p.input.value, "https://unit.invalid");
  assert.deepEqual(getCapabilities(), none);
  assert.deepEqual(await invokeNative("showReminder"), unsupported);
  assert.deepEqual(p.messages, [{ id: 1, action: "init" }]);
  p.send({ event: "connection-error", id: 0 });
  assert.match(p.fields.err.textContent, /网络/);
  p.input.value = "http://unit.invalid";
  await p.submit();
  assert.equal(p.messages.length, 1);
  p.input.value = "https://unit.invalid";
  p.context.navigator.userActivation.isActive = false;
  await p.submit();
  assert.equal(p.messages.length, 1);
  p.context.navigator.userActivation.isActive = true;
  p.input.value = "https://unit.invalid/path///";
  let submit = p.submit();
  assert.deepEqual(p.messages.at(-1), { id: 2, action: "openService", url: "https://unit.invalid/path" });
  p.reply(failure("FAILED"));
  await submit;
  assert.deepEqual(p.stored, []);
  assert.ok(p.fields.err.textContent);
  submit = p.submit();
  p.reply({ ok: true });
  await submit;
  assert.deepEqual(p.stored, [], "不能在账本实际加载之前覆盖原生层记录的服务");
  assert.deepEqual(p.redirects, []);
  p.send({ event: "open-settings", id: 0 });
  assert.equal(p.document.activeElement, p.input);
  p.send({ event: "back", id: 6 });
  assert.deepEqual(p.messages.at(-1), { action: "backResult", id: 6, handled: true });
  p.send({ event: "back", id: 7 });
  assert.equal(p.messages.at(-1).handled, false);
});

test("Android 冷启动与手动连接共用应用内视图，云端页面没有原生桥或外部浏览器入口", () => {
  const shell = source("android-src/LedgerShell.java");
  const view = source("android-src/LedgerWindow.java");
  assert.match(shell, /if \(!bundled && address != null\) openLedger\(address\)/);
  assert.match(shell, /openLedger\(message\.getString\("url"\)\)/);
  assert.doesNotMatch(shell + view, /ACTION_VIEW|CATEGORY_BROWSABLE/);
  assert.match(view, /new WebView\(getContext\(\)\)/);
  assert.match(view, /ledger\.loadUrl\(address\)/);
  assert.doesNotMatch(view, /addJavascriptInterface|addWebMessageListener|handler\.proceed\(/);
  assert.match(view, /setAllowFileAccess\(false\)/);
  assert.match(view, /setAllowContentAccess\(false\)/);
});

test("历史值与重设严格校验，缺插件或存储受限不允许在壳内导航", async (t) => {
  for (const opts of [{ noPort: true }, { silent: true }, { plain: true }, { storageError: true }]) {
    const p = await page(t, { ...opts, form: true, href: origin + "/index.html?reset=1", saved: "https://unit.invalid" });
    assert.equal(p.input.value, opts.storageError ? "" : "https://unit.invalid");
    if (!opts.storageError) assert.equal(p.fields["btn-go"].disabled, true);
    await p.submit();
    assert.deepEqual(p.redirects, []);
    assert.deepEqual(p.stored, []);
  }
  for (const saved of ["file:///fixture", "javascript:void(0)", "https://unit.invalid?value"]) {
    const p = await page(t, { plain: true, form: true, href: "https://fixture.invalid/", saved });
    assert.equal(p.input.value, "");
    assert.deepEqual(p.redirects, []);
  }
});

test("返回键同步消费，冷启动快捷操作只交付一次，退订和通知点击不泄露载荷", async (t) => {
  const p = await page(t);
  p.send({ event: "quick-checkin", id: 0, payload: "omit" });
  p.send({ event: "save-snapshot", id: 0 });
  const received = [];
  const stop = onNativeAction((event) => { received.push(event); return event.action === "back"; });
  await Promise.resolve();
  p.send({ event: "open-settings", id: 0 });
  p.send({ event: "reminder-click", id: 0, payload: "omit" });
  p.send({ event: "back", id: 1 });
  assert.deepEqual(p.messages.at(-1), { action: "backResult", id: 1, handled: true });
  stop();
  stop();
  p.send({ event: "back", id: 2 });
  assert.equal(p.messages.at(-1).handled, false);
  assert.deepEqual(received, ["quick-checkin", "open-settings", "reminder-click", "back"].map((action) => ({ action, payload: "" })));
  const later = [];
  onNativeAction((event) => later.push(event));
  await Promise.resolve();
  assert.deepEqual(later, []);
});

test("合成提醒只接受无参数的激活调用，拒绝、繁忙、超时与成功按约定返回", async (t) => {
  const p = await page(t);
  assert.deepEqual(getCapabilities(), all);
  assert.deepEqual(await invokeNative("openService"), unsupported);
  assert.deepEqual(await invokeNative("showReminder", { body: "omit" }), failure("INVALID_PAYLOAD"));
  p.context.navigator.userActivation.isActive = false;
  assert.deepEqual(await invokeNative("showReminder"), failure("PERMISSION_DENIED"));
  p.context.navigator.userActivation.isActive = true;
  const request = invokeNative("showReminder");
  assert.deepEqual(p.messages.at(-1), { id: 2, action: "showReminder" });
  assert.deepEqual(await invokeNative("openBackup"), failure("BUSY"));
  p.send({ id: 123, ok: true });
  p.reply(failure("PERMISSION_DENIED"));
  assert.deepEqual(await request, failure("PERMISSION_DENIED"));
  const timed = invokeNative("showReminder");
  for (const timer of p.timers) timer();
  assert.deepEqual(await timed, failure("FAILED"));
  assert.deepEqual(p.messages.at(-1), { action: "cancel", id: 3 });
  const success = invokeNative("showReminder");
  p.reply({ ok: true, value: "omit" });
  assert.deepEqual(await success, { ok: true, value: null });
});

test("备份读写拦截路径、格式、超限和取消，换页撤销未完成请求", async (t) => {
  const p = await page(t);
  assert.deepEqual(await invokeNative("openBackup", { path: "omit" }), failure("INVALID_PAYLOAD"));
  assert.deepEqual(await invokeNative("saveBackup", { text: backup, path: "omit" }), failure("INVALID_PAYLOAD"));
  for (const text of ["{}", "{", '{"creditAccounts":[],"fundAccounts":1}']) {
    assert.deepEqual(await invokeNative("saveBackup", { text }), failure("INVALID_FILE"));
  }
  assert.deepEqual(await invokeNative("saveBackup", { text: "元".repeat(1800000) }), failure("TOO_LARGE"));
  assert.equal(p.messages.length, 1);
  const write = invokeNative("saveBackup", { text: backup });
  assert.deepEqual(p.messages.at(-1), { id: 2, action: "saveBackup", text: backup });
  p.reply(failure("FILE_EXISTS"));
  assert.deepEqual(await write, failure("FILE_EXISTS"));
  for (const [result, expected] of [
    [failure("CANCELLED"), failure("CANCELLED")], [{ ok: true, value: "[]" }, failure("INVALID_FILE")],
    [{ ok: true, value: backup, uri: "omit" }, { ok: true, value: backup }],
  ]) {
    const open = invokeNative("openBackup");
    p.reply(result);
    assert.deepEqual(await open, expected);
  }
  const stale = invokeNative("openBackup");
  p.handlers.pagehide();
  assert.equal(p.messages.at(-1).action, "release");
  p.reply({ ok: true, value: backup });
  assert.deepEqual(await stale, failure("PERMISSION_DENIED"));
  assert.deepEqual(getCapabilities(), none);
  assert.equal(p.timers.size, 0);
});
