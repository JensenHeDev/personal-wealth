import test from "node:test";
import assert from "node:assert/strict";
import { createNativeActionPolicy } from "../../public/js/native-action-policy.js";

const backup = { fundAccounts: [], creditAccounts: [] };
const text = JSON.stringify(backup);
const ok = (value = null) => ({ ok: true, value });
const fail = code => ({ ok: false, code });
const openWeb = { ...fail("UNSUPPORTED"), web: "file-input" };
const saveWeb = { ...fail("UNSUPPORTED"), web: "download" };

function fixture(options = {}) {
  const context = {
    runtime: "desktop", authenticated: true, session: {}, userActive: true, androidReady: true,
  };
  const caps = { onNativeAction: true, showReminder: true, openBackup: true, saveBackup: true };
  const calls = [], previews = [], actions = [], listeners = [], removed = [];
  const bridge = {
    getCapabilities: () => caps,
    invokeNative(...args) {
      calls.push(args);
      return Promise.resolve(ok(args[0] === "openBackup" ? text : null));
    },
    onNativeAction(listener) {
      listeners.push(listener);
      return () => removed.push(listener);
    },
  };
  const policy = createNativeActionPolicy({
    bridge, getContext: () => context,
    previewBackup: parsed => { previews.push(parsed); return true; },
    onAction: action => actions.push(action),
    onBack: () => { actions.push("back"); return true; },
    ...options,
  });
  return { context, caps, calls, previews, actions, listeners, removed, bridge, policy };
}

test("无桥、网页和逐项不支持只提示对应的网页入口，绝不主动调用", async () => {
  const absent = fixture({ bridge: undefined });
  assert.deepEqual(absent.policy.availability("openBackup"), openWeb);
  assert.deepEqual(await absent.policy.invoke("saveBackup"), saveWeb);
  assert.deepEqual(await absent.policy.invoke("showReminder"), fail("UNSUPPORTED"));
  absent.policy.subscribe()();

  const { context, policy, bridge, caps, calls, listeners } = fixture();
  context.runtime = "web";
  let reads = 0;
  bridge.getCapabilities = () => { reads++; return caps; };
  assert.deepEqual(await policy.invoke("openBackup"), openWeb);
  assert.deepEqual(policy.availability("saveBackup"), saveWeb);
  policy.subscribe()();
  assert.equal(reads, 0);

  context.runtime = "desktop";
  for (const key of Object.keys(caps)) caps[key] = false;
  assert.deepEqual(await policy.invoke("openBackup"), openWeb);
  assert.deepEqual(await policy.invoke("saveBackup", { text }), saveWeb);
  policy.subscribe()();
  caps.saveBackup = true;
  assert.deepEqual(policy.availability("saveBackup"), { ok: true });
  assert.deepEqual(policy.availability("openBackup"), openWeb);
  assert.equal(calls.length + listeners.length, 0);
});

test("未知命令无法访问桥或借用原型属性", async () => {
  const { policy, bridge } = fixture();
  let reads = 0;
  bridge.getCapabilities = () => { reads++; };
  for (const name of ["onNativeAction", "back", "restore", "toString", "__proto__", null, {}]) {
    assert.deepEqual(policy.availability(name), fail("UNSUPPORTED"));
    assert.deepEqual(await policy.invoke(name), fail("UNSUPPORTED"));
  }
  assert.equal(reads, 0);
});

test("运行环境、登录会话、Android 就绪与点击时用户激活逐次核对", async () => {
  const { policy, context, listeners, calls } = fixture();
  const valid = { ...context };
  for (const invalid of [{ runtime: undefined }, { runtime: "unknown" }, { authenticated: false },
    { authenticated: 1 }, { session: null }]) {
    Object.assign(context, valid, invalid);
    assert.deepEqual(await policy.invoke("openBackup"), fail("PERMISSION_DENIED"));
    policy.subscribe()();
  }
  Object.assign(context, valid, { runtime: "android", androidReady: false });
  assert.deepEqual(policy.availability("saveBackup"), fail("BUSY"));
  assert.deepEqual(await policy.invoke("showReminder"), fail("BUSY"));
  policy.subscribe()();
  assert.equal(listeners.length, 0);
  context.androidReady = true;
  context.userActive = false;
  assert.deepEqual(policy.availability("openBackup"), { ok: true });
  assert.deepEqual(await policy.invoke("openBackup"), fail("PERMISSION_DENIED"));
  assert.deepEqual(await policy.invoke("saveBackup", { text }), fail("PERMISSION_DENIED"));
  assert.deepEqual(await policy.invoke("showReminder"), fail("PERMISSION_DENIED"));
  assert.equal(calls.length, 0);
});

