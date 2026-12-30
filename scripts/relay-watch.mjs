// cownose-only supervisor. The installed CLI still owns bind/check, every
// independent verification, all stage counters and every Orca launch.
import { createReadStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
function locateRelay() {
  if (process.env.CODEX_RELAY_CLI) return resolve(process.env.CODEX_RELAY_CLI);
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (dir && existsSync(join(dir, "codex-relay.cmd")) && existsSync(join(dir, "relay.mjs"))) {
      return resolve(dir, "relay.mjs");
    }
  }
}
const read = path => JSON.parse(readFileSync(path, "utf8"));
const log = line => console.log(new Date().toISOString(), line);

// Only ESRCH confirms a dead owner. Malformed files, access errors and reused
// PIDs are not evidence that a lock is stale.
function deadOwner(path) {
  const owner = readFileSync(path, "utf8").trim();
  if (!/^[1-9]\d{0,9}$/.test(owner) || Number(owner) > 2147483647) return false;
  try { process.kill(Number(owner), 0); }
  catch (error) { return error.code === "ESRCH"; }
  return false;
}

export function takeLock(dir) {
  const path = join(dir, "supervisor.pid");
  const pid = String(process.pid);
  const claim = () => writeFileSync(path, pid, { flag: "wx" });
  try { claim(); }
  catch (error) {
    if (error.code !== "EEXIST" || !deadOwner(path)) throw error;
    const guard = join(dir, "supervisor.reclaim");
    writeFileSync(guard, pid, { flag: "wx" });
    try {
      if (!deadOwner(path)) throw error;
      rmSync(path);
      claim();
    } finally { rmSync(guard); }
  }
  return () => {
    if (existsSync(path) && readFileSync(path, "utf8") === pid) rmSync(path);
  };
}

export function clearOrphanRelay(dir) {
  const path = join(dir, "running");
  if (!existsSync(path)) return;
  if (readFileSync(join(dir, "supervisor.pid"), "utf8") !== String(process.pid) || !deadOwner(path)) {
    throw Error("原接力仍持有运行锁或无法确认进程已退出，拒绝接管");
  }
  rmSync(path);
  log("已回收退出进程的运行锁");
}

