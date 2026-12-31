<script setup lang="ts">
import { t as msg } from "../public/js/i18n.js";
import { computed, ref, shallowRef, onMounted } from "vue";
import { EXPENSE_CATEGORY_LABELS as categories } from "../public/js/format.js";
import type { Assistant, Category, Draft, Preferences } from "./model";
import PrivateField from "./PrivateField.vue";

const props = defineProps<{ book: Assistant; prefs: Preferences; today: string; masked: boolean }>();
const emit = defineEmits<{
  apply: [fields: Partial<Draft>];
  update: [next: Preferences];
}>();
const parser = shallowRef<Awaited<ReturnType<Assistant["connect"]>>>();
const text = ref(""), error = ref(""), parsed = ref("");
const keyword = ref(""), category = ref<Category>("dining"), status = ref("");
const pending = computed(() => !!text.value.trim() && (text.value !== parsed.value || !!error.value));
onMounted(async () => { parser.value = await props.book.connect(); });

function fill() {
  if (!parser.value) return;
  try {
    const result = parser.value(text.value, props.today);
    error.value = result.error;
    if (!result.fields) return;
    parsed.value = text.value;
    emit("apply", result.fields);
  } catch { error.value = msg("entry.ledgerChangedReopenTheForm"); }
}
function edit(action: () => Preferences, message: string) {
  try {
    emit("update", action());
    status.value = message;
  } catch (e) {
    status.value = (e as Error).message;
  }
}
function add() {
  edit(() => {
    const next = props.book.add(keyword.value, category.value);
    keyword.value = "";
    return next;
  }, msg("entry.keywordSaved"));
}
defineExpose({ pending });
</script>

<template>
  <section class="entry-assist" :aria-label="msg('entry.onDeviceSmartEntry')">
    <template v-if="parser">
      <label class="form-label" for="entry-sentence">{{ msg("entry.describeOneTransaction") }}</label>
      <div class="assist-line">
        <PrivateField v-model="text" :masked="masked" class="input" id="entry-sentence" name="sentence"
          :placeholder="msg('entry.eGSpent3560')" :spellcheck="false" aria-describedby="parse-status"
          :aria-invalid="!!error" @input="error = ''" @keydown.enter.prevent="!$event.isComposing && fill()" />
        <button type="button" class="btn btn-secondary" id="parse-entry" @click="fill">{{ msg("entry.fillForm") }}</button>
      </div>
      <p id="parse-status" role="status" :class="{ 'text-loss': error }">
        {{ error || (pending ? msg("entry.sentenceNotAppliedTryAgain") : parsed && text
          ? msg("entry.reviewOrEditTheForm")
          : msg("entry.oneTransactionIsParsedOn")) }}
      </p>
    </template>
    <p v-else role="status">{{ parser === null ? msg("entry.theLocalParserIsUnavailable") : msg("entry.loadingOnDeviceParser") }}</p>
    <p v-if="prefs.unavailable" role="alert">{{ msg("entry.couldNotReadLocalRules") }}</p>
    <details v-else>
      <summary>{{ msg("entry.categoryRulesAndCorrections") }} {{ prefs.rows.length }} {{ msg("review.entries") }}</summary>
      <p>{{ msg("entry.rulesStayInThisBrowser") }}</p>
      <div class="assist-keyword">
        <PrivateField v-model="keyword" :masked="masked" class="input" id="assist-keyword" :aria-label="msg('entry.noteKeyword')"
          :spellcheck="false" :placeholder="msg('entry.noteKeyword')" @keydown.enter.prevent="!$event.isComposing && add()" />
        <select v-model="category" class="select" :aria-label="msg('entry.ruleCategory')" id="assist-category">
          <option v-for="(label, key) in categories" :key="key" :value="key">{{ label }}</option>
        </select>
        <button type="button" class="btn btn-secondary" id="assist-add" @click="add">{{ msg("entry.saveRule") }}</button>
      </div>
      <p role="status">{{ status }}</p>
      <ul class="assist-list" :aria-label="msg('entry.savedLocalRules')">
        <li v-for="(row, i) in prefs.rows" :key="row.type + row.text">
          <span>{{ row.type === "note" ? msg("entry.exact") : msg("entry.contains") }}「{{ masked ? "••••" : row.text }}」 · {{ categories[row.category] }}</span>
          <button type="button" class="text-action" :aria-pressed="row.enabled"
            @click="edit(() => book.change(i, 'toggle'), row.enabled ? msg('entry.disabled') : msg('entry.enabled'))">{{ row.enabled ? msg("entry.disable") : msg("entry.enable") }}</button>
          <button type="button" class="text-action text-loss" @click="edit(() => book.change(i, 'delete'), msg('archive.deleted'))">{{ msg("accounts.delete") }}</button>
        </li>
      </ul>
    </details>
    <button v-if="prefs.canUndo" type="button" class="text-action" id="assist-undo"
      @click="edit(() => book.undo(), msg('entry.lastChangeUndone'))">{{ msg("entry.undoLastRuleOrCorrection") }}</button>
  </section>
</template>
