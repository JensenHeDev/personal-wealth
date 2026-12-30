import "./isolated-env.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

export const readPublic = (path) => readFileSync(new URL("../public" + path, import.meta.url));
export const workerSource = readPublic("/sw.js").toString();
const plan = runInNewContext(workerSource + "\n;({ paths: STATIC_PATHS, revision: REVISION, name: CACHE_NAME })", {
  self: { addEventListener() {} },
});
export const paths = Array.from(plan.paths);
export const revision = plan.revision;
export const cacheName = plan.name;

// 只读已列出的本地静态文件，不扫描目录。独立于浏览器实现计算待核对的版本。
assert.equal(new Set(paths).size, paths.length, "静态路径重复");
const hash = createHash("sha256");
for (const path of paths) {
  assert.match(path, /^\/(?:offline\.html|(?:styles|workspace|planning)\.css|manifest\.webmanifest|(?:icons|js|vendor|assets)\/(?:[\w-]+\/)*[\w.-]+\.(?:m?js|css|png|webp|svg))$/);
  assert.doesNotMatch(path, /\/(?:data|api|uploads?|exports?|backups?)\/|\/\./i);
  const file = readPublic(path);
  const bytes = /\.(png|webp)$/.test(path) ? file : Buffer.from(file.toString().replaceAll("\r\n", "\n"));
  hash.update(path + "\n" + bytes.length + "\n").update(bytes);
}
export const expectedRevision = hash.digest("hex");

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`const REVISION = "${expectedRevision}";`);
}
