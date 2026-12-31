import "./isolated-env.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { catalogs, preferenceOf, resolveLanguage, translator } from "../public/js/i18n.js";
import { errorText, message, messages, problem } from "../server/messages.mjs";
import { requestLanguage } from "../server/language.mjs";

test("语言词典 · 语义键唯一，双语非空且插值参数一致", () => {
  const keys = new Set();
  const slots = s => Array.from(s.matchAll(/\{(\w+)\}/g), m => m[1]).sort();
  for (const catalog of catalogs) for (const [key, pair] of Object.entries(catalog)) {
    assert.match(key, /^[a-z][\w]*(?:\.[a-z][\w]*)+$/);
    assert.ok(!keys.has(key), key);
    keys.add(key);
    assert.equal(pair.length, 2, key);
    const [zh,en] = pair;
    assert.ok(zh.trim() && en.trim(), key);
    assert.deepEqual(slots(zh), slots(en), key);
    assert.doesNotMatch(en, /\p{Script=Han}/u, key);
    for (const language of ["zh-CN","en"]) {
      const params = Object.fromEntries(slots(zh).map(k => [k, "$&{literal}"]));
      assert.ok(translator(language)(key, params));
    }
  }
  assert.throws(() => translator("en")("constructor"));
  assert.throws(() => translator("en")("auth.rate"));
  assert.match(translator("en")("auth.rate", {seconds:"$&"}), /\$& seconds/);
});

test("Server validation messages keep parameters literal and hide internal errors", () => {
  for (const [key, [zh, en]] of Object.entries(messages)) {
    const slots = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
    assert.deepEqual(slots(zh), slots(en), key);
    assert.doesNotMatch(en, /\p{Script=Han}/u, key);
    const args = Object.fromEntries(slots(zh).map(name => [name,"$&{literal}"]));
    const err = problem(key, args);
    assert.equal(errorText(err, "zh-CN"), err.message);
    assert.equal(errorText(err, "en"), message(key,"en",args));
  }
  assert.equal(errorText(new Error("internal diagnostic"), "en"), message("request.failed","en"));
  assert.match(errorText(problem("market.stock", {raw:"$&中文"}), "en"), /\$&中文/);
});

test("语言偏好 · 显式优先，中文系统用简中，其他系统用英文，旧 API 默认中文", () => {
  for (const system of ["zh","zh-CN","zh-Hant-TW","ZH-HK"]) {
    assert.equal(resolveLanguage("system", system), "zh-CN");
    assert.equal(resolveLanguage("en", system), "en");
  }
  for (const system of ["fr-CA","en-US","zhx",undefined]) {
    assert.equal(resolveLanguage("system", system), "en");
    assert.equal(resolveLanguage("zh-CN", system), "zh-CN");
  }
  assert.equal(preferenceOf("invalid"), "system");
  const request = (value, query) => requestLanguage({"accept-language":value},new URLSearchParams(query));
  assert.equal(request("*"), "zh-CN");
  assert.equal(request("zh-TW;q=0.3, en-US;q=0.8"), "en");
  assert.equal(request("en;q=0,zh"), "zh-CN");
  assert.equal(request("en","lang=zh-CN"), "zh-CN");
  assert.equal(request("zh","lang=en"), "en");
});

test("English quick entry keeps the CNY amount, ledger date and original note", async () => {
  const {parseLedgerText} = await import("../public/js/local-entry-parser.js");
  const parse = text => parseLedgerText(text, {referenceDate:"2028-03-01"});
  assert.deepEqual(parse("Spent 35.60 on Lunch yesterday"), {
    kind:"expense", amountCents:3560, date:"2028-02-29", note:"Lunch", issues:[],
  });
  assert.deepEqual(parse("2028-02-01 Received CNY 12.03 from A&B"), {
    kind:"income", amountCents:1203, date:"2028-02-01", note:"A&B", issues:[],
  });
  for (const text of ["Paid USD 8", "Spent 8 CHF", "Paid 15 rupees", "Paid 8 美元", "Paid ₹ 20", "Spent 12 and 5", "Earned 1.005", "Paid about 20", "Spent -10",
    "Spent 12 tomorrow", "Paid 10 yesterday today", "Paid 0", "Paid 2028-03-05 12", "Spent 1,200 on Coffee"]) {
    assert.ok(parse(text).issues.length, text);
    assert.equal(parse(text).amountCents, null);
  }
});

test("English statement headers, direction and status retain exact cents and user text", async () => {
  const {readCSV} = await import("../public/js/statement-file.js");
  const {detectHeader, parseStatement} = await import("../public/js/statement.js");
  const rows = readCSV("Transaction Date,Direction,Amount (CNY),Merchant,Transaction Status,Transaction ID\n" +
    "2026-03-01,Debit,12.03,Coffee & 茶,Completed,T1\n2026-03-02,Credit,300.01,Work,Posted,T2\n" +
    "2026-03-01,Debit,10,Taxi,Pending,T3\n2026-03-01,Credit,10,Refund,Settled,T4");
  const parsed = await parseStatement(rows,{...detectHeader(rows),today:"2026-03-02"});
  assert.deepEqual(parsed.slice(0,2).map(r=>[r.kind,r.amount_cents,r.note,r.category]),[
    ["expense",1203,"Coffee & 茶","dining"], ["income",30001,"Work","other"],
  ]);
  assert.ok(parsed[2].issue && parsed[3].issue);
  const parse = text => {
    const grid = readCSV(text);
    return parseStatement(grid, {...detectHeader(grid), today:"2026-03-02"});
  };
  const mixed = await parse("Date,Direction,Amount,Currency\n2026-03-01,Debit,15,USD\n2026-03-01,Credit,8,CNY\n2026-03-01,Credit,5,");
  assert.ok(mixed[0].issue && mixed[2].issue);
  assert.equal(mixed[1].amount_cents, 800);
  await assert.rejects(parse("Date,Direction,Amount,Amount\n2026-03-01,Debit,15,20"));
  const foreign = readCSV("Date,Direction,Amount (EUR)\n2026-03-01,Debit,15");
  const config = detectHeader(foreign);
  config.mapping.amount = 2;
  assert.ok((await parseStatement(foreign,{...config,today:"2026-03-02"}))[0].issue);
});
