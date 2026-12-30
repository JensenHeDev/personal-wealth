import test from "node:test";
import assert from "node:assert/strict";
import {
  createDraftScope, decideDraftReplay, mergeDraftResult,
} from "../../public/js/offline-draft-policy.js";

const live = Object.freeze({
  serviceUrl: "https://ledger.example/one", userId: 11, authenticated: true, online: true,
  today: "2028-02-29", revisions: Object.freeze({ "fund:7": 0, "fund:8": 3, "plan:sample-1": 1 }),
});
const otherUser = { ...live, userId: 12 };
const otherService = { ...live, serviceUrl: "https://ledger.example/two" };
const draft = Object.freeze({
  scope: createDraftScope(live), requestId: "sample-request-1", editVersion: 1,
  state: "pending", attempt: 0, mode: "account", posted_on: live.today, amount_cents: 1234,
  revisions: Object.freeze({ "fund:7": 0, "fund:8": 3 }), note: "模拟转账",
});
const http = (status, data) => ({ kind: "http", status, data });
const success = http(200, { ok: true, transaction_id: draft.requestId });
const wait = reason => ({ action: "wait", reason });
const keep = state => ({ action: "keep", patch: { state } });
const ignore = { action: "ignore" };

function dispatch(row = draft, context = live) {
  const decision = decideDraftReplay(row, context);
  assert.equal(decision.action, "send");
  return {
    row: Object.freeze({ ...row, ...decision.patch }),
    ticket: Object.freeze(decision.ticket),
  };
}

test("服务按 HTTP(S) 基址和用户数字 ID 分区，保留路径大小写、内部斜线和非默认端口", () => {
  const scope = serviceUrl => createDraftScope({ ...live, serviceUrl });
  assert.ok(draft.scope);
  assert.equal(scope(" HTTPS://LEDGER.EXAMPLE:443/one/// "), draft.scope);
  assert.equal(scope("http://ledger.example"), scope("http://ledger.example:80/"));
  for (const url of ["https://ledger.example/One", "https://ledger.example/one/child",
    "https://ledger.example:8443/one", "http://ledger.example/one", "https://other.example/one"]) {
    assert.notEqual(scope(url), draft.scope);
  }
  assert.notEqual(scope("https://ledger.example/a//b"), scope("https://ledger.example/a/b"));
  assert.notEqual(scope("https://ledger.example/a%2Fb"), scope("https://ledger.example/a/b"));
  assert.notEqual(createDraftScope(otherService), draft.scope);
  assert.notEqual(createDraftScope(otherUser), draft.scope);
});

