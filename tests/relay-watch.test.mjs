import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { clearOrphanRelay, takeLock, lifecycle, mayRecover, checkScope, retryable } from "../scripts/relay-watch.mjs";

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "ledger-relay-fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("独立工作树可同时持锁，同一目录禁止双启动，错误分支和路径无法接管", t => {
  const a = temporary(t), b = temporary(t);
  const first = takeLock(a), second = takeLock(b);
  assert.throws(() => takeLock(a), { code: "EEXIST" });
  first();
  assert.equal(existsSync(join(b, "supervisor.pid")), true);
  second();
  const state = { project: "personal-wealth", stage: 0, window: 1 };
  const cfg = { ...state, stages: ["sample"], model: "gpt-6.3-astra", effort: "xhigh" };
  checkScope(state, cfg, "JensenHeDev/cownose", a, a);
  assert.throws(() => checkScope(state, cfg, "main", a, a));
  assert.throws(() => checkScope(state, cfg, "JensenHeDev/cownose", b, a));
});

test("中断后须在原窗口继续并完成，过期交接、异窗、压缩及不确定投递不放行", async t => {
  const file = join(temporary(t), "events.jsonl");
  const emit = (type, time) => appendFileSync(file, JSON.stringify({
    type: "event_msg", timestamp: new Date(time).toISOString(), payload: { type },
  }) + "\n");
  const state = { status: "working", chat: "fixture", updated: new Date(100).toISOString() };
  const recover = async (time = 200, same = true, result = "DONE") =>
    mayRecover(state, { id: "fixture" }, await lifecycle(file), time, same, result);
  emit("turn_aborted", 99);
  emit("task_complete", 220);
  assert.equal(await recover(), false);
  emit("task_started", 230);
  emit("task_complete", 300);
  emit("task_started", 310);
  assert.equal(await recover(), true);
  assert.equal(await recover(50), false);
  assert.equal(await recover(320), false);
  assert.equal(await recover(200, false), false);
  assert.equal(await recover(200, true, "CONTINUE"), false);
  appendFileSync(file, JSON.stringify({ type: "compacted" }) + "\n");
  assert.equal(await recover(), false);
  assert.ok(retryable("interrupted", "当前轮已中断"));
  assert.ok(retryable("interrupted", "Orca agent show 未确认成功"));
  assert.equal(retryable("starting", "Orca agent launch runtime_unavailable"), false);
  assert.equal(retryable("verifying", "验证失败"), false);
});

test("只能回收确认已退出的进程锁，活跃进程与格式异常的锁保持原样", t => {
  const dir = temporary(t);
  const child = spawnSync(process.execPath, ["-e", ""], { windowsHide: true });
  assert.equal(child.status, 0);
  const supervisor = join(dir, "supervisor.pid"), relay = join(dir, "running");
  writeFileSync(supervisor, String(child.pid));
  writeFileSync(relay, String(child.pid));
  assert.throws(() => clearOrphanRelay(dir), /拒绝接管/);
  const release = takeLock(dir);
  clearOrphanRelay(dir);
  assert.equal(existsSync(relay), false);
  for (const value of [String(process.pid), "", "not-a-pid", "-1", "9999999999"]) {
    writeFileSync(relay, value);
    assert.throws(() => clearOrphanRelay(dir), /拒绝接管/);
    assert.equal(readFileSync(relay, "utf8"), value);
  }
  release();
  writeFileSync(supervisor, "invalid");
  assert.throws(() => takeLock(dir), { code: "EEXIST" });
});

test("带错误的结束事件不能作为已完成窗口复验", async t => {
  const file = join(temporary(t), "events.jsonl");
  writeFileSync(file, JSON.stringify({
    type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "task_complete", error: { message: "sample" } },
  }) + "\n");
  assert.deepEqual(await lifecycle(file), { completed: 0, interrupted: false, failed: true });
});
