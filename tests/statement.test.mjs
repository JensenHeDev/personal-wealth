import test from "node:test";
import assert from "node:assert/strict";
import * as Excel from "../public/vendor/sheetjs/xlsx.mjs";
import { readCSV, readStatementFile } from "../public/js/statement-file.js";
import { confirmedRows, detectHeader, parseStatement, reconcile } from "../public/js/statement.js";

const today = "2026-12-30";
const parse = (rows, extra = {}) => parseStatement(rows, { ...detectHeader(rows), today, ...extra });
const empty = { expenseRecords: [], statementRows: [], cashTransactions: [] };
const samples = {
  wechat: [["微信支付账单明细"], ["交易时间","交易类型","交易对方","商品","收/支","金额(元)","支付方式","当前状态","交易单号","商户单号","备注"],
    ["2026-12-28 09:03:05","商户消费","虚拟小店","早餐,咖啡","支出","¥28.50","零钱","支付成功","0000012345678900001234","test","/"]],
  alipay: [["支付宝交易记录明细查询"], ["交易时间","交易分类","交易对方","对方账号","商品说明","收/支","金额","收/付款方式","交易状态","交易订单号","商家订单号","备注"],
    ["2026/12/28 10:22:03","交通出行","模拟地铁","演示账户","乘车","支出",2.35,"余额","交易成功","synthetic001","test","/"]],
  bank: [["银行流水明细"], ["交易日期","摘要","借方发生额","贷方发生额","流水号"],
    ["20261230","模拟工资",0,"8,000.00","b001"], ["20261229","模拟药店",21.05,"","b002"]],
};

