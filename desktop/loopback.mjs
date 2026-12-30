import { once } from "node:events";

// Windows can allocate low ephemeral ports. Chromium rejects these even on
// loopback. Pick the port before loading any page, never replay an HTTP request.
const restricted = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);

export async function listenOnLoopback(server) {
  for (let attempt = 0; attempt < 16; attempt++) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    const local = address?.address === "127.0.0.1";
    if (local && address.port >= 1024 && !restricted.has(address.port)) return address.port;
    await new Promise(resolve => server.close(resolve));
    if (!local) throw new Error("本地服务未绑定到回环地址");
  }
  throw new Error("未能分配浏览器可用的本地端口");
}
