import { problem, errorText, quoteText, message } from "./messages.mjs";
import { requestLanguage } from "./language.mjs";
import { translator } from "../public/js/i18n.js";
import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { containsFullCardNumber, VALID_CREDIT_CATEGORIES, VALID_FUND_CATEGORIES } from "./account-fields.mjs";
import { importBackup, currentBackup, readExportSnapshot, MAX_PART_BODY } from "./restore.mjs";
import { cleanRestoreUploads } from "./restore-schema.mjs";
import { getPageUpdate } from "./summary.mjs";
import { captureSnapshotForDate, removeSnapshot, revised, runAutoDailySnapshots } from "./archive.mjs";
export { captureSnapshotForDate, runAutoDailySnapshots };
import { moveItem, saveItem, stockTotals, valuationStatements } from "./items.mjs";
import { saveReviewSettings } from "./review-settings.mjs";
import { buildReview } from "./review.mjs";
import { reviewCsv, csvEscape } from "../public/js/review-csv.js";
import { fixed, decimal } from "../public/js/position.js";
import { saveInvestment } from "./investments.mjs";
import { quoteKind } from "./portfolio.mjs";
import { unpackBackup, validDate, MAX_RESTORE_BYTES } from "./backup.mjs";
import { enableLedger, expenseCategories as VALID_EXPENSE_CATEGORIES, recordCash } from "./cash.mjs";
import { saveStatement } from "./statements.mjs";
import { applyCheckin } from "./checkin.mjs";
import { budgetStatement, planMoney, reserveStatement, runPlanBatch, savePlan } from "./planning.mjs";
import { settlePlan } from "./payments.mjs";
import { ensureRecurring, saveRecurring } from "./recurring.mjs";
import { saveTemplate } from "./templates.mjs";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  getAuthStatus,
  getSessionSecret,
  getUserFromRequest,
  hashPassword,
  issueSessionCookie,
  recordLoginFailure,
  revokeSessionByRequest,
  verifyPassword,
} from "./auth.mjs";
import { getDb } from "./db.mjs";
import {
  computeHoldingValuation,
  fetchFundQuotes,
  fetchStockQuotes,
  lookupMarketQuote,
  normalizeFundCode,
  normalizeStockTicker,
  syncUserMarketAccounts,
} from "./market.mjs";
import {
  centsToYuanString,
  getLocalDateString,
  getNowTimestampString,
  yuanToCents,
} from "./money.mjs";
import {
  getDashboardPayload,
  createUserWithAccounts,
} from "./summary.mjs";

import { syncEntry } from "./sync.mjs";

function sendJson(res, status, data, extraHeaders = {}) {
  res._finishPost?.(status, data);
  // Store untranslated results for concurrent retries. Localize only response
  // fields owned by this API, never user names, notes or backup payloads.
  if (status >= 400 && data?.error instanceof Error) {
    data = { ...data, error: errorText(data.error, res._language) };
  } else if (Array.isArray(data?.failed)) {
    data = { ...data, failed: data.failed.map(row => ({
      ticker: row.ticker || message("market.empty", res._language),
      reason: errorText(row.reason, res._language),
    })) };
  }
  const body = JSON.stringify(data);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    ...extraHeaders,
  };
  if (res._acceptGzip !== undefined && Buffer.byteLength(body) >= 1024) {
    headers.Vary = "Accept-Encoding";
    if (res._acceptGzip) {
      // Keep large dashboard compression off the event loop.
      zlib.gzip(body, {level:zlib.constants.Z_BEST_SPEED}, (error, gz) => {
        if (res.destroyed) return;
        if (!error) headers["Content-Encoding"] = "gzip";
        res.writeHead(status, headers);
        res.end(error ? body : gz);
      });
      return;
    }
  }
  res.writeHead(status, headers);
  res.end(body);
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  if (req.body != null) {
    const parsed = typeof req.body === "object" && !Buffer.isBuffer(req.body);
    const raw = parsed ? JSON.stringify(req.body) : req.body;
    if (Buffer.byteLength(raw) > maxBytes) throw problem("request.size");
    if (parsed) return req.body;
    try {
      return raw.toString().trim() ? JSON.parse(raw.toString()) : {};
    } catch {
      throw problem("request.json");
    }
  }
  const chunks = [];
  let totalLen = 0;
  for await (const chunk of req) {
    totalLen += chunk.length;
    if (totalLen > maxBytes) {
      throw problem("request.size");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw problem("request.json");
  }
}

// Only legacy creates without durable business receipts need this per-process
// retry window. Authenticate every attempt before looking up a prior result.
const keyedCreates = new Set([
  "/api/credit-accounts", "/api/fund-accounts", "/api/fund-accounts/batch",
  "/api/expenses", "/api/wool-records", "/api/stockpile-items", "/api/import",
]);
const recentPosts = new Map();
// Do not keep the request, response or import body alive via a timer closure.
const expirePost = scope => recentPosts.delete(scope);
const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function claimPost(req, res, userId, path, key, body) {
  const scope = fingerprint([userId, req.headers.cookie, path, key]);
  const digest = fingerprint(body);
  const prior = recentPosts.get(scope);
  if (prior) {
    if (prior.digest !== digest) return { status:409, data:{ error:problem("request.changed") } };
    return prior.result;
  }
  const { promise, resolve } = Promise.withResolvers();
  recentPosts.set(scope, { digest, result:promise });
  res._finishPost = (status, data) => {
    delete res._finishPost;
    if (status >= 400) {
      recentPosts.delete(scope);
      resolve({status, data});
      return;
    }
    // Start the retry window on completion. A slow write must never expire in flight.
    resolve({status, data:{...data, deduplicated:true}});
    setTimeout(expirePost, 60_000, scope).unref();
  };
}

