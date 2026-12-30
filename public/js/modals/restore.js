import { apiFetch } from "../api.js";
import { appActions } from "../state.js";
import { closeModal, confirmDialog, setModalDirty, showToast } from "../ui.js";
import { bindDeviceActions } from "./device.js";

const labels = {
  fundAccounts:"资金账户", creditAccounts:"信用账户", expenseRecords:"消费", woolRecords:"权益",
  stockpileItems:"囤货", snapshots:"快照", archiveRuns:"归档任务", monthlyBudgets:"月预算",
  billPlans:"账单计划", billPayments:"结算", cashTransactions:"收支流水", recurringRules:"周期规则",
  billCycles:"周期记录", entryTemplates:"常用模板", statementBatches:"导入批次", statementRows:"导入明细",
  investmentEvents:"投资与报价", itemEvents:"权益与库存流水", valuationChanges:"估值切换", reviewGoals:"财务目标",
  monthlyBudgetCents:"默认预算", reserveCents:"预留金额", stockpileValuationMode:"估值口径", homeLayout:"主页设置",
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
      rollback.textContent = "下载恢复前副本 · " + createdAt;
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
    const settings = check.settings.map(k => labels[k]).join("、");
    msg.textContent = check.version === 2 ? "旧版备份没有校验码，已检查记录与关联。" : "完整性与关联校验通过。";
    panel.innerHTML = `<h4 tabindex="-1">核对覆盖范围</h4>
      <p>${check.version < 12 ? "旧版缺少的集合将清空，快照来源标为未知。" : ""}
      ${check.version < 5 ? "仅重建原有收付款明细，不重复扣款。" : ""}
      ${settings ? "将替换" + settings + "。" : ""}${!changed.length ? "各集合记录一致。" : "仅列出有变化的集合。数量相同时，记录内容或编号也会替换。"}</p>
      ${cleared.length ? `<p class="restore-warning">将清空${cleared.map(([k]) => labels[k]).join("、")}</p>` : ""}
      ${changed.length ? `<table><thead><tr><th scope="col">记录</th><th scope="col">当前</th><th scope="col">恢复后</th></tr></thead>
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
    msg.textContent = current.proof ? "未收到恢复结果，请重试以核对本次提交。" :
      (error.status ? error.message : "上传中断，重试可继续上传。");
    retry.textContent = current.proof ? "核对提交结果" : error.status === 409 ? "重新预览" : "重试上传";
    cancel.hidden = retry.hidden = false;
    retry.focus();
  }
  async function uploadFile(current) {
    const { file, controller: { signal } } = current;
    retry.hidden = apply.hidden = true;
    panel.replaceChildren();
    msg.textContent = "正在检查文件…";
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
        msg.textContent = `分块上传 · ${progress.value} / ${progress.max}${sent.size ? "（续传）" : ""}`;
        const part = file.slice(index*partBytes,(index+1)*partBytes);
        const bytes = new Uint8Array(await part.arrayBuffer());
        if (current !== job || !active()) return;
        let binary = "";
        for (let n=0; n<bytes.length; n+=16384) binary += String.fromCharCode(...bytes.subarray(n,n+16384));
        await post("chunk",{upload,index,encoded:btoa(binary)},signal);
        progress.value++;
      }
      if (current !== job || !active()) return;
      msg.textContent = "正在核对记录、关联和当前账本…";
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
    msg.textContent = "正在保存副本并恢复，请稍候…";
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
    showToast("账本已恢复，设置中可下载覆盖前副本");
    await appActions.refreshDashboard().catch(() => showToast("恢复已完成，请刷新页面查看"));
  }

  async function begin(file) {
    if (!file || job || !active()) return false;
    if (!file.size || file.size > 48*1024*1024) {
      input.value = "";
      msg.textContent = "请选择非空的 JSON 文件，最大 48 MiB";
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
      title:"确认覆盖当前账本？",
      message:`${ledger} · ${address}。将替换全部账本记录和相关设置，本机草稿不会一同恢复。仅保留最近一次覆盖前副本，请先下载需要留存的旧副本。`,
      confirmText:"确认覆盖恢复", cancelText:"返回核对", danger:true,
    });
    if (ok && current === job) await commit(current);
  };
  return () => {
    disposed = true;
    device.dispose();
    reset();
  };
}
