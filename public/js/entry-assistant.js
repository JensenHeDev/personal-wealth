import { EXPENSE_CATEGORY_LABELS } from "./format.js";
import { ledgerCents } from "./ledger.js";
import { createDraftScope } from "./offline-draft-policy.js";
import { createEntryCorrection, normalizeEntryText, reviewEntryDraft } from "./entry-suggestions.js";

const categories = Object.keys(EXPENSE_CATEGORY_LABELS);
const messages = {
  INVALID_TEXT: "请填写一笔收支", TEXT_TOO_LONG: "请缩短至 512 个字符以内",
  INVALID_REFERENCE_DATE: "请刷新账本日期", INVALID_DATE: "请检查日期是否存在",
  UNSUPPORTED_DATE: "请改用明确的年月日", MULTIPLE_DATES: "请只保留一个日期",
  MISSING_KIND: "请写明收入或支出", AMBIGUOUS_KIND: "请只保留一种收支方向",
  MISSING_AMOUNT: "请写明金额", INVALID_AMOUNT: "请核对金额，最多两位小数",
  AMBIGUOUS_AMOUNT: "请写明准确的人民币金额", MULTIPLE_ENTRIES: "请拆成单笔，去掉其他数字",
  UNSUPPORTED_EXPRESSION: "仅支持已发生的单笔人民币收支",
};

// The optional module is supplied by main. Only the fixed module path is loaded.
// The sentence never leaves this synchronous call or becomes a fallback note.
export function parseEntry(parseLedgerText, text, today, userId) {
  const rejected = message => ({ error: message, fields: null });
  if (typeof text !== "string" || !text.trim()) return rejected(messages.INVALID_TEXT);
  if (text.trim().length > 512) return rejected(messages.TEXT_TOO_LONG);
  try {
    const draft = parseLedgerText(text, { referenceDate: today });
    if (Array.isArray(draft?.issues) && draft.issues.length) {
      return rejected([...new Set(draft.issues.map(code =>
        Object.hasOwn(messages, code) ? messages[code] : "表述有疑问，请改写后重试"))].join("。"));
    }
    // Check all parser fields before changing any of the user's form values.
    const check = reviewEntryDraft(draft, { userId, today, categories });
    const problem = check.blockers.find(b => b.code !== "category");
    if (problem) return rejected(problem.message);
    const digits = String(draft.amountCents).padStart(3, "0");
    return { error: "", fields: { kind: draft.kind, date: draft.date, note: draft.note,
      amount: digits.slice(0, -2) + "." + digits.slice(-2) } };
  } catch {
    return rejected("无法识别这笔收支，请改写或清空原句后手填");
  }
}

const defaults = () => [["午餐", "dining"], ["地铁", "transport"], ["水费", "housing"], ["药店", "medical"]]
  .map(([text, category]) => ({ type: "keyword", text, category, enabled: true }));
const valid = row => row && ["keyword", "note"].includes(row.type) && categories.includes(row.category)
  && typeof row.enabled === "boolean" && !!row.text && row.text === normalizeEntryText(row.text)
  && row.text.length <= (row.type === "keyword" ? 32 : 512);

// One editor per mounted form. No account names, parser input, payment metadata
// or amounts in local preferences. A correction is opt-in and exact-note only.
export function createEntryAssistant({ userId, serviceUrl, active, storage = () => localStorage,
  load = () => import("./local-entry-parser.js") }) {
  const scope = createDraftScope({ serviceUrl, userId });
  const key = "personal-ledger:entry:v1:" + scope;
  function guard() {
    if (!scope || !active()) throw Error("当前账本已切换，请重新打开记账");
  }
  guard();
  let rows = defaults(), raw, previous, unavailable = false;
  try {
    raw = storage().getItem(key);
    if (raw !== null) {
      const saved = JSON.parse(raw);
      if (!Array.isArray(saved) || saved.length > 100 || !saved.every(valid)) throw Error();
      rows = saved;
    }
  } catch {
    unavailable = true;
    rows = [];
  }
  function snapshot() {
    return { rows: rows.map(row => ({ ...row })), unavailable, canUndo: !!previous };
  }
  function store(next, undo = false) {
    guard();
    if (unavailable) throw Error("本机规则不可用，请手选分类");
    if (next.length > 100) throw Error("最多保存 100 条，请先删除不用的规则");
    const value = JSON.stringify(next);
    let changed;
    try {
      const db = storage();
      changed = db.getItem(key) !== raw;
      if (!changed) db.setItem(key, value);
    } catch {
      throw Error("无法保存本机规则，请检查浏览器存储空间");
    }
    if (changed) throw Error("其他页面已更改规则，请返回手填后重新打开智能记账");
    previous = undo ? undefined : rows;
    raw = value;
    rows = next;
    return snapshot();
  }
  function put(row) {
    if (!valid(row)) throw Error("请检查分类和文字长度，关键词最多 32 字，纠错备注最多 512 字");
    return store([row, ...rows.filter(r => r.type !== row.type || r.text !== row.text)]);
  }
  function context(d, db) {
    guard();
    if (db.user.id !== userId) throw Error("请重新打开当前账本");
    const account = source => ({ userId, enabled: true, source });
    const accounts = [
      ...db.fundAccounts.filter(a => a.ledger_since).map(a => account(String(a.id))),
      ...db.creditAccounts.filter(a => a.ledger_since).map(a => account("c:" + a.id)),
    ];
    const rules = [], corrections = [];
    for (const { type, text, category, enabled } of rows) {
      (type === "note" ? corrections : rules).push({ userId, kind: "expense", [type]: text, category, enabled });
    }
    const selection = { userId, source: d.source };
    if (d.kind === "expense" && d.category) selection.category = d.category;
    return { userId, today: db.today, categories, selection, accounts, rules, corrections };
  }
  const draft = d => ({ kind: d.kind, amountCents: ledgerCents(d.amount), date: d.date, note: d.note, issues: [] });
  return {
    snapshot,
    async connect() {
      let module;
      try { module = await load(); } catch { return null; }
      if (!active() || typeof module?.parseLedgerText !== "function") return null;
      return (text, today) => { guard(); return parseEntry(module.parseLedgerText, text, today, userId); };
    },
    review(d, db) { return reviewEntryDraft(draft(d), context(d, db)); },
    remember(d, db) {
      const row = createEntryCorrection(draft(d), context(d, db));
      if (!row) throw Error("请核对收支，填写备注并手选分类后再记住");
      return put({ type: "note", text: row.note, category: row.category, enabled: true });
    },
    add(keyword, category) {
      return put({ type: "keyword", text: normalizeEntryText(keyword), category, enabled: true });
    },
    change(index, action) {
      if (!Number.isInteger(index) || !rows[index] || !["delete", "toggle"].includes(action)) throw Error("请选择规则");
      return store(action === "delete" ? rows.filter((_, i) => i !== index)
        : rows.map((row, i) => i === index ? { ...row, enabled: !row.enabled } : row));
    },
    undo() {
      if (!previous) throw Error("没有可撤销的更改");
      return store(previous, true);
    },
  };
}
