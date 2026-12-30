<script setup lang="ts">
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
const types = { all: "全部收支", expense: "支出", income: "收入", refund: "退款", transfer: "转账",
  repayment: "还款", adjustment: "余额调整", reversed: "已撤销" };
const ranges = { month: "当月", today: "今天", "7d": "近 7 天", "14d": "近 14 天" };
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
      <h2 class="card-title" id="journal-heading">收支明细</h2>
      <p class="card-subtitle">转账和还款不计收支。退款按退回日冲减消费。</p>
    </div>
    <button type="button" class="btn btn-primary btn-sm" id="btn-add-expense" @click="add()">
      <span aria-hidden="true" v-html="icons.plus"></span>记一笔
    </button>
  </div>
  <div class="filter-toolbar">
    <div class="filter-group journal-period">
      <select class="select journal-filter" id="transaction-filter" aria-label="筛选收支类型"
        :value="f.transactionFilter" @change="update({ transactionFilter: ($event.target as HTMLSelectElement).value, expenseCategoryFilter: '' })">
        <option v-for="(label, key) in types" :key="key" :value="key">{{ label }}</option>
      </select>
      <input type="month" id="expense-month-picker" class="input input-sm num" aria-label="切换统计月份"
        :value="f.expenseFilterMonth || today.slice(0, 7)" @change="changeMonth">
      <div class="journal-ranges" role="group" aria-label="明细日期范围">
        <button v-for="(label, key) in ranges" :key="key" type="button" :data-exp-range="key"
          class="btn btn-sm" :class="f.expenseQuickRange === key ? 'btn-primary' : 'btn-secondary'"
          :aria-pressed="f.expenseQuickRange === key" @click="dateRange(key, key === 'today' ? today : '')">
          {{ label }}{{ key === "month" ? " (" + meta.monthly + ")" : "" }}
        </button>
      </div>
    </div>
    <div class="filter-group journal-search">
      <button v-if="f.expenseCategoryFilter" type="button" class="btn btn-primary btn-sm" id="btn-clear-exp-cat"
        title="取消分类筛选" @click="update({ expenseCategoryFilter: '' })">
        分类 {{ EXPENSE_CATEGORY_LABELS[f.expenseCategoryFilter as keyof typeof EXPENSE_CATEGORY_LABELS] || f.expenseCategoryFilter }} ×
      </button>
      <input v-model="search" type="search" id="expense-search-input" data-search-input class="input input-sm"
        aria-label="搜索备注、分类或账户" placeholder="搜备注、分类或账户" autocomplete="off">
      <input type="date" id="expense-date-picker" class="input input-sm num date-input-mobile" aria-label="按具体某天筛选"
        :data-empty="f.expenseQuickRange !== 'date'" :value="f.expenseQuickRange === 'date' ? f.expenseFilterDate : ''"
        @change="dateRange(($event.target as HTMLInputElement).value ? 'date' : 'month', ($event.target as HTMLInputElement).value)">
    </div>
  </div>
  <div ref="list" :aria-busy="loading" class="journal-list" role="region" tabindex="-1" aria-labelledby="journal-heading">
    <p class="journal-result" role="status">{{ loading ? "查询中…" : meta.total ? '共 ' + meta.total + ' 笔，显示第 ' + (meta.startIdx + 1) + '–' + meta.endIdx + ' 笔' : '暂无匹配记录，可调整日期或筛选条件' }}
      <span v-if="!loading && meta.total && f.transactionFilter !== 'reversed'"> · 收支净额 {{ formatMoney(meta.net,{masked,showSign:true}) }}</span></p>
    <article v-for="row in meta.items" :key="row.transaction_id || 'old-' + row.id" class="journal-line">
      <div class="journal-info">
        <strong>{{ masked ? row.label : row.note || row.label }}</strong>
        <small>{{ row.expense_date }} · {{ row.label }}{{ row.is_large ? " · 大额" : "" }} · {{ row.source }}
          {{ row.reversed_on ? " · " + row.reversed_on + " 撤销" : "" }}</small>
      </div>
      <b class="num" :class="row.reversed_on ? 'journal-reversed' : direction(row) > 0 ? 'text-gain' : direction(row) < 0 ? 'text-loss' : ''">{{ amount(row) }}</b>
      <div class="journal-actions">
        <button v-if="row.transaction_id && row.kind === 'expense' && !row.reversed_on && row.amount_cents > row.refunded_cents"
          class="text-action" type="button" :data-refund="row.transaction_id" @click="act('refund', row)">退款</button>
        <span v-if="row.reversed_on" class="text-muted">已撤销</span>
        <button v-else-if="row.bill_payment_id" class="text-action" type="button" data-cash-bill @click="act('bill', row)">账单收付</button>
        <button v-else-if="row.batch" class="text-action" type="button" data-cash-batch @click="act('batch', row)">导入历史</button>
        <button v-else-if="row.transaction_id" class="text-action" type="button" :data-reverse-cash="row.transaction_id" @click="act('reverse', row)">撤销</button>
        <template v-else>
          <button type="button" class="btn btn-ghost btn-sm" :data-edit-exp="row.id" aria-label="编辑消费" @click="act('edit', row)" v-html="icons.edit"></button>
          <button type="button" class="btn btn-danger-ghost btn-sm" :data-del-exp="row.id" aria-label="删除消费" @click="act('delete', row)" v-html="icons.trash"></button>
        </template>
      </div>
    </article>
  </div>
  <nav v-if="meta.totalPages > 1" class="pagination-bar" aria-label="收支明细分页">
    <div class="pagination-actions">
      <button class="btn btn-secondary btn-sm" id="btn-exp-prev" :disabled="meta.page === 1" @click="page(meta.page - 1)">上一页</button>
      <span class="pagination-indicator num">第 {{ meta.page }} / {{ meta.totalPages }} 页</span>
      <button class="btn btn-secondary btn-sm" id="btn-exp-next" :disabled="meta.page >= meta.totalPages" @click="page(meta.page + 1)">下一页</button>
    </div>
  </nav>
</template>
