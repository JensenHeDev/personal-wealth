<script setup lang="ts">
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
const labels = { expense: "支出", income: "收入", transfer: "转账", repayment: "还款" };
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
  .filter(m => m.keyword).map(m => "「" + m.keyword + "」→" + (m.category ? EXPENSE_CATEGORY_LABELS[m.category] : "不可用")).join("、"));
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
  ? " · 溢缴 " + money(c.surplus_cents) : " · 欠款 " + money(c.current_debt_cents));
const heading = computed(() => existing ? "编辑消费记录" : assist.value ? "智能记账" : !managing.value ? "记一笔"
  : selected.value ? "编辑常用模板" : "保存为常用模板");
const submitLabel = computed(() => assist.value ? "核对入账" : managing.value ? "只存模板" : d.kind === "income" ? "确认已到账" : "保存" + labels[d.kind]);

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
    feedback.value = "已记住整条备注，可在上方撤销。";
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
  if (existing) return "这笔消费仅用于统计，不改变余额。";
  const { fund, card, pair, dest, bill, bills } = a.value;
  if (past.value) return pair ? "转账和还款请使用今天的日期。" : "往日补记只参与统计，不改变当前余额。";
  const income = d.kind === "income";
  const cents = ledgerCents(d.amount) ?? 0;
  const balance = fund ? fund.balance_cents + (income ? cents : -cents) : 0;
  const after = card ? card.current_debt_cents - card.surplus_cents + (repay.value ? -cents : cents) : 0;
  const credit = after < 0 ? "溢缴 " + money(-after) : "欠款 " + money(after);
  const cash = fund && cents ? "余额 " + money(balance) : "";
  if (pair && (!fund || (!dest && !card))) return "请先在「资金与负债」为双方开启流水，再选择两个账户。";
  if (balance < 0) return "转出账户余额不足，请核对金额或更换账户。";
  if (repay.value && card) {
    if (bills.length && !d.plan) return "请选择对应账单或单独还款。";
    if (cents > card.current_debt_cents) return "还款不能超过当前欠款 " + money(card.current_debt_cents);
    if (bill && cents > bill.remaining_cents) return "本期账单待还 " + money(bill.remaining_cents);
    return (bill ? "同时更新本期已还。" : "单独还款不改变已登记的账单。") + "不计消费。" + cash + " · " + credit;
  }
  if (dest) return "转账不计收支。" + (cents ? "转出后" + cash + " · 转入后余额 " + money(dest.balance_cents + cents) : "");
  if (card) return "信用消费计入预算。" + credit;
  if (!fund) return "仅计入" + (income ? "收入" : "消费和预算") + "，余额不变。" +
    (hasAccounts.value ? "" : "可在「资金与负债」为账户开启流水。");
  return (income ? "到账后增加余额，不计入消费。" : "扣款并计入消费和预算。") + cash;
});

