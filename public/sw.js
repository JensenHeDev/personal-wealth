// 只列已审核的公开静态文件。修改清单或文件后，运行 node tests/pwa-assets.mjs 核对版本。
const STATIC_PATHS = [
  "/offline.html",
  "/styles.css",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/js/app.js",
  "/js/api.js",
  "/js/i18n.js",
  "/js/locales/csv.js",
  "/js/locales/statement.js",
  "/js/locales/forms.js",
  "/js/locales/entry.js",
  "/js/locales/views.js",
  "/js/language.js",
  "/js/locales/common.js",
  "/js/locales/settings.js",
  "/js/locales/review.js",
  "/js/locales/report.js",
  "/js/locales/navigation.js",
  "/js/chart.js",
  "/js/effects.js",
  "/js/format.js",
  "/js/icons.js",
  "/js/pwa.js",
  "/js/state.js",
  "/js/ui.js",
  "/js/modals/accounts.js",
  "/js/modals/records.js",
  "/js/modals/system.js",
  "/js/views/accounts.js",
  "/js/views/auth.js",
  "/js/views/expenses.js",
  "/js/views/overview.js",
  "/js/views/stockpile.js",
  "/js/views/wool.js",
  "/workspace.css",
  "/planning.css",
  "/js/art.js",
  "/js/components/ledger.js",
  "/js/draft-queue.js",
  "/js/entry-assistant.js",
  "/js/entry-suggestions.js",
  "/js/ledger-host.js",
  "/js/ledger.js",
  "/js/local-entry-parser.js",
  "/js/modals/bills.js",
  "/js/modals/device.js",
  "/js/modals/items.js",
  "/js/modals/restore.js",
  "/js/modals/review.js",
  "/js/modals/statements.js",
  "/js/modals/templates.js",
  "/js/native-action-policy.js",
  "/js/offline-draft-policy.js",
  "/js/pages.js",
  "/js/platform/native.js",
  "/js/position.js",
  "/js/ranges.js",
  "/js/review-csv.js",
  "/js/review-model.js",
  "/js/statement-file.js",
  "/js/statement-worker.js",
  "/js/statement.js",
  "/js/sync.js",
  "/js/views/archive.js",
  "/js/views/bills.js",
  "/js/views/cash.js",
  "/js/views/investments.js",
  "/js/views/item-list.js",
  "/js/views/review.js",
  "/vendor/sheetjs/dist/cpexcel.full.mjs",
  "/vendor/sheetjs/xlsx.mjs",
];
const REVISION = "ef862095541d45363d81149cf4e806574cf6ce93c9e435c9c9f6cc3a723890c5";
const CACHE_NAME = `personal-ledger-shell-v2-${REVISION}`;
const MIME = {
  html: ["text/html"],
  css: ["text/css"],
  js: ["text/javascript", "application/javascript"],
  mjs: ["text/javascript", "application/javascript"],
  webmanifest: ["application/manifest+json", "application/json"],
  svg: ["image/svg+xml"],
  png: ["image/png"],
  webp: ["image/webp"],
};

// 整组静态文件与本地审核过的版本一致才可写入，连相同 MIME 的个性化内容也不接受。
// 文本统一换行，兼容 Windows 和 Linux 检出。长度分隔每个文件，避免内容跨文件拼接。
async function shellRevision(files) {
  const parts = [];
  for (const { path, bytes } of files) {
    parts.push(path, "\n", String(bytes.byteLength), "\n", bytes);
  }
  const hash = await crypto.subtle.digest("SHA-256", await new Blob(parts).arrayBuffer());
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}

async function readAsset(path) {
  const url = self.location.origin + path;
  const response = await fetch(url, {
    credentials: "omit", mode: "same-origin", redirect: "error",
    cache: "no-store", referrerPolicy: "no-referrer",
  });
  const { headers } = response;
  const type = headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  const allowedTypes = MIME[path.split(".").at(-1)];
  // Vercel supplies this exact inline disposition on public files. Downloads,
  // renamed files and extra parameters are never eligible for offline storage.
  const disposition = headers.get("Content-Disposition");
  const inline = `inline; filename="${path.split("/").at(-1)}"`;
  if (response.status !== 200 || response.type !== "basic" || response.redirected ||
      response.url !== url || !allowedTypes?.includes(type) ||
      /\b(private|no-store)\b/i.test(headers.get("Cache-Control") || "") ||
      headers.has("Set-Cookie") || (disposition !== null && disposition !== inline) ||
      headers.has("Content-Range") || headers.has("WWW-Authenticate") ||
      (headers.has("Vary") && headers.get("Vary").trim().toLowerCase() !== "accept-encoding")) {
    throw new Error("静态资源响应不符合缓存要求");
  }
  let bytes = await response.arrayBuffer();
  if (type !== "image/png" && type !== "image/webp") {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    bytes = new TextEncoder().encode(text.replace(/\r\n/g, "\n"));
  }
  return { path, type, bytes };
}

async function installShell() {
  const files = await Promise.all(STATIC_PATHS.map(readAsset));
  if (await shellRevision(files) !== REVISION) throw new Error("静态资源版本不一致");

  const existing = await caches.has(CACHE_NAME);
  const cache = await caches.open(CACHE_NAME);
  try {
    // 不保存请求凭据或服务端附加的响应头。串行写入，失败时不会有未完成的写操作。
    for (const { path, type, bytes } of files) {
      await cache.put(path, new Response(bytes, {
        headers: { "Content-Type": type, "X-Content-Type-Options": "nosniff" },
      }));
    }
  } catch (error) {
    if (!existing) await caches.delete(CACHE_NAME);
    throw error;
  }
  await self.skipWaiting();
}

self.addEventListener("install", (event) => event.waitUntil(installShell()));

async function activateShell() {
  for (const key of await caches.keys()) {
    if (key === "personal-ledger-shell-v1" || key === "personal-ledger-shell-v6" ||
        (key !== CACHE_NAME && /^personal-ledger-shell-v2-[a-f0-9]{64}$/.test(key))) {
      await caches.delete(key);
    }
  }
  await self.clients.claim();
}

self.addEventListener("activate", (event) => event.waitUntil(activateShell()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.cache === "no-store" ||
      request.headers.has("Authorization") || request.headers.has("Range")) return;
  const { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin || request.url !== origin + pathname) return;

  const home = request.mode === "navigate" && (pathname === "/" || pathname === "/index.html");
  if (!home && !STATIC_PATHS.includes(pathname)) return;

  // 在线响应原样返回，绝不回写。只在网络失败时查当前版本，保留 401、404、5xx 等状态。
  event.respondWith(fetch(request).catch(async () => {
    const fallback = await caches.match(home ? "/offline.html" : pathname, { cacheName: CACHE_NAME });
    return fallback || Response.error();
  }));
});
