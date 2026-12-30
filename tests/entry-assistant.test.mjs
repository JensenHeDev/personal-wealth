import test from "node:test";
import assert from "node:assert/strict";
import { createEntryAssistant, parseEntry } from "../public/js/entry-assistant.js";
import { ledgerCents } from "../public/js/ledger.js";
import { entryCommand } from "../public/js/components/ledger.js";
import { editUnsentDraft, entryDraft } from "../public/js/draft-queue.js";
import "./parallel/entry-suggestions.test.mjs";

const db = { today:"2028-03-01", user:{ id:17 }, ledgerVersion:4, openCreditBills:[],
  fundAccounts:[{ id:2, ledger_since:"2028-01-01", revision:2 }, { id:4, ledger_since:null }],
  creditAccounts:[{ id:3, ledger_since:"2028-02-01", revision:1 }] };
const parsed = { kind:"expense", amountCents:3560, date:"2028-02-29", note:"虚构午餐", issues:[] };
const draft = { amount:"35.60", date:db.today, note:parsed.note, kind:"expense", category:"", source:"",
  large:false, plan:"", target:"" };
const session = { userId:17, serviceUrl:"https://example.invalid/ledger/", authenticated:true, online:false };
function harness() {
  const memory = new Map();
  const storage = () => ({ getItem:key => memory.get(key) ?? null, setItem:(key, value) => memory.set(key,value) });
  const open = options => createEntryAssistant({ ...session, active:()=>true, storage, ...options });
  return { open, memory };
}

test("记账表单加载本机解析器，跨月单笔只预填，多笔和模糊金额须改写", async () => {
  const { open, memory } = harness();
  const book = open();
  const parse = await book.connect();
  assert.equal(typeof parse, "function");
  const result = parse("昨天午餐花了三十五块六", db.today);
  assert.deepEqual(result.fields, { kind:"expense", date:"2028-02-29", note:"午餐", amount:"35.60" });
  const review = book.review({ ...draft, ...result.fields }, db);
  assert.equal(review.suggestion.category, "dining");
  assert.equal(review.requiresManualConfirmation, true);
  for (const [text, message] of [["早餐支出8元午饭支出20元", /拆成单笔/], ["支出大致5元", /准确的人民币金额/]]) {
    const rejected = parse(text, db.today);
    assert.equal(rejected.fields, null);
    assert.match(rejected.error, message);
  }
  assert.equal(memory.size, 0);
});

test("离线合成契约只传账本日和原句，不保存输入，不转换浮点金额", async () => {
  const { open, memory } = harness();
  const calls = [];
  const book = open({ load:async () => ({ parseLedgerText(...args) { calls.push(args); return parsed; } }) });
  const parse = await book.connect();
  const result = parse("虚构单笔", db.today);
  assert.deepEqual(calls, [["虚构单笔", { referenceDate:db.today }]]);
  assert.deepEqual(result.fields, { date:parsed.date, kind:"expense", note:parsed.note, amount:"35.60" });
  assert.equal(memory.size, 0);
  for (const amountCents of [1, 9, 10, 101, Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER]) {
    const { fields } = parseEntry(() => ({ ...parsed, amountCents }), "单笔", db.today, 17);
    assert.equal(ledgerCents(fields.amount), amountCents);
  }
  assert.equal(await open({ load:async () => { throw Error(); } }).connect(), null);
  assert.equal(await open({ load:async () => ({}) }).connect(), null);
});

test("多笔、未知疑义、丢字段、无效结果、异常及越界不生成可填字段", () => {
  const parse = (value, text = "单笔") => parseEntry(() => value, text, db.today, 17);
  for (const value of [null, [], [parsed], ...[
    { issues:["MULTIPLE_ENTRIES"] }, { issues:["__proto__"] }, { issues:undefined }, { issues:["X"] },
    { kind:null }, { date:"2028-03-02" }, { date:"2028-02-30" }, { amountCents:1.25 }, { amountCents:0 },
    { amountCents:"3550" }, { note:null }, { ambiguous:true }, { multiple:true }, { entryCount:2 },
  ].map(change => ({ ...parsed,...change }))]) {
    assert.equal(parse(value).fields, null);
    assert.ok(parse(value).error);
  }
  assert.match(parse({ ...parsed, issues:["MISSING_KIND","INVALID_AMOUNT"] }).error,/收支方向|收入或支出/);
  assert.equal(parse(parsed," ").fields, null);
  assert.equal(parse(parsed,"字".repeat(513)).fields, null);
  assert.equal(parseEntry(() => { throw Error("合成异常"); }, "单笔", db.today, 17).fields, null);
});

