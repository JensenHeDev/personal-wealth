import { t } from "../i18n.js";
import { apiFetch } from "../api.js";
import { appActions } from "../state.js";
import { closeModal, confirmDialog, setModalDirty, showToast } from "../ui.js";
import { bindDeviceActions } from "./device.js";

const labels = {
  get fundAccounts() { return t("forms.fundAccounts"); }, get creditAccounts() { return t("forms.creditAccount"); }, get expenseRecords() { return t("cash.expense"); }, get woolRecords() { return t("forms.rewards"); },
  get stockpileItems() { return t("archive.inventory"); }, get snapshots() { return t("review.snapshots"); }, get archiveRuns() { return t("forms.archiveJobs"); }, get monthlyBudgets() { return t("forms.monthlyBudgets"); },
  get billPlans() { return t("forms.billPlans"); }, get billPayments() { return t("forms.settlements"); }, get cashTransactions() { return t("forms.transactions"); }, get recurringRules() { return t("forms.recurringRules"); },
  get billCycles() { return t("forms.recurringEntries"); }, get entryTemplates() { return t("entry.presets"); }, get statementBatches() { return t("forms.importBatches"); }, get statementRows() { return t("forms.importedRows"); },
  get investmentEvents() { return t("forms.investmentsAndQuotes"); }, get itemEvents() { return t("forms.rewardAndInventoryActivity"); }, get valuationChanges() { return t("forms.valuationChanges"); }, get reviewGoals() { return t("goals.financialGoals"); },
  get monthlyBudgetCents() { return t("forms.defaultBudget"); }, get reserveCents() { return t("forms.reservedCash"); }, get stockpileValuationMode() { return t("forms.valuationBasis"); }, get homeLayout() { return t("forms.homeSettings"); },
};
const post = (action,body,signal) => apiFetch("/api/import/"+action,{ method:"POST", body, signal });
const discard = upload => upload && post("cancel",{upload}).catch(() => {});