test("点击同一调用栈内启动，提醒与打开无第二参数，保存仅传 text 副本", async () => {
  const { context, policy, calls, previews } = fixture();
  context.runtime = "android";
  const pending = policy.invoke("openBackup");
  assert.deepEqual(calls, [["openBackup"]]);
  context.userActive = false;
  assert.deepEqual(await pending, ok("previewed"));
  assert.deepEqual(previews, [backup]);
  context.userActive = true;
  const payload = { text };
  const saving = policy.invoke("saveBackup", payload);
  assert.deepEqual(calls[1], ["saveBackup", { text }]);
  assert.notEqual(calls[1][1], payload);
  assert.deepEqual(await saving, ok());
  const reminding = policy.invoke("showReminder");
  assert.deepEqual(calls[2], ["showReminder"]);
  assert.deepEqual(await reminding, ok());
});

test("提醒不携带正文，拒绝多余参数与非法保存载荷", async () => {
  const { policy, calls } = fixture();
  for (const args of [
    ["showReminder", { body: "合成提醒" }], ["openBackup", undefined], ["saveBackup"],
    ["saveBackup", null], ["saveBackup", { text: 1 }], ["saveBackup", text],
    ["saveBackup", { text, extra: true }], ["saveBackup", { text }, {}],
    ["saveBackup", Object.create({ text })],
  ]) assert.deepEqual(await policy.invoke(...args), fail("INVALID_PAYLOAD"));
  assert.equal(calls.length, 0);
});

test("原生所有错误码原样保留，仅 UNSUPPORTED 可展示独立网页入口", async () => {
  const { policy, bridge, previews } = fixture();
  let attempts = 0;
  const codes = ["CANCELLED", "PERMISSION_DENIED", "BUSY", "INVALID_PAYLOAD", "INVALID_FILE",
    "TOO_LARGE", "FILE_EXISTS", "FAILED", "UNSUPPORTED"];
  for (const code of codes) {
    bridge.invokeNative = async () => { attempts++; return { ...fail(code), value: text }; };
    assert.deepEqual(await policy.invoke("openBackup"), code === "UNSUPPORTED" ? openWeb : fail(code));
    assert.deepEqual(await policy.invoke("saveBackup", { text }), code === "UNSUPPORTED" ? saveWeb : fail(code));
    assert.deepEqual(await policy.invoke("showReminder"), fail(code));
  }
  assert.equal(attempts, codes.length * 3);
  assert.equal(previews.length, 0);
});

test("能力、调用或回执异常统一失败，不重试、不泄露消息，锁可释放", async () => {
  const { bridge, policy, caps, calls } = fixture();
  const broken = () => { throw new Error("模拟异常"); };
  const missing = fixture({ getContext: broken });
  assert.deepEqual(await missing.policy.invoke("openBackup"), fail("FAILED"));
  bridge.getCapabilities = broken;
  assert.deepEqual(policy.availability("showReminder"), fail("FAILED"));
  bridge.getCapabilities = () => ({ showReminder: "yes" });
  assert.deepEqual(await policy.invoke("showReminder"), fail("FAILED"));
  assert.equal(calls.length, 0);
  bridge.getCapabilities = () => caps;
  const invoke = bridge.invokeNative;
  for (const bad of [undefined, broken, async () => broken(), async () => null, async () => ok(text),
    async () => ({ ok: 1 }), async () => fail("UNKNOWN")]) {
    bridge.invokeNative = bad;
    assert.deepEqual(await policy.invoke("showReminder"), fail("FAILED"));
  }
  bridge.invokeNative = invoke;
  assert.deepEqual(await policy.invoke("showReminder"), ok());
});

