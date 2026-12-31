import { t } from "../i18n.js";
import { accountName } from "./bills.js";
import { templateActions } from "./templates.js";
import { mountBudget, mountEntry } from "../components/ledger.js";
import { journalDefaults } from "../ledger.js";
import { apiFetch, newBusinessId } from "../api.js";
import { ledgerSession, renderSync, submitEntry } from "../sync.js";
import { createEntryAssistant } from "../entry-assistant.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, closeModal, confirmDialog, modalRoot, showToast } from "../ui.js";

// Keep transport, user scope and navigation in the native shell. A Vue island
// owns only the current draft and is disposed when the modal is replaced.
function openLedgerForm(mount, props, focus) {
  const userId = state.dashboard.user.id;
  const session = ledgerSession();
  let snapshot = props.dashboard;
  const host = document.createElement("div");
  modalRoot.replaceChildren(host);
  const checkOwner = () => {
    if (!host.isConnected || userId !== state.dashboard?.user.id || session !== ledgerSession())
      throw Error(t("entry.ledgerChangedReopenTheForm"));
  };
  const dispose = mount(host, {
    ...props, masked: state.masked,
    async reload() {
      if (!await appActions.refreshDashboard()) return null;
      checkOwner();
      snapshot = state.dashboard;
      return snapshot;
    },
    async saveDraft({url,body}) {
      checkOwner();
      const message = await submitEntry(url,body,snapshot,true);
      checkOwner();
      closeModal(true);
      showToast(message);
    },
    async commit({ url, method, body, month, message }) {
      checkOwner();
      if (method === "POST" && ["/api/transactions","/api/bill-payments"].includes(url)) {
        const saved = await submitEntry(url,body,snapshot);
        checkOwner();
        if (saved) {
          closeModal(true);
          showToast(saved);
          return;
        }
      } else await apiFetch(url, { method, body });
      checkOwner();
      if (month && (state.activeTab!=="expenses" ||
          month!==(state.expenseFilterMonth || state.dashboard.today.slice(0,7)))) Object.assign(state,journalDefaults(month));
      closeModal(true);
      showToast(message);
      await appActions.refreshPage("expenses");
    },
  });
  bindModalDismiss(dispose);
  renderSync();
  if (!state.masked || !host.querySelector(focus).value) host.querySelector(focus).focus();
}

export function openExpenseModal(existing = null, defaultDate = "") {
  const session = ledgerSession(), userId = state.dashboard.user.id;
  openLedgerForm(mountEntry, {
    dashboard: state.dashboard, existing, defaultDate,
    assist: () => createEntryAssistant({ userId, serviceUrl:new URL(".", location.href).href,
      active: () => !!session && session === ledgerSession() }),
    async confirmEntry(message) {
      const offline = !navigator.onLine;
      const accepted = await confirmDialog({ title:offline ? t("forms.saveOfflineDraft") : t("forms.reviewTransaction"),
        message:offline ? t("forms.youMustConfirmAfterReconnecting") + message : message,
        confirmText:offline ? t("forms.saveDraftOnly") : t("forms.confirmPosting"), danger:false });
      return accepted ? (offline ? "draft" : "post") : "cancel";
    },
    transactionId: newBusinessId(), cardName: accountName, ...templateActions(),
  }, "#expense-amount-input");
}

export function budgetFor(month) {
  return state.dashboard.monthlyBudgets.find(b => b.month === month)?.amount_cents ?? state.dashboard.user.monthly_budget_cents;
}

export function openBudgetModal(month = state.dashboard.today.slice(0, 7)) {
  openLedgerForm(mountBudget, { month, cents: budgetFor(month) }, "#budget-input");
}