export function bindRestore(root, ledger, address) {
  const find = id => root.querySelector("#"+id);
  const input = find("import-json-file"), choose = find("import-select"), cancel = find("import-cancel");
  const msg = find("import-msg"), panel = find("import-preview"), progress = find("import-progress");
  const apply = find("import-apply"), retry = find("import-retry"), rollback = find("rollback-link");
  const { host } = appActions;
  const owner = host.session();
  let job, disposed = false;
  const active = () => !disposed && !!owner && owner === host.session() && input.isConnected &&
    !input.closest(".is-closing");
  const device = bindDeviceActions({ find, host, current:active, preview:begin, importing:() => !!job });
  apiFetch("/api/restore-point").then(({ createdAt }) => {
    if (active() && createdAt) {
      rollback.textContent = `${t("forms.downloadPreRestoreCopy")} ` + createdAt;
      rollback.hidden = false;
    }
  }).catch(() => {});

  function reset() {
    if (job && !job.committing) {
      job.controller.abort();
      if (owner === host.session()) discard(job.upload);
    }
    job = null;
    msg.textContent = "";
    panel.replaceChildren();
    progress.hidden = apply.hidden = retry.hidden = cancel.hidden = true;
    device.render();
    input.value = "";
  }
  function showDiff(check) {
    const changed = Object.entries(check.collections).filter(([,row]) => row.changed);
    const cleared = changed.filter(([,row]) => row.before && !row.after);
    const settings = check.settings.map(k => labels[k]).join(t("common.separator"));
    msg.textContent = check.version === 2 ? t("forms.olderBackupWithoutAChecksum") : t("forms.integrityAndLinksVerified");
    panel.innerHTML = `<h4 tabindex="-1">${t("forms.reviewReplacements")}</h4>
      <p>${check.version < 12 ? t("forms.missingCollectionsInOlderBackups") : ""}
      ${check.version < 5 ? t("forms.existingPaymentDetailsWillBe") : ""}
      ${settings ? t("forms.willReplace") + settings + "。" : ""}${!changed.length ? t("forms.allCollectionsMatch") : t("forms.onlyChangedCollectionsAreShown")}</p>
      ${cleared.length ? `<p class="restore-warning">${t("forms.willClear")}${cleared.map(([k]) => labels[k]).join(t("common.separator"))}</p>` : ""}
      ${changed.length ? `<table><thead><tr><th scope="col">${t("forms.records")}</th><th scope="col">${t("review.current")}</th><th scope="col">${t("forms.afterRestore")}</th></tr></thead>
        <tbody>${changed.map(([k,r]) => `<tr><th scope="row">${labels[k]}</th><td>${r.before}</td><td>${r.after}</td></tr>`).join("")}</tbody></table>` : ""}`;
    panel.querySelector("h4").focus();
    apply.hidden = false;
  }
  function failure(error, current) {
    if (current !== job || !active()) return;
    panel.removeAttribute("aria-busy");
    progress.hidden = apply.hidden = true;
    panel.replaceChildren();
    current.committing = false;
    if (error.status === 400) {
      reset();
      msg.textContent = error.message;
      choose.focus();
      return;
    }
    if (error.status === 409) current.proof = null;
    msg.textContent = current.proof ? t("forms.noRestoreConfirmationRetryTo") :
      (error.status ? error.message : t("forms.uploadInterruptedRetryToResume"));
    retry.textContent = current.proof ? t("forms.checkResult") : error.status === 409 ? t("forms.previewAgain") : t("backup.retry");
    cancel.hidden = retry.hidden = false;
    retry.focus();
  }
  async function uploadFile(current) {
    const { file, controller: { signal } } = current;
    retry.hidden = apply.hidden = true;
    panel.replaceChildren();
    msg.textContent = t("forms.checkingFile");
    try {
      if (!current.digest && globalThis.crypto?.subtle) {
        const hash = await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
        current.digest = Array.from(new Uint8Array(hash),n => n.toString(16).padStart(2,"0")).join("");
      }
      if (current !== job || !active()) return;
      const { upload, partBytes, received } = await post("start",{ bytes:file.size, digest:current.digest, resume:current.upload },signal);
      if (current !== job || !active()) {
        if (owner === host.session()) discard(upload);
        return;
      }
      current.upload = upload;
      const sent = new Set(received);
      progress.max = Math.ceil(file.size / partBytes);
      progress.value = sent.size;
      progress.hidden = false;
      for (let index = 0; index < progress.max; index++) {
        if (sent.has(index)) continue;
        msg.textContent = `${t("forms.uploadingChunks")} ${progress.value} / ${progress.max}${sent.size ? t("forms.resuming") : ""}`;
        const part = file.slice(index*partBytes,(index+1)*partBytes);
        const bytes = new Uint8Array(await part.arrayBuffer());
        if (current !== job || !active()) return;
        let binary = "";
        for (let n=0; n<bytes.length; n+=16384) binary += String.fromCharCode(...bytes.subarray(n,n+16384));
        await post("chunk",{upload,index,encoded:btoa(binary)},signal);
        progress.value++;
      }
      if (current !== job || !active()) return;
      msg.textContent = t("forms.checkingRecordsLinksAndThe");
      const check = await post("preview",{upload},signal);
      if (current !== job || !active()) return;
      progress.hidden = true;
      current.proof = check.proof;
      showDiff(check);
      return true;
    } catch (error) {
      failure(error,current);
    }
  }
  async function commit(current) {
    if (!active() || current !== job || !current?.proof || current.committing) return;
    current.committing = true;
    panel.setAttribute("aria-busy","true");
    cancel.hidden = retry.hidden = apply.hidden = true;
    msg.textContent = t("forms.savingACopyAndRestoring");
    try {
      const result = await post("commit",{ upload:current.upload, proof:current.proof });
      if (!result.restored) throw Error();
    } catch (error) {
      failure(error,current);
      return;
    }
    if (current !== job || !active()) return;
    setModalDirty(false);
    closeModal();
    showToast(t("forms.ledgerRestoredDownloadThePrevious"));
    await appActions.refreshDashboard().catch(() => showToast(t("forms.restoreCompleteRefreshToView")));
  }

  async function begin(file) {
    if (!file || job || !active()) return false;
    if (!file.size || file.size > 48*1024*1024) {
      input.value = "";
      msg.textContent = t("forms.selectANonemptyJsonFile");
      return false;
    }
    cancel.hidden = false;
    job = { file, controller:new AbortController() };
    device.render();
    return (await uploadFile(job)) === true;
  }
  choose.onclick = () => input.click();
  input.onchange = event => {
    event.stopPropagation();
    begin(input.files?.[0]);
  };
  input.oninput = event => event.stopPropagation();
  cancel.onclick = () => {
    reset();
    choose.focus();
  };
  retry.onclick = () => active() && job && (job.proof ? commit(job) : uploadFile(job));
  apply.onclick = async () => {
    const current = job;
    if (!current?.proof || !active()) return;
    const ok = await confirmDialog({
      title:t("forms.replaceThisLedger"),
      message:`${ledger} · ${address}${t("forms.allLedgerRecordsAndRelated")}`,
      confirmText:t("forms.replaceAndRestore"), cancelText:t("forms.backToReview"), danger:true,
    });
    if (ok && current === job) await commit(current);
  };
  return () => {
    disposed = true;
    device.dispose();
    reset();
  };
}