test("无效基址、用户和空作用域不产生可共用的队列", () => {
  for (const serviceUrl of [undefined, {}, "", "/one", "file:///one", "https:///one", "https://[",
    "https://sample@ledger.example/one", "https://ledger.example/one?a", "https://ledger.example/one#b",
    "https://ledger.example/a\\b", "https://ledger.example/a\nb"]) {
    assert.equal(createDraftScope({ ...live, serviceUrl }), null);
  }
  for (const userId of [undefined, null, "", "11", 0, -1, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
    const context = { ...live, userId };
    assert.equal(createDraftScope(context), null);
    assert.deepEqual(decideDraftReplay({ ...draft, scope: null }, context), { action: "hide", reason: "scope" });
  }
  assert.equal(createDraftScope(null), null);
  assert.deepEqual(decideDraftReplay(null, null), { action: "hide", reason: "auth" });
});

test("混合队列只允许当前服务和用户展示、发送；隐藏分支不带草稿、请求或状态", () => {
  const queue = [draft, ...[otherUser, otherService].map(context => ({
    ...draft, scope: createDraftScope(context), state: "conflict", note: "不可见样本",
  }))];
  const before = structuredClone(queue);
  const decisions = queue.map(row => decideDraftReplay(row, live));
  assert.deepEqual(decisions.slice(1), Array(2).fill({ action: "hide", reason: "scope" }));
  assert.deepEqual(decisions[0], {
    action: "send", patch: { state: "sending", attempt: 1, sentEditVersion: 1 },
    ticket: { scope: draft.scope, requestId: draft.requestId, editVersion: 1, attempt: 1 },
  });
  assert.deepEqual(queue, before);
  for (const row of queue) {
    assert.deepEqual(decideDraftReplay(row, { ...live, authenticated: false }), { action: "hide", reason: "auth" });
  }
});

test("离线或连通性未知时只保留；身份未经确认时隐藏", () => {
  for (const value of [false, undefined, 1, "true"]) {
    assert.deepEqual(decideDraftReplay(draft, { ...live, online: value }), wait("offline"));
    assert.deepEqual(decideDraftReplay(draft, { ...live, authenticated: value }), { action: "hide", reason: "auth" });
  }
});

test("拒绝坏编号、非法计数、非整数分、非法日期和未知状态", () => {
  for (const change of [
    { requestId: "bad" }, { requestId: "sample request" }, { requestId: null },
    { editVersion: -1 }, { editVersion: "1" }, { attempt: Number.MAX_SAFE_INTEGER }, { attempt: 0.5 },
    { amount_cents: 0 }, { amount_cents: 1.1 }, { amount_cents: "1234" }, { amount_cents: 2 ** 53 },
    { posted_on: "2027-02-29" }, { posted_on: "2028-02-29T00:00:00Z" }, { mode: "other" },
    { state: "other" }, { revisions: [] }, { revisions: {} }, { revisions: { "fund:7": -1 } },
  ]) {
    assert.deepEqual(decideDraftReplay({ ...draft, ...change }, live), wait("invalid"));
  }
});

test("按传入的账本日判断跨日，历史仅统计可重放，余额与结算不自动改日", () => {
  const tomorrow = { ...live, today: "2028-03-01" };
  assert.deepEqual(decideDraftReplay(draft, tomorrow), wait("date"));
  assert.deepEqual(decideDraftReplay({ ...draft, mode: "counted" }, tomorrow), wait("date"));
  assert.deepEqual(decideDraftReplay(draft, { ...live, today: undefined }), wait("unverified"));
  const stats = { ...draft, mode: "stats", revisions: {} };
  assert.equal(dispatch(stats, tomorrow).row.posted_on, live.today);
  assert.deepEqual(decideDraftReplay(stats, { ...live, today: "2028-02-28" }), wait("date"));
});

test("多对象逐项核对写入版本，区分零版本、缺失、无效和冲突", () => {
  for (const revisions of [null, {}, { "fund:8": 3 }, { "fund:7": "0", "fund:8": 3 },
    Object.create(live.revisions)]) {
    assert.deepEqual(decideDraftReplay(draft, { ...live, revisions }), wait("unverified"));
  }
  for (const revisions of [{ "fund:7": 1, "fund:8": 3 }, { "fund:7": 0, "fund:8": 2 }]) {
    assert.deepEqual(decideDraftReplay(draft, { ...live, revisions }), wait("conflict"));
  }
  assert.equal(dispatch().row.revisions["fund:7"], 0);
});

test("普通和幂等成功均只移除当前在途项一次，重复回调不再生效", () => {
  const { row, ticket } = dispatch();
  assert.deepEqual(decideDraftReplay(row, live), wait("sending"));
  for (const deduplicated of [true, false]) {
    const result = http(200, { ...success.data, deduplicated });
    assert.deepEqual(mergeDraftResult(row, live, ticket, result), { action: "remove", deduplicated });
    assert.deepEqual(mergeDraftResult(undefined, live, ticket, result), ignore);
  }
  assert.deepEqual(mergeDraftResult(row, { ...live, online: false }, ticket, success),
    { action: "remove", deduplicated: false });
  const payment = dispatch({ ...draft, mode: "counted", revisions: { "plan:sample-1": 1 } });
  assert.deepEqual(mergeDraftResult(payment.row, live, payment.ticket, http(200, { ok: true, deduplicated: true })),
    { action: "remove", deduplicated: true });
});

test("登录失效、写冲突与校验错误均留草稿，不能循环发送", () => {
  const { row, ticket } = dispatch();
  for (const [status, state] of [[401, "auth"], [403, "auth"], [409, "conflict"], [412, "conflict"], [422, "failed"]]) {
    const change = mergeDraftResult(row, live, ticket, http(status, { ok: true, deduplicated: true }));
    assert.deepEqual(change, keep(state));
    const saved = { ...row, ...change.patch };
    assert.equal(saved.note, draft.note);
    assert.deepEqual(decideDraftReplay(saved, live), state === "auth" ? { action: "hide", reason: "auth" } : wait(state));
    assert.deepEqual(mergeDraftResult(saved, live, ticket, success), ignore);
  }
});

test("超时后重试复用业务编号，尝试次数递增，前次迟到的成功和错误均忽略", () => {
  const first = dispatch();
  const change = mergeDraftResult(first.row, live, first.ticket, { kind: "timeout" });
  assert.deepEqual(change, keep("retry"));
  const saved = { ...first.row, ...change.patch };
  assert.deepEqual(mergeDraftResult(saved, live, first.ticket, success), ignore);
  const second = dispatch(saved);
  assert.deepEqual(second.ticket, { ...first.ticket, attempt: 2 });
  for (const result of [success, http(401), http(409), { kind: "timeout" }]) {
    assert.deepEqual(mergeDraftResult(second.row, live, first.ticket, result), ignore);
  }
  const receipt = http(200, { ...success.data, deduplicated: true });
  assert.deepEqual(mergeDraftResult(second.row, live, second.ticket, receipt), { action: "remove", deduplicated: true });
});

test("临时失败允许稍后重试，重试前仍须核对作用域与最新版本", () => {
  const { row, ticket } = dispatch();
  for (const failure of [{ kind: "network" }, http(408), http(429), http(500), http(503)]) {
    const change = mergeDraftResult(row, live, ticket, failure);
    assert.deepEqual(change, keep("retry"));
    const retry = { ...row, ...change.patch };
    assert.deepEqual(decideDraftReplay(retry, otherUser), { action: "hide", reason: "scope" });
    assert.deepEqual(decideDraftReplay(retry, { ...live, revisions: { "fund:7": 1 } }), wait("conflict"));
  }
});

test("切换用户、服务或退出后返回的响应不暴露也不更改原草稿", () => {
  const { row, ticket } = dispatch();
  for (const context of [otherUser, otherService, { ...live, authenticated: false }, null]) {
    assert.deepEqual(mergeDraftResult(row, context, ticket, success), ignore);
    assert.deepEqual(mergeDraftResult(row, context, ticket, http(409)), ignore);
  }
  for (const other of [otherUser, otherService]) {
    assert.deepEqual(mergeDraftResult({ ...row, scope: createDraftScope(other) }, other, ticket, success), ignore);
  }
});

test("新编辑、缺失票据或不匹配的编号不能被旧响应删除或退回", () => {
  const { row, ticket } = dispatch();
  const edited = { ...row, editVersion: row.editVersion + 1, amount_cents: 1500 };
  for (const result of [success, http(409), { kind: "timeout" }]) {
    assert.deepEqual(mergeDraftResult(edited, live, ticket, result), ignore);
    assert.deepEqual(mergeDraftResult({ ...row, requestId: "sample-request-2" }, live, ticket, result), ignore);
    assert.deepEqual(mergeDraftResult(row, live, null, result), ignore);
    assert.deepEqual(mergeDraftResult(draft, live, ticket, result), ignore);
  }
  assert.equal(edited.amount_cents, 1500);
});

test("一次发送后再编辑，原请求结果未核实前不使用旧编号重发新内容", () => {
  const { row, ticket } = dispatch();
  const { patch } = mergeDraftResult(row, live, ticket, { kind: "timeout" });
  const edited = { ...row, ...patch, editVersion: 2, note: "修改后的样本" };
  assert.deepEqual(decideDraftReplay(edited, live), wait("edited"));
  assert.deepEqual(decideDraftReplay({ ...edited, state: "pending" }, live), wait("edited"));
  assert.deepEqual(decideDraftReplay({ ...row, editVersion: 2 }, live), wait("edited"));
  assert.deepEqual(mergeDraftResult(edited, live, ticket, success), ignore);
});

test("缺少明确确认、回执矛盾或格式未知时等待核实，不自动删除或发送", () => {
  const { row, ticket } = dispatch();
  for (const result of [
    null, undefined, {}, { ok: true }, { kind: "unexpected", status: 200, data: success.data },
    http("200", success.data), http(202, success.data), http(204), http(302), http(200), http(200, {}),
    http(200, { deduplicated: true }), http(200, { ok: false }), http(200, { ok: "true" }),
    http(200, Object.create({ ok: true })),
    http(200, { ok: true, error: "模拟错误" }), http(200, { ok: true, deduplicated: 1 }),
    http(200, { ok: true, transaction_id: "sample-request-2" }), http(200, { ok: true, payment_id: null }),
  ]) {
    const change = mergeDraftResult(row, live, ticket, result);
    assert.deepEqual(change, keep("unknown"));
    assert.deepEqual(decideDraftReplay({ ...row, ...change.patch }, live), wait("unknown"));
  }
});
