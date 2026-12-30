<script setup lang="ts">
import { computed, nextTick, ref } from "vue";

const props = defineProps<{ masked: boolean }>();
const model = defineModel<string>({ required: true });
const focused = ref(false);
const displayed = computed({
  get: () => props.masked && !focused.value && model.value ? "••••••" : model.value,
  set: value => { model.value = value; },
});
async function reveal(e: FocusEvent) {
  focused.value = true;
  const input = e.target as HTMLInputElement;
  if (props.masked && model.value) {
    await nextTick();
    input.select();
  }
}
</script>

<template>
  <input v-model="displayed" autocomplete="off" @focus="reveal" @blur="focused = false">
</template>
