import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";

const limit = 5 * 1024 * 1024; // 与 /api/import 的请求上限一致

function checkBackup(text) {
  if (Buffer.byteLength(text) > limit) return "TOO_LARGE";
  try {
    const backup = JSON.parse(text);
    if (Array.isArray(backup?.fundAccounts) && Array.isArray(backup?.creditAccounts)) return null;
  } catch {}
  return "INVALID_FILE";
}

function validSelection(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== ".json") return false;
  // Windows 只接受普通盘符路径，排除 UNC、设备路径和备用数据流。
  return process.platform !== "win32" || (/^[a-z]:[\\/][^:]+$/i.test(file) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(path.basename(file)));
}

async function readBackup(file, current) {
  const before = await lstat(file);
  if (!before.isFile()) return { ok: false, code: "INVALID_FILE" };
  if (before.size > limit) return { ok: false, code: "TOO_LARGE" };
  if (!current()) return { ok: false, code: "PERMISSION_DENIED" };
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) {
      return { ok: false, code: "INVALID_FILE" };
    }
    // 文件增长也不能让读取超过上限。
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count !== stat.size) return { ok: false, code: "INVALID_FILE" };
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count));
    const code = checkBackup(text);
    return code ? { ok: false, code } : { ok: true, value: text };
  } finally {
    await handle.close();
  }
}

// 路径只来自主进程打开的系统选择器。既不接受调用方路径，也不回传文件名。
export async function chooseBackup(win, dialog, action, payload, current, label = zh => zh) {
  const filters = [{ name: label("个人账本 JSON 备份", "Personal Ledger JSON backup"), extensions: ["json"] }];
  const save = action === "saveBackup";
  if (save) {
    if (typeof payload?.text !== "string" || Object.keys(payload).length !== 1) {
      return { ok: false, code: "INVALID_PAYLOAD" };
    }
    const code = checkBackup(payload.text);
    if (code) return { ok: false, code };
  }
  const result = save
    ? await dialog.showSaveDialog(win, {
      title: label("另存为新的账本备份", "Save a new ledger backup"), defaultPath: "personal-ledger-backup.json", filters,
      properties: ["dontAddToRecent"],
    })
    : await dialog.showOpenDialog(win, {
      title: label("选择个人账本 JSON 备份", "Choose a Personal Ledger JSON backup"), filters, properties: ["openFile", "dontAddToRecent", "noResolveAliases"],
    });
  if (!current()) return { ok: false, code: "PERMISSION_DENIED" };
  if (result.canceled) return { ok: false, code: "CANCELLED" };
  const file = save ? result.filePath : result.filePaths?.length === 1 && result.filePaths[0];
  if (!validSelection(file)) return { ok: false, code: "INVALID_FILE" };
  if (!save) return readBackup(file, current);
  // 即使选择器确认覆盖，也不替换已有文件或跟随链接。
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(payload.text, "utf8");
  } finally {
    await handle.close();
  }
  return { ok: true, value: null };
}
