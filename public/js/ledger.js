import { t } from "./i18n.js";
// Entry, budget, repayment, reserve and refund inputs follow planMoney on the API.
// Reject extra precision instead of rounding it away in a preview.
/** @param {string} value */
export function ledgerCents(value, allowZero = false) {
  const text = value.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [units, decimals = ""] = text.split(".");
  const cents = Number(units + decimals.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && (allowZero || cents > 0) ? cents : null;
}

export const amountError = (allowZero = false) =>
  t(allowZero ? "forms.enterNonnegative" : "forms.enterAmount");

export function journalDefaults(month = "") {
  return {
    expenseFilterMonth: month, expenseFilterDate: "", expenseSearch: "", expenseCategoryFilter: "",
    expenseQuickRange: "month", transactionFilter: "all", expensePage: 1,
  };
}

/** @param {string} hash @param {string[]} keys */
export function routeFromHash(hash, keys) {
  const key = hash.slice(1);
  return keys.includes(key) ? key : "overview";
}

/** @template T @param {T[]} items */
export function paginateList(items, currentPage = 1, pageSize = 10) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Number(currentPage) || 1), totalPages);
  const startIdx = (page - 1) * pageSize;
  return {
    items: items.slice(startIdx, startIdx + pageSize),
    page,
    totalPages,
    total,
    startIdx,
    endIdx: Math.min(startIdx + pageSize, total),
  };
}
