import { t as msg } from "../public/js/i18n.js";
import { ledgerCents, amountError } from "../public/js/ledger.js";

export type Kind = "expense" | "income" | "transfer" | "repayment";
export type Category = keyof typeof import("../public/js/format.js").EXPENSE_CATEGORY_LABELS;
interface Account { id: number; revision: number; ledger_since: string | null }
export interface Fund extends Account { name: string; balance_cents: number }
export interface Card extends Account { current_debt_cents: number; surplus_cents: number }
export interface Bill { plan_id: string; title: string; credit_id: number; due_date: string; remaining_cents: number; revision: number }
interface Details { amount_cents: number; note: string; category: Category; is_large: number }
export interface Expense extends Details { id: number; expense_date: string }
export interface Preset extends Details {
  template_id: string; title: string; deleted: number; kind: "expense" | "income";
  fund_id: number | null; credit_id: number | null; revision: number;
}
export interface Dashboard {
  today: string; fundAccounts: Fund[]; creditAccounts: Card[]; openCreditBills: Bill[]; entryTemplates: Preset[];
}
export interface Draft {
  kind: Kind; date: string; amount: string; source: string; target: string; plan: string;
  category: Category | ""; large: boolean; note: string; title: string;
}
export interface Preferences {
  rows: { type: "note" | "keyword"; text: string; category: Category; enabled: boolean }[];
  canUndo: boolean; unavailable: boolean;
}
export interface Assistant {
  snapshot: () => Preferences;
  connect: () => Promise<null | ((text: string, today: string) => { error: string; fields: Pick<Draft, "date" | "amount" | "note" | "kind"> | null })>;
  add: (keyword: string, category: Category) => Preferences;
  change: (index: number, action: "toggle" | "delete") => Preferences;
  undo: () => Preferences;
  remember: (d: Draft, db: Dashboard) => Preferences;
  review: (d: Draft, db: Dashboard) => {
    canConfirm: boolean; category: Category | null; blockers: { code: string; message: string }[];
    suggestion: null | { reason: string; category: Category | null; matches: { keyword?: string; category: Category | null }[] };
  };
}
export interface Command {
  url: "/api/transactions" | "/api/expenses" | "/api/bill-payments" | "/api/entry-templates" | "/api/settings";
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  body: Record<string, string | number | boolean | undefined>;
  message: string; month?: string;
}
export interface FormProps {
  masked: boolean;
  commit: (command: Command) => Promise<void>;
}
export interface EntryProps extends FormProps {
  assist: () => Assistant;
  confirmEntry: (message: string) => Promise<"draft" | "post" | "cancel">;
  saveDraft: (command: Command) => Promise<void>;
  dashboard: Dashboard; existing: Expense | null; defaultDate: string;
  transactionId: string; templateId: string;
  reload: () => Promise<Dashboard | null>;
  confirmRemove: (title: string) => Promise<boolean>;
  cardName: (card: Card) => string;
}
export type Issue = { field: string; message: string };

export function accounts(d: Draft, db: Dashboard) {
  const funds = db.fundAccounts.filter(f => f.ledger_since);
  const cards = db.creditAccounts.filter(c => c.ledger_since);
  const fund = funds.find(f => String(f.id) === d.source);
  const pair = d.kind === "repayment" || d.kind === "transfer";
  const cardId = d.kind === "repayment" ? d.target : d.kind === "expense" ? d.source : "";
  const card = cards.find(c => "c:" + c.id === cardId);
  const dest = d.kind === "transfer" ? funds.find(f => f !== fund && String(f.id) === d.target) : undefined;
  const bills = db.openCreditBills.filter(b => d.kind === "repayment" && b.credit_id === card?.id);
  const bill = bills.find(b => b.plan_id === d.plan);
  return { funds, cards, fund, card, dest, pair, bills, bill };
}

// Build one command from the same account snapshot as the preview. The native
// host owns HTTP, lifecycle and the durable IDs, including after a lost response.
export function entryCommand(d: Draft, db: Dashboard,
    ids: Pick<EntryProps, "existing" | "transactionId" | "templateId">,
    managing = false, selected?: Preset): Command | Issue {
  const { fund, card, dest, pair, bills, bill } = accounts(d, db);
  const amount = ledgerCents(d.amount);
  if (amount === null) return { field: "amount_yuan", message: amountError() };
  if (d.kind === "expense" && !d.category) return { field: "category", message: msg("entry.chooseAnExpenseCategory") };
  const details = { amount_yuan: d.amount.trim(), note: d.note.trim(), category: d.category, is_large: d.large };
  if (d.source && !fund && !(d.kind === "expense" && card))
    return { field: "fund_id", message: msg("entry.originalAccountChangedSelectBalance") };
  if (managing) {
    if (pair || !d.title.trim()) return { field: "template_name", message: msg("entry.enterAPresetName") };
    return { url: "/api/entry-templates", method: selected ? "PUT" : "POST",
      body: { ...details, kind: d.kind, title: d.title.trim(), template_id: selected?.template_id ?? ids.templateId,
        revision: selected?.revision, fund_id: fund?.id, credit_id: card?.id },
      message: msg("entry.presetSavedNoTransactionPosted") };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || !Number.isFinite(Date.parse(d.date)) ||
      new Date(d.date).toISOString().slice(0, 10) !== d.date || (!ids.existing && d.date > db.today))
    return { field: "expense_date", message: msg("entry.chooseAValidDateUse") };
  if (ids.existing) return { url: "/api/expenses", method: "PUT",
    body: { ...details, id: ids.existing.id, expense_date: d.date }, message: msg("entry.expenseUpdated") };
  if ((pair || fund || card) && d.date !== db.today)
    return { field: "expense_date", message: msg("entry.backdatedEntriesAffectStatisticsOnlyLabel") };
  if (pair && !fund) return { field: "fund_id", message: msg("entry.selectASourceAccountWith") };
  if (pair && !dest && !card) return { field: "target", message: msg("entry.selectADifferentAccountWith") };
  if (bills.length && !bill && d.plan !== "none")
    return { field: "plan_id", message: msg("entry.chooseABillOrA") };
  if (d.kind === "repayment" && d.plan && d.plan !== "none" && !bill)
    return { field: "target", message: msg("entry.billChangedReselectTheRepayment") };
  const month = d.date.slice(0, 7);
  if (bill && card && fund) return { url: "/api/bill-payments", method: "POST", month,
    body: { payment_id: ids.transactionId, mode: "account", amount_yuan: details.amount_yuan,
      plan_id: bill.plan_id, revision: bill.revision, fund_id: fund.id,
      fund_revision: fund.revision, credit_revision: card.revision },
    message: msg("entry.repaymentBillAndBalanceUpdated") };
  return { url: "/api/transactions", method: "POST", month,
    body: { ...details, transaction_id: ids.transactionId, kind: d.kind, posted_on: d.date,
      mode: fund || card ? "account" : "stats", fund_id: fund?.id, fund_revision: fund?.revision,
      credit_id: card?.id, credit_revision: card?.revision, to_fund_id: dest?.id, to_fund_revision: dest?.revision },
    message: fund || card ? msg("entry.entrySavedAndBalanceUpdated") : msg("entry.entrySavedForStatisticsOnly") };
}
