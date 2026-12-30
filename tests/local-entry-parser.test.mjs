import "./isolated-env.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { parseLedgerText } from "../public/js/local-entry-parser.js";

const options = Object.freeze({ referenceDate: "2024-03-01" });
const parse = (text) => parseLedgerText(text, options);

function checkIssue(text, issue, input = options) {
  const result = parseLedgerText(text, input);
  assert.ok(result.issues.includes(issue), `${text} 应包含 ${issue}，实际为 ${result.issues}`);
  assert.deepEqual(result, {
    kind: null, amountCents: null, date: null, note: text.trim(), issues: [...new Set(result.issues)],
  });
}

test("单笔草稿只剔除日期、方向和金额，保留备注", () => {
  for (const [text, kind, amountCents, date, note] of [
    [" 昨天午餐花了三十五块六 ", "expense", 3560, "2024-02-29", "午餐"],
    ["今日收到一笔红包 ￥８８．０８ 元", "income", 8808, "2024-03-01", "红包"],
    ["前天，工资到账人民币 1,234.56元", "income", 123456, "2024-02-28", "工资"],
    ["支出：日用品 0.29", "expense", 29, "2024-03-01", "日用品"],
    ["今天买了鲜花12元", "expense", 1200, "2024-03-01", "鲜花"],
    ["今天买菜35元", "expense", 3500, "2024-03-01", "买菜"],
    ["稿费收入 100 元", "income", 10000, "2024-03-01", "稿费"],
    ["午饭花12.3元", "expense", 1230, "2024-03-01", "午饭"],
    ["收 ¥5", "income", 500, "2024-03-01", ""],
    ["点心一共支付2元", "expense", 200, "2024-03-01", "点心"],
    ["记一笔支出，昨天买菜花20元", "expense", 2000, "2024-02-29", "买菜"],
    ["支付了十九元早餐费", "expense", 1900, "2024-03-01", "早餐费"],
    ["买水果共花费了60.35元", "expense", 6035, "2024-03-01", "买水果"],
    ["花50元买了水果", "expense", 5000, "2024-03-01", "水果"],
    ["收入 1.5万元 年终奖", "income", 1500000, "2024-03-01", "年终奖"],
  ]) {
    assert.deepEqual(parse(text), { kind, amountCents, date, note, issues: [] }, text);
  }
});

test("元角分与常用中文金额按位换算，零占位和口语尾数不混用", () => {
  for (const [amount, expected] of [
    ["一分", 1], ["叁角", 30], ["九毛九", 99], ["七角八分", 78],
    ["0元0角1分", 1], ["一块钱", 100], ["两块五", 250], ["十块五分", 1005],
    ["十二元三角四分", 1234], ["十二块3毛5", 1235], ["二十块零五分", 2005],
    ["三十元 2 角 1 分", 3021], ["壹仟零伍圆零陆分", 100506],
    ["一百零二元整", 10200], ["两千三百四十五元六角七分", 234567],
    ["一万零五十", 1005000], ["十二万三千四百五十六元", 12345600],
    ["一亿零三万零八元", 10003000800], ["零点零一", 1], ["十五点八元", 1580],
    ["三点二万元", 3200000], ["2万3千元", 2300000], ["人民币¥0.01", 1],
    ["90071992547409.91元", Number.MAX_SAFE_INTEGER],
    ["90,071,992,547,409元9角1分", Number.MAX_SAFE_INTEGER],
  ]) {
    const result = parse("收入" + amount);
    assert.deepEqual(result.issues, [], amount);
    assert.ok(Number.isSafeInteger(result.amountCents) && result.amountCents > 0);
    assert.equal(result.amountCents, expected, amount);
    assert.equal(result.note, "", amount);
  }
});

test("完整覆盖 00–99 的小数和角分组合，包括易出现浮点误差的分值", () => {
  for (let i = 0; i < 100; i++) {
    const fraction = String(i).padStart(2, "0");
    const decimal = parse(`消费 19.${fraction}元`);
    const units = parse(`消费 十九元${fraction[0]}角${fraction[1]}分`);
    assert.equal(decimal.amountCents, 1900 + i);
    assert.deepEqual(units, decimal);
  }
});

test("不舍入、不截取错误输入的数字片段，不接受溢出和非正数", () => {
  for (const amount of [
    "0", "零元", "0.00", "零角零分", "-1元", "负五角", "＋12.00", "1e3元",
    "0.001元", "1.005", "1.230", "五点二三四元", "1.2.3元", ".5", "2.", "1,23.45",
    "1.5元3角", "2角3毛", "九分八角", "5元元", "元12", "¥¥2", "十角", "十一分", "1万.2", "2厘", "3元5毛6厘",
    "1元25角", "3块56", "一百二", "一万二", "一百零零五", "二三", "三十十",
    "百元", "三千百元", "十万万", "90071992547409.92", "90071992547409元9角2分",
    "9".repeat(300) + "元",
  ]) checkIssue("支付" + amount, "INVALID_AMOUNT");
});

test("日期由传入账本日决定，按公历跨闰日、月份、年份和世纪", () => {
  for (const [base, expression, expected] of [
    ["2024-03-01", "昨晚", "2024-02-29"], ["2023-03-01", "昨天", "2023-02-28"],
    ["2025-01-01", "前天", "2024-12-30"], ["2024-12-31", "明天", "2025-01-01"],
    ["2024-02-28", "后天", "2024-03-01"], ["2024-02-28", "大后天", "2024-03-02"],
    ["2024-03-01", "三天前", "2024-02-27"], ["2024-03-01", "10天后", "2024-03-11"],
    ["2000-03-01", "昨日", "2000-02-29"], ["1900-03-01", "昨日", "1900-02-28"],
    ["0099-12-31", "明日", "0100-01-01"], ["0001-01-01", "今天", "0001-01-01"],
    ["2024-01-01", "2月29日", "2024-02-29"], ["2024-03-01", "2023年12月31号", "2023-12-31"],
    ["2024-03-01", "2024-02-29", "2024-02-29"], ["2024-03-01", "2025/1/2", "2025-01-02"],
  ]) {
    const result = parseLedgerText(expression + "交通支出两元", { referenceDate: base });
    assert.deepEqual(result, { kind: "expense", amountCents: 200, date: expected, note: "交通", issues: [] });
  }
});

