# 第 13 阶段 · 中文记账分类与确认前检查

`public/js/entry-suggestions.js` 导出两个纯函数。以下合成示例从工作区根目录运行。

```js
import { reviewEntryDraft, createEntryCorrection } from "./public/js/entry-suggestions.js";
import { EXPENSE_CATEGORY_LABELS } from "./public/js/format.js";

const userId = 17;
const draft = { kind: "expense", amountCents: 1250, date: "2028-02-29", note: "模拟小店 午餐", issues: [] };
const options = {
  userId, today: "2028-02-29", categories: Object.keys(EXPENSE_CATEGORY_LABELS),
  accounts: [{ userId, source: "1", enabled: true }],
  rules: [{ userId, kind: "expense", keyword: "午餐", category: "dining", enabled: true }],
  corrections: [],
};
const preview = reviewEntryDraft(draft, options); // 建议 dining，默认仅统计
const chosen = { ...options, selection: { userId, category: "shopping", source: "1" } };
const checked = reviewEntryDraft(draft, chosen); // 手选 shopping，保留原建议供核对
const correction = createEntryCorrection(draft, chosen); // 仅当用户明示要记住这次选择时调用
const next = reviewEntryDraft(draft, { ...options, corrections: [correction] }); // 建议 shopping
```

## 调用约定

- 调用方只传当前用户的数据。规则、纠错和账户的 `userId` 必须与当前用户严格相等，且 `enabled === true`。可选的 `selection` 也须带同一用户编号，仅传实际手选的字段。切换用户后清除旧选择。
- 支出分类取 `categories` 与现有 `EXPENSE_CATEGORY_LABELS` 键的交集。手选优先，其次是整条备注纠错，最后是关键词字面包含。匹配前做 NFKC、去首尾空白、合并连续空白及转小写。收入固定用 `other`，不匹配消费规则。
- `suggestion` 给出 `status`、`basis`、`reason`、`matches` 和建议分类。同级多类为 `conflict`，分类失效为 `unavailable`，无命中为 `unmatched`，均需手选。结果中的 `category` 和 `source` 用于预览。用户、方向、选择归属或草稿结构有误时建议可为 `null`。
- 账户选项由当前已开启流水的账户生成。沿用表单的 `source`，空串仅统计，资金账户用十进制编号字符串，信用账户用 `c:编号` 且仅限支出。往日只能仅统计。失效选择阻止确认，不能静默改成仅统计。
- `createEntryCorrection` 仅为通过检查且手选了分类的非空备注支出返回一条纠错，否则返回 `null`。调用方如需更新内存列表，按 `userId + kind + 规范化备注` 替换同键旧记录。模块不保存、不写账、不改账单导入规则。

## 业务接入与验证

1. 表单通过[本机解析器](../../public/js/local-entry-parser.js)调用 `parseLedgerText(text, { referenceDate: dashboard.today })`，原样传入单笔草稿及 `issues`。模块不从备注重新解析多笔或歧义。数组、显式 `multiple`、`entryCount` 非 1、`ambiguous`、缺失或非空的 `issues` 均阻止确认。金额须为正安全整数分，账本日与交易日须为有效的 `YYYY-MM-DD`，交易日不能在未来。
2. 每次修改或刷新账户后重新检查，按 `blockers` 中的 `code` 和 `message` 显示问题。关键词按普通文本展示并遵守防窥设置。`canConfirm` 仅控制确认按钮，`requiresManualConfirmation` 恒为真。手选只能解决分类问题，不能跳过解析疑问。
3. [业务调用](../../public/js/entry-assistant.js)和[确认表单](../../frontend/EntryAssistant.vue)已接入。分类优先采用手选，再看整条备注纠错和关键词匹配。记住纠错需要显式操作。设置按服务和用户存于本机。提交只使用核对过的表单字段，复用现有流水、草稿和明细撤销流程。
4. 运行 `node --test tests/local-entry-parser.test.mjs tests/entry-assistant.test.mjs` 检查真实解析器、表单默认加载路径、分类、纠错与确认策略。跨月单笔可预填，多笔和含糊金额给出改写提示。解析模块无法加载时仍可手填。根目录 `npm test` 另含写入、重放和撤销验证。
