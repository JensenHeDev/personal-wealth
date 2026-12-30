import test from "node:test";
import assert from "node:assert/strict";
import { createEntryCorrection, reviewEntryDraft } from "../../public/js/entry-suggestions.js";
import { EXPENSE_CATEGORY_LABELS } from "../../public/js/format.js";

const userId = 17;
const today = "2028-02-29";
const draft = { kind: "expense", amountCents: 1250, date: today, note: "模拟小店 午餐", issues: [] };
const rule = (keyword, category, extra) => ({ userId, kind: "expense", enabled: true, keyword, category, ...extra });
const account = (source, extra) => ({ userId, source, enabled: true, ...extra });
const options = { userId, today, categories: Object.keys(EXPENSE_CATEGORY_LABELS),
  rules: [rule("午餐", "dining")], corrections: [], accounts: [account("1"), account("c:1")] };
const manual = (category, source = "") => ({ userId, category, source });
const review = (changes = {}, context = {}) => reviewEntryDraft({ ...draft, ...changes }, { ...options, ...context });

function blocked(result, code) {
  assert.equal(result.requiresManualConfirmation, true);
  assert.equal(result.canConfirm, false);
  assert.ok(result.blockers.some(item => item.code === code && item.message), code);
}

test("命中关键词可解释，默认仅统计，始终需要人工确认", () => {
  const result = review();
  assert.equal(result.category, "dining");
  assert.equal(result.suggestion.basis, "rule");
  assert.equal(result.suggestion.status, "matched");
  assert.match(result.suggestion.reason, /关键词/);
  assert.deepEqual(result.suggestion.matches, [{ keyword: "午餐", category: "dining" }]);
  assert.equal(result.source, "");
  assert.deepEqual(result.blockers, []);
  assert.equal(result.canConfirm, true);
  assert.equal(result.requiresManualConfirmation, true);
  assert.equal(createEntryCorrection(draft, options), null);
});

test("只有显式手选才可生成纠错，整条备注匹配优先于规则，当次选择仍优先", () => {
  const original = { ...draft, note: "  Ｃａｆｅ　 午餐 " };
  const correction = createEntryCorrection(original, { ...options, selection: manual("shopping", "1") });
  assert.deepEqual(correction, { userId, kind: "expense", note: "cafe 午餐", category: "shopping", enabled: true });
  const context = { corrections: [correction] };
  const result = review({ note: "CAFE 午餐" }, context);
  assert.equal(result.suggestion.basis, "correction");
  assert.equal(result.category, "shopping");
  assert.equal(result.source, "");
  assert.equal(review({ note: "Cafe 午餐 加餐" }, context).category, "dining");
  const next = review(original, { ...context, selection: manual("social", "c:1") });
  assert.equal(next.suggestion.category, "shopping");
  assert.equal(next.category, "social");
  assert.equal(next.source, "c:1");
  assert.equal(next.canConfirm, true);
});

test("同级同类合并，不同分类冲突不按顺序猜测，手选可消除分类歧义", () => {
  const same = review({}, { rules: [...options.rules, rule("小店", "dining")] });
  assert.equal(same.suggestion.matches.length, 2);
  assert.equal(same.canConfirm, true);
  const competing = [...options.rules, rule("小店", "shopping")];
  for (const rules of [competing, [...competing].reverse()]) {
    const result = review({}, { rules });
    assert.equal(result.suggestion.status, "conflict");
    assert.equal(result.category, null);
    blocked(result, "category");
    const chosen = review({}, { rules, selection: manual("other") });
    assert.equal(chosen.suggestion.status, "conflict");
    assert.equal(chosen.category, "other");
    assert.equal(chosen.canConfirm, true);
  }
});

test("同备注纠错冲突时不回退到低优先级规则", () => {
  const corrections = ["social", "shopping"].map(category =>
    createEntryCorrection(draft, { ...options, selection: manual(category) }));
  const result = review({}, { corrections });
  assert.equal(result.suggestion.basis, "correction");
  assert.equal(result.suggestion.status, "conflict");
  blocked(result, "category");
});

test("隔离其他用户、缺少归属和不同类型的用户编号，拒绝沿用其他用户的手选", () => {
  const correction = createEntryCorrection(draft, { ...options, selection: manual("medical") });
  for (const other of [18, "17", undefined]) {
    const context = { rules: [rule("模拟", "housing", { userId: other })],
      corrections: [{ ...correction, userId: other }], accounts: [account("1", { userId: other })] };
    const result = review({}, context);
    assert.equal(result.suggestion.status, "unmatched");
    assert.deepEqual(result.suggestion.matches, []);
    blocked(result, "category");
    blocked(review({}, { ...context, selection: manual("other", "1") }), "account");
    const stale = { ...options, selection: { ...manual("social", "1"), userId: other } };
    const rejected = reviewEntryDraft(draft, stale);
    blocked(rejected, "selection");
    assert.equal(rejected.suggestion, null);
    assert.equal(rejected.source, null);
    assert.equal(createEntryCorrection(draft, stale), null);
  }
  for (const id of [null, undefined, 0, -1, " ", {}, true]) blocked(review({}, { userId: id }), "user");
});

test("缺少上下文或选项格式异常时安全拒绝，空备注允许手选但不学习", () => {
  blocked(reviewEntryDraft(draft), "user");
  assert.equal(createEntryCorrection(draft, null), null);
  for (const selection of [null, [], false, "dining"]) blocked(review({}, { selection }), "selection");
  blocked(review({}, { rules: {}, corrections: "无", categories: null }), "category");
  const empty = { ...draft, note: "  " };
  const context = { ...options, selection: manual("transport") };
  assert.equal(reviewEntryDraft(empty, context).canConfirm, true);
  assert.equal(createEntryCorrection(empty, context), null);
});

