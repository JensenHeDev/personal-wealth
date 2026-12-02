import { getDb } from "./db.mjs";
import { getNowTimestampString } from "./money.mjs";

/**
 * 零外部依赖多源行情引擎（Node 22 原生 fetch + GB18030 解码）：
 * - A 股 / 场内 ETF / 可转债：腾讯 qt.gtimg.cn → 新浪 hq.sinajs.cn → 东财 push2delay/push2
 * - 支付宝 / 场外公募基金：天天基金实时估值 fundgz → 天天基金静态净值 pingzhongdata → 新浪基金 hq.sinajs.cn/list=f_
 * - 内置 60s 内存缓存 + 按源 5 分钟熔断冷却（Circuit Breaker）+ 僵尸老码拦截
 */

const SH_INDEX_WHITELIST = new Set([
  "000300",
  "000905",
  "000016",
  "000688",
  "000852",
  "000010",
]);

const CACHE_TTL_MS = 60_000;
const CIRCUIT_COOLDOWN_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 8_000;

const quoteCache = new Map();
const circuitOpenUntil = new Map();
let customFetchImpl = null;

export function setMarketFetchForTesting(fn) {
  customFetchImpl = fn || null;
}

export function resetMarketStateForTesting() {
  quoteCache.clear();
  circuitOpenUntil.clear();
  customFetchImpl = null;
}

function getFetch() {
  return customFetchImpl || globalThis.fetch;
}

function isCircuitOpen(source) {
  const until = circuitOpenUntil.get(source) || 0;
  if (until > Date.now()) return true;
  if (until > 0) circuitOpenUntil.delete(source);
  return false;
}

function tripCircuit(source) {
  circuitOpenUntil.set(source, Date.now() + CIRCUIT_COOLDOWN_MS);
}

function getCachedQuote(cacheKey) {
  const hit = quoteCache.get(cacheKey);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    quoteCache.delete(cacheKey);
    return null;
  }
  return hit.value;
}

function setCachedQuote(cacheKey, value) {
  quoteCache.set(cacheKey, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

/**
 * 遵循 a-stock-data 前缀路由规则归一化 A 股 / 场内 ETF / 可转债 / 指数代码
 */
export function normalizeStockTicker(raw) {
  const cleaned = String(raw || "").trim().toLowerCase();
  if (!cleaned) {
    throw new Error("请输入 6 位证券/ETF 代码（如 600519、510300 或 sh000300）");
  }

  let market = "";
  let code = "";

  const prefixMatch = cleaned.match(/^(sh|sz|bj)(\d{6})$/);
  const suffixMatch = cleaned.match(/^(\d{6})\.(sh|sz|bj|xshg|xshe)$/);
  const bareMatch = cleaned.match(/^(\d{6})$/);

  if (prefixMatch) {
    market = prefixMatch[1];
    code = prefixMatch[2];
  } else if (suffixMatch) {
    code = suffixMatch[1];
    const suf = suffixMatch[2];
    market = suf === "xshg" ? "sh" : suf === "xshe" ? "sz" : suf;
  } else if (bareMatch) {
    code = bareMatch[1];
    if (code.startsWith("92")) {
      market = "bj";
    } else if (
      SH_INDEX_WHITELIST.has(code) ||
      code.startsWith("5") ||
      code.startsWith("6") ||
      code.startsWith("9")
    ) {
      market = "sh";
    } else if (code.startsWith("4") || code.startsWith("8")) {
      market = "bj";
    } else {
      market = "sz";
    }
  } else {
    throw new Error(`证券代码格式无效「${raw}」：请输入 6 位数字或 sh/sz/bj 前缀`);
  }

  return { prefixed: `${market}${code}`, code, market };
}

export function normalizeFundCode(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^(of|f_)/, "");
  if (!/^\d{6}$/.test(cleaned)) {
    throw new Error(`基金代码格式无效「${raw}」：请输入 6 位公募基金代码（如 005827）`);
  }
  return cleaned;
}

async function fetchTextWithTimeout(url, { headers = {}, encoding = "utf-8" } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await getFetch()(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        ...headers,
      },
      signal: controller.signal,
    });
    if (res.status === 429 || res.status === 403 || res.status >= 500) {
      const err = new Error(`HTTP ${res.status}`);
      err.rateLimited = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    return new TextDecoder(encoding).decode(buf);
  } finally {
    clearTimeout(timer);
  }
}