test("缺少或错误的账本日不能回退到设备时间，即使提供了绝对日期", () => {
  for (const referenceDate of [undefined, null, 0, {}, "", "2024-2-9", "2024-02-30", "2024-00-01",
    "2023-02-29", "2024-01-01T00:00:00Z", "0000-01-01", "2024-01-01 "]) {
    checkIssue("2024-03-01收入1元", "INVALID_REFERENCE_DATE", { referenceDate });
  }
  assert.deepEqual(parseLedgerText("支出10元").issues, ["INVALID_REFERENCE_DATE"]);
  checkIssue("昨天支出1元", "INVALID_REFERENCE_DATE", null);
  checkIssue("昨天支出1元", "INVALID_DATE", { referenceDate: "0001-01-01" });
  checkIssue("明天收入1元", "INVALID_DATE", { referenceDate: "9999-12-31" });
});

test("无效、无法识别或并列日期不被当作金额或回退到账本日", () => {
  for (const date of ["2023-02-29", "2024-02-30", "2024年13月1日", "2024/4/31", "0月3日",
    "12月32号", "0000-12-30", "2024/02-12", "0天前", "10000天后"]) {
    checkIssue(date + "支出5元", "INVALID_DATE");
  }
  for (const date of ["上周五", "下个月", "星期天", "2024-02", "13月", "上个月3号", "前些天", "上次"]) {
    checkIssue(date + "支出5元", "UNSUPPORTED_DATE");
  }
  for (const date of ["昨天今天", "前天或昨天", "今天2024-03-01", "2024/1/1 2024/1/2"]) {
    checkIssue(date + "支出5元", "MULTIPLE_DATES");
  }
});

test("多笔与多金额不求和，不挑选其中一笔", () => {
  for (const text of ["早餐支出8元午饭支出20元", "收入30元，花了10元", "支出1元支出5角",
    "收入5元6元", "支出两元，五角", "昨天花3块\n今天花4块", "收入20 30",
    "花了15元和20元", "支出10元；午餐", "午饭晚饭各支出20元", "支出2杯咖啡共20元"]) {
    checkIssue(text, "MULTIPLE_ENTRIES");
  }
  assert.deepEqual(parse("昨天收入10元，今天支出5元").issues,
    ["MULTIPLE_DATES", "AMBIGUOUS_KIND", "MULTIPLE_ENTRIES"]);
});

test("缺少方向、数量、估算、混合方向和不支持的表达均需确认", () => {
  for (const text of ["咖啡18元", "￥50", "工资 8000 元", "今天12块5", "鲜花20元"]) checkIssue(text, "MISSING_KIND");
  for (const text of ["收入还是支出10元", "收到又付了三块钱", "收入花20"]) checkIssue(text, "AMBIGUOUS_KIND");
  for (const text of ["昨天午餐支出", "收入人民币", "今天收到红包"]) checkIssue(text, "MISSING_AMOUNT");
  for (const text of ["支出约20元", "支出二十多元", "收入100元左右", "花了10或20", "支出1元 5",
    "买了两杯咖啡", "买三明治", "花了五分钟", "支出三块半", "收入一万多", "支出100余", "支出300元以上",
    "支出货号B123", "支出大致5元", "支出20元以内", "支出一百元起"]) checkIssue(text, "AMBIGUOUS_AMOUNT");
  for (const text of ["支付20美元", "收入 $5", "支出30港币", "收入20万韩元", "支付3美分", "没花10元", "计划支出50元", "转账支付100元",
    "支出20元？", "支出(10元)"]) checkIssue(text, "UNSUPPORTED_EXPRESSION");
});

test("周期、单价与分期表达不能作为一次性收支", () => {
  for (const text of ["每天支出12元", "每月收入100元", "收入一万元/月", "支出2.99元/天", "支出50元/人"]) {
    checkIssue(text, "MULTIPLE_ENTRIES");
  }
  for (const text of ["分期支出200元", "定期收入100元"]) checkIssue(text, "UNSUPPORTED_EXPRESSION");
});

test("无效文本安全失败，限制长输入，不隐式调用对象的字符串转换", () => {
  for (const text of [null, undefined, 123, ["收入10元"], { toString() { throw Error("不应调用"); } }, "", " \t "]) {
    assert.deepEqual(parse(text), { kind: null, amountCents: null, date: null, note: "", issues: ["INVALID_TEXT"] });
  }
  checkIssue("收入\u00001元", "INVALID_TEXT");
  checkIssue("支出" + "万".repeat(511), "TEXT_TOO_LONG");
});

test("同一输入可重复调用，返回对象和问题码数组彼此独立", () => {
  for (const text of ["昨天收入一千元", "前天支出3元 收入5元", "明天消费一元二角"]) {
    const expected = parse(text);
    const draft = parse(text);
    draft.note = "修改草稿";
    draft.issues.push("MODIFIED");
    parseLedgerText("昨天支出1元", { referenceDate: "1999-01-01" });
    assert.deepEqual(parse(text), expected);
    assert.equal(options.referenceDate, "2024-03-01");
  }
});
