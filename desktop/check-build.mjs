// 默认只读。仅 --offline-build 会在全新临时副本中调用本地 builder。
import "../tests/isolated-env.mjs";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const json = (name) => JSON.parse(readFileSync(file(name), "utf8"));
const manifest = json("package.json");
const lock = json("package-lock.json");
const { build } = manifest;

function required(name) {
  const stat = statSync(file(name), { throwIfNoEntry: false });
  assert.ok(stat?.isFile() && stat.size > 0, "缺少本地文件 " + name);
}

const [major, minor] = process.versions.node.split(".").map(Number);
assert.ok(major > 22 || (major === 22 && minor >= 5), "需要 Node.js 22.5+");
assert.equal(manifest.main, "main.mjs");
assert.equal(manifest.version, lock.packages[""].version, "桌面版本与锁文件不一致");
for (const dep of ["electron", "electron-builder"]) {
  required("node_modules/" + dep + "/package.json");
  const installed = json("node_modules/" + dep + "/package.json");
  assert.equal(installed.version, lock.packages["node_modules/" + dep].version, dep + " 与锁文件不一致");
  assert.equal(manifest.devDependencies[dep], lock.packages[""].devDependencies[dep]);
  required("node_modules/" + dep + "/cli.js");
  console.log("PASS ", dep, installed.version);
}
required("node_modules/electron/dist/electron.exe");
assert.equal(readFileSync(file("node_modules/electron/path.txt"), "utf8").trim(), "electron.exe");
assert.equal(readFileSync(file("node_modules/electron/dist/version"), "utf8").trim(),
  lock.packages["node_modules/electron"].version, "Electron 运行时版本与锁文件不一致");
const entries = ["main.mjs", "native.mjs", "loopback.mjs", "backup.mjs", "preload.cjs", "connect.html"];
for (const name of entries) {
  assert.ok(build.files.includes(name), "打包清单缺失 " + name);
  required(name);
  if (name.endsWith("js")) {
    const check = spawnSync(process.execPath, ["--check", file(name)], { stdio: "inherit" });
    assert.equal(check.status, 0, name + " 语法错误");
  }
}
assert.ok(build.files.includes("assets/**/*"));
assert.equal(build.win.icon, "assets/icon.ico");
required("assets/icon.ico");
required("assets/icon.png");
for (const target of ["nsis", "portable"]) {
  assert.ok(build.win.target.some((item) => item.target === target && item.arch.includes("x64")));
}
const server = readdirSync(file("../server/")).filter(name => name.endsWith(".mjs")).sort();
for (const name of ["index.mjs", "db.mjs", "money.mjs", "routes.mjs", "env.mjs", "summary.mjs", "auth.mjs", "market.mjs", "migrations.mjs", "restore.mjs"]) {
  assert.ok(server.includes(name), "缺少服务模块 " + name);
}
const web = ["index.html", "sw.js", "NOTICE.txt", "js/local-entry-parser.js", "js/platform/native.js",
  "js/components/vue-LICENSE.txt", "vendor/sheetjs/LICENSE", "vendor/sheetjs/README.md"];
for (const [dir, names] of [["server", server], ["public", [...web, "styles.css", "js/app.js", "manifest.webmanifest"]]]) {
  assert.ok(build.extraResources.some(({ from, to, filter }) =>
    from === "../" + dir && to === dir && filter.includes("**/*")), "缺少资源目录 " + dir);
  for (const name of names) required("../" + dir + "/" + name);
}
console.log("PASS  Windows x64 本地构建前置检查");
if (process.argv.includes("--offline-build")) {
  required("node_modules/@electron/asar/package.json");
  assert.equal(json("node_modules/@electron/asar/package.json").version, lock.packages["node_modules/@electron/asar"].version);
  const { checkOfflineBuild } = await import("./check-offline.mjs");
  checkOfflineBuild(manifest, entries, server, web);
} else {
  console.log("SKIP 未请求临时目录构建");
}