/* ==================== A 股 / 场内 ETF 三级源 ==================== */

async function fetchStocksFromTencent(items) {
  const prefixedList = items.map((it) => it.prefixed);
  const url = `https://qt.gtimg.cn/q=${prefixedList.join(",")}`;
  const text = await fetchTextWithTimeout(url, { encoding: "gb18030" });

  const out = new Map();
  for (const rawLine of text.split(";")) {
    const line = rawLine.trim();
    if (!line || !line.includes("=") || !line.includes('"')) continue;
    const eqIdx = line.indexOf("=");
    const left = line.slice(0, eqIdx);
    const key = left.split("_").pop()?.toLowerCase();
    const firstQuote = line.indexOf('"');
    const lastQuote = line.lastIndexOf('"');
    if (!key || lastQuote <= firstQuote) continue;
    const vals = line.slice(firstQuote + 1, lastQuote).split("~");
    if (vals.length < 38) continue;

    const name = String(vals[1] || "").trim();
    const price = Number(vals[3]);
    const prevClose = Number(vals[4]);
    const changeAmt = Number(vals[31]);
    const changePct = Number(vals[32]);
    const amountWan = Number(vals[37]);

    if (!Number.isFinite(price) || price <= 0) continue;

    const code = key.slice(2);
    const isStale = amountWan === 0 && price === prevClose && price > 0;
    const isOldBj = isStale && /^(43|83|87)/.test(code);

    out.set(key, {
      prefixed: key,
      code,
      name: name || key,
      price,
      prevClose: Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price,
      changeAmt: Number.isFinite(changeAmt) ? changeAmt : price - (prevClose || price),
      changePct: Number.isFinite(changePct) ? changePct : 0,
      source: "tencent",
      sourceLabel: "腾讯财经",
      quoteTime: getNowTimestampString(),
      isStale,
      staleReason: isOldBj
        ? "北交所老号段已迁至 920xxx，请更新为现行代码"
        : isStale
        ? "当前无成交量（停牌或非交易时段定格价）"
        : "",
    });
  }
  return out;
}

async function fetchStocksFromSina(items) {
  const prefixedList = items.map((it) => it.prefixed);
  const url = `https://hq.sinajs.cn/list=${prefixedList.join(",")}`;
  const text = await fetchTextWithTimeout(url, {
    encoding: "gb18030",
    headers: { Referer: "https://finance.sina.com.cn" },
  });

  const out = new Map();
  for (const rawLine of text.split(";")) {
    const line = rawLine.trim();
    if (!line || !line.includes("=") || !line.includes('"')) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).split("_").pop()?.toLowerCase();
    const firstQuote = line.indexOf('"');
    const lastQuote = line.lastIndexOf('"');
    if (!key || lastQuote <= firstQuote) continue;
    const vals = line.slice(firstQuote + 1, lastQuote).split(",");
    if (vals.length < 10) continue;

    const name = String(vals[0] || "").trim();
    const prevClose = Number(vals[2]);
    const price = Number(vals[3]) > 0 ? Number(vals[3]) : prevClose;
    const amountYuan = Number(vals[9] || 0);
    if (!Number.isFinite(price) || price <= 0) continue;

    const validPrev = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price;
    const changeAmt = price - validPrev;
    const changePct = validPrev > 0 ? Number(((changeAmt / validPrev) * 100).toFixed(2)) : 0;
    const code = key.slice(2);
    const isStale = amountYuan === 0 && price === validPrev && price > 0;
    const isOldBj = isStale && /^(43|83|87)/.test(code);

    out.set(key, {
      prefixed: key,
      code,
      name: name || key,
      price,
      prevClose: validPrev,
      changeAmt,
      changePct,
      source: "sina",
      sourceLabel: "新浪财经(备)",
      quoteTime:
        vals[30] && vals[31] ? `${vals[30]} ${vals[31]}` : getNowTimestampString(),
      isStale,
      staleReason: isOldBj
        ? "北交所老号段已迁至 920xxx，请更新为现行代码"
        : isStale
        ? "当前无成交量（停牌或非交易时段定格价）"
        : "",
    });
  }
  return out;
}

