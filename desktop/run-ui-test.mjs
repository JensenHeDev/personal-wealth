import { isolatedChildEnv } from "../tests/isolated-env.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";

// 在 Chromium 启动前就隔离用户目录。仅使用内存分区仍会留下进程级的偏好和缓存。
const profile = mkdtempSync(join(tmpdir(), "ledger-ui-"));
try {
  const result = spawnSync(electron, [
    fileURLToPath(new URL("./test-ui.mjs", import.meta.url)),
    `--user-data-dir=${profile}`, "--disable-background-networking",
  ], { stdio: "inherit", windowsHide: true, env: isolatedChildEnv(profile) });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
