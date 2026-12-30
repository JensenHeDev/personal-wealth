import { isolatedChildEnv } from "../tests/isolated-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import asar from "@electron/asar";
import { paths, expectedRevision, revision } from "../tests/pwa-assets.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// 只复制前置检查和静态清单中的文件。builder 的通配符仅对临时副本生效。
export function checkOfflineBuild(manifest, entries, server, web) {
  assert.equal(expectedRevision, revision, "请先核对 PWA 静态版本");
  const { build, name, productName, version, main, type, description } = manifest;
  assert.deepEqual([...build.files].sort(), [...entries, "assets/**/*"].sort());
  assert.deepEqual(build.extraResources, ["server", "public"].map((to) => ({ from: "../" + to, to, filter: ["**/*"] })));
  const electronDist = join(here, "node_modules/electron/dist");
  const electronVersion = readFileSync(join(electronDist, "version"), "utf8").trim();
  // builder 遇到同名压缩包会改走下载缓存流程，只允许已解压的本地运行时。
  assert.ok(!existsSync(join(electronDist, "electron-v" + electronVersion + "-win32-x64.zip")));
  const appFiles = [...entries, "assets/icon.ico", "assets/icon.png"];
  const resources = [
    ...server.map((file) => "server/" + file),
    ...new Set([...web.map((file) => "public/" + file), ...paths.map((path) => "public" + path)]),
  ];
  const work = mkdtempSync(join(tmpdir(), "ledger-win-"));
  try {
    const project = join(work, "desktop");
    for (const file of [...appFiles.map((name) => "desktop/" + name), ...resources]) {
      const dest = join(work, file);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(here, "..", file), dest, constants.COPYFILE_EXCL);
    }
    // 不带安装脚本、证书、发布目标或自定义钩子。保留真实的入口与资源规则。
    writeFileSync(join(project, "package.json"), JSON.stringify({
      name, productName, version, main, type, description,
      build: {
        appId: build.appId, files: build.files, extraResources: build.extraResources,
        electronDist, electronVersion, npmRebuild: false, publish: null,
        win: { target: "dir", signAndEditExecutable: false },
      },
    }));
    const result = spawnSync(process.execPath, [
      join(here, "node_modules/electron-builder/cli.js"), "--win", "dir", "--x64", "--publish", "never",
    ], {
      cwd: project, windowsHide: true, encoding: "utf8", timeout: 120000,
      env: { ...isolatedChildEnv(work), CI: "true", CSC_IDENTITY_AUTO_DISCOVERY: "false",
        ELECTRON_BUILDER_CACHE: join(work, "cache") },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, "离线目录构建失败\n" + result.stdout + result.stderr);

    const out = join(project, "dist/win-unpacked");
    assert.ok(existsSync(join(out, productName + ".exe")), "缺少主程序");
    const archive = join(out, "resources/app.asar");
    const packaged = JSON.parse(asar.extractFile(archive, "package.json"));
    assert.equal(packaged.main, main);
    assert.equal(packaged.version, version);
    for (const file of appFiles) {
      assert.ok(asar.extractFile(archive, join(file)).equals(readFileSync(join(here, file))), file);
    }
    for (const file of resources) {
      assert.ok(readFileSync(join(out, "resources", file)).equals(readFileSync(join(here, "..", file))), file);
    }
    console.log("PASS  Windows x64 临时目录构建，ASAR 入口、版本和", appFiles.length,
      "个文件，另核对", resources.length, "个服务及公开资源。未启动、签名或发布。");
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}
