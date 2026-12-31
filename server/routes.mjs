import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { containsFullCardNumber, VALID_CREDIT_CATEGORIES, VALID_FUND_CATEGORIES } from "./account-fields.mjs";
import { importBackup, currentBackup, readExportSnapshot, MAX_PART_BODY } from "./restore.mjs";
import { cleanRestoreUploads } from "./restore-schema.mjs";
import { getPageUpdate } from "./summary.mjs";
import { captureSnapshotForDate, removeSnapshot, revised, runAutoDailySnapshots, originNames } from "./archive.mjs";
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
    if (Buffer.byteLength(raw) > maxBytes) throw new Error("请求体过大");
    if (parsed) return req.body;
    try {
      return raw.toString().trim() ? JSON.parse(raw.toString()) : {};
    } catch {
      throw new Error("无效的 JSON 请求格式");
    }
  }
  const chunks = [];
  let totalLen = 0;
  for await (const chunk of req) {
    totalLen += chunk.length;
    if (totalLen > maxBytes) {
      throw new Error("请求体过大");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("无效的 JSON 请求格式");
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
    if (prior.digest !== digest) return { status:409, data:{ error:"请求内容已变更，请核对后重新提交" } };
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

  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    const csrfHeader = req.headers["x-requested-with"];
    if (csrfHeader !== "PersonalWealth") {
      return sendJson(res, 403, { error: "安全校验未通过（缺少有效请求标识）" });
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
          error: "当前站点已关闭公开注册（ALLOW_REGISTRATION=false）",
        });
      }
      const body = await readJsonBody(req);
      const username = String(body.username ?? "").trim();
      const password = String(body.password ?? "");

      if (username.length < 2 || username.length > 32) {
        return sendJson(res, 400, { error: "用户名长度需在 2 到 32 个字符之间" });
      }
      if (password.length < 8 || password.length > 128) {
        return sendJson(res, 400, { error: "密码长度至少需要 8 位" });
      }

      const db = await getDb();
      const existing = await db.get(
        "SELECT id FROM users WHERE lower(username) = lower(?)",
        [username]
      );
      if (existing) {
        return sendJson(res, 409, { error: "该用户名已被使用" });
      }

      const userId = await createUserWithAccounts(db, username, hashPassword(password));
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
        return sendJson(res, 400, { error: "请输入用户名和密码" });
      }

      const forwarded =
        req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "local";
      const ip = String(forwarded).split(",")[0].trim();
      const limitKey = `${ip}:${username.toLowerCase()}`;

      const rate = await checkLoginRateLimit(limitKey);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `登录尝试过多，请在 ${rate.retryAfterSec} 秒后重试`,
        });
      }

      const db = await getDb();
      const row = await db.get(
        "SELECT id, username, password_hash FROM users WHERE lower(username) = lower(?)",
        [username]
      );

      if (!row || !verifyPassword(password, row.password_hash)) {
        await recordLoginFailure(limitKey);
        return sendJson(res, 401, { error: "用户名或密码不正确" });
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
        return sendJson(res, 401, { error: "未授权的定时任务请求" });
      }

      const dateParam = searchParams.get("date") || undefined;
      if (dateParam && !validDate(dateParam)) return sendJson(res, 400, { error: "无效的日期" });
      const result = await runAutoDailySnapshots(dateParam);
      return sendJson(res, result.failed ? 503 : 200, { ok: !result.failed, ...result });
    }

    // === 以下所有接口均强制要求已登录，并严格按 user.id 隔离个人数据 ===
    // Read the watermark in the authenticated SELECT, before any dashboard
    // reads. A concurrent write must never mark an older result as current.
    const versioned = method === "GET" && ["/api/dashboard","/api/pages","/api/sync/version"].includes(pathname);
    const user = await getUserFromRequest(req, versioned);
    if (!user) {
      return sendJson(res, 401, { error: "登录会话已失效，请重新登录" });
    }
    const expectedOwner = req.headers["x-ledger-owner"];
    if (expectedOwner !== undefined && expectedOwner !== String(user.id)) {
      return sendJson(res, 401, { error: "账本已切换，请重新登录" });
    }
    const rawKey = method === "POST" && String(req.headers["x-idempotency-key"] || "").trim();
    let keyedBody;
    if (rawKey && keyedCreates.has(pathname) && !(pathname === "/api/import" && searchParams.get("preview") === "1")) {
      keyedBody = await readJsonBody(req, pathname === "/api/import" ? MAX_RESTORE_BYTES : undefined);
      if (!keyedBody || typeof keyedBody !== "object" || Array.isArray(keyedBody)) throw Error("请求内容无效");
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
      const report = await buildReview(payload, searchParams.get("period"));
      if (searchParams.get("format") !== "csv") return sendJson(res, 200, report);
      res.writeHead(200, {
        "Content-Type":"text/csv; charset=utf-8", "Cache-Control":"no-store",
        "Content-Disposition":`attachment; filename="review-${report.period}.csv"`,
      });
      return res.end(reviewCsv(report));
    }

    if (pathname === "/api/pages" && method === "GET") {
      const page = await getPageUpdate(await getDb(),user.id,getLocalDateString(),searchParams.get("scope"),searchParams);
      return sendJson(res,200,{...page,version:user.ledgerVersion});
    }

    // 5. 仪表盘聚合数据
    if (pathname === "/api/dashboard" && method === "GET") {
      const dateParam = searchParams.get("date") || undefined;
      if (dateParam && !validDate(dateParam)) return sendJson(res, 400, { error: "无效的查询日期" });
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
      if (scope === "review") payload.review = await buildReview(payload, searchParams.get("period"));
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
      return row ? sendJson(res,200,row) : sendJson(res,404,{error:"原流水不存在"});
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
          return sendJson(res, 400, { error: "无效的囤货统计口径" });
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
          return sendJson(res, 400, { error: "新密码长度需在 8 到 128 个字符之间" });
        }
        const row = await db.get("SELECT password_hash FROM users WHERE id = ?", [
          user.id,
        ]);
        if (!row || !verifyPassword(currentPassword, row.password_hash)) {
          return sendJson(res, 400, { error: "当前原密码不正确" });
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
          throw new Error("请填写信用卡的授权额度");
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
        throw new Error("请填写信用卡的剩余额度");
      };

      if (method === "POST") {
        const body = keyedBody ?? await readJsonBody(req);
        const category = body.category;
        if (!VALID_CREDIT_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: "无效的信用账户类型" });
        }
        const bankOrPlatform = String(body.bank_or_platform ?? "").trim();
        const cardAlias = String(body.card_alias ?? "").trim();
        if (!bankOrPlatform) {
          return sendJson(res, 400, { error: "请填写银行或平台名称" });
        }
        if (containsFullCardNumber(bankOrPlatform) || containsFullCardNumber(cardAlias)) {
          return sendJson(res, 400, {
            error: "隐私安全限制：请勿填写完整卡号（仅需记录卡片简称或后四位尾号）",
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
        if (!id) return sendJson(res, 400, { error: "缺少账户 ID" });
        const category = body.category;
        if (!VALID_CREDIT_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: "无效的信用账户类型" });
        }
        const bankOrPlatform = String(body.bank_or_platform ?? "").trim();
        const cardAlias = String(body.card_alias ?? "").trim();
        if (!bankOrPlatform) {
          return sendJson(res, 400, { error: "请填写银行或平台名称" });
        }
        if (containsFullCardNumber(bankOrPlatform) || containsFullCardNumber(cardAlias)) {
          return sendJson(res, 400, {
            error: "隐私安全限制：请勿填写完整卡号（仅需记录卡片简称或后四位尾号）",
          });
        }
        const { creditLimitCents, remainingLimitCents, currentDebtCents } =
          resolveCreditAmounts(category, body);

        const current = await db.get("SELECT * FROM credit_accounts WHERE id = ? AND user_id = ?", [id, user.id]);
        if (!current || (body.revision ?? 0) !== current.revision) return sendJson(res, 409, { error: "信用账户已变更，请刷新后核对欠款" });
        if (current.ledger_since && (category !== current.category || creditLimitCents !== current.credit_limit_cents ||
            remainingLimitCents !== current.remaining_limit_cents || currentDebtCents !== current.current_debt_cents)) {
          throw new Error("流水账户请通过盘点、记账或撤销调整欠款");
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
          if (body.revision !== undefined) return sendJson(res, 409, { error: "信用账户已变更，请刷新后核对欠款" });
          return sendJson(res, 404, { error: "账户不存在或无权限操作" });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (method === "DELETE") {
        const id = Number(searchParams.get("id"));
        if (!id) return sendJson(res, 400, { error: "缺少账户 ID" });
        if (await db.get("SELECT id FROM credit_accounts WHERE id = ? AND user_id = ? AND ledger_since IS NOT NULL", [id, user.id])) {
          throw new Error("已开启流水的信用账户不能直接删除");
        }
        if (await db.get("SELECT plan_id FROM bill_plans WHERE credit_id = ? AND user_id = ?", [id, user.id]) ||
            await db.get("SELECT rule_id FROM recurring_rules WHERE credit_id = ? AND user_id = ?", [id, user.id])) {
          throw new Error("此账户已关联账单，不能直接删除");
        }
        const revision = searchParams.get("revision");
        const r = await db.run(
          "DELETE FROM credit_accounts WHERE id = ? AND user_id = ? AND ledger_since IS NULL AND revision = ?",
          [id, user.id, Number(revision)]
        );
        if (r.changes === 0) {
          if (revision !== null) return sendJson(res, 409, { error: "信用账户已变更，请刷新后核对欠款" });
          return sendJson(res, 404, { error: "账户不存在或无权限操作" });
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
        if (!VALID_FUND_CATEGORIES.includes(category)) throw new Error("无效的资金账户类型");
        const name = String(body.name ?? "").trim();
        if (!name) throw new Error("请填写账户名称");
        if (containsFullCardNumber(name)) throw new Error("隐私安全限制：请勿在名称中填写完整银行卡号");
        const invested = category === "stock" || category === "fund";
        const existing = method === "PUT" ? await db.get("SELECT * FROM fund_accounts WHERE id=? AND user_id=?", [id, user.id]) : null;
        if (method === "PUT" && !id) throw new Error("缺少账户 ID");
        if (method === "PUT" && !existing) return sendJson(res, 404, { error: "账户不存在或无权限操作" });
        const changed = () => sendJson(res, 409, { error: "资金账户已变更，请刷新后核对余额" });
        if (existing && body.revision !== undefined && body.revision !== existing.revision) return changed();
        const tracked = existing?.investment_since;
        const raw = invested ? String(body.ticker ?? (tracked ? existing.ticker : "")).trim() : "";
        const ticker = !raw ? "" : category === "stock" ? normalizeStockTicker(raw).prefixed : normalizeFundCode(raw);
        const auto = invested && (body.auto_sync ?? (tracked && existing.auto_sync)) ? 1 : 0;
        if (tracked) {
          if (category !== existing.category || body.revision !== existing.revision ||
              (body.balance_yuan != null && yuanToCents(body.balance_yuan) !== existing.balance_cents) ||
              (body.shares != null && fixed(body.shares) !== existing.shares_micros)) return changed();
          if ((existing.ticker && existing.ticker !== ticker) || (auto && !ticker)) throw new Error("请核对持仓代码，已绑定的标的不能更换");
          const r = await db.run(`UPDATE fund_accounts SET name=?, auto_sync=?, ticker=?, revision=revision+1
            WHERE id=? AND user_id=? AND revision=?`, [name, auto, ticker, id, user.id, existing.revision]);
          return r.changes ? sendJson(res, 200, { ok: true }) : changed();
        }
        let balance = yuanToCents(body.balance_yuan, false);
        if (existing?.ledger_since && (invested || balance !== existing.balance_cents)) {
          throw new Error("流水账户请通过收支或撤销调整余额，不能改为投资账户");
        }
        if (existing?.revision && body.revision === undefined) return changed();
        if (existing && invested && await db.get("SELECT payment_id FROM bill_payments WHERE user_id=? AND fund_id=?", [user.id,id])) {
          throw new Error("已关联收付款的现金账户不能改为投资账户");
        }
        const units = invested ? fixed(body.shares || 0) : 0;
        if (auto && (!ticker || !units)) throw new Error("开启自动行情同步需要填写有效的 6 位代码和大于 0 的持仓股数/份额");
        let quote = null;
        if (auto && body.sync_now !== false) {
          quote = await lookupMarketQuote(category, ticker).catch(() => null);
          if (quote?.isStale && quote.staleReason.includes("920xxx")) quote = null;
          if (quote && (!validDate(quote.quoteTime?.slice(0,10)) || quote.quoteTime.slice(0,10) > now.slice(0,10))) quote = null;
          if (quote && existing?.ticker === ticker && existing.price_kind !== "manual" &&
              (existing.price_day > quote.quoteTime.slice(0,10) ||
              (existing.price_day === quote.quoteTime.slice(0,10) && existing.price_kind === "confirmed" && quote.estimated))) {
            throw new Error("行情早于当前记录或已有确认净值，请核对后重试");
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
        if (!id) return sendJson(res, 400, { error: "缺少账户 ID" });
        if (await db.get("SELECT id FROM fund_accounts WHERE user_id = ? AND id = ? AND (ledger_since IS NOT NULL OR investment_since IS NOT NULL)", [user.id, id])) {
          throw new Error("已开启流水的账户须保留期初和收支记录，不能直接删除");
        }
        if (await db.get("SELECT payment_id FROM bill_payments WHERE fund_id = ? AND user_id = ?", [id, user.id])) {
          throw new Error("此账户已关联收付款记录，不能直接删除");
        }
        const revision = searchParams.get("revision");
        const r = await db.run(
          "DELETE FROM fund_accounts WHERE id = ? AND user_id = ? AND ledger_since IS NULL AND investment_since IS NULL AND revision = ?",
          [id, user.id, Number(revision)]
        );
        if (r.changes === 0) {
          if (revision !== null) return sendJson(res, 409, { error: "资金账户已变更，请刷新后核对余额" });
          return sendJson(res, 404, { error: "账户不存在或无权限操作" });
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    // 9.4 批量导入股票 / 场内 ETF / 支付宝公募基金（一次查行情并批量入库）
    if (pathname === "/api/fund-accounts/batch" && method === "POST") {
      const body = keyedBody ?? await readJsonBody(req);
      const category = body.category === "stock" ? "stock" : body.category === "fund" ? "fund" : "";
      if (!category) {
        return sendJson(res, 400, { error: "批量导入仅支持股票/ETF（stock）或支付宝基金（fund）" });
      }
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length === 0) {
        return sendJson(res, 400, { error: "请至少输入一条有效持仓（格式：代码 份额）" });
      }
      if (rawItems.length > 50) {
        return sendJson(res, 400, { error: "单次最多批量导入 50 只标的" });
      }

      const parsed = [];
      const failed = [];
      for (const item of rawItems) {
        const rawCode = String(item.ticker ?? "").trim();
        const shares = Number(item.shares);
        const customName = String(item.name ?? "").trim();
        if (!rawCode || !Number.isFinite(shares) || shares <= 0) {
          failed.push({ ticker: rawCode || "(空)", reason: "代码无效或份额需大于 0" });
          continue;
        }
        try {
          const key =
            category === "stock"
              ? normalizeStockTicker(rawCode).prefixed
              : normalizeFundCode(rawCode);
          parsed.push({ rawCode, key, shares, units: fixed(item.shares), customName });
        } catch (err) {
          failed.push({ ticker: rawCode, reason: err.message });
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
          failed.push({ ticker: p.rawCode, reason: q.staleReason });
          continue;
        }
        const val = q ? computeHoldingValuation(decimal(p.units), q) : { balanceCents: 0, dailyPnlCents: 0, navMicros: 0, changePct: 0 };
        const finalName = p.customName || q?.name || p.key.toUpperCase();
        if (containsFullCardNumber(finalName)) {
          failed.push({ ticker: p.rawCode, reason: "名称包含疑似银行卡号" });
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
      return sendJson(res, 200, { ok: true, quote });
    }

    if (pathname === "/api/market/sync" && method === "POST") {
      const body = await readJsonBody(req);
      const result = await syncUserMarketAccounts(user.id, {
        skipCache: Boolean(body.force), revisions: body.revisions,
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
          return sendJson(res, 400, { error: "请选择有效的消费日期" });
        }
        const category = body.category;
        if (!VALID_EXPENSE_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: "无效的消费分类" });
        }
        const amountCents = yuanToCents(body.amount_yuan, false);
        if (amountCents <= 0) {
          return sendJson(res, 400, { error: "消费金额需大于 0" });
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
        if (!id) return sendJson(res, 400, { error: "缺少消费记录 ID" });
        const expenseDate = String(body.expense_date ?? "").trim();
        if (!validDate(expenseDate)) {
          return sendJson(res, 400, { error: "请选择有效的消费日期" });
        }
        const category = body.category;
        if (!VALID_EXPENSE_CATEGORIES.includes(category)) {
          return sendJson(res, 400, { error: "无效的消费分类" });
        }
        const amountCents = yuanToCents(body.amount_yuan, false);
        if (amountCents <= 0) {
          return sendJson(res, 400, { error: "消费金额需大于 0" });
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
          return sendJson(res, 404, { error: "记录不存在或无权限操作" });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (method === "DELETE") {
        const id = Number(searchParams.get("id"));
        if (!id) return sendJson(res, 400, { error: "缺少记录 ID" });
        const r = await db.run(
          "DELETE FROM daily_expenses WHERE id = ? AND user_id = ? AND bill_payment_id IS NULL AND transaction_id IS NULL",
          [id, user.id]
        );
        if (r.changes === 0) {
          return sendJson(res, 404, { error: "记录不存在或无权限操作" });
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
      if (!snap) return sendJson(res, 404, { error: "快照不存在或已被删除" });
      return sendJson(res, 200, (await revised(db,user.id,[snap]))[0]);
    }

    if (pathname === "/api/snapshots") {
      if (method === "POST") {
        const body = await readJsonBody(req);
        const snapshotDate = String(body.snapshot_date || getLocalDateString()).trim();
        if (!validDate(snapshotDate)) {
          return sendJson(res, 400, { error: "无效的快照日期" });
        }
        const note = String(body.note ?? "").trim();
        if (body.origin != null && !["copy","backfill"].includes(body.origin)) throw Error("请选择复制或补录");
        const saved = await captureSnapshotForDate(user, snapshotDate, note, { ...body, isAuto:false });
        return sendJson(res, 200, { ok: true, deduplicated:!saved });
      }

      if (method === "DELETE") {
        const id = Number(searchParams.get("id"));
        if (!id) return sendJson(res, 400, { error: "缺少快照 ID" });
        const db = await getDb();
        if (!await removeSnapshot(db,user.id,id)) return sendJson(res,404,{error:"快照不存在或无权限操作"});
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
        if (!point) return sendJson(res, 404, { error: "还没有恢复前的副本" });
        return sendJson(res, 200, unpackBackup(point.backup_gzip), {
          "Content-Disposition": `attachment; filename="ledger-before-${point.created_at.slice(0, 10)}.json"`,
        });
      }
      if (format === "csv") {
        const db = await getDb();
        // Materialize pending cycles before taking the export watermark.
        await ensureRecurring(db, user.id);
        const { payload } = await readExportSnapshot(db, user, "账本已变化，请重新导出 CSV");
        const lines = [];
        lines.push("# 每日资产快照");
        lines.push(
          [
            "日期",
            "当日净资产(元)",
            "较前次变化(元)",
            "对比日期",
            "资金总额(元)",
            "负债总额(元)",
            "囤货计入金额(元)",
            "囤货统计口径",
            "当日投资盈亏(元)[独立展示]",
            "当日消费支出(元)[独立展示]",
            "当日羊毛结余(元)[独立展示]",
            "快照来源","更新次数","归档收入(元)",
            "备注",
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
              s.stockpile_mode_used === "market" ? "当前估值" : "成本价",
              s.origin === "backfill" ? "" : centsToYuanString(s.daily_investment_pnl_cents),
              centsToYuanString(s.daily_expense_cents ?? 0),
              centsToYuanString(s.wool_daily_balance_cents),
              originNames[s.origin],s.revision,s.daily_income_cents == null ? "" : centsToYuanString(s.daily_income_cents),
              csvEscape(s.note),
            ].join(",")
          );
        }

        lines.push("");
        lines.push("# 资金与理财账户");
        lines.push(["类型", "账户名称", "当前余额(元)", "当日盈亏(元)", "流水生效日", "期初余额(元)"].join(","));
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
        lines.push("# 信用付与负债账户");
        lines.push(
          [
            "类型",
            "银行/平台",
            "备注",
            "授权额度(元)[仅展示]",
            "剩余额度(元)[仅展示]",
            "当前总欠款(元)", "溢缴款(元)", "流水生效日", "期初欠款(元)",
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
        lines.push("# 优惠权益（节省仅统计，关联返现进入现金账户）",
          "编号,领取或原记录日,到期日,兑现日,兑现方式,项目,类型,状态,成本,面值,节省或实收,净额,备注");
        for (const w of payload.woolRecords.filter(w => !w.deleted)) {
          lines.push([w.item_key,w.record_date,w.expires_on,w.redeemed_on,w.benefit_kind,w.item_name,w.type,w.effective_status,
            ...[w.cost_cents,w.face_value_cents,w.actual_income_cents,w.effective_pnl_cents].map(centsToYuanString),w.note].map(csvEscape).join(","));
        }
        lines.push("", "# 囤货清单", "批次,物品,入库日,到期日,用途,剩余数量,单位,成本单价,估值单价,成本合计,估值合计,备注");
        for (const item of payload.stockpileItems.filter(r => !r.deleted)) {
          const { cost, market } = stockTotals([item]);
          lines.push([item.item_key,item.name,item.received_on,item.expires_on,item.purpose,item.quantity,item.unit,
            ...[item.cost_unit_price_cents,item.current_unit_price_cents,cost,market].map(centsToYuanString),item.note].map(csvEscape).join(","));
        }
        lines.push("", "# 权益和库存流水", "编号,关联项目,日期,操作,数量,金额,成本,现金账户编号,撤销日,备注");
        for (const e of payload.itemEvents) lines.push([e.event_id,e.item_key,e.posted_on,e.kind,decimal(e.units),
          centsToYuanString(e.amount_cents),centsToYuanString(e.basis_cents),e.cash_id,e.reversed_on,e.note].map(csvEscape).join(","));
        lines.push("", "# 估值口径变动", "切换时间,新口径,库存成本,当时估值,净资产变动");
        for (const v of payload.valuationChanges) lines.push([v.changed_at,v.mode,
          ...[v.cost_cents,v.market_cents,v.delta_cents].map(centsToYuanString)].map(csvEscape).join(","));

        lines.push("", "# 每日消费记录（独立展示，不二次扣减净资产）",
          "日期,分类,金额(元),是否大额/偶发,备注,账单收付编号,流水编号");
        for (const exp of payload.expenseRecords) {
          lines.push([exp.expense_date, exp.category, centsToYuanString(exp.amount_cents),
            exp.is_large ? "是" : "否", exp.note, exp.bill_payment_id, exp.transaction_id].map(csvEscape).join(","));
        }
        lines.push("", "# 收支流水（消费与上表按流水编号关联，勿重复累计）");
        lines.push(["流水编号", "日期", "类型", "金额(元)", "余额处理", "账户", "撤销日", "账单收付编号", "备注", "转入账户", "信用账户", "原消费编号", "盘点认领", "账面(元)", "实盘(元)"].join(","));
        const names = new Map(payload.fundAccounts.map(f => [f.id, f.name]));
        const credits = new Map(payload.creditAccounts.map(c => [c.id, [c.bank_or_platform, c.card_alias].filter(Boolean).join(" · ")]));
        for (const tx of payload.cashTransactions) {
          lines.push([tx.transaction_id, tx.posted_on, { expense: "支出", income: "收入", repayment: "还款", transfer: "转账", refund: "退款", adjustment: "余额调整" }[tx.kind],
            centsToYuanString(tx.amount_cents), tx.mode === "stats" ? "仅统计" : "同步账户",
            names.get(tx.fund_id), tx.reversed_on, tx.bill_payment_id, tx.note,
            names.get(tx.to_fund_id), credits.get(tx.credit_id), tx.original_id,
            { missing: "遗漏流水", adjustment: "余额调整" }[tx.claim],
            tx.claim ? centsToYuanString(tx.before_cents) : "", tx.claim ? centsToYuanString(tx.observed_cents) : ""].map(csvEscape).join(","));
        }

        lines.push("", "# 投资交易与报价", "编号,账户,交易日,类型,份额,单价,金额或期初现金,手续费,期初持仓成本,期初市值,关联账户,来源,报价时间,登记时间,撤销日,备注");
        for (const e of payload.investmentEvents) {
          lines.push([e.event_id,names.get(e.fund_id),e.trade_day,e.kind,decimal(e.units),decimal(e.price,4),
            centsToYuanString(e.amount_cents),centsToYuanString(e.fee_cents),centsToYuanString(e.basis_cents),
            centsToYuanString(e.position_cents),names.get(e.cash_id),e.source,e.quote_time,e.created_at,e.reversed_on,e.note].map(csvEscape).join(","));
        }
        lines.push("", "# 投资核算", "账户,证券现金,持仓市值,持仓成本,已实现,未实现,累计收益");
        for (const b of payload.portfolios) lines.push([csvEscape(names.get(b.fund_id)),
          ...[b.cash,b.value,b.cost,b.realized,b.unrealized,b.total].map(centsToYuanString)].join(","));

        lines.push("", "# 每月计划（待办，不是实际流水）");
        lines.push("周期编号,名称,类型,每期金额(元),信用账户,首月,到期日,账单日,提前提醒天数,结束日,停止日");
        for (const r of payload.recurringRules) {
          lines.push([r.rule_id, r.title, { fixed: "固定支出", income: "预计收入", credit: "信用还款" }[r.kind],
            centsToYuanString(r.amount_cents), credits.get(r.credit_id), r.first_month, r.due_day, r.statement_day,
            r.remind_days, r.end_date, r.stopped_on].map(csvEscape).join(","));
        }
        lines.push("", "# 周期明细", "周期编号,月份,状态,计划编号,事项,到期日,出账日,计划金额(元),已结算(元)");
        const byPlan = new Map(payload.billPlans.map(p => [p.plan_id, p]));
        for (const c of payload.billCycles) {
          const b = byPlan.get(c.plan_id);
          lines.push([c.rule_id, c.cycle_month, !b ? "跳过" : c.customized ? "单期调整" : "按周期",
            c.plan_id, b?.title, b?.due_date, b?.statement_date, b && centsToYuanString(b.amount_cents),
            b && centsToYuanString(b.paid_cents)].map(csvEscape).join(","));
        }
        lines.push("", "# 常用模板（仅预填）", "名称,类型,金额(元),分类,账户,大额,备注");
        for (const t of payload.entryTemplates.filter(t => !t.deleted)) {
          lines.push([t.title, t.kind === "income" ? "收入" : "支出", centsToYuanString(t.amount_cents), t.category,
            names.get(t.fund_id) || credits.get(t.credit_id) || "仅统计", t.is_large ? "是" : "否", t.note].map(csvEscape).join(","));
        }
        lines.push("", "# 账单导入批次", "批次编号,来源,导入时间,笔数,撤销日期");
        for (const b of payload.statementBatches) {
          lines.push([b.batch_id, { wechat: "微信", alipay: "支付宝", bank: "银行" }[b.source],
            b.created_at, b.row_count, b.reversed_on].map(csvEscape).join(","));
        }
        lines.push("", "# 导入明细", "批次编号,原始行号,流水编号");
        for (const r of payload.statementRows) lines.push([r.batch_id, r.line_no, r.transaction_id].map(csvEscape).join(","));
        lines.push("", "财务目标", "期间,净资产目标（元）,收支结余目标（元）");
        for (const g of payload.reviewGoals) lines.push([g.period,centsToYuanString(g.worth_cents),centsToYuanString(g.surplus_cents)].join(","));
        lines.push("", "主页设置", "精简视图,隐藏卡片", [payload.homeLayout.compact ? "是" : "否",payload.homeLayout.hidden.join(" / ")].map(csvEscape).join(","));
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

    return sendJson(res, 404, { error: "未找到对应的 API 接口" });
  } catch (err) {
    const message = err instanceof Error ? err.message : "服务器处理请求时出错";
    return sendJson(res, err?.status === 409 ? 409 : 400, { error: message });
  }
}