async function pick(t: Preset) {
  selected.value = t;
  issue.value = undefined;
  Object.assign(d, { kind: t.kind, title: t.title, note: t.note, amount: centsToInputYuan(t.amount_cents),
    category: t.category, large: !!t.is_large, source: t.credit_id ? "c:" + t.credit_id : String(t.fund_id ?? "") });
  if (d.source && (past.value || (!a.value.fund && !a.value.card))) {
    d.source = "";
    return warn("当前日期或账户不支持联动，已切换为仅统计");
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
    body: { template_id: t.template_id, revision: t.revision }, message: "已删除模板" }));
}
async function recheck() {
  const previousBill = a.value.bill;
  await run(async () => {
    const fresh = await props.reload();
    if (!fresh) throw Error("未能刷新账本，请稍后重试");
    db.value = fresh;
    if (previousBill && !a.value.bill) d.target = "";
    if (d.target && !a.value.dest && !a.value.card) d.target = "";
    if (d.source && !a.value.fund && !(d.kind === "expense" && a.value.card)) {
      if (!assist.value) d.source = "";
      await warn("原账户不可用，请重新选择余额处理方式。");
    } else await warn("余额已刷新，请核对账户和金额后再次保存。");
    conflict.value = false;
  });
}
function save(draftOnly = false) {
  if (busy.value) return;
  let fields = d;
  if (assist.value) {
    if (panel.value?.pending) return warn("请先重新识别或清空原句，当前表单未提交", "sentence");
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
      const source = a.value.fund?.name || (a.value.card && props.cardName(a.value.card)) || "仅统计";
      const detail = props.masked ? "金额、账户和备注已隐藏" :
        ["¥" + fields.amount.trim(), source, fields.note.trim()].filter(Boolean).join(" · ");
      const kind = d.kind === "expense" && fields.category ? "支出 · " + EXPENSE_CATEGORY_LABELS[fields.category] : "收入";
      const summary = [d.date, kind, detail, d.large && d.kind === "expense" ? "大额支出" : "", preview.value,
        "入账后可在收支明细撤销。"].filter(Boolean).join(" · ");
      const decision = await props.confirmEntry(summary);
      if (decision === "draft") return props.saveDraft(command);
      if (decision !== "post") return;
      command.message += "，可在收支明细撤销";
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
        <button class="tool" type="button" id="modal-close" aria-label="关闭对话框" v-html="icons.close"></button>
      </div>
      <form :ref="el => form = el as HTMLFormElement" id="expense-form" class="plan-form" novalidate :aria-busy="busy"
            @submit.prevent="save()" @input="issue = undefined">
        <fieldset class="entry-fields" :disabled="busy">
          <template v-if="!existing">
            <button v-if="!managing && !a.pair" type="button" class="assist-toggle" id="toggle-assist"
              :aria-expanded="!!assist" @click="toggleAssist">
              <strong>{{ assist ? "返回手填" : "智能记账" }}</strong>
              <span>{{ assist ? "恢复打开前的表单" : "本机识别与分类建议" }}</span>
            </button>
            <EntryAssistant v-if="assist" ref="panel" tabindex="-1" :book="assist.book" :prefs="assist.prefs"
              :masked="masked" :today="db.today" @update="updatePrefs" @apply="applyParsed" />
            <div v-if="presets.length && !managing && !assist" id="template-picks" role="group" aria-label="常用模板">
              <button v-for="t in presets" :key="t.template_id" :data-template="t.template_id" type="button"
                :aria-pressed="selected?.template_id === t.template_id" @click="pick(t)">
                {{ t.kind === "income" ? "收入 · " : "" }}{{ t.title }}
              </button>
            </div>
            <div v-if="managing" id="template-editor">
              <div class="form-field">
                <label class="form-label" for="template-name">模板名称</label>
                <input v-model="d.title" id="template-name" name="template_name" class="input" required maxlength="24"
                  placeholder="如工作午餐" v-bind="invalid('template_name')">
              </div>
              <p>仅保存收支、金额、账户及备注。每次使用时选择日期并确认记账。</p>
              <button v-if="selected" type="button" class="btn btn-danger-ghost" id="delete-template" @click="remove">删除模板</button>
            </div>
            <div class="cash-kind" :class="{ 'two-kinds': managing || assist }" role="radiogroup" aria-label="收支类型">
              <label v-for="(label, key) in labels" :key="key" :hidden="!!(managing || assist) && (key === 'transfer' || key === 'repayment')">
                <input v-model="d.kind" type="radio" name="kind" :value="key" :disabled="!!(managing || assist) && (key === 'transfer' || key === 'repayment')">
                <span>{{ label }}</span>
              </label>
            </div>
          </template>
          <div class="plan-fields">
            <div class="form-field">
              <label for="expense-amount-input" class="form-label">金额（元）</label>
              <PrivateField v-model="d.amount" :masked="masked" class="input num" inputmode="decimal" id="expense-amount-input"
                name="amount_yuan" required placeholder="0.00" v-bind="invalid('amount_yuan')" />
            </div>
            <div v-if="!managing" class="form-field">
              <label for="expense-date" class="form-label">日期</label>
              <input v-model="d.date" id="expense-date" class="input" type="date" name="expense_date" required
                :max="existing ? undefined : db.today" v-bind="invalid('expense_date')">
            </div>
          </div>
          <template v-if="!existing">
            <div class="form-field">
              <label class="form-label" id="source-label" for="source-account">{{ a.pair ? "转出账户" : "余额处理" }}</label>
              <select v-model="d.source" class="select" id="source-account" name="fund_id" :required="a.pair"
                :disabled="!a.pair && (past || !hasAccounts) && !accountIssue" aria-describedby="cash-preview" v-bind="invalid('fund_id')">
                <option value="">{{ a.pair ? "请选择转出账户" : "仅统计 · 不改余额" }}</option>
                <option v-for="f in a.funds" :key="f.id" :value="String(f.id)" :disabled="!!assist && past">{{ fundLabel(f) }}</option>
                <template v-if="d.kind === 'expense' && !(assist && past)">
                  <option v-for="c in a.cards" :key="'c:' + c.id" :value="'c:' + c.id">{{ cardLabel(c) }}</option>
                </template>
              </select>
            </div>
            <div v-if="a.pair" id="target-field" class="form-field">
              <label class="form-label" id="target-label" for="target-account">{{ repay ? "还款账户" : "转入账户" }}</label>
              <select v-model="d.target" id="target-account" name="target" class="select" required v-bind="invalid('target')">
                <option value="">{{ repay ? "请选择信用账户" : "请选择转入账户" }}</option>
                <template v-if="repay">
                  <option v-for="c in a.cards" :key="c.id" :value="'c:' + c.id">{{ cardLabel(c) }}</option>
                </template>
                <template v-else>
                  <option v-for="f in a.funds.filter(f => f !== a.fund)" :key="f.id" :value="String(f.id)">{{ fundLabel(f) }}</option>
                </template>
              </select>
            </div>
            <div v-if="a.bills.length" id="bill-field" class="form-field">
              <label class="form-label" for="entry-plan">关联信用账单</label>
              <select v-model="d.plan" id="entry-plan" name="plan_id" class="select" required v-bind="invalid('plan_id')">
                <option value="">请选择对应账单或单独还款</option>
                <option v-for="p in a.bills" :key="p.plan_id" :value="p.plan_id">
                  {{ p.due_date }} · {{ p.title }} · 待还 {{ money(p.remaining_cents) }}
                </option>
                <option value="none">单独还款 · 不改账单进度</option>
              </select>
            </div>
          </template>
          <div class="plan-fields">
            <div v-if="d.kind === 'expense'" class="form-field">
              <label class="form-label" for="entry-category">消费分类</label>
              <select v-model="d.category" id="entry-category" class="select" name="category" v-bind="invalid('category')">
                <option v-if="assist" value="">{{ suggested ? "建议 · " + EXPENSE_CATEGORY_LABELS[suggested] : "请手选分类" }}</option>
                <option v-for="(label, key) in EXPENSE_CATEGORY_LABELS" :key="key" :value="key">{{ label }}</option>
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="entry-note">备注（选填）</label>
              <PrivateField v-model="d.note" :masked="masked" class="input" id="entry-note" name="note" :disabled="!!a.bill"
                :placeholder="a.bill ? '使用账单名称' : d.kind === 'income' ? '如工资' : a.pair ? '选填' : '如午餐'" />
            </div>
          </div>
          <div v-if="assist && suggestion" class="assist-reason" aria-live="polite">
            <p><strong>{{ suggested && d.kind === "expense" ? "建议" + EXPENSE_CATEGORY_LABELS[suggested] + "。" : "" }}</strong>{{ suggestion.reason }}{{ matches }}</p>
            <template v-if="d.kind === 'expense' && d.category">
              <p>本次手选{{ EXPENSE_CATEGORY_LABELS[d.category] }}，优先于建议。</p>
              <button v-if="d.note.trim() && !assist.prefs.unavailable" type="button" class="text-action"
                id="assist-remember" :disabled="!review?.canConfirm || panel?.pending" @click="remember">在本机记住整条备注的分类</button>
              <p v-if="feedback">{{ feedback }}</p>
            </template>
          </div>
          <label v-if="d.kind === 'expense'" class="cash-large">
            <input type="checkbox" name="is_large" v-model="d.large">大额或偶发支出，不计入日常日均
          </label>
          <p v-if="!managing" class="plan-help" id="cash-preview" aria-live="polite">{{ preview }}</p>
        </fieldset>
        <div v-if="!existing && !managing" class="draft-choice">
          <small data-sync-note>草稿只存本机，需手动确认入账。</small>
          <button class="btn btn-secondary" id="save-entry-draft" type="button" :disabled="busy" @click="save(true)">存为草稿</button>
        </div>
        <div id="modal-err" class="plan-error" role="alert" tabindex="-1">{{ issue?.message }}</div>
        <button v-if="conflict && !managing && !existing" id="recheck-fund" class="btn btn-secondary" type="button"
          :disabled="busy" @click="recheck">重新核对余额</button>
        <div class="modal-footer">
          <button v-if="!existing && !a.pair && !assist" type="button" id="toggle-template" class="text-action"
            :disabled="busy" :aria-expanded="managing" @click="toggleEditor">
            {{ managing ? "返回记账" : selected ? "编辑模板" : "存为模板" }}
          </button>
          <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="busy">{{ busy ? "正在处理…" : submitLabel }}</button>
        </div>
      </form>
    </section>
  </div>
</template>
