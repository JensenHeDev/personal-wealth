import { t as msg } from "../public/js/i18n.js";
import { nextTick, ref } from "vue";
import type { Issue } from "./model";

export function useForm() {
  const form = ref<HTMLFormElement>();
  const busy = ref(false);
  const issue = ref<Issue>();
  const conflict = ref(false);
  async function warn(message: string, field = "") {
    issue.value = { message, field };
    await nextTick();
    const el = field && form.value?.elements.namedItem(field);
    const target = el instanceof HTMLElement && !el.matches(":disabled") ? el : form.value?.querySelector<HTMLElement>('[role="alert"]');
    target?.focus();
  }
  function invalid(name: string) {
    return issue.value?.field === name ? { "aria-invalid": true, "aria-describedby": "modal-err" } : {};
  }
  async function run(action: () => Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    issue.value = undefined;
    try { await action(); }
    catch (error) {
      conflict.value = (error as { status?: number }).status === 409;
      await warn(error instanceof Error ? error.message : msg("entry.saveFailedTryAgainLater"));
    } finally { busy.value = false; }
  }
  return { form, busy, issue, conflict, warn, invalid, run };
}
