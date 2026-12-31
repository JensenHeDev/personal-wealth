<script setup lang="ts">
import { t as msg } from "../public/js/i18n.js";
import { computed, nextTick, reactive, ref, shallowRef, watch } from "vue";
import { centsToInputYuan, EXPENSE_CATEGORY_LABELS, formatMoney } from "../public/js/format.js";
import { ledgerCents } from "../public/js/ledger.js";
import { icons } from "../public/js/icons.js";
import { accounts, entryCommand } from "./model";
import type { Assistant, Card, Draft, EntryProps, Fund, Preferences, Preset } from "./model";
import EntryAssistant from "./EntryAssistant.vue";
import { useForm } from "./form";
import PrivateField from "./PrivateField.vue";

const props = defineProps<EntryProps>();
const { form, issue, conflict, warn, busy, run, invalid } = useForm();
const labels = { expense: msg("expenses.spending"), income: msg("cash.income"), transfer: msg("cash.transferLabel"), repayment: msg("bills.repay") };
const db = shallowRef(props.dashboard);
const { existing } = props;
const d = reactive<Draft>({
  amount: existing ? centsToInputYuan(existing.amount_cents) : "",
  date: existing?.expense_date || props.defaultDate || db.value.today, kind: "expense",
  category: existing?.category ?? "dining", note: existing?.note ?? "", large: !!existing?.is_large,
  source: "", target: "", plan: "", title: "",
});
const managing = ref(false);
const selected = shallowRef<Preset>();
const assist = shallowRef<{ book: Assistant; prefs: Preferences; original: Draft }>();
const panel = ref<InstanceType<typeof EntryAssistant>>();
const feedback = ref("");
const review = computed(() => assist.value?.book.review(d, db.value));
const suggestion = computed(() => review.value?.suggestion);
const suggested = computed(() => suggestion.value?.category ?? "");
const matches = computed(() => props.masked ? "" : suggestion.value?.matches
  .filter(m => m.keyword).map(m => "「" + m.keyword + "」→" + (m.category ? EXPENSE_CATEGORY_LABELS[m.category] : msg("entry.unavailable"))).join(msg("common.separator")));
const accountIssue = computed(() => review.value?.blockers.find(b => b.code.startsWith("account")));
watch([() => d.category, () => d.note, () => d.kind], () => { feedback.value = ""; });
const presets = computed(() => db.value.entryTemplates.filter(t => !t.deleted));
const a = computed(() => accounts(d, db.value));
const repay = computed(() => d.kind === "repayment");
const past = computed(() => !managing.value && d.date < db.value.today);
const hasAccounts = computed(() => a.value.funds.length || (d.kind === "expense" && a.value.cards.length));
const money = (n: number) => formatMoney(n, { masked: props.masked });
const fundLabel = (f: Fund) => f.name + " · " + money(f.balance_cents);
const cardLabel = (c: Card) => props.cardName(c) + (c.surplus_cents
  ? ` ${msg("entry.overpayment")} ` + money(c.surplus_cents) : ` ${msg("entry.debt")} ` + money(c.current_debt_cents));
const heading = computed(() => existing ? msg("entry.editExpenseLabel") : assist.value ? msg("entry.smartEntry") : !managing.value ? msg("nav.add")
  : selected.value ? msg("entry.editPreset") : msg("entry.saveAsPreset"));
const submitLabel = computed(() => assist.value ? msg("entry.reviewEntry") : managing.value ? msg("entry.savePresetOnly") : d.kind === "income" ? msg("entry.confirmReceipt") : msg("entry.saveKind", {kind:labels[d.kind]}));

async function toggleAssist() {
  issue.value = undefined;
  if (assist.value) {
    const { original } = assist.value;
    assist.value = undefined;
    Object.assign(d, original);
  } else {
    try {
      const book = props.assist();
      assist.value = { book, prefs: book.snapshot(), original: { ...d } };
      d.category = "";
    } catch (e) { return warn((e as Error).message); }
  }
  feedback.value = "";
  await nextTick();
  form.value?.querySelector<HTMLElement>(assist.value ? ".entry-assist" : "#toggle-assist")?.focus();
}
function updatePrefs(prefs: Preferences) {
  if (assist.value) assist.value = { ...assist.value, prefs };
  issue.value = undefined;
  feedback.value = "";
}
function remember() {
  if (!assist.value || panel.value?.pending) return;
  try {
    updatePrefs(assist.value.book.remember(d, db.value));
    feedback.value = msg("entry.savedTheNoteAsA");
  } catch (e) { feedback.value = (e as Error).message; }
}
function applyParsed(fields: Partial<Draft>) {
  Object.assign(d, fields, { category: "", source: "", large: false });
  feedback.value = "";
  issue.value = undefined;
}

