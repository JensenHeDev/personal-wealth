import { type journalDefaults, paginateList } from "../public/js/ledger.js";
import type { Category, Kind } from "./model";

export type Filters = ReturnType<typeof journalDefaults>;
export interface Row {
  kind: Kind | "refund" | "adjustment"; label: string; note: string; source: string;
  category: Category; expense_date: string; amount_cents: number; is_large: number;
  id?: number; transaction_id?: string; reversed_on?: string; bill_payment_id?: string;
  batch?: object; refunded_cents: number; credit_id?: number; observed_cents: number; before_cents: number;
}
export type Action = "edit" | "delete" | "refund" | "reverse" | "bill" | "batch";

export function filterJournal(rows: Row[], today: string, f: Filters) {
  const month = f.expenseFilterMonth || today.slice(0, 7);
  const query = f.expenseSearch.trim().toLowerCase();
  const range = f.expenseQuickRange;
  const day = range === "today" ? today : range === "date" ? f.expenseFilterDate : "";
  const days = range === "7d" ? 7 : range === "14d" ? 14 : 0;
  const start = days ? new Date(Date.parse(today) - (days - 1) * 86400000).toISOString().slice(0, 10) : "";
  let monthly = 0;
  const matches = rows.filter(r => {
    if (f.transactionFilter === "reversed" ? !r.reversed_on :
        r.reversed_on || (f.transactionFilter !== "all" && f.transactionFilter !== r.kind)) return false;
    const date = r.expense_date;
    const inMonth = date.startsWith(month);
    if (inMonth) monthly++;
    if (day ? date !== day : start ? date < start || date > today : !inMonth) return false;
    if (f.expenseCategoryFilter && (!(r.kind === "expense" || r.kind === "refund") || r.category !== f.expenseCategoryFilter)) return false;
    return !query || [r.note, r.label, r.source, date].join(" ").toLowerCase().includes(query);
  });
  return { ...paginateList(matches, f.expensePage), monthly };
}

export function direction(row: Row) {
  if (row.kind === "transfer" || row.kind === "repayment") return 0;
  const gain = row.kind === "income" || row.kind === "refund" || (row.kind === "adjustment" &&
    (row.credit_id ? row.observed_cents < row.before_cents : row.observed_cents > row.before_cents));
  return gain ? 1 : -1;
}
