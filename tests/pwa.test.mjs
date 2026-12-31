import "./isolated-env.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  cacheName, expectedRevision, paths, readPublic as read, revision, workerSource,
} from "./pwa-assets.mjs";

const origin = "https://ledger.invalid";
const mime = {
  js: "application/javascript", mjs: "application/javascript", css: "text/css", html: "text/html",
  webmanifest: "application/manifest+json", svg: "image/svg+xml", png: "image/png", webp: "image/webp",
};

// 在 VM 里执行线上同一份经典 worker，只替换浏览器事件、网络与 CacheStorage。
function worker() {
  const listeners = {};
  const stores = new Map();
  const state = { stores, requests: [], reads: [], writes: [], skipped: 0, claimed: 0 };
  const caches = {
    has: async (key) => stores.has(key),
    keys: async () => [...stores.keys()],
    delete: async (key) => stores.delete(key),
    async open(key) {
      if (!stores.has(key)) stores.set(key, new Map());
      return {
        async put(path, response) {
          state.writes.push(path);
          if (path === state.failWrite) throw new Error("模拟配额不足");
          stores.get(key).set(path, response);
        },
      };
    },
    async match(path, { cacheName } = {}) {
      state.reads.push({ path, cacheName });
      return stores.get(cacheName)?.get(path)?.clone();
    },
  };
  const self = {
    location: { origin },
    clients: { async claim() { state.claimed++; } },
    async skipWaiting() { state.skipped++; },
    addEventListener(name, listener) { listeners[name] = listener; },
  };
  runInNewContext(workerSource, {
    self, caches, URL, Response, Blob, crypto, TextDecoder, TextEncoder,
    async fetch(request, options) {
      state.requests.push({ request, options });
      if (typeof request !== "string") return state.online(request);
      const path = new URL(request).pathname;
      const change = path === state.replacePath ? state.override : {};
      const response = new Response(change.body ?? read(path), {
        status: change.status ?? 200,
        headers: {
          "Content-Type": mime[path.split(".").at(-1)],
          "Cache-Control": "no-cache", "X-Synthetic": "omit", ...change.headers,
        },
      });
      Object.defineProperties(response, {
        url: { value: change.url ?? request },
        type: { value: change.type ?? "basic" },
        redirected: { value: change.redirected ?? false },
      });
      return response;
    },
  });
  function fire(name, request) {
    let result;
    const track = (promise) => { result = promise; };
    listeners[name]({ request, waitUntil: track, respondWith: track });
    return result;
  }
  return Object.assign(state, {
    install: () => fire("install"),
    activate: () => fire("activate"),
    request(path, init = {}) {
      return fire("fetch", {
        method: "GET", url: new URL(path, origin).href, ...init, headers: new Headers(init.headers),
      });
    },
    async online() { throw new TypeError("模拟断网"); },
  });
}

test("REVISION 对应当前公开清单及内容（文本按 LF 核对）", () => {
  assert.equal(expectedRevision, revision, "审核文件后将 public/sw.js 的 REVISION 更新为实际值");
  assert.equal(cacheName, "personal-ledger-shell-v2-" + revision);
});

test("无构建入口的依赖、清单、独立显示、图标尺寸和离线页相符", () => {
  const page = read("/index.html").toString();
  const manifest = JSON.parse(read("/manifest.webmanifest"));
  assert.equal(manifest.id, "/");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.lang, "zh-CN");
  assert.ok(manifest.name && manifest.short_name);
  assert.match(page, /rel="manifest" href="\/manifest.webmanifest"/);
  assert.ok(page.includes('name="theme-color" content="' + manifest.theme_color + '"'));
  assert.ok(page.includes('name="apple-mobile-web-app-title" content="' + manifest.short_name + '"'));
  for (const icon of manifest.icons) {
    assert.ok(paths.includes(icon.src));
    if (icon.type === "image/svg+xml") continue;
    const png = read(icon.src);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16) + "x" + png.readUInt32BE(20), icon.sizes);
    if (icon.purpose === "maskable") assert.equal(png[25], 2, "可裁切图标应为不透明 RGB");
  }
  for (const [purpose, sizes] of [["any", "192x192"], ["any", "512x512"], ["maskable", "512x512"]]) {
    assert.ok(manifest.icons.some((icon) => icon.purpose === purpose && icon.sizes === sizes));
  }
  for (const [, path] of page.matchAll(/(?:href|src)="(\/[^"]+)"/g)) assert.ok(paths.includes(path), path);
  const modules = new Set(["/js/app.js"]);
  for (const path of modules) {
    assert.ok(paths.includes(path), path);
    for (const [, child] of read(path).toString().matchAll(/(?:from\s+|import\s*\(?)["'](\.[^"']+)["']/g)) {
      modules.add(new URL(child, origin + path).pathname);
    }
  }
  assert.ok(paths.includes("/offline.html"));
  assert.doesNotMatch(read("/offline.html").toString(), /<script|\/api\/|<form/i);
});

