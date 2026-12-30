import { createApp } from "vue";
import EntryForm from "./EntryForm.vue";
import BudgetForm from "./BudgetForm.vue";
import JournalList from "./JournalList.vue";

// Keep native view/modal lifetimes in charge. There is no second router or
// application-wide Vue store, and no Vue proxy wraps the dashboard payload.
export function mountEntry(root: HTMLElement, props: InstanceType<typeof EntryForm>["$props"]) {
  const app = createApp(EntryForm, { ...props });
  app.mount(root);
  return () => app.unmount();
}
export function mountBudget(root: HTMLElement, props: InstanceType<typeof BudgetForm>["$props"]) {
  const app = createApp(BudgetForm, { ...props });
  app.mount(root);
  return () => app.unmount();
}
export function mountJournal(root: HTMLElement, props: InstanceType<typeof JournalList>["$props"]) {
  const app = createApp(JournalList, { ...props });
  app.mount(root);
  return () => app.unmount();
}

export { entryCommand } from "./model";
export { filterJournal, direction } from "./journal";
