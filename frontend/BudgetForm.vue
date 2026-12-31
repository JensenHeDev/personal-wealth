<script setup lang="ts">
import { t as msg } from "../public/js/i18n.js";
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
    body: { budget_month: props.month, monthly_budget_yuan: amount.value.trim() }, message: msg("entry.monthlyBudgetUpdated") }));
}
</script>

<template>
  <div class="modal-backdrop" id="modal-bg">
    <section class="modal-panel plan-sheet">
      <div class="modal-header">
        <h3 class="modal-title">{{ month }} {{ msg("entry.spendingBudget") }}</h3>
        <button class="tool" type="button" id="modal-close" :aria-label="msg('dialog.close')" v-html="icons.close"></button>
      </div>
      <form :ref="el => form = el as HTMLFormElement" id="budget-form" class="plan-form" novalidate :aria-busy="busy" @submit.prevent="save">
        <div class="form-field">
          <label for="budget-input" class="form-label">{{ msg("entry.monthlyBudgetCny") }}</label>
          <PrivateField v-model="amount" :masked="masked" class="input num" id="budget-input" name="monthly_budget_yuan"
            required inputmode="decimal" :placeholder="msg('settings.example')" :readonly="busy" aria-describedby="budget-hint"
            v-bind="invalid('monthly_budget_yuan')" @input="issue = undefined" />
          <span id="budget-hint" class="form-hint">{{ msg("entry.appliesToThisMonthOnly") }}</span>
        </div>
        <div id="modal-err" class="plan-error" role="alert" tabindex="-1">{{ issue?.message }}</div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="modal-cancel">{{ msg("dialog.cancel") }}</button>
          <button type="submit" class="btn btn-primary" :disabled="busy">{{ busy ? msg("dialog.saving") : msg("settings.saveBudget") }}</button>
        </div>
      </form>
    </section>
  </div>
</template>
