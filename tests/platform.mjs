import { isolatedChildEnv } from "./isolated-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  "offline-build": { type: "boolean" },
  "require-android": { type: "boolean" },
} });
const root = fileURLToPath(new URL("../", import.meta.url));
const json = (name) => JSON.parse(readFileSync(join(root, name), "utf8"));
const manifest = json("package.json");
const lock = json("package-lock.json");
const [major, minor] = process.versions.node.split(".").map(Number);
assert.ok(major > 22 || (major === 22 && minor >= 5), "需要 Node.js 22.5+");
assert.ok(process.getBuiltinModule("node:sqlite")?.DatabaseSync, "当前 Node.js 必须支持 node:sqlite");
console.log("Node.js", process.versions.node, "SQLite", process.versions.sqlite);
console.log("应用版本", manifest.version, "桌面", json("desktop/package.json").version,
  "移动", json("mobile/package.json").version);
if (manifest.version !== lock.version || manifest.version !== lock.packages[""].version) {
  console.warn("WARN 根锁文件版本待核对，顶层", lock.version, "根包", lock.packages[""].version);
}
// 只核对清单，不加载云端驱动。离线内存测试无需这些可选后端。
for (const name of ["@libsql/client", "@neondatabase/serverless"]) {
  const path = "node_modules/" + name;
  const installed = existsSync(join(root, path, "package.json")) && json(path + "/package.json").version;
  const locked = lock.packages[path]?.version;
  const matches = installed && installed === locked && manifest.dependencies[name] === lock.packages[""].dependencies[name];
  console.log(matches ? "INFO" : "WARN", name, installed || "未安装", "锁定", locked, "仅核对版本");
}

const work = mkdtempSync(join(tmpdir(), "ledger-platform-"));
try {
  const env = isolatedChildEnv(work);
  function run(args, options = {}) {
    const result = spawnSync(process.execPath, args, {
      cwd: root, stdio: "inherit", windowsHide: true, env: options.env ?? env,
    });
    if (result.error) throw result.error;
    if (result.status === 2 && options.android) return 2;
    assert.equal(result.status, 0, "检查失败 node " + args.join(" "));
    return 0;
  }

  // 与两个既有 npm 入口共用用例和启动器，不递归启动 npm 或读取用户 npm 配置。
  console.log("\n[1/5] Node 基线与平台用例");
  run(["--no-warnings", "--test", "tests/*.test.mjs"]);
  console.log("\n[2/5] 平台入口语法");
  for (const file of [
    "desktop/main.mjs", "desktop/preload.cjs", "mobile/capacitor.config.js",
    "public/sw.js", "public/js/local-entry-parser.js", "public/js/platform/native.js",
  ]) run(["--check", file]);

  console.log("\n[3/5] Windows 依赖与资源");
  run(["desktop/check-build.mjs", ...(values["offline-build"] ? ["--offline-build"] : [])]);
  console.log("\n[4/5] 临时用户目录、隐藏 Electron 与断网回退");
  run(["desktop/run-ui-test.mjs"]);

  console.log("\n[5/5] 移动入口、JVM 策略与 Android 前置条件");
  const mobile = { ...env };
  if (process.env.JAVA_HOME) mobile.JAVA_HOME = process.env.JAVA_HOME;
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
    (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android", "Sdk"));
  if (sdk) mobile.ANDROID_HOME = sdk;
  // 只有移动检查明确定义了 2 为缺少工具链，其他检查的非零退出均为失败。
  const gap = run(["mobile/check-build.mjs", "--require-android"], { env: mobile, android: true });
  if (gap) {
    console.warn("GAP  Android 前置条件不齐，见上方清单");
    if (values["require-android"]) process.exitCode = 2;
  }
  if (!process.exitCode) console.log("PASS main 隔离回归。未验证安装包、Android 编译或真机。");
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
