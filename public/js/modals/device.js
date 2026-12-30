import { apiFetch } from "../api.js";

const messages = {
  CANCELLED:"已取消本次操作。",
  PERMISSION_DENIED:"未获得系统权限，请检查授权和登录状态。",
  BUSY:"系统正忙或提醒过于频繁，请稍后再试。",
  INVALID_PAYLOAD:"无法处理这份备份，请重新准备。",
  INVALID_FILE:"文件格式不正确，请选择完整的 JSON 账本备份。",
  TOO_LARGE:"系统选择器限 5 MiB。大文件可手动使用下方网页导入或导出。",
  FILE_EXISTS:"目标文件已存在，请另选新文件名。",
  UNSUPPORTED:"此页面暂不支持该系统操作。",
  FAILED:"未能确认系统操作的结果，请先核对设备。",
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
        output.textContent = "备份已另存到设备。";
      } else if (button === remind) {
        output.textContent = "已提交系统提醒，显示情况取决于设备设置。";
      } else if (button === open) {
        output.textContent = "";
      }
    } catch {
      if (current()) output.textContent = "准备备份失败，请检查连接和登录状态。";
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

  prepare.onclick = () => run(prepare, status, "正在准备当前账本的备份…", async () => {
    const data = await apiFetch("/api/export?format=json", { cache:"no-store", signal:controller.signal });
    if (!current()) return;
    if (!Array.isArray(data.fundAccounts) || !Array.isArray(data.creditAccounts)) return { ok:false, code:"INVALID_FILE" };
    const compact = JSON.stringify(data);
    if (new Blob([compact]).size > 5 * 1024 * 1024) return { ok:false, code:"TOO_LARGE" };
    text = compact;
    const time = new Date().toLocaleTimeString("zh-CN", { timeZone:"Asia/Shanghai", hour12:false });
    status.textContent = `副本已准备好（北京时间 ${time}），不含后续修改。请选择新文件名保存。`;
    return { ok:true };
  });
  discard.onclick = () => {
    text = null;
    status.textContent = "已清除准备好的副本。";
    render();
    prepare.focus();
  };
  save.onclick = event => run(save, status, "等待选择保存位置…", () => host.invoke(event, "saveBackup", text));
  remind.onclick = event => run(remind, notice, "正在请求系统提醒…", () => host.invoke(event, "showReminder"));
  open.onclick = event => run(open, status, "等待选择备份…", async () => {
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