test("打开及保存均校验 JSON 和最低数组要求，损坏内容不到达预览或保存", async () => {
  const { policy, bridge, previews } = fixture();
  const calls = [];
  for (const invalid of ["", "[", "null", "[]", "{}", '{"fundAccounts":[]}',
    '{"fundAccounts":{},"creditAccounts":[]}', '{"fundAccounts":[],"creditAccounts":true}']) {
    bridge.invokeNative = async action => { calls.push(action); return ok(invalid); };
    assert.deepEqual(await policy.invoke("openBackup"), fail("INVALID_FILE"));
    assert.deepEqual(await policy.invoke("saveBackup", { text: invalid }), fail("INVALID_FILE"));
  }
  bridge.invokeNative = async () => ok(backup);
  assert.deepEqual(await policy.invoke("openBackup"), fail("INVALID_FILE"));
  assert.equal(previews.length, 0);
  assert.equal(calls.includes("saveBackup"), false);
});

test("5 MiB 按 UTF-8 字节限制，恰好达限可用，多一个字节即拒绝", async () => {
  const { policy, bridge } = fixture({ previewBackup: () => true });
  const bytes = 5 * 1024 * 1024;
  const base = JSON.stringify({ ...backup, note: "账" });
  const exact = base.padEnd(bytes - 2);
  const tooLarge = exact + " ";
  let opened = exact, saves = 0;
  bridge.invokeNative = async action => {
    if (action === "openBackup") return ok(opened);
    saves++;
    return ok();
  };
  assert.deepEqual(await policy.invoke("openBackup"), ok("previewed"));
  assert.deepEqual(await policy.invoke("saveBackup", { text: exact }), ok());
  opened = tooLarge;
  assert.deepEqual(await policy.invoke("openBackup"), fail("TOO_LARGE"));
  assert.deepEqual(await policy.invoke("saveBackup", { text: tooLarge }), fail("TOO_LARGE"));
  assert.equal(saves, 1);
});

test("预览必须显式完成，取消、抛错或缺少回调不会被当作已恢复", async () => {
  for (const [previewBackup, code] of [
    [undefined, "FAILED"], [() => false, "CANCELLED"], [async () => {}, "FAILED"],
    [async () => { throw new Error("模拟预检失败"); }, "FAILED"],
  ]) {
    const { policy, calls } = fixture({ previewBackup });
    assert.deepEqual(await policy.invoke("openBackup"), fail(code));
    assert.equal(calls.length, previewBackup ? 1 : 0);
  }
});

test("等待桥和预览期间并发操作返回 BUSY，不排队或重复发起", async () => {
  const file = Promise.withResolvers(), preview = Promise.withResolvers(), entered = Promise.withResolvers();
  const { policy, bridge } = fixture({ previewBackup: () => { entered.resolve(); return preview.promise; } });
  let attempts = 0;
  bridge.invokeNative = () => { attempts++; return file.promise; };
  const pending = policy.invoke("openBackup");
  assert.deepEqual(await policy.invoke("openBackup"), fail("BUSY"));
  assert.deepEqual(await policy.invoke("saveBackup", { text }), fail("BUSY"));
  file.resolve(ok(text));
  await entered.promise;
  assert.deepEqual(await policy.invoke("showReminder"), fail("BUSY"));
  preview.resolve(false);
  assert.deepEqual(await pending, fail("CANCELLED"));
  assert.equal(attempts, 1);
  assert.deepEqual(policy.availability("openBackup"), { ok: true });
});

test("返回前切换会话、退出或变更运行环境，旧内容不交预览", async () => {
  for (const changed of [{ session: {} }, { authenticated: false }, { runtime: "android" }]) {
    const { policy, context, previews } = fixture();
    const pending = policy.invoke("openBackup");
    Object.assign(context, changed);
    assert.deepEqual(await pending, fail("PERMISSION_DENIED"));
    assert.equal(previews.length, 0);
  }
  const { policy, context } = fixture({ previewBackup: () => { context.session = {}; return true; } });
  assert.deepEqual(await policy.invoke("openBackup"), fail("PERMISSION_DENIED"));
});

