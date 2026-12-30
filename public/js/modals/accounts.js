import { decimal, fixed, valuation } from "../position.js";
import { apiFetch, newBusinessId, resetModalRequestKey } from "../api.js";
import {
  COMMON_BANKS,
  EXPENSE_CATEGORY_LABELS,
  CREDIT_CATEGORY_LABELS,
  FUND_CATEGORY_LABELS,
  OTHER_CREDIT_PLATFORMS,
  centsToInputYuan,
  escapeHtml,
  formatMoney,
  parseYuanPreviewCents,
} from "../format.js";
import { icons } from "../icons.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, closeModal, requestCloseModal, modalRoot, setModalDirty, showToast } from "../ui.js";

export function openQuickCheckinModal() {
  if (state.masked) return showToast("请先显示金额，再核对盘点差异", true);
  const { fundAccounts, creditAccounts, today } = state.dashboard;
  const batchId = newBusinessId();

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel entry-panel wide">
        <div class="modal-header">
          <h3 class="modal-title">每日快速盘点</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="quick-form">
          ${(() => {
            const manualFunds = fundAccounts.filter(
              (f) => !f.investment_since && !(Number(f.auto_sync) === 1 && f.ticker && Number(f.shares) > 0)
            );
            const autoFunds = fundAccounts.filter(
              (f) => !f.investment_since && Number(f.auto_sync) === 1 && f.ticker && Number(f.shares) > 0
            );
            const renderQuickFundRow = (f) => {
              const hasPnl = f.category === "stock" || f.category === "fund";
              return `
                <div class="quick-checkin-row" style="display:grid;grid-template-columns:1.2fr 1fr 1fr;gap:10px;align-items:center;">
                  <div style="font-size:13px;font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(
                    f.name
                  )}">
                    ${escapeHtml(f.name)}
                    <span class="text-subtle" style="font-size:12px;font-weight:400;">(${escapeHtml(
                      FUND_CATEGORY_LABELS[f.category]
                    )})</span>
                  </div>
                  <div>
                    <input class="input input-sm num" aria-label="${escapeHtml(f.name)} 实盘余额" data-qfund-bal="${
                      f.id
                    }" value="${centsToInputYuan(f.balance_cents)}" placeholder="当前余额" />
                  </div>
                  <div>
                    ${
                      hasPnl
                        ? `<input class="input input-sm num" aria-label="${escapeHtml(f.name)} 当日盈亏" data-qfund-pnl="${
                            f.id
                          }" value="${centsToInputYuan(
                            f.daily_pnl_cents
                          )}" placeholder="当日盈亏(可正负)" />`
                        : `<span class="text-subtle" style="font-size:12px;padding-left:6px;">${f.ledger_since ? "流水 · 填实盘余额" : "无当日盈亏"}</span>`
                    }
                  </div>
                </div>
              `;
            };
            return `
              <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px;">
                手动资金与现金账户（${manualFunds.length} 个 · 单位：元）
              </div>
              <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:18px;">
                ${
                  manualFunds.length > 0
                    ? manualFunds.map(renderQuickFundRow).join("")
                    : `<div class="text-subtle" style="font-size:12px;">全部投资账户均已开启自动行情同步。</div>`
                }
              </div>

              <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px;">
                信用付 / 负债（信用卡填云闪付剩余额度，花呗/白条填当前欠款 · 单位：元）
              </div>
              <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px;">
                ${creditAccounts
                  .map((c) => {
                    const isCard = c.category === "credit_card";
                    return `
                    <div class="quick-checkin-row" style="display:grid;grid-template-columns:1.25fr 0.95fr 1.1fr;gap:10px;align-items:center;">
                      <div style="font-size:13px;font-weight:500;">
                        ${escapeHtml(c.bank_or_platform)}
                        ${
                          c.card_alias && c.card_alias !== c.bank_or_platform
                            ? `<span class="text-subtle" style="font-size:12px;font-weight:400;">· ${escapeHtml(
                                c.card_alias
                              )}</span>`
                            : ""
                        }
                        <span class="pill pill-neutral" style="padding:1px 6px;font-size:12px;margin-left:4px;">
                          ${isCard ? "填剩余额度" : "填欠款"}
                        </span>
                      </div>
                      <div>
                        ${
                          isCard
                            ? `<input class="input input-sm num" aria-label="${escapeHtml(c.bank_or_platform)} 剩余额度" data-qcredit-rem="${
                                c.id
                              }" data-qcredit-limit="${
                                c.credit_limit_cents
                              }" value="${centsToInputYuan(
                                c.remaining_limit_cents
                              )}" placeholder="剩余可用额度" />`
                            : `<input class="input input-sm num" aria-label="${escapeHtml(c.bank_or_platform)} 当前欠款" data-qcredit-debt="${
                                c.id
                              }" value="${centsToInputYuan(
                                c.current_debt_cents
                              )}" placeholder="当前欠款" />`
                        }
                      </div>
                      <div class="text-subtle num" style="font-size:12px;padding-left:4px;" data-qcredit-preview="${
                        c.id
                      }">
                        ${
                          isCard && c.ledger_since ? "流水 · 核对可用额度" : isCard
                            ? `授信 ${formatMoney(c.credit_limit_cents)} → 欠款 <strong class="${
                                c.current_debt_cents > 0 ? "text-loss" : ""
                              }">${formatMoney(c.current_debt_cents)}</strong>`
                            : "直接计入欠款"
                        }
                      </div>
                    </div>`;
                  })
                  .join("")}
              </div>

              ${
                autoFunds.length > 0
                  ? `<details style="margin-bottom:14px;padding:10px 12px;border-radius:var(--radius-md);background:var(--surface-subtle);border:1px solid var(--border);">
                      <summary style="cursor:pointer;font-size:12.5px;font-weight:500;color:var(--ink-secondary);display:flex;align-items:center;justify-content:space-between;list-style:none;">
                        <span>已开启自动行情同步的持仓（${autoFunds.length} 只，默认折叠 · 点击展开手动微调）</span>
                        <button type="button" class="btn btn-secondary btn-sm" id="btn-quick-sync-market" style="padding:3px 9px;font-size:12px;">
                          ${icons.refresh} 同步行情
                        </button>
                      </summary>
                      <div style="display:flex;flex-direction:column;gap:8px;margin-top:12px;">
                        ${autoFunds.map(renderQuickFundRow).join("")}
                      </div>
                    </details>`
                  : ""
              }
            `;
          })()}

          <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink-secondary);cursor:pointer;">
            <input type="checkbox" id="quick-save-snap" checked />
            <span>已核对账户，同时保存今日盘点快照（两项一起生效）</span>
          </label>

          <div id="modal-err" style="margin-top:10px;"></div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存全部更新</button>
          </div>
        </form>
      </div>
    </div>
  `;

  bindModalDismiss();

  const quickSyncBtn = document.getElementById("btn-quick-sync-market");
  if (quickSyncBtn) {
    quickSyncBtn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if ([...modalRoot.querySelectorAll("#quick-form input")].some(el => el.value !== el.defaultValue && el.type !== "checkbox")) {
        showToast("请先保存盘点修改，再同步行情", true);
        return;
      }
      quickSyncBtn.disabled = true;
      quickSyncBtn.textContent = "同步中…";
      try {
        const res = await apiFetch("/api/market/sync", { method: "POST", body: { force: true, revisions: Object.fromEntries(fundAccounts.map(f=>[f.id,f.revision])) } });
        showToast(`已同步 ${res.synced}/${res.total} 只持仓行情` + (res.failed ? " · 部分未更新，请核对" : ""), !!res.failed);
        await appActions.refreshDashboard();
        openQuickCheckinModal();
      } catch (err) {
        showToast(err.message, true);
        quickSyncBtn.disabled = false;
        quickSyncBtn.innerHTML = `${icons.refresh} 同步行情`;
      }
    });
  }

  modalRoot.querySelectorAll("[data-qcredit-rem]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const id = inp.getAttribute("data-qcredit-rem");
      const limitCents = Number(inp.getAttribute("data-qcredit-limit") || 0);
      const remCents = parseYuanPreviewCents(inp.value);
      const previewEl = modalRoot.querySelector(`[data-qcredit-preview="${id}"]`);
      if (!previewEl) return;
      if (remCents === null) {
        previewEl.innerHTML = `授信 ${formatMoney(limitCents)} → 请输入剩余额度`;
        return;
      }
      const debtCents = Math.max(0, limitCents - remCents);
      previewEl.innerHTML = `授信 ${formatMoney(limitCents)} → 欠款 <strong class="${
        debtCents > 0 ? "text-loss" : ""
      }">${formatMoney(debtCents)}</strong>`;
    });
  });

  const claims = new Map();
  function watchDifference(row, credit) {
    if (!row.ledger_since) return;
    const card = credit && row.category === "credit_card";
    const selector = credit ? (card ? "qcredit-rem" : "qcredit-debt") : "qfund-bal";
    const input = modalRoot.querySelector(`[data-${selector}="${row.id}"]`);
    const before = credit ? row.current_debt_cents - row.surplus_cents : row.balance_cents;
    if (credit && !card) {
      input.defaultValue = input.value = centsToInputYuan(before);
      input.placeholder = "溢缴款填负数";
    }
    const box = document.createElement("div");
    box.className = "checkin-diff";
    box.innerHTML = `<strong aria-live="polite"></strong>
      <label>认领差异<select class="select" data-claim>
        <option value="">请选择处理方式</option><option value="missing">遗漏流水</option>
        <option value="adjustment">余额调整 · 不计收支</option>
      </select></label>
      <label data-category>消费分类<select class="select">${Object.entries(EXPENSE_CATEGORY_LABELS)
        .map(([key, name]) => `<option value="${key}" ${key === "other" ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select></label>
      <label>差异说明<input class="input" placeholder="如漏记午餐或结息差额" maxlength="160"></label>
      <small></small>`;
    input.closest(".quick-checkin-row").after(box);
    const choice = box.querySelector("[data-claim]");
    const note = box.querySelector("input");
    const category = box.querySelector("[data-category]");
    function update() {
      const signed = credit && !card && input.value.trim().startsWith("-");
      const absolute = parseYuanPreviewCents(signed ? input.value.trim().slice(1) : input.value);
      const amount = signed && absolute !== null ? -absolute : absolute;
      const actual = card ? row.credit_limit_cents - amount : amount;
      const diff = actual - before;
      if (credit) {
        const hint = modalRoot.querySelector(`[data-qcredit-preview="${row.id}"]`);
        hint.textContent = amount == null ? "请填写实盘金额" : actual < 0 ? "溢缴款 " + formatMoney(-actual) : "欠款 " + formatMoney(actual);
      }
      box.hidden = amount === null || !diff;
      choice.required = note.required = !box.hidden;
      const expense = credit || diff < 0;
      const onlyAdjust = credit && diff < 0;
      choice.options[1].disabled = onlyAdjust;
      if (onlyAdjust && choice.value === "missing") choice.value = "";
      choice.options[1].textContent = expense ? "遗漏支出 · 计入消费" : "遗漏收入 · 计入收入";
      box.querySelector("strong").textContent = (credit ? "账面欠款 " : "账面余额 ") + formatMoney(before) +
        " → 实盘 " + formatMoney(actual) + " · 差额 " + formatMoney(diff, { showSign: true });
      category.hidden = choice.value !== "missing" || !expense;
      box.querySelector("small").textContent = onlyAdjust ? "若是还款或退款，请取消此项修改，从还款或原消费登记。"
        : "将保留盘点前后金额与说明，可在收支明细撤销。";
    }
    claims.set(row, () => box.hidden ? {} : { claim: choice.value, note: note.value, category: category.querySelector("select").value });
    input.addEventListener("input", update);
    choice.onchange = update;
    update();
  }
  fundAccounts.forEach(row => watchDifference(row, false));
  creditAccounts.forEach(row => watchDifference(row, true));

  bindSafeSubmit(document.getElementById("quick-form"), async () => {
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";

    const changed = el => el && el.value.trim() !== el.defaultValue;
    const funds = fundAccounts.flatMap(row => {
      const { id, revision } = row;
      const balance = modalRoot.querySelector(`[data-qfund-bal="${id}"]`);
      const pnl = modalRoot.querySelector(`[data-qfund-pnl="${id}"]`);
      if (!changed(balance) && !changed(pnl)) return [];
      return [{ id, revision, ...claims.get(row)?.(), balance_yuan: balance.value, daily_pnl_yuan: pnl?.value || "0" }];
    });
    const credits = creditAccounts.flatMap(row => {
      const { id, category, revision } = row;
      const card = category === "credit_card";
      const input = modalRoot.querySelector(`[data-qcredit-${card ? "rem" : "debt"}="${id}"]`);
      if (!changed(input)) return [];
      const field = card ? "remaining_limit_yuan" : "current_debt_yuan";
      return [{ id, revision, ...claims.get(row)?.(), [field]: input.value }];
    });

    const saveSnapshot = document.getElementById("quick-save-snap").checked;

    try {
      await apiFetch("/api/quick-balances", {
        method: "POST",
        body: { funds, credits, saveSnapshot, batch_id: batchId, posted_on: today },
      });
      closeModal();
      showToast(saveSnapshot ? "账户余额与今日快照已同步更新" : "账户余额已更新");
      await appActions.refreshDashboard();
    } catch (err) {
      errEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
      if (err.status === 409) {
        const latest = await apiFetch("/api/dashboard?scope=accounts").catch(() => null);
        if (latest) {
          for (const [rows, current, credit] of [[funds, latest.fundAccounts, false], [credits, latest.creditAccounts, true]]) {
            for (const input of rows) {
              const row = current.find(r => r.id === input.id);
              if (!row || row.revision === input.revision) continue;
              const detail = document.createElement("p");
              const actual = input.balance_yuan ?? input.current_debt_yuan ?? input.remaining_limit_yuan;
              const value = !credit ? row.balance_cents : input.remaining_limit_yuan != null ? row.remaining_limit_cents : row.current_debt_cents - row.surplus_cents;
              detail.textContent = (row.name || row.bank_or_platform) + " · 本次输入 " + actual + " 元，最新值 " + formatMoney(value);
              errEl.append(detail);
            }
          }
        }
        const reload = document.createElement("button");
        reload.type = "button";
        reload.className = "btn btn-secondary";
        reload.textContent = "放弃本次修改，重新载入";
        reload.onclick = async () => {
          if (await appActions.refreshDashboard()) openQuickCheckinModal();
        };
        errEl.append(reload);
      }
    }
  });
}

// 7.2 资金账户弹窗
export function openFundModal(existing = null) {
  const isEdit = Boolean(existing);
  const cat = existing?.category || "debit_card";
  const debitOptions = COMMON_BANKS.map((b) => `${b}储蓄卡`);

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel entry-panel">
        <div class="modal-header">
          <h3 class="modal-title">${isEdit ? "编辑资金/理财账户" : "添加资金/理财账户"}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        ${
          !isEdit
            ? `<div class="segmented full" style="margin-bottom:16px;" role="tablist">
                <button type="button" class="segmented-btn active" data-fund-mode="single">单条录入</button>
                <button type="button" class="segmented-btn" data-fund-mode="batch">批量导入（基金 / 股票）</button>
              </div>`
            : ""
        }
        <form id="fund-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">账户类型</label>
            <select class="select" name="category" id="fund-cat-select">
              <option value="stock" ${cat === "stock" ? "selected" : ""}>股票账户</option>
              <option value="fund" ${cat === "fund" ? "selected" : ""}>支付宝基金 / 基金</option>
              <option value="debit_card" ${cat === "debit_card" ? "selected" : ""}>储蓄卡</option>
              <option value="wechat_pay" ${cat === "wechat_pay" ? "selected" : ""}>微信零钱</option>
              <option value="other" ${cat === "other" ? "selected" : ""}>其他现金账户</option>
            </select>
          </div>
          <div class="form-field" id="fund-bank-select-wrap">
            <label class="form-label">选择储蓄卡银行</label>
            <select class="select" id="fund-bank-select">
              ${debitOptions
                .map(
                  (opt) =>
                    `<option value="${escapeHtml(opt)}" ${
                      existing?.name === opt ? "selected" : ""
                    }>${escapeHtml(opt)}</option>`
                )
                .join("")}
              <option value="__custom__" ${
                existing?.name && !debitOptions.includes(existing.name) ? "selected" : ""
              }>其他银行 / 自定义名称…</option>
            </select>
          </div>
          <div class="form-field" id="fund-name-input-wrap">
            <label class="form-label">账户名称</label>
            <input class="input" id="fund-name-input" value="${escapeHtml(
              existing?.name || ""
            )}" placeholder="如：华泰证券、招行工资卡" />
          </div>
          <div class="form-field">
            <label class="form-label">当前余额（元）</label>
            <input class="input num" name="balance_yuan" required value="${
              existing ? centsToInputYuan(existing.balance_cents) : "0"
            }" placeholder="0.00" />
          </div>
          <div class="form-field" id="fund-pnl-wrap">
            <label class="form-label">当日盈亏（元，支持正负）</label>
            <input class="input num" name="daily_pnl_yuan" id="fund-pnl-input" value="${
              existing ? centsToInputYuan(existing.daily_pnl_cents) : "0"
            }" placeholder="如 320.50 或 -150" />
          </div>
          <div class="form-field full" id="fund-autosync-wrap" style="display:none;">
            <div class="auto-sync-panel">
              <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--ink);cursor:pointer;">
                <input type="checkbox" id="fund-autosync-check" name="auto_sync" ${
                  Number(existing?.auto_sync) === 1 ? "checked" : ""
                } />
                <span>开启自动行情同步（A 股 / 场内 ETF / 支付宝公募基金）</span>
              </label>
              <div class="text-subtle" style="font-size:12px;margin-top:4px;">
                绑定 6 位代码与持仓股数/份额后，可同步市值。收益核算需要先在账户页确认期初。已开启交易的账户通过投资明细调整持仓。
              </div>
              <div id="fund-autosync-fields" style="display:none;margin-top:12px;">
                <div class="form-grid">
                  <div class="form-field">
                    <label class="form-label" id="fund-ticker-label" for="fund-ticker-input">证券 / ETF 代码</label>
                    <div style="display:flex;gap:6px;">
                      <input class="input num" id="fund-ticker-input" name="ticker" value="${escapeHtml(
                        existing?.ticker || ""
                      )}" placeholder="如 510300 / 600519" />
                      <button type="button" class="btn btn-secondary btn-sm" id="btn-lookup-quote" style="white-space:nowrap;">
                        ${icons.search} 查价
                      </button>
                    </div>
                  </div>
                  <div class="form-field">
                    <label class="form-label" id="fund-shares-label" for="fund-shares-input">持仓股数 / 份额</label>
                    <input class="input num" id="fund-shares-input" name="shares" inputmode="decimal" value="${
                      existing?.shares_micros ? decimal(existing.shares_micros) : ""
                    }" placeholder="如 1000" />
                  </div>
                </div>
                <div id="quote-preview-mount"></div>
              </div>
            </div>
          </div>
          <div id="modal-err" class="form-field full"></div>
          <div class="modal-footer" style="margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            ${
              !isEdit
                ? `<button type="button" class="btn btn-secondary" id="btn-save-and-continue">保存并继续添加</button>`
                : ""
            }
            <button type="submit" class="btn btn-primary">保存账户</button>
          </div>
        </form>
        ${
          !isEdit
            ? `<form id="fund-batch-form" style="display:none;flex-direction:column;gap:12px;">
                <div class="form-field">
                  <label class="form-label">批量导入品类</label>
                  <select class="select" name="batch_category" id="fund-batch-cat">
                    <option value="fund" selected>支付宝基金 / 场外公募基金</option>
                    <option value="stock">A 股股票 / 场内 ETF</option>
                  </select>
                </div>
                <div class="form-field">
                  <label class="form-label">持仓清单（每行一条：6位代码 + 空格/逗号 + 持仓份额/股数）</label>
                  <textarea class="input num" id="fund-batch-text" rows="7" style="min-height:150px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;line-height:1.6;" placeholder="005827 15000&#10;161725 20000&#10;006479 6038.84"></textarea>
                  <div class="text-subtle" style="font-size:12px;margin-top:4px;">
                    提交后将自动批量拉取最新净值/现价、自动匹配基金/股票名称并计算市值与当日盈亏，一次全部添加完毕。
                  </div>
                </div>
                <div id="batch-err"></div>
                <div class="modal-footer" style="margin-top:4px;">
                  <button type="button" class="btn btn-secondary" id="batch-cancel">取消</button>
                  <button type="submit" class="btn btn-primary">一键查价并批量保存</button>
                </div>
              </form>`
            : ""
        }
      </div>
    </div>
  `;

  bindModalDismiss();
  const catSelect = document.getElementById("fund-cat-select");
  const bankSelectWrap = document.getElementById("fund-bank-select-wrap");
  const bankSelect = document.getElementById("fund-bank-select");
  const nameInputWrap = document.getElementById("fund-name-input-wrap");
  const nameInput = document.getElementById("fund-name-input");
  const pnlWrap = document.getElementById("fund-pnl-wrap");
  const balanceInput = document.querySelector('#fund-form input[name="balance_yuan"]');
  if (existing?.ledger_since) {
    balanceInput.readOnly = true;
    for (const option of catSelect.options) option.disabled = ["stock", "fund"].includes(option.value);
    const hint = document.createElement("span");
    hint.className = "form-hint";
    hint.textContent = "流水账户请通过收支或撤销调整余额";
    balanceInput.after(hint);
  }
  const pnlInput = document.getElementById("fund-pnl-input");
  const autoSyncWrap = document.getElementById("fund-autosync-wrap");
  const autoSyncCheck = document.getElementById("fund-autosync-check");
  const autoSyncFields = document.getElementById("fund-autosync-fields");
  const tickerLabel = document.getElementById("fund-ticker-label");
  const tickerInput = document.getElementById("fund-ticker-input");
  const sharesLabel = document.getElementById("fund-shares-label");
  const sharesInput = document.getElementById("fund-shares-input");
  const lookupBtn = document.getElementById("btn-lookup-quote");
  const quotePreviewMount = document.getElementById("quote-preview-mount");
  let lastPreviewQuote = null;

  function applyPreviewValuation() {
    if (!lastPreviewQuote || !autoSyncCheck.checked) return;
    if (existing?.investment_since) return;
    try {
      const val = valuation(fixed(sharesInput.value), lastPreviewQuote);
      balanceInput.value = centsToInputYuan(val.balanceCents);
      pnlInput.value = "0";
    } catch { /* 持仓填写过程中不改动余额。 */ }
  }

  if (existing?.investment_since) {
    catSelect.disabled = true;
    balanceInput.readOnly = true;
    sharesInput.readOnly = true;
    tickerInput.readOnly = !!existing.ticker;
    lookupBtn.hidden = true;
  }
  function syncFundFields() {
    const v = catSelect.value;
    const isInvest = v === "stock" || v === "fund";
    pnlWrap.style.display = isInvest && !autoSyncCheck.checked && !existing?.investment_since ? "flex" : "none";
    autoSyncWrap.style.display = isInvest ? "block" : "none";
    if (isInvest) {
      autoSyncFields.style.display = autoSyncCheck.checked ? "block" : "none";
      if (v === "fund") {
        tickerLabel.textContent = "支付宝 / 公募基金代码（6位）";
        tickerInput.placeholder = "如 005827 / 110011";
        sharesLabel.textContent = "持仓份额";
      } else {
        tickerLabel.textContent = "A 股 / 场内 ETF 代码（6位）";
        tickerInput.placeholder = "如 510300 / 600519";
        sharesLabel.textContent = "持仓股数";
      }
    }
    if (v === "debit_card") {
      bankSelectWrap.style.display = "flex";
      const isCustom = bankSelect.value === "__custom__";
      nameInputWrap.style.display = isCustom ? "flex" : "none";
      nameInputWrap.className = isCustom ? "form-field full" : "form-field";
    } else {
      bankSelectWrap.style.display = "none";
      nameInputWrap.style.display = "flex";
      nameInputWrap.className = "form-field";
    }
  }
  syncFundFields();
  catSelect.addEventListener("change", syncFundFields);
  bankSelect.addEventListener("change", syncFundFields);
  autoSyncCheck.addEventListener("change", syncFundFields);
  sharesInput.addEventListener("input", applyPreviewValuation);

  lookupBtn.addEventListener("click", async () => {
    const code = tickerInput.value.trim();
    if (!code) {
      showToast("请先输入 6 位证券或基金代码", true);
      return;
    }
    lookupBtn.disabled = true;
    lookupBtn.textContent = "查询中…";
    try {
      const cat = catSelect.value;
      const res = await apiFetch(
        `/api/market/quote?category=${encodeURIComponent(cat)}&code=${encodeURIComponent(code)}`
      );
      const q = res.quote;
      lastPreviewQuote = q;
      if (!nameInput.value.trim() && q.name) {
        nameInput.value = q.name;
      }
      const chg = Number(q.changePct || 0);
      const cls = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
      quotePreviewMount.innerHTML = `
        <div class="quote-preview-box num">
          <div>
            <strong>${escapeHtml(q.name)}</strong>
            <span class="text-subtle" style="margin-left:6px;">${escapeHtml(q.sourceLabel || q.source)}</span>
            ${q.staleReason ? `<div class="text-loss" style="font-size:12px;">${escapeHtml(q.staleReason)}</div>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <strong>${Number(q.price).toFixed(4)}</strong>
            <span class="quote-pct-chip ${cls}">${chg > 0 ? "+" : ""}${chg.toFixed(2)}%</span>
          </div>
        </div>
      `;
      applyPreviewValuation();
    } catch (err) {
      quotePreviewMount.innerHTML = `<div class="error-box" style="margin-top:8px;">${escapeHtml(err.message)}</div>`;
    } finally {
      lookupBtn.disabled = false;
      lookupBtn.innerHTML = `${icons.search} 查价`;
    }
  });

  let keepOpenAfterSave = false;
  const saveContinueBtn = document.getElementById("btn-save-and-continue");
  if (saveContinueBtn) {
    saveContinueBtn.addEventListener("click", () => {
      keepOpenAfterSave = true;
      document.getElementById("fund-form").requestSubmit();
    });
  }

  bindSafeSubmit(document.getElementById("fund-form"), async (e) => {
    const fd = new FormData(e.target);
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";
    const shouldContinue = keepOpenAfterSave;
    keepOpenAfterSave = false;

    const selectedCat = catSelect.value;
    const finalName =
      selectedCat === "debit_card" && bankSelect.value !== "__custom__"
        ? bankSelect.value
        : nameInput.value.trim();

    if (!finalName) {
      errEl.innerHTML = `<div class="error-box">请填写账户名称</div>`;
      return;
    }

    const reqPayload = {
      id: existing?.id,
      revision: existing?.revision,
      category: selectedCat,
      name: finalName,
      balance_yuan: fd.get("balance_yuan"),
      daily_pnl_yuan: fd.get("daily_pnl_yuan"),
      auto_sync: autoSyncCheck.checked,
      ticker: tickerInput.value.trim(),
      shares: sharesInput.value || "0",
    };

    try {
      await apiFetch("/api/fund-accounts", {
        method: isEdit ? "PUT" : "POST",
        body: reqPayload,
      });
      if (shouldContinue && !isEdit) {
        showToast(`已添加「${finalName}」，可继续录入下一只`);
        nameInput.value = "";
        balanceInput.value = "0";
        pnlInput.value = "0";
        tickerInput.value = "";
        sharesInput.value = "";
        quotePreviewMount.innerHTML = "";
        lastPreviewQuote = null;
        setModalDirty(false);
        resetModalRequestKey();
        await appActions.refreshDashboard();
        if (autoSyncCheck.checked) {
          tickerInput.focus();
        } else {
          nameInput.focus();
        }
      } else {
        closeModal();
        showToast(isEdit ? "资金账户已更新" : "已添加资金账户");
        await appActions.refreshDashboard();
      }
    } catch (err) {
      errEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
    }
  });

  if (!isEdit) {
    const singleForm = document.getElementById("fund-form");
    const batchForm = document.getElementById("fund-batch-form");
    const batchCancelBtn = document.getElementById("batch-cancel");
    if (batchCancelBtn) {
      batchCancelBtn.addEventListener("click", requestCloseModal);
    }
    modalRoot.querySelectorAll("[data-fund-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-fund-mode");
        modalRoot.querySelectorAll("[data-fund-mode]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        if (mode === "batch") {
          singleForm.style.display = "none";
          batchForm.style.display = "flex";
          document.getElementById("fund-batch-text")?.focus();
        } else {
          batchForm.style.display = "none";
          singleForm.style.display = "grid";
        }
      });
    });

    bindSafeSubmit(
      batchForm,
      async () => {
        const batchErr = document.getElementById("batch-err");
        batchErr.innerHTML = "";
        const rawText = document.getElementById("fund-batch-text").value || "";
        const batchCat = document.getElementById("fund-batch-cat").value;
        const lines = rawText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length === 0) {
          batchErr.innerHTML = `<div class="error-box">请每行输入一条持仓，例如：005827 15000</div>`;
          return;
        }
        const items = lines.map((line) => {
          const parts = line.split(/[\s,，\t]+/).filter(Boolean);
          return {
            ticker: parts[0] || "",
            shares: parts[1],
            name: parts.slice(2).join(" "),
          };
        });
        try {
          const res = await apiFetch("/api/fund-accounts/batch", {
            method: "POST",
            body: { category: batchCat, items },
          });
          if (res.failedCount > 0 && res.createdCount === 0) {
            batchErr.innerHTML = `<div class="error-box">${escapeHtml(
              res.failed.map((f) => `${f.ticker}: ${f.reason}`).join("；")
            )}</div>`;
            return;
          }
          closeModal();
          showToast(
            res.failedCount > 0
              ? `已批量添加 ${res.createdCount} 只，${res.failedCount} 只格式或代码有误已跳过`
              : `已成功批量添加 ${res.createdCount} 只持仓并同步最新估值`
          );
          await appActions.refreshDashboard();
        } catch (err) {
          batchErr.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
        }
      },
      "正在批量查价并保存…"
    );
  }
}

// 7.3 信用卡与信用负债弹窗
export function openCreditModal(existing = null) {
  const isEdit = Boolean(existing);
  const cat = existing?.category || "credit_card";

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel entry-panel">
        <div class="modal-header">
          <h3 class="modal-title">${isEdit ? "编辑信用/负债账户" : "添加信用卡或负债"}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="credit-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">负债类型</label>
            <select class="select" name="category" id="credit-cat-select">
              <option value="credit_card" ${cat === "credit_card" ? "selected" : ""}>银行信用卡</option>
              <option value="huabei" ${cat === "huabei" ? "selected" : ""}>花呗</option>
              <option value="baitiao" ${cat === "baitiao" ? "selected" : ""}>京东白条</option>
              <option value="other" ${cat === "other" ? "selected" : ""}>其他信用负债</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" id="credit-bank-label">选择发卡银行</label>
            <select class="select" id="credit-bank-select"></select>
          </div>
          <div class="form-field full" id="credit-custom-bank-wrap" style="display:none;">
            <label class="form-label">自定义银行或平台名称</label>
            <input class="input" id="credit-custom-bank-input" value="${escapeHtml(
              existing?.bank_or_platform || ""
            )}" placeholder="请输入银行或平台名称" />
          </div>
          <div class="form-field full">
            <label class="form-label">卡片备注（请勿填写完整卡号）</label>
            <input class="input" name="card_alias" value="${escapeHtml(
              existing?.card_alias || ""
            )}" placeholder="如：经典白 · 尾号8821" />
            <span class="form-hint">安全红线：请勿录入完整银行卡号、CVV、密码或验证码。</span>
          </div>
          <div class="form-field" id="credit-limit-wrap">
            <label class="form-label">授权额度（元，仅展示）</label>
            <input class="input num" id="credit-limit-input" name="credit_limit_yuan" value="${
              existing ? centsToInputYuan(existing.credit_limit_cents) : ""
            }" placeholder="如 50000" />
            <span class="form-hint">卡片固定总额度，不计入负债或资产</span>
          </div>
          <div class="form-field" id="credit-remaining-wrap">
            <label class="form-label">剩余额度（元，云闪付可用额度）</label>
            <input class="input num" id="credit-remaining-input" name="remaining_limit_yuan" value="${
              existing ? centsToInputYuan(existing.remaining_limit_cents) : ""
            }" placeholder="如 46500" />
            <span class="form-hint">系统将按「授权额度 − 剩余额度」自动算出欠款</span>
          </div>
          <div class="form-field full" id="credit-calc-preview" style="padding:10px 13px;border-radius:10px;background:var(--surface-subtle);border:1px solid var(--border);font-size:12.5px;"></div>
          <div class="form-field full" id="credit-debt-wrap" style="display:none;">
            <label class="form-label">当前欠款（元）</label>
            <input class="input num" id="credit-debt-input" name="current_debt_yuan" value="${
              existing ? centsToInputYuan(existing.current_debt_cents) : "0"
            }" placeholder="0.00" />
          </div>
          <div id="modal-err" class="form-field full"></div>
          <div class="modal-footer" style="margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存负债账户</button>
          </div>
        </form>
      </div>
    </div>
  `;

  bindModalDismiss();
  const catSelect = document.getElementById("credit-cat-select");
  const bankLabel = document.getElementById("credit-bank-label");
  const bankSelect = document.getElementById("credit-bank-select");
  const customWrap = document.getElementById("credit-custom-bank-wrap");
  const customInput = document.getElementById("credit-custom-bank-input");
  const limitWrap = document.getElementById("credit-limit-wrap");
  const limitInput = document.getElementById("credit-limit-input");
  const remainingWrap = document.getElementById("credit-remaining-wrap");
  const remainingInput = document.getElementById("credit-remaining-input");
  const calcPreview = document.getElementById("credit-calc-preview");
  const debtWrap = document.getElementById("credit-debt-wrap");

  function updateDebtPreview() {
    if (catSelect.value !== "credit_card") return;
    const lim = parseYuanPreviewCents(limitInput.value);
    const rem = parseYuanPreviewCents(remainingInput.value);
    if (lim === null || rem === null) {
      calcPreview.innerHTML = `<span class="text-muted">填写「授权额度」与「剩余额度」后，此处自动计算并展示当前欠款</span>`;
      return;
    }
    const debt = Math.max(0, lim - rem);
    const overflow = Math.max(0, rem - lim);
    if (overflow > 0) {
      calcPreview.innerHTML = `自动算得当前欠款：<strong class="num">¥0.00</strong> <span class="text-muted num">（剩余额度超出授信 ${formatMoney(
        overflow
      )}，${existing?.ledger_since ? "计入溢缴款" : "按 0 欠款计入"}）</span>`;
    } else {
      calcPreview.innerHTML = `自动算得当前欠款：<strong class="num ${
        debt > 0 ? "text-loss" : ""
      }">${formatMoney(debt)}</strong> <span class="text-subtle num">（= 授权额度 ${formatMoney(
        lim
      )} − 剩余额度 ${formatMoney(rem)}）</span>`;
    }
  }

  function populateBankOptions(isInitial = false) {
    const v = catSelect.value;
    const isCard = v === "credit_card";
    limitWrap.style.display = isCard ? "flex" : "none";
    remainingWrap.style.display = isCard ? "flex" : "none";
    calcPreview.style.display = isCard ? "block" : "none";
    debtWrap.style.display = isCard ? "none" : "flex";
    limitInput.required = isCard;
    remainingInput.required = isCard;

    let presets = [];
    if (v === "credit_card") {
      bankLabel.textContent = "选择发卡银行";
      presets = COMMON_BANKS;
    } else if (v === "huabei") {
      bankLabel.textContent = "平台名称";
      presets = ["花呗"];
    } else if (v === "baitiao") {
      bankLabel.textContent = "平台名称";
      presets = ["京东白条"];
    } else {
      bankLabel.textContent = "选择信用平台";
      presets = OTHER_CREDIT_PLATFORMS;
    }

    const currentVal = isInitial ? existing?.bank_or_platform || "" : "";
    const inPresets = !currentVal || presets.includes(currentVal);

    bankSelect.innerHTML =
      presets
        .map(
          (item) =>
            `<option value="${escapeHtml(item)}" ${
              currentVal === item ? "selected" : ""
            }>${escapeHtml(item)}</option>`
        )
        .join("") +
      `<option value="__custom__" ${!inPresets ? "selected" : ""}>${
        v === "credit_card" ? "其他银行（手动输入）…" : "其他平台（手动输入）…"
      }</option>`;

    syncCustomInput();
    updateDebtPreview();
  }

  function syncCustomInput() {
    const isCustom = bankSelect.value === "__custom__";
    customWrap.style.display = isCustom ? "flex" : "none";
    if (isCustom && !customInput.value) {
      customInput.focus();
    }
  }

  if (existing?.ledger_since) {
    catSelect.disabled = true;
    limitInput.readOnly = remainingInput.readOnly = document.getElementById("credit-debt-input").readOnly = true;
  }
  populateBankOptions(true);
  catSelect.addEventListener("change", () => {
    customInput.value = "";
    populateBankOptions(false);
  });
  bankSelect.addEventListener("change", syncCustomInput);
  limitInput.addEventListener("input", updateDebtPreview);
  remainingInput.addEventListener("input", updateDebtPreview);

  bindSafeSubmit(document.getElementById("credit-form"), async (e) => {
    const fd = new FormData(e.target);
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";

    const finalBank =
      bankSelect.value === "__custom__" ? customInput.value.trim() : bankSelect.value;
    if (!finalBank) {
      errEl.innerHTML = `<div class="error-box">请选择或填写银行/平台名称</div>`;
      return;
    }

    const selectedCat = catSelect.value;
    const payloadBody = {
      id: existing?.id,
      revision: existing?.revision,
      category: selectedCat,
      bank_or_platform: finalBank,
      card_alias: fd.get("card_alias"),
    };

    if (selectedCat === "credit_card") {
      payloadBody.credit_limit_yuan = fd.get("credit_limit_yuan");
      payloadBody.remaining_limit_yuan = fd.get("remaining_limit_yuan");
    } else {
      payloadBody.current_debt_yuan = fd.get("current_debt_yuan");
    }

    try {
      await apiFetch("/api/credit-accounts", {
        method: isEdit ? "PUT" : "POST",
        body: payloadBody,
      });
      closeModal();
      showToast(isEdit ? "信用账户已更新" : "已添加信用账户");
      await appActions.refreshDashboard();
    } catch (err) {
      errEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
    }
  });
}
