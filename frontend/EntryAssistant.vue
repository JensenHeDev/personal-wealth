<script setup lang="ts">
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
  } catch { error.value = "账本已切换，请重新打开"; }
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
  }, "已保存关键词");
}
defineExpose({ pending });
</script>

<template>
  <section class="entry-assist" aria-label="本机智能记账">
    <template v-if="parser">
      <label class="form-label" for="entry-sentence">用一句话记收支</label>
      <div class="assist-line">
        <PrivateField v-model="text" :masked="masked" class="input" id="entry-sentence" name="sentence"
          placeholder="如昨天午餐花了三十五块六" :spellcheck="false" aria-describedby="parse-status"
          :aria-invalid="!!error" @input="error = ''" @keydown.enter.prevent="!$event.isComposing && fill()" />
        <button type="button" class="btn btn-secondary" id="parse-entry" @click="fill">填入表单</button>
      </div>
      <p id="parse-status" role="status" :class="{ 'text-loss': error }">
        {{ error || (pending ? "原句未填入。请重新识别或清空原句后手填。" : parsed && text
          ? "已填入，请在下方核对或修改。重新填入会重置账户和分类。"
          : "仅在本机识别一笔。填入会替换下方内容，默认仅统计。") }}
      </p>
    </template>
    <p v-else role="status">{{ parser === null ? "本机未加载中文解析器，请手填收支。填写备注后可查看分类建议。" : "正在加载本机解析器…" }}</p>
    <p v-if="prefs.unavailable" role="alert">无法读取本机规则，请手选分类。原有规则未改动。</p>
    <details v-else>
      <summary>分类规则与纠错 · {{ prefs.rows.length }} 条</summary>
      <p>仅存此浏览器的当前账本，退出后保留。相同关键词会覆盖。整条备注纠错优先，手选仅影响本次。</p>
      <div class="assist-keyword">
        <PrivateField v-model="keyword" :masked="masked" class="input" id="assist-keyword" aria-label="备注关键词"
          :spellcheck="false" placeholder="备注关键词" @keydown.enter.prevent="!$event.isComposing && add()" />
        <select v-model="category" class="select" aria-label="规则分类" id="assist-category">
          <option v-for="(label, key) in categories" :key="key" :value="key">{{ label }}</option>
        </select>
        <button type="button" class="btn btn-secondary" id="assist-add" @click="add">保存规则</button>
      </div>
      <p role="status">{{ status }}</p>
      <ul class="assist-list" aria-label="已保存的本机规则">
        <li v-for="(row, i) in prefs.rows" :key="row.type + row.text">
          <span>{{ row.type === "note" ? "整条" : "包含" }}「{{ masked ? "••••" : row.text }}」 · {{ categories[row.category] }}</span>
          <button type="button" class="text-action" :aria-pressed="row.enabled"
            @click="edit(() => book.change(i, 'toggle'), row.enabled ? '已停用' : '已启用')">{{ row.enabled ? "停用" : "启用" }}</button>
          <button type="button" class="text-action text-loss" @click="edit(() => book.change(i, 'delete'), '已删除')">删除</button>
        </li>
      </ul>
    </details>
    <button v-if="prefs.canUndo" type="button" class="text-action" id="assist-undo"
      @click="edit(() => book.undo(), '已撤销上次更改')">撤销上次规则或纠错</button>
  </section>
</template>