watch(() => d.kind, () => {
  d.target = d.plan = "";
  if (!assist.value && d.kind !== "expense" && d.source.startsWith("c:")) d.source = "";
}, { flush: "sync" });
watch(() => d.target, () => { d.plan = ""; }, { flush: "sync" });
watch(() => d.source, () => {
  if (d.kind === "transfer" && d.target === d.source) d.target = "";
}, { flush: "sync" });
watch([past, () => a.value.pair], () => {
  if (!assist.value && past.value && !a.value.pair) d.source = "";
}, { flush: "sync" });

const preview = computed(() => {
  if (accountIssue.value) return accountIssue.value.message;
  if (existing) return msg("entry.statisticsOnlyBalancesStayThe");
  const { fund, card, pair, dest, bill, bills } = a.value;
  if (past.value) return pair ? msg("entry.useTodaysDateForTransfers") : msg("entry.backdatedEntriesAffectStatisticsOnly");
  const income = d.kind === "income";
  const cents = ledgerCents(d.amount) ?? 0;
  const balance = fund ? fund.balance_cents + (income ? cents : -cents) : 0;
  const after = card ? card.current_debt_cents - card.surplus_cents + (repay.value ? -cents : cents) : 0;
  const credit = after < 0 ? `${msg("entry.overpaid")} ` + money(-after) : `${msg("accounts.debt")} ` + money(after);
  const cash = fund && cents ? `${msg("accounts.balance")} ` + money(balance) : "";
  if (pair && (!fund || (!dest && !card))) return msg("entry.enablePostingForBothAccounts");
  if (balance < 0) return msg("entry.insufficientFundsCheckTheAmount");
  if (repay.value && card) {
    if (bills.length && !d.plan) return msg("entry.selectABillOrMake");
    if (cents > card.current_debt_cents) return `${msg("entry.repaymentCannotExceedTheCurrent")} ` + money(card.current_debt_cents);
    if (bill && cents > bill.remaining_cents) return `${msg("entry.remainingBillBalance")} ` + money(bill.remaining_cents);
    return (bill ? msg("entry.thePaidAmountOnThis") : msg("entry.aSeparateRepaymentLeavesExisting")) + msg("entry.excludedFromSpending") + cash + " · " + credit;
  }
  if (dest) return msg("entry.transfersDoNotCountAs") + (cents ? msg("entry.sourceAfterTransfer") + cash + ` ${msg("entry.destinationAfterTransfer")} ` + money(dest.balance_cents + cents) : "");
  if (card) return msg("entry.creditPurchasesCountTowardThe") + credit;
  if (!fund) return msg("entry.includedOnlyIn") + (income ? msg("cash.income") : msg("entry.spendingAndBudget")) + msg("entry.balancesStayTheSame") +
    (hasAccounts.value ? "" : msg("entry.enablePostingUnderAccounts"));
  return (income ? msg("entry.receiptIncreasesTheBalanceAnd") : msg("entry.deductFromTheBalanceAnd")) + cash;
});

