import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { promisify } from "node:util";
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

const gzip = promisify(zlib.gzip);

function acceptsGzip(header = "") {
  let wildcard = false;
  for (const item of header.split(",")) {
    const [coding,...params] = item.toLowerCase().split(";").map(value => value.trim());
    if (coding !== "gzip" && coding !== "*") continue;
    const weight = params.find(value => /^q\s*=/.test(value));
    const q = weight === undefined ? 1 : Number(weight.slice(weight.indexOf("=")+1));
    if (coding === "gzip") return q > 0 && q <= 1;
    wildcard = q > 0 && q <= 1;
  }
  return wildcard;
}

async function readCachedStaticFile(filePath) {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    const cached = staticFileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
    const entry = { mtimeMs:stat.mtimeMs, size:stat.size, content:await fs.readFile(filePath) };
    if (staticFileCache.size >= 256) staticFileCache.delete(staticFileCache.keys().next().value);
    staticFileCache.set(filePath, entry);
    return entry;
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw err;
  }
}

export function createAppServer() {
  getSessionSecret();

  return http.createServer(async (req, res) => {
    let urlObj;
    try {
      urlObj = new URL(req.url || "/", "http://localhost");
    } catch {
      res.writeHead(400);
      return res.end("Bad Request");
    }
    const acceptGzip = acceptsGzip(req.headers["accept-encoding"]);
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
    if (resolvedPath !== PUBLIC_DIR && !resolvedPath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403);
      return res.end("Forbidden");
    }

    let ext = path.extname(resolvedPath).toLowerCase();
    let entry;
    try {
      entry = await readCachedStaticFile(resolvedPath);
      if (!entry) {
        ext = ".html";
        entry = await readCachedStaticFile(path.join(PUBLIC_DIR, "index.html"));
      }
    } catch {
      res.writeHead(500);
      return res.end("Unable to read static file");
    }
    if (!entry) {
      res.writeHead(404);
      return res.end("Not Found");
    }

    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const headers = {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    };
    let body = entry.content;
    if (COMPRESSIBLE_EXTS.has(ext) && body.length >= 512) {
      headers.Vary = "Accept-Encoding";
      if (acceptGzip) {
        // Concurrent readers share compression. Plain requests never pay for it.
        entry.gzipped ??= gzip(body, {level:zlib.constants.Z_BEST_SPEED}).catch(() => null);
        const compressed = await entry.gzipped;
        if (compressed) {
          headers["Content-Encoding"] = "gzip";
          body = compressed;
        }
      }
    }
    headers["Content-Length"] = body.length;
    res.writeHead(200, headers);
    res.end(body);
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
