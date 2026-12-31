<script setup lang="ts">
import { t as msg } from "../public/js/i18n.js";
import { computed, nextTick, reactive, ref, shallowRef } from "vue";
import { EXPENSE_CATEGORY_LABELS, formatMoney } from "../public/js/format.js";
import { icons } from "../public/js/icons.js";
import { direction } from "./journal";
import type { Action, Filters, Row } from "./journal";

type Page = {items:Row[],page:number,total:number,monthly:number,startIdx:number,endIdx:number,totalPages:number,net:number};
const props = defineProps<{
  initial: Page; today: string; masked: boolean; filters: Filters;
  update: (next: Filters) => Promise<Page | undefined>;
  action: (type: Action, row: Row) => Promise<void>;
  add: () => void;
}>();
const f = reactive({ ...props.filters });
const meta = shallowRef(props.initial);
let saved = {...props.filters}, request = 0;
const loading = ref(false);
const types = { all: msg("entry.allTransactions"), expense: msg("expenses.spending"), income: msg("cash.income"), refund: msg("cash.refund"), transfer: msg("cash.transferLabel"),
  repayment: msg("bills.repay"), adjustment: msg("cash.adjustment"), reversed: msg("bills.reversed") };
const ranges = { month: msg("entry.thisMonth"), today: msg("overview.today"), "7d": msg("wool.last7Days"), "14d": msg("entry.last14Days") };
const list = ref<HTMLElement>();
const pending = ref(false);
const search = computed({
  get: () => f.expenseSearch,
  set: value => update({ expenseSearch: value }),
});
async function update(changes: Partial<Filters>) {
  const id = ++request;
  Object.assign(f, { expensePage: 1 }, changes);
  loading.value = true;
  try {
    const data = await props.update({...f});
    if (!data || id !== request) return false;
    meta.value = data;
    f.expensePage = data.page;
    saved = {...f};
    return true;
  } catch {
    if (id === request) Object.assign(f,saved);
    return false;
  } finally {
    if (id === request) loading.value = false;
  }
}
function changeMonth(e: Event) {
  const month = (e.target as HTMLInputElement).value || props.today.slice(0, 7);
  update({ expenseFilterMonth: month, expenseQuickRange: "month", expenseFilterDate: "" });
}
function dateRange(range: string, date = "") {
  update({ expenseQuickRange: range, expenseFilterDate: date,
    expenseFilterMonth: date ? date.slice(0, 7) : f.expenseFilterMonth });
}
async function page(number: number) {
  if (!await update({ expensePage: number })) return;
  await nextTick();
  list.value?.focus({ preventScroll: true });
  list.value?.scrollIntoView({ block: "start" });
}
async function act(type: Action, row: Row) {
  if (pending.value) return;
  pending.value = true;
  try { await props.action(type, row); }
  finally { pending.value = false; }
}
function amount(row: Row) {
  const sign = direction(row);
  return formatMoney((sign || 1) * row.amount_cents, { masked: props.masked, showSign: sign !== 0 });
}
</script>