async function pick(t: Preset) {
  selected.value = t;
  issue.value = undefined;
  Object.assign(d, { kind: t.kind, title: t.title, note: t.note, amount: centsToInputYuan(t.amount_cents),
    category: t.category, large: !!t.is_large, source: t.credit_id ? "c:" + t.credit_id : String(t.fund_id ?? "") });
  if (d.source && (past.value || (!a.value.fund && !a.value.card))) {
    d.source = "";
    return warn(msg("entry.postingIsUnavailableForThis"));
  }
  await nextTick();
  form.value?.querySelector<HTMLButtonElement>("button[type=submit]")?.focus({ preventScroll: true });
}
async function toggleEditor() {
  managing.value = !managing.value;
  issue.value = undefined;
  if (!selected.value && !d.title) d.title = d.note.trim().slice(0, 24);
  await nextTick();
  const target = form.value?.querySelector<HTMLInputElement>(managing.value ? "#template-name" : "#expense-amount-input");
  target?.focus();
  if (managing.value) target?.select();
}
async function remove() {
  const t = selected.value;
  if (!t || busy.value || !await props.confirmRemove(t.title)) return;
  await run(() => props.commit({ url: "/api/entry-templates", method: "DELETE",
    body: { template_id: t.template_id, revision: t.revision }, message: msg("entry.presetDeleted") }));
}
async function recheck() {
  const previousBill = a.value.bill;
  await run(async () => {
    const fresh = await props.reload();
    if (!fresh) throw Error(msg("entry.couldNotRefreshTheLedger"));
    db.value = fresh;
    if (previousBill && !a.value.bill) d.target = "";
    if (d.target && !a.value.dest && !a.value.card) d.target = "";
    if (d.source && !a.value.fund && !(d.kind === "expense" && a.value.card)) {
      if (!assist.value) d.source = "";
      await warn(msg("entry.theOriginalAccountIsUnavailable"));
    } else await warn(msg("entry.balancesRefreshedCheckTheAccount"));
    conflict.value = false;
  });
}
function save(draftOnly = false) {
  if (busy.value) return;
  let fields = d;
  if (assist.value) {
    if (panel.value?.pending) return warn(msg("entry.parseOrClearTheSentence"), "sentence");
    let result;
    try { result = assist.value.book.review(d, db.value); }
    catch (e) { return warn((e as Error).message); }
    if (!result.canConfirm || !result.category) {
      const { code, message } = result.blockers[0];
      const names: Record<string, string> = { amount: "amount_yuan", date: "expense_date", category: "category",
        account: "fund_id", account_date: "fund_id", note: "note" };
      return warn(message, names[code]);
    }
    fields = { ...d, category: result.category };
  }
  const command = entryCommand(fields, db.value, props, managing.value, selected.value);
  if ("field" in command) return warn(command.message, command.field);
  return run(async () => {
    if (draftOnly) return props.saveDraft(command);
    if (assist.value) {
      const source = a.value.fund?.name || (a.value.card && props.cardName(a.value.card)) || msg("review.stats");
      const detail = props.masked ? msg("entry.amountAccountAndNoteHidden") :
        ["¥" + fields.amount.trim(), source, fields.note.trim()].filter(Boolean).join(" · ");
      const kind = d.kind === "expense" && fields.category ? `${msg("entry.expense")} ` + EXPENSE_CATEGORY_LABELS[fields.category] : msg("cash.income");
      const summary = [d.date, kind, detail, d.large && d.kind === "expense" ? msg("entry.largeExpense") : "", preview.value,
        msg("entry.youCanUndoThisEntry")].filter(Boolean).join(" · ");
      const decision = await props.confirmEntry(summary);
      if (decision === "draft") return props.saveDraft(command);
      if (decision !== "post") return;
      command.message += msg("entry.undoUnderTransactions");
    }
    await props.commit(command);
  });
}
</script>

