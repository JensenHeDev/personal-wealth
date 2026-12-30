import { isolatedChildEnv } from "./isolated-env.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { getDb, resetDbForTesting } from "../server/db.mjs";
import { createAppServer } from "../server/index.mjs";
import { paths, readPublic } from "./pwa-assets.mjs";

test("隔离子进程只传递运行所需变量，配置和缓存指向临时目录", () => {
  const env = isolatedChildEnv("fixture", {
    PATH: "tools", NODE_OPTIONS: "ignore", HOME: "ignore", APP_SERVER_URL: "ignore",
    DATABASE_PATH: "ignore", DATABASE_URL: "ignore", ELECTRON_RUN_AS_NODE: "ignore",
    ELECTRON_OVERRIDE_DIST_PATH: "ignore", HTTPS_PROXY: "ignore", CSC_LINK: "ignore",
  });
  assert.equal(env.PATH, "tools");
  assert.equal(env.DATABASE_PATH, ":memory:");
  assert.equal(env.NODE_ENV, "test");
  for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR"]) {
    assert.equal(env[key], "fixture");
  }
  assert.ok(!Object.values(env).includes("ignore"));
});

test("服务默认适配器实际使用内存 SQLite，未挂载文件库", async (t) => {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.DATABASE_PATH, ":memory:");
  for (const key of ["DATABASE_URL", "POSTGRES_URL", "TURSO_DATABASE_URL", "LIBSQL_URL", "VERCEL", "APP_SERVER_URL"]) {
    assert.ok(!(key in process.env), key);
  }
  const db = await getDb();
  t.after(() => { db.close(); resetDbForTesting(); });
  assert.equal(db.dialect, "sqlite");
  const databases = await db.all("PRAGMA database_list");
  // 迁移可创建 SQLite 临时表。所有库都必须无文件路径，且不能附加其他库。
  assert.deepEqual(databases.filter(({ name }) => name !== "temp").map(({ name }) => name), ["main"]);
  for (const { file } of databases) assert.equal(file, "");
});

async function listen(t, server) {
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

test("Node fetch 拒绝非回环地址，回环响应不能触发第二次跳转", async (t) => {
  const blocked = /隔离测试仅允许回环/;
  await assert.rejects(fetch("https://unit.invalid/"), blocked);
  await assert.rejects(fetch(new Request("http://127.0.0.1.invalid:1234/")), blocked);
  let requests = 0;
  const origin = await listen(t, createServer((req, res) => {
    requests++;
    if (req.url === "/") res.writeHead(302, { Location: "/next" });
    res.end();
  }));
  await assert.rejects(fetch(origin, { redirect: "follow" }), TypeError);
  assert.equal(requests, 1);
});

test("回环服务按接入路径提供公开清单、解析器与可选桥，逐字节核对实际响应", async (t) => {
  const origin = await listen(t, createAppServer());
  const mime = {
    js: "application/javascript", mjs: "application/javascript", html: "text/html", css: "text/css",
    png: "image/png", svg: "image/svg+xml", webp: "image/webp", webmanifest: "application/manifest+json",
  };
  for (const path of ["/index.html", "/sw.js", ...paths]) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("content-type").split(";")[0], mime[path.split(".").at(-1)], path);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(readPublic(path)), path);
  }
});