// Inspect only lifecycle events for the bound window. Never copy prompts,
// output, IDs or environment values to the supervisor log.
export async function lifecycle(file, start = 0) {
  let completed = 0, interrupted = false, failed = false;
  const lines = createInterface({ input: createReadStream(file, { start }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { return { pending: true }; }
    if (["compacted", "context_compacted"].includes(event.type)) failed = true;
    if (event.type !== "event_msg") continue;
    const type = event.payload?.type;
    if (type === "error") failed = true;
    if (type === "turn_aborted") { interrupted = true; completed = 0; }
    if (type === "task_started") interrupted = false;
    if (type === "task_complete" && !interrupted) {
      if (event.payload.error != null) { failed = true; completed = 0; }
      else completed = Date.parse(event.timestamp);
    }
  }
  return { completed, interrupted, failed };
}

export function checkScope(state, cfg, branch, top, expected) {
  if (branch !== "JensenHeDev/cownose" || resolve(top) !== resolve(expected) ||
      state.project !== "personal-wealth" || cfg.project !== state.project ||
      cfg.model !== "gpt-6.3-astra" || cfg.effort !== "xhigh" ||
      !Number.isInteger(state.stage) || !cfg.stages[state.stage] || !Number.isInteger(state.window)) {
    throw Error("工作树、项目、阶段或模型不匹配，拒绝接管");
  }
}

export function mayRecover(state, binding, history, modified, sameSession, result) {
  return sameSession && state.chat === binding.id && ["working", "interrupted"].includes(state.status) &&
    result === "DONE" && !history.failed && !history.interrupted && !history.pending &&
    modified > Date.parse(state.updated) && history.completed >= modified;
}

export function retryable(status, error) {
  // A lost launch response might mean the worker already exists. Never replay it.
  return ["interrupted", "working", "binding"].includes(status) &&
    !/launch|发生压缩|验证失败|窗口不一致/.test(error) &&
    /当前轮已中断|被取消|Orca agent show|runtime_unavailable|EBUSY|EAGAIN/.test(error);
}

function runRelay(cli) {
  return new Promise((done, reject) => {
    const proc = spawn(process.execPath, [cli, "resume", "--respect-pause"], {
      cwd: root, stdio: ["ignore", "inherit", "pipe"], windowsHide: true,
    });
    let error = "";
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", chunk => { error = (error + chunk).slice(-4096); });
    proc.once("error", reject);
    proc.once("close", code => done({ code, error }));
  });
}

async function supervise() {
  const dir = join(root, ".codex-relay");
  const path = join(dir, "state.json");
  const paused = () => existsSync(join(dir, "pause"));
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).stdout?.trim();
  const scope = (beforeLock = false) => {
    const state = read(path);
    const cfg = read(join(root, "relay.config.json"));
    checkScope(state, cfg, git("branch", "--show-current"), git("rev-parse", "--show-toplevel"), root);
    if (!beforeLock && existsSync(join(dir, "running"))) throw Error("原接力仍持有运行锁，拒绝启动第二份");
    return { state, cfg };
  };
  if (resolve(process.cwd()) !== resolve(root)) throw Error("请在本工作树根目录操作");
  scope(true);
  const cli = locateRelay();
  if (!cli || !existsSync(cli)) throw Error("请将 CODEX_RELAY_CLI 设为本机 codex-relay 的 relay.mjs 路径");
  const unlock = takeLock(dir);
  try {
    const { rollout, handoff } = await import(new URL("session.mjs", pathToFileURL(cli)));
    const events = b => lifecycle(rollout(b.thread), b.start);
    const binding = s => read(join(dir, `bind-${s.window}.json`));
    if (paused()) return log("已暂停，保留暂停标记");
    clearOrphanRelay(dir);
    if (process.argv[2] === "--recover-completed") {
      // This option is only for the original window explicitly restoring a
      // previously finished turn. Normal resume always waits for Orca done.
      const { state, cfg } = scope();
      const b = binding(state);
      const same = b.thread === process.env.CODEX_THREAD_ID &&
        b.id === process.env.ORCA_AGENT_SESSION_ID?.replace(/^orca_session_id:/, "");
      if (!same) throw Error("必须在原绑定会话内恢复");
      const history = await events(b);
      const file = join(root, "HANDOFF.md");
      const text = readFileSync(file, "utf8");
      const result = handoff(text, state.stage, cfg.stages.length);
      const { mtimeMs } = statSync(file);
      if (text.split(/\r?\n/)[0] !== `# ${cfg.project} ${state.stage + 1}/${cfg.stages.length} DONE` ||
          !mayRecover(state, b, history, mtimeMs, same, result) ||
          JSON.stringify(scope().state) !== JSON.stringify(state) || paused()) {
        throw Error("未确认中断后已有完整交接，拒绝直接复验");
      }
      const temp = path + ".recover-" + process.pid;
      writeFileSync(temp, JSON.stringify({ ...state, status: "verifying", updated: new Date().toISOString() }, null, 2) + "\n", { flag: "wx" });
      renameSync(temp, path);
      log("已核对原窗口完成事件和交接，交回全局程序独立复验");
    }
    let failures = 0;
    while (!paused()) {
      const { state } = scope();
      if (!["interrupted", "working", "binding", "verifying", "retrying"].includes(state.status)) {
        throw Error("当前状态不宜自动重试，请核对接力状态");
      }
      const { code, error } = await runRelay(cli);
      if (code === 0 || paused()) return log("全局接力已结束或暂停");
      const current = scope().state;
      if (!retryable(current.status, error)) {
        log("全局接力退出，未重派。请检查独立验证、窗口及状态。");
        process.exitCode = 1;
        return;
      }
      if (current.window !== state.window) failures = 0;
      const b = binding(current);
      if (b.id !== current.chat) throw Error("绑定已变化，停止恢复");
      log("监听中断，等待同一窗口继续，不新开窗口");
      let waited = false;
      while (!paused()) {
        const h = await events(b);
        if (h.failed) throw Error("会话错误或发生压缩，停止自动恢复");
        if (!h.interrupted && !h.pending) break;
        waited = true;
        await sleep(10000);
      }
      if (waited) failures = 0;
      if (++failures > 5) throw Error("监听连续恢复失败，停止自动重试");
      await sleep(2000 * failures);
      if (JSON.stringify(scope().state) !== JSON.stringify(current)) throw Error("接力已由其他进程接管");
    }
  } finally {
    unlock();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  supervise().catch(error => {
    console.error("接力保护停止", error.code || error.message);
    process.exitCode = 1;
  });
}