test("禁用、未启用、空关键词及方向不符不命中，关键词不作正则解释", () => {
  const corrections = [{ ...createEntryCorrection(draft, { ...options, selection: manual("social") }), enabled: false }];
  const rules = [null, rule("模拟", "medical", { enabled: false }), rule("小店", "shopping", { enabled: 0 }),
    rule("午餐", "social", { enabled: undefined }), rule("午餐", "social", { kind: "income" }),
    rule("　", "dining"), rule(".*", "other")];
  const result = review({}, { corrections, rules });
  assert.equal(result.suggestion.status, "unmatched");
  assert.equal(result.category, null);
  blocked(result, "category");
  assert.equal(review({ note: "示例 .*" }, { rules }).category, "other");
});

test("未知、已移除和原型链分类不可用，失效纠错或手选不被规则覆盖", () => {
  for (const category of ["salary", "__proto__", "toString", ""]) {
    const categories = [...options.categories, category];
    const result = review({}, { categories, rules: [rule("午餐", category)] });
    assert.equal(result.suggestion.status, "unavailable");
    assert.equal(result.category, null);
    blocked(result, "category");
    const stale = { ...options, categories, selection: manual(category) };
    blocked(reviewEntryDraft(draft, stale), "category");
    assert.equal(createEntryCorrection(draft, stale), null);
  }
  const corrections = [createEntryCorrection(draft, { ...options, selection: manual("shopping") })];
  const result = review({}, { categories: ["dining"], corrections });
  assert.equal(result.suggestion.basis, "correction");
  assert.equal(result.suggestion.status, "unavailable");
  blocked(result, "category");
  blocked(review({}, { categories: undefined }), "category");
});

test("收入固定使用 other，不借用消费规则、纠错、信用账户或虚构收入子类", () => {
  const income = { ...draft, kind: "income" };
  const context = { ...options, corrections: [createEntryCorrection(draft, { ...options, selection: manual("social") })],
    selection: { userId, source: "1" } };
  const result = reviewEntryDraft(income, context);
  assert.equal(result.category, "other");
  assert.equal(result.suggestion.basis, "income");
  assert.equal(result.canConfirm, true);
  blocked(review(income, { selection: manual("salary") }), "category");
  blocked(review(income, { selection: manual("other", "c:1") }), "account");
  assert.equal(createEntryCorrection(income, { ...options, selection: manual("other") }), null);
});

test("账户必须可用且编号合法，不替用户切换余额处理方式", () => {
  for (const source of [null, 1, "2", "c:2", "0", "01", "c:0", "x:1", "9007199254740992"]) {
    const result = review({}, { accounts: [account(source, { enabled: !["2", "c:2"].includes(source) })],
      selection: manual("dining", source) });
    blocked(result, "account");
    assert.equal(result.source, null);
  }
  blocked(review({}, { accounts: [], selection: manual("dining", "1") }), "account");
  const past = { date: "2028-02-28" };
  blocked(review(past, { selection: manual("dining", "c:1") }), "account_date");
  assert.equal(review(past, { selection: manual("dining") }).canConfirm, true);
});

test("整数分边界，不转换字符串、不舍入", () => {
  for (const amountCents of [0, -1, 0.01, "1250", null, undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    blocked(review({ amountCents }), "amount");
  }
  for (const amountCents of [1, Number.MAX_SAFE_INTEGER]) assert.equal(review({ amountCents }).canConfirm, true);
});

test("仅接受显式账本日及真实日历日期，拒绝未来收支", () => {
  for (const date of [undefined, "0000-01-01", "2027-02-29", "2028-02-30", "2028-2-9", "2028-02-29T00:00:00Z",
    "2028-03-01", "2027-04-31", "2027-13-01", null]) blocked(review({ date }), "date");
  for (const day of ["2028-02-30", undefined, ""]) blocked(review({}, { today: day }), "date");
  assert.equal(review({ date: "2024-02-29" }).canConfirm, true);
});

test("多笔、歧义或任意解析问题都不能被手选覆盖或记为纠错", () => {
  const context = { ...options, selection: manual("shopping") };
  for (const invalid of [[draft, draft], [], null, undefined, { ...draft, multiple: true }, { ...draft, entryCount: 2 }]) {
    blocked(reviewEntryDraft(invalid, context), "single_entry");
    assert.equal(createEntryCorrection(invalid, context), null);
  }
  for (const changes of [{ ambiguous: true }, ...[["multiple"], [{ code: "ambiguous" }], [null], [""],
    undefined, {}, null, ""].map(issues => ({ issues }))]) {
    const invalid = { ...draft, ...changes };
    blocked(reviewEntryDraft(invalid, context), "issues");
    assert.equal(createEntryCorrection(invalid, context), null);
  }
  blocked(review({ kind: "transfer" }, context), "kind");
  blocked(review({ note: null }, context), "note");
});

test("无共享学习状态，输出变动不污染输入或后续建议", () => {
  const before = structuredClone({ draft, options });
  const first = reviewEntryDraft(draft, options);
  first.suggestion.matches[0].category = "other";
  first.blockers.push({ code: "test" });
  createEntryCorrection(draft, { ...options, selection: manual("medical") });
  assert.deepEqual({ draft, options }, before);
  const next = reviewEntryDraft(draft, options);
  assert.equal(next.suggestion.matches[0].category, "dining");
  assert.deepEqual(next.blockers, []);
});