test("桥超时后迟到的内容不再交付，且不会自动切换路径", async () => {
  const { policy, bridge, previews } = fixture({ timeoutMs: 10 });
  const file = Promise.withResolvers();
  bridge.invokeNative = () => file.promise;
  assert.deepEqual(await policy.invoke("openBackup"), fail("FAILED"));
  file.resolve(ok(text));
  await Promise.resolve();
  assert.equal(previews.length, 0);
  assert.deepEqual(policy.availability("openBackup"), { ok: true });
});

test("桌面旧菜单仅由原入口消费，订阅只处理合法提醒点击", () => {
  const { policy, listeners, actions } = fixture();
  const stop = policy.subscribe();
  const [emit] = listeners;
  for (const payload of ["overview", "accounts", "expenses", "wool", "stockpile", "unknown"]) {
    assert.equal(emit({ action: "tab", payload }), false);
  }
  for (const action of ["quick-checkin", "open-settings", "toggle-mask", "save-snapshot", "back",
    "openBackup", "showReminder", "unknown"]) emit({ action, payload: "" });
  emit({ action: "reminder-click", payload: "extra" });
  emit({ action: "reminder-click", payload: "" });
  assert.deepEqual(actions, ["reminder-click"]);
  stop();
});

test("Android 仅分发允许的空载荷事件，back 当场返回严格布尔值", () => {
  const { policy, listeners, actions, context } = fixture();
  context.runtime = "android";
  policy.subscribe();
  const [emit] = listeners;
  for (const event of [null, {}, { action: "back" }, { action: "back", payload: 0 },
    { action: "tab", payload: "overview" }, { action: "save-snapshot", payload: "" },
    { action: "toggle-mask", payload: "" }, { action: "open-settings", payload: {} }]) {
    assert.equal(emit(event), false);
  }
  for (const action of ["quick-checkin", "open-settings", "reminder-click"]) {
    assert.equal(emit({ action, payload: "" }), false);
  }
  assert.equal(emit({ action: "back", payload: "" }), true);
  assert.deepEqual(actions, ["quick-checkin", "open-settings", "reminder-click", "back"]);
  for (const onBack of [undefined, () => 1, async () => true, () => { throw new Error(); },
    async () => { throw new Error(); }]) {
    const other = fixture({ onBack });
    other.context.runtime = "android";
    other.policy.subscribe();
    assert.equal(other.listeners[0]({ action: "back", payload: "" }), false);
  }
});

test("重复订阅和退订幂等，旧会话或已失效监听的迟到事件无效", () => {
  const { policy, listeners, removed, actions, context, caps } = fixture();
  const event = { action: "reminder-click", payload: "" };
  const stop = policy.subscribe();
  assert.equal(policy.subscribe(), stop);
  assert.equal(listeners.length, 1);
  context.authenticated = false;
  listeners[0](event);
  context.authenticated = true;
  context.session = {};
  listeners[0](event);
  const stopNew = policy.subscribe();
  stop();
  listeners[0](event);
  caps.onNativeAction = false;
  listeners[1](event);
  caps.onNativeAction = true;
  listeners[1](event);
  stopNew();
  stopNew();
  listeners[1](event);
  assert.deepEqual(actions, ["reminder-click"]);
  assert.deepEqual(removed, listeners);
});

test("订阅或取消函数异常后仍可重新注册，残留监听不会重放", () => {
  const { policy, bridge, listeners, actions } = fixture();
  bridge.onNativeAction = listener => {
    listeners.push(listener);
    if (listeners.length === 1) throw new Error();
    return () => { throw new Error(); };
  };
  policy.subscribe()();
  policy.subscribe()();
  policy.subscribe();
  for (const emit of listeners) emit({ action: "reminder-click", payload: "" });
  assert.deepEqual(actions, ["reminder-click"]);
});