<template>
  <div class="card-header">
    <div>
      <h2 class="card-title" id="journal-heading">{{ msg("entry.transactions") }}</h2>
      <p class="card-subtitle">{{ msg("entry.transfersAndRepaymentsAreExcluded") }}</p>
    </div>
    <button type="button" class="btn btn-primary btn-sm" id="btn-add-expense" @click="add()">
      <span aria-hidden="true" v-html="icons.plus"></span>{{ msg("nav.add") }}
    </button>
  </div>
  <div class="filter-toolbar">
    <div class="filter-group journal-period">
      <select class="select journal-filter" id="transaction-filter" :aria-label="msg('entry.filterByType')"
        :value="f.transactionFilter" @change="update({ transactionFilter: ($event.target as HTMLSelectElement).value, expenseCategoryFilter: '' })">
        <option v-for="(label, key) in types" :key="key" :value="key">{{ label }}</option>
      </select>
      <input type="month" id="expense-month-picker" class="input input-sm num" :aria-label="msg('entry.selectMonth')"
        :value="f.expenseFilterMonth || today.slice(0, 7)" @change="changeMonth">
      <div class="journal-ranges" role="group" :aria-label="msg('entry.dateRange')">
        <button v-for="(label, key) in ranges" :key="key" type="button" :data-exp-range="key"
          class="btn btn-sm" :class="f.expenseQuickRange === key ? 'btn-primary' : 'btn-secondary'"
          :aria-pressed="f.expenseQuickRange === key" @click="dateRange(key, key === 'today' ? today : '')">
          {{ label }}{{ key === "month" ? " (" + meta.monthly + ")" : "" }}
        </button>
      </div>
    </div>
    <div class="filter-group journal-search">
      <button v-if="f.expenseCategoryFilter" type="button" class="btn btn-primary btn-sm" id="btn-clear-exp-cat"
        :title="msg('entry.clearCategoryFilter')" @click="update({ expenseCategoryFilter: '' })">
        {{ msg("entry.category") }} {{ EXPENSE_CATEGORY_LABELS[f.expenseCategoryFilter as keyof typeof EXPENSE_CATEGORY_LABELS] || f.expenseCategoryFilter }} ×
      </button>
      <input v-model="search" type="search" id="expense-search-input" data-search-input class="input input-sm"
        :aria-label="msg('entry.searchNotesCategoriesOrAccounts')" :placeholder="msg('entry.noteCategoryOrAccount')" autocomplete="off">
      <input type="date" id="expense-date-picker" class="input input-sm num date-input-mobile" :aria-label="msg('wool.filterByDate')"
        :data-empty="f.expenseQuickRange !== 'date'" :value="f.expenseQuickRange === 'date' ? f.expenseFilterDate : ''"
        @change="dateRange(($event.target as HTMLInputElement).value ? 'date' : 'month', ($event.target as HTMLInputElement).value)">
    </div>
  </div>
  <div ref="list" :aria-busy="loading" class="journal-list" role="region" tabindex="-1" aria-labelledby="journal-heading">
    <p class="journal-result" role="status">{{ loading ? msg("entry.searching") : meta.total ? msg("entry.range", {total:meta.total,start:meta.startIdx+1,end:meta.endIdx}) : msg("entry.noMatchesTryADifferent") }}
      <span v-if="!loading && meta.total && f.transactionFilter !== 'reversed'"> {{ msg("entry.net") }} {{ formatMoney(meta.net,{masked,showSign:true}) }}</span></p>
    <article v-for="row in meta.items" :key="row.transaction_id || 'old-' + row.id" class="journal-line">
      <div class="journal-info">
        <strong>{{ masked ? row.label : row.note || row.label }}</strong>
        <small>{{ row.expense_date }} · {{ row.label }}{{ row.is_large ? ` ${msg("entry.large")}` : "" }} · {{ row.source }}
          {{ row.reversed_on ? " · " + row.reversed_on + ` ${msg("investments.undo")}` : "" }}</small>
      </div>
      <b class="num" :class="row.reversed_on ? 'journal-reversed' : direction(row) > 0 ? 'text-gain' : direction(row) < 0 ? 'text-loss' : ''">{{ amount(row) }}</b>
      <div class="journal-actions">
        <button v-if="row.transaction_id && row.kind === 'expense' && !row.reversed_on && row.amount_cents > row.refunded_cents"
          class="text-action" type="button" :data-refund="row.transaction_id" @click="act('refund', row)">{{ msg("cash.refund") }}</button>
        <span v-if="row.reversed_on" class="text-muted">{{ msg("bills.reversed") }}</span>
        <button v-else-if="row.bill_payment_id" class="text-action" type="button" data-cash-bill @click="act('bill', row)">{{ msg("entry.billPayments") }}</button>
        <button v-else-if="row.batch" class="text-action" type="button" data-cash-batch @click="act('batch', row)">{{ msg("entry.importHistory") }}</button>
        <button v-else-if="row.transaction_id" class="text-action" type="button" :data-reverse-cash="row.transaction_id" @click="act('reverse', row)">{{ msg("investments.undo") }}</button>
        <template v-else>
          <button type="button" class="btn btn-ghost btn-sm" :data-edit-exp="row.id" :aria-label="msg('entry.editExpense')" @click="act('edit', row)" v-html="icons.edit"></button>
          <button type="button" class="btn btn-danger-ghost btn-sm" :data-del-exp="row.id" :aria-label="msg('entry.deleteExpense')" @click="act('delete', row)" v-html="icons.trash"></button>
        </template>
      </div>
    </article>
  </div>
  <nav v-if="meta.totalPages > 1" class="pagination-bar" :aria-label="msg('entry.transactionPages')">
    <div class="pagination-actions">
      <button class="btn btn-secondary btn-sm" id="btn-exp-prev" :disabled="meta.page === 1" @click="page(meta.page - 1)">{{ msg("pagination.prev") }}</button>
      <span class="pagination-indicator num">{{ msg("entry.pageRange", {page:meta.page,total:meta.totalPages}) }}</span>
      <button class="btn btn-secondary btn-sm" id="btn-exp-next" :disabled="meta.page >= meta.totalPages" @click="page(meta.page + 1)">{{ msg("pagination.next") }}</button>
    </div>
  </nav>
</template>
