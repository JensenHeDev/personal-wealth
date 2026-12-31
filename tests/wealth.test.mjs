import { listenForTests } from "./isolated-env.mjs";
import { createHash, randomUUID } from "node:crypto";
import { MAX_FILE_BYTES, MAX_PART_BODY, PART_BYTES } from "../server/restore.mjs";
import { MAX_RESTORE_BYTES, unpackBackup } from "../server/backup.mjs";
import { gzipSync } from "node:zlib";
import { runAutoDailySnapshots } from "../server/routes.mjs";
import { getLocalDateString } from "../server/money.mjs";
import { cycleDates, ensureRecurring } from "../server/recurring.mjs";
import { dateRange } from "../public/js/ranges.js";
import assert from "node:assert/strict";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vercelHandler from "../api/index.js";
import {
  convertQuestionMarksToPg,
  getDb,
  normalizeRow,
  resetDbForTesting,
} from "../server/db.mjs";
import { createAppServer } from "../server/index.mjs";
import {
  computeHoldingValuation,
  fetchFundQuotes,
  fetchStockQuotes,
  normalizeFundCode,
  normalizeStockTicker,
  resetMarketStateForTesting,
  setMarketFetchForTesting,
} from "../server/market.mjs";

async function startTestServer() {
  process.env.ALLOW_REGISTRATION = "true";
  resetDbForTesting(new DatabaseSync(":memory:"));
  const server = createAppServer();
  await listenForTests(server);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return { server, baseUrl };
}

function createClient(baseUrl) {
  let cookie = "";
  return {
    async request(
      path,
      { method = "GET", body, includeCsrf = true, extraHeaders = {} } = {}
    ) {
      // Each fixture owns a fresh loopback server. Don't retain a pooled socket
      // for a later fixture if the OS immediately reassigns the same port.
      const headers = { Connection: "close", ...extraHeaders };
      if (cookie) headers["Cookie"] = cookie;
      if (includeCsrf && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        headers["X-Requested-With"] = "PersonalWealth";
      }
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) {
        cookie = setCookie.split(";")[0];
      }
      const contentType = res.headers.get("content-type") || "";
      const data = contentType.includes("application/json")
        ? await res.json()
        : await res.text();
      return { status: res.status, data, headers: res.headers };
    },
  };
}

test("端到端核验：安全认证、权限隔离、防敏感卡号、资产负债公式、快照链与 Vercel 入口", async (t) => {
  // 校验 Postgres 占位符转换与 BIGINT 数值归一化工具
  assert.equal(
    convertQuestionMarksToPg("SELECT * FROM users WHERE id = ? AND username = ?"),
    "SELECT * FROM users WHERE id = $1 AND username = $2"
  );
  const norm = normalizeRow({ id: "12", net_worth_cents: "19520000", note: "ok" });
  assert.strictEqual(norm.id, 12);
  assert.strictEqual(norm.net_worth_cents, 19520000);

  const { server, baseUrl } = await startTestServer();
  t.after(() => new Promise(resolve => server.close(resolve)));

  const alice = createClient(baseUrl);
  const bob = createClient(baseUrl);

  const unauthRes = await alice.request("/api/dashboard");
  assert.equal(unauthRes.status, 401);

  const csrfBlocked = await alice.request("/api/auth/register", {
    method: "POST",
    includeCsrf: false,
    body: { username: "alice", password: "password123" },
  });
  assert.equal(csrfBlocked.status, 403);

  const regAlice = await alice.request("/api/auth/register", {
    method: "POST",
    body: { username: "alice", password: "StrongPassword!2026" },
  });
  assert.equal(regAlice.status, 200);
  assert.match(regAlice.headers.get("set-cookie") || "", /HttpOnly/i);

  const db = await getDb();
  const userRow = await db.get(
    "SELECT password_hash FROM users WHERE username = ?",
    ["alice"]
  );
  assert.ok(userRow.password_hash.startsWith("scrypt$"));
  assert.ok(!userRow.password_hash.includes("StrongPassword!2026"));

  const fullCardRes = await alice.request("/api/credit-accounts", {
    method: "POST",
    body: {
      category: "credit_card",
      bank_or_platform: "招商银行",
      card_alias: "6225880112345678",
      credit_limit_yuan: "50000",
      current_debt_yuan: "1200",
    },
  });
  assert.equal(fullCardRes.status, 400);

  // 防呆校验：新建信用卡未填剩余额度应拦截
  const missingRemRes = await alice.request("/api/credit-accounts", {
    method: "POST",
    body: {
      category: "credit_card",
      bank_or_platform: "招商银行",
      card_alias: "测试卡",
      credit_limit_yuan: "50000",
    },
  });
  assert.equal(missingRemRes.status, 400);

  // 招行卡：授信 50,000，剩余额度 46,799.50 => 自动算出欠款 3,200.50 元
  await alice.request("/api/credit-accounts", {
    method: "POST",
    body: {
      category: "credit_card",
      bank_or_platform: "招商银行",
      card_alias: "经典白 · 尾号8821",
      credit_limit_yuan: "50000",
      remaining_limit_yuan: "46799.50",
    },
  });
  // 建行卡：先测溢缴款场景（授信 80,000，剩余额度 80,100 => 欠款按 0 计入）
  const ccbCreate = await alice.request("/api/credit-accounts", {
    method: "POST",
    body: {
      category: "credit_card",
      bank_or_platform: "建设银行",
      card_alias: "大山白 · 尾号1099",
      credit_limit_yuan: "80000",
      remaining_limit_yuan: "80100",
    },
  });
  assert.equal(ccbCreate.status, 200);

  const initDash = (await alice.request("/api/dashboard")).data;
  const ccbCard = initDash.creditAccounts.find((c) => c.bank_or_platform === "建设银行");
  assert.equal(ccbCard.current_debt_cents, 0);
  assert.equal(ccbCard.remaining_limit_cents, 8010000);

  const huabei = initDash.creditAccounts.find((c) => c.category === "huabei");
  const baitiao = initDash.creditAccounts.find((c) => c.category === "baitiao");
  const stock = initDash.fundAccounts.find((f) => f.category === "stock");
  const fund = initDash.fundAccounts.find((f) => f.category === "fund");
  const debit = initDash.fundAccounts.find((f) => f.category === "debit_card");
  const wechat = initDash.fundAccounts.find((f) => f.category === "wechat_pay");

  // 快速盘点：建行卡剩余额度改为 78,200.50 => 自动算出欠款 1,799.50 元；花呗/白条直接填欠款
  const quickRes = await alice.request("/api/quick-balances", {
    method: "POST",
    body: {
      funds: [
        { id: stock.id, balance_yuan: "100000", daily_pnl_yuan: "1250.50" },
        { id: fund.id, balance_yuan: "50000", daily_pnl_yuan: "-350.50" },
        { id: debit.id, balance_yuan: "40000", daily_pnl_yuan: "999" },
        { id: wechat.id, balance_yuan: "10000", daily_pnl_yuan: "0" },
      ],
      credits: [
        { id: ccbCard.id, remaining_limit_yuan: "78200.50" },
        { id: huabei.id, current_debt_yuan: "800" },
        { id: baitiao.id, current_debt_yuan: "200" },
      ],
      saveSnapshot: false,
    },
  });
  assert.equal(quickRes.status, 200);

  await alice.request("/api/wool-records", {
    method: "POST",
    body: {
      record_date: "2026-11-26",
      item_name: "银行立减金券包",
      type: "instant_discount",
      cost_yuan: "0",
      face_value_yuan: "50",
      status: "pending",
      actual_income_yuan: "0",
      note: "满200可用",
    },
  });
  await alice.request("/api/wool-records", {
    method: "POST",
    body: {
      record_date: "2026-11-26",
      item_name: "活动礼盒闲鱼出手",
      type: "resale",
      cost_yuan: "100",
      face_value_yuan: "150",
      status: "sold",
      actual_income_yuan: "138.80",
      note: "已回款至微信",
    },
  });

  await alice.request("/api/stockpile-items", {
    method: "POST",
    body: {
      name: "囤货礼盒",
      quantity: 4,
      unit: "盒",
      cost_unit_price_yuan: "250",
      current_unit_price_yuan: "300",
      note: "自留库存",
    },
  });

  // 录入每日消费：日常餐饮 45.50 + 日常交通 14.50 + 大额房租 3000.00（标记 is_large=true）
  await alice.request("/api/settings", {
    method: "PATCH",
    body: { monthly_budget_yuan: "5000" },
  });
  const exp1 = await alice.request("/api/expenses", {
    method: "POST",
    body: {
      expense_date: "2026-11-26",
      category: "dining",
      amount_yuan: "45.50",
      note: "午餐",
    },
  });
  assert.equal(exp1.status, 200);
  await alice.request("/api/expenses", {
    method: "POST",
    body: {
      expense_date: "2026-11-26",
      category: "transport",
      amount_yuan: "14.50",
      note: "打车",
    },
  });
  await alice.request("/api/expenses", {
    method: "POST",
    body: {
      expense_date: "2026-11-26",
      category: "housing",
      amount_yuan: "3000",
      is_large: true,
      note: "月度房租",
    },
  });

  const dashCost = (await alice.request("/api/dashboard?date=2026-11-26")).data;
  assert.equal(dashCost.metrics.totalFundsCents, 20000000);
  assert.equal(dashCost.metrics.totalDebtCents, 600000);
  assert.equal(dashCost.metrics.totalCreditLimitCents, 13000000);
  assert.equal(dashCost.metrics.dailyInvestmentPnlCents, 90000);
  assert.equal(dashCost.metrics.woolTodayBalanceCents, 3880);
  assert.equal(dashCost.metrics.woolPendingFaceValueCents, 5000);
  assert.equal(dashCost.metrics.expenseTodayCents, 306000);
  assert.equal(dashCost.metrics.expenseMonthTotalCents, 306000);
  assert.equal(dashCost.metrics.expenseMonthRegularCents, 6000);
  assert.equal(dashCost.metrics.monthlyBudgetCents, 500000);
  assert.equal(dashCost.metrics.stockpileCostCents, 100000);
  assert.equal(dashCost.metrics.stockpileMarketCents, 120000);
  // 净资产绝不二次扣减每日消费流水
  assert.equal(dashCost.metrics.netWorthCents, 19500000);

  await alice.request("/api/snapshots", {
    method: "POST",
    body: { snapshot_date: "2026-11-25" },
  });

  await alice.request("/api/settings", {
    method: "PATCH",
    body: { stockpile_valuation_mode: "market" },
  });

  await alice.request("/api/snapshots", {
    method: "POST",
    body: { snapshot_date: "2026-11-26" },
  });
  await alice.request("/api/snapshots", {
    method: "POST",
    body: { snapshot_date: "2026-11-26", note: "晚间更新" },
  });

  const dashAfterSnap = (await alice.request("/api/dashboard?date=2026-11-26")).data;
  assert.equal(dashAfterSnap.snapshots.length, 2);
  const snap26 = dashAfterSnap.snapshots[1];
  assert.equal(snap26.net_worth_cents, 19520000);
  assert.equal(snap26.net_worth_change_cents, 20000);
  assert.equal(snap26.prev_snapshot_date, "2026-11-25");
  assert.equal(snap26.stockpile_mode_used, "market");
  assert.equal(snap26.daily_expense_cents, 306000);

  const regBob = await bob.request("/api/auth/register", {
    method: "POST",
    body: { username: "bob", password: "BobSecurePassword!99" },
  });
  assert.equal(regBob.status, 200);

  const bobDash = (await bob.request("/api/dashboard")).data;
  assert.equal(bobDash.metrics.netWorthCents, 0);

  const bobAttack = await bob.request(`/api/fund-accounts?id=${stock.id}`, {
    method: "DELETE",
  });
  assert.equal(bobAttack.status, 404);

  process.env.ALLOW_REGISTRATION = "false";
  const charlie = createClient(baseUrl);
  const regCharlie = await charlie.request("/api/auth/register", {
    method: "POST",
    body: { username: "charlie", password: "CharliePassword123" },
  });
  assert.equal(regCharlie.status, 403);

  // 验证快速连点防重幂等键：并发发送两次携带相同 X-Idempotency-Key 的 POST 请求只写入 1 条记录
  const dupBody = {
    name: "花旦币",
    quantity: 1,
    unit: "件",
    cost_unit_price_yuan: "100",
  };
  await Promise.all([
    bob.request("/api/stockpile-items", {
      method: "POST",
      body: dupBody,
      extraHeaders: { "X-Idempotency-Key": "POST:/api/stockpile-items:testkey1" },
    }),
    bob.request("/api/stockpile-items", {
      method: "POST",
      body: dupBody,
      extraHeaders: { "X-Idempotency-Key": "POST:/api/stockpile-items:testkey1" },
    }),
  ]);
  const bobAfterDup = (await bob.request("/api/dashboard")).data;
  assert.equal(bobAfterDup.stockpileItems.length, 1);

  // 验证 Vercel Cron 每日自动兜底快照：未带授权标识拦截 401；跨日未更新股票时当日盈亏自动按 0 归档
  const unauthCron = await fetch(`${baseUrl}/api/cron/daily-snapshot?date=2026-11-27`);
  assert.equal(unauthCron.status, 401);

  const headers = { "User-Agent": "vercel-cron/1.0" };
  const denied = await fetch(`${baseUrl}/api/cron/daily-snapshot?date=2026-11-27`, { headers });
  assert.equal(denied.status, 400);
  await (await getDb()).run("UPDATE fund_accounts SET price_day=? WHERE category IN ('stock','fund')",[dateOffset(-1)]);
  const okCron = await fetch(`${baseUrl}/api/cron/daily-snapshot`, { headers });
  assert.equal(okCron.status, 200);
  const cronJson = await okCron.json();
  assert.equal(cronJson.processedUsers, 2);

  const aliceAfterCron = (await alice.request("/api/dashboard")).data;
  assert.ok(!aliceAfterCron.snapshots.some(s => s.snapshot_date === "2026-11-27"));
  const snap27 = aliceAfterCron.snapshots.find((s) => s.snapshot_date === getLocalDateString());
  assert.ok(snap27);
  assert.equal(snap27.net_worth_cents, 19520000);
  assert.equal(snap27.net_worth_change_cents, 0);
  assert.equal(snap27.daily_investment_pnl_cents, 0);
  assert.equal(snap27.note, "自动归档");

  // 验证全量 JSON 备份导出与一键恢复（仅影响当前用户，不污染其他用户）
  const exportedBackup = (await alice.request("/api/export?format=json")).data;
  assert.ok(Array.isArray(exportedBackup.fundAccounts));
  assert.ok(Array.isArray(exportedBackup.snapshots));

  // 给 alice 临时新增一条囤货后执行备份恢复，验证数据精确回到导出快照状态
  const beforeRestoreStockCount = exportedBackup.stockpileItems.length;
  await alice.request("/api/stockpile-items", {
    method: "POST",
    body: { name: "临时待覆盖项", quantity: 1, unit: "件", cost_unit_price_yuan: "50" },
  });
  const importRes = await alice.request("/api/import", {
    method: "POST",
    body: exportedBackup,
  });
  assert.equal(importRes.status, 200);
  assert.equal(importRes.data.ok, true);
  const aliceAfterRestore = (await alice.request("/api/dashboard")).data;
  assert.equal(aliceAfterRestore.stockpileItems.length, beforeRestoreStockCount);

  // 验证批量导入支付宝基金（自动查净值、自动填名称并一次入库）
  setMarketFetchForTesting(async (url) => {
    if (url.includes("fundgz.1234567.com.cn/js/005827.js")) {
      return new Response('jsonpgz({"fundcode":"005827","name":"易方达蓝筹精选混合","jzrq":"2026-12-02","dwjz":"2.0000","gsz":"2.1000","gszzl":"5.00","gztime":"2026-12-03 15:00"});', { status: 200 });
    }
    if (url.includes("fundgz.1234567.com.cn/js/161725.js")) {
      return new Response('jsonpgz({"fundcode":"161725","name":"招商中证白酒指数A","jzrq":"2026-12-02","dwjz":"1.0000","gsz":"0.9800","gszzl":"-2.00","gztime":"2026-12-03 15:00"});', { status: 200 });
    }
    return new Response("", { status: 404 });
  });
  const batchRes = await bob.request("/api/fund-accounts/batch", {
    method: "POST",
    body: {
      category: "fund",
      items: [
        { ticker: "005827", shares: 1000 },
        { ticker: "161725", shares: 2000 },
      ],
    },
  });
  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.data.createdCount, 2);
  assert.equal(batchRes.data.failedCount, 0);
  const bobFunds = (await bob.request("/api/dashboard")).data.fundAccounts;
  const efd = bobFunds.find((f) => f.ticker === "005827");
  assert.ok(efd);
  assert.equal(efd.name, "易方达蓝筹精选混合");
  assert.equal(efd.balance_cents, 210000);
  assert.equal(efd.value_change_cents, 10000);
  assert.equal(efd.daily_pnl_cents, 0);
  resetMarketStateForTesting();

  // 验证 Vercel Serverless Rewrite 入口 (/api/index?__path=auth/status)
  const vercelSimServer = http.createServer((req, res) => vercelHandler(req, res));
  await listenForTests(vercelSimServer);
  t.after(() => vercelSimServer.close());
  const vPort = vercelSimServer.address().port;
  const vRes = await fetch(`http://127.0.0.1:${vPort}/api/index?__path=auth/status`);
  assert.equal(vRes.status, 200);
  const vData = await vRes.json();
  assert.equal(vData.hasAnyUser, true);
  assert.equal(vData.allowRegistration, false);
});

