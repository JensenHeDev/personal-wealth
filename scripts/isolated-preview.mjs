// Run with node scripts/isolated-preview.mjs. This never boots the normal local database.
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { getDb, resetDbForTesting } from "../server/db.mjs";
import { setMarketFetchForTesting } from "../server/market.mjs";

process.env.LEDGER_ISOLATED = "1";
process.env.SESSION_SECRET = randomBytes(48).toString("hex");
process.env.ALLOW_REGISTRATION = "true";
setMarketFetchForTesting(async url => {
  if (process.argv.includes("--mock-fund") && url.includes("/js/000001.js")) {
    const { getLocalDateString } = await import("../server/money.mjs");
    return new Response(`jsonpgz({"name":"模拟基金","dwjz":"1.00","gsz":"1.05","gztime":"${getLocalDateString()} 15:00"});`);
  }
  return new Response("", { status: 503 });
});
resetDbForTesting(new DatabaseSync(":memory:"));
const db = await getDb();
const { createAppServer } = await import("../server/index.mjs");
const server = createAppServer();
// Only the isolated preview may substitute a fixed sequence of contract
// responses. No parser implementation, input inspection or network dependency.
if (process.argv.includes("--mock-entry")) {
  const [application] = server.listeners("request");
  server.off("request", application);
  server.on("request", (req, res) => {
    if (req.url !== "/js/local-entry-parser.js") return application(req, res);
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    res.end(`let call = 0;
      export function parseLedgerText(_, {referenceDate}) {
        if (++call === 2) return {kind:null,amountCents:null,date:null,note:"",issues:["MULTIPLE_ENTRIES"]};
        return {kind:"expense",amountCents:3560,date:referenceDate,note:"模拟午餐",issues:[]};
      }`);
  });
}
server.listen(0, "127.0.0.1", () => console.log("Isolated preview http://127.0.0.1:" + server.address().port));
function stop() {
  server.close(() => db.close());
  server.closeAllConnections();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
setTimeout(stop, 30 * 60 * 1000).unref();
