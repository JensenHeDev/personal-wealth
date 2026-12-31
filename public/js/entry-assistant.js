import { t } from "./i18n.js";
import { EXPENSE_CATEGORY_LABELS } from "./format.js";
import { ledgerCents } from "./ledger.js";
import { createDraftScope } from "./offline-draft-policy.js";
import { createEntryCorrection, normalizeEntryText, reviewEntryDraft } from "./entry-suggestions.js";

const categories = Object.keys(EXPENSE_CATEGORY_LABELS);
const messages = {
  get INVALID_TEXT() { return t("forms.describeOneTransaction"); }, get TEXT_TOO_LONG() { return t("forms.useAtMost512Characters"); },
  get INVALID_REFERENCE_DATE() { return t("forms.refreshTheLedgerDate"); }, get INVALID_DATE() { return t("forms.enterAValidDate"); },
  get UNSUPPORTED_DATE() { return t("forms.specifyTheYearMonthAnd"); }, get MULTIPLE_DATES() { return t("forms.provideOnlyOneDate"); },
  get MISSING_KIND() { return t("forms.specifyIncomeOrExpense"); }, get AMBIGUOUS_KIND() { return t("forms.useOnlyOneTransactionDirection"); },
  get MISSING_AMOUNT() { return t("forms.includeTheAmount"); }, get INVALID_AMOUNT() { return t("forms.checkTheAmountUseAt"); },
  get AMBIGUOUS_AMOUNT() { return t("forms.specifyAnExactAmountIn"); }, get MULTIPLE_ENTRIES() { return t("forms.enterOneTransactionAndRemove"); },
  get UNSUPPORTED_EXPRESSION() { return t("forms.onlyCompletedSingleCnyTransactions"); },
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
        Object.hasOwn(messages, code) ? messages[code] : t("forms.ambiguousEntryRephraseAndTry")))].join(t("common.period")));
    }
    // Check all parser fields before changing any of the user's form values.
    const check = reviewEntryDraft(draft, { userId, today, categories });
    const problem = check.blockers.find(b => b.code !== "category");
    if (problem) return rejected(problem.message);
    const digits = String(draft.amountCents).padStart(3, "0");
    return { error: "", fields: { kind: draft.kind, date: draft.date, note: draft.note,
      amount: digits.slice(0, -2) + "." + digits.slice(-2) } };
  } catch {
    return rejected(t("forms.cannotParseThisEntryRephrase"));
  }
}

const defaults = () => [[t("forms.lunch"), "dining"], [t("forms.subway"), "transport"], [t("forms.waterBill"), "housing"], [t("forms.pharmacy"), "medical"]]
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
    if (!scope || !active()) throw Error(t("forms.ledgerChangedReopenTheEntry"));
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
    if (unavailable) throw Error(t("forms.localRulesUnavailableChooseA"));
    if (next.length > 100) throw Error(t("forms.upTo100RulesRemove"));
    const value = JSON.stringify(next);
    let changed;
    try {
      const db = storage();
      changed = db.getItem(key) !== raw;
      if (!changed) db.setItem(key, value);
    } catch {
      throw Error(t("forms.cannotSaveLocalRulesCheck"));
    }
    if (changed) throw Error(t("forms.rulesChangedInAnotherTab"));
    previous = undo ? undefined : rows;
    raw = value;
    rows = next;
    return snapshot();
  }
  function put(row) {
    if (!valid(row)) throw Error(t("forms.checkCategoryAndLengthUp"));
    return store([row, ...rows.filter(r => r.type !== row.type || r.text !== row.text)]);
  }
  function context(d, db) {
    guard();
    if (db.user.id !== userId) throw Error(t("forms.reopenTheCurrentLedger"));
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
      if (!row) throw Error(t("forms.checkTheTransactionAddA"));
      return put({ type: "note", text: row.note, category: row.category, enabled: true });
    },
    add(keyword, category) {
      return put({ type: "keyword", text: normalizeEntryText(keyword), category, enabled: true });
    },
    change(index, action) {
      if (!Number.isInteger(index) || !rows[index] || !["delete", "toggle"].includes(action)) throw Error(t("forms.selectARule"));
      return store(action === "delete" ? rows.filter((_, i) => i !== index)
        : rows.map((row, i) => i === index ? { ...row, enabled: !row.enabled } : row));
    },
    undo() {
      if (!previous) throw Error(t("forms.noChangesToUndo"));
      return store(previous, true);
    },
  };
}