test("多源行情引擎：前缀路由、429 熔断降级、僵尸码拦截与自动同步", async (t) => {
  resetMarketStateForTesting();
  t.after(() => resetMarketStateForTesting());

  // 1. 前缀路由与基金代码归一化校验
  assert.equal(normalizeStockTicker("600519").prefixed, "sh600519");
  assert.equal(normalizeStockTicker("510300").prefixed, "sh510300");
  assert.equal(normalizeStockTicker("000300").prefixed, "sh000300");
  assert.equal(normalizeStockTicker("sz000001").prefixed, "sz000001");
  assert.equal(normalizeStockTicker("920982").prefixed, "bj920982");
  assert.equal(normalizeStockTicker("002463.SZ").prefixed, "sz002463");
  assert.equal(normalizeFundCode("of005827"), "005827");

  // 2. A 股 429 限流自动降级：腾讯返回 429 → 自动切新浪财经备胎 + 冷却期内跳过腾讯
  const hitUrls = [];
  setMarketFetchForTesting(async (url) => {
    hitUrls.push(url);
    if (url.includes("qt.gtimg.cn")) {
      return new Response("Too Many Requests", { status: 429 });
    }
    if (url.includes("hq.sinajs.cn/list=sh510300")) {
      const body = 'var hq_str_sh510300="沪深300ETF,4.000,4.000,4.100,4.120,3.980,0,0,100000,410000000,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2026-12-03,15:00:00,00";';
      return new Response(new TextEncoder().encode(body), { status: 200 });
    }
    if (url.includes("fundgz.1234567.com.cn")) {
      return new Response("Service Unavailable", { status: 503 });
    }
    if (url.includes("pingzhongdata")) {
      return new Response("Forbidden", { status: 403 });
    }
    if (url.includes("hq.sinajs.cn/list=f_005827")) {
      const body = 'var hq_str_f_005827="易方达蓝筹精选混合,2.1500,2.1500,2.1000,2026-12-03,500";';
      return new Response(new TextEncoder().encode(body), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  });

  const stockMap = await fetchStockQuotes(["510300"], { skipCache: true });
  const etf = stockMap.get("sh510300");
  assert.ok(etf);
  assert.equal(etf.source, "sina");
  assert.equal(etf.price, 4.1);
  assert.equal(etf.prevClose, 4.0);
  const etfVal = computeHoldingValuation(1000, etf);
  assert.equal(etfVal.balanceCents, 410000);
  assert.equal(etfVal.dailyPnlCents, 10000);
  assert.equal(etfVal.navMicros, 41000);

  // 再次跳过缓存查询，腾讯处于熔断冷却期，不应再请求 qt.gtimg.cn
  hitUrls.length = 0;
  await fetchStockQuotes(["510300"], { skipCache: true });
  assert.equal(hitUrls.some((u) => u.includes("qt.gtimg.cn")), false);

  // 3. 支付宝/场外基金三级降级：fundgz(503) → pingzhongdata(403) → 新浪基金(200)
  const fundMap = await fetchFundQuotes(["005827"], { skipCache: true });
  const fund = fundMap.get("005827");
  assert.ok(fund);
  assert.equal(fund.source, "sina_fund");
  assert.equal(fund.price, 2.15);
  assert.equal(fund.prevClose, 2.1);
  const fundVal = computeHoldingValuation(2000, fund);
  assert.equal(fundVal.balanceCents, 430000);
  assert.equal(fundVal.dailyPnlCents, 10000);

  // 4. 僵尸老码检测：北交所 832982 返回成交量 0 且 现价==昨收
  resetMarketStateForTesting();
  setMarketFetchForTesting(async (url) => {
    if (url.includes("qt.gtimg.cn")) {
      const vals = new Array(55).fill("0");
      vals[1] = "锦波老码";
      vals[3] = "112.60";
      vals[4] = "112.60";
      vals[31] = "0.00";
      vals[32] = "0.00";
      vals[37] = "0";
      return new Response(`v_bj832982="${vals.join("~")}";`, { status: 200 });
    }
    return new Response("", { status: 404 });
  });
  const staleMap = await fetchStockQuotes(["832982"], { skipCache: true });
  const staleQuote = staleMap.get("bj832982");
  assert.ok(staleQuote);
  assert.equal(staleQuote.isStale, true);
  assert.match(staleQuote.staleReason, /920xxx/);
});

async function sampleLedger(t) {
  const { server, baseUrl } = await startTestServer();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = createClient(baseUrl);
  const registration = await client.request("/api/auth/register", {
    method: "POST", body: { username: "sample", password: randomUUID() },
  });
  assert.equal(registration.status, 200);
  const post = async (path, body) => client.request("/api/" + path, { method: "POST", body });
  const load = async (scope = "overview") => (await client.request("/api/dashboard?scope=" + scope)).data;
  return { client, post, load, user: registration.data.user, baseUrl };
}

test("增量盘点保留不同账户的修改，旧版本冲突不会部分写入", async t => {
  const { post, load } = await sampleLedger(t);
  const initial = await load();
  const [bank, wallet] = ["debit_card","wechat_pay"].map(k => initial.fundAccounts.find(f => f.category === k));
  const change = (acc, value) => ({ id: acc.id, revision: acc.revision, balance_yuan: value });
  const save = (...funds) => post("quick-balances", { funds, saveSnapshot: true });
  assert.equal((await save(change(bank, "2500"))).status, 200);
  assert.equal((await save(change(wallet, "600"))).status, 200);
  const latest = await load();
  assert.equal(latest.metrics.totalFundsCents, 310000);
  assert.equal(latest.snapshots[0].net_worth_cents, 310000);
  const current = latest.fundAccounts.find(f => f.id === wallet.id);
  assert.equal((await save(change(current, "1900"), change(bank, "1"))).status, 409);
  assert.equal((await load()).metrics.totalFundsCents, 310000);
  assert.equal((await save(change(current, ""))).status, 400);
});

test("旧行情保留参考市值，当日汇总与自动快照不重复计算收益", async t => {
  const { load, user } = await sampleLedger(t);
  const db = await getDb();
  const date = getLocalDateString();
  const oldDate = new Date(Date.parse(date) - 86400000).toISOString().slice(0,10);
  await db.run("UPDATE fund_accounts SET ticker='000001',shares=1000,auto_sync=1 WHERE user_id=? AND category='fund'",[user.id]);
  t.after(resetMarketStateForTesting);
  setMarketFetchForTesting(async () => new Response(`jsonpgz({"fundcode":"000001","dwjz":"1.00","gsz":"1.05","gszzl":"5","gztime":"${oldDate} 15:00"});`));
  await runAutoDailySnapshots(date);
  const result = await load();
  assert.equal(result.metrics.fundBalanceCents,105000);
  assert.equal(result.metrics.dailyInvestmentPnlCents,0);
  assert.equal(result.metrics.staleInvestmentCount,1);
  assert.equal(result.snapshots[0].daily_investment_pnl_cents,0);
});

function preReviewBackup(data) {
  delete data.archiveRuns;
  delete data.counts.archiveRuns;
  delete data.homeLayout;
  delete data.reviewGoals;
  delete data.counts.reviewGoals;
  return data;
}

function preCycleBackup(data) {
  preReviewBackup(data);
  for (const key of ["recurringRules", "billCycles", "entryTemplates", "statementBatches", "statementRows", "investmentEvents", "itemEvents", "valuationChanges"]) {
    delete data[key];
    delete data.counts[key];
  }
  for (const p of data.billPlans) {
    for (const key of ["rule_id", "cycle_month", "customized", "remind_days"]) delete p[key];
  }
  return data;
}

test("设备备份沿用当前账本校验，过期页面无法导出、预检或覆盖其他账本", async t => {
  const { client, post, load } = await sampleLedger(t);
  const { user, ledgerVersion } = await load();
  const stale = { "X-Ledger-Owner":String(user.id+1) };
  const url = "/api/export?format=json";
  assert.equal((await client.request(url,{ extraHeaders:stale })).status,401);
  const result = await client.request(url,{ extraHeaders:{ "X-Ledger-Owner":String(user.id) } });
  assert.equal(result.status,200);
  assert.equal(result.headers.get("cache-control"),"no-store");
  const compact = Buffer.from(JSON.stringify(result.data));
  const task = await stagedFile(post,compact);
  assert.equal((await task.chunk(0)).status,200);
  const stalePost = (action,body) => client.request("/api/import/"+action,{ method:"POST",body,extraHeaders:stale });
  assert.equal((await stalePost("preview",{upload:task.upload})).status,401);
  const check = await post("import/preview",{upload:task.upload});
  assert.equal(check.status,200);
  assert.equal((await stalePost("commit",{upload:task.upload,proof:check.data.proof})).status,401);
  assert.equal((await load()).ledgerVersion,ledgerVersion);
  assert.equal((await client.request("/api/restore-point")).data.createdAt,null);
  await post("import/cancel",{upload:task.upload});
});

test("备份预检、缺失字段、压缩恢复与覆盖前副本", async t => {
  const { client, post, load } = await sampleLedger(t);
  const backup = (await client.request("/api/export?format=json")).data;
  const { checksum, counts, schemaVersion, monthlyBudgets, billPlans, billPayments, reserveCents, cashTransactions, ...legacy } = preCycleBackup(structuredClone(backup));
  assert.equal(schemaVersion,12);
  assert.equal(counts.fundAccounts,4);
  assert.equal((await post("expenses",{expense_date:getLocalDateString(),category:"dining",amount_yuan:"28.5"})).status,200);
  assert.equal((await post("import",{...backup,monthlyBudgetCents:1})).status,400);
  assert.equal((await post("import",{...legacy,expenseRecords:undefined})).status,400);
  assert.equal((await post("import?preview=1",legacy)).status,200);
  assert.equal((await load()).metrics.expenseTodayCents,2850);
  const gzip = gzipSync(JSON.stringify(backup)).toString("base64");
  assert.equal((await post("import",{gzip})).status,200);
  assert.equal((await load()).metrics.expenseTodayCents,0);
  const rollback = await client.request("/api/export?format=rollback");
  assert.equal(rollback.data.expenseRecords[0].amount_cents,2850);
  assert.equal((await post("import",rollback.data)).status,200);
  assert.equal((await load()).metrics.expenseTodayCents,2850);
});

test("快照按日历筛选、邻接重算、摘要限量与单独读取明细", async t => {
  const { client, post, load } = await sampleLedger(t);
  const db = await getDb();
  const day = n => new Date(Date.parse(getLocalDateString())-86400000*n).toISOString().slice(0,10);
  for (let n=100;n>=0;n--) {
    if(n===3) continue;
    await db.run("UPDATE fund_accounts SET balance_cents=? WHERE category='debit_card'", [10000-n]);
    await post("snapshots", {snapshot_date:day(n)});
  }
  const home = await load();
  assert.equal(home.snapshots.length,90);
  assert.equal(home.snapshots[0].detail_json,undefined);
  const archive = await load("history&trend=all");
  assert.equal(archive.snapshots.length,100);
  assert.equal(dateRange(archive.snapshots,day(0),7).length,6);
  assert.equal(dateRange(archive.snapshots,day(0),90).length,89);
  const id = archive.snapshots.at(-3).id;
  const single = await client.request("/api/snapshots?id="+id);
  const detail = JSON.parse(single.data.detail_json);
  assert.ok(Array.isArray(detail.funds) && Array.isArray(detail.debts), "快照明细必须保留 JSON 数组");
  assert.equal(detail.funds.length,4);
  assert.equal((await client.request("/api/snapshots?id="+id,{method:"DELETE"})).status,200);
  const next = (await load()).snapshots.at(-2);
  assert.equal(next.prev_snapshot_date,day(4));
  assert.equal(next.net_worth_change_cents,3);
});

const dateOffset = days => new Date(Date.parse(getLocalDateString()) + days * 86400000).toISOString().slice(0, 10);

test("注册初始化 · 默认账户中途写入失败时回滚用户，按原名重试只建立一套账户", async t => {
  const { server,baseUrl } = await startTestServer();
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const db = await getDb(), client = createClient(baseUrl);
  const body = {username:"fixture",password:randomUUID()};
  const register = () => client.request("/api/auth/register",{method:"POST",body});
  db.raw.exec("CREATE TRIGGER stop_seeding BEFORE INSERT ON fund_accounts BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.notEqual((await register()).status,200);
  for (const table of ["users","credit_accounts","fund_accounts","ledger_versions"]) {
    assert.equal((await db.get("SELECT COUNT(*) AS cnt FROM "+table)).cnt,0);
  }
  db.raw.exec("DROP TRIGGER stop_seeding");
  assert.equal((await register()).status,200);
  const ledger = (await client.request("/api/dashboard")).data;
  assert.equal(ledger.creditAccounts.length,2);
  assert.equal(ledger.fundAccounts.length,4);
  assert.equal((await register()).status,409);
});

test("全量导出 · 在账户与流水查询之间发生写入时，CSV 与 JSON 都拒绝混用版本", async t => {
  const { client, user } = await sampleLedger(t);
  const db = await getDb(), all = db.all.bind(db);
  let interrupt;
  t.mock.method(db,"all",async (sql,params)=>{
    const result = await all(sql,params);
    if (interrupt && sql.includes("FROM fund_accounts")) {
      interrupt = false;
      // Another writer updates the account and expense list in one batch.
      await db.batch([
        {sql:"UPDATE fund_accounts SET balance_cents=200 WHERE user_id=? AND category='debit_card'",params:[user.id]},
        {sql:"INSERT INTO daily_expenses(user_id,expense_date,category,amount_cents,created_at) VALUES(?,?,'other',100,?)",
          params:[user.id,getLocalDateString(),getLocalDateString()]},
      ]);
    }
    return result;
  });
  for (const format of ["csv","json"]) {
    interrupt = true;
    const path = "/api/export?format="+format;
    const raced = await client.request(path);
    assert.equal(interrupt,false);
    assert.equal(raced.status,409);
    assert.match(raced.data.error,/账本已变化/);
    assert.equal(raced.headers.get("content-disposition"),null);
    const stable = await client.request(path);
    assert.equal(stable.status,200);
    assert.match(stable.headers.get("content-disposition"),/attachment/);
  }
});

test("回环压缩 · 尊重 gzip 权重与显式禁用，缓存变体和 JSON 解压内容一致", async t => {
  const { client } = await sampleLedger(t);
  for (const path of ["/index.html","/api/dashboard?scope=full"]) {
    const get = encoding => client.request(path,{extraHeaders:{"Accept-Encoding":encoding}});
    const raw = await get("identity");
    assert.equal(raw.status,200);
    assert.equal(raw.headers.get("content-encoding"),null);
    assert.match(raw.headers.get("vary") ?? "",/Accept-Encoding/i);
    for (const encoding of ["br, gzip;q=0","gzip; q=0.000, *;q=1","not-gzip","*;q=0"]) {
      const response = await get(encoding);
      assert.equal(response.headers.get("content-encoding"),null);
      assert.deepEqual(response.data,raw.data);
    }
    for (const encoding of ["GZip; q=0.5, br","*","gzip"]) {
      const response = await get(encoding);
      assert.equal(response.headers.get("content-encoding"),"gzip");
      assert.match(response.headers.get("vary"),/Accept-Encoding/i);
      assert.deepEqual(response.data,raw.data);
    }
  }
  const small = await client.request("/api/sync/version",{extraHeaders:{"Accept-Encoding":"gzip"}});
  assert.equal(small.headers.get("content-encoding"),null);
});

test("重复提交 · 同键同内容返回首次写入编号，不同内容冲突，不同接口独立", async t => {
  const { client, load } = await sampleLedger(t);
  const extraHeaders = {"X-Idempotency-Key":randomUUID()};
  const send = (path,body) => client.request("/api/"+path,{method:"POST",body,extraHeaders});
  const row = {expense_date:getLocalDateString(),category:"other",amount_yuan:"1"};
  const [first, next] = await Promise.all([send("expenses",row),send("expenses",row)]);
  assert.ok(Number.isSafeInteger(first.data.id));
  assert.equal(next.data.id, first.data.id);
  assert.equal([first,next].filter(r=>r.data.deduplicated).length,1);
  assert.equal((await send("expenses",{...row,amount_yuan:"2"})).status,409);
  const bank = await send("fund-accounts",{name:"专用测试",category:"debit_card",balance_yuan:"2"});
  assert.ok(Number.isSafeInteger(bank.data.id));
  const after = await load("full");
  assert.equal(after.expenseRecords.length,1);
  assert.equal(after.fundAccounts.find(r=>r.id===bank.data.id).balance_cents,200);
});

test("重复提交 · 等待首个请求的失败并释放键，修正后仍可提交", async t => {
  const { client, load } = await sampleLedger(t);
  const db = await getDb(), original = db.get.bind(db);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let fail = true;
  t.mock.method(db,"get",async (sql,params)=>{
    if (fail && sql.includes("INSERT INTO daily_expenses")) {
      started.resolve();
      await release.promise;
      throw Error("模拟写入未完成");
    }
    return original(sql,params);
  });
  const extraHeaders = {"X-Idempotency-Key":randomUUID()};
  const body = {expense_date:getLocalDateString(),category:"other",amount_yuan:"1"};
  const send = () => client.request("/api/expenses",{method:"POST",body,extraHeaders});
  const first = send();
  await started.promise;
  const second = send();
  // A subsequent request on this server provides a barrier for the queued retry.
  try { await client.request("/api/sync/version"); } finally { release.resolve(); }
  const results = await Promise.all([first,second]);
  assert.deepEqual(results.map(r=>r.status),[400,400]);
  assert.equal((await load("full")).expenseRecords.length,0);
  fail = false;
  assert.equal((await send()).status,200);
  assert.equal((await load("full")).expenseRecords.length,1);
});

test("组合设置 · 无效字段和事务中途失败都不留下部分设置、估值流水或版本变动", async t => {
  const { client, load } = await sampleLedger(t);
  const patch = body => client.request("/api/settings", { method:"PATCH", body });
  const db = await getDb();
  const before = await load("full");
  const settings = { stockpile_valuation_mode:"market", monthly_budget_yuan:"12.34",
    budget_month:before.today.slice(0,7), reserve_yuan:"5" };
  const unchanged = async () => {
    const after = await load("full");
    assert.equal(after.ledgerVersion, before.ledgerVersion);
    assert.deepEqual(after.user, before.user);
    assert.deepEqual(after.valuationChanges, before.valuationChanges);
    assert.deepEqual(after.monthlyBudgets, before.monthlyBudgets);
    assert.equal(after.forecast.reserveCents, before.forecast.reserveCents);
  };
  for (const invalid of [{reserve_yuan:"1.234"}, {budget_month:"2026-13"},
    {newPassword:randomUUID(), currentPassword:randomUUID()}]) {
    assert.equal((await patch({...settings,...invalid})).status,400);
    await unchanged();
  }
  db.raw.exec("CREATE TRIGGER fail_reserve BEFORE INSERT ON cash_reserves BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.equal((await patch(settings)).status,400);
  await unchanged();
  db.raw.exec("DROP TRIGGER fail_reserve");
  assert.equal((await patch(settings)).status,200);
  const after = await load("full");
  assert.equal(after.user.stockpile_valuation_mode,"market");
  assert.equal(after.valuationChanges.length,1);
  assert.equal(after.metrics.monthlyBudgetCents,1234);
  assert.equal(after.forecast.reserveCents,500);
});

test("旧消费接口 · 创建和编辑校验真实日历日期，写入的记录可以通过备份预检", async t => {
  const { client, post } = await sampleLedger(t);
  const row = {expense_date:"2024-02-29", category:"dining", amount_yuan:"1.01"};
  const created = await post("expenses",row);
  assert.equal(created.status,200);
  for (const expense_date of ["2025-02-29","2026-04-31","2026-13-01"]) {
    const body = {...row,expense_date,id:created.data.id};
    assert.equal((await post("expenses",body)).status,400);
    assert.equal((await client.request("/api/expenses",{method:"PUT",body})).status,400);
    assert.equal((await client.request("/api/dashboard?date="+expense_date)).status,400);
  }
  const exported = (await client.request("/api/export")).data;
  assert.deepEqual(exported.expenseRecords.map(r=>r.expense_date),[row.expense_date]);
  assert.equal((await post("import?preview=1",exported)).status,200);
});

test("人民币输入 · 拒绝隐式取整、错误分组和非十进制输入，保留合法千分位与负收益", async t => {
  const { post, load } = await sampleLedger(t);
  const account = {name:"测试持仓",category:"stock",daily_pnl_yuan:"-0.01"};
  for (const balance_yuan of ["1.005","1,23","1e3","0x20","-0.001",true,["8"]]) {
    assert.equal((await post("fund-accounts",{...account,balance_yuan})).status,400);
  }
  assert.equal((await post("fund-accounts",{...account,balance_yuan:"¥1,234.56"})).status,200);
  const result = (await load()).fundAccounts.find(r=>r.name===account.name);
  assert.equal(result.balance_cents,123456);
  assert.equal(result.daily_pnl_cents,-1);
});

test("按月预算保留旧默认值、零值覆盖和跨年历史，版本迁移可重复启动", async t => {
  const { client, load } = await sampleLedger(t);
  const patch = (budget_month, monthly_budget_yuan) => client.request("/api/settings", {
    method: "PATCH", body: { budget_month, monthly_budget_yuan },
  });
  assert.equal((await patch(undefined, "3000")).status, 200);
  assert.equal((await patch("2026-12", "4500.09")).status, 200);
  assert.equal((await patch("2027-01", "0")).status, 200);
  assert.equal((await patch("2026-13", "20")).status, 400);
  assert.equal((await patch("2026-12", "1.123")).status, 400);
  const budget = async month => (await client.request("/api/dashboard?scope=overview&date=" + month + "-18")).data.metrics.monthlyBudgetCents;
  assert.equal(await budget("2026-12"), 450009);
  assert.equal(await budget("2027-01"), 0);
  assert.equal(await budget("2027-02"), 300000);
  const db = await getDb();
  resetDbForTesting(db.raw);
  assert.equal((await load("expenses")).monthlyBudgets.length, 2);
  assert.equal((await (await getDb()).all("SELECT version FROM schema_migrations WHERE version = 1")).length, 1);
});

test("30 天现金按北京自然日计入逾期、部分还款和应急金，排除重复预留及未来收入", async t => {
  const { client, load, post } = await sampleLedger(t);
  const home = await load();
  const bank = home.fundAccounts.find(r => r.category === "debit_card"), credit = home.creditAccounts[0];
  await post("quick-balances", { funds: [{ id: bank.id, balance_yuan: "18600" }],
    credits: [{ id: credit.id, current_debt_yuan: "3200" }] });
  assert.equal((await load()).forecast.unconfirmedCents, 320000);
  await client.request("/api/settings", { method: "PATCH", body: { reserve_yuan: "6000" } });
  const bill = { kind: "credit", credit_id: credit.id, title: "还款", statement_date: dateOffset(-2),
    due_date: dateOffset(29), amount_yuan: "3500", paid_yuan: "300" };
  const created = await post("bills", bill);
  assert.equal(created.status, 200);
  assert.equal((await post("bills", bill)).status, 400);
  const fixed = { kind: "fixed", title: "房租", due_date: dateOffset(-1), amount_yuan: "4800" };
  assert.equal((await post("bills", fixed)).status, 200);
  assert.equal((await post("bills", { ...fixed, title: "订阅", covered_by: created.data.plan_id, amount_yuan: "99" })).status, 200);
  assert.equal((await post("bills", { ...fixed, covered_by: created.data.plan_id })).status, 400);
  await post("bills", { ...fixed, due_date: dateOffset(30) });
  await post("bills", { ...fixed, title: "工资", kind: "income", due_date: dateOffset(0), amount_yuan: "8000" });
  const { forecast: f } = await load();
  assert.equal(f.availableCents, 460000);
  assert.equal(f.end, dateOffset(29));
  assert.equal(f.expectedCents, 800000);
  assert.equal(f.overdue, 1);
  assert.equal(f.count, 3);
  assert.equal(f.checks.length, 0);
  assert.deepEqual(f, (await load("bills")).forecast);
  for (const body of [{ due_date: "2026-02-30" }, { paid_yuan: "4900" }, { amount_yuan: -1 },
    { covered_by: "nonexistent" }, { kind: "credit", credit_id: 99999 }]) {
    assert.equal((await post("bills", { ...fixed, ...body })).status, 400);
  }
  await client.request("/api/settings", { method: "PATCH", body: { reserve_yuan: "11000" } });
  assert.equal((await load()).forecast.availableCents, -40000);
});

test("信用卡实际还款不重计消费，幂等、过期版本、仅登记和撤销保持余额一致", async t => {
  const { client, load, post } = await sampleLedger(t);
  await post("credit-accounts", { category: "credit_card", bank_or_platform: "测试卡", credit_limit_yuan: "5000", remaining_limit_yuan: "4800" });
  const bank = (await load()).fundAccounts.find(r => r.category === "debit_card");
  await post("quick-balances", { funds: [{ id: bank.id, balance_yuan: "180" }] });
  const credit = (await load()).creditAccounts[0];
  const plan = await post("bills", { kind: "credit", title: "本期还款", due_date: dateOffset(1),
    credit_id: credit.id, amount_yuan: "200" });
  const pay = { plan_id: plan.data.plan_id, payment_id: randomUUID(), revision: 0, mode: "account",
    fund_id: bank.id, fund_revision: 1, credit_revision: credit.revision, amount_yuan: "100" };
  assert.equal((await post("bill-payments", { ...pay, amount_yuan: "200" })).status, 400);
  assert.equal((await post("bill-payments", pay)).status, 200);
  assert.equal((await post("bill-payments", pay)).data.deduplicated, true);
  assert.equal((await post("bill-payments", { ...pay, payment_id: randomUUID() })).status, 409);
  let d = await load("bills");
  assert.equal(d.metrics.netWorthCents, -2000);
  assert.equal(d.metrics.cashBalanceCents, 8000);
  assert.equal(d.metrics.expenseTodayCents, 0);
  assert.equal(d.creditAccounts[0].remaining_limit_cents, 490000);
  assert.equal(d.forecast.creditCents, 10000);
  assert.equal((await post("bill-payments", { plan_id: pay.plan_id, payment_id: randomUUID(),
    revision: 1, mode: "counted", amount_yuan: "100" })).status, 200);
  d = await load("bills");
  assert.equal(d.forecast.creditCents, 0);
  assert.equal(d.metrics.cashBalanceCents, 8000);
  assert.equal(d.metrics.totalDebtCents, 10000);
  assert.equal((await client.request("/api/bill-payments", { method: "DELETE",
    body: { ...pay, revision: 2, fund_revision: 2, credit_revision: 1 } })).status, 200);
  assert.equal((await load()).metrics.cashBalanceCents, 18000);
  assert.equal((await load()).metrics.totalDebtCents, 20000);
  assert.equal((await client.request("/api/credit-accounts?id=" + credit.id, { method: "DELETE" })).status, 400);
});

test("固定支出与实际到账联动，v4 还原重建同名账户关联，旧备份可恢复", async t => {
  const { client, post, load } = await sampleLedger(t);
  const db = await getDb();
  await db.run("UPDATE credit_accounts SET bank_or_platform = '样本', card_alias = ''");
  await db.run("UPDATE fund_accounts SET name = '样本', balance_cents = 80000");
  const before = await load();
  const bank = before.fundAccounts.find(a => a.category === "wechat_pay");
  const base = { title: "月租", amount_yuan: "123.45", due_date: dateOffset(0) };
  const fixed = await post("bills", { ...base, kind: "fixed" });
  const credit = await post("bills", { ...base, kind: "credit", credit_id: before.creditAccounts[1].id });
  await post("bills", { ...base, kind: "fixed", covered_by: credit.data.plan_id });
  const income = await post("bills", { ...base, kind: "income", amount_yuan: "888" });
  const payment = { mode: "account", payment_id: randomUUID(), plan_id: fixed.data.plan_id,
    amount_yuan: "123.45", fund_id: bank.id, fund_revision: 0, revision: 0 };
  assert.equal((await post("bill-payments", payment)).status, 200);
  assert.equal((await post("bill-payments", { ...payment, payment_id: randomUUID(), plan_id: income.data.plan_id,
    amount_yuan: "888", fund_revision: 1 })).status, 200);
  await client.request("/api/settings", { method: "PATCH", body: {
    reserve_yuan: "100", monthly_budget_yuan: "300", budget_month: dateOffset(0).slice(0,7) } });
  const backup = (await client.request("/api/export?format=json")).data;
  // Recreate the fields and checksum of a pre-ledger export.
  preCycleBackup(backup);
  delete backup.checksum;
  delete backup.cashTransactions;
  delete backup.counts.cashTransactions;
  backup.schemaVersion = 4;
  for (const row of backup.fundAccounts) { delete row.ledger_since; delete row.opening_cents; }
  for (const row of backup.expenseRecords) delete row.transaction_id;
  backup.checksum = createHash("sha256").update(JSON.stringify(backup)).digest("hex");
  assert.equal(backup.expenseRecords.length, 1);
  assert.equal((await client.request("/api/expenses?id=" + backup.expenseRecords[0].id, { method: "DELETE" })).status, 404);
  assert.equal((await post("import", backup)).status, 200);
  const after = await load("bills");
  assert.equal(after.metrics.budgetRemainingCents, 17655);
  assert.equal(after.forecast.reserveCents, 10000);
  assert.equal(after.forecast.fixedCents, 0);
  assert.equal(after.billPayments.length, 2);
  assert.notEqual(after.billPayments[0].fund_id, bank.id);
  assert.equal(after.billPayments[0].fund_id, after.fundAccounts.find(a => a.category === "wechat_pay").id);
  assert.equal(after.billPlans.find(p => p.kind === "credit").credit_id, after.creditAccounts[1].id);
  const undo = { ...payment, revision: after.billPlans.find(p => p.plan_id === payment.plan_id).revision, fund_revision: 0 };
  assert.equal((await client.request("/api/bill-payments", { method: "DELETE", body: undo })).status, 200);
  assert.equal((await load()).expenseRecords.length, 0);
  assert.equal((await load()).metrics.cashBalanceCents, 248800);
  const { checksum, monthlyBudgets, billPlans, billPayments, reserveCents, cashTransactions, ...legacy } = backup;
  legacy.schemaVersion = 3;
  legacy.expenseRecords = [];
  legacy.counts.expenseRecords = 0;
  legacy.monthlyBudgetCents = 88800;
  for (const key of ["monthlyBudgets", "billPlans", "billPayments", "cashTransactions"]) delete legacy.counts[key];
  legacy.checksum = createHash("sha256").update(JSON.stringify(legacy)).digest("hex");
  assert.equal((await post("import", legacy)).status, 200);
  const old = await load("bills");
  assert.equal(old.metrics.monthlyBudgetCents, 88800);
  assert.equal(old.billPlans.length, 0);
  assert.equal(old.forecast.reserveCents, 0);
});

test("跨用户关联、篡改的关联备份与过期账户编辑均被拒绝", async t => {
  const { client, load, post, baseUrl } = await sampleLedger(t);
  const second = createClient(baseUrl);
  const other = await second.request("/api/auth/register", { method: "POST", body: { username: "second", password: randomUUID() } });
  assert.equal(other.status, 200);
  const foreign = (await second.request("/api/dashboard")).data;
  const home = await load();
  const bank = home.fundAccounts.find(a => a.category === "debit_card");
  const credit = home.creditAccounts[0];
  const bill = { title: "样本", amount_yuan: "500", kind: "credit", due_date: dateOffset(1) };
  assert.equal((await post("bills", { ...bill, credit_id: foreign.creditAccounts[0].id })).status, 400);
  const { plan_id } = (await post("bills", { ...bill, credit_id: credit.id })).data;
  const payment = { plan_id, payment_id: randomUUID(), revision: 0, credit_revision: 0, fund_revision: 0,
    mode: "account", amount_yuan: "1", fund_id: foreign.fundAccounts.find(f => f.category === "wechat_pay").id };
  assert.equal((await post("bill-payments", payment)).status, 400);
  assert.equal((await second.request("/api/bills", { method: "POST", body: { ...bill, kind: "fixed", covered_by: plan_id } })).status, 400);
  assert.equal((await second.request("/api/bills", { method: "DELETE", body: { plan_id, revision: 0 } })).status, 409);
  await post("quick-balances", { funds: [{id: bank.id, balance_yuan: "1800"}], credits: [{id: credit.id, current_debt_yuan: "500"}] });
  assert.equal((await client.request("/api/fund-accounts", { method: "PUT", body: { ...bank, balance_yuan: "0" } })).status, 409);
  assert.equal((await client.request("/api/credit-accounts", { method: "PUT", body: { ...credit, current_debt_yuan: "0" } })).status, 409);
  const backup = (await client.request("/api/export?format=json")).data;
  delete backup.checksum;
  backup.billPlans[0].credit_id = foreign.creditAccounts[0].id;
  backup.checksum = createHash("sha256").update(JSON.stringify(backup)).digest("hex");
  assert.equal((await post("import?preview=1", backup)).status, 400);
  assert.equal((await post("import", backup)).status, 400);
  const d = await load("bills");
  assert.equal(d.metrics.cashBalanceCents, 180000);
  assert.equal(d.metrics.totalDebtCents, 50000);
  assert.equal(d.billPlans.length, 1);
});

test("结算中途失败整批回滚，重复并发付款仅计一次，撤销幂等", async t => {
  const { client, post, load } = await sampleLedger(t);
  const bank = (await load()).fundAccounts.find(r => r.category === "debit_card");
  await post("quick-balances", { funds: [{id: bank.id, balance_yuan: "100"}] });
  const plan = await post("bills", { kind: "fixed", title: "模拟月费", due_date: dateOffset(0), amount_yuan: "10" });
  const payment = { plan_id: plan.data.plan_id, payment_id: randomUUID(), revision: 0, fund_id: bank.id,
    fund_revision: 1, amount_yuan: "10", mode: "account" };
  const db = await getDb();
  db.raw.exec("CREATE TRIGGER fail_write BEFORE INSERT ON daily_expenses BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await post("bill-payments", payment)).status, 400);
  db.raw.exec("DROP TRIGGER fail_write");
  let d = await load("bills");
  assert.equal(d.metrics.cashBalanceCents, 10000);
  assert.equal(d.billPlans[0].paid_cents, 0);
  assert.equal(d.billPayments.length, 0);
  const requests = await Promise.all([post("bill-payments", payment), post("bill-payments", payment)]);
  assert.ok(requests.some(r => r.status === 200));
  d = await load("bills");
  assert.equal(d.billPayments.length, 1);
  assert.equal(d.metrics.cashBalanceCents, 9000);
  assert.equal(d.metrics.expenseTodayCents, 1000);
  const reverse = () => client.request("/api/bill-payments", { method: "DELETE", body: { ...payment, revision: 1, fund_revision: 2 } });
  assert.equal((await reverse()).status, 200);
  assert.equal((await reverse()).data.deduplicated, true);
  assert.equal((await load()).metrics.cashBalanceCents, 10000);
  assert.equal((await load()).metrics.expenseTodayCents, 0);
});

test("四年隔离样本的总览体积、快照邻接更新以及带计划的压缩备份往返", async t => {
  const { post, load, client, user } = await sampleLedger(t);
  const db = await getDb();
  const today = dateOffset(0);
  for (let i = 0; i < 24; i++) {
    await db.run(`INSERT INTO fund_accounts (user_id,category,name,balance_cents,updated_at) VALUES (?,'other',?,?,?)`,
      [user.id, "模拟现金" + i, 50000 + i, today]);
  }
  await post("bills", { kind: "fixed", title: "模拟缴费", amount_yuan: "55.24", due_date: dateOffset(3) });
  await client.request("/api/settings", { method: "PATCH", body: {
    reserve_yuan: "3100", budget_month: today.slice(0,7), monthly_budget_yuan: "3200",
  } });
  assert.equal((await post("snapshots", { snapshot_date: today })).status, 200);
  const template = await db.get("SELECT * FROM daily_snapshots WHERE user_id = ?", [user.id]);
  const keys = Object.keys(template).filter(k => k !== "id");
  const addSnap = db.raw.prepare(`INSERT INTO daily_snapshots (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`);
  const addExpense = db.raw.prepare(`INSERT INTO daily_expenses (user_id,expense_date,category,amount_cents,created_at)
    VALUES (?,?,'dining',?,?)`);
  const addIncome = db.raw.prepare(`INSERT INTO cash_transactions
    (user_id,transaction_id,kind,mode,posted_on,created_at,amount_cents,category,note,is_large,ledger_delta_cents)
    VALUES (?,?,'income','stats',?,?,6200,'other','模拟收入',0,0)`);
  const addClaim = db.raw.prepare(`INSERT INTO wool_records
    (user_id,item_key,record_date,item_name,type,status,cost_cents,actual_income_cents,actual_pnl_cents,created_at)
    VALUES (?,?,?,'模拟抵扣券','coupon','sold',200,500,300,?)`);
  db.raw.exec("BEGIN");
  for (let i = 1459; i >= 0; i--) {
    const day = dateOffset(-i);
    if (i) {
      const row = { ...template, snapshot_date: day, daily_expense_cents: 5010, daily_income_cents:6200,
        wool_daily_balance_cents:300,
        prev_snapshot_date: i === 1459 ? null : dateOffset(-i-1), net_worth_change_cents: i === 1459 ? null : 0 };
      addSnap.run(...keys.map(k => row[k]));
    }
    for (let n = 0; n < 5; n++) addExpense.run(user.id, day, 1000 + n, day);
    addIncome.run(user.id, "income-sample-"+i, day, day);
    addClaim.run(user.id, "legacy-wool_records-"+i, day, day);
  }
  db.raw.exec("COMMIT");
  db.raw.exec(`CREATE TEMP TABLE adjusted (id INTEGER);
    CREATE TEMP TRIGGER count_adjustments AFTER UPDATE OF net_worth_change_cents ON daily_snapshots
    BEGIN INSERT INTO adjusted VALUES (NEW.id); END`);
  await post("snapshots", { snapshot_date: today });
  assert.equal((await db.get("SELECT COUNT(*) AS cnt FROM adjusted")).cnt, 1);
  const home = await load();
  const bytes = Buffer.byteLength(JSON.stringify(home));
  assert.ok(bytes < 200 * 1024);
  assert.equal(home.expenseRecords.length,5);
  assert.equal(home.woolRecords.length,0);
  assert.equal(home.cashTransactions,undefined);
  assert.equal(home.snapshots.length,90);
  const started = performance.now();
  const primary = await load("overview&navigation=1");
  const elapsed = Math.round(performance.now() - started);
  const bundledBytes = Buffer.byteLength(JSON.stringify(primary));
  assert.ok(bundledBytes < 250*1024);
  assert.ok(primary.navigation.expenses.expenseRecords.length + primary.navigation.expenses.cashTransactions.length <= 10);
  assert.equal(primary.ledgerVersion, home.ledgerVersion);
  t.diagnostic(`4-year ledger: overview ${bytes} B, primary tabs ${bundledBytes} B, loopback ${elapsed} ms`);
  const sizes = [];
  for (const [scope,params,total,key] of [
    ["history","",1460,"snapshots"],["wool","&status=sold&q=模拟抵扣",1460,"woolRecords"],
    ["expenses","&kind=expense&category=dining",7300,"expenseRecords"],
    ["expenses","&kind=income&q=模拟收入",1460,"cashTransactions"],
  ]) {
    const query = "range=all"+params;
    const first = await load(scope+"&page=1&"+query);
    const next = await pageOf(client,scope,query+"&page=2");
    const last = await pageOf(client,scope,query+"&page=9999999");
    assert.equal(first.page.total,total);
    assert.equal(last.page.page,total/10);
    assert.equal(next.page.startIdx,10);
    assert.equal(last.page.endIdx,total);
    assert.equal(last[key].length,10);
    assert.equal(new Set([...first[key],...next[key]].map(r=>r.transaction_id || r.id)).size,20);
    assert.equal(last[key].at(-1)[{snapshots:"snapshot_date",woolRecords:"effective_day",
      expenseRecords:"expense_date",cashTransactions:"posted_on"}[key]],dateOffset(-1459));
    assert.equal(last.fundAccounts,undefined);
    assert.equal(last[key][0].detail_json,undefined);
    if (scope==="history") {
      assert.equal(last.archive.missing,0);
      assert.equal(last.delta,0);
      assert.ok(last.snapshots.every(s=>!s.changes.length && s.first_json===undefined));
    } else if (scope==="wool") assert.equal(last.filteredNet,1460*300);
    else assert.equal(last.page.net,1460*(key==="expenseRecords" ? -5010 : 6200));
    const size = Buffer.byteLength(JSON.stringify(last));
    assert.ok(size < 24*1024);
    sizes.push(key+" "+size);
  }
  t.diagnostic("deep page bytes: "+sizes.join(", "));
  const both = await pageOf(client,"expenses","range=14d&refresh=1");
  assert.equal(both.page.total,84);
  assert.equal(both.page.net,14*1190);
  assert.equal(both.expenseSummary.byDay.length,14);
  assert.equal(both.expenseRecords.length+both.cashTransactions.length,10);
  assert.equal(both.statementRows,undefined);
  assert.equal(both.monthlyBudgets[0].amount_cents,320000);
  const month = dateOffset(-70).slice(0,7), days = new Date(Date.parse(month+"-01"));
  days.setUTCMonth(days.getUTCMonth()+1,0);
  const old = await pageOf(client,"expenses","range=month&month="+month);
  assert.equal(old.page.total,days.getUTCDate()*6);
  assert.equal(old.expenseSummary.income.total_cents,days.getUTCDate()*6200);
  assert.equal(old.expenseSummary.categories[0].total_cents,days.getUTCDate()*5010);
  const empty = await pageOf(client,"wool","q=无此名称&page=99");
  assert.equal(empty.page.total,0);
  assert.equal(empty.page.page,1);
  assert.equal(empty.filteredNet,0);
  const context = await load("statements");
  assert.equal(context.expenseRecords.length,7300);
  assert.equal(context.cashTransactions.length,1460);
  assert.equal(context.expenseRecords[0].user_id,undefined);
  const backup = (await client.request("/api/export?format=json")).data;
  assert.equal(backup.fundAccounts.length + backup.creditAccounts.length, 30);
  assert.equal(backup.snapshots.length, 1460);
  assert.equal(backup.expenseRecords.length, 7300);
  const size = Buffer.byteLength(JSON.stringify(backup));
  t.diagnostic(`overview ${bytes} bytes, backup ${size} bytes, 1 neighbor adjustment`);
  const gzip = gzipSync(JSON.stringify(backup)).toString("base64");
  assert.equal((await post("import", { gzip })).status, 200);
  // Lose the browser state after the first chunk and the HTTP response
  // after commit. Neither retry may overwrite the original rollback point.
  const file = Buffer.from(JSON.stringify(backup,null,2));
  assert.ok(file.length > 5*1024*1024);
  const stage = await stagedFile(post,file);
  assert.equal((await stage.chunk(0)).status,200);
  assert.equal((await stage.preview()).status,409);
  const resumed = await stagedFile(post,file);
  assert.equal(resumed.upload,stage.upload);
  assert.deepEqual(resumed.received,[0]);
  for (let i = Math.ceil(file.length/PART_BYTES)-1; i > 0; i--) {
    assert.equal((await resumed.chunk(i)).status,200);
  }
  assert.equal((await post("expenses",{expense_date:today,category:"dining",amount_yuan:"11"})).status,200);
  const check = await resumed.preview();
  assert.equal(check.status,200);
  assert.deepEqual(check.data.collections.expenseRecords,{before:7301,after:7300,changed:true});
  const done = await resumed.commit(check.data.proof);
  assert.equal(done.status,200);
  assert.deepEqual((await resumed.commit(check.data.proof)).data,done.data);
  assert.equal((await db.get("SELECT count(*) AS cnt FROM restore_parts")).cnt,0);
  const point = (await client.request("/api/export?format=rollback")).data;
  assert.equal(point.expenseRecords.length,7301);
  assert.equal(point.snapshots.length,1460);
  t.diagnostic(`staged ${file.length} bytes in ${Math.ceil(file.length/PART_BYTES)} chunks`);
  const restored = await load("full");
  assert.deepEqual(restored.forecast, home.forecast);
  assert.equal(restored.metrics.monthlyBudgetCents, 320000);
  assert.equal(restored.fundAccounts.length, 28);
  assert.equal(restored.expenseRecords.reduce((s,r) => s+r.amount_cents,0), 1460*5010);
  assert.equal(restored.cashTransactions.reduce((s,r)=>s+r.amount_cents,0),1460*6200);
  assert.equal(restored.woolRecords.length,1460);
  assert.equal(restored.metrics.woolTotalRealizedPnlCents,1460*300);
  assert.equal(restored.snapshots.length, backup.snapshots.length);
  restored.snapshots.forEach((row, i) => {
    assert.equal(row.snapshot_date, backup.snapshots[i].snapshot_date);
    assert.equal(row.net_worth_cents, backup.snapshots[i].net_worth_cents);
    assert.equal(row.detail_json, backup.snapshots[i].detail_json);
    assert.equal(row.first_json, backup.snapshots[i].first_json);
  });
});

async function stagedFile(post, file, digest = createHash("sha256").update(file).digest("hex")) {
  const start = await post("import/start",{bytes:file.length,digest});
  assert.equal(start.status,200);
  const {upload,partBytes,received} = start.data;
  assert.equal(partBytes,PART_BYTES);
  return {
    upload, received,
    chunk: (index,encoded=file.subarray(index*partBytes,(index+1)*partBytes).toString("base64")) =>
      post("import/chunk",{upload,index,encoded}),
    preview: () => post("import/preview",{upload}),
    commit: proof => post("import/commit",{upload,proof}),
    cancel: () => post("import/cancel",{upload}),
  };
}

test("暂存按用户隔离，重复块只接受相同内容，过期、取消、替换清理分块", async t => {
  const {post,client,baseUrl} = await sampleLedger(t);
  const other = createClient(baseUrl);
  await other.request("/api/auth/register",{method:"POST",body:{username:"fixture2",password:randomUUID()}});
  const data = Buffer.from(JSON.stringify((await client.request("/api/export?format=json")).data));
  const db = await getDb();
  const count = async () => (await db.get("SELECT count(*) AS cnt FROM restore_parts")).cnt;
  const task = await stagedFile(post,data);
  assert.equal((await task.chunk(0)).status,200);
  assert.equal((await task.chunk(0)).status,200);
  assert.equal((await task.chunk(0,Buffer.alloc(data.length).toString("base64"))).status,409);
  assert.equal((await task.chunk(1,"")).status,400);
  assert.equal((await task.chunk(0,"YQ==")).status,400);
  assert.equal((await task.commit(randomUUID())).status,409);
  assert.equal((await other.request("/api/import/preview",{method:"POST",body:{upload:task.upload}})).status,409);
  await other.request("/api/import/cancel",{method:"POST",body:{upload:task.upload}});
  assert.equal(await count(),1);
  const next = await stagedFile(post,data,"0".repeat(64));
  assert.equal(await count(),0);
  assert.equal((await next.chunk(0)).status,200);
  assert.equal((await next.preview()).status,400);
  assert.equal((await next.cancel()).status,200);
  assert.equal(await count(),0);
  const expires = await stagedFile(post,data);
  await expires.chunk(0);
  await db.run("UPDATE restore_uploads SET expires_at=0");
  assert.equal((await expires.preview()).status,409);
  assert.equal(await count(),0);
});

test("预览发现同数修改，确认前和事务起点均检查变化，写到中途失败保留原账本与旧副本", async t => {
  const {post,client,user} = await sampleLedger(t);
  const db = await getDb();
  const backup = (await client.request("/api/export?format=json")).data;
  assert.equal((await post("import",backup)).status,200);
  const prior = async () => (await db.get("SELECT backup_gzip FROM restore_points WHERE user_id=?", [user.id])).backup_gzip;
  const original = await prior();
  const change = () => db.run("UPDATE fund_accounts SET balance_cents=balance_cents+1 WHERE user_id=?",[user.id]);
  await change();
  const stage = await stagedFile(post,Buffer.from(JSON.stringify(backup)));
  await stage.chunk(0);
  const {data:check} = await stage.preview();
  assert.deepEqual(check.collections.fundAccounts,{before:4,after:4,changed:true});
  await change();
  assert.equal((await stage.commit(check.proof)).status,409);
  const attempt = async () => stage.commit((await stage.preview()).data.proof);
  const batch = db.batch;
  db.batch = async rows => {
    if (rows.some(r => r.sql.includes("INSERT INTO restore_points"))) await change();
    return batch(rows);
  };
  try {
    assert.equal((await attempt()).status,409);
  } finally { db.batch = batch; }
  const balance = async () => (await db.get("SELECT SUM(balance_cents) AS total_cents FROM fund_accounts WHERE user_id=?",[user.id])).total_cents;
  const sum = await balance();
  db.raw.exec("CREATE TEMP TRIGGER fail_restore BEFORE INSERT ON credit_accounts BEGIN SELECT RAISE(ABORT,'fixture'); END");
  assert.equal((await attempt()).status,400);
  assert.equal(await balance(),sum);
  assert.ok(await prior()===original);
  db.raw.exec("DROP TRIGGER fail_restore");
  db.raw.exec("CREATE TEMP TRIGGER skip_restore BEFORE INSERT ON credit_accounts BEGIN SELECT RAISE(IGNORE); END");
  assert.equal((await attempt()).status,409);
  assert.equal(await balance(),sum);
  assert.ok(await prior()===original);
  db.raw.exec("DROP TRIGGER skip_restore");
  assert.equal((await attempt()).status,200);
  assert.equal(unpackBackup(await prior()).fundAccounts.reduce((n,r)=>n+r.balance_cents,0),sum);
  assert.equal(await balance(),sum-12);
});

test("分块、解压和预解析请求体边界，重算校验码也不能绕过清单和关联检查", async t => {
  const {post,client} = await sampleLedger(t);
  const backup = (await client.request("/api/export?format=json")).data;
  for (const bytes of [0,-1,1.5,MAX_FILE_BYTES+1]) {
    assert.equal((await post("import/start",{bytes})).status,400);
  }
  assert.equal((await post("import/start",{bytes:MAX_FILE_BYTES})).status,200);
  const huge = {bytes:1,extra:"块".repeat(Math.floor(MAX_PART_BODY/3))};
  assert.equal((await post("import/start",huge)).status,400);
  // Vercel may hand the route an object, string or Buffer instead of a stream.
  const sim = http.createServer((req,res) => {
    if (req.url.includes("import/start")) req.body = [huge,JSON.stringify(huge),Buffer.from(JSON.stringify(huge))][Number(req.headers["x-fixture"])];
    return vercelHandler(req,res);
  });
  await listenForTests(sim);
  t.after(()=>sim.close());
  const edge = createClient("http://127.0.0.1:"+sim.address().port);
  assert.equal((await edge.request("/api/auth/register",{method:"POST",body:{username:"fixture3",password:randomUUID()}})).status,200);
  for (const i of [0,1,2]) assert.equal((await edge.request("/api/import/start",{method:"POST",extraHeaders:{"x-fixture":String(i)}})).status,400);
  const raw = JSON.stringify(backup);
  const gzip = n => gzipSync(raw+" ".repeat(n-Buffer.byteLength(raw))).toString("base64");
  assert.equal((await post("import?preview=1",{gzip:gzip(MAX_RESTORE_BYTES)})).status,200);
  assert.equal((await post("import?preview=1",{gzip:gzip(MAX_RESTORE_BYTES+1)})).status,400);
  for (const damage of [
    b => delete b.expenseRecords,
    b => b.counts.expenseRecords++,
    b => b.counts.unexpected=1,
    b => b.fundAccounts[1].id=b.fundAccounts[0].id,
    b => b.fundAccounts[0].user_id++,
    b => b.fundAccounts[0].name="0".repeat(16),
  ]) {
    const {checksum,...copy} = structuredClone(backup);
    damage(copy);
    copy.checksum=createHash("sha256").update(JSON.stringify(copy)).digest("hex");
    const stage=await stagedFile(post,Buffer.from(JSON.stringify(copy)));
    await stage.chunk(0);
    assert.equal((await stage.preview()).status,400);
  }
  assert.equal((await client.request("/api/restore-point")).data.createdAt,null);
});

async function cashSample(t) {
  const sample = await sampleLedger(t);
  const { load, post, client } = sample;
  const bank = (await load()).fundAccounts.find(f => f.category === "debit_card");
  assert.equal(bank.ledger_since, null);
  assert.equal((await post("quick-balances", { funds: [{ id: bank.id, balance_yuan: "1000", revision: 0 }] })).status, 200);
  const activation = { fund_id: bank.id, fund_revision: 1, ledger_since: dateOffset(0), opening_yuan: "1000" };
  const lunch = { transaction_id: randomUUID(), kind: "expense", category: "dining", note: "午餐",
    posted_on: dateOffset(0), amount_yuan: "28.50", mode: "account", fund_id: bank.id, fund_revision: 2 };
  const undo = (tx, revision) => client.request("/api/transactions", {
    method: "DELETE", body: { transaction_id: tx.transaction_id, fund_revision: revision },
  });
  return { ...sample, activation, lunch, undo, bank };
}

test("智能记账 · 确认前零写入，纠正分类后离线重放和撤销只变动一次余额", async t => {
  const { createEntryAssistant } = await import("../public/js/entry-assistant.js");
  const { entryCommand } = await import("../public/js/components/ledger.js");
  const { entryDraft, editUnsentDraft, reviewDraft } = await import("../public/js/draft-queue.js");
  const { post, load, bank, activation, undo, baseUrl } = await cashSample(t);
  assert.equal((await post("cash-ledger",activation)).status,200);
  const db = await load();
  const live = { userId:db.user.id, serviceUrl:baseUrl, authenticated:true, online:false };
  const book = createEntryAssistant({ ...live, active:()=>true, storage:()=>({getItem:()=>null}),
    load:async()=>({parseLedgerText:(_, {referenceDate}) =>
      ({kind:"expense",date:referenceDate,note:"模拟午餐",amountCents:3560,issues:[]})}) });
  const parse = await book.connect();
  const d = { ...parse("合成单笔，不传原句",db.today).fields, category:"", source:String(bank.id),
    plan:"", target:"", large:false };
  const checked = book.review(d,db);
  assert.equal(checked.requiresManualConfirmation,true);
  assert.equal(checked.category,"dining");
  const command = entryCommand({...d,category:checked.category},db,{transactionId:randomUUID()});
  const draft = entryDraft(live,db,command.body);
  const corrected = editUnsentDraft(draft,draft,d.amount,d.note,"shopping");
  const { candidate } = reviewDraft(corrected,{...live,online:true},db);
  const fund = async () => (await load()).fundAccounts.find(a=>a.id === bank.id);
  assert.equal((await fund()).balance_cents,100000);
  const send = (entry=candidate.entry) => post("sync/entries",{
    owner:live.userId,version:candidate.version,day:candidate.posted_on,entry,probe:false });
  assert.equal((await send()).data.requestId,draft.requestId);
  assert.equal((await send()).data.deduplicated,true);
  assert.equal((await send(draft.entry)).status,409);
  const after = await fund();
  assert.equal(after.balance_cents,96440);
  assert.equal((await undo(candidate.entry,after.revision)).status,200);
  assert.equal((await undo(candidate.entry,after.revision)).data.deduplicated,true);
  assert.equal((await send()).status,409);
  assert.equal((await fund()).balance_cents,100000);
});

test("切页复用 · 仅当前登录、归属、日期和版本一致时省略聚合，写入后返回新数据", async t => {
  const { client, post, activation } = await cashSample(t);
  const url = "/api/dashboard?scope=accounts";
  const {data:before} = await client.request(url);
  const {user:{id}, today, ledgerVersion} = before;
  const headers = {"X-Ledger-Owner":String(id),"X-Dashboard-Version":today + "/" + ledgerVersion};
  const read = (extraHeaders=headers) => client.request(url,{extraHeaders});
  const match = await read();
  assert.deepEqual(match.data,{unchanged:true,owner:id,today,version:ledgerVersion});
  assert.equal(match.headers.get("cache-control"),"no-store");
  assert.equal((await read({...headers,"X-Ledger-Owner":String(id+1)})).status,401);
  assert.equal((await read({"X-Dashboard-Version":headers["X-Dashboard-Version"]})).data.scope,"accounts");
  assert.equal((await read({...headers,"X-Dashboard-Version":"2000-01-01/"+ledgerVersion})).data.scope,"accounts");
  assert.equal((await post("cash-ledger",activation)).status,200);
  const changed = await read();
  assert.equal(changed.data.scope,"accounts");
  assert.ok(changed.data.ledgerVersion > ledgerVersion);
});

test("手机导航 · 一次总览包含同账本默认首屏，不扩大普通查询或导出", async t => {
  const { client, post, load } = await sampleLedger(t);
  const today = getLocalDateString();
  assert.equal((await post("expenses",{expense_date:today,category:"dining",amount_yuan:"28.5"})).status,200);
  const normal = await load("overview");
  assert.equal(normal.navigation,undefined);
  const {data:bundle,headers} = await client.request("/api/dashboard?scope=overview&navigation=1");
  assert.equal(headers.get("cache-control"),"no-store");
  const nav = bundle.navigation;
  assert.deepEqual(Object.keys(nav).sort(),["accounts","bills","expenses","flow"]);
  assert.equal(bundle.ledgerVersion,normal.ledgerVersion);
  assert.equal(nav.expenses.owner,normal.user.id);
  assert.equal(nav.expenses.today,today);
  for (const key of ["accounts","expenses","bills"]) {
    const direct = await load(key === "expenses" ? "expenses&page=1" : key);
    for (const field of Object.keys(nav[key])) assert.deepEqual(nav[key][field],direct[field],key+" "+field);
  }
  const filters = "page=2&range=all&category=transport&q=sample";
  const filtered = await load("overview&navigation=journal&"+filters);
  const direct = await load("expenses&"+filters);
  assert.equal(filtered.navigation.expenses.page.total,0);
  assert.equal(filtered.expenseRecords.length,1);
  for (const [key,value] of Object.entries(filtered.navigation.expenses)) assert.deepEqual(value,direct[key],key);
  const detail = await client.request("/api/pages?scope=expenses&"+filters);
  assert.equal(detail.data.version,filtered.ledgerVersion);
  assert.equal((await load("overview&navigation=1&date="+today)).navigation,undefined);
  assert.equal((await load("bills&navigation=1")).navigation,undefined);
});

test("离线草稿 · 只读探测、跨端版本守卫、并发重放、切换用户及撤销后回执", async t => {
  const { client, post, load, bank, activation, lunch, undo, baseUrl } = await cashSample(t);
  await post("cash-ledger",activation);
  const db = await load();
  const get = () => client.request("/api/sync/version");
  const original = await get();
  const { owner, version, today:day } = original.data;
  assert.equal(original.headers.get("cache-control"),"no-store");
  assert.deepEqual(original.data,{owner:db.user.id, version:db.ledgerVersion, today:db.today});
  const request = { owner, version, day, entry:lunch, probe:false };
  const send = (changes={}, extraHeaders={}) => client.request("/api/sync/entries",{
    method:"POST",body:{...request,...changes},extraHeaders });
  assert.equal((await send({probe:true})).data.found,false);
  assert.equal((await send({owner:owner+1})).status,409);
  assert.equal((await send({},{"X-Ledger-Owner":String(owner+1)})).status,401);
  assert.equal((await send({entry:{...lunch,kind:"refund"}})).status,400);
  assert.equal((await send({entry:{...lunch,posted_on:dateOffset(-1)},day:dateOffset(-1)})).status,400);
  assert.equal((await send({version:version+1})).status,409);
  assert.deepEqual((await get()).data,original.data);
  const other = createClient(baseUrl);
  await other.request("/api/auth/register",{method:"POST",body:{username:"syncOther",password:randomUUID()}});
  assert.equal((await other.request("/api/sync/entries",{method:"POST",body:request})).status,409);
  const beforeOther = (await other.request("/api/sync/version")).data;
  const headers = { "X-Idempotency-Key":randomUUID() };
  const responses = await Promise.all([send({},headers),send({},headers)]);
  assert.ok(responses.every(r => r.status === 200 && r.data.requestId === lunch.transaction_id && r.data.owner === owner));
  assert.equal(responses.filter(r=>r.data.deduplicated).length,1);
  assert.equal((await send({probe:true})).data.deduplicated,true);
  assert.equal((await send({entry:{...lunch,amount_yuan:"12.50"}},headers)).status,409);
  assert.equal((await send({entry:{...lunch,transaction_id:randomUUID(),fund_revision:3}})).status,409);
  assert.deepEqual((await other.request("/api/sync/version")).data,beforeOther);
  assert.ok((await get()).data.version > version);
  const fund = async () => (await load()).fundAccounts.find(a=>a.id === bank.id);
  assert.equal((await fund()).balance_cents,97150);
  assert.equal((await undo(lunch,3)).status,200);
  assert.equal((await send({probe:true})).status,409);
  assert.equal((await send()).status,409);
  assert.equal((await fund()).balance_cents,100000);
});

test("离线草稿 · 账单收付与统计流水核对原日、账单及持久编号", async t => {
  const { post, load } = await sampleLedger(t);
  const plan = await post("bills",{kind:"fixed",title:"样本",amount_yuan:"30",due_date:dateOffset(0)});
  const db = await load("bills");
  const payment = {plan_id:plan.data.plan_id,payment_id:randomUUID(),mode:"counted",amount_yuan:"12.34",revision:0};
  const request = {owner:db.user.id,version:db.ledgerVersion,day:db.today,entry:payment,probe:false};
  const send = changes => post("sync/entries",{...request,...changes});
  assert.equal((await send({day:dateOffset(-1)})).status,409);
  assert.equal((await send({probe:true})).data.found,false);
  assert.equal((await send()).data.requestId,payment.payment_id);
  assert.equal((await send({probe:true})).data.deduplicated,true);
  assert.equal((await send({entry:{...payment,amount_yuan:"15"}})).status,409);
  const after = await load("bills");
  assert.equal(after.billPlans.find(r=>r.plan_id===payment.plan_id).paid_cents,1234);
  const yesterday = dateOffset(-1);
  const entry = {transaction_id:randomUUID(),kind:"income",mode:"stats",posted_on:yesterday,amount_yuan:"1.99"};
  assert.equal((await send({entry,day:yesterday,version:after.ledgerVersion})).status,200);
  assert.equal((await send({entry,day:yesterday,probe:true})).data.deduplicated,true);
});

test("盘点后仅统计午餐，开启流水后午餐扣 28.50，工资到账 8000，不重计消费或改快照", async t => {
  const { client, post, load, bank, activation, lunch, undo } = await cashSample(t);
  await client.request("/api/settings", { method: "PATCH", body: { monthly_budget_yuan: "300" } });
  const base = await load();
  const stats = { ...lunch, transaction_id: randomUUID(), mode: "stats", fund_id: null };
  assert.equal((await post("transactions", stats)).status, 200);
  let d = await load();
  assert.equal(d.metrics.netWorthCents, base.metrics.netWorthCents);
  assert.equal(d.metrics.expenseTodayCents, 2850);
  assert.equal((await post("snapshots", { snapshot_date: dateOffset(0) })).status, 200);
  assert.equal((await post("transactions", { ...lunch, fund_revision: 1 })).status, 400);
  assert.equal((await post("cash-ledger", { ...activation, fund_revision: 0 })).status, 409);
  assert.equal((await post("cash-ledger", { ...activation, opening_yuan: "999" })).status, 409);
  assert.equal((await post("cash-ledger", { ...activation, ledger_since: dateOffset(-1) })).status, 400);
  assert.equal((await post("cash-ledger", activation)).status, 200);
  assert.equal((await post("cash-ledger", activation)).data.deduplicated, true);
  d = await load();
  assert.equal(d.metrics.cashBalanceCents, 100000);
  assert.equal(d.fundAccounts.find(f => f.id === bank.id).opening_cents, 100000);
  assert.equal(d.fundAccounts.filter(f => f.ledger_since).length, 1);
  assert.equal((await post("transactions", { ...lunch, posted_on: dateOffset(-1) })).status, 400);
  assert.equal((await post("transactions", { ...stats, transaction_id: randomUUID(), posted_on: dateOffset(-1) })).status, 200);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
  assert.equal((await post("transactions", lunch)).status, 200);
  d = await load("expenses");
  assert.equal(d.metrics.cashBalanceCents, 97150);
  assert.equal(d.metrics.netWorthCents, base.metrics.netWorthCents - 2850);
  assert.equal(d.forecast.availableCents, base.forecast.availableCents - 2850);
  assert.equal(d.metrics.expenseTodayCents, 5700);
  const remaining = d.metrics.budgetRemainingCents;
  const salary = { ...lunch, transaction_id: randomUUID(), kind: "income", note: "工资", amount_yuan: "8000", fund_revision: 3 };
  assert.equal((await post("transactions", salary)).status, 200);
  d = await load();
  assert.equal(d.metrics.incomeTodayCents, 800000);
  assert.equal(d.metrics.cashBalanceCents, 897150);
  assert.equal(d.metrics.netWorthCents, base.metrics.netWorthCents - 2850 + 800000);
  assert.equal(d.metrics.expenseTodayCents, 5700);
  assert.equal(d.metrics.budgetRemainingCents, remaining);
  assert.equal(d.snapshots[0].net_worth_cents, base.metrics.netWorthCents);
  assert.equal(d.cashTransactions, undefined);
  const csv = (await client.request("/api/export?format=csv")).data;
  const englishCsv = (await client.request("/api/export?format=csv&lang=en")).data;
  assert.match(englishCsv, /Posting start,Opening balance \(CNY\)/);
  assert.ok(englishCsv.includes(salary.transaction_id) && englishCsv.includes("Income,8000.00,Posted to account"));
  assert.equal(englishCsv.split("\n").length, csv.split("\n").length);
  assert.doesNotMatch(englishCsv.split("\n").filter(line => line.startsWith("# ")).join(""), /\p{Script=Han}/u);
  assert.ok(csv.includes("流水生效日,期初余额(元)") && csv.includes(salary.transaction_id) && csv.includes("收入,8000.00,同步账户"));
  assert.equal((await load("expenses")).cashTransactions[0].transaction_id, salary.transaction_id);
  assert.equal((await undo(lunch, 3)).status, 409);
  assert.equal((await undo(lunch, 4)).status, 200);
  assert.equal((await undo(lunch, 4)).data.deduplicated, true);
  assert.equal((await undo(stats)).status, 200);
  d = await load();
  assert.equal(d.metrics.cashBalanceCents, 900000);
  assert.equal(d.metrics.expenseTodayCents, 0);
  assert.equal((await undo(salary, 5)).status, 200);
  assert.equal((await load()).metrics.incomeMonthTotalCents, 0);
  assert.equal((await post("transactions", { ...salary, transaction_id: randomUUID(), mode: "stats", fund_id: null })).status, 200);
  d = await load();
  assert.equal(d.metrics.incomeMonthTotalCents, 800000);
  assert.equal(d.metrics.netWorthCents, base.metrics.netWorthCents);
});

test("单笔现金流水持久幂等、同号冲突、旧接口防绕过与并发撤销回滚", async t => {
  const { load, post, client, activation, lunch, bank, undo } = await cashSample(t);
  await post("cash-ledger", activation);
  const db = await getDb();
  db.raw.exec("CREATE TRIGGER fail_exp BEFORE INSERT ON daily_expenses BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await post("transactions", lunch)).status, 400);
  db.raw.exec("DROP TRIGGER fail_exp");
  assert.equal((await load("expenses")).cashTransactions.length, 0);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
  const send = body => client.request("/api/transactions", {
    method: "POST", body, extraHeaders: { "X-Idempotency-Key": "same-ui-retry" },
  });
  const results = await Promise.all([send(lunch), send(lunch)]);
  assert.deepEqual(results.map(r => r.status), [200, 200]);
  assert.equal(results.filter(r => r.data.deduplicated).length, 1);
  resetDbForTesting(db.raw);
  assert.equal((await send(lunch)).data.deduplicated, true);
  assert.equal((await send({ ...lunch, note: "另一笔" })).status, 409);
  assert.equal((await send({ ...lunch, transaction_id: randomUUID() })).status, 409);
  const d = await load("expenses");
  assert.equal(d.cashTransactions.length, 1);
  assert.equal(d.expenseRecords.length, 1);
  const row = d.expenseRecords[0];
  assert.equal(row.transaction_id, lunch.transaction_id);
  assert.equal((await client.request("/api/expenses?id=" + row.id, { method: "DELETE" })).status, 404);
  assert.equal((await client.request("/api/expenses", { method: "PUT", body: { ...row, amount_yuan: "1" } })).status, 404);
  assert.equal((await post("quick-balances", { funds: [{ id: bank.id, balance_yuan: "2000" }] })).status, 400);
  assert.equal((await client.request("/api/fund-accounts", { method: "PUT", body: {
    id: bank.id, name: "样本", category: "other", balance_yuan: "1000" } })).status, 400);
  assert.equal((await client.request("/api/fund-accounts?id=" + bank.id, { method: "DELETE" })).status, 400);
  db.raw.exec("CREATE TRIGGER fail_del BEFORE DELETE ON daily_expenses BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await undo(lunch, 3)).status, 400);
  db.raw.exec("DROP TRIGGER fail_del");
  assert.equal((await load()).metrics.cashBalanceCents, 97150);
  assert.equal((await load("expenses")).cashTransactions[0].reversed_on, null);
  const reversed = await Promise.all([undo(lunch, 3), undo(lunch, 3)]);
  assert.equal(reversed.filter(r => r.data.deduplicated).length, 1);
  assert.equal((await send(lunch)).status, 409);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
});

test("流水按用户隔离，拒绝投资、越权、未来日期、异常金额与余额不足", async t => {
  const { load, post, baseUrl, activation, lunch } = await cashSample(t);
  const other = createClient(baseUrl);
  await other.request("/api/auth/register", { method: "POST", body: { username: "other", password: randomUUID() } });
  const request = (path, body, method = "POST") => other.request("/api/" + path, { method, body });
  assert.equal((await request("cash-ledger", activation)).status, 400);
  const stock = (await load()).fundAccounts.find(a => a.category === "stock");
  assert.equal((await post("cash-ledger", { ...activation, fund_id: stock.id, fund_revision: 0, opening_yuan: "0" })).status, 400);
  await post("cash-ledger", activation);
  for (const diff of [{ amount_yuan: "1001" }, { amount_yuan: "0" }, { amount_yuan: "1.234" },
    { posted_on: dateOffset(1) }, { posted_on: "2026-02-29" }, { mode: "stats" }, { kind: "repayment" },
    { fund_id: stock.id }, { transaction_id: "short" }]) {
    assert.equal((await post("transactions", { ...lunch, ...diff })).status, 400);
  }
  assert.equal((await post("transactions", lunch)).status, 200);
  assert.equal((await request("transactions", lunch)).status, 400);
  assert.equal((await request("transactions", lunch, "DELETE")).status, 409);
  assert.equal((await request("transactions", { ...lunch, fund_id: null, mode: "stats" })).status, 200);
  assert.equal((await load()).metrics.cashBalanceCents, 97150);
  assert.equal((await other.request("/api/dashboard")).data.metrics.cashBalanceCents, 0);
});

test("v5 同名账户恢复后幂等与撤销有效，篡改流水、期初或关联消费在预检时拒绝", async t => {
  const { client, load, post, activation, bank, lunch, undo } = await cashSample(t);
  const db = await getDb();
  await db.run("UPDATE fund_accounts SET name = '同名样本'");
  await post("cash-ledger", activation);
  await post("transactions", lunch);
  const salary = { ...lunch, transaction_id: randomUUID(), kind: "income", amount_yuan: "8000", note: "工资", fund_revision: 3 };
  await post("transactions", salary);
  const backup = (await client.request("/api/export?format=json")).data;
  delete backup.checksum;
  backup.schemaVersion = 5;
  preCycleBackup(backup);
  for (const c of backup.creditAccounts) { delete c.ledger_since; delete c.opening_cents; delete c.surplus_cents; }
  for (const tx of backup.cashTransactions) {
    for (const key of ["credit_id","to_fund_id","original_id","claim","before_cents","observed_cents",
      "debt_delta_cents","to_delta_cents","refunded_cents","revision"]) delete tx[key];
  }
  backup.checksum = createHash("sha256").update(JSON.stringify(backup)).digest("hex");
  assert.equal(backup.counts.cashTransactions, 2);
  assert.equal((await post("import?preview=1", backup)).status, 200);
  for (const tamper of [
    data => delete data.cashTransactions,
    data => data.cashTransactions[0].fund_id = data.fundAccounts.find(f => f.category === "wechat_pay").id,
    data => data.cashTransactions[0].transaction_id = data.cashTransactions[1].transaction_id,
    data => data.cashTransactions[0].ledger_delta_cents = 0,
    data => data.fundAccounts.find(f => f.ledger_since).opening_cents++,
    data => data.expenseRecords[0].note = "修改",
    data => data.expenseRecords[0].transaction_id = null,
    data => data.expenseRecords[0].amount_cents++,
    data => data.cashTransactions[0].reversed_on = dateOffset(0),
  ]) {
    const data = structuredClone(backup);
    delete data.checksum;
    tamper(data);
    data.checksum = createHash("sha256").update(JSON.stringify(data)).digest("hex");
    assert.equal((await post("import?preview=1", data)).status, 400);
    assert.equal((await post("import", data)).status, 400);
  }
  assert.equal((await load()).metrics.cashBalanceCents, 897150);
  assert.equal((await post("import", backup)).data.restored.cashTransactions, 2);
  const restored = await load("expenses");
  const account = restored.fundAccounts.find(f => f.category === bank.category);
  assert.notEqual(account.id, bank.id);
  assert.equal(restored.cashTransactions.every(tx => tx.fund_id === account.id), true);
  assert.equal(account.balance_cents, 897150);
  assert.equal((await post("transactions", { ...lunch, fund_id: account.id })).data.deduplicated, true);
  assert.equal((await undo(salary, account.revision)).status, 200);
  const after = (await client.request("/api/export?format=json")).data;
  assert.equal((await post("import", after)).status, 200);
  assert.equal((await undo(salary, 0)).data.deduplicated, true);
  assert.equal((await undo(lunch, 0)).status, 200);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
  assert.equal((await load()).metrics.expenseTodayCents, 0);
});

test("迁移旧结算只补明细，开启前付款在开启后撤销，账单和流水关联始终对平", async t => {
  const { load, post, client, bank, activation, undo } = await cashSample(t);
  const plan = { kind: "fixed", title: "月租", amount_yuan: "200", due_date: dateOffset(0) };
  const { plan_id } = (await post("bills", plan)).data;
  const payment = { plan_id, payment_id: randomUUID(), mode: "account", fund_id: bank.id,
    revision: 0, fund_revision: 1, amount_yuan: "200" };
  assert.equal((await post("bill-payments", payment)).status, 200);
  const { raw } = await getDb();
  // Simulate an existing schema v1 installation, including its expense projection.
  dropItemSchema(raw);
  raw.exec(`DROP TABLE investment_events;
    ALTER TABLE fund_accounts DROP COLUMN shares_micros;
    ALTER TABLE fund_accounts DROP COLUMN investment_since;
    ALTER TABLE fund_accounts DROP COLUMN price_kind;
    ALTER TABLE fund_accounts DROP COLUMN pnl_day;
    ALTER TABLE fund_accounts DROP COLUMN price_day;
    ALTER TABLE fund_accounts DROP COLUMN fetched_at;
    ALTER TABLE fund_accounts DROP COLUMN value_change_cents;
    DROP TABLE statement_rows; DROP TABLE statement_batches;
    DROP TABLE bill_cycles; DROP TABLE recurring_rules; DROP TABLE entry_templates;
    DROP TABLE cash_transactions; DROP TABLE checkin_receipts; DROP INDEX idx_expense_transaction;
    ALTER TABLE credit_accounts DROP COLUMN ledger_since;
    ALTER TABLE credit_accounts DROP COLUMN opening_cents;
    ALTER TABLE credit_accounts DROP COLUMN surplus_cents;
    ALTER TABLE daily_expenses DROP COLUMN transaction_id;
    ALTER TABLE fund_accounts DROP COLUMN ledger_since;
    ALTER TABLE fund_accounts DROP COLUMN opening_cents;
    DELETE FROM schema_migrations WHERE version >= 2`);
  resetDbForTesting(raw);
  let d = await load("expenses");
  assert.equal(d.metrics.cashBalanceCents, 80000);
  assert.equal(d.cashTransactions.length, 1);
  assert.equal(d.cashTransactions[0].transaction_id, "bill:" + payment.payment_id);
  assert.equal(d.expenseRecords[0].transaction_id, d.cashTransactions[0].transaction_id);
  assert.equal((await undo(d.cashTransactions[0], 2)).status, 400);
  assert.equal((await post("cash-ledger", { ...activation, opening_yuan: "800", fund_revision: 2 })).status, 200);
  assert.equal((await client.request("/api/bill-payments", { method: "DELETE",
    body: { ...payment, revision: 1, fund_revision: 3 } })).status, 200);
  const income = (await post("bills", { ...plan, kind: "income", title: "工资" })).data;
  const salary = { ...payment, plan_id: income.plan_id, payment_id: randomUUID(), fund_revision: 4 };
  assert.equal((await post("bill-payments", salary)).status, 200);
  d = await load("expenses");
  assert.equal(d.metrics.cashBalanceCents, 120000);
  assert.equal(d.metrics.incomeMonthTotalCents, 20000);
  assert.equal(d.expenseRecords.length, 0);
  assert.equal(d.cashTransactions.find(tx => tx.reversed_on).ledger_delta_cents, 20000);
  const backup = (await client.request("/api/export?format=json")).data;
  assert.equal((await post("import", backup)).status, 200);
  const restored = await load("bills");
  const rev = restored.billPlans.find(b => b.plan_id === salary.plan_id).revision;
  assert.equal((await client.request("/api/bill-payments", { method: "DELETE",
    body: { ...salary, revision: rev, fund_revision: 0 } })).status, 200);
  d = await load("expenses");
  assert.equal(d.metrics.cashBalanceCents, 100000);
  assert.equal(d.metrics.incomeMonthTotalCents, 0);
  assert.ok(d.cashTransactions.every(tx => tx.reversed_on));
});

async function multiLedger(t) {
  const sample = await cashSample(t);
  const { post, load, client, activation, bank } = sample;
  const today = dateOffset(0);
  const wallet = (await load()).fundAccounts.find(f => f.category === "wechat_pay");
  const card = (await post("credit-accounts", { category: "credit_card", bank_or_platform: "模拟卡",
    credit_limit_yuan: "2000", remaining_limit_yuan: "2000" })).data;
  for (const body of [activation, { fund_id: wallet.id, fund_revision: 0 }, { credit_id: card.id, credit_revision: 0 }]) {
    assert.equal((await post("cash-ledger", { opening_yuan: "0", ledger_since: today, ...body })).status, 200);
  }
  const tx = (kind, amount_yuan, extra = {}) => ({ kind, amount_yuan, posted_on: today, transaction_id: randomUUID(),
    mode: "account", category: "shopping", ...extra });
  const purchase = tx("expense", "100", { credit_id: card.id, credit_revision: 1 });
  const transfer = tx("transfer", "500", { fund_id: bank.id, fund_revision: 2, to_fund_id: wallet.id, to_fund_revision: 1 });
  const repay = tx("repayment", "100", { fund_id: bank.id, fund_revision: 2, credit_id: card.id, credit_revision: 2 });
  const save = body => post("transactions", body);
  const reverse = (record, versions = {}) => client.request("/api/transactions", {
    method: "DELETE", body: { transaction_id: record.transaction_id, ...versions },
  });
  const backup = async () => (await client.request("/api/export?format=json")).data;
  return { ...sample, today, wallet, card, tx, purchase, transfer, repay, save, reverse, backup };
}

test("路线图第 4 节逐笔核对现金、负债、净资产、消费、收入及双边撤销", async t => {
  const { save, load, reverse, lunch, purchase, repay, transfer, tx } = await multiLedger(t);
  const verify = async (cash, debt, worth, spent, income = 0) => {
    const { metrics: m } = await load();
    assert.deepEqual([m.cashBalanceCents, m.totalDebtCents, m.netWorthCents, m.expenseTodayCents, m.incomeTodayCents],
      [cash, debt, worth, spent, income]);
  };
  assert.equal((await save(tx("expense", "28.50", { mode: "stats", category: "dining" }))).status, 200);
  await verify(100000, 0, 100000, 2850);
  assert.equal((await save(lunch)).status, 200);
  await verify(97150, 0, 97150, 5700);
  assert.equal((await save(purchase)).status, 200);
  await verify(97150, 10000, 87150, 15700);
  assert.equal((await save({ ...repay, fund_revision: 3 })).status, 200);
  await verify(87150, 0, 87150, 15700);
  assert.equal((await save({ ...transfer, fund_revision: 4 })).status, 200);
  await verify(87150, 0, 87150, 15700);
  const state = await load("expenses");
  assert.equal(state.fundAccounts.find(f => f.id === transfer.to_fund_id).balance_cents, 50000);
  assert.equal(state.fundAccounts.find(f => f.id === transfer.fund_id).balance_cents, 37150);
  const salary = tx("income", "8000", { fund_id: transfer.fund_id, fund_revision: 5 });
  assert.equal((await save(salary)).status, 200);
  await verify(887150, 0, 887150, 15700, 800000);
  assert.equal((await reverse(transfer, { fund_revision: 6, to_fund_revision: 2 })).status, 200);
  assert.equal((await reverse(repay, { fund_revision: 7, credit_revision: 3 })).status, 200);
  await verify(897150, 10000, 887150, 15700, 800000);
  assert.equal((await reverse(purchase, { credit_revision: 4 })).status, 200);
  await verify(897150, 0, 897150, 5700, 800000);
});

test("信用账单部分还款、还清后原路退款形成溢缴款，恢复后可以撤销", async t => {
  const { post, save, load, reverse, tx, purchase, bank, card, client, backup, today } = await multiLedger(t);
  assert.equal((await save(purchase)).status, 200);
  const plan = (await post("bills", { kind: "credit", title: "样本账单", credit_id: card.id, due_date: today, amount_yuan: "100" })).data;
  const payment = { plan_id: plan.plan_id, payment_id: randomUUID(), mode: "account", revision: 0, amount_yuan: "60",
    credit_revision: 2, fund_id: bank.id, fund_revision: 2 };
  const requests = await Promise.all([post("bill-payments", payment), post("bill-payments", payment)]);
  assert.deepEqual(requests.map(r => r.status), [200, 200]);
  assert.equal((await load()).forecast.creditCents, 4000);
  const payment2 = { ...payment, payment_id: randomUUID(), revision: 1, amount_yuan: "40", credit_revision: 3, fund_revision: 3 };
  assert.equal((await post("bill-payments", payment2)).status, 200);
  const refund = tx("refund", "35.50", { original_id: purchase.transaction_id, credit_revision: 4 });
  assert.equal((await save(refund)).status, 200);
  assert.equal((await save(refund)).data.deduplicated, true);
  assert.equal((await save({ ...refund, transaction_id: randomUUID(), credit_revision: 5, amount_yuan: "64.51" })).status, 400);
  assert.equal((await reverse(purchase, { credit_revision: 5 })).status, 400);
  const before = await load("expenses");
  assert.equal(before.metrics.netWorthCents, 93550);
  assert.equal(before.metrics.creditSurplusCents, 3550);
  assert.equal(before.metrics.expenseTodayCents, 6450);
  assert.equal(before.metrics.incomeTodayCents, 0);
  assert.equal(before.forecast.availableCents, 90000);
  assert.equal(before.creditAccounts[0].remaining_limit_cents, 203550);
  assert.equal(before.cashTransactions.filter(t => t.bill_payment_id && t.credit_id === card.id).length, 2);
  const data = await backup();
  assert.equal((await post("import", data)).status, 200);
  assert.equal((await reverse(refund, { credit_revision: 0 })).status, 200);
  const planRevision = (await load("bills")).billPlans[0].revision;
  const undo = () => client.request("/api/bill-payments", { method: "DELETE",
    body: { ...payment2, revision: planRevision, fund_revision: 0, credit_revision: 1 } });
  assert.deepEqual((await Promise.all([undo(), undo()])).map(r => r.status), [200, 200]);
  const after = await load();
  assert.equal(after.metrics.totalDebtCents, 4000);
  assert.equal(after.metrics.cashBalanceCents, 94000);
  assert.equal(after.metrics.expenseTodayCents, 10000);
  assert.equal(after.metrics.netWorthCents, 90000);
  assert.equal((await post("import?preview=1", await backup())).status, 200);
});

test("转账、信用消费的版本冲突、并发、重复编号、账户隔离和中途失败", async t => {
  const { save, transfer, purchase, reverse, load, bank, card, client, baseUrl, backup, post } = await multiLedger(t);
  const db = await getDb();
  for (const bad of [{ to_fund_id: bank.id }, { to_fund_id: null }, { amount_yuan: "1001" }, { mode: "stats" }]) {
    assert.equal((await save({ ...transfer, ...bad })).status, 400);
  }
  assert.equal((await save({ ...purchase, amount_yuan: "2000.01" })).status, 400);
  assert.equal((await save({ ...purchase, credit_revision: 0 })).status, 409);
  assert.equal((await save({ ...transfer, to_fund_revision: 0 })).status, 409);
  const other = createClient(baseUrl);
  await other.request("/api/auth/register", { method: "POST", body: { username: "second", password: randomUUID() } });
  assert.equal((await other.request("/api/transactions", { method: "POST", body: purchase })).status, 400);
  assert.equal((await client.request("/api/credit-accounts?id=" + card.id, { method: "DELETE" })).status, 400);
  assert.equal((await client.request("/api/credit-accounts", { method: "PUT", body: { id: card.id, revision: 1,
    category: "credit_card", bank_or_platform: "样本", credit_limit_yuan: "2000", remaining_limit_yuan: "1" } })).status, 400);
  db.raw.exec("CREATE TRIGGER fail_second BEFORE UPDATE ON fund_accounts WHEN OLD.category = 'wechat_pay' BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await save(transfer)).status, 400);
  db.raw.exec("DROP TRIGGER fail_second");
  assert.equal((await load()).fundAccounts.find(f => f.id === bank.id).balance_cents, 100000);
  const result = await Promise.all([save(transfer), save(transfer)]);
  assert.deepEqual(result.map(r => r.status), [200, 200]);
  assert.equal((await save({ ...transfer, transaction_id: randomUUID() })).status, 409);
  assert.equal(result.filter(r => r.data.deduplicated).length, 1);
  assert.equal((await save({ ...transfer, amount_yuan: "20" })).status, 409);
  assert.equal((await reverse(transfer, { fund_revision: 3, to_fund_revision: 1 })).status, 409);
  const copy = await backup();
  assert.equal((await post("import", copy)).status, 200);
  const cancel = () => reverse(transfer, { fund_revision: 0, to_fund_revision: 0 });
  assert.equal((await Promise.all([cancel(), cancel()])).filter(r => r.data.deduplicated).length, 1);
  assert.equal((await load()).fundAccounts.find(f => f.category === "debit_card").balance_cents, 100000);
});

test("跨月退款按退回日冲减，原月和旧快照不变，统计退款并发不能超退", async t => {
  const { tx, save, reverse, backup, post, load, client, today } = await multiLedger(t);
  const previous = new Date(Date.parse(today.slice(0, 7) + "-01") - 86400000).toISOString().slice(0,10);
  const original = tx("expense", "100", { mode: "stats", posted_on: previous, is_large: true });
  assert.equal((await save(original)).status, 200);
  const old = async () => (await client.request("/api/dashboard?date=" + previous)).data;
  assert.equal((await old()).metrics.expenseMonthTotalCents, 10000);
  await post("quick-balances", { saveSnapshot: true });
  const refund = tx("refund", "58.23", { mode: "stats", original_id: original.transaction_id });
  const another = { ...refund, transaction_id: randomUUID() };
  const results = await Promise.all([save(refund), save(another)]);
  assert.equal(results.filter(r => r.status === 200).length, 1);
  const first = results[0].status === 200 ? refund : another;
  const last = { ...refund, amount_yuan: "41.77", transaction_id: randomUUID() };
  assert.equal((await save(last)).status, 200);
  assert.equal((await save({ ...last, transaction_id: randomUUID(), amount_yuan: "0.01" })).status, 400);
  const view = await load();
  assert.equal(view.metrics.expenseMonthTotalCents, -10000);
  assert.equal(view.metrics.expenseMonthRegularCents, 0);
  assert.equal(view.metrics.netWorthCents, 100000);
  assert.equal(view.snapshots[0].daily_expense_cents, 0);
  assert.equal((await old()).metrics.expenseMonthTotalCents, 10000);
  assert.equal((await post("import", await backup())).status, 200);
  assert.equal((await reverse(first)).status, 200);
  assert.equal((await reverse(last)).status, 200);
  assert.equal((await reverse(original)).status, 200);
  assert.equal((await post("import?preview=1", await backup())).status, 200);
});

test("同批盘点多端冲突、整批回滚、持久重试、遗漏收支和调整证据随备份保留", async t => {
  const { post, load, today, bank, wallet, card, reverse, backup } = await multiLedger(t);
  const db = await getDb();
  const batch = { batch_id: randomUUID(), posted_on: today, funds: [
    { id: bank.id, revision: 2, balance_yuan: "977.20", claim: "missing", category: "dining", note: "漏记午餐" },
    { id: wallet.id, revision: 1, balance_yuan: "60", claim: "adjustment", note: "核对零钱" },
    { id: (await load()).fundAccounts.find(f => f.category === "stock").id, revision: 0, balance_yuan: "100" },
  ], credits: [{ id: card.id, revision: 1, remaining_limit_yuan: "1970", claim: "missing", note: "漏记车费", category: "transport" }] };
  const send = body => post("quick-balances", body);
  assert.equal((await send({ ...batch, credits: [{ ...batch.credits[0], revision: 0 }] })).status, 409);
  assert.equal((await send({ ...batch, credits: [{ ...batch.credits[0], claim: null }] })).status, 400);
  db.raw.exec("CREATE TRIGGER fail_check BEFORE INSERT ON checkin_receipts BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await send(batch)).status, 400);
  db.raw.exec("DROP TRIGGER fail_check");
  assert.equal((await load()).metrics.netWorthCents, 100000);
  assert.equal((await load("expenses")).cashTransactions.length, 0);
  const both = await Promise.all([send(batch), send(batch)]);
  assert.deepEqual(both.map(r => r.data.changed), [4, 4]);
  assert.equal(both.filter(r => r.data.deduplicated).length, 1);
  resetDbForTesting(db.raw);
  assert.equal((await send(batch)).data.deduplicated, true);
  assert.equal((await send({ ...batch, credits: [] })).status, 409);
  const d = await load("expenses");
  assert.equal(d.metrics.expenseTodayCents, 5280);
  assert.equal(d.metrics.incomeTodayCents, 0);
  assert.equal(d.metrics.netWorthCents, 110720);
  assert.equal(d.cashTransactions.length, 3);
  const adjustment = d.cashTransactions.find(r => r.claim === "adjustment");
  assert.deepEqual([adjustment.before_cents, adjustment.observed_cents, adjustment.note], [0, 6000, "核对零钱"]);
  const data = await backup();
  assert.equal((await post("import", data)).status, 200);
  assert.equal((await reverse(adjustment, { fund_revision: 0 })).status, 200);
  assert.equal((await load()).metrics.netWorthCents, 104720);
  assert.equal((await post("import?preview=1", await backup())).status, 200);
});

test("v6 预检逐笔验证转入方、信用欠款、退款原单和冲减明细，拒绝串户", async t => {
  const { save, transfer, tx, purchase, backup, post, load, card, bank, client } = await multiLedger(t);
  assert.equal((await save(purchase)).status, 200);
  assert.equal((await save(transfer)).status, 200);
  const refund = tx("refund", "40", { original_id: purchase.transaction_id, credit_revision: 2 });
  assert.equal((await save({ ...refund, credit_id: card.id, fund_id: bank.id })).status, 400);
  assert.equal((await save(refund)).status, 200);
  const data = await backup();
  assert.equal(data.schemaVersion, 12);
  preCycleBackup(data);
  data.schemaVersion = 6;
  delete data.checksum;
  data.checksum = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  for (const tamper of [
    d => d.cashTransactions.find(t => t.kind === "transfer").to_fund_id = bank.id,
    d => d.cashTransactions.find(t => t.kind === "transfer").to_delta_cents++,
    d => d.creditAccounts[0].current_debt_cents++,
    d => d.cashTransactions.find(t => t.kind === "expense").refunded_cents--,
    d => d.cashTransactions.find(t => t.kind === "refund").original_id = transfer.transaction_id,
    d => d.expenseRecords.find(e => e.amount_cents < 0).amount_cents++,
  ]) {
    const copy = structuredClone(data);
    delete copy.checksum;
    tamper(copy);
    copy.checksum = createHash("sha256").update(JSON.stringify(copy)).digest("hex");
    assert.equal((await post("import?preview=1", copy)).status, 400);
    assert.equal((await post("import", copy)).status, 400);
  }
  assert.equal((await load()).metrics.netWorthCents, 94000);
  assert.equal((await post("import", data)).status, 200);
  assert.equal((await load()).metrics.netWorthCents, 94000);
  const csv = await client.request("/api/export?format=csv");
  assert.match(csv.data, /原消费编号/);
  assert.match(csv.data, /退款/);
});

test("现金原路退款与固定账单关联，撤销顺序和 v6 证据完整", async t => {
  const { save, tx, bank, post, backup, client, reverse, today, load } = await multiLedger(t);
  const plan = (await post("bills", { title: "模拟固定费", kind: "fixed", amount_yuan: "80", due_date: today })).data;
  const payment = { payment_id: randomUUID(), plan_id: plan.plan_id, revision: 0, fund_id: bank.id,
    mode: "account", fund_revision: 2, amount_yuan: "80" };
  assert.equal((await post("bill-payments", payment)).status, 200);
  const refund = tx("refund", "30", { original_id: "bill:" + payment.payment_id, fund_revision: 3 });
  assert.equal((await save(refund)).status, 200);
  const undo = rev => client.request("/api/bill-payments", { method: "DELETE", body: { ...payment, revision: 1, fund_revision: rev } });
  assert.equal((await undo(4)).status, 400);
  const d = await load("full");
  assert.equal(d.metrics.expenseTodayCents, 5000);
  assert.equal(d.metrics.cashBalanceCents, 95000);
  assert.equal(d.billPlans[0].paid_cents, 8000);
  assert.equal((await post("import?preview=1", await backup())).status, 200);
  assert.equal((await reverse(refund, { fund_revision: 4 })).status, 200);
  assert.equal((await undo(5)).status, 200);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
  assert.equal((await post("import", await backup())).status, 200);
});

test("并发抢同一账户版本只有一方生效，按新版本重试不改旧快照", async t => {
  const { transfer, purchase, post, load, save, bank, wallet, today } = await multiLedger(t);
  await post("quick-balances", { saveSnapshot: true });
  const other = { ...transfer, transaction_id: randomUUID(), amount_yuan: "100" };
  const writes = await Promise.all([save(transfer), save(other)]);
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  const lost = writes[0].status === 409 ? transfer : other;
  const retry = { ...lost, fund_revision: 3, to_fund_revision: 2 };
  assert.equal((await save(retry)).status, 200);
  assert.equal((await save(retry)).data.deduplicated, true);
  assert.equal((await save(purchase)).status, 200);
  const d = await load();
  assert.equal(d.fundAccounts.find(f => f.id === bank.id).balance_cents, 40000);
  assert.equal(d.fundAccounts.find(f => f.id === wallet.id).balance_cents, 60000);
  assert.equal(d.metrics.netWorthCents, 90000);
  assert.equal(d.snapshots.find(s => s.snapshot_date === today).net_worth_cents, 100000);
});

test("非卡信用账户可核对净欠款和溢缴，遗漏收入与调整分别计入，旧端不能覆盖", async t => {
  const { post, load, wallet, today, backup } = await multiLedger(t);
  const credit = (await load()).creditAccounts.find(c => c.category === "huabei");
  await post("cash-ledger", { credit_id: credit.id, credit_revision: 0, ledger_since: today, opening_yuan: "0" });
  const batch = { batch_id: randomUUID(), posted_on: today,
    funds: [{ id: wallet.id, balance_yuan: "20", revision: 1, claim: "missing", note: "模拟结息" }],
    credits: [{ id: credit.id, current_debt_yuan: "-5.20", revision: 1, claim: "adjustment", note: "核对溢缴" }] };
  assert.equal((await post("quick-balances", batch)).status, 200);
  assert.equal((await post("quick-balances", { credits: batch.credits, funds: batch.funds,
    posted_on: today, batch_id: batch.batch_id })).data.deduplicated, true);
  const d = await load();
  assert.equal(d.metrics.incomeTodayCents, 2000);
  assert.equal(d.metrics.creditSurplusCents, 520);
  assert.equal(d.metrics.cashBalanceCents, 102000);
  assert.equal(d.metrics.netWorthCents, 102520);
  assert.equal((await post("quick-balances", { credits: [{ id: credit.id, current_debt_yuan: "0" }] })).status, 400);
  const copy = await backup();
  const bad = structuredClone(copy);
  delete bad.checksum;
  bad.cashTransactions.find(t => t.claim === "adjustment").observed_cents++;
  bad.checksum = createHash("sha256").update(JSON.stringify(bad)).digest("hex");
  assert.equal((await post("import?preview=1", bad)).status, 400);
  assert.equal((await post("import", copy)).status, 200);
});

test("上月真实扣款本月部分退回，恢复同名现金账户后按原路撤销", async t => {
  const { save, tx, lunch, bank, today, load, backup, post, reverse, client } = await multiLedger(t);
  assert.equal((await save(lunch)).status, 200);
  const previous = new Date(Date.parse(today.slice(0, 7) + "-01") - 86400000).toISOString().slice(0, 10);
  // Move the isolated fixture's activation and posting into the previous period.
  const db = await getDb();
  await db.batch([
    { sql: "UPDATE fund_accounts SET name = '同名模拟账户' WHERE category IN ('wechat_pay','debit_card')" },
    { sql: "UPDATE fund_accounts SET ledger_since = ? WHERE id = ?", params: [previous, bank.id] },
    { sql: "UPDATE cash_transactions SET posted_on = ?, created_at = ? WHERE transaction_id = ?",
      params: [previous, previous + " 12:00:00", lunch.transaction_id] },
    { sql: "UPDATE daily_expenses SET expense_date = ? WHERE transaction_id = ?", params: [previous, lunch.transaction_id] },
  ]);
  const refund = tx("refund", "8.25", { original_id: lunch.transaction_id, fund_revision: 3 });
  assert.equal((await save(refund)).status, 200);
  assert.equal((await save({ ...refund, transaction_id: randomUUID(), original_revision: 0, fund_revision: 4 })).status, 409);
  const d = await load();
  assert.equal(d.metrics.cashBalanceCents, 97975);
  assert.equal(d.metrics.expenseMonthTotalCents, -825);
  assert.equal((await client.request("/api/dashboard?date=" + previous)).data.metrics.expenseMonthTotalCents, 2850);
  assert.equal((await post("import", await backup())).status, 200);
  assert.equal((await reverse(refund, { fund_revision: 0 })).status, 200);
  const after = await load();
  assert.equal(after.fundAccounts.find(f => f.category === "debit_card").balance_cents, 97150);
  assert.equal(after.fundAccounts.find(f => f.category === "wechat_pay").balance_cents, 0);
  assert.equal(after.metrics.expenseMonthTotalCents, 0);
  assert.equal((await post("import?preview=1", await backup())).status, 200);
});

const recurring = (today, overrides = {}) => ({
  rule_id: randomUUID(), first_month: today.slice(0, 7), due_day: Number(today.slice(-2)),
  title: "房租", kind: "fixed", amount_yuan: "320", remind_days: 3, ...overrides,
});
const changeRule = (client, method, body) => client.request("/api/recurring", { method, body });
const skipBody = (rule, plan) => ({ rule_id: rule.rule_id, revision: rule.revision,
  plan_id: plan.plan_id, plan_revision: plan.revision, cycle_month: plan.cycle_month });

test("周期按原日锚定月末、闰年与跨年账期，结束日含当天且不受查询日期影响", async t => {
  const { client, post, load } = await sampleLedger(t);
  assert.deepEqual(cycleDates({ due_day: 5, statement_day: 31 }, "2028-01"),
    { due_date: "2028-01-05", statement_date: "2027-12-31" });
  assert.deepEqual(cycleDates({ due_day: 30, statement_day: 31 }, "2028-02"),
    { due_date: "2028-02-29", statement_date: "2028-01-31" });
  const rule = recurring("2024-01-31", { end_date: "2024-03-31" });
  assert.equal((await post("recurring", rule)).status, 200);
  assert.equal((await post("recurring", rule)).data.deduplicated, true);
  assert.equal((await post("recurring", { ...rule, amount_yuan: "300" })).status, 409);
  assert.deepEqual((await load("bills")).billPlans.map(p => p.due_date), ["2024-01-31", "2024-02-29", "2024-03-31"]);
  const other = recurring("2025-01-31", { end_date: "2025-03-30" });
  await post("recurring", other);
  assert.deepEqual((await client.request("/api/dashboard?date=2099-12-01")).data.billPlans.slice(3).map(p => p.due_date),
    ["2025-01-31", "2025-02-28"]);
  for (const invalid of [{ due_day: 0 }, { due_day: 32 }, { due_day: 1.2 }, { end_date: "2024-01-30" },
    { end_date: "2025-02-29" }, { first_month: "2023-00" }, { remind_days: 30 }, { amount_yuan: "0" }, { statement_day: 1 }]) {
    assert.equal((await post("recurring", { ...rule, rule_id: randomUUID(), ...invalid })).status, 400);
  }
  assert.equal((await load("expenses")).cashTransactions.length, 0);
});

test("周期工资到期只提醒，实际到账须确认，重复结算、编辑、停止、恢复和撤销均不重记", async t => {
  const { post, client, load, today, bank, backup } = await multiLedger(t);
  const salary = recurring(today, { title: "工资", kind: "income", amount_yuan: "8000" });
  const requests = await Promise.all([post("recurring", salary), post("recurring", salary)]);
  assert.ok(requests.every(r => r.status === 200));
  let d = await load("bills");
  assert.equal(d.billPlans.length, 3);
  const plan = d.billPlans[0];
  assert.equal(d.forecast.reminderCount, 1);
  assert.equal(d.forecast.nextReminder.days, 0);
  assert.equal(d.forecast.availableCents, 100000);
  assert.equal(d.metrics.incomeMonthTotalCents, 0);
  const payment = { plan_id: plan.plan_id, revision: 0, payment_id: randomUUID(), mode: "account",
    amount_yuan: "8000", fund_id: bank.id, fund_revision: 2 };
  assert.equal((await post("bill-payments", payment)).status, 400);
  assert.equal((await client.request("/api/bills", { method: "PUT", body: {
    ...plan, amount_yuan: "8000", paid_yuan: "8000" } })).status, 400);
  payment.received = true;
  assert.equal((await post("bill-payments", payment)).status, 200);
  assert.equal((await post("bill-payments", payment)).data.deduplicated, true);
  d = await load("bills");
  assert.equal(d.forecast.reminderCount, 0);
  assert.equal(d.metrics.cashBalanceCents, 900000);
  assert.equal(d.metrics.incomeMonthTotalCents, 800000);
  assert.equal((await changeRule(client, "PATCH", skipBody(d.recurringRules[0], d.billPlans[0]))).status, 400);
  const edit = { ...salary, revision: 0, amount_yuan: "8200" };
  assert.equal((await changeRule(client, "PUT", edit)).status, 200);
  assert.equal((await changeRule(client, "PUT", edit)).data.deduplicated, true);
  assert.deepEqual((await load("bills")).billPlans.map(p => p.amount_cents), [800000, 820000, 820000]);
  const stop = { rule_id: salary.rule_id, revision: 1 };
  assert.equal((await changeRule(client, "DELETE", stop)).status, 200);
  assert.equal((await changeRule(client, "DELETE", stop)).data.deduplicated, true);
  assert.equal((await post("recurring", salary)).status, 409);
  assert.equal((await post("import", await backup())).status, 200);
  d = await load("bills");
  assert.equal(d.billPlans.length, 1);
  assert.equal(d.billPayments.length, 1);
  assert.equal(d.metrics.cashBalanceCents, 900000);
  const undo = { ...payment, revision: d.billPlans[0].revision, fund_revision: 0 };
  assert.equal((await client.request("/api/bill-payments", { method: "DELETE", body: undo })).status, 200);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
  assert.equal((await load()).metrics.incomeMonthTotalCents, 0);
  assert.equal((await post("bill-payments", payment)).status, 409);
});

test("房租跳过一次、保留单期调整、缩短或延长周期和跨月补生成，旧版本不能覆盖", async t => {
  const { post, client, load, today, backup, bank } = await multiLedger(t);
  const rule = recurring(today);
  await post("recurring", rule);
  const first = await load("bills");
  const [a,b,c] = first.billPlans;
  const skip = skipBody(first.recurringRules[0], b);
  assert.equal((await client.request("/api/bills", { method: "DELETE", body: b })).status, 400);
  assert.equal((await changeRule(client, "PATCH", skip)).status, 200);
  assert.equal((await changeRule(client, "PATCH", skip)).data.deduplicated, true);
  assert.equal((await changeRule(client, "PUT", { ...rule, revision: 0, amount_yuan: "410" })).status, 409);
  assert.equal((await client.request("/api/bills", { method: "PUT", body: { ...a, amount_yuan: "305" } })).status, 200);
  assert.equal((await changeRule(client, "PUT", { ...rule, revision: 1, amount_yuan: "410" })).status, 200);
  assert.deepEqual((await load("bills")).billPlans.map(p => p.amount_cents), [30500, 41000]);
  assert.equal((await changeRule(client, "PUT", { ...rule, revision: 2, end_date: a.due_date })).status, 200);
  assert.equal((await load("bills")).billPlans.length, 1);
  assert.equal((await changeRule(client, "PUT", { ...rule, revision: 3 })).status, 200);
  const pay = { plan_id: a.plan_id, payment_id: randomUUID(), revision: 1, mode: "account", fund_id: bank.id,
    fund_revision: 2, amount_yuan: "305" };
  assert.equal((await post("bill-payments", pay)).status, 200);
  assert.equal((await post("import", await backup())).status, 200);
  const db = await getDb();
  await Promise.all([ensureRecurring(db, a.user_id, c.due_date), ensureRecurring(db, a.user_id, c.due_date)]);
  const d = await load("full");
  assert.equal(d.billPlans.length, 4);
  assert.equal(d.billPlans.some(p => p.cycle_month === b.cycle_month), false);
  assert.equal(d.billCycles.length, 5);
  assert.equal(d.expenseRecords.length, 1);
  assert.equal(d.cashTransactions.length, 1);
  assert.equal(d.metrics.cashBalanceCents, 69500);
  assert.equal((await post("import?preview=1", await backup())).status, 200);
});

test("跨月信用还款预留和提醒按本期计算，部分还款不计消费，手填同月账单优先", async t => {
  const { save, purchase, load, post, today, card, bank, client, backup } = await multiLedger(t);
  await save(purchase);
  const rule = recurring(today, { kind: "credit", title: "样本卡还款", amount_yuan: "100",
    credit_id: card.id, statement_day: 31, remind_days: 2, end_date: today });
  assert.equal((await post("recurring", rule)).status, 200);
  const d = await load("bills");
  assert.equal(d.forecast.creditCents, 10000);
  assert.equal(d.forecast.nextReminder.kind, "credit");
  assert.equal((await client.request("/api/dashboard?date=" + dateOffset(-3))).data.forecast.reminderCount, 0);
  assert.equal((await client.request("/api/dashboard?date=" + dateOffset(-2))).data.forecast.reminderCount, 1);
  assert.equal((await post("recurring", { ...rule, rule_id: randomUUID() })).status, 400);
  const p = d.billPlans[0];
  const pay = { plan_id: p.plan_id, payment_id: randomUUID(), revision: 0, mode: "account",
    fund_id: bank.id, fund_revision: 2, credit_revision: 2, amount_yuan: "60" };
  assert.equal((await post("bill-payments", pay)).status, 200);
  assert.equal((await post("bill-payments", pay)).data.deduplicated, true);
  assert.equal((await post("import", await backup())).status, 200);
  const next = await load("bills");
  assert.equal(next.forecast.creditCents, 4000);
  assert.equal(next.metrics.expenseTodayCents, 10000);
  assert.equal(next.metrics.cashBalanceCents, 94000);
  assert.equal(next.billPlans[0].credit_id, next.recurringRules[0].credit_id);
  assert.notEqual(next.recurringRules[0].credit_id, card.id);
  const id = next.creditAccounts.find(a => a.id !== next.billPlans[0].credit_id).id;
  await post("bills", { kind: "credit", credit_id: id, title: "手工账单", due_date: today, amount_yuan: "15" });
  assert.equal((await post("recurring", { ...rule, credit_id: id, rule_id: randomUUID() })).status, 200);
  assert.equal((await load("bills")).billPlans.length, 2);
});

test("常用模板仅预填，使用、重试、编辑和删除相互独立，恢复后不会复活已删模板", async t => {
  const { load, post, client, save, today, lunch, bank, card, backup } = await multiLedger(t);
  const item = { ...lunch, template_id: randomUUID(), title: "午餐" };
  const request = (method, body) => client.request("/api/entry-templates", { method, body });
  assert.equal((await request("POST", item)).status, 200);
  assert.equal((await request("POST", item)).data.deduplicated, true);
  assert.equal((await request("POST", { ...item, amount_yuan: "30" })).status, 409);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
  assert.equal((await load()).entryTemplates.length, 1);
  const tx = { ...item, posted_on: today };
  assert.equal((await save(tx)).status, 200);
  assert.equal((await save(tx)).data.deduplicated, true);
  const edit = { ...item, amount_yuan: "35", revision: 0, fund_id: null, credit_id: card.id };
  assert.equal((await request("PUT", edit)).status, 200);
  assert.equal((await request("PUT", { ...edit, title: "午饭" })).status, 409);
  assert.equal((await request("PUT", { ...edit, kind: "income", revision: 1 })).status, 400);
  const salary = { ...item, template_id: randomUUID(), kind: "income", title: "到账", amount_yuan: "8000" };
  assert.equal((await request("POST", salary)).status, 200);
  assert.equal((await post("import", await backup())).status, 200);
  const d = await load("expenses");
  assert.equal(d.cashTransactions.length, 1);
  assert.equal(d.metrics.cashBalanceCents, 97150);
  assert.equal(d.metrics.incomeMonthTotalCents, 0);
  assert.equal(d.entryTemplates.find(t => t.kind === "income").fund_id, d.fundAccounts.find(f => f.category === bank.category).id);
  const template = d.entryTemplates.find(t => t.kind === "expense");
  assert.equal(template.credit_id, d.creditAccounts.find(c => c.bank_or_platform === "模拟卡").id);
  assert.equal((await request("DELETE", template)).status, 200);
  assert.equal((await request("DELETE", template)).data.deduplicated, true);
  assert.equal((await post("import", await backup())).status, 200);
  assert.equal((await load()).entryTemplates.length, 1);
  assert.equal((await request("POST", { ...item, fund_id: null })).status, 409);
  assert.equal((await load()).metrics.cashBalanceCents, 97150);
});

test("周期及模板按用户隔离，错误关联、伪造到账、重复月份和缺失集合均在 v7 预检拒绝", async t => {
  const { load, post, baseUrl, today, bank, card, backup } = await multiLedger(t);
  const rule = recurring(today, { kind: "income" });
  await post("recurring", rule);
  const template = { title: "刷卡", kind: "expense", amount_yuan: "10", template_id: randomUUID(), category: "other", credit_id: card.id };
  await post("entry-templates", template);
  const other = createClient(baseUrl);
  await other.request("/api/auth/register", { method: "POST", body: { username: "otherDemo", password: randomUUID() } });
  const send = (path, method, body) => other.request("/api/" + path, { method, body });
  assert.equal((await send("entry-templates","POST",template)).status, 400);
  assert.equal((await send("recurring","POST",{ ...rule, kind: "credit", credit_id: card.id, statement_day: 1 })).status, 400);
  assert.equal((await send("recurring","DELETE",{ rule_id: rule.rule_id, revision: 0 })).status, 409);
  assert.equal((await other.request("/api/dashboard")).data.billCycles.length, 0);
  const data = await backup();
  for (const tamper of [
    d => delete d.entryTemplates,
    d => d.entryTemplates[0].fund_id = bank.id,
    d => d.recurringRules[0].due_day = 32,
    d => d.billCycles[0].cycle_month = d.billCycles[1].cycle_month,
    d => d.billCycles[0].plan_id = randomUUID(),
    d => d.billPlans[0].paid_cents = 1,
    d => d.billPlans[0].rule_id = null,
    d => d.schemaVersion = 6,
  ]) {
    const copy = structuredClone(data);
    delete copy.checksum;
    tamper(copy);
    copy.checksum = createHash("sha256").update(JSON.stringify(copy)).digest("hex");
    assert.equal((await post("import?preview=1", copy)).status, 400);
    assert.equal((await post("import", copy)).status, 400);
  }
  assert.equal((await load("bills")).billPlans.length, 3);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
});

test("未出账估算不抬高已出账金额，30 天内只为未覆盖欠款补差，同月禁止重复登记", async t => {
  const { post, load, client } = await sampleLedger(t);
  const id = (await load()).creditAccounts[0].id;
  await post("quick-balances", { credits: [{ id, current_debt_yuan: "180" }] });
  const rule = recurring("2024-02-05", { kind: "credit", title: "账期", credit_id: id, amount_yuan: "120",
    statement_day: 20, end_date: "2024-04-05" });
  assert.equal((await post("recurring", rule)).status, 200);
  const forecast = async date => (await client.request("/api/dashboard?scope=overview&date=" + date)).data.forecast;
  const early = await forecast("2024-01-18");
  assert.equal(early.creditCents, 12000);
  assert.equal(early.estimatedCreditCents, 12000);
  assert.equal(early.unconfirmedCents, 6000);
  assert.equal(early.availableCents, -18000);
  assert.equal(early.checks[0].billed, null);
  const issued = await forecast("2024-01-20");
  assert.equal(issued.checks[0].billed, 12000);
  assert.equal(issued.estimatedCreditCents, 0);
  assert.equal(issued.checks[0].reason, "unbilled");
  assert.equal((await post("bills", { kind: "credit", title: "手填", credit_id: id, due_date: "2024-02-06", amount_yuan: "120" })).status, 400);
  const csv = await client.request("/api/export?format=csv");
  assert.match(csv.data, /周期明细/);
  assert.match(csv.data, /2024-02-05,2024-01-20,120.00/);
});

test("周期写入或跳过中途异常整批回滚，过期结算不能让跳过的月份重新入账", async t => {
  const { client, post, load, today, bank } = await multiLedger(t);
  const db = await getDb();
  const rule = recurring(today);
  db.raw.exec("CREATE TRIGGER fail_cycle BEFORE INSERT ON bill_cycles BEGIN SELECT RAISE(ABORT,'模拟生成中断'); END");
  assert.equal((await post("recurring", rule)).status, 400);
  db.raw.exec("DROP TRIGGER fail_cycle");
  const empty = await load("bills");
  assert.equal(empty.billPlans.length + empty.recurringRules.length + empty.billCycles.length, 0);
  assert.equal((await post("recurring", rule)).status, 200);
  const d = await load("bills");
  const p = d.billPlans[0], skip = skipBody(d.recurringRules[0], p);
  db.raw.exec("CREATE TRIGGER fail_remove BEFORE DELETE ON bill_plans BEGIN SELECT RAISE(ABORT,'模拟跳过中断'); END");
  assert.equal((await changeRule(client, "PATCH", skip)).status, 400);
  db.raw.exec("DROP TRIGGER fail_remove");
  const intact = await load("bills");
  assert.deepEqual(intact.billCycles, d.billCycles);
  assert.deepEqual(intact.recurringRules, d.recurringRules);
  assert.deepEqual(intact.billPlans, d.billPlans);
  assert.equal((await changeRule(client, "PATCH", skip)).status, 200);
  assert.equal((await post("bill-payments", { plan_id: p.plan_id, payment_id: randomUUID(), amount_yuan: "320",
    fund_id: bank.id, mode: "account", revision: 0, fund_revision: 2 })).status, 409);
  assert.equal((await post("bills", { ...p, amount_yuan: "320" })).status, 409);
  assert.equal((await load()).metrics.cashBalanceCents, 100000);
  assert.equal((await load("expenses")).cashTransactions.length, 0);
});

async function statementSample(t) {
  const sample = await multiLedger(t);
  const { bank, client, today, post, load } = sample;
  const { readCSV } = await import("../public/js/statement-file.js");
  const { parseStatement, detectHeader, reconcile, confirmedRows } = await import("../public/js/statement.js");
  const rows = readCSV(`银行流水明细
交易日期,摘要,交易金额,流水号
${today},模拟午餐,-28.50,sim-a
${today},模拟工资,8000,sim-b
${dateOffset(-1)},模拟地铁,-2.35,sim-c
${today},模拟咖啡,-10,sim-d`);
  const parsed = await parseStatement(rows,{ ...detectHeader(rows), today });
  const payload = { batch_id: randomUUID(), confirmed: true, source: "bank", fund_id: bank.id, fund_revision: 2,
    rows: confirmedRows(reconcile(parsed,await load("expenses")),today,{ type:"fund" }) };
  const submit = (body = payload) => post("statement-batches",body);
  const revoke = (extra = {}) => client.request("/api/statement-batches", {method:"DELETE",body:{
    batch_id: payload.batch_id, fund_id:bank.id, fund_revision:3, ...extra,
  }});
  return { ...sample,payload,submit,revoke };
}

test("账单导入 · 确认后混合收支只更新一次余额，持久重放、撤销与再次导入", async t => {
  const { load, post, client, bank, submit, revoke, payload, today } = await statementSample(t);
  assert.equal((await load()).statementRows,undefined);
  assert.equal((await submit({...payload,confirmed:false})).status,400);
  assert.equal((await load("expenses")).cashTransactions.length,0);
  await post("snapshots",{ snapshot_date:today });
  const results = await Promise.all([submit(),submit()]);
  assert.deepEqual(results.map(r=>r.status),[200,200]);
  assert.equal(results.filter(r=>r.data.deduplicated).length,1);
  const d = await load("expenses");
  assert.equal(d.statementBatches.length,1);
  assert.equal(d.statementRows.length,4);
  assert.equal(d.cashTransactions.length,4);
  assert.equal(d.expenseRecords.length,3);
  assert.equal(d.metrics.expenseTodayCents,3850);
  assert.equal(d.metrics.incomeTodayCents,800000);
  assert.equal(d.metrics.cashBalanceCents,896150);
  assert.equal(d.fundAccounts.find(f=>f.id===bank.id).revision,3);
  assert.equal(d.snapshots[0].net_worth_cents,100000);
  assert.equal((await submit({...payload,rows:payload.rows.slice(1)})).status,409);
  assert.equal((await submit({...payload,batch_id:randomUUID(),fund_revision:3})).status,409);
  const id = d.cashTransactions[0].transaction_id;
  assert.equal((await client.request("/api/transactions",{method:"DELETE",body:{transaction_id:id,fund_revision:3}})).status,400);
  assert.equal((await revoke({fund_revision:2})).status,409);
  assert.equal((await load()).metrics.cashBalanceCents,896150);
  const undone = await Promise.all([revoke(),revoke()]);
  assert.deepEqual(undone.map(r=>r.status),[200,200]);
  assert.equal(undone.filter(r=>r.data.deduplicated).length,1);
  const after = await load("expenses");
  assert.equal(after.metrics.cashBalanceCents,100000);
  assert.equal(after.metrics.incomeTodayCents,0);
  assert.equal(after.expenseRecords.length,0);
  assert.ok(after.cashTransactions.every(r=>r.reversed_on && !r.ledger_delta_cents));
  assert.ok(after.statementRows.every(r=>!r.active));
  assert.equal((await submit()).status,409);
  assert.equal((await submit({...payload,batch_id:randomUUID(),fund_revision:4})).status,200);
  assert.equal((await load()).metrics.cashBalanceCents,896150);
});

test("账单导入 · 跨用户隔离，预览后新增旧消费和收入必须重新匹配", async t => {
  const { baseUrl, load, post, submit, payload, today } = await statementSample(t);
  const other = createClient(baseUrl);
  await other.request("/api/auth/register",{method:"POST",body:{username:"statementDemo",password:randomUUID()}});
  const send = (method,body) => other.request("/api/statement-batches",{method,body});
  assert.equal((await send("POST",payload)).status,400);
  assert.equal((await post("expenses",{expense_date:today,amount_yuan:"28.50",category:"dining",note:"旧消费"})).status,200);
  assert.equal((await submit()).status,409);
  const first = payload.rows[0];
  first.match_count = 1;
  assert.equal((await submit()).status,400);
  first.allow_similar = true;
  assert.equal((await post("transactions",{transaction_id:randomUUID(),kind:"income",mode:"stats",posted_on:today,amount_yuan:"8000"})).status,200);
  assert.equal((await submit()).status,409);
  Object.assign(payload.rows[1],{match_count:1,allow_similar:true});
  assert.equal((await submit()).status,200);
  assert.equal((await send("DELETE",{batch_id:payload.batch_id})).status,409);
  const stats = {...payload,fund_id:null,rows:payload.rows.map(r=>({...r,mode:"stats",match_count:0}))};
  assert.equal((await send("POST",stats)).status,200);
  assert.equal((await send("DELETE",{batch_id:payload.batch_id})).status,200);
  assert.equal((await load("expenses")).metrics.expenseTodayCents,6700);
  assert.equal((await load("expenses")).statementBatches[0].reversed_on,null);
});

test("账单导入 · 信用联动、原路退款依赖和整批撤销互斥", async t => {
  const { load, save, tx, card, reverse, submit, revoke, payload } = await statementSample(t);
  const batch = {...payload,fund_id:null,credit_id:card.id,credit_revision:1,rows:payload.rows.filter(r=>r.kind==="expense")};
  assert.equal((await submit(batch)).status,200);
  const d = await load("expenses");
  assert.equal(d.metrics.totalDebtCents,3850);
  const original_id = d.cashTransactions.find(r=>r.amount_cents===2850).transaction_id;
  const refund = tx("refund","8.50",{original_id,credit_revision:2});
  assert.equal((await save(refund)).status,200);
  const versions = {fund_id:null,credit_id:card.id,credit_revision:3};
  assert.equal((await revoke(versions)).status,400);
  assert.equal((await load()).metrics.totalDebtCents,3000);
  assert.equal((await reverse(refund,versions)).status,200);
  assert.equal((await revoke({...versions,credit_revision:4})).status,200);
  assert.equal((await load()).metrics.totalDebtCents,0);
  assert.equal((await load("expenses")).expenseRecords.length,0);
});

test("账单导入 · 拒绝坏行、历史扣款、重复标识和已变更版本，注入故障双向整批回滚", async t => {
  const { submit, load, revoke, payload } = await statementSample(t);
  const db = await getDb();
  for (const change of [{ amount_cents:1.25 }, { kind:"refund" }, { posted_on:dateOffset(-1) },
    { posted_on:dateOffset(1) }, { category:"bad" }, { row_key:payload.rows[1].row_key }, { line_no:payload.rows[1].line_no }]) {
    const copy = structuredClone(payload);
    Object.assign(copy.rows[0],change);
    assert.equal((await submit(copy)).status,400);
  }
  assert.equal((await submit({...payload,fund_revision:1})).status,409);
  db.raw.exec("CREATE TRIGGER break_import BEFORE INSERT ON statement_rows WHEN NEW.line_no=6 BEGIN SELECT RAISE(ABORT,'模拟中断'); END");
  assert.equal((await submit()).status,400);
  db.raw.exec("DROP TRIGGER break_import");
  let d = await load("expenses");
  assert.equal(d.statementRows.length+d.statementBatches.length+d.cashTransactions.length+d.expenseRecords.length,0);
  assert.equal(d.metrics.cashBalanceCents,100000);
  assert.equal((await submit()).status,200);
  db.raw.exec("CREATE TRIGGER break_revoke BEFORE DELETE ON daily_expenses WHEN OLD.amount_cents=1000 BEGIN SELECT RAISE(ABORT,'模拟中断'); END");
  assert.equal((await revoke()).status,400);
  db.raw.exec("DROP TRIGGER break_revoke");
  d = await load("expenses");
  assert.equal(d.expenseRecords.length,3);
  assert.ok(d.statementRows.every(r=>r.active));
  assert.equal(d.metrics.cashBalanceCents,896150);
  assert.equal((await revoke()).status,200);
});

test("账单导入 · v8 完整性、恢复后账户重映射与去重，v7 降级恢复清除批次", async t => {
  const { submit, revoke, post, backup, client, payload, load, bank } = await statementSample(t);
  const sign = d => {
    delete d.checksum;
    d.checksum = createHash("sha256").update(JSON.stringify(d)).digest("hex");
    return d;
  };
  const older = await backup();
  preReviewBackup(older).schemaVersion = 7;
  for (const k of ["statementRows","statementBatches","investmentEvents","itemEvents","valuationChanges"]) { delete older[k]; delete older.counts[k]; }
  assert.equal((await submit()).status,200);
  const data = await backup();
  assert.equal(data.schemaVersion,12);
  assert.equal(data.counts.statementRows,4);
  assert.match((await client.request("/api/export?format=csv")).data,/导入明细/);
  for (const change of [
    d=>delete d.statementRows, d=>d.statementBatches[0].row_count++, d=>d.statementRows[0].active=0,
    d=>d.statementRows[0].row_key=d.statementRows[1].row_key, d=>d.statementRows[0].line_no++,
    d=>d.statementBatches[0].source="alipay", d=>d.statementRows[0].transaction_id=randomUUID(),
    d=>{d.statementRows=[];d.statementBatches=[];d.counts.statementBatches=0;d.counts.statementRows=0;},
  ]) {
    const bad = structuredClone(data);
    change(bad);
    assert.equal((await post("import?preview=1",sign(bad))).status,400);
    assert.equal((await post("import",bad)).status,400);
  }
  assert.equal((await load()).metrics.cashBalanceCents,896150);
  const restored = await post("import",data);
  assert.equal(restored.status,200,restored.data.error);
  assert.equal(restored.data.restored.statementBatches,1);
  const newBank = (await load()).fundAccounts.find(f=>f.category===bank.category);
  assert.notEqual(newBank.id,bank.id);
  assert.equal((await submit({...payload,fund_id:newBank.id})).data.deduplicated,true);
  const duplicate = {...payload,batch_id:randomUUID(),fund_id:newBank.id,fund_revision:newBank.revision,
    rows:payload.rows.map(r=>({...r,match_count:1,allow_similar:true}))};
  assert.equal((await submit(duplicate)).status,409);
  assert.equal((await revoke({fund_id:newBank.id,fund_revision:newBank.revision})).status,200);
  assert.equal((await post("import",await backup())).status,200);
  assert.equal((await revoke()).data.deduplicated,true);
  assert.equal((await post("import",sign(older))).status,200);
  const final = await load("expenses");
  assert.equal(final.statementBatches.length+final.statementRows.length+final.cashTransactions.length,0);
  assert.equal(final.metrics.cashBalanceCents,100000);
});

test("账单导入 · 千笔仅统计、整批上限和文本导出，保留其他手工记录", async t => {
  const { post, load, today, client, submit, revoke, payload } = await statementSample(t);
  await post("expenses",{ expense_date:today, category:"other", amount_yuan:"88" });
  const rows = Array.from({length:1000}, (_,i) => ({...payload.rows[0], mode:"stats", amount_cents:i+1,
    note: i === 0 ? "=1+1" : "合成明细", line_no:i+2, row_key:createHash("sha256").update("demo-"+i).digest("hex")}));
  const bulk = {...payload, fund_id:null, rows};
  assert.equal((await submit({...bulk,rows:[...rows,rows[0]]})).status,400);
  assert.equal((await submit(bulk)).status,200);
  const d = await load("expenses");
  assert.equal(d.metrics.expenseTodayCents,509300);
  assert.equal(d.metrics.cashBalanceCents,100000);
  assert.equal(d.statementRows.length,10);
  assert.equal((await load("statements")).statementRows.length,1000);
  const csv = (await client.request("/api/export?format=csv")).data;
  assert.match(csv,/'=1\+1/);
  assert.doesNotMatch(csv,/,=1\+1,/);
  assert.equal((await revoke({fund_id:null})).status,200);
  const final = await load("expenses");
  assert.equal(final.expenseRecords.length,1);
  assert.equal(final.metrics.expenseTodayCents,8800);
});

async function investmentSample(t) {
  const sample = await cashSample(t);
  const { post, load, client, activation } = sample;
  assert.equal((await post("cash-ledger", activation)).status, 200);
  const fund = (await load()).fundAccounts.find(f => f.category === "fund");
  const send = (body, method = "POST") => client.request("/api/investments", { method, body });
  const event = (kind, revision, extra = {}) => ({ event_id: randomUUID(), fund_id: fund.id, fund_revision: revision,
    trade_day: dateOffset(0), kind, ...extra });
  const open = event("opening", 0, { shares: "0", cash_yuan: "0", cost_yuan: "0", trade_day: dateOffset(-3) });
  const accounts = () => load("accounts");
  const save = async row => {
    const r = await send(row);
    assert.equal(r.status, 200, r.data.error);
    return r.data;
  };
  return { ...sample, fund, send, event, open, accounts, save };
}

test("投资 · 整数份额、单价和分位舍入，平均成本结转与清仓不残留尾差", async t => {
  const { fixed, decimal, marketCents, quantize } = await import("../public/js/position.js");
  assert.equal(marketCents(fixed("1"), fixed("1.005",4)),101);
  assert.equal(quantize(1.23455,4),12346);
  assert.equal(decimal(fixed("100.000001")),"100.000001");
  assert.throws(() => fixed("1.0000001"));
  assert.throws(() => fixed("2e3"));
  assert.throws(() => fixed("999999999999999"));
  const { open, save, accounts, event, send } = await investmentSample(t);
  await save(open);
  await save(event("deposit",1,{ amount_yuan:"100" }));
  await save(event("buy",2,{ shares:"1.000001", price:"1.0050",fee_yuan:"0.01" }));
  await save(event("buy",3,{ shares:"1.999999", price:"2",fee_yuan:"0.01" }));
  assert.equal((await accounts()).portfolios[0].cost,503);
  await save(event("sell",4,{ shares:"1", price:"2",fee_yuan:"0.01" }));
  let b = (await accounts()).portfolios[0];
  assert.deepEqual([b.units,b.cost,b.realized,b.unrealized,b.total,b.cash,b.fees],[2000000,335,31,65,96,9696,3]);
  for (const item of [{shares:"2.000001"},{shares:"1.0000001"},{price:"1.00009"},{price:"1e2"},{fee_yuan:"0.001"}]) {
    assert.equal((await send(event("sell",5,{shares:"1",price:"2",...item}))).status,400);
  }
  await save(event("sell",5,{shares:"2",price:"1"}));
  b = (await accounts()).portfolios[0];
  assert.deepEqual([b.units,b.cost,b.realized,b.unrealized,b.total,b.balance],[0,0,-104,0,-104,9896]);
});

test("投资 · 关联出入金、手续费和分红，幂等、版本隔离、撤销与备份恢复", async t => {
  const { open, save, accounts, event, send, bank, client, load, post, baseUrl } = await investmentSample(t);
  const backup = async () => (await client.request("/api/export?format=json")).data;
  const older = await backup();
  const sign = d => {
    delete d.checksum;
    d.checksum = createHash("sha256").update(JSON.stringify(d)).digest("hex");
    return d;
  };
  await save(open);
  const deposit = event("deposit",1,{ cash_id:bank.id,cash_revision:2,amount_yuan:"500" });
  const both = await Promise.all([send(deposit),send(deposit)]);
  assert.deepEqual(both.map(r => r.status),[200,200]);
  assert.equal(both.filter(r => r.data.deduplicated).length,1);
  assert.equal((await send({...deposit,amount_yuan:"400"})).status,409);
  assert.equal((await send(event("deposit",2,{ cash_id:bank.id,cash_revision:2,amount_yuan:"10" }))).status,409);
  assert.equal((await send(event("withdraw",2,{amount_yuan:"501"}))).status,400);
  assert.equal((await send(event("fee",2,{amount_yuan:"1",trade_day:dateOffset(1)}))).status,400);
  assert.equal((await send(event("fee",2,{amount_yuan:"1",trade_day:dateOffset(-4)}))).status,400);
  await save(event("buy",2,{shares:"100",price:"4",fee_yuan:"1"}));
  await save(event("dividend",3,{amount_yuan:"8"}));
  await save(event("fee",4,{amount_yuan:"2"}));
  await save(event("manual",5,{price:"4.25"}));
  const withdrawal = event("withdraw",6,{amount_yuan:"100",cash_id:bank.id,cash_revision:3});
  await save(withdrawal);
  let d = await accounts(), b = d.portfolios[0];
  assert.deepEqual([b.cash,b.value,b.balance,b.realized,b.unrealized,b.total,b.calendar.at(-1).flow],[500,42500,43000,600,2400,3000,40000]);
  assert.deepEqual([d.metrics.netWorthCents,d.metrics.cashBalanceCents,d.metrics.dailyInvestmentPnlCents],[103000,60000,3000]);
  assert.deepEqual([d.metrics.expenseMonthTotalCents,d.metrics.incomeMonthTotalCents],[0,0]);
  assert.equal((await load()).investmentEvents,undefined);
  assert.equal((await client.request("/api/transactions",{method:"DELETE",body:{transaction_id:"inv:"+withdrawal.event_id}})).status,400);
  assert.equal((await send(deposit,"DELETE")).status,409);
  const other = createClient(baseUrl);
  assert.equal((await other.request("/api/auth/register",{method:"POST",body:{username:"virtual_b",password:randomUUID()}})).status,200);
  assert.equal((await other.request("/api/investments",{method:"POST",body:deposit})).status,400);
  assert.deepEqual((await other.request("/api/dashboard?scope=accounts")).data.investmentEvents,[]);
  const data = await backup();
  assert.match((await client.request("/api/export?format=csv")).data,/投资交易与报价/);
  for (const change of [a=>delete a.investmentEvents,a=>a.investmentEvents[1].cash_id=null,
    a=>a.investmentEvents[2].units++,a=>a.investmentEvents[2].seq_no++,a=>a.investmentEvents[4].amount_cents++,
    a=>a.fundAccounts.find(f=>f.investment_since).balance_cents++,a=>a.investmentEvents[0].fund_id=bank.id]) {
    const bad = structuredClone(data); change(bad);
    assert.equal((await post("import?preview=1",sign(bad))).status,400);
  }
  const imported = await post("import",data);
  assert.equal(imported.status,200,imported.data.error);
  d = await accounts();
  const restored = d.investmentEvents.at(-1);
  assert.notEqual(restored.cash_id,bank.id);
  assert.equal(d.portfolios[0].total,3000);
  const undo = {event_id:restored.event_id,fund_id:restored.fund_id,fund_revision:0,cash_revision:0};
  assert.equal((await send(undo,"DELETE")).status,200);
  assert.equal((await send(undo,"DELETE")).data.deduplicated,true);
  assert.equal((await send({...withdrawal,fund_id:restored.fund_id,cash_id:restored.cash_id})).status,409);
  assert.equal((await accounts()).metrics.cashBalanceCents,50000);
  assert.equal((await post("import?preview=1",await backup())).status,200);
  preReviewBackup(older).schemaVersion = 8;
  for (const k of ["investmentEvents","itemEvents","valuationChanges"]) { delete older[k]; delete older.counts[k]; }
  for (const f of older.fundAccounts) for (const k of ["shares_micros","investment_since","price_kind","price_day","fetched_at","value_change_cents","pnl_day"]) delete f[k];
  assert.equal((await post("import",sign(older))).status,200);
  assert.equal((await accounts()).investmentEvents.length,0);
});

test("投资 · 模拟估值、晚到确认净值、重拉、跨日归属、冲突与手工盘点", async t => {
  const { accounts, post, client, fund, open, save, event } = await investmentSample(t);
  t.after(resetMarketStateForTesting);
  const yesterday = dateOffset(-1), today = dateOffset(0);
  let data = {dwjz:"1.00",gsz:"1.05",gztime:yesterday+" 15:00"};
  const quote = () => new Response("jsonpgz("+JSON.stringify({name:"模拟基金",...data})+");");
  setMarketFetchForTesting(async () => quote());
  const sync = async revisions => (await post("market/sync",{force:true,revisions})).data;
  const edit = body => client.request("/api/fund-accounts",{method:"PUT",body:{name:"模拟",category:"fund",id:fund.id,...body}});
  assert.equal((await edit({revision:0,shares:"1000",balance_yuan:"1000",ticker:"000001",auto_sync:true,sync_now:false})).status,200);
  await save({...open,fund_revision:1,shares:"1000",cost_yuan:"950"});
  assert.equal((await sync({[fund.id]:1})).failed,1);
  assert.equal((await sync()).synced,1);
  assert.equal((await sync()).synced,1);
  let d = await accounts(), b = d.portfolios[0];
  assert.deepEqual([b.total,b.calendar.at(-1).pnl,b.mark.kind,d.metrics.dailyInvestmentPnlCents],[10000,5000,"estimate",0]);
  assert.equal(d.investmentEvents.length,2);
  await save(event("manual",4,{price:"1.1"}));
  data = {dwjz:"1.06",jzrq:yesterday};
  assert.equal((await sync()).synced,1);
  d = await accounts(); b = d.portfolios[0];
  assert.deepEqual(b.calendar.map(r=>r.pnl),[0,6000,4000]);
  assert.deepEqual([b.balance,b.mark.kind,b.mark.trade_day,d.metrics.dailyInvestmentPnlCents],[110000,"manual",today,4000]);
  assert.equal(b.calendar[1].priceKind,"confirmed");
  data = {dwjz:"1.00",gsz:"1.08",gztime:yesterday+" 15:10"};
  assert.equal((await sync()).failed,1);
  assert.equal((await post("quick-balances",{funds:[{id:fund.id,revision:6,balance_yuan:"2"}]})).status,400);
  assert.equal((await edit({revision:6,balance_yuan:"2"})).status,409);
  assert.equal((await client.request("/api/fund-accounts?id="+fund.id+"&revision=6",{method:"DELETE"})).status,400);
  data = {dwjz:"2",jzrq:today};
  setMarketFetchForTesting(async () => {
    await save(event("manual",6,{price:"1.12"}));
    return quote();
  });
  assert.equal((await sync()).failed,1);
  assert.equal((await accounts()).portfolios[0].balance,112000);
});

test("投资 · 旧持仓仅市值变化，模拟行情并发、交易和现金双向故障均回滚", async t => {
  const { open, save, bank, accounts, send, event, post, client } = await investmentSample(t);
  t.after(resetMarketStateForTesting);
  const db = await getDb();
  await save(open);
  const deposit = event("deposit",1,{amount_yuan:"500",cash_id:bank.id,cash_revision:2});
  db.raw.exec("CREATE TRIGGER fail_inv BEFORE INSERT ON cash_transactions BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.equal((await send(deposit)).status,400);
  assert.equal((await accounts()).investmentEvents.length,1);
  assert.equal((await accounts()).metrics.cashBalanceCents,100000);
  db.raw.exec("DROP TRIGGER fail_inv");
  await save(deposit);
  db.raw.exec("CREATE TRIGGER fail_inv BEFORE UPDATE ON cash_transactions BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.equal((await send({...deposit,fund_revision:2,cash_revision:3},"DELETE")).status,400);
  assert.equal((await accounts()).investmentEvents.at(-1).reversed_on,null);
  assert.equal((await accounts()).metrics.cashBalanceCents,50000);
  db.raw.exec("DROP TRIGGER fail_inv");
  const row = {category:"fund",name:"模拟",auto_sync:true,ticker:"000002",shares:"1000",sync_now:false};
  const {id} = (await post("fund-accounts",row)).data;
  const quote = () => new Response('jsonpgz({"dwjz":"1","gsz":"1.05","gztime":"'+dateOffset(0)+' 15:00"});');
  setMarketFetchForTesting(async () => quote());
  const sync = async () => (await post("market/sync",{force:true})).data;
  assert.equal((await sync()).synced,1);
  const d = await accounts();
  assert.equal(d.fundAccounts.find(f=>f.id===id).value_change_cents,5000);
  assert.equal(d.metrics.dailyInvestmentPnlCents,0);
  setMarketFetchForTesting(async () => {
    await client.request("/api/fund-accounts",{method:"PUT",body:{...row,id,revision:1,shares:"500",balance_yuan:"420"}});
    return quote();
  });
  assert.equal((await sync()).failed,1);
  assert.equal((await accounts()).fundAccounts.find(f=>f.id===id).balance_cents,42000);
});

test("投资 · 仍能按原有版本删除未关联的普通信用账户", async t => {
  const {client,load} = await sampleLedger(t);
  const c = (await load()).creditAccounts[0];
  const del = revision => client.request("/api/credit-accounts?id="+c.id+"&revision="+revision,{method:"DELETE"});
  assert.equal((await del(c.revision+1)).status,409);
  assert.equal((await del(c.revision)).status,200);
  assert.ok(!(await load()).creditAccounts.some(row=>row.id===c.id));
});

function dropItemSchema(raw) {
  raw.exec(`DROP INDEX idx_history_expenses; DROP INDEX idx_history_cash; DROP INDEX idx_history_claims;
    DROP INDEX idx_history_redeemed; DROP INDEX idx_statement_tx; DROP TABLE archive_runs;
    ALTER TABLE daily_snapshots DROP COLUMN origin; ALTER TABLE daily_snapshots DROP COLUMN revision;
    ALTER TABLE daily_snapshots DROP COLUMN first_json; ALTER TABLE daily_snapshots DROP COLUMN daily_income_cents;
    DELETE FROM schema_migrations WHERE version=9;`);
  raw.exec(`DROP TABLE review_goals; ALTER TABLE users DROP COLUMN home_layout;
    ALTER TABLE users DROP COLUMN home_revision; DELETE FROM schema_migrations WHERE version=8;`);
  raw.exec(`DROP TABLE item_events; DROP TABLE valuation_changes; ALTER TABLE users DROP COLUMN stock_revision;
    DROP INDEX idx_wool_expiry; DELETE FROM schema_migrations WHERE version=7;`);
  for (const table of ["wool_records","stockpile_items"]) {
    raw.exec("DROP INDEX idx_" + table + "_key");
    const extra = table === "wool_records" ? ["redeemed_on","benefit_kind"] : ["received_on","purpose","units","opening_units"];
    for (const field of ["item_key","revision","expires_on","deleted",...extra]) {
      raw.exec("ALTER TABLE " + table + " DROP COLUMN " + field);
    }
  }
}

async function itemSample(t) {
  const base = await cashSample(t);
  const {post,client,load,activation,bank} = base;
  assert.equal((await post("cash-ledger",activation)).status,200);
  const cash = revision => ({cash_id:bank.id,cash_revision:revision});
  const claim = overrides => ({event_id:randomUUID(),record_date:dateOffset(-3),item_name:"样本券",type:"coupon",
    face_value_yuan:"30",cost_yuan:"2",status:"pending",expires_on:dateOffset(0),...overrides});
  const lot = overrides => ({event_id:randomUUID(),name:"合成洗衣液",quantity:"4",unit:"瓶",cost_unit_price_yuan:"25",
    current_unit_price_yuan:"30",received_on:dateOffset(0),expires_on:dateOffset(7),purpose:"resale",...overrides});
  const move = (row,kind,overrides) => ({item_key:row.item_key,revision:row.revision,event_id:randomUUID(),
    kind,quantity:"1",posted_on:dateOffset(0),...overrides});
  const undoItem = (row,id,revision) => client.request("/api/item-events",{method:"DELETE",
    body:{item_key:row.item_key,revision:row.revision,event_id:id,cash_revision:revision}});
  const edit = body => client.request("/api/wool-records",{method:"PUT",body});
  const backup = async () => (await client.request("/api/export?format=json")).data;
  const stock = async () => (await load("stockpile")).stockpileItems[0];
  return {...base,cash,claim,lot,move,undoItem,edit,backup,stock};
}

test("权益 · 到期日含当天、过期次日结转、节省与实收分开，按兑现日归属", async t => {
  const {claim,post,load,edit,undoItem,cash,client} = await itemSample(t);
  const a = claim(), b = claim({expires_on:dateOffset(-1)}), c = claim({expires_on:dateOffset(8)});
  for (const row of [a,b,c]) assert.equal((await post("wool-records",row)).status,200);
  let d = await load("wool");
  assert.equal(d.metrics.woolExpiring,1);
  assert.equal(d.metrics.woolPendingFaceValueCents,6000);
  assert.equal(d.metrics.woolTodayBalanceCents,-200);
  assert.equal(d.woolRecords.find(r=>r.expires_on===dateOffset(-1)).effective_status,"expired");
  assert.equal((await load()).itemEvents,undefined);
  assert.equal((await load()).metrics.woolTodayBalanceCents,-200);
  assert.equal((await post("wool-records",claim({expires_on:dateOffset(-4)}))).status,400);
  const r = d.woolRecords.find(r=>r.expires_on===dateOffset(0));
  const use = {...a,id:r.id,revision:r.revision,event_id:randomUUID(),status:"sold",benefit_kind:"saving",
    actual_income_yuan:"10",redeemed_on:dateOffset(0)};
  assert.equal((await edit({...use,...cash(2)})).status,400);
  assert.equal((await edit({...use,redeemed_on:dateOffset(1)})).status,400);
  assert.equal((await edit({...use,redeemed_on:dateOffset(-4)})).status,400);
  assert.equal((await edit(use)).status,200);
  assert.equal((await edit(use)).data.deduplicated,true);
  d = await load("full");
  assert.equal(d.metrics.woolSavingCents,1000);
  assert.equal(d.metrics.woolCashbackCents,0);
  assert.equal(d.metrics.woolTodayBalanceCents,600);
  assert.equal(d.metrics.cashBalanceCents,100000);
  assert.equal(d.cashTransactions.length,0);
  assert.equal((await client.request("/api/wool-records?id="+r.id+"&revision=1",{method:"DELETE"})).status,400);
  assert.equal((await undoItem({...r,revision:1},use.event_id)).status,200);
  assert.equal((await edit(use)).status,409);
  assert.equal((await edit({...use,event_id:randomUUID(),revision:2,benefit_kind:"cashback",
    redeemed_on:dateOffset(-1),...cash(2)})).status,400);
  const paid = {...use,event_id:randomUUID(),revision:2,benefit_kind:"cashback",...cash(2)};
  const both = await Promise.all([edit(paid),edit(paid)]);
  assert.deepEqual(both.map(x=>x.status),[200,200]);
  d = await load("full");
  assert.equal(d.metrics.woolCashbackCents,1000);
  assert.equal(d.metrics.woolSavingCents,0);
  assert.equal(d.metrics.incomeTodayCents,1000);
  assert.equal(d.metrics.netWorthCents,101000);
  assert.equal(d.cashTransactions.length,1);
  assert.equal((await client.request("/api/transactions",{method:"DELETE",body:{transaction_id:"perk:"+paid.event_id}})).status,400);
  assert.equal((await undoItem({...r,revision:3},paid.event_id,3)).status,200);
  assert.equal((await load()).metrics.cashBalanceCents,100000);
  assert.equal((await load()).metrics.incomeTodayCents,0);
});

test("库存 · 同名批次、消耗、售出、估值切换与逐笔反向核对，不重复计收支", async t => {
  const {lot,post,load,cash,client,move,undoItem,backup} = await itemSample(t);
  const a = lot(cash(2)), b = lot({purpose:"personal",quantity:"2",cost_unit_price_yuan:"10",expires_on:null});
  const buy = () => post("stockpile-items",a);
  assert.deepEqual((await Promise.all([buy(),buy()])).map(x=>x.status),[200,200]);
  assert.equal((await post("stockpile-items",{...a,quantity:"3"})).status,409);
  assert.equal((await load()).metrics.netWorthCents,100000);
  assert.equal((await post("stockpile-items",b)).status,200);
  const items = async () => (await load("stockpile")).stockpileItems;
  const batch = async () => (await items()).find(r=>r.purpose==="resale");
  const first = await batch();
  assert.equal((await items()).length,2);
  assert.equal((await load()).metrics.stockExpiring,1);
  assert.equal((await post("snapshots",{snapshot_date:dateOffset(0)})).status,200);
  const consume = move(first,"consume");
  assert.equal((await post("item-events",consume)).status,200);
  const sell = move(await batch(),"sale",{quantity:"2",amount_yuan:"70",...cash(3)});
  assert.equal((await post("item-events",{...sell,quantity:"3.001"})).status,400);
  assert.equal((await post("item-events",{...sell,cash_revision:2})).status,409);
  assert.equal((await post("item-events",sell)).status,200);
  assert.equal((await post("item-events",sell)).data.deduplicated,true);
  assert.equal((await post("item-events",{...sell,amount_yuan:"69"})).status,409);
  assert.equal((await batch()).quantity,1);
  assert.equal((await items()).find(r=>r.purpose==="personal").quantity,2);
  const mode = stockpile_valuation_mode => client.request("/api/settings",{method:"PATCH",body:{stockpile_valuation_mode}});
  assert.equal((await mode("market")).status,200);
  assert.equal((await mode("market")).status,200);
  let d = await load("full");
  assert.equal(d.metrics.cashBalanceCents,97000);
  assert.equal(d.metrics.stockpileCostCents,4500);
  assert.equal(d.metrics.stockpileMarketCents,9000);
  assert.equal(d.metrics.netWorthCents,106000);
  assert.equal(d.metrics.incomeTodayCents+d.metrics.expenseTodayCents,0);
  assert.equal(d.valuationChanges.length,1);
  assert.equal(d.valuationChanges[0].delta_cents,4500);
  assert.equal(d.cashTransactions.length,2);
  assert.equal(d.snapshots.at(-1).net_worth_cents,102000);
  assert.equal((await mode("cost")).status,200);
  assert.equal((await undoItem(await batch(),consume.event_id)).status,400);
  assert.equal((await undoItem(await batch(),sell.event_id,4)).status,200);
  assert.equal((await undoItem(await batch(),sell.event_id,4)).data.deduplicated,true);
  assert.equal((await post("item-events",sell)).status,409);
  assert.equal((await undoItem(await batch(),consume.event_id)).status,200);
  assert.equal((await undoItem(await batch(),a.event_id,5)).status,200);
  assert.equal((await buy()).status,409);
  d = await load("full");
  assert.equal(d.stockpileItems.length,1);
  assert.equal(d.metrics.cashBalanceCents,100000);
  assert.equal(d.valuationChanges[0].delta_cents,-4500);
  assert.equal((await post("import?preview=1",await backup())).status,200);
});

test("库存 · 六位定点分摊尾差、超量、过时表单、并发和跨用户隔离", async t => {
  const {lot,stock,load,client,baseUrl,move,post,cash} = await itemSample(t);
  assert.equal((await post("stockpile-items",lot({quantity:"0.1234567"}))).status,400);
  assert.equal((await post("stockpile-items",lot({received_on:dateOffset(-1),...cash(2)}))).status,400);
  assert.equal((await post("stockpile-items",lot({quantity:"1.5",cost_unit_price_yuan:"0.01",...cash(2)}))).status,200);
  const row = await stock(), half = move(row,"consume",{quantity:"0.5"});
  assert.equal((await load()).metrics.cashBalanceCents,99998);
  const other = createClient(baseUrl);
  await other.request("/api/auth/register",{method:"POST",body:{username:"other_items",password:randomUUID()}});
  assert.equal((await other.request("/api/item-events",{method:"POST",body:half})).status,409);
  const race = await Promise.all([post("item-events",half),post("item-events",{...half,event_id:randomUUID()})]);
  assert.deepEqual(race.map(x=>x.status).sort(),[200,409]);
  assert.equal((await client.request("/api/stockpile-items",{method:"PUT",body:{...lot(),id:row.id,revision:1,quantity:2}})).status,400);
  for (let i=0;i<2;i++) assert.equal((await post("item-events",move(await stock(),"consume",{quantity:"0.5"}))).status,200);
  const d = await load("stockpile");
  assert.equal(d.metrics.stockpileCostCents,0);
  assert.equal(d.metrics.stockExpiring,0);
  assert.equal(d.itemEvents.filter(e=>e.kind==="consume").reduce((s,e)=>s+e.basis_cents,0),2);
});

test("库存 · 现金入账和撤销时注入故障，库存、版本、现金全部回滚", async t => {
  const {lot,stock,load,move,post,cash,undoItem} = await itemSample(t);
  assert.equal((await post("stockpile-items",lot(cash(2)))).status,200);
  const sell = move(await stock(),"sale",{amount_yuan:"45",...cash(3)});
  const {raw} = await getDb();
  raw.exec("CREATE TRIGGER item_fail BEFORE INSERT ON cash_transactions BEGIN SELECT RAISE(ABORT,'simulated'); END");
  assert.equal((await post("item-events",sell)).status,400);
  assert.equal((await stock()).quantity,4);
  assert.equal((await load()).metrics.cashBalanceCents,90000);
  raw.exec("DROP TRIGGER item_fail");
  assert.equal((await post("item-events",sell)).status,200);
  raw.exec("CREATE TRIGGER undo_fail BEFORE UPDATE ON cash_transactions BEGIN SELECT RAISE(ABORT,'simulated'); END");
  assert.equal((await undoItem(await stock(),sell.event_id,4)).status,400);
  assert.equal((await stock()).quantity,3);
  assert.equal((await load()).metrics.cashBalanceCents,94500);
  raw.exec("DROP TRIGGER undo_fail");
  assert.equal((await undoItem(await stock(),sell.event_id,4)).status,200);
});

test("权益 · v10 备份重映射、串联校验及恢复后撤销", async t => {
  const {lot,stock,claim,load,move,post,cash,undoItem,bank,backup,client} = await itemSample(t);
  const a = lot(cash(2)), w = claim({...cash(3),status:"sold",benefit_kind:"cashback",redeemed_on:dateOffset(0),actual_income_yuan:"9"});
  assert.equal((await post("stockpile-items",a)).status,200);
  assert.equal((await post("wool-records",w)).status,200);
  const e = move(await stock(),"sale",{amount_yuan:"35",...cash(4)});
  assert.equal((await post("item-events",e)).status,200);
  const data = await backup();
  assert.equal(data.itemEvents.length,3);
  for (const mutate of [d=>delete d.itemEvents,d=>d.stockpileItems[0].quantity++,d=>d.woolRecords[0].redeemed_on=dateOffset(-1),
    d=>d.itemEvents[0].cash_id=null,d=>d.itemEvents[1].basis_cents++,d=>d.itemEvents[0].item_key="missing-key",
    d=>d.itemEvents[0].amount_cents++,d=>d.itemEvents[2].reversed_on=dateOffset(0)]) {
    const copy = structuredClone(data);
    mutate(copy);
    delete copy.checksum;
    copy.checksum = createHash("sha256").update(JSON.stringify(copy)).digest("hex");
    assert.equal((await post("import?preview=1",copy)).status,400);
  }
  assert.equal((await post("import",data)).status,200);
  let d = await load("full");
  assert.equal(d.metrics.cashBalanceCents,94400);
  const account = d.fundAccounts.find(f=>f.ledger_since);
  assert.notEqual(account.id,bank.id);
  assert.ok(d.itemEvents.every(e=>e.cash_id===account.id));
  assert.equal((await undoItem(await stock(),e.event_id,account.revision)).status,200);
  assert.equal((await undoItem(d.woolRecords[0],w.event_id,account.revision+1)).status,200);
  assert.equal((await undoItem(await stock(),a.event_id,account.revision+2)).status,200);
  assert.equal((await load()).metrics.cashBalanceCents,100000);
  assert.match((await client.request("/api/export?format=csv")).data,/权益和库存流水/);
  assert.equal((await post("import",await backup())).status,200);
});

test("库存 · 旧库和 v9 备份无损迁移，不猜测权益到账或入库日期", async t => {
  const {post,client,load,user} = await sampleLedger(t);
  const db = await getDb();
  dropItemSchema(db.raw);
  db.raw.prepare(`INSERT INTO stockpile_items(user_id,name,quantity,unit,cost_unit_price_cents,current_unit_price_cents,updated_at)
    VALUES (?,'模拟旧批次',1.25,'斤',200,300,'2025-01-03')`).run(user.id);
  db.raw.prepare(`INSERT INTO wool_records(user_id,item_name,type,record_date,cost_cents,actual_income_cents,status,actual_pnl_cents,created_at)
    VALUES (?,'模拟旧权益','cashback','2025-01-03',100,300,'sold',200,'2025-01-03')`).run(user.id);
  resetDbForTesting(db.raw);
  const before = await load("full");
  assert.equal(before.metrics.stockpileCostCents,250);
  assert.equal(before.metrics.woolCashbackCents,0);
  assert.equal(before.metrics.woolTotalRealizedPnlCents,200);
  const old = (await client.request("/api/export?format=json")).data;
  for (const k of ["itemEvents","valuationChanges"]) {delete old[k]; delete old.counts[k];}
  for (const row of [...old.woolRecords,...old.stockpileItems]) {
    for (const k of ["item_key","revision","deleted","opening_units","units","received_on","expires_on","redeemed_on","benefit_kind",
      "effective_day","effective_status","effective_pnl_cents","purpose","rowCost","rowMarket"]) delete row[k];
  }
  preReviewBackup(old).schemaVersion = 9;
  delete old.checksum;
  old.checksum = createHash("sha256").update(JSON.stringify(old)).digest("hex");
  assert.equal((await post("import",old)).status,200);
  const d = await load("full");
  assert.equal(d.metrics.netWorthCents,250);
  assert.equal(d.cashTransactions.length,0);
  assert.equal(d.woolRecords[0].redeemed_on,null);
  const r = d.stockpileItems[0];
  assert.equal(r.received_on,null);
  const move = {item_key:r.item_key,revision:0,kind:"consume",quantity:"0.25",posted_on:dateOffset(0),event_id:randomUUID()};
  assert.equal((await post("item-events",move)).status,200);
  assert.equal((await load()).metrics.netWorthCents,200);
  assert.equal((await post("import",(await client.request("/api/export?format=json")).data)).status,200);
});

const reviewMonth = () => getLocalDateString().slice(0,7);
const reviewBase = period => new Date(Date.parse(period + (period.length === 4 ? "-01-01" : "-01")) - 86400000).toISOString().slice(0,10);
const readReview = async (client,period=reviewMonth()) => {
  const result = await client.request("/api/review?period="+period);
  assert.equal(result.status,200,result.data.error);
  const r = result.data;
  if (r.total) {
    assert.equal(r.explained+r.total.gap,r.total.change);
    assert.equal(r.intervals.reduce((n,s) => n+s.gap,0),r.total.gap);
  }
  return r;
};
const part = (r,key) => r.groups.find(g => g.key === key);

test("跨模块回归 · 导入、草稿重放、月报、分块恢复和分次撤销对平", async t => {
  const { client, post, load, bank, today, tx, submit, revoke, reverse, backup } = await statementSample(t);
  const period = today.slice(0, 7);
  assert.equal((await post("snapshots", { snapshot_date: reviewBase(period) })).status, 200);
  const initial = await load();
  const draft = tx("expense", "35.60", { fund_id: bank.id, fund_revision: 2, category: "dining" });
  const send = (db, entry) => post("sync/entries", {
    owner: db.user.id, version: db.ledgerVersion, day: today, entry, probe: false,
  });
  const check = async (balance, spent, received) => {
    const { metrics } = await load();
    assert.deepEqual([metrics.cashBalanceCents, metrics.netWorthCents,
      metrics.expenseTodayCents, metrics.incomeTodayCents], [balance, balance, spent, received]);
    const report = await readReview(client, period);
    assert.deepEqual([report.opening.worth, report.closing.worth, report.surplus, report.total.gap],
      [100000, balance, received - spent, 0]);
  };

  assert.equal((await submit()).status, 200);
  assert.equal((await send(initial, draft)).status, 409);
  await check(896150, 3850, 800000);
  const afterImport = await load();
  const fund = db => db.fundAccounts.find(f => f.category === bank.category);
  const confirmed = { ...draft, fund_revision: fund(afterImport).revision };
  assert.equal((await send(afterImport, confirmed)).data.requestId, draft.transaction_id);
  assert.equal((await send(afterImport, confirmed)).data.deduplicated, true);
  await check(892590, 7410, 800000);

  const saved = Buffer.from(JSON.stringify(await backup()));
  const stage = await stagedFile(post, saved);
  for (let i = 0; i * PART_BYTES < saved.length; i++) assert.equal((await stage.chunk(i)).status, 200);
  assert.equal((await reverse(confirmed, { fund_revision: fund(await load()).revision })).status, 200);
  const preview = await stage.preview();
  assert.equal(preview.status, 200);
  await check(896150, 3850, 800000);
  assert.equal((await stage.commit(preview.data.proof)).status, 200);
  await check(892590, 7410, 800000);
  const restored = fund(await load());
  assert.notEqual(restored.id, bank.id);
  // An old draft cannot target a recreated account by name or duplicate the restored debit.
  assert.equal((await send(afterImport, confirmed)).status, 409);
  assert.equal((await send(initial, { ...draft, transaction_id: randomUUID() })).status, 400);
  await check(892590, 7410, 800000);
  assert.equal((await revoke({ fund_id: restored.id, fund_revision: restored.revision })).status, 200);
  await check(96440, 3560, 0);
  assert.equal((await reverse(confirmed, { fund_revision: fund(await load()).revision })).status, 200);
  await check(100000, 0, 0);
});

test("复盘 · 月报年报同口径，工资、刷卡、退款、转账、还款与消费投影只记一次", async t => {
  const {client,post,save,tx,bank,purchase,lunch,repay,transfer,reverse,load,today} = await multiLedger(t);
  const month = reviewMonth(), year = month.slice(0,4);
  for (const p of [month,year]) assert.equal((await post("snapshots",{snapshot_date:reviewBase(p)})).status,200);
  for (const row of [tx("expense","28.50",{mode:"stats"}),lunch,purchase,{...repay,fund_revision:3},
    {...transfer,fund_revision:4},tx("income","8000",{fund_id:bank.id,fund_revision:5})]) {
    assert.equal((await save(row)).status,200);
  }
  const refund = tx("refund","35.50",{original_id:purchase.transaction_id,credit_revision:3});
  assert.equal((await save(refund)).status,200);
  assert.equal((await post("expenses",{expense_date:today,amount_yuan:"8",category:"dining"})).status,200);
  for (const period of [month,year]) {
    const r = await readReview(client,period);
    assert.deepEqual([r.opening.worth,r.closing.worth,r.surplus,r.total.gap],[100000,890700,790700,0]);
    assert.deepEqual([part(r,"income").cents,part(r,"spending").cents,part(r,"spending").rows.length],[800000,-9300,3]);
    assert.equal(r.evidence.length,4);
    assert.equal(part(r,"adjustment").rows.length,0);
  }
  assert.equal((await reverse(refund,{credit_revision:4})).status,200);
  const report = (await load("review")).review;
  assert.deepEqual([report.surplus,report.total.change,report.total.gap],[787150,787150,0]);
  assert.equal((await load()).review,undefined);
});

test("复盘 · 闰月、跨年、无边界、快照间差额及仅登记账单均可追溯",async t => {
  const {client,post,bank,load} = await cashSample(t);
  const snapshot = async snapshot_date => assert.equal((await post("snapshots",{snapshot_date})).status,200);
  await snapshot("2023-12-31");
  await snapshot("2024-01-31");
  await snapshot("2024-02-10");
  await post("quick-balances",{funds:[{id:bank.id,revision:1,balance_yuan:"1012.34"}]});
  await snapshot("2024-02-29");
  await snapshot("2024-12-31");
  for (const posted_on of ["2023-12-31","2024-02-01","2024-02-29","2024-03-01","2025-01-01"]) {
    assert.equal((await post("transactions",{transaction_id:randomUUID(),kind:"income",amount_yuan:"10",mode:"stats",posted_on})).status,200);
  }
  const feb = await readReview(client,"2024-02");
  assert.deepEqual([feb.end,feb.total.gap,feb.intervals.length,feb.evidence.length],["2024-02-29",1234,2,2]);
  assert.deepEqual([feb.intervals[0].from,feb.intervals[0].accountGap,feb.intervals[1].gap],["2024-02-10",1234,0]);
  const year = await readReview(client,"2024");
  assert.deepEqual([year.total.change,year.surplus,year.evidence.length],[1234,0,3]);
  const march = await readReview(client,"2024-03");
  assert.deepEqual([march.total,march.closing,march.opening.worth,part(march,"premium").cents],[null,null,101234,null]);
  const blank = await readReview(client,"2020");
  assert.deepEqual([blank.total,blank.opening,blank.closing],[null,null,null]);
  for (const bad of ["","2024-13","2024-2","9999","2024-02-29"]) assert.equal((await client.request("/api/review?period="+bad)).status,400);
  const plan = (await post("bills",{title:"模拟租金",kind:"fixed",due_date:getLocalDateString(),amount_yuan:"23"})).data;
  assert.equal((await post("bill-payments",{plan_id:plan.plan_id,revision:0,payment_id:randomUUID(),mode:"counted",amount_yuan:"3"})).status,200);
  assert.equal((await post("bill-payments",{plan_id:plan.plan_id,revision:1,payment_id:randomUUID(),mode:"account",
    fund_id:bank.id,fund_revision:2,amount_yuan:"20"})).status,200);
  const now = await readReview(client);
  assert.equal(now.surplus,-2000);
  assert.ok(now.evidence.some(x => x.cents===-300 && x.label.includes("模拟租金")));
  assert.equal((await load()).metrics.cashBalanceCents,99234);
});

test("双语复盘 · 并发读取同一账本，零损益入金不生成明细，金额和用户录入原样保留", async t => {
  const {client,post,open,event,save} = await investmentSample(t);
  await post("snapshots",{snapshot_date:reviewBase(reviewMonth())});
  await save(open);
  await save(event("deposit",1,{amount_yuan:"51.03",note:"入金 · Deposit & 买入"}));
  const read = async (language, url="/api/dashboard?scope=review") => {
    const response = await client.request(url, {extraHeaders:{"Accept-Language":language}});
    assert.equal(response.status,200,response.data.error);
    return response.data;
  };
  const [zh,en] = await Promise.all([read("zh-CN"),read("en")]);
  for (const result of [zh,en]) {
    assert.equal(part(result.review,"investment").rows.length,0);
    const funding = part(result.review,"funding");
    assert.equal(funding.cents,5103);
    assert.match(funding.rows[0].label,/入金 · Deposit & 买入/);
  }
  assert.notEqual(part(en.review,"funding").rows[0].label,part(zh.review,"funding").rows[0].label);
  await save(event("buy",2,{shares:"5",price:"4",fee_yuan:"1"}));
  const [cn,us] = await Promise.all([read("zh-CN"),read("en-US")]);
  const facts = report => JSON.parse(JSON.stringify(report, (key,value) =>
    key === "label" || key === "warnings" ? undefined : value));
  assert.deepEqual(cn.metrics,us.metrics);
  assert.deepEqual(facts(cn.review),facts(us.review));
  assert.equal(part(us.review,"investment").rows.length,1);
  assert.match(part(us.review,"investment").rows[0].label,/Buy/);
  const csv = await read("en","/api/review?format=csv&period=" + reviewMonth());
  assert.match(csv,/Financial review/);
  assert.match(csv,/入金 · Deposit & 买入/);
  assert.equal((await readReview(client)).explained,us.review.explained);
});

test("语言隔离 · 注册默认账户按语言命名，切换语言不重命名，错误独立返回", async t => {
  const { server, baseUrl } = await startTestServer();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = createClient(baseUrl);
  const register = (language,username) => client.request("/api/auth/register",{
    method:"POST", body:{username,password:randomUUID()}, extraHeaders:{"Accept-Language":language},
  });
  const [zh,en] = await Promise.all([register("zh-CN","x"),register("en","x")]);
  assert.match(zh.data.error,/用户名/);
  assert.match(en.data.error,/username/);
  assert.equal((await register("en","模拟账号")).status,200);
  const dashboard = (await client.request("/api/dashboard")).data;
  assert.equal(dashboard.user.username,"模拟账号");
  const send = (language,path,body,key) => client.request("/api/" + path, {
    method:"POST", body, extraHeaders:{"Accept-Language":language, ...(key ? {"X-Idempotency-Key":key} : {})},
  });
  const invalid = {expense_date:dashboard.today,category:"dining",amount_yuan:"1.001"};
  const [a,b] = await Promise.all(["en","zh-CN"].map(lang=>send(lang,"expenses",invalid)));
  assert.equal(a.status,400);
  assert.match(a.data.error,/decimal places/);
  assert.match(b.data.error,/两位小数/);
  const batch = {category:"stock", items:[{ticker:"Bad代码",shares:1},{ticker:"",shares:0}]};
  const key = randomUUID();
  const zhBatch = await send("zh-CN","fund-accounts/batch",batch,key);
  const enBatch = await send("en","fund-accounts/batch",batch,key);
  assert.match(zhBatch.data.failed[0].reason,/代码格式/);
  assert.equal(enBatch.data.failed[0].ticker,"Bad代码");
  assert.match(enBatch.data.failed[0].reason,/Invalid stock code/);
  assert.equal(enBatch.data.failed[1].ticker,"(empty)");
  assert.equal(enBatch.data.deduplicated,true);
  const invalidReview = await client.request("/api/review?period=bad&lang=en");
  assert.equal(invalidReview.status,400);
  assert.match(invalidReview.data.error,/Choose a valid month or year/);
  assert.ok(dashboard.fundAccounts.some(a => a.name === "Debit card"));
});

test("复盘 · 投资日历区分本金与损益，不重复计入现金、分红、估值和手续费",async t => {
  const {client,post,bank,open,event,save,send} = await investmentSample(t);
  await post("snapshots",{snapshot_date:reviewBase(reviewMonth())});
  await save(open);
  await save(event("deposit",1,{cash_id:bank.id,cash_revision:2,amount_yuan:"500"}));
  await save(event("buy",2,{shares:"100",price:"4",fee_yuan:"1"}));
  await save(event("dividend",3,{amount_yuan:"8"}));
  await save(event("fee",4,{amount_yuan:"2"}));
  await save(event("manual",5,{price:"4.25"}));
  await save(event("withdraw",6,{amount_yuan:"100",cash_id:bank.id,cash_revision:3}));
  const external = event("deposit",7,{amount_yuan:"4"});
  await save(external);
  const r = await readReview(client);
  assert.deepEqual([r.total.change,r.realized,r.surplus,part(r,"investment").cents,part(r,"funding").cents,r.total.gap],
    [3400,600,0,3000,400,0]);
  assert.equal(r.evidence.length,2);
  assert.equal(part(r,"adjustment").cents,0);
  assert.equal((await send({...external,fund_revision:8},"DELETE")).status,200);
  assert.equal((await readReview(client)).total.change,3000);
});

test("复盘 · 库存成本双边抵消，切换与重估单列，节省、返现和撤销不叠加",async t => {
  const {client,post,stock,claim,cash,lot,move,undoItem} = await itemSample(t);
  await post("snapshots",{snapshot_date:reviewBase(reviewMonth())});
  assert.equal((await post("stockpile-items",lot(cash(2)))).status,200);
  let r = await readReview(client);
  assert.equal(part(r,"stock").cents,0);
  assert.equal((await post("item-events",move(await stock(),"consume"))).status,200);
  const sale = move(await stock(),"sale",{quantity:"2",amount_yuan:"70",...cash(3)});
  assert.equal((await post("item-events",sale)).status,200);
  await client.request("/api/settings",{method:"PATCH",body:{stockpile_valuation_mode:"market"}});
  const s = await stock();
  assert.equal((await client.request("/api/stockpile-items",{method:"PUT",body:lot({id:s.id,revision:s.revision,
    quantity:"1",current_unit_price_yuan:"32",event_id:undefined})})).status,200);
  for (const kind of ["saving","cashback"]) {
    const row = claim({status:"sold",benefit_kind:kind,actual_income_yuan:"9",redeemed_on:dateOffset(0),
      ...(kind==="cashback" ? cash(4) : {})});
    assert.equal((await post("wool-records",row)).status,200);
  }
  r = await readReview(client);
  assert.deepEqual(["stock","switch","premium","income","spending","adjustment"].map(k => part(r,k).cents),[-500,500,200,900,0,0]);
  assert.deepEqual([r.total.change,r.total.gap,r.evidence.length],[1100,0,1]);
  assert.equal((await undoItem(await stock(),sale.event_id,5)).status,200);
  r = await readReview(client);
  assert.deepEqual([part(r,"stock").cents,part(r,"premium").cents,r.total.gap],[-2500,1600,0]);
});

test("复盘 · 用户隔离、版本冲突、目标进度、CSV 与 v11 预检、恢复及 v10 兼容",async t => {
  const {client,post,load,baseUrl,save,lunch,backup} = await multiLedger(t);
  const other = createClient(baseUrl);
  assert.equal((await other.request("/api/review")).status,401);
  await other.request("/api/auth/register",{method:"POST",body:{username:"review_other",password:randomUUID()}});
  const put = (path,body) => client.request("/api/"+path,{method:"PUT",body});
  const period = reviewMonth(), layout = {compact:true,hidden:["recent","budget"]};
  const goal = {period,revision:0,worth_yuan:"5000",surplus_yuan:"200.02"};
  const goals = row => put("review-goals",row);
  const race = await Promise.all([goals(goal),goals({...goal,worth_yuan:"8000"})]);
  assert.deepEqual(race.map(r => r.status).sort(),[200,409]);
  assert.equal((await goals({...goal,revision:1})).status,200);
  assert.equal((await goals({...goal,revision:2,surplus_yuan:"20.001"})).status,400);
  assert.equal((await goals({...goal,period:period.slice(0,4)})).status,200);
  assert.equal((await put("home-layout",{revision:0,layout})).status,200);
  assert.equal((await put("home-layout",{revision:0,layout})).status,409);
  assert.equal((await put("home-layout",{revision:1,layout:{compact:false,hidden:["bad"]}})).status,400);
  assert.equal((await save({...lunch,note:'样本,"换行"\n第二行'})).status,200);
  const d = await load();
  assert.deepEqual([d.homeLayout,d.reviewGoals.length,d.goalSurplus[period],d.goalSurplus[period.slice(0,4)]],[layout,2,-2850,-2850]);
  const b = await readReview(other);
  assert.deepEqual([b.goal.revision,b.surplus,b.evidence.length],[0,0,0]);
  assert.deepEqual((await other.request("/api/dashboard?scope=overview")).data.homeLayout,{compact:false,hidden:[]});
  const {reviewCsv,csvEscape} = await import("../public/js/review-csv.js");
  assert.equal(csvEscape(" =1+2"),"' =1+2");
  const csv = await client.request("/api/review?format=csv&period="+period);
  assert.match(csv.headers.get("content-disposition"),/attachment.*review-/);
  assert.equal(csv.data,reviewCsv(await readReview(client)).slice(1));
  assert.match(csv.data,/样本,""换行""\n第二行/);
  assert.match(csv.data,/待核对差额,未知/);
  const saved = await backup();
  const sign = data => {
    delete data.checksum;
    data.checksum = createHash("sha256").update(JSON.stringify(data)).digest("hex");
    return data;
  };
  for (const tamper of [
    d => delete d.reviewGoals, d => d.reviewGoals[0].worth_cents=-1,
    d => d.reviewGoals[0].period=d.reviewGoals[1].period, d => d.homeLayout.hidden=["bad"], d => delete d.homeLayout,
  ]) {
    const broken = structuredClone(saved);
    tamper(broken);
    assert.equal((await post("import?preview=1",sign(broken))).status,400);
  }
  assert.equal((await goals({...goal,revision:2,worth_yuan:"0",surplus_yuan:"0"})).status,200);
  assert.equal((await readReview(client)).goal.worth_cents,0);
  assert.equal((await post("import",saved)).status,200);
  assert.equal((await readReview(client)).goal.worth_cents,500000);
  assert.deepEqual((await load()).homeLayout,layout);
  const old = preReviewBackup(structuredClone(saved));
  old.schemaVersion = 10;
  assert.equal((await post("import",sign(old))).status,200);
  assert.deepEqual((await load()).reviewGoals,[]);
  assert.deepEqual((await load()).homeLayout,{compact:false,hidden:[]});
  assert.equal((await readReview(client)).surplus,-2850);
});


const pageOf = async (client,scope,query="") => {
  const response = await client.request("/api/pages?scope="+scope+"&"+query);
  assert.equal(response.status,200,response.data.error);
  return response.data;
};
const signedCopy = (source,edit) => {
  const data = structuredClone(source);
  delete data.checksum;
  edit(data);
  return {...data,checksum:createHash("sha256").update(JSON.stringify(data)).digest("hex")};
};

test("归档 · 历史补记 88 元只改最新汇总，重存保留首值，v12 预检与 v11 迁移", async t => {
  const {client,post,load,backup,claim} = await itemSample(t);
  const day = dateOffset(-3);
  const copy = {snapshot_date:day,origin:"copy",batch_id:randomUUID(),note:"首份凭据"};
  const save = body => post("snapshots",body);
  const read = async () => (await pageOf(client,"history")).snapshots[0];
  const races = await Promise.all([save(copy),save(copy)]);
  assert.deepEqual(races.map(r=>r.data.deduplicated).sort(),[false,true]);
  assert.equal((await save({...copy,note:"更改"})).status,409);
  assert.equal((await save({origin:"checkin"})).status,400);
  assert.equal((await save({snapshot_date:dateOffset(1)})).status,400);
  const original = await read();
  assert.equal(original.origin,"copy");
  assert.equal(original.net_worth_cents,100000);
  assert.equal(original.revision,0);
  assert.equal(original.daily_expense_cents,0);
  assert.equal(original.detail_json,undefined);
  assert.equal((await post("expenses",{expense_date:day,category:"dining",amount_yuan:"88"})).status,200);
  assert.equal((await post("transactions",{transaction_id:randomUUID(),kind:"income",mode:"stats",posted_on:day,
    amount_yuan:"123",note:"模拟收入"})).status,200);
  assert.equal((await post("wool-records",claim({record_date:dateOffset(-5),expires_on:dateOffset(-4)}))).status,200);
  const revised = await read();
  assert.deepEqual(revised.changes,["expense","income","wool"]);
  assert.deepEqual(revised.latest,{expense_cents:8800,income_cents:12300,wool_cents:-200});
  assert.equal(revised.daily_expense_cents,0);
  assert.equal(revised.net_worth_cents,original.net_worth_cents);
  const fill = {snapshot_date:day,origin:"backfill",funds_yuan:"2100",debt_yuan:"110",
    cost_yuan:"20",market_yuan:"30",mode:"market",note:"凭据补录"};
  assert.equal((await save({...fill,funds_yuan:"1.234"})).status,400);
  assert.equal((await save(fill)).status,200);
  assert.equal((await save({...fill,funds_yuan:"2200"})).status,200);
  const snap = (await client.request("/api/snapshots?id="+original.id)).data;
  const first = JSON.parse(snap.first_json);
  assert.equal(snap.revision,2);
  assert.equal(snap.origin,"backfill");
  assert.deepEqual(snap.changes,[]);
  assert.equal(snap.net_worth_cents,212000);
  assert.equal(snap.detail_json,"{}");
  assert.equal(first.origin,"copy");
  assert.equal(first.note,copy.note);
  assert.equal(first.net_worth_cents,100000);
  assert.equal(first.daily_expense_cents,0);
  assert.equal(JSON.parse(first.detail_json).funds.length,4);
  assert.equal((await load()).metrics.netWorthCents,100000);
  const data = await backup();
  for (const edit of [
    d=>d.snapshots[0].origin="wrong",d=>d.snapshots[0].daily_income_cents=null,
    d=>d.snapshots[0].first_json=JSON.stringify({...first,net_worth_cents:1}),
    d=>d.snapshots[0].first_json=JSON.stringify({...first,detail_json:'{"funds":"不可用"}'}),
    d=>d.archiveRuns[0].status="deleted",d=>d.archiveRuns[0].attempts=0,
  ]) assert.equal((await post("import?preview=1",signedCopy(data,edit))).status,400);
  assert.equal((await post("import",data)).status,200);
  assert.equal((await backup()).snapshots[0].first_json,snap.first_json);
  assert.deepEqual((await backup()).archiveRuns,data.archiveRuns);
  const old = signedCopy(data,d=>{
    d.schemaVersion=11;
    delete d.counts.archiveRuns;
    delete d.archiveRuns;
    for (const k of ["revision","origin","first_json","daily_income_cents"]) delete d.snapshots[0][k];
  });
  assert.equal((await post("import",old)).status,200);
  assert.equal((await read()).origin,"unknown");
  assert.equal((await read()).daily_income_cents,null);
  assert.deepEqual((await backup()).archiveRuns,[]);
  assert.equal((await save(fill)).status,200);
  assert.equal(JSON.parse((await backup()).snapshots[0].first_json).origin,"unknown");
  assert.equal((await post("import?preview=1",await backup())).status,200);
});

test("归档 · 快照和邻接写入故障整批回滚，旧快照与失败共存，同号重试只认领一次", async t => {
  const {bank,client,load,post,activation} = await cashSample(t);
  await post("cash-ledger",activation);
  const db=await getDb(), today=dateOffset(0);
  const request={batch_id:randomUUID(),posted_on:today,saveSnapshot:true,
    funds:[{id:bank.id,revision:2,balance_yuan:"912",claim:"missing",note:"已核对漏记",category:"dining"}]};
  const send = (body=request) => post("quick-balances",body);
  assert.equal((await send({...request,posted_on:dateOffset(-1)})).status,400);
  for (const trigger of ["INSERT","UPDATE OF net_worth_change_cents"]) {
    db.raw.exec("CREATE TRIGGER fail_archive BEFORE "+trigger+" ON daily_snapshots BEGIN SELECT RAISE(ABORT,'simulated'); END");
    const res = await send();
    assert.equal(res.status,400);
    assert.match(res.data.error,/未保存/);
    db.raw.exec("DROP TRIGGER fail_archive");
    const data=await load("full");
    assert.equal(data.metrics.netWorthCents,100000);
    assert.equal(data.expenseRecords.length+data.cashTransactions.length+data.snapshots.length,0);
    assert.equal((await db.get("SELECT COUNT(*) AS cnt FROM checkin_receipts WHERE batch_id=?",[request.batch_id])).cnt,0);
    assert.equal((await load()).archive.failed,true);
  }
  const both=await Promise.all([send(),send()]);
  assert.deepEqual(both.map(r=>r.data.changed),[1,1]);
  assert.equal(both.filter(r=>r.data.deduplicated).length,1);
  const data=await load("full"), snap=data.snapshots[0];
  assert.equal(snap.origin,"checkin");
  assert.equal(snap.revision,0);
  assert.equal(snap.daily_expense_cents,8800);
  assert.equal(snap.net_worth_cents,91200);
  assert.equal(JSON.parse(snap.detail_json).funds.find(f=>f.category==="debit_card").balance_cents,91200);
  assert.equal(data.cashTransactions.length,1);
  assert.equal(data.archiveRuns[0].attempts,3);
  const same={...request,batch_id:randomUUID(),funds:[]};
  db.raw.exec("CREATE TRIGGER fail_again BEFORE UPDATE ON daily_snapshots BEGIN SELECT RAISE(ABORT,'simulated'); END");
  assert.equal((await send(same)).status,400);
  db.raw.exec("DROP TRIGGER fail_again");
  const history=await pageOf(client,"history");
  assert.equal(history.archive.failed,true);
  assert.equal(history.snapshots[0].revision,0);
  assert.equal(history.archive.recent[0].attempts,4);
  const copy=(await client.request("/api/export?format=json")).data;
  assert.equal((await post("import?preview=1",copy)).status,200);
  assert.equal((await send(same)).data.changed,0);
  assert.equal((await send(same)).data.deduplicated,true);
  assert.equal((await load()).archive.failed,false);
  assert.equal((await load()).snapshots[0].revision,1);
});

test("归档 · 跨用户自动重试、部分失败、并发抢写、手动删除与缺失段，禁止跨日补造", async t => {
  const {user,baseUrl,client,post,load}=await sampleLedger(t);
  const db=await getDb(), second=createClient(baseUrl);
  const other=(await second.request("/api/auth/register",{method:"POST",body:{username:"simulated2",password:randomUUID()}})).data.user;
  const cron = (date="") => client.request("/api/cron/daily-snapshot"+date,{extraHeaders:{"x-internal-cron":"1"}});
  await db.run("UPDATE users SET created_at=? WHERE id=?",[dateOffset(-12),user.id]);
  for (const offset of [-10,-8,-7,-3]) assert.equal((await post("snapshots",{snapshot_date:dateOffset(offset),origin:"copy"})).status,200);
  assert.equal((await cron("?date="+dateOffset(-1))).status,400);
  await assert.rejects(runAutoDailySnapshots(dateOffset(-2)),/当天/);
  db.raw.exec("CREATE TRIGGER outage BEFORE INSERT ON daily_snapshots WHEN NEW.user_id="+Number(other.id)+" BEGIN SELECT RAISE(ABORT,'simulated'); END");
  const partial=await cron();
  assert.equal(partial.status,503);
  assert.deepEqual([partial.data.saved,partial.data.failed],[1,1]);
  const failed=await pageOf(second,"history");
  assert.equal(failed.archive.recent[0].attempts,2);
  assert.equal(failed.archive.failed,true);
  assert.equal(failed.page.total,0);
  assert.equal(failed.archive.missing,0);
  db.raw.exec("DROP TRIGGER outage");
  const races=await Promise.all([runAutoDailySnapshots(),runAutoDailySnapshots()]);
  assert.equal(races.reduce((n,r)=>n+r.saved,0),1);
  assert.equal(races.reduce((n,r)=>n+r.skipped,0),3);
  const retry=await pageOf(second,"history");
  assert.equal(retry.archive.recent[0].attempts,3);
  assert.equal(retry.archive.recent[0].status,"saved");
  const history=await pageOf(client,"history");
  assert.equal(history.archive.missing,8);
  assert.deepEqual(history.archive.gaps,[[-2,-1],[-6,-4],[-9,-9],[-12,-11]].map(([a,b])=>({from:dateOffset(a),to:dateOffset(b)})));
  assert.equal(history.page.total,5);
  const id=history.snapshots[0].id;
  assert.equal((await second.request("/api/snapshots?id="+id)).status,404);
  assert.equal((await client.request("/api/snapshots?id="+id,{method:"DELETE"})).status,200);
  assert.equal((await cron()).data.skipped,2);
  assert.equal((await load()).metrics.hasTodaySnapshot,false);
  const saved=(await client.request("/api/export?format=json")).data;
  assert.equal(saved.archiveRuns.at(-1).status,"deleted");
  assert.equal((await post("import",saved)).status,200);
  assert.equal((await cron()).data.skipped,2);
  assert.equal((await post("quick-balances",{saveSnapshot:true})).status,200);
  const {captureSnapshotForDate}=await import("../server/archive.mjs");
  assert.equal(await captureSnapshotForDate(user,dateOffset(0),"",{isAuto:true}),false);
  assert.equal((await load()).archive.recent[0].method,"checkin");
  assert.equal((await load()).snapshots.at(-1).origin,"checkin");
});



test("分页 · 混合流水、跨月退款与撤销、同名账户、收支净额和用户隔离", async t => {
  const {client,post,baseUrl,tx,bank,wallet,save,reverse,today,transfer}=await multiLedger(t);
  const second=createClient(baseUrl);
  await second.request("/api/auth/register",{method:"POST",body:{username:"isolated",password:randomUUID()}});
  const db=await getDb();
  await db.run("UPDATE fund_accounts SET name='同名账户' WHERE id IN (?,?)",[bank.id,wallet.id]);
  const query = q=>pageOf(client,"expenses",q);
  const previous=new Date(Date.parse(today.slice(0,7)+"-01")-86400000).toISOString().slice(0,10);
  const original=tx("expense","99",{mode:"stats",posted_on:previous,note:"Coffee 50%_折扣"});
  assert.equal((await save(original)).status,200);
  assert.equal((await post("snapshots",{snapshot_date:today})).status,200);
  const refund=tx("refund","10.25",{mode:"stats",original_id:original.transaction_id});
  assert.equal((await save(refund)).status,200);
  const snap=(await pageOf(client,"history","refresh=1")).snapshots[0];
  assert.equal(snap.daily_expense_cents,0);
  assert.equal(snap.latest.expense_cents,-1025);
  assert.deepEqual(snap.changes,["expense"]);
  assert.equal((await save(transfer)).status,200);
  const matches=await query("q=同名账户&refresh=1");
  assert.equal(matches.page.total,1);
  assert.equal(matches.page.net,0);
  assert.equal(matches.balances.funds.find(f=>f.id===bank.id).balance_cents,50000);
  assert.equal(matches.balances.funds.find(f=>f.id===wallet.id).balance_cents,50000);
  assert.equal(matches.balances.funds.find(f=>f.id===wallet.id).revision,2);
  const search=await query("range=all&q="+encodeURIComponent("coffee 50%_"));
  assert.equal(search.page.total,2);
  assert.equal(search.page.net,-8875);
  assert.equal(search.cashTransactions[0].original_day,previous);
  assert.equal((await query("category=shopping")).page.net,1025);
  assert.equal((await query("kind=refund&range=date&day="+today)).expenseSummary.categories[0].total_cents,-1025);
  assert.equal((await query("range=month&month="+previous.slice(0,7))).page.net,-9900);
  const detail="/api/transactions?id="+original.transaction_id;
  assert.equal((await client.request(detail)).data.refunded_cents,1025);
  assert.equal((await second.request(detail)).status,404);
  assert.equal((await pageOf(second,"expenses","range=all&q=同名账户")).page.total,0);
  assert.equal((await reverse(refund)).status,200);
  assert.equal((await query("kind=refund")).page.total,0);
  assert.equal((await query("kind=reversed")).page.total,1);
  assert.equal((await query("kind=reversed")).page.net,0);
  assert.deepEqual((await pageOf(client,"history")).snapshots[0].changes,[]);
  for (const q of ["range=90x","day=2025-02-29","month=2025-21"]) {
    assert.equal((await client.request("/api/pages?scope=expenses&"+q)).status,400);
  }
});

test("分页 · 权益按有效日归属，局部刷新关联返现，导入批次可追溯",async t=>{
  const {client,claim,cash,post,load}=await itemSample(t);
  const key=randomUUID();
  assert.equal((await post("wool-records",claim({status:"sold",benefit_kind:"cashback",event_id:key,
    redeemed_on:dateOffset(0),actual_income_yuan:"9",...cash(2)}))).status,200);
  for(let i=0;i<12;i++) {
    assert.equal((await post("wool-records",claim({item_name:"券"+i,expires_on:dateOffset(i%2 ? 0 : -1)}))).status,200);
  }
  const query=q=>pageOf(client,"wool",q);
  const today=await query("range=today&refresh=1");
  assert.equal(today.page.total,7);
  assert.equal(today.filteredNet,700-6*200);
  assert.equal(today.metrics.woolCashbackCents,900);
  assert.equal(today.metrics.woolExpiring,6);
  assert.equal(today.balances.funds[0].balance_cents,100900);
  assert.equal((await query("status=due")).page.total,6);
  assert.equal((await query("status=expired&range=7d")).page.total,6);
  const tx=(await pageOf(client,"expenses","kind=income")).cashTransactions[0];
  assert.equal(tx.transaction_id,"perk:"+key);
  const linked=await query("q="+tx.item_key);
  assert.equal(linked.page.total,1);
  assert.equal(linked.itemEvents[0].event_id,key);
  assert.equal((await load("wool&page=2")).page.total,13);
  assert.equal((await load("wool&page=2")).woolRecords.length,3);
  const body={batch_id:randomUUID(),source:"wechat",confirmed:true,rows:[{line_no:2,row_key:"a".repeat(64),
    kind:"expense",posted_on:dateOffset(0),amount_cents:1900,category:"dining",note:"简餐",mode:"stats",match_count:0}]};
  const res=await post("statement-batches",body);
  assert.equal(res.status,200,res.data.error);
  const filtered=await pageOf(client,"expenses","q=微信导入");
  assert.equal((await query("q=COUPON")).page.total,13);
  for (const term of ["wechat import","statistics only","food and dining","expense","餐饮美食"]) {
    const english=await pageOf(client,"expenses","q="+encodeURIComponent(term));
    assert.deepEqual(english.cashTransactions,filtered.cashTransactions,term);
  }
  assert.equal((await pageOf(client,"expenses","q=income")).page.total,1);
  assert.equal(filtered.page.total,1);
  assert.equal(filtered.cashTransactions[0].batch_id,body.batch_id);
  assert.equal(filtered.cashTransactions[0].line_no,2);
  assert.equal(filtered.expenseRecords.length,0);
});
