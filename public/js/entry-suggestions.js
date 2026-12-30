import { EXPENSE_CATEGORY_LABELS } from "./format.js";

const rows = value => Array.isArray(value) ? value : [];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const validUser = id => (Number.isSafeInteger(id) && id > 0) || (typeof id === "string" && !!id.trim());
export const normalizeEntryText = value => typeof value === "string"
  ? value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase() : "";
const normalize = normalizeEntryText;

// The ledger day comes from the dashboard. Never consult the host clock or timezone.
function validDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("0000")) return false;
  const parsed = new Date(day);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === day;
}

function active(row, userId) {
  return record(row) && row.userId === userId && row.enabled === true;
}

function suggest(draft, context, categories) {
  if (draft.kind === "income") {
    return { status: "matched", basis: "income", category: "other", matches: [],
      reason: "收入不按消费分类细分。" };
  }

  const note = normalize(draft.note);
  const matches = [];
  const eligible = row => active(row, context.userId) && row.kind === "expense";
  // An explicit correction applies only to this full note, never to a substring.
  for (const row of rows(context.corrections)) {
    if (note && eligible(row) && normalize(row.note) === note) {
      matches.push({ category: categories.has(row.category) ? row.category : null });
    }
  }
  const corrected = matches.length > 0;
  if (!corrected) {
    for (const row of rows(context.rules)) {
      if (!eligible(row)) continue;
      const keyword = normalize(row.keyword);
      if (keyword && note.includes(keyword)) {
        matches.push({ keyword, category: categories.has(row.category) ? row.category : null });
      }
    }
  }

  const basis = corrected ? "correction" : matches.length ? "rule" : null;
  const distinct = new Set(matches.map(match => match.category));
  if (!matches.length) return { status: "unmatched", basis, category: null, matches,
    reason: "没有匹配的纠错或规则，请选择消费分类。" };
  if (distinct.has(null)) return { status: "unavailable", basis, category: null, matches,
    reason: "匹配的分类已不可用，请重新选择。" };
  if (distinct.size > 1) return { status: "conflict", basis, category: null, matches,
    reason: (corrected ? "多条人工纠错" : "多条关键词规则") + "指向不同分类，请手动选择。" };
  return { status: "matched", basis, category: matches[0].category, matches,
    reason: corrected ? "规范化后的备注与此前的人工纠错一致。" : "备注包含已启用规则的关键词。" };
}

// Match EntryForm's source values exactly. An invalid selection must not silently
// become stats-only, or link a credit account to an income.
function validSource(source, kind, context) {
  if (typeof source !== "string") return false;
  const id = /^(c:)?([1-9]\d*)$/.exec(source);
  return !!id && Number.isSafeInteger(Number(id[2])) && (!id[1] || kind === "expense") &&
    rows(context.accounts).some(row => active(row, context.userId) && row.source === source);
}

/** Check a single parsed draft. canConfirm only enables a separate human action. */
export function reviewEntryDraft(draft, options) {
  const context = record(options) ? options : {};
  const blockers = [];
  const block = (code, message) => blockers.push({ code, message });
  const result = { requiresManualConfirmation: true, canConfirm: false, blockers,
    suggestion: null, category: null, source: null };
  if (!record(draft)) {
    block("single_entry", "请一次核对一笔收支。");
    return result;
  }
  if (!validUser(context.userId)) block("user", "请先选择当前用户的账本。");
  if (!["expense", "income"].includes(draft.kind)) block("kind", "请明确选择收入或支出。");
  if (context.selection !== undefined &&
      (!record(context.selection) || context.selection.userId !== context.userId)) {
    block("selection", "请为当前用户重新选择分类和账户。");
  }
  if (blockers.length) return result;

  if (draft.multiple || (draft.entryCount !== undefined && draft.entryCount !== 1)) {
    block("single_entry", "请拆成单笔后分别核对。");
  }
  if (draft.ambiguous || !Array.isArray(draft.issues) || draft.issues.length) {
    block("issues", "请先解决解析疑问，再核对这笔收支。");
  }
  if (!Number.isSafeInteger(draft.amountCents) || draft.amountCents <= 0) {
    block("amount", "金额必须为大于零的安全整数分。");
  }
  if (!validDay(context.today) || !validDay(draft.date) || draft.date > context.today) {
    block("date", "请核对账本日和收支日期，不能登记未来收支。");
  }
  if (typeof draft.note !== "string") block("note", "请核对备注格式。");
  const categories = new Set(rows(context.categories).filter(key =>
    typeof key === "string" && Object.hasOwn(EXPENSE_CATEGORY_LABELS, key)));
  const suggestion = suggest(draft, context, categories);
  result.suggestion = suggestion;
  const selection = context.selection ?? {};
  if (Object.hasOwn(selection, "category")) {
    const { category } = selection;
    if (draft.kind === "income" ? category === "other" : categories.has(category)) result.category = category;
    else block("category", "请选择当前收支类型可用的分类。");
  } else if (suggestion.category) result.category = suggestion.category;
  else block("category", suggestion.reason);

  const source = Object.hasOwn(selection, "source") ? selection.source : "";
  if (source !== "" && !validSource(source, draft.kind, context)) {
    block("account", "请选择当前用户已开启流水的可用账户，或选择仅统计。");
  } else if (source !== "" && draft.date !== context.today) {
    block("account_date", "往日补记请手动选择仅统计。");
  } else result.source = source;
  result.canConfirm = blockers.length === 0;
  return result;
}

/** Call only on an explicit request to remember the user's category choice. */
export function createEntryCorrection(draft, options) {
  const review = reviewEntryDraft(draft, options);
  if (!review.canConfirm || draft.kind !== "expense" || !normalize(draft.note) ||
      !Object.hasOwn(options.selection ?? {}, "category")) return null;
  return { userId: options.userId, kind: "expense", note: normalize(draft.note),
    category: review.category, enabled: true };
}