async function fetchStocksFromEastmoney(items) {
  const secids = items.map((it) => `${it.market === "sh" ? 1 : 0}.${it.code}`);
  const url = `https://push2delay.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f13,f14,f2,f3,f4,f6,f18&secids=${secids.join(",")}`;
  const text = await fetchTextWithTimeout(url, {
    encoding: "utf-8",
    headers: { Referer: "https://quote.eastmoney.com/" },
  });
  const json = JSON.parse(text);
  const diff = json?.data?.diff || [];

  const byCode = new Map(items.map((it) => [it.code, it]));
  const out = new Map();
  for (const row of diff) {
    const code = String(row.f12 || "");
    const meta = byCode.get(code);
    if (!meta) continue;
    const price = Number(row.f2);
    const prevClose = Number(row.f18);
    if (!Number.isFinite(price) || price <= 0) continue;
    const validPrev = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price;
    const changeAmt = Number.isFinite(Number(row.f4)) ? Number(row.f4) : price - validPrev;
    const changePct = Number.isFinite(Number(row.f3))
      ? Number(row.f3)
      : validPrev > 0
      ? Number(((changeAmt / validPrev) * 100).toFixed(2))
      : 0;
    const amount = Number(row.f6 || 0);
    const isStale = amount === 0 && price === validPrev && price > 0;
    const isOldBj = isStale && /^(43|83|87)/.test(code);

    out.set(meta.prefixed, {
      prefixed: meta.prefixed,
      code,
      name: String(row.f14 || meta.prefixed),
      price,
      prevClose: validPrev,
      changeAmt,
      changePct,
      source: "eastmoney",
      sourceLabel: "东方财富(备)",
      quoteTime: getNowTimestampString(),
      isStale,
      staleReason: isOldBj
        ? "北交所老号段已迁至 920xxx，请更新为现行代码"
        : isStale
        ? "当前无成交量（停牌或非交易时段定格价）"
        : "",
    });
  }
  return out;
}

export async function fetchStockQuotes(rawCodes, { skipCache = false } = {}) {
  const result = new Map();
  const pendingMap = new Map();

  for (const raw of rawCodes) {
    const norm = normalizeStockTicker(raw);
    const cacheKey = `stock:${norm.prefixed}`;
    if (!skipCache) {
      const cached = getCachedQuote(cacheKey);
      if (cached) {
        result.set(norm.prefixed, cached);
        continue;
      }
    }
    pendingMap.set(norm.prefixed, norm);
  }

  const providers = [
    { name: "tencent", fn: fetchStocksFromTencent },
    { name: "sina", fn: fetchStocksFromSina },
    { name: "eastmoney", fn: fetchStocksFromEastmoney },
  ];

  for (const provider of providers) {
    const remaining = [...pendingMap.values()];
    if (remaining.length === 0) break;
    if (isCircuitOpen(provider.name)) continue;

    try {
      const fetched = await provider.fn(remaining);
      for (const [prefixed, quote] of fetched.entries()) {
        result.set(prefixed, quote);
        setCachedQuote(`stock:${prefixed}`, quote);
        pendingMap.delete(prefixed);
      }
    } catch (err) {
      if (err?.rateLimited || err?.name === "AbortError") {
        tripCircuit(provider.name);
      }
    }
  }

  return result;
}

/* ==================== 支付宝 / 场外公募基金三级源 ==================== */

