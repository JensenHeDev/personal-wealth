import { randomBytes } from "node:crypto";

// 必须先于服务入口导入，避免测试继承本机数据库配置或加载项目 .env。
process.env.NODE_ENV = "test";
for (const key of [
  "DATABASE_URL", "POSTGRES_URL", "TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN",
  "LIBSQL_URL", "VERCEL", "HTTPS", "CRON_SECRET",
  "APP_SERVER_URL", "ELECTRON_OVERRIDE_DIST_PATH", "ELECTRON_RUN_AS_NODE",
]) {
  delete process.env[key];
}
process.env.DATABASE_PATH = ":memory:";
process.env.SESSION_SECRET = randomBytes(32).toString("hex");
process.env.ALLOW_REGISTRATION = "true";

// 行情使用注入的替身。Node 侧只允许向测试服务直连，禁止跟随重定向离开回环。
const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port) {
    throw new Error("隔离测试仅允许回环 HTTP 服务");
  }
  return localFetch(request, { redirect: "error" });
};

// Some Windows hosts allocate low ephemeral ports, including Fetch's
// restricted ports. Rebind before the first request, never retry a failed write.
const restricted = new Set([1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,
  6665,6666,6667,6668,6669,6697,10080]);
export async function listenForTests(server) {
  do {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const {port} = server.address();
    if (port >= 1024 && !restricted.has(port)) return;
    await new Promise(resolve => server.close(resolve));
  } while (true);
}

// 不继承开发机的服务、代理、Node 预加载、签名或客户端配置。
export function isolatedChildEnv(home, source = process.env) {
  const env = {
    NODE_ENV: "test", DATABASE_PATH: ":memory:",
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: home, TMP: home, TMPDIR: home,
    NO_UPDATE_NOTIFIER: "1", npm_config_offline: "true",
  };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "LANG", "TZ"]) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}
