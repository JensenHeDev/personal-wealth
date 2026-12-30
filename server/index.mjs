import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { getSessionSecret } from "./auth.mjs";
import { getDb } from "./db.mjs";
import { loadEnvFile } from "./env.mjs";
import { getNowTimestampString } from "./money.mjs";
import { handleApiRequest, runAutoDailySnapshots } from "./routes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");

loadEnvFile();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const COMPRESSIBLE_EXTS = new Set([
  ".html",
  ".css",
  ".js",
  ".mjs",
  ".json",
  ".webmanifest",
  ".svg",
]);
const staticFileCache = new Map();

function readCachedStaticFile(filePath, ext) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return null;
  const cached = staticFileCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }
  const content = fs.readFileSync(filePath);
  const gzipped =
    COMPRESSIBLE_EXTS.has(ext) && content.length >= 512
      ? zlib.gzipSync(content, { level: zlib.constants.Z_BEST_SPEED })
      : null;
  const entry = { mtimeMs: stat.mtimeMs, size: stat.size, content, gzipped };
  if (staticFileCache.size >= 256) staticFileCache.clear();
  staticFileCache.set(filePath, entry);
  return entry;
}

export function createAppServer() {
  getSessionSecret();

  return http.createServer(async (req, res) => {
    const host = req.headers.host || "localhost";
    const urlObj = new URL(req.url || "/", `http://${host}`);
    const acceptGzip = /\bgzip\b/i.test(req.headers["accept-encoding"] || "");
    res._acceptGzip = acceptGzip;

    if (urlObj.pathname.startsWith("/api/")) {
      return handleApiRequest(req, res, urlObj);
    }

    let relPath = urlObj.pathname === "/" ? "/index.html" : urlObj.pathname;
    try {
      relPath = decodeURIComponent(relPath);
    } catch {
      res.writeHead(400);
      return res.end("Bad Request");
    }

    const resolvedPath = path.resolve(PUBLIC_DIR, "." + relPath);
    if (!resolvedPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end("Forbidden");
    }

    let filePath = resolvedPath;
    let ext = path.extname(filePath).toLowerCase();
    let entry = readCachedStaticFile(filePath, ext);
    if (!entry) {
      filePath = path.join(PUBLIC_DIR, "index.html");
      ext = ".html";
      entry = readCachedStaticFile(filePath, ext);
    }

    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const headers = {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    };
    if (acceptGzip && entry?.gzipped) {
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
      res.writeHead(200, headers);
      return res.end(entry.gzipped);
    }
    res.writeHead(200, headers);
    res.end(entry ? entry.content : "");
  });
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const port = Number(process.env.PORT || 3080);
  const host = process.env.HOST || "127.0.0.1";
  await getDb();
  const server = createAppServer();

  // 本地或 Docker 常驻模式下：每晚北京时间 23:50 自动兜底生成全部用户当日快照
  let lastAutoDate = "", running = false;
  const timer = setInterval(async () => {
    try {
      const nowStr = getNowTimestampString();
      const datePart = nowStr.slice(0, 10);
      const hhmm = nowStr.slice(11, 16);
      if (hhmm >= "23:50" && !running && lastAutoDate !== datePart) {
        running = true;
        try {
          const result = await runAutoDailySnapshots(datePart);
          if (!result.failed) lastAutoDate = datePart;
        } finally { running = false; }
      }
    } catch (err) {
      console.error("自动快照任务异常:", err);
    }
  }, 30 * 1000);
  timer.unref();

  server.listen(port, host, () => {
    console.log(`Personal Ledger 已启动: http://${host}:${port}`);
  });
}
