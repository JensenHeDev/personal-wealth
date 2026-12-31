import { isolatedChildEnv } from "../tests/isolated-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(join(tmpdir(), "ledger-android-"));
const javaFiles = ["MainActivity", "LedgerShell", "LedgerWindow", "LedgerPolicy", "LedgerDocuments", "LedgerActions"].map((n) => n + ".java");
const webFiles = ["index.html", "service.js", "android.js", "connect.js"];
const missing = [];
const env = isolatedChildEnv(work);
function present(file) {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0;
}
function run(program, args) {
  const result = spawnSync(program, args, { cwd: work, windowsHide: true, encoding: "utf8", env });
  assert.equal(result.status, 0, args[0] + " 检查失败\n" + result.stderr);
  return (result.stdout + result.stderr).trim();
}
function stage(source, name) {
  const target = join(work, name);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(here, source), target, constants.COPYFILE_EXCL);
}

try {
  // 只复制源码白名单。配置在无 APP_SERVER_URL 的子进程中加载，不导入本机配置。
  stage("capacitor.config.js", "capacitor.config.js");
  for (const name of webFiles) stage("www/" + name, "www/" + name);
  for (const name of javaFiles) stage("android-src/" + name, name);
  stage("check/LedgerPolicyTest.java", "LedgerPolicyTest.java");
  const html = readFileSync(join(work, "www/index.html"), "utf8");
  assert.deepEqual([...html.matchAll(/<script src="\.\/([^"]+)"/g)].map((m) => m[1]), webFiles.slice(1));
  for (const name of webFiles.slice(1)) run(process.execPath, ["--check", "www/" + name]);
  const config = JSON.parse(run(process.execPath, ["-e", "console.log(JSON.stringify(require('./capacitor.config.js')))"]));
  assert.equal(config.appId, "com.personalledger.app");
  assert.equal(config.webDir, "www");
  assert.deepEqual(config.server, { hostname: "ledger.localhost", androidScheme: "https", cleartext: false });
  assert.equal(config.android.webContentsDebuggingEnabled, false);
  assert.equal(config.android.allowMixedContent, false);
  assert.equal(config.plugins.LedgerShell.defaultUrl, "https://personal-wealth-liart.vercel.app");
  console.log("PASS 移动入口资源、脚本、隔离配置与临时目录");

  const home = process.env.JAVA_HOME;
  const tool = (name) => home ? join(home, "bin", name + (process.platform === "win32" ? ".exe" : "")) : name;
  const version = spawnSync(tool("javac"), ["-version"], { cwd: work, env, windowsHide: true, encoding: "utf8" });
  if (version.status === 0 && Number(/javac (\d+)/.exec(version.stdout + version.stderr)?.[1]) >= 21) {
    console.log("PASS", (version.stdout + version.stderr).trim());
    run(tool("javac"), ["-proc:none", "-encoding", "UTF-8", "-classpath", ".", "-d", ".", "LedgerPolicy.java", "LedgerPolicyTest.java"]);
    console.log(run(tool("java"), ["-Duser.home=" + work, "-Djava.io.tmpdir=" + work, "-cp", ".",
      "com.personalledger.app.LedgerPolicyTest", ...javaFiles]));
  } else {
    missing.push("JDK 21（请设置 JAVA_HOME）");
    console.log("SKIP Java 语法及 JVM 测试");
  }
  const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
  for (const name of ["@capacitor/core", "@capacitor/cli", "@capacitor/android"]) {
    const range = (name === "@capacitor/cli" ? pkg.devDependencies : pkg.dependencies)[name];
    assert.equal(range, "^7.2.0", name + " 的声明已变化，请复核工具链要求");
    const file = join(here, "node_modules", name, "package.json");
    const installed = present(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    const match = /^7\.(\d+)\.\d+$/.exec(installed?.version);
    if (installed?.name !== name || !match || Number(match[1]) < 2) missing.push(name + " " + range);
    else console.log("PASS", name, installed.version);
  }
  const project = ["app/build.gradle", "settings.gradle", "gradle/wrapper/gradle-wrapper.jar",
    "gradle/wrapper/gradle-wrapper.properties", process.platform === "win32" ? "gradlew.bat" : "gradlew"];
  if (!project.every((file) => present(join(here, "android", file)))) {
    missing.push("已生成的 Android 工程及其 Gradle wrapper");
  } else {
    const app = join(here, "android/app");
    const target = join(app, "src/main/java/com/personalledger/app");
    const strings = ["values", "values-zh"].every(locale => {
      const generated = join(app, "src/main/res", locale, "ledger.xml");
      return present(generated) && readFileSync(generated).equals(readFileSync(join(here, "android-src", locale, "ledger.xml")));
    });
    const synced = strings && javaFiles.every(file => present(join(target, file)) &&
      readFileSync(join(target, file)).equals(readFileSync(join(here, "android-src", file))));
    const gradle = readFileSync(join(app, "build.gradle"), "utf8");
    const manifest = join(app, "src/main/AndroidManifest.xml");
    if (!synced || !gradle.includes('versionName "' + pkg.version + '"') ||
        !gradle.includes("androidx.webkit:webkit:") || !present(manifest) ||
        !readFileSync(manifest, "utf8").includes("android.permission.POST_NOTIFICATIONS")) {
      missing.push("Android 原生源码、版本或清单未同步，请执行 npm --prefix mobile run sync");
    } else console.log("PASS Android 工程含匹配的原生源码、版本和清单");
  }
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
    (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android/Sdk"));
  if (!sdk || !present(join(sdk, "platforms/android-35/android.jar"))) missing.push("Android SDK 35");
  const tools = sdk && join(sdk, "build-tools");
  const required = process.platform === "win32" ? ["aapt2.exe", "d8.bat"] : ["aapt2", "d8"];
  const available = tools && existsSync(tools) && readdirSync(tools, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory() && required.every((file) => present(join(tools, entry.name, file))));
  if (!available?.length) missing.push("Android Build Tools（aapt2、d8）");
  else console.log("PASS Build Tools", available.map((entry) => entry.name).join(", "));
  for (const item of missing) console.log("GAP ", item);
  console.log("SKIP Android 编译、签名、安装与设备验证。本命令只执行源码及本机前置检查。");
  if (missing.length && process.argv.includes("--require-android")) process.exitCode = 2;
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
