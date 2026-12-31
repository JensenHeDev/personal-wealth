import { t } from "../i18n.js";
import { apiFetch } from "../api.js";

const messages = {
  get CANCELLED() { return t("forms.operationCancelled"); },
  get PERMISSION_DENIED() { return t("forms.permissionDeniedCheckSystemPermissions"); },
  get BUSY() { return t("forms.theSystemIsBusyOr"); },
  get INVALID_PAYLOAD() { return t("forms.cannotProcessThisBackupPrepare"); },
  get INVALID_FILE() { return t("forms.selectACompleteJsonLedger"); },
  get TOO_LARGE() { return t("forms.theSystemPickerAcceptsUp"); },
  get FILE_EXISTS() { return t("forms.thisFileExistsChooseA"); },
  get UNSUPPORTED() { return t("forms.thisSystemActionIsUnavailable"); },
  get FAILED() { return t("forms.resultUnknownCheckYourDevice"); },
};

// All prepared data belongs to this settings dialog. Selecting a destination
// is a second trusted click, after the owner-checked download has finished.
export function bindDeviceActions({ find, host, current, preview, importing }) {
  const prepare = find("prepare-backup"), save = find("save-backup"), discard = find("discard-backup");
  const open = find("open-backup"), remind = find("send-reminder"), choose = find("import-select");
  const status = find("device-result"), notice = find("reminder-result");
  const controller = new AbortController();
  let text, busy = false, canSave = false, canOpen = false;

  function render() {
    prepare.hidden = !canSave || !!text;
    save.hidden = discard.hidden = !text;
    open.hidden = !canOpen;
    for (const button of [prepare, save, discard, open, remind]) button.disabled = busy;
    open.disabled = choose.disabled = busy || importing();
  }
  host.ready.then(() => {
    if (!current()) return;
    canOpen = host.available("openBackup");
    canSave = host.available("saveBackup");
    find("device-backup").hidden = !canOpen && !canSave;
    find("device-reminder").hidden = !host.available("showReminder");
    render();
  });

  async function run(button, output, pending, action) {
    if (!current() || busy || button.disabled || button.hidden) return;
    const focused = button === document.activeElement;
    busy = true;
    render();
    output.textContent = pending;
    try {
      const result = await action();
      if (!current() || result.reported) return;
      if (!result.ok) {
        output.textContent = messages[result.code] || messages.FAILED;
      } else if (button === save) {
        text = null;
        output.textContent = t("forms.backupSavedToTheDevice");
      } else if (button === remind) {
        output.textContent = t("forms.reminderSubmittedDisplayDependsOn");
      } else if (button === open) {
        output.textContent = "";
      }
    } catch {
      if (current()) output.textContent = t("forms.cannotPrepareBackupCheckThe");
    } finally {
      busy = false;
      if (current()) {
        render();
        if (focused && document.activeElement === document.body) {
          (button.hidden ? (text ? save : prepare) : button).focus({ preventScroll:true });
        }
      }
    }
  }

  prepare.onclick = () => run(prepare, status, t("forms.preparingABackupOfThis"), async () => {
    const data = await apiFetch("/api/export?format=json", { cache:"no-store", signal:controller.signal });
    if (!current()) return;
    if (!Array.isArray(data.fundAccounts) || !Array.isArray(data.creditAccounts)) return { ok:false, code:"INVALID_FILE" };
    const compact = JSON.stringify(data);
    if (new Blob([compact]).size > 5 * 1024 * 1024) return { ok:false, code:"TOO_LARGE" };
    text = compact;
    const time = new Date().toLocaleTimeString("zh-CN", { timeZone:"Asia/Shanghai", hour12:false });
    status.textContent = `${t("forms.copyPreparedBeijingTime")} ${time}${t("forms.laterChangesAreExcludedChoose")}`;
    return { ok:true };
  });
  discard.onclick = () => {
    text = null;
    status.textContent = t("forms.preparedCopyCleared");
    render();
    prepare.focus();
  };
  save.onclick = event => run(save, status, t("forms.chooseWhereToSave"), () => host.invoke(event, "saveBackup", text));
  remind.onclick = event => run(remind, notice, t("forms.requestingASystemReminder"), () => host.invoke(event, "showReminder"));
  open.onclick = event => run(open, status, t("forms.waitingForBackupSelection"), async () => {
    let handedOff = false;
    const result = await host.invoke(event, "openBackup", parsed => {
      if (!current() || importing()) return false;
      handedOff = true;
      status.textContent = "";
      return preview(new Blob([JSON.stringify(parsed)], { type:"application/json" }));
    });
    // Once uploaded, the shared restore panel owns errors, retry and cancel.
    return handedOff && result.code === "CANCELLED" ? { ...result, reported:true } : result;
  });

  return {
    render,
    dispose() { controller.abort(); text = null; },
  };
}