export async function handleApiRequest(req, res, urlObj) {
  const { pathname, searchParams } = urlObj;
  const method = req.method || "GET";
  const language = requestLanguage(req.headers, searchParams);
  res._language = language;
  const tr = translator(language);

  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    const csrfHeader = req.headers["x-requested-with"];
    if (csrfHeader !== "PersonalWealth") {
      return sendJson(res, 403, { error: tr("auth.forbidden") });
    }
  }

  try {
    // 校验 SESSION_SECRET 环境变量是否已配置
    getSessionSecret();

    // 1. 认证状态查询
    if (pathname === "/api/auth/status" && method === "GET") {
      const [user, status] = await Promise.all([
        getUserFromRequest(req),
        getAuthStatus(),
      ]);
      return sendJson(res, 200, {
        authenticated: Boolean(user),
        user,
        ...status,
      });
    }

    // 2. 注册账号
    if (pathname === "/api/auth/register" && method === "POST") {
      const { allowRegistration } = await getAuthStatus();
      if (!allowRegistration) {
        return sendJson(res, 403, {
          error: tr("auth.closed"),
        });
      }
      const body = await readJsonBody(req);
      const username = String(body.username ?? "").trim();
      const password = String(body.password ?? "");

      if (username.length < 2 || username.length > 32) {
        return sendJson(res, 400, { error: tr("auth.userLength") });
      }
      if (password.length < 8 || password.length > 128) {
        return sendJson(res, 400, { error: tr("auth.passwordLength") });
      }

      const db = await getDb();
      const existing = await db.get(
        "SELECT id FROM users WHERE lower(username) = lower(?)",
        [username]
      );
      if (existing) {
        return sendJson(res, 409, { error: tr("auth.taken") });
      }

      const userId = await createUserWithAccounts(db, username, hashPassword(password), language);
      const cookie = await issueSessionCookie(userId, req);

      return sendJson(
        res,
        200,
        { ok: true, user: { id: userId, username } },
        { "Set-Cookie": cookie }
      );
    }

    // 3. 登录账号
    if (pathname === "/api/auth/login" && method === "POST") {
      const body = await readJsonBody(req);
      const username = String(body.username ?? "").trim();
      const password = String(body.password ?? "");

      if (!username || !password) {
        return sendJson(res, 400, { error: tr("auth.required") });
      }

      const forwarded =
        req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "local";
      const ip = String(forwarded).split(",")[0].trim();
      const limitKey = `${ip}:${username.toLowerCase()}`;

      const rate = await checkLoginRateLimit(limitKey);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: tr("auth.rate", { seconds:rate.retryAfterSec }),
        });
      }

      const db = await getDb();
      const row = await db.get(
        "SELECT id, username, password_hash FROM users WHERE lower(username) = lower(?)",
        [username]
      );

      if (!row || !verifyPassword(password, row.password_hash)) {
        await recordLoginFailure(limitKey);
        return sendJson(res, 401, { error: tr("auth.invalid") });
      }

      await clearLoginFailures(limitKey);
      const cookie = await issueSessionCookie(Number(row.id), req);
      return sendJson(
        res,
        200,
        { ok: true, user: { id: Number(row.id), username: row.username } },
        { "Set-Cookie": cookie }
      );
    }

    // 4. 退出登录
    if (pathname === "/api/auth/logout" && method === "POST") {
      const clearCookie = await revokeSessionByRequest(req);
      return sendJson(res, 200, { ok: true }, { "Set-Cookie": clearCookie });
    }

    // 4.5 每日自动兜底快照定时接口（供 Vercel Cron 每晚 23 点档触发）
    if (pathname === "/api/cron/daily-snapshot" && method === "GET") {
      const cronSecret = process.env.CRON_SECRET;
      const authHeader = String(req.headers.authorization || "");
      const ua = String(req.headers["user-agent"] || "");
      const authorized = cronSecret
        ? authHeader === `Bearer ${cronSecret}`
        : ua.includes("vercel-cron") || req.headers["x-internal-cron"] === "1";

      if (!authorized) {
        return sendJson(res, 401, { error: problem("request.cron") });
      }

      const dateParam = searchParams.get("date") || undefined;
      if (dateParam && !validDate(dateParam)) return sendJson(res, 400, { error: problem("request.date") });
      const result = await runAutoDailySnapshots(dateParam);
      return sendJson(res, result.failed ? 503 : 200, { ok: !result.failed, ...result });
    }

    // === 以下所有接口均强制要求已登录，并严格按 user.id 隔离个人数据 ===
    // Read the watermark in the authenticated SELECT, before any dashboard
    // reads. A concurrent write must never mark an older result as current.
    const versioned = method === "GET" && ["/api/dashboard","/api/pages","/api/sync/version"].includes(pathname);
    const user = await getUserFromRequest(req, versioned);
    if (!user) {
      return sendJson(res, 401, { error: tr("auth.expired") });
    }
    const expectedOwner = req.headers["x-ledger-owner"];
    if (expectedOwner !== undefined && expectedOwner !== String(user.id)) {
      return sendJson(res, 401, { error: tr("auth.switched") });
    }
    const rawKey = method === "POST" && String(req.headers["x-idempotency-key"] || "").trim();
    let keyedBody;
    if (rawKey && keyedCreates.has(pathname) && !(pathname === "/api/import" && searchParams.get("preview") === "1")) {
      keyedBody = await readJsonBody(req, pathname === "/api/import" ? MAX_RESTORE_BYTES : undefined);
      if (!keyedBody || typeof keyedBody !== "object" || Array.isArray(keyedBody)) throw problem("request.body");
      const itemEvent = ["/api/wool-records", "/api/stockpile-items"].includes(pathname) && keyedBody.event_id;
      if (!itemEvent) {
        const prior = claimPost(req, res, user.id, pathname, rawKey, keyedBody);
        if (prior) {
          const {status, data} = await prior;
          return sendJson(res, status, data);
        }
      }
    }
    if (pathname === "/api/sync/version" && method === "GET") {
      return sendJson(res, 200, {owner:user.id, version:user.ledgerVersion, today:getLocalDateString()});
    }
    if (pathname === "/api/sync/entries" && method === "POST") {
      return sendJson(res, 200, await syncEntry(user.id, await readJsonBody(req)));
    }

    if (method === "PUT" && ["/api/review-goals", "/api/home-layout"].includes(pathname)) {
      return sendJson(res, 200, await saveReviewSettings(user.id, await readJsonBody(req), pathname === "/api/home-layout"));
    }
    if (pathname === "/api/review" && method === "GET") {
      const payload = await getDashboardPayload(user, undefined, "review");
      const report = await buildReview(payload, searchParams.get("period"), language);
      if (searchParams.get("format") !== "csv") return sendJson(res, 200, report);
      res.writeHead(200, {
        "Content-Type":"text/csv; charset=utf-8", "Cache-Control":"no-store",
        "Content-Disposition":`attachment; filename="review-${report.period}.csv"`,
      });
      return res.end(reviewCsv(report, language));
    }

    if (pathname === "/api/pages" && method === "GET") {
      const page = await getPageUpdate(await getDb(),user.id,getLocalDateString(),searchParams.get("scope"),searchParams);
      return sendJson(res,200,{...page,version:user.ledgerVersion});
    }

    // 5. 仪表盘聚合数据
    if (pathname === "/api/dashboard" && method === "GET") {
      const dateParam = searchParams.get("date") || undefined;
      if (dateParam && !validDate(dateParam)) return sendJson(res, 400, { error: problem("request.query") });
      const scope = searchParams.get("scope") || "full";
      // A concurrent change during the read must leave an older watermark.
      const version = user.ledgerVersion, today = getLocalDateString();
      // The caller already has this exact query in memory. Authenticate and
      // check the owner above, then validate the day and the database watermark.
      if (expectedOwner && !dateParam && req.headers["x-dashboard-version"] === today + "/" + version &&
          ["overview","accounts","expenses","bills","history","wool","stockpile","flow","review"].includes(scope)) {
        return sendJson(res, 200, {unchanged:true, owner:user.id, today, version});
      }
      const payload = await getDashboardPayload(user, scope === "review" ? undefined : dateParam, scope, searchParams);
      payload.ledgerVersion = version;
      if (scope === "review") payload.review = await buildReview(payload, searchParams.get("period"), language);
      // Deleted IDs only travel in a complete backup, for replay protection.
      if (scope === "full") {
        for (const key of ["entryTemplates","woolRecords","stockpileItems"]) payload[key] = payload[key].filter(t => !t.deleted);
      }
      return sendJson(res, 200, payload);
    }

    if (pathname === "/api/investments" && ["POST", "DELETE"].includes(method)) {
      return sendJson(res, 200, await saveInvestment(user.id, await readJsonBody(req), method === "DELETE"));
    }
    if (pathname === "/api/statement-batches" && ["POST", "DELETE"].includes(method)) {
      return sendJson(res, 200, await saveStatement(user.id, await readJsonBody(req), method === "DELETE"));
    }
    if (pathname === "/api/recurring" && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return sendJson(res, 200, await saveRecurring(user.id, await readJsonBody(req), method));
    }
    if (pathname === "/api/entry-templates" && ["POST", "PUT", "DELETE"].includes(method)) {
      return sendJson(res, 200, await saveTemplate(user.id, await readJsonBody(req), method));
    }
    if (pathname === "/api/bills" && ["POST", "PUT", "DELETE"].includes(method)) {
      return sendJson(res, 200, await savePlan(user.id, await readJsonBody(req), method));
    }
    if (pathname === "/api/bill-payments" && ["POST", "DELETE"].includes(method)) {
      return sendJson(res, 200, await settlePlan(user.id, await readJsonBody(req), method === "DELETE"));
    }

    if (pathname === "/api/cash-ledger" && method === "POST") {
      return sendJson(res, 200, await enableLedger(user.id, await readJsonBody(req)));
    }
    if (pathname === "/api/transactions" && method === "GET") {
      const row = await (await getDb()).get("SELECT * FROM cash_transactions WHERE user_id=? AND transaction_id=?",
        [user.id,searchParams.get("id")]);
      return row ? sendJson(res,200,row) : sendJson(res,404,{error:problem("request.entry")});
    }
    if (pathname === "/api/transactions" && ["POST", "DELETE"].includes(method)) {
      return sendJson(res, 200, await recordCash(user.id, await readJsonBody(req), method === "DELETE"));
    }

    // 6. 偏好设置与密码修改
    if (pathname === "/api/settings" && method === "PATCH") {
      const body = await readJsonBody(req);
      const db = await getDb();

      // A combined PATCH must either commit every setting or leave the ledger unchanged.
      const statements = [];
      if (body.stockpile_valuation_mode !== undefined) {
        const mode = body.stockpile_valuation_mode;
        if (mode !== "cost" && mode !== "market") {
          return sendJson(res, 400, { error: problem("settings.inventory") });
        }
        statements.push(...await valuationStatements(db, user.id, mode));
      }

      if (body.monthly_budget_yuan !== undefined) {
        statements.push(budgetStatement(user.id, body.budget_month, planMoney(body.monthly_budget_yuan)));
      }
      if (body.reserve_yuan !== undefined) {
        statements.push(reserveStatement(user.id, planMoney(body.reserve_yuan)));
      }

      if (body.newPassword !== undefined) {
        const currentPassword = String(body.currentPassword ?? "");
        const newPassword = String(body.newPassword ?? "");
        if (newPassword.length < 8 || newPassword.length > 128) {
          return sendJson(res, 400, { error: tr("auth.newLength") });
        }
        const row = await db.get("SELECT password_hash FROM users WHERE id = ?", [
          user.id,
        ]);
        if (!row || !verifyPassword(currentPassword, row.password_hash)) {
          return sendJson(res, 400, { error: tr("auth.currentWrong") });
        }
        // The previously verified value must still match when the transaction runs.
        statements.push({
          sql: "UPDATE users SET password_hash=CASE WHEN password_hash=? THEN ? ELSE NULL END WHERE id=?",
          params: [row.password_hash, hashPassword(newPassword), user.id],
        });
      }

      if (statements.length) await runPlanBatch(db, statements);

      return sendJson(res, 200, { ok: true });
    }

    // 7. 批量快速更新资金与负债（原子事务）
    if (pathname === "/api/quick-balances" && method === "POST") {
      const body = await readJsonBody(req);
      const result = await applyCheckin(user.id, body);
      return sendJson(res, 200, { ok: true, ...result });
    }

    // 8. 信用付 / 负债账户 CRUD
    if (pathname === "/api/credit-accounts") {
      const db = await getDb();
      const now = getNowTimestampString();

      const resolveCreditAmounts = (category, body) => {
        if (category !== "credit_card") {
          return {
            creditLimitCents: 0,
            remainingLimitCents: 0,
            currentDebtCents: yuanToCents(body.current_debt_yuan, false),
          };
        }
        const rawLimit = String(body.credit_limit_yuan ?? "").trim();
        if (rawLimit === "") {
          throw problem("account.limit");
        }
        const creditLimitCents = yuanToCents(rawLimit, false);
        const rawRem =
          body.remaining_limit_yuan !== undefined
            ? String(body.remaining_limit_yuan).trim()
            : "";

        if (rawRem !== "") {
          const remainingLimitCents = yuanToCents(rawRem, false);
          const currentDebtCents = Math.max(0, creditLimitCents - remainingLimitCents);
          return { creditLimitCents, remainingLimitCents, currentDebtCents };
        }
        if (body.current_debt_yuan !== undefined && String(body.current_debt_yuan).trim() !== "") {
          const currentDebtCents = yuanToCents(body.current_debt_yuan, false);
          const remainingLimitCents = Math.max(0, creditLimitCents - currentDebtCents);
          return { creditLimitCents, remainingLimitCents, currentDebtCents };
        }
        throw problem("account.available");
      };

      if (method === "POST") {
        const body = keyedBody ?? await readJsonBody(req);
        const category = body.category;
        if (!VALID_CREDIT_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: problem("account.creditType") });
        }
        const bankOrPlatform = String(body.bank_or_platform ?? "").trim();
        const cardAlias = String(body.card_alias ?? "").trim();
        if (!bankOrPlatform) {
          return sendJson(res, 400, { error: problem("account.bank") });
        }
        if (containsFullCardNumber(bankOrPlatform) || containsFullCardNumber(cardAlias)) {
          return sendJson(res, 400, {
            error: problem("account.card"),
          });
        }
        const { creditLimitCents, remainingLimitCents, currentDebtCents } =
          resolveCreditAmounts(category, body);

        const inserted = await db.get(
          `INSERT INTO credit_accounts
            (user_id, category, bank_or_platform, card_alias, credit_limit_cents, remaining_limit_cents, current_debt_cents, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          [
            user.id,
            category,
            bankOrPlatform,
            cardAlias,
            creditLimitCents,
            remainingLimitCents,
            currentDebtCents,
            now,
          ]
        );
        return sendJson(res, 200, { ok: true, id: Number(inserted.id) });
      }

      if (method === "PUT") {
        const body = await readJsonBody(req);
        const id = Number(body.id);
        if (!id) return sendJson(res, 400, { error: problem("account.id") });
        const category = body.category;
        if (!VALID_CREDIT_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: problem("account.creditType") });
        }
        const bankOrPlatform = String(body.bank_or_platform ?? "").trim();
        const cardAlias = String(body.card_alias ?? "").trim();
        if (!bankOrPlatform) {
          return sendJson(res, 400, { error: problem("account.bank") });
        }
        if (containsFullCardNumber(bankOrPlatform) || containsFullCardNumber(cardAlias)) {
          return sendJson(res, 400, {
            error: problem("account.card"),
          });
        }
        const { creditLimitCents, remainingLimitCents, currentDebtCents } =
          resolveCreditAmounts(category, body);

        const current = await db.get("SELECT * FROM credit_accounts WHERE id = ? AND user_id = ?", [id, user.id]);
        if (!current || (body.revision ?? 0) !== current.revision) return sendJson(res, 409, { error: problem("account.debt") });
        if (current.ledger_since && (category !== current.category || creditLimitCents !== current.credit_limit_cents ||
            remainingLimitCents !== current.remaining_limit_cents || currentDebtCents !== current.current_debt_cents)) {
          throw problem("account.adjust");
        }
        const r = await db.run(
          `UPDATE credit_accounts
           SET revision = revision + 1, category = ?, bank_or_platform = ?, card_alias = ?, credit_limit_cents = ?, remaining_limit_cents = ?, current_debt_cents = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND revision = ?`,
          [
            category,
            bankOrPlatform,
            cardAlias,
            creditLimitCents,
            remainingLimitCents,
            currentDebtCents,
            now,
            id,
            user.id,
            current.revision,
          ]
        );
        if (r.changes === 0) {
          if (body.revision !== undefined) return sendJson(res, 409, { error: problem("account.debt") });
          return sendJson(res, 404, { error: problem("account.missing") });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (method === "DELETE") {
        const id = Number(searchParams.get("id"));
        if (!id) return sendJson(res, 400, { error: problem("account.id") });
        if (await db.get("SELECT id FROM credit_accounts WHERE id = ? AND user_id = ? AND ledger_since IS NOT NULL", [id, user.id])) {
          throw problem("account.trackedCredit");
        }
        if (await db.get("SELECT plan_id FROM bill_plans WHERE credit_id = ? AND user_id = ?", [id, user.id]) ||
            await db.get("SELECT rule_id FROM recurring_rules WHERE credit_id = ? AND user_id = ?", [id, user.id])) {
          throw problem("account.bill");
        }
        const revision = searchParams.get("revision");
        const r = await db.run(
          "DELETE FROM credit_accounts WHERE id = ? AND user_id = ? AND ledger_since IS NULL AND revision = ?",
          [id, user.id, Number(revision)]
        );
        if (r.changes === 0) {
          if (revision !== null) return sendJson(res, 409, { error: problem("account.debt") });
          return sendJson(res, 404, { error: problem("account.missing") });
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    // 9. 理财 / 资金账户 CRUD
    if (pathname === "/api/fund-accounts") {
      const db = await getDb();
      const now = getNowTimestampString();

      if (method === "POST" || method === "PUT") {
        const body = keyedBody ?? await readJsonBody(req);
        const { category } = body, id = Number(body.id);
        if (!VALID_FUND_CATEGORIES.includes(category)) throw problem("account.type");
        const name = String(body.name ?? "").trim();
        if (!name) throw problem("account.name");
        if (containsFullCardNumber(name)) throw problem("account.private");
        const invested = category === "stock" || category === "fund";
        const existing = method === "PUT" ? await db.get("SELECT * FROM fund_accounts WHERE id=? AND user_id=?", [id, user.id]) : null;
        if (method === "PUT" && !id) throw problem("account.id");
        if (method === "PUT" && !existing) return sendJson(res, 404, { error: problem("account.missing") });
        const changed = () => sendJson(res, 409, { error: problem("account.balance") });
        if (existing && body.revision !== undefined && body.revision !== existing.revision) return changed();
        const tracked = existing?.investment_since;
        const raw = invested ? String(body.ticker ?? (tracked ? existing.ticker : "")).trim() : "";
        const ticker = !raw ? "" : category === "stock" ? normalizeStockTicker(raw).prefixed : normalizeFundCode(raw);
        const auto = invested && (body.auto_sync ?? (tracked && existing.auto_sync)) ? 1 : 0;
        if (tracked) {
          if (category !== existing.category || body.revision !== existing.revision ||
              (body.balance_yuan != null && yuanToCents(body.balance_yuan) !== existing.balance_cents) ||
              (body.shares != null && fixed(body.shares) !== existing.shares_micros)) return changed();
          if ((existing.ticker && existing.ticker !== ticker) || (auto && !ticker)) throw problem("account.ticker");
          const r = await db.run(`UPDATE fund_accounts SET name=?, auto_sync=?, ticker=?, revision=revision+1
            WHERE id=? AND user_id=? AND revision=?`, [name, auto, ticker, id, user.id, existing.revision]);
          return r.changes ? sendJson(res, 200, { ok: true }) : changed();
        }
        let balance = yuanToCents(body.balance_yuan, false);
        if (existing?.ledger_since && (invested || balance !== existing.balance_cents)) {
          throw problem("account.tracked");
        }
        if (existing?.revision && body.revision === undefined) return changed();
        if (existing && invested && await db.get("SELECT payment_id FROM bill_payments WHERE user_id=? AND fund_id=?", [user.id,id])) {
          throw problem("account.payment");
        }
        const units = invested ? fixed(body.shares || 0) : 0;
        if (auto && (!ticker || !units)) throw problem("account.auto");
        let quote = null;
        if (auto && body.sync_now !== false) {
          quote = await lookupMarketQuote(category, ticker).catch(() => null);
          if (quote?.isStale && quote.staleReason.includes("920xxx")) quote = null;
          if (quote && (!validDate(quote.quoteTime?.slice(0,10)) || quote.quoteTime.slice(0,10) > now.slice(0,10))) quote = null;
          if (quote && existing?.ticker === ticker && existing.price_kind !== "manual" &&
              (existing.price_day > quote.quoteTime.slice(0,10) ||
              (existing.price_day === quote.quoteTime.slice(0,10) && existing.price_kind === "confirmed" && quote.estimated))) {
            throw problem("account.stale");
          }
        }
        const val = quote && computeHoldingValuation(decimal(units), quote);
        const pnl = invested && !auto ? yuanToCents(body.daily_pnl_yuan, true) : 0;
        if (val) balance = val.balanceCents;
        const values = { category, name, balance_cents: balance, daily_pnl_cents: pnl, ticker,
          shares: Number(decimal(units)), shares_micros: units, quote_nav_micros: val?.navMicros ?? 0,
          quote_change_pct: val?.changePct ?? 0, quote_source: quote?.source ?? "", quote_updated_at: quote?.quoteTime ?? "",
          auto_sync: auto, updated_at: now, price_kind: quote ? quoteKind(category, quote) : invested ? "manual" : "",
          price_day: quote ? quote.quoteTime.slice(0,10) : invested ? now.slice(0,10) : "", fetched_at: quote ? now : "",
          value_change_cents: val ? val.valueChangeCents : existing && invested ? balance - existing.balance_cents : null };
        const keys = Object.keys(values);
        if (existing) {
          const r = await db.run(`UPDATE fund_accounts SET revision=revision+1, ${keys.map(k => k + "=?")}
            WHERE id=? AND user_id=? AND revision=?`, [...Object.values(values),id,user.id,existing.revision]);
          return r.changes ? sendJson(res, 200, { ok: true }) : changed();
        }
        const inserted = await db.get(`INSERT INTO fund_accounts(user_id,${keys}) VALUES (?,${keys.map(() => "?")}) RETURNING id`,
          [user.id, ...Object.values(values)]);
        return sendJson(res, 200, { ok: true, id: Number(inserted.id) });
      }

      if (method === "DELETE") {
        const id = Number(searchParams.get("id"));
        if (!id) return sendJson(res, 400, { error: problem("account.id") });
        if (await db.get("SELECT id FROM fund_accounts WHERE user_id = ? AND id = ? AND (ledger_since IS NOT NULL OR investment_since IS NOT NULL)", [user.id, id])) {
          throw problem("account.delete");
        }
        if (await db.get("SELECT payment_id FROM bill_payments WHERE fund_id = ? AND user_id = ?", [id, user.id])) {
          throw problem("account.linked");
        }
        const revision = searchParams.get("revision");
        const r = await db.run(
          "DELETE FROM fund_accounts WHERE id = ? AND user_id = ? AND ledger_since IS NULL AND investment_since IS NULL AND revision = ?",
          [id, user.id, Number(revision)]
        );
        if (r.changes === 0) {
          if (revision !== null) return sendJson(res, 409, { error: problem("account.balance") });
          return sendJson(res, 404, { error: problem("account.missing") });
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    // 9.4 批量导入股票 / 场内 ETF / 支付宝公募基金（一次查行情并批量入库）
    if (pathname === "/api/fund-accounts/batch" && method === "POST") {
      const body = keyedBody ?? await readJsonBody(req);
      const category = body.category === "stock" ? "stock" : body.category === "fund" ? "fund" : "";
      if (!category) {
        return sendJson(res, 400, { error: problem("market.batchType") });
      }
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length === 0) {
        return sendJson(res, 400, { error: problem("market.batch") });
      }
      if (rawItems.length > 50) {
        return sendJson(res, 400, { error: problem("market.count") });
      }

      const parsed = [];
      const failed = [];
      for (const item of rawItems) {
        const rawCode = String(item.ticker ?? "").trim();
        const shares = Number(item.shares);
        const customName = String(item.name ?? "").trim();
        if (!rawCode || !Number.isFinite(shares) || shares <= 0) {
          failed.push({ ticker: rawCode, reason: problem("market.units") });
          continue;
        }
        try {
          const key =
            category === "stock"
              ? normalizeStockTicker(rawCode).prefixed
              : normalizeFundCode(rawCode);
          parsed.push({ rawCode, key, shares, units: fixed(item.shares), customName });
        } catch (err) {
          failed.push({ ticker: rawCode, reason: err });
        }
      }

      const uniqueKeys = [...new Set(parsed.map((p) => p.key))];
      const quoteMap =
        uniqueKeys.length > 0
          ? category === "stock"
            ? await fetchStockQuotes(uniqueKeys)
            : await fetchFundQuotes(uniqueKeys)
          : new Map();

      const db = await getDb();
      const now = getNowTimestampString();
      const stmts = [];
      const created = [];

      for (const p of parsed) {
        const candidate = quoteMap.get(p.key);
        const day = candidate?.quoteTime?.slice(0,10);
        const q = validDate(day) && day <= now.slice(0,10) ? candidate : null;
        const isOldBj = q && q.isStale && q.staleReason.includes("920xxx");
        if (isOldBj) {
          failed.push({ ticker: p.rawCode, reason: problem("market.migrated") });
          continue;
        }
        const val = q ? computeHoldingValuation(decimal(p.units), q) : { balanceCents: 0, dailyPnlCents: 0, navMicros: 0, changePct: 0 };
        const finalName = p.customName || q?.name || p.key.toUpperCase();
        if (containsFullCardNumber(finalName)) {
          failed.push({ ticker: p.rawCode, reason: problem("market.card") });
          continue;
        }
        stmts.push({
          sql: `INSERT INTO fund_accounts
            (user_id, category, name, balance_cents, daily_pnl_cents, ticker, shares,
             quote_nav_micros, quote_change_pct, quote_source, quote_updated_at, auto_sync, updated_at, shares_micros, price_kind, price_day, fetched_at, value_change_cents)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
          params: [
            user.id,
            category,
            finalName,
            val.balanceCents,
            0,
            p.key,
            p.shares,
            val.navMicros,
            val.changePct,
            q?.source || "",
            q?.quoteTime || "",
            now, p.units, q ? quoteKind(category, q) : "", q?.quoteTime.slice(0,10) || "",
            q ? now : "", val.valueChangeCents ?? null,
          ],
        });
        created.push({
          ticker: p.key,
          name: finalName,
          shares: p.shares,
          balanceCents: val.balanceCents,
          quoteMatched: Boolean(q),
        });
      }

      if (stmts.length > 0) {
        await db.batch(stmts);
      }

      return sendJson(res, 200, {
        ok: true,
        createdCount: created.length,
        failedCount: failed.length,
        created,
        failed,
      });
    }

    // 9.5 实时行情查询与一键同步（A股/ETF/场外公募基金）
    if (pathname === "/api/market/quote" && method === "GET") {
      const category = searchParams.get("category") || "stock";
      const code = searchParams.get("code") || "";
      const quote = await lookupMarketQuote(category, code);
      return sendJson(res, 200, { ok: true, quote: { ...quote,
        sourceLabel: quoteText(quote.sourceLabel, language),
        staleReason: quoteText(quote.staleReason, language),
      } });
    }

    if (pathname === "/api/market/sync" && method === "POST") {
      const body = await readJsonBody(req);
      const result = await syncUserMarketAccounts(user.id, {
        skipCache: Boolean(body.force), revisions: body.revisions, language,
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (["/api/wool-records", "/api/stockpile-items"].includes(pathname) && ["POST","PUT","DELETE"].includes(method)) {
      const body = method === "DELETE" ? { id: searchParams.get("id"), revision: Number(searchParams.get("revision")) }
        : keyedBody ?? await readJsonBody(req);
      return sendJson(res, 200, await saveItem(user.id, pathname === "/api/wool-records", body, method));
    }
    if (pathname === "/api/item-events" && ["POST","DELETE"].includes(method)) {
      return sendJson(res, 200, await moveItem(user.id, await readJsonBody(req), method === "DELETE"));
    }

    // 11.5 每日消费记录 CRUD（独立流量指标，不二次扣减净资产）
    if (pathname === "/api/expenses") {
      const db = await getDb();
      const now = getNowTimestampString();

      if (method === "POST") {
        const body = keyedBody ?? await readJsonBody(req);
        const expenseDate = String(body.expense_date ?? "").trim();
        if (!validDate(expenseDate)) {
          return sendJson(res, 400, { error: problem("expense.date") });
        }
        const category = body.category;
        if (!VALID_EXPENSE_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: problem("cash.category") });
        }
        const amountCents = yuanToCents(body.amount_yuan, false);
        if (amountCents <= 0) {
          return sendJson(res, 400, { error: problem("expense.amount") });
        }
        const isLarge = body.is_large ? 1 : 0;
        const note = String(body.note ?? "").trim();

        const inserted = await db.get(
          `INSERT INTO daily_expenses
            (user_id, expense_date, category, amount_cents, is_large, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          [user.id, expenseDate, category, amountCents, isLarge, note, now]
        );
        return sendJson(res, 200, { ok: true, id: Number(inserted.id) });
      }

      if (method === "PUT") {
        const body = await readJsonBody(req);
        const id = Number(body.id);
        if (!id) return sendJson(res, 400, { error: problem("expense.id") });
        const expenseDate = String(body.expense_date ?? "").trim();
        if (!validDate(expenseDate)) {
          return sendJson(res, 400, { error: problem("expense.date") });
        }
        const category = body.category;
        if (!VALID_EXPENSE_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: problem("cash.category") });
        }
        const amountCents = yuanToCents(body.amount_yuan, false);
        if (amountCents <= 0) {
          return sendJson(res, 400, { error: problem("expense.amount") });
        }
        const isLarge = body.is_large ? 1 : 0;
        const note = String(body.note ?? "").trim();

        const r = await db.run(
          `UPDATE daily_expenses
           SET expense_date = ?, category = ?, amount_cents = ?, is_large = ?, note = ?
           WHERE id = ? AND user_id = ? AND bill_payment_id IS NULL AND transaction_id IS NULL`,
          [expenseDate, category, amountCents, isLarge, note, id, user.id]
        );
        if (r.changes === 0) {
          return sendJson(res, 404, { error: problem("request.missing") });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (method === "DELETE") {
        const id = Number(searchParams.get("id"));
        if (!id) return sendJson(res, 400, { error: problem("request.id") });
        const r = await db.run(
          "DELETE FROM daily_expenses WHERE id = ? AND user_id = ? AND bill_payment_id IS NULL AND transaction_id IS NULL",
          [id, user.id]
        );
        if (r.changes === 0) {
          return sendJson(res, 404, { error: problem("request.missing") });
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    // 12. 每日资产快照记录与删除
    if (pathname === "/api/snapshots" && method === "GET") {
      const db = await getDb();
      const snap = await db.get("SELECT * FROM daily_snapshots WHERE user_id = ? AND id = ?", [
        user.id, Number(searchParams.get("id")) || 0,
      ]);
      if (!snap) return sendJson(res, 404, { error: problem("archive.missing") });
      return sendJson(res, 200, (await revised(db,user.id,[snap]))[0]);
    }

    if (pathname === "/api/snapshots") {
      if (method === "POST") {
        const body = await readJsonBody(req);
        const snapshotDate = String(body.snapshot_date || getLocalDateString()).trim();
        if (!validDate(snapshotDate)) {
          return sendJson(res, 400, { error: problem("archive.date") });
        }
        const note = String(body.note ?? "").trim();
        if (body.origin != null && !["copy","backfill"].includes(body.origin)) throw problem("archive.source");
        const saved = await captureSnapshotForDate(user, snapshotDate, note, { ...body, isAuto:false });
        return sendJson(res, 200, { ok: true, deduplicated:!saved });
      }

      if (method === "DELETE") {
        const id = Number(searchParams.get("id"));
        if (!id) return sendJson(res, 400, { error: problem("archive.snapshot") });
        const db = await getDb();
        if (!await removeSnapshot(db,user.id,id)) return sendJson(res,404,{error:problem("archive.denied")});
        return sendJson(res, 200, { ok: true });
      }
    }

    if (pathname === "/api/restore-point" && method === "GET") {
      const db = await getDb();
      await cleanRestoreUploads(db);
      const point = await db.get("SELECT created_at FROM restore_points WHERE user_id = ?", [user.id]);
      return sendJson(res, 200, { createdAt: point?.created_at ?? null });
    }

    // 13. 个人数据备份导出（JSON / CSV）
    if (pathname === "/api/export" && method === "GET") {
      const format = searchParams.get("format") || "json";
      const dateTag = getLocalDateString();
      if (format === "rollback") {
        const db = await getDb();
        const point = await db.get("SELECT * FROM restore_points WHERE user_id = ?", [user.id]);
        if (!point) return sendJson(res, 404, { error: problem("restore.empty") });
        return sendJson(res, 200, unpackBackup(point.backup_gzip), {
          "Content-Disposition": `attachment; filename="ledger-before-${point.created_at.slice(0, 10)}.json"`,
        });
      }
      if (format === "csv") {
        const db = await getDb();
        // Materialize pending cycles before taking the export watermark.
        await ensureRecurring(db, user.id);
        const { payload } = await readExportSnapshot(db, user, "archive.export");
        const lines = [];
        lines.push(tr("csv.dailySnapshots"));
        lines.push(
          [
            tr("report.date"),
            tr("csv.netWorthCny"),
            tr("csv.changeCny"),
            tr("csv.comparisonDate"),
            tr("csv.totalFundsCny"),
            tr("csv.totalDebtCny"),
            tr("csv.inventoryIncludedCny"),
            tr("csv.inventoryBasis"),
            tr("csv.dailyInvestmentReturnCnyReference"),
            tr("csv.dailySpendingCnyReference"),
            tr("csv.dailyNetRewardsCnyReference"),
            tr("csv.snapshotSource"),tr("csv.updates"),tr("csv.incomeAtSnapshotCny"),
            tr("forms.note"),
          ].join(",")
        );
        for (const s of payload.snapshots) {
          lines.push(
            [
              s.snapshot_date,
              centsToYuanString(s.net_worth_cents),
              s.net_worth_change_cents !== null
                ? centsToYuanString(s.net_worth_change_cents)
                : "",
              s.prev_snapshot_date || "",
              centsToYuanString(s.total_funds_cents),
              centsToYuanString(s.total_debt_cents),
              centsToYuanString(s.stockpile_value_cents),
              s.stockpile_mode_used === "market" ? tr("overview.currentValue") : tr("overview.cost"),
              s.origin === "backfill" ? "" : centsToYuanString(s.daily_investment_pnl_cents),
              centsToYuanString(s.daily_expense_cents ?? 0),
              centsToYuanString(s.wool_daily_balance_cents),
              { checkin: tr("forms.verifiedBalances"), copy: tr("forms.currentBalancesCopied"),
                backfill: tr("forms.backdated"), unknown: tr("forms.unknownSource") }[s.origin],s.revision,s.daily_income_cents == null ? "" : centsToYuanString(s.daily_income_cents),
              csvEscape(s.note),
            ].join(",")
          );
        }

        lines.push("");
        lines.push(tr("csv.fundsAndInvestments"));
        lines.push([tr("forms.type"), tr("forms.accountName"), tr("csv.currentBalanceCny"), tr("csv.dailyReturnCny"), tr("csv.postingStart"), tr("csv.openingBalanceCny")].join(","));
        for (const f of payload.fundAccounts) {
          lines.push(
            [
              f.category,
              csvEscape(f.name),
              centsToYuanString(f.balance_cents),
              f.investment_since ? (f.pnl_day === payload.today ? centsToYuanString(f.daily_pnl_cents) : "") :
                (!f.auto_sync && f.updated_at?.startsWith(payload.today) && f.daily_pnl_cents ? centsToYuanString(f.daily_pnl_cents) : ""),
              f.ledger_since ?? "",
              f.ledger_since ? centsToYuanString(f.opening_cents) : "",
            ].join(",")
          );
        }

        lines.push("");
        lines.push(tr("csv.creditAndDebtAccounts"));
        lines.push(
          [
            tr("forms.type"),
            tr("csv.bankOrProvider"),
            tr("forms.note"),
            tr("csv.creditLimitCnyDisplayOnly"),
            tr("csv.availableCreditCnyDisplayOnly"),
            tr("csv.currentDebtCny"), tr("csv.overpaymentCny"), tr("csv.postingStart"), tr("csv.openingDebtCny"),
          ].join(",")
        );
        for (const c of payload.creditAccounts) {
          lines.push(
            [
              c.category,
              csvEscape(c.bank_or_platform),
              csvEscape(c.card_alias),
              c.category === "credit_card" ? centsToYuanString(c.credit_limit_cents) : "",
              c.category === "credit_card"
                ? centsToYuanString(c.remaining_limit_cents ?? 0)
                : "",
              centsToYuanString(c.current_debt_cents), centsToYuanString(c.surplus_cents),
              c.ledger_since ?? "", c.ledger_since ? centsToYuanString(c.opening_cents) : "",
            ].join(",")
          );
        }

        lines.push("");
        lines.push(tr("csv.rewardsSavingsAreStatisticalOnly"),
          tr("csv.idReceivedOrOriginalDate"));
        for (const w of payload.woolRecords.filter(w => !w.deleted)) {
          lines.push([w.item_key,w.record_date,w.expires_on,w.redeemed_on,w.benefit_kind,w.item_name,w.type,w.effective_status,
            ...[w.cost_cents,w.face_value_cents,w.actual_income_cents,w.effective_pnl_cents].map(centsToYuanString),w.note].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.inventory"), tr("csv.batchItemReceivedExpiryUse"));
        for (const item of payload.stockpileItems.filter(r => !r.deleted)) {
          const { cost, market } = stockTotals([item]);
          lines.push([item.item_key,item.name,item.received_on,item.expires_on,item.purpose,item.quantity,item.unit,
            ...[item.cost_unit_price_cents,item.current_unit_price_cents,cost,market].map(centsToYuanString),item.note].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.rewardAndInventoryActivity"), tr("csv.idRelatedItemDateAction"));
        for (const e of payload.itemEvents) lines.push([e.event_id,e.item_key,e.posted_on,e.kind,decimal(e.units),
          centsToYuanString(e.amount_cents),centsToYuanString(e.basis_cents),e.cash_id,e.reversed_on,e.note].map(csvEscape).join(","));
        lines.push("", tr("csv.valuationChanges"), tr("csv.changedAtNewBasisInventory"));
        for (const v of payload.valuationChanges) lines.push([v.changed_at,v.mode,
          ...[v.cost_cents,v.market_cents,v.delta_cents].map(centsToYuanString)].map(csvEscape).join(","));

        lines.push("", tr("csv.dailyExpensesShownSeparatelyDo"),
          tr("csv.dateCategoryAmountCnyLarge"));
        for (const exp of payload.expenseRecords) {
          lines.push([exp.expense_date, exp.category, centsToYuanString(exp.amount_cents),
            exp.is_large ? tr("csv.yes") : tr("csv.no"), exp.note, exp.bill_payment_id, exp.transaction_id].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.transactionsMatchExpensesByTransaction"));
        lines.push([tr("csv.transactionId"), tr("report.date"), tr("forms.type"), tr("csv.amountCny"), tr("entry.balanceHandling"), tr("short.accounts"), tr("csv.reversed"), tr("csv.billPaymentId"), tr("forms.note"), tr("entry.toAccount"), tr("forms.creditAccount"), tr("csv.originalExpenseId"), tr("csv.reconciliation"), tr("csv.recordedCny"), tr("csv.actualCny")].join(","));
        const names = new Map(payload.fundAccounts.map(f => [f.id, f.name]));
        const credits = new Map(payload.creditAccounts.map(c => [c.id, [c.bank_or_platform, c.card_alias].filter(Boolean).join(" · ")]));
        for (const tx of payload.cashTransactions) {
          lines.push([tx.transaction_id, tx.posted_on, { expense: tr("expenses.spending"), income: tr("cash.income"), repayment: tr("bills.repay"), transfer: tr("cash.transferLabel"), refund: tr("cash.refund"), adjustment: tr("cash.adjustment") }[tx.kind],
            centsToYuanString(tx.amount_cents), tx.mode === "stats" ? tr("review.stats") : tr("csv.postedToAccount"),
            names.get(tx.fund_id), tx.reversed_on, tx.bill_payment_id, tx.note,
            names.get(tx.to_fund_id), credits.get(tx.credit_id), tx.original_id,
            { missing: tr("forms.missingTransaction"), adjustment: tr("cash.adjustment") }[tx.claim],
            tx.claim ? centsToYuanString(tx.before_cents) : "", tx.claim ? centsToYuanString(tx.observed_cents) : ""].map(csvEscape).join(","));
        }

        lines.push("", tr("csv.tradesAndQuotes"), tr("csv.idAccountTradeDateType"));
        for (const e of payload.investmentEvents) {
          lines.push([e.event_id,names.get(e.fund_id),e.trade_day,e.kind,decimal(e.units),decimal(e.price,4),
            centsToYuanString(e.amount_cents),centsToYuanString(e.fee_cents),centsToYuanString(e.basis_cents),
            centsToYuanString(e.position_cents),names.get(e.cash_id),e.source,e.quote_time,e.created_at,e.reversed_on,e.note].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.investmentPerformance"), tr("csv.accountBrokerageCashMarketValue"));
        for (const b of payload.portfolios) lines.push([csvEscape(names.get(b.fund_id)),
          ...[b.cash,b.value,b.cost,b.realized,b.unrealized,b.total].map(centsToYuanString)].join(","));

        lines.push("", tr("csv.recurringPlansScheduledOnly"));
        lines.push(tr("csv.ruleIdNameTypeAmount"));
        for (const r of payload.recurringRules) {
          lines.push([r.rule_id, r.title, { fixed: tr("planlabels.fixed"), income: tr("planlabels.income"), credit: tr("cash.repayment") }[r.kind],
            centsToYuanString(r.amount_cents), credits.get(r.credit_id), r.first_month, r.due_day, r.statement_day,
            r.remind_days, r.end_date, r.stopped_on].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.scheduledOccurrences"), tr("csv.ruleIdMonthStatusPlan"));
        const byPlan = new Map(payload.billPlans.map(p => [p.plan_id, p]));
        for (const c of payload.billCycles) {
          const b = byPlan.get(c.plan_id);
          lines.push([c.rule_id, c.cycle_month, !b ? tr("forms.skipLabel") : c.customized ? tr("csv.adjusted") : tr("csv.scheduled"),
            c.plan_id, b?.title, b?.due_date, b?.statement_date, b && centsToYuanString(b.amount_cents),
            b && centsToYuanString(b.paid_cents)].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.presetsPrefillOnly"), tr("csv.nameTypeAmountCnyCategory"));
        for (const t of payload.entryTemplates.filter(t => !t.deleted)) {
          lines.push([t.title, t.kind === "income" ? tr("cash.income") : tr("expenses.spending"), centsToYuanString(t.amount_cents), t.category,
            names.get(t.fund_id) || credits.get(t.credit_id) || tr("review.stats"), t.is_large ? tr("csv.yes") : tr("csv.no"), t.note].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.statementImports"), tr("csv.batchIdSourceImportedCount"));
        for (const b of payload.statementBatches) {
          lines.push([b.batch_id, { wechat: tr("csv.wechat"), alipay: tr("statement.alipay"), bank: tr("statement.bank") }[b.source],
            b.created_at, b.row_count, b.reversed_on].map(csvEscape).join(","));
        }
        lines.push("", tr("csv.importedRows"), tr("csv.batchIdOriginalRowNumber"));
        for (const r of payload.statementRows) lines.push([r.batch_id, r.line_no, r.transaction_id].map(csvEscape).join(","));
        lines.push("", tr("goals.financialGoals"), tr("csv.periodNetWorthGoalCny"));
        for (const g of payload.reviewGoals) lines.push([g.period,centsToYuanString(g.worth_cents),centsToYuanString(g.surplus_cents)].join(","));
        lines.push("", tr("forms.homeSettings"), tr("csv.compactViewHiddenCards"), [payload.homeLayout.compact ? tr("csv.yes") : tr("csv.no"),payload.homeLayout.hidden.join(" / ")].map(csvEscape).join(","));
        const csvContent = "\uFEFF" + lines.join("\r\n");
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="personal-wealth-${dateTag}.csv"`,
          "Cache-Control": "no-store",
        });
        return res.end(csvContent);
      }

      const exportJson = JSON.stringify((await currentBackup(await getDb(), user)).backup, null, 2);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="personal-wealth-${dateTag}.json"`,
        "Cache-Control": "no-store",
      });
      return res.end(exportJson);
    }

    if (method === "POST" && (pathname === "/api/import" || pathname.startsWith("/api/import/"))) {
      const direct = pathname === "/api/import";
      const action = direct ? (searchParams.get("preview") === "1" ? "inspect" : "direct") : pathname.slice(12);
      const input = keyedBody ?? await readJsonBody(req, direct ? MAX_RESTORE_BYTES : MAX_PART_BODY);
      return sendJson(res, 200, await importBackup(await getDb(), user, action, input, direct));
    }

    return sendJson(res, 404, { error: problem("request.endpoint") });
  } catch (err) {
    return sendJson(res, err?.status === 409 ? 409 : 400, { error: err instanceof Error ? err : problem("request.failed") });
  }
}