async function fetchFundFromFundgz(code) {
  const url = `https://fundgz.1234567.com.cn/js/${code}.js?rt=${Date.now()}`;
  const text = await fetchTextWithTimeout(url, { encoding: "utf-8" });
  const match = text.match(/jsonpgz\((\{[\s\S]*?\})\)/);
  if (!match) return null;
  const data = JSON.parse(match[1]);
  const dwjz = Number(data.dwjz);
  const gsz = Number(data.gsz);
  const gszzl = Number(data.gszzl);
  const hasEstimate = Number.isFinite(gsz) && gsz > 0;
  const price = hasEstimate ? gsz : dwjz;
  if (!Number.isFinite(price) || price <= 0) return null;
  const prevClose = Number.isFinite(dwjz) && dwjz > 0 ? dwjz : price;
  const changeAmt = hasEstimate ? price - prevClose : 0;
  const changePct = hasEstimate && Number.isFinite(gszzl) ? gszzl : 0;

  return {
    prefixed: `fund:${code}`,
    code,
    name: String(data.name || code),
    price,
    prevClose,
    changeAmt,
    changePct,
    source: "fundgz",
    sourceLabel: hasEstimate ? "天天基金估值" : "天天基金净值",
    quoteTime: String(data.gztime || data.jzrq || getNowTimestampString()),
    isStale: false,
    staleReason: "",
  };
}