<template>
  <div class="modal-backdrop" id="modal-bg">
    <section class="modal-panel plan-sheet">
      <div class="modal-header">
        <h3 class="modal-title">{{ heading }}</h3>
        <button class="tool" type="button" id="modal-close" :aria-label="msg('dialog.close')" v-html="icons.close"></button>
      </div>
      <form :ref="el => form = el as HTMLFormElement" id="expense-form" class="plan-form" novalidate :aria-busy="busy"
            @submit.prevent="save()" @input="issue = undefined">
        <fieldset class="entry-fields" :disabled="busy">
          <template v-if="!existing">
            <button v-if="!managing && !a.pair" type="button" class="assist-toggle" id="toggle-assist"
              :aria-expanded="!!assist" @click="toggleAssist">
              <strong>{{ assist ? msg("entry.enterManually") : msg("entry.smartEntry") }}</strong>
              <span>{{ assist ? msg("entry.restoreOriginalForm") : msg("entry.onDeviceEntryAndSuggestions") }}</span>
            </button>
            <EntryAssistant v-if="assist" ref="panel" tabindex="-1" :book="assist.book" :prefs="assist.prefs"
              :masked="masked" :today="db.today" @update="updatePrefs" @apply="applyParsed" />
            <div v-if="presets.length && !managing && !assist" id="template-picks" role="group" :aria-label="msg('entry.presets')">
              <button v-for="t in presets" :key="t.template_id" :data-template="t.template_id" type="button"
                :aria-pressed="selected?.template_id === t.template_id" @click="pick(t)">
                {{ t.kind === "income" ? `${msg("entry.income")} ` : "" }}{{ t.title }}
              </button>
            </div>
            <div v-if="managing" id="template-editor">
              <div class="form-field">
                <label class="form-label" for="template-name">{{ msg("entry.presetName") }}</label>
                <input v-model="d.title" id="template-name" name="template_name" class="input" required maxlength="24"
                  :placeholder="msg('entry.eGWorkLunch')" v-bind="invalid('template_name')">
              </div>
              <p>{{ msg("entry.savesTheTypeAmountAccount") }}</p>
              <button v-if="selected" type="button" class="btn btn-danger-ghost" id="delete-template" @click="remove">{{ msg("entry.deletePreset") }}</button>
            </div>
            <div class="cash-kind" :class="{ 'two-kinds': managing || assist }" role="radiogroup" :aria-label="msg('entry.transactionType')">
              <label v-for="(label, key) in labels" :key="key" :hidden="!!(managing || assist) && (key === 'transfer' || key === 'repayment')">
                <input v-model="d.kind" type="radio" name="kind" :value="key" :disabled="!!(managing || assist) && (key === 'transfer' || key === 'repayment')">
                <span>{{ label }}</span>
              </label>
            </div>
          </template>
          <div class="plan-fields">
            <div class="form-field">
              <label for="expense-amount-input" class="form-label">{{ msg("investments.amountCny") }}</label>
              <PrivateField v-model="d.amount" :masked="masked" class="input num" inputmode="decimal" id="expense-amount-input"
                name="amount_yuan" required placeholder="0.00" v-bind="invalid('amount_yuan')" />
            </div>
            <div v-if="!managing" class="form-field">
              <label for="expense-date" class="form-label">{{ msg("report.date") }}</label>
              <input v-model="d.date" id="expense-date" class="input" type="date" name="expense_date" required
                :max="existing ? undefined : db.today" v-bind="invalid('expense_date')">
            </div>
          </div>
          <template v-if="!existing">
            <div class="form-field">
              <label class="form-label" id="source-label" for="source-account">{{ a.pair ? msg("entry.fromAccount") : msg("entry.balanceHandling") }}</label>
              <select v-model="d.source" class="select" id="source-account" name="fund_id" :required="a.pair"
                :disabled="!a.pair && (past || !hasAccounts) && !accountIssue" aria-describedby="cash-preview" v-bind="invalid('fund_id')">
                <option value="">{{ a.pair ? msg("entry.selectASourceAccount") : msg("entry.statisticsOnlyNoBalanceChange") }}</option>
                <option v-for="f in a.funds" :key="f.id" :value="String(f.id)" :disabled="!!assist && past">{{ fundLabel(f) }}</option>
                <template v-if="d.kind === 'expense' && !(assist && past)">
                  <option v-for="c in a.cards" :key="'c:' + c.id" :value="'c:' + c.id">{{ cardLabel(c) }}</option>
                </template>
              </select>
            </div>
            <div v-if="a.pair" id="target-field" class="form-field">
              <label class="form-label" id="target-label" for="target-account">{{ repay ? msg("entry.repayTo") : msg("entry.toAccount") }}</label>
              <select v-model="d.target" id="target-account" name="target" class="select" required v-bind="invalid('target')">
                <option value="">{{ repay ? msg("entry.selectCreditAccount") : msg("entry.selectDestination") }}</option>
                <template v-if="repay">
                  <option v-for="c in a.cards" :key="c.id" :value="'c:' + c.id">{{ cardLabel(c) }}</option>
                </template>
                <template v-else>
                  <option v-for="f in a.funds.filter(f => f !== a.fund)" :key="f.id" :value="String(f.id)">{{ fundLabel(f) }}</option>
                </template>
              </select>
            </div>
            <div v-if="a.bills.length" id="bill-field" class="form-field">
              <label class="form-label" for="entry-plan">{{ msg("entry.linkACreditBill") }}</label>
              <select v-model="d.plan" id="entry-plan" name="plan_id" class="select" required v-bind="invalid('plan_id')">
                <option value="">{{ msg("entry.chooseABillOrA") }}</option>
                <option v-for="p in a.bills" :key="p.plan_id" :value="p.plan_id">
                  {{ p.due_date }} · {{ p.title }} {{ msg("entry.due") }} {{ money(p.remaining_cents) }}
                </option>
                <option value="none">{{ msg("entry.separatePaymentKeepBillUnchanged") }}</option>
              </select>
            </div>
          </template>
          <div class="plan-fields">
            <div v-if="d.kind === 'expense'" class="form-field">
              <label class="form-label" for="entry-category">{{ msg("entry.expenseCategory") }}</label>
              <select v-model="d.category" id="entry-category" class="select" name="category" v-bind="invalid('category')">
                <option v-if="assist" value="">{{ suggested ? `${msg("entry.suggested")} ` + EXPENSE_CATEGORY_LABELS[suggested] : msg("entry.selectCategory") }}</option>
                <option v-for="(label, key) in EXPENSE_CATEGORY_LABELS" :key="key" :value="key">{{ label }}</option>
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="entry-note">{{ msg("investments.noteOptional") }}</label>
              <PrivateField v-model="d.note" :masked="masked" class="input" id="entry-note" name="note" :disabled="!!a.bill"
                :placeholder="a.bill ? msg('entry.useBillName') : d.kind === 'income' ? msg('entry.eGSalary') : a.pair ? msg('entry.optional') : msg('entry.eGLunch')" />
            </div>
          </div>
          <div v-if="assist && suggestion" class="assist-reason" aria-live="polite">
            <p><strong>{{ suggested && d.kind === "expense" ? msg("entry.suggestedLabel") + EXPENSE_CATEGORY_LABELS[suggested] + msg("common.period") : "" }}</strong>{{ suggestion.reason }}{{ matches }}</p>
            <template v-if="d.kind === 'expense' && d.category">
              <p>{{ msg("entry.yourChoiceOf") }}{{ EXPENSE_CATEGORY_LABELS[d.category] }}{{ msg("entry.overridesTheSuggestion") }}</p>
              <button v-if="d.note.trim() && !assist.prefs.unavailable" type="button" class="text-action"
                id="assist-remember" :disabled="!review?.canConfirm || panel?.pending" @click="remember">{{ msg("entry.rememberThisExactNotesCategory") }}</button>
              <p v-if="feedback">{{ feedback }}</p>
            </template>
          </div>
          <label v-if="d.kind === 'expense'" class="cash-large">
            <input type="checkbox" name="is_large" v-model="d.large">{{ msg("entry.largeOrOccasionalExpenseExcluded") }}
          </label>
          <p v-if="!managing" class="plan-help" id="cash-preview" aria-live="polite">{{ preview }}</p>
        </fieldset>
        <div v-if="!existing && !managing" class="draft-choice">
          <small data-sync-note>{{ msg("entry.draftsStayOnThisDevice") }}</small>
          <button class="btn btn-secondary" id="save-entry-draft" type="button" :disabled="busy" @click="save(true)">{{ msg("entry.saveDraft") }}</button>
        </div>
        <div id="modal-err" class="plan-error" role="alert" tabindex="-1">{{ issue?.message }}</div>
        <button v-if="conflict && !managing && !existing" id="recheck-fund" class="btn btn-secondary" type="button"
          :disabled="busy" @click="recheck">{{ msg("entry.recheckBalances") }}</button>
        <div class="modal-footer">
          <button v-if="!existing && !a.pair && !assist" type="button" id="toggle-template" class="text-action"
            :disabled="busy" :aria-expanded="managing" @click="toggleEditor">
            {{ managing ? msg("entry.backToEntry") : selected ? msg("entry.editPresetLabel") : msg("entry.savePreset") }}
          </button>
          <button type="button" class="btn btn-secondary" id="modal-cancel">{{ msg("dialog.cancel") }}</button>
          <button type="submit" class="btn btn-primary" :disabled="busy">{{ busy ? msg("entry.processing") : submitLabel }}</button>
        </div>
      </form>
    </section>
  </div>
</template>