test("匿名安装完整清单，过滤响应头，激活只清理旧账本静态版本", async () => {
  const sw = worker();
  const old = "personal-ledger-shell-v2-" + "a".repeat(64);
  const kept = ["other-app", "personal-ledger-data", "personal-ledger-shell-v2-backup", old + "-other"];
  for (const key of [...kept, old, "personal-ledger-shell-v1", "personal-ledger-shell-v6"]) sw.stores.set(key, new Map());
  await sw.install();
  assert.equal(sw.skipped, 1);
  assert.equal(sw.claimed, 0);
  assert.ok(sw.stores.has(old));
  assert.deepEqual(sw.requests.map(({ request }) => request), paths.map((path) => origin + path));
  for (const { options } of sw.requests) {
    assert.deepEqual({ ...options }, {
      credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
    });
  }
  assert.deepEqual([...sw.stores.get(cacheName).keys()], paths);
  assert.equal(sw.stores.get(cacheName).get("/styles.css").headers.has("X-Synthetic"), false);
  await sw.activate();
  assert.equal(sw.claimed, 1);
  assert.deepEqual([...sw.stores.keys()], [...kept, cacheName]);
});

test("Vercel 内联静态文件只接受清单中的原文件名，不缓存下载响应头", async () => {
  const sw = worker();
  sw.replacePath = "/js/app.js";
  sw.override = {headers:{"Content-Disposition":'inline; filename="app.js"'}};
  await sw.install();
  assert.equal(sw.stores.get(cacheName).get("/js/app.js").headers.has("Content-Disposition"), false);
});

test("安装拒绝敏感或异常响应，即使路径、状态及 MIME 都伪装成静态文件", async () => {
  for (const override of [
    { status: 206 }, { status: 404 }, { type: "opaque" }, { redirected: true },
    { url: origin + "/api/export" }, { url: "https://other.invalid/styles.css" },
    { headers: { "Cache-Control": "max-age=10, PRIVATE" } },
    { headers: { "Cache-Control": "no-store" } },
    { headers: { "Set-Cookie": "simulated" } }, { headers: { Vary: "Cookie" } },
    { headers: { Vary: "Accept-Encoding, Authorization" } }, { headers: { Vary: "*" } },
    { headers: { "Content-Disposition": "attachment" } }, { headers: { "Content-Type": "text/html" } },
    { headers: { "Content-Disposition": 'inline; filename="other.css"' } },
    { headers: { "Content-Disposition": 'attachment; filename="styles.css"' } },
    { headers: { "Content-Disposition": 'inline; filename="styles.css"' }, body: "/* modified */" },
    { body: "/* synthetic private profile */" },
  ]) {
    const sw = worker();
    sw.replacePath = "/styles.css";
    sw.override = override;
    await assert.rejects(sw.install(), /静态资源/);
    assert.equal(sw.skipped, 0);
    assert.equal(sw.writes.length, 0);
    assert.equal(sw.stores.size, 0);
  }
});

test("写入失败回滚新缓存，不影响旧版与同版已有缓存", async () => {
  for (const sameVersion of [false, true]) {
    const sw = worker();
    sw.failWrite = "/styles.css";
    const active = sameVersion ? cacheName : "personal-ledger-shell-v1";
    sw.stores.set(active, new Map([["/styles.css", new Response("old")]]));
    await assert.rejects(sw.install(), /配额/);
    assert.deepEqual([...sw.stores.keys()], [active]);
    assert.equal(await sw.stores.get(active).get("/styles.css").text(), "old");
    assert.equal(sw.skipped, 0);
  }
});

test("接口、上传、导出、查询参数、跨源、鉴权、范围与非 GET 请求完全绕开 worker", () => {
  const sw = worker();
  for (const path of [
    "/api", "/api/auth/status", "/api/dashboard", "/api/export?format=csv", "/api/import",
    "/uploads/demo.png", "/export/report.js", "/private.csv", "/unknown", "/js/unknown.js",
    "/styles.css?user=demo", "/styles.css?", "/?preview", "https://other.invalid/styles.css",
    "http://ledger.invalid/styles.css", "/styles%2Ecss", "/sw.js",
  ]) assert.equal(sw.request(path, { mode: "navigate" }), undefined, path);
  for (const init of [
    { method: "POST" }, { method: "HEAD" }, { cache: "no-store" },
    { headers: { Authorization: "synthetic" } }, { headers: { Range: "bytes=0-1" } },
  ]) assert.equal(sw.request("/styles.css", init), undefined);
  assert.equal(sw.request("/"), undefined);
  assert.equal(sw.requests.length + sw.reads.length + sw.writes.length, 0);
});

test("在线响应不写缓存，错误状态原样保留，断网只回退当前静态版本", async () => {
  const sw = worker();
  sw.stores.set("another-app", new Map([["/styles.css", new Response("other")]]));
  await sw.install();
  const writes = sw.writes.length;
  for (const status of [200, 401, 404, 503]) {
    const live = new Response("synthetic private profile", { status });
    sw.online = async () => live;
    assert.equal(await sw.request("/styles.css"), live);
    assert.equal(await sw.request("/", { mode: "navigate" }), live);
  }
  assert.equal(sw.writes.length, writes);
  assert.equal(sw.reads.length, 0);
  sw.online = async () => { throw new TypeError("模拟断网"); };
  for (const path of ["/", "/index.html"]) {
    const offline = await sw.request(path, { mode: "navigate" });
    assert.equal(offline.headers.get("Content-Type"), "text/html");
    assert.match(await offline.text(), /重新连接[\s\S]*Reconnect/);
  }
  const style = await sw.request("/styles.css");
  assert.equal(await style.text(), read("/styles.css").toString().replaceAll("\r\n", "\n"));
  sw.stores.get(cacheName).delete("/styles.css");
  assert.equal((await sw.request("/styles.css")).type, "error");
  assert.ok(sw.reads.every((entry) => entry.cacheName === cacheName));
});