async function fetchFundFromPingzhongdata(code) {
  const url = `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
  const text = await fetchTextWithTimeout(url, { encoding: "utf-8" });
  const nameMatch = text.match(/fS_name\s*=\s*"([^"]+)"/);
  const trendMatch = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
  if (!trendMatch) return null;
  const trend = JSON.parse(trendMatch[1]);
  if (!Array.isArray(trend) || trend.length === 0) return null;
  const latest = trend[trend.length - 1];
  const prev = trend.length >= 2 ? trend[trend.length - 2] : latest;
  const price = Number(latest?.y);
  const prevClose = Number(prev?.y);
  if (!Number.isFinite(price) || price <= 0) return null;
  const validPrev = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price;
  const changeAmt = price - validPrev;
  const changePct =
    Number.isFinite(Number(latest?.equityReturn))
      ? Number(latest.equityReturn)
      : validPrev > 0
      ? Number(((changeAmt / validPrev) * 100).toFixed(2))
      : 0;
  const dt = latest?.x ? new Date(Number(latest.x)).toISOString().slice(0, 10) : getNowTimestampString();

  return {
    prefixed: `fund:${code}`,
    code,
    name: nameMatch ? nameMatch[1] : code,
    price,
    prevClose: validPrev,
    changeAmt,
    changePct,
    source: "pingzhongdata",
    sourceLabel: "天天基金净值(备)",
    quoteTime: dt,
    isStale: false,
    staleReason: "",
  };
}

async function fetchFundFromSina(code) {
  const url = `https://hq.sinajs.cn/list=f_${code}`;
  const text = await fetchTextWithTimeout(url, {
    encoding: "gb18030",
    headers: { Referer: "https://finance.sina.com.cn" },
  });
  const firstQuote = text.indexOf('"');
  const lastQuote = text.lastIndexOf('"');
  if (lastQuote <= firstQuote) return null;
  const vals = text.slice(firstQuote + 1, lastQuote).split(",");
  if (vals.length < 5) return null;

  const name = String(vals[0] || code).trim();
  const price = Number(vals[1]);
  const prevClose = Number(vals[3]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const validPrev = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price;
  const changeAmt = price - validPrev;
  const changePct = validPrev > 0 ? Number(((changeAmt / validPrev) * 100).toFixed(2)) : 0;

  return {
    prefixed: `fund:${code}`,
    code,
    name,
    price,
    prevClose: validPrev,
    changeAmt,
    changePct,
    source: "sina_fund",
    sourceLabel: "新浪基金(备)",
    quoteTime: vals[4] || getNowTimestampString(),
    isStale: false,
    staleReason: "",
  };
}

async function fetchSingleFundQuote(code, { skipCache = false } = {}) {
  const cacheKey = `fund:${code}`;
  if (!skipCache) {
    const cached = getCachedQuote(cacheKey);
    if (cached) return cached;
  }

  const providers = [
    { name: "fundgz", fn: fetchFundFromFundgz },
    { name: "pingzhongdata", fn: fetchFundFromPingzhongdata },
    { name: "sina_fund", fn: fetchFundFromSina },
  ];

  for (const provider of providers) {
    if (isCircuitOpen(provider.name)) continue;
    try {
      const q = await provider.fn(code);
      if (q) {
        setCachedQuote(cacheKey, q);
        return q;
      }
    } catch (err) {
      if (err?.rateLimited || err?.name === "AbortError") {
        tripCircuit(provider.name);
      }
    }
  }
  return null;
}

export async function fetchFundQuotes(rawCodes, { skipCache = false } = {}) {
  const uniqueCodes = [...new Set(rawCodes.map((c) => normalizeFundCode(c)))];
  const result = new Map();

  // 低并发（最多 2 路）+ 温和间隔防风控
  for (let i = 0; i < uniqueCodes.length; i += 2) {
    const batch = uniqueCodes.slice(i, i + 2);
    const settled = await Promise.all(
      batch.map((code) => fetchSingleFundQuote(code, { skipCache }))
    );
    batch.forEach((code, idx) => {
      if (settled[idx]) {
        result.set(code, settled[idx]);
      }
    });
    if (i + 2 < uniqueCodes.length && !customFetchImpl) {
      await new Promise((r) => setTimeout(r, 120 + Math.floor(Math.random() * 80)));
    }
  }
  return result;
}

export async function lookupMarketQuote(category, rawCode, { skipCache = false } = {}) {
  if (category === "stock") {
    const norm = normalizeStockTicker(rawCode);
    const map = await fetchStockQuotes([norm.prefixed], { skipCache });
    const quote = map.get(norm.prefixed);
    if (!quote) {
      throw new Error(`未查到证券「${rawCode}」的行情，请核对 6 位代码或稍后重试`);
    }
    return quote;
  }
  if (category === "fund") {
    const code = normalizeFundCode(rawCode);
    const map = await fetchFundQuotes([code], { skipCache });
    const quote = map.get(code);
    if (!quote) {
      throw new Error(`未查到基金「${rawCode}」的净值，请核对 6 位基金代码或稍后重试`);
    }
    return quote;
  }
  throw new Error("仅股票与基金账户支持自动行情查询");
}

export function computeHoldingValuation(shares, quote) {
  const qty = Number(shares);
  if (!Number.isFinite(qty) || qty <= 0) {
    return {
      balanceCents: 0,
      dailyPnlCents: 0,
      navMicros: Math.round((quote.price || 0) * 10000),
      changePct: Number(quote.changePct || 0),
    };
  }
  const balanceCents = Math.round(qty * quote.price * 100);
  const dailyPnlCents =
    quote.prevClose > 0 ? Math.round(qty * (quote.price - quote.prevClose) * 100) : 0;
  return {
    balanceCents,
    dailyPnlCents,
    navMicros: Math.round(quote.price * 10000),
    changePct: Number(quote.changePct || 0),
  };
}

export async function syncUserMarketAccounts(userId, { skipCache = false } = {}) {
  const db = await getDb();
  const rows = await db.all(
    `SELECT * FROM fund_accounts
     WHERE user_id = ? AND auto_sync = 1 AND ticker != '' AND shares > 0
       AND category IN ('stock', 'fund')
     ORDER BY sort_order ASC, id ASC`,
    [userId]
  );

  if (rows.length === 0) {
    return { total: 0, synced: 0, failed: 0, items: [] };
  }

  const stockRows = rows.filter((r) => r.category === "stock");
  const fundRows = rows.filter((r) => r.category === "fund");

  const stockNorms = new Map();
  const failedItems = [];
  const validStockPrefixed = [];
  for (const r of stockRows) {
    try {
      const norm = normalizeStockTicker(r.ticker);
      stockNorms.set(r.id, norm);
      validStockPrefixed.push(norm.prefixed);
    } catch (err) {
      failedItems.push({ id: r.id, name: r.name, ticker: r.ticker, status: "failed", reason: err.message });
    }
  }

  const fundNorms = new Map();
  const validFundCodes = [];
  for (const r of fundRows) {
    try {
      const code = normalizeFundCode(r.ticker);
      fundNorms.set(r.id, code);
      validFundCodes.push(code);
    } catch (err) {
      failedItems.push({ id: r.id, name: r.name, ticker: r.ticker, status: "failed", reason: err.message });
    }
  }

  const [stockQuotes, fundQuotes] = await Promise.all([
    validStockPrefixed.length > 0 ? fetchStockQuotes(validStockPrefixed, { skipCache }) : new Map(),
    validFundCodes.length > 0 ? fetchFundQuotes(validFundCodes, { skipCache }) : new Map(),
  ]);

  const now = getNowTimestampString();
  const updates = [];
  const items = [...failedItems];

  for (const r of stockRows) {
    const norm = stockNorms.get(r.id);
    if (!norm) continue;
    const quote = stockQuotes.get(norm.prefixed);
    if (!quote) {
      items.push({ id: r.id, name: r.name, ticker: r.ticker, status: "failed", reason: "全部行情源暂不可用" });
      continue;
    }
    if (quote.isStale && quote.staleReason.includes("920xxx")) {
      items.push({ id: r.id, name: r.name, ticker: r.ticker, status: "failed", reason: quote.staleReason });
      continue;
    }
    const val = computeHoldingValuation(r.shares, quote);
    updates.push({
      sql: `UPDATE fund_accounts
            SET balance_cents = ?, daily_pnl_cents = ?, quote_nav_micros = ?, quote_change_pct = ?,
                quote_source = ?, quote_updated_at = ?, updated_at = ?
            WHERE id = ? AND user_id = ?`,
      params: [
        val.balanceCents,
        val.dailyPnlCents,
        val.navMicros,
        val.changePct,
        quote.source,
        quote.quoteTime,
        now,
        r.id,
        userId,
      ],
    });
    items.push({
      id: r.id,
      name: r.name,
      ticker: norm.prefixed,
      quoteName: quote.name,
      price: quote.price,
      changePct: val.changePct,
      balanceCents: val.balanceCents,
      dailyPnlCents: val.dailyPnlCents,
      source: quote.source,
      sourceLabel: quote.sourceLabel,
      status: "synced",
      warning: quote.staleReason || "",
    });
  }

  for (const r of fundRows) {
    const code = fundNorms.get(r.id);
    if (!code) continue;
    const quote = fundQuotes.get(code);
    if (!quote) {
      items.push({ id: r.id, name: r.name, ticker: r.ticker, status: "failed", reason: "全部净值源暂不可用" });
      continue;
    }
    const val = computeHoldingValuation(r.shares, quote);
    updates.push({
      sql: `UPDATE fund_accounts
            SET balance_cents = ?, daily_pnl_cents = ?, quote_nav_micros = ?, quote_change_pct = ?,
                quote_source = ?, quote_updated_at = ?, updated_at = ?
            WHERE id = ? AND user_id = ?`,
      params: [
        val.balanceCents,
        val.dailyPnlCents,
        val.navMicros,
        val.changePct,
        quote.source,
        quote.quoteTime,
        now,
        r.id,
        userId,
      ],
    });
    items.push({
      id: r.id,
      name: r.name,
      ticker: code,
      quoteName: quote.name,
      price: quote.price,
      changePct: val.changePct,
      balanceCents: val.balanceCents,
      dailyPnlCents: val.dailyPnlCents,
      source: quote.source,
      sourceLabel: quote.sourceLabel,
      status: "synced",
      warning: "",
    });
  }

  if (updates.length > 0) {
    await db.batch(updates);
  }

  const synced = items.filter((i) => i.status === "synced").length;
  const failed = items.filter((i) => i.status === "failed").length;
  return { total: rows.length, synced, failed, items };
}
