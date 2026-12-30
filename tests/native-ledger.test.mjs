import test from "node:test";
import assert from "node:assert/strict";
import "./parallel/native-action-policy.test.mjs";
import { createLedgerHost, pageRuntime, serviceInfo } from "../public/js/ledger-host.js";
import { bindDeviceActions } from "../public/js/modals/device.js";
import { setLedgerOwner } from "../public/js/api.js";

const desktop = "http://127.0.0.1:32145/";
const android = "https://ledger.localhost/ledger.html";
const sample = { fundAccounts:[], creditAccounts:[] };
const click = { isTrusted:true };
function fixture(opts = {}) {
  const browser = {
    location:{ href:opts.href ?? desktop },
    navigator:{ userAgent:opts.agent ?? "Electron/35", userActivation:{ isActive:true } },
    ledgerAndroidReady:opts.handshake,
  };
  const caps = { onNativeAction:true, showReminder:true, openBackup:true, saveBackup:true, ...opts.caps };
  const calls = [], events = [], listeners = new Set();
  const state = { session:opts.loggedOut ? null : {}, loaded:0, back:false };
  const bridge = {
    getCapabilities:() => caps,
    onNativeAction(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    invokeNative(...args) {
      calls.push(args);
      return opts.invoke?.(...args) ?? Promise.resolve({
        ok:true, value:args[0] === "openBackup" ? JSON.stringify(sample) : null,
      });
    },
  };
  const host = createLedgerHost({
    browser, getSession:() => state.session,
    onAction:(...args) => events.push(args), onBack:() => state.back,
    load:async () => { state.loaded++; return opts.load ? opts.load() : bridge; },
  });
  return { browser, state, caps, host, listeners, calls, events };
}

test("服务提示仅显示来源，区分回环、网络与包内地址，防窥时隐藏地址", () => {
  const local = serviceInfo(desktop + "ledger/path?test=1#tab");
  assert.deepEqual(local, { label:"本机地址", address:new URL(desktop).origin, insecure:false });
  assert.equal(serviceInfo("http://service.invalid/").insecure,true);
  assert.equal(serviceInfo("https://service.invalid/").label,"网络服务");
  assert.equal(serviceInfo(android).label,"应用内页面");
  assert.equal(serviceInfo(desktop,true).address,"地址已隐藏");
});

test("普通网页、远端桌面、非账本页面及子框架都不加载本地能力", async () => {
  for (const href of ["https://service.invalid/", "http://localhost:32145/", desktop+"x",
    desktop+"?x", desktop+"#overview", android+"?", android+"#x", "https://ledger.localhost/"]) {
    const { host, state } = fixture({ href });
    await host.ready;
    assert.equal(state.loaded,0);
    assert.equal(host.fixedUrl,false);
    assert.equal((await host.invoke(click,"showReminder")).code,"UNSUPPORTED");
  }
  const web = fixture({ agent:"Browser" });
  assert.equal(web.state.loaded,0);
  assert.equal(pageRuntime({ ...web.browser, location:{href:android}, top:{} }),"web");
});

test("可选模块丢失、全无能力或能力读取出错时保留网页切页及会话", async () => {
  for (const load of [
    () => { throw Error(); }, () => ({}), () => ({ getCapabilities:() => ({}) }),
    () => ({ getCapabilities:() => { throw Error(); } }),
  ]) {
    const { host, browser, state } = fixture({ load });
    await host.ready;
    browser.location.href += "#accounts";
    assert.equal(host.session(),state.session);
    assert.equal(host.fixedUrl,false);
    assert.equal(host.available("openBackup"),false);
  }
});

test("Android 等待握手，登录后才能消费返回键、快捷操作与通知", async () => {
  for (const handshake of [undefined, Promise.resolve(false), Promise.reject(Error())]) {
    const { host, state } = fixture({ href:android, handshake });
    await host.ready;
    assert.equal(state.loaded,0);
  }
  const gate = Promise.withResolvers();
  const { host, state, listeners, events } = fixture({ href:android, handshake:gate.promise, loggedOut:true });
  assert.equal(state.loaded,0);
  gate.resolve(true);
  await host.ready;
  assert.equal(listeners.size,0);
  state.session = {};
  host.update();
  host.update();
  assert.equal(listeners.size,1);
  const [send] = listeners;
  assert.equal(send({ action:"back", payload:"" }),false);
  state.back = true;
  assert.equal(send({ action:"back", payload:"" }),true);
  for (const action of ["quick-checkin","open-settings","save-snapshot","reminder-click"]) send({ action, payload:"" });
  assert.deepEqual(events,[["quick-checkin"],["open-settings"],["reminder-click"]]);
  host.suspend(true);
  assert.equal(listeners.size,0);
  host.suspend(false);
  assert.equal(listeners.size,1);
  assert.equal(send({ action:"back", payload:"" }),false);
});

test("桌面旧菜单仅处理一次，载荷按白名单核对，退出和重新登录隔离旧监听", async () => {
  const { host, listeners, state, events } = fixture({ href:desktop+"index.html" });
  await host.ready;
  const [send] = listeners;
  assert.equal(host.fixedUrl,true);
  for (const [action,payload] of [["tab","expenses"],["quick-checkin",""],["save-snapshot",""],
    ["toggle-mask",""],["open-settings",""],["open-settings","x"],["tab","bad"],["openBackup",""]]) {
    host.menu(action,payload);
    send({ action,payload });
  }
  send({ action:"reminder-click",payload:"" });
  assert.deepEqual(events,[["tab","expenses"],["quick-checkin",""],["save-snapshot",""],
    ["toggle-mask",""],["open-settings",""],["reminder-click"]]);
  state.session = null;
  host.update();
  host.menu("open-settings");
  assert.equal(listeners.size,0);
  state.session = {};
  host.update();
  send({ action:"reminder-click",payload:"" });
  assert.equal(events.length,6);
});

test("只有用户激活的真实点击可立即调桥，不能替换正在等待的预检回调", async () => {
  const deferred = Promise.withResolvers();
  const { host, browser, calls } = fixture({ invoke:() => deferred.promise });
  await host.ready;
  assert.equal((await host.invoke({},"showReminder")).code,"PERMISSION_DENIED");
  browser.navigator.userActivation.isActive = false;
  assert.equal((await host.invoke(click,"showReminder")).code,"PERMISSION_DENIED");
  browser.navigator.userActivation.isActive = true;
  const previews = [];
  const pending = host.invoke(click,"openBackup", value => { previews.push(value); return true; });
  assert.deepEqual(calls,[["openBackup"]]);
  assert.equal((await host.invoke(click,"openBackup",() => assert.fail())).code,"BUSY");
  deferred.resolve({ ok:true, value:JSON.stringify(sample) });
  assert.deepEqual(await pending,{ ok:true, value:"previewed" });
  assert.deepEqual(previews,[sample]);
});

test("文件选择完成之前切换账号或离开可信页面，不再预检旧文件", async () => {
  for (const switchAccount of [true,false]) {
    const { host, browser, state } = fixture();
    await host.ready;
    let previews = 0;
    const pending = host.invoke(click,"openBackup", () => { previews++; return true; });
    if (switchAccount) state.session = {};
    else browser.location.href += "#changed";
    assert.equal((await pending).code,"PERMISSION_DENIED");
    assert.equal(previews,0);
  }
});

async function settings(t, options = {}) {
  const f = fixture(options);
  await f.host.ready;
  const elements = new Map();
  const find = id => {
    if (!elements.has(id)) elements.set(id,{ hidden:false, focus(){} });
    return elements.get(id);
  };
  const owner = f.state.session;
  const previews = [], requests = [];
  t.mock.method(globalThis,"fetch",async (url,opts) => {
    requests.push({ url, cache:opts.cache, owner:opts.headers["X-Ledger-Owner"] });
    return options.download?.() ?? Response.json(sample);
  });
  setLedgerOwner(7);
  globalThis.document = {};
  t.after(() => { setLedgerOwner(null); delete globalThis.document; });
  const controls = bindDeviceActions({
    host:f.host, find, current:() => owner === f.host.session(), importing:() => false,
    preview:async file => { previews.push(JSON.parse(await file.text())); return true; },
  });
  await Promise.resolve();
  t.after(controls.dispose);
  return { ...f, requests, find, previews };
}

test("设置页按能力逐项显示，准备与系统另存分两次点击，取消不自动降级", async t => {
  let cancelled = true;
  const { find, calls, requests, previews } = await settings(t,{
    caps:{ showReminder:false }, invoke:() => cancelled ? { ok:false, code:"CANCELLED" } : undefined,
  });
  assert.equal(find("device-reminder").hidden,true);
  assert.equal(find("device-backup").hidden,false);
  await find("prepare-backup").onclick(click);
  assert.deepEqual(requests,[{ url:"/api/export?format=json", cache:"no-store", owner:"7" }]);
  assert.equal(calls.length,0);
  assert.equal(find("save-backup").hidden,false);
  await find("save-backup").onclick(click);
  assert.deepEqual(calls,[["saveBackup",{ text:JSON.stringify(sample) }]]);
  assert.equal(find("save-backup").hidden,false);
  assert.match(find("device-result").textContent,/取消/);
  cancelled = false;
  await find("save-backup").onclick(click);
  assert.equal(find("save-backup").hidden,true);
  await find("open-backup").onclick(click);
  assert.deepEqual(previews,[sample]);
  assert.equal(requests.length,1);
  assert.equal(calls.length,3);
});

test("导出失败、超限或切换会话后，不能把准备好的内容发给系统", async t => {
  const { find, state, calls } = await settings(t,{ download:() => Response.json({
    ...sample, note:"账".repeat(1800000),
  }) });
  await find("prepare-backup").onclick(click);
  assert.match(find("device-result").textContent,/5 MiB/);
  assert.equal(find("save-backup").hidden,true);
  const delayed = Promise.withResolvers();
  globalThis.fetch = () => delayed.promise;
  const pending = find("prepare-backup").onclick(click);
  state.session = {};
  delayed.resolve(Response.json(sample));
  await pending;
  await find("save-backup").onclick(click);
  assert.equal(calls.length,0);
});
