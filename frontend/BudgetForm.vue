<script setup lang="ts">
import { ref } from "vue";
import { centsToInputYuan } from "../public/js/format.js";
import { amountError, ledgerCents } from "../public/js/ledger.js";
import { icons } from "../public/js/icons.js";
import type { FormProps } from "./model";
import { useForm } from "./form";
import PrivateField from "./PrivateField.vue";

const props = defineProps<FormProps & { month: string; cents: number }>();
const amount = ref(centsToInputYuan(props.cents));
const { form, issue, warn, busy, run, invalid } = useForm();
function save() {
  if (ledgerCents(amount.value, true) === null) return warn(amountError(true), "monthly_budget_yuan");
  return run(() => props.commit({ url: "/api/settings", method: "PATCH",
    body: { budget_month: props.month, monthly_budget_yuan: amount.value.trim() }, message: "月度预算已更新" }));
}
</script>

<template>
  <div class="modal-backdrop" id="modal-bg">
    <section class="modal-panel plan-sheet">
      <div class="modal-header">
        <h3 class="modal-title">{{ month }} 消费预算</h3>
        <button class="tool" type="button" id="modal-close" aria-label="关闭对话框" v-html="icons.close"></button>
      </div>
      <form :ref="el => form = el as HTMLFormElement" id="budget-form" class="plan-form" novalidate :aria-busy="busy" @submit.prevent="save">
        <div class="form-field">
          <label for="budget-input" class="form-label">当月预算金额（元）</label>
          <PrivateField v-model="amount" :masked="masked" class="input num" id="budget-input" name="monthly_budget_yuan"
            required inputmode="decimal" placeholder="如 4000" :readonly="busy" aria-describedby="budget-hint"
            v-bind="invalid('monthly_budget_yuan')" @input="issue = undefined" />
          <span id="budget-hint" class="form-hint">只调整这个月。填 0 关闭当月预算提醒，其他月份保持不变。</span>
        </div>
        <div id="modal-err" class="plan-error" role="alert" tabindex="-1">{{ issue?.message }}</div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="busy">{{ busy ? "正在保存…" : "保存预算" }}</button>
        </div>
      </form>
    </section>
  </div>
</template>