test("本机规则可更新、停用、删除和单步撤销，规范化纠错按用户、服务隔离", () => {
  const { open, memory } = harness();
  const book = open();
  const suggestion = (b=book,d=draft) => b.review(d,db).suggestion;
  assert.equal(suggestion().category, "dining");
  book.add(" 虚构 ", "shopping");
  assert.equal(suggestion().status,"conflict");
  assert.equal(book.review(draft,db).canConfirm,false);
  book.change(0,"toggle");
  assert.equal(suggestion().category,"dining");
  book.undo();
  assert.equal(suggestion().status,"conflict");
  book.add("虚构", "dining");
  assert.equal(suggestion().matches.length,2);
  assert.equal(book.snapshot().rows.length,5);
  assert.throws(() => book.remember(draft,db));
  const corrected = { ...draft, category:"transport", note:" 虚构午餐 " };
  book.remember(corrected, db);
  assert.equal(suggestion(open()).basis,"correction");
  assert.equal(suggestion(open()).category,"transport");
  assert.equal(suggestion(book,{ ...draft, note:"虚构午餐加餐" }).basis,"rule");
  assert.equal(book.review({ ...draft, category:"housing" },db).category,"housing");
  book.remember({ ...corrected, category:"social" },db);
  assert.equal(book.snapshot().rows.length,6);
  book.undo();
  assert.equal(suggestion().category,"transport");
  book.change(0,"delete");
  assert.equal(suggestion().basis,"rule");
  book.undo();
  assert.throws(()=>book.undo());
  assert.equal(open({userId:18}).snapshot().rows.length,4);
  assert.equal(suggestion(open({serviceUrl:"https://example.invalid/other/"})).basis,"rule");
  assert.equal(memory.size,1);
  assert.doesNotMatch([...memory.values()][0], /amount|source|ledgerVersion|35\.60/);
});

test("输入、会话和存储异常保留原规则，不覆盖其他页面或使用失效账户", async () => {
  const { open, memory } = harness();
  let live = true;
  const book = open({ active:()=>live, load:async()=>({parseLedgerText:()=>parsed}) });
  const parse = await book.connect();
  const other = open();
  book.add("本机","other");
  assert.throws(()=>other.add("另页","medical"), /其他页面/);
  assert.throws(()=>book.add("  ","medical"));
  assert.throws(()=>book.add("休闲","constructor"));
  for (const [source,kind,date,ok] of [["2","income",db.today,true],["4","expense",db.today,false],
    ["c:3","income",db.today,false],["c:3","expense",db.today,true],["2","expense",parsed.date,false]]) {
    assert.equal(book.review({ ...draft,source,kind,date },db).canConfirm,ok);
  }
  assert.throws(()=>book.review(draft,{ ...db,user:{id:19} }));
  live = false;
  assert.throws(()=>parse("虚构",db.today));
  assert.throws(()=>book.undo());
  assert.throws(()=>book.remember({ ...draft,category:"other" },db));
  memory.set([...memory.keys()][0], "broken");
  const broken = open();
  assert.equal(broken.snapshot().unavailable,true);
  assert.throws(()=>broken.add("本机","other"));
  assert.equal([...memory.values()][0],"broken");
  const denied = open({ storage:()=>{throw Error();} });
  assert.equal(denied.review({...draft,category:"shopping"},db).canConfirm,true);
});

test("未发草稿可纠正分类，原编号不变，拒绝非法分类及发送后修改", () => {
  const book = harness().open();
  const checked = book.review(draft,db);
  const ids = { transactionId:"synthetic-entry-1" };
  assert.equal(entryCommand(draft,db,ids).field,"category");
  const command = entryCommand({ ...draft, category:checked.category },db,ids);
  const row = entryDraft(session,db,{ ...command.body, sentence:"不要保存", rules:["原规则"] });
  assert.equal(row.entry.category,"dining");
  assert.ok(!("sentence" in row.entry || "rules" in row.entry));
  const edited = editUnsentDraft(row,row,"5.60","新备注","other");
  assert.equal(edited.entry.category,"other");
  assert.equal(edited.requestId,ids.transactionId);
  assert.equal(edited.editVersion,2);
  assert.throws(()=>editUnsentDraft(row,row,"5.60","新备注","constructor"));
  assert.throws(()=>editUnsentDraft({...row,attempt:1},row,"5.60","新备注","shopping"));
});