for (const [source, data] of Object.entries(samples)) {
  test("本地解析合成 " + source + " CSV、XLS 和 XLSX，跨格式保持交易标识", async () => {
    const book = Excel.utils.book_new();
    Excel.utils.book_append_sheet(book,Excel.utils.aoa_to_sheet(data),"合成流水");
    const formats = [];
    for (const ext of ["csv","xls","xlsx"]) {
      const file = new File([Excel.write(book,{ bookType: ext, type: "array" })],"synthetic." + ext);
      const { rows } = await readStatementFile(file);
      assert.equal(detectHeader(rows).source, source);
      const preview = reconcile(await parse(rows), empty);
      assert.equal(preview.length, data.length - 2);
      assert.ok(preview.every(r => r.selected));
      const result = confirmedRows(preview,today,{type:"fund"});
      assert.deepEqual(result.map(r => r.amount_cents), {wechat:[2850],alipay:[235],bank:[800000,2105]}[source]);
      assert.deepEqual(result.map(r => r.category), {wechat:["dining"],alipay:["transport"],bank:["other","medical"]}[source]);
      assert.equal(result[0].mode, source === "bank" ? "account" : "stats");
      assert.equal(result.at(-1).mode,"stats");
      assert.doesNotMatch(JSON.stringify(result),/synthetic|演示账户|0000012345678900001234|b001"/);
      formats.push(result.map(r => r.row_key));
    }
    assert.deepEqual(formats[0],formats[1]);
    assert.deepEqual(formats[1],formats[2]);
  });
}

test("GBK 与 UTF-16、引号换行、原始行号、手动映射和本次分类覆盖", async () => {
  const gbk = new File([Uint8Array.from([0xc8,0xd5,0xc6,0xda,44,0xbd,0xf0,0xb6,0xee,10]), "2026-12-28,-2.50"],"bank.csv");
  const decoded = await readStatementFile(gbk);
  assert.equal(decoded.encoding,"gb18030");
  assert.equal((await parse(decoded.rows))[0].amount_cents,250);
  await assert.rejects(readStatementFile(gbk,"utf-8"),/解码/);
  const file = new File([Buffer.from('\ufeff时间码\t发生\t商户\r\n2026年12月2日\t-3.25\t"模拟""店,\r\n早餐"\r\n2026-12-30\t+8\t工资',"utf16le")],"bank.tsv");
  const { rows, encoding } = await readStatementFile(file);
  assert.equal(encoding,"utf-16le");
  const parsed = await parse(rows,{ mapping:{...detectHeader(rows).mapping,date:0,amount:1,party:2}, custom:[{keyword:"模拟",category:"social"}] });
  assert.deepEqual(parsed.map(r=>r.line_no),[2,4]);
  assert.equal(parsed[0].note,'模拟"店,\n早餐');
  assert.equal(parsed[0].category,"social");
  assert.equal(parsed[1].kind,"income");
  assert.throws(()=>readCSV('日期,金额\n"不完整'),/闭合/);
  await assert.rejects(parse(rows),/日期/);
  await assert.rejects(readStatementFile(new File(["bad"],"bad.xlsx")),/工作簿/);
});

test("Excel 多表、日期序列、公式隔离与精确到分", async () => {
  const book = Excel.utils.book_new();
  Excel.utils.book_append_sheet(book,Excel.utils.aoa_to_sheet([["说明"]]),"说明");
  const sheet = Excel.utils.aoa_to_sheet([["交易日期","金额","摘要"],[46386,-28.5,"午餐"],[46386,{ t:"n", f:"1+1", v:2 },"计算值"]]);
  sheet.A2.z = sheet.A3.z = "yyyy-mm-dd";
  Excel.utils.book_append_sheet(book,sheet,"账单");
  const file = new File([Excel.write(book,{ type:"array", bookType:"xlsx" })],"test.xlsx");
  const { rows, sheets } = await readStatementFile(file,"auto",1);
  assert.deepEqual(sheets,["说明","账单"]);
  const parsed = await parse(rows);
  assert.equal(parsed[0].posted_on, new Date(Date.UTC(1899,11,30) + 46386*86400000).toISOString().slice(0,10));
  assert.equal(parsed[0].amount_cents,2850);
  assert.match(parsed[1].issue,/公式/);
});

test("无效日期、冲突方向、精度、退款转账、已关闭交易和借贷冲突均跳过", async () => {
  const invalid = await parse(readCSV(`交易日期,金额,收/支,摘要,状态
2026-02-29,1,收入,模拟,成功
2027-01-01,1,收入,模拟,成功
2026-01-01,-2,收入,模拟,成功
2026-01-01,2.001,支出,模拟,成功
2026-01-01,0,支出,模拟,成功
2026-01-01,20,支出,还款,成功
2026-01-01,20,支出,转账,成功
2026-01-01,20,收入,退款,成功
2026-01-01,20,支出,模拟,交易关闭
2026-01-01,20,不计收支,模拟,成功
2026-01-01,"1,00",收入,模拟,成功`));
  assert.equal(invalid.length,11);
  assert.ok(reconcile(invalid,empty).every(r => r.issue && !r.selected));
  const split = await parse(readCSV("交易日期,支出金额,收入金额\n20261230,1,2"));
  assert.match(split[0].issue,/冲突/);
});

test("按已入账流水、旧消费和文件内疑似重复匹配，撤销后可再选，刷新保留分类", async () => {
  const rows = await parse(readCSV(`交易日期,交易金额,摘要,流水号
20261230,-28.50,午餐,A
20261230,-28.50,晚餐,B
20261230,-28.50,午餐,A
20261230,8000,工资,C
20261230,-10,交通,D`));
  reconcile(rows, empty);
  assert.deepEqual(rows.map(r=>r.selected),[true,false,false,true,true]);
  const ledger = { statementRows:[{active:1,row_key:rows[4].row_key}],
    expenseRecords:[{expense_date:today,amount_cents:2850,note:"之前补记"}],
    cashTransactions:[{kind:"income",amount_cents:800000,posted_on:today,note:"工资"}] };
  reconcile(rows,ledger,true);
  assert.ok(rows.every(r=>!r.selected));
  assert.equal(rows[0].match.note,"之前补记");
  assert.equal(rows[3].match_count,1);
  assert.equal(rows[4].imported,true);
  rows[1].selected = true;
  rows[1].category = "shopping";
  const chosen = confirmedRows(reconcile(rows,ledger,true),today,null);
  assert.equal(chosen.length,1);
  assert.ok(chosen[0].allow_similar);
  assert.equal(chosen[0].category,"shopping");
  ledger.statementRows[0].active = 0;
  ledger.cashTransactions[0].reversed_on = today;
  reconcile(rows,ledger);
  assert.equal(rows[4].selected,true);
  assert.equal(rows[3].selected,true);
});

test("无单号时按规范日期和出现顺序去重，拒绝错列金额和缺失状态", async () => {
  const a = await parse(readCSV("交易日期,交易金额,摘要\n20261230,-15,午餐\n2026/12/30,-15.00,午餐"));
  const b = await parse(readCSV("交易日期,交易金额,摘要\n2026-12-30 00:00:00,-15.0,午餐"));
  assert.equal(a[0].row_key,b[0].row_key);
  assert.notEqual(a[1].row_key,a[0].row_key);
  assert.equal(a[1].similarLine,2);
  const invalid = await parse(readCSV("交易日期,交易金额,摘要,交易状态\n20261230,-1,000.00,午餐,成功\n20261230,-10,午餐,"));
  assert.match(invalid[0].issue,/列数/);
  assert.match(invalid[1].issue,/未确认/);
});
