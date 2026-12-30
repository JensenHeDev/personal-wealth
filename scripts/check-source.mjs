import { readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Intentionally inspect only application sources, never runtime storage or local configuration.
let count = 0;
for (const dir of ["api", "server", "public/js", "scripts", "tests", "desktop", "mobile", "mobile/www", "public"]) {
  // Only descend into source trees. Desktop and mobile also contain generated projects and packages.
  const recursive = !["desktop", "mobile", "mobile/www", "public"].includes(dir);
  for (const file of readdirSync(dir, { recursive, withFileTypes: true })) {
    if (!file.isFile() || !/\.(mjs|cjs|js)$/.test(file.name)) continue;
    const source = join(file.parentPath, file.name);
    const result = spawnSync(process.execPath, ["--check", source], { windowsHide: true, stdio: "inherit" });
    if (result.status !== 0) throw new Error("语法检查失败 " + source);
    count++;
  }
}
console.log(`已检查 ${count} 个 JavaScript 源文件`);
