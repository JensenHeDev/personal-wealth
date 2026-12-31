import { t } from "../i18n.js";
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
  if (state.masked) return showToast(t("forms.showAmountsToReviewDiscrepancies"), true);
  const { fundAccounts, creditAccounts, today } = state.dashboard;
  const batchId = newBusinessId();

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel entry-panel wide">
        <div class="modal-header">
          <h3 class="modal-title">${t("forms.dailyBalanceCheck")}</h3>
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
                    <input class="input input-sm num" aria-label="${escapeHtml(f.name)} ${t("forms.actualBalance")}" data-qfund-bal="${
                      f.id
                    }" value="${centsToInputYuan(f.balance_cents)}" placeholder="${t("forms.currentBalance")}" />
                  </div>
                  <div>
                    ${
                      hasPnl
                        ? `<input class="input input-sm num" aria-label="${escapeHtml(f.name)} ${t("forms.dailyReturn")}" data-qfund-pnl="${
                            f.id
                          }" value="${centsToInputYuan(
                            f.daily_pnl_cents
                          )}" placeholder="${t("forms.dailyReturnLabel")}" />`
                        : `<span class="text-subtle" style="font-size:12px;padding-left:6px;">${f.ledger_since ? t("forms.postingEnabledEnterActualBalance") : t("forms.noDailyReturn")}</span>`
                    }
                  </div>
                </div>
              `;
            };
            return `
              <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px;">
                ${t("forms.manualAccounts")}${manualFunds.length} ${t("forms.accountsCny")}
              </div>
              <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:18px;">
                ${
                  manualFunds.length > 0
                    ? manualFunds.map(renderQuickFundRow).join("")
                    : `<div class="text-subtle" style="font-size:12px;">${t("forms.allInvestmentAccountsUpdatePrices")}</div>`
                }
              </div>

              <div style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px;">
                ${t("forms.creditAndDebtCnyFor")}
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
                          ${isCard ? t("forms.enterAvailableCredit") : t("forms.enterDebt")}
                        </span>
                      </div>
                      <div>
                        ${
                          isCard
                            ? `<input class="input input-sm num" aria-label="${escapeHtml(c.bank_or_platform)} ${t("forms.availableCredit")}" data-qcredit-rem="${
                                c.id
                              }" data-qcredit-limit="${
                                c.credit_limit_cents
                              }" value="${centsToInputYuan(
                                c.remaining_limit_cents
                              )}" placeholder="${t("forms.availableToSpend")}" />`
                            : `<input class="input input-sm num" aria-label="${escapeHtml(c.bank_or_platform)} ${t("accounts.outstanding")}" data-qcredit-debt="${
                                c.id
                              }" value="${centsToInputYuan(
                                c.current_debt_cents
                              )}" placeholder="${t("accounts.outstanding")}" />`
                        }
                      </div>
                      <div class="text-subtle num" style="font-size:12px;padding-left:4px;" data-qcredit-preview="${
                        c.id
                      }">
                        ${
                          isCard && c.ledger_since ? t("forms.postingEnabledCheckAvailableCredit") : isCard
                            ? `${t("accounts.limit")} ${formatMoney(c.credit_limit_cents)} ${t("forms.debt")} <strong class="${
                                c.current_debt_cents > 0 ? "text-loss" : ""
                              }">${formatMoney(c.current_debt_cents)}</strong>`
                            : t("forms.addedToDebt")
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
                        <span>${t("forms.linkedHoldings")}${autoFunds.length} ${t("forms.holdingsExpandToAdjust")}</span>
                        <button type="button" class="btn btn-secondary btn-sm" id="btn-quick-sync-market" style="padding:3px 9px;font-size:12px;">
                          ${icons.refresh} ${t("forms.refreshPrices")}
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
            <span>${t("forms.saveTodaysSnapshotWithThe")}</span>
          </label>

          <div id="modal-err" style="margin-top:10px;"></div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="modal-cancel">${t("dialog.cancel")}</button>
            <button type="submit" class="btn btn-primary">${t("forms.saveAllChanges")}</button>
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
        showToast(t("forms.saveYourChangesBeforeUpdating"), true);
        return;
      }
      quickSyncBtn.disabled = true;
      quickSyncBtn.textContent = t("forms.updating");
      try {
        const res = await apiFetch("/api/market/sync", { method: "POST", body: { force: true, revisions: Object.fromEntries(fundAccounts.map(f=>[f.id,f.revision])) } });
        showToast(`${t("accounts.updatedLabel")} ${res.synced}/${res.total} ${t("accounts.quotes")}` + (res.failed ? ` ${t("forms.somePricesNeedReview")}` : ""), !!res.failed);
        await appActions.refreshDashboard();
        openQuickCheckinModal();
      } catch (err) {
        showToast(err.message, true);
        quickSyncBtn.disabled = false;
        quickSyncBtn.innerHTML = `${icons.refresh} ${t("forms.refreshPrices")}`;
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
        previewEl.innerHTML = `${t("accounts.limit")} ${formatMoney(limitCents)} ${t("forms.enterAvailableCreditLabel")}`;
        return;
      }
      const debtCents = Math.max(0, limitCents - remCents);
      previewEl.innerHTML = `${t("accounts.limit")} ${formatMoney(limitCents)} ${t("forms.debt")} <strong class="${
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
      input.placeholder = t("forms.enterOverpaymentsAsNegativeValues");
    }
    const box = document.createElement("div");
    box.className = "checkin-diff";
    box.innerHTML = `<strong aria-live="polite"></strong>
      <label>${t("forms.explainTheDifference")}<select class="select" data-claim>
        <option value="">${t("forms.chooseAnAction")}</option><option value="missing">${t("forms.missingTransaction")}</option>
        <option value="adjustment">${t("forms.balanceAdjustmentExcludeFromTransactions")}</option>
      </select></label>
      <label data-category>${t("entry.expenseCategory")}<select class="select">${Object.entries(EXPENSE_CATEGORY_LABELS)
        .map(([key, name]) => `<option value="${key}" ${key === "other" ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select></label>
      <label>${t("forms.reasonForDifference")}<input class="input" placeholder="${t("forms.eGMissedLunchOr")}" maxlength="160"></label>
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
        hint.textContent = amount == null ? t("forms.enterTheActualAmount") : actual < 0 ? `${t("forms.overpayment")} ` + formatMoney(-actual) : `${t("accounts.debt")} ` + formatMoney(actual);
      }
      box.hidden = amount === null || !diff;
      choice.required = note.required = !box.hidden;
      const expense = credit || diff < 0;
      const onlyAdjust = credit && diff < 0;
      choice.options[1].disabled = onlyAdjust;
      if (onlyAdjust && choice.value === "missing") choice.value = "";
      choice.options[1].textContent = expense ? t("forms.missingExpenseIncludeInSpending") : t("forms.missingIncomeIncludeInIncome");
      box.querySelector("strong").textContent = (credit ? `${t("forms.recordedDebt")} ` : `${t("forms.recordedBalance")} `) + formatMoney(before) +
        ` ${t("forms.actual")} ` + formatMoney(actual) + ` ${t("forms.difference")} ` + formatMoney(diff, { showSign: true });
      category.hidden = choice.value !== "missing" || !expense;
      box.querySelector("small").textContent = onlyAdjust ? t("forms.forRepaymentsOrRefundsCancel")
        : t("forms.bothBalancesAndTheExplanation");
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
      showToast(saveSnapshot ? t("forms.balancesAndTodaysSnapshotUpdated") : t("forms.balancesUpdated"));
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
              detail.textContent = (row.name || row.bank_or_platform) + ` ${t("forms.entered")} ` + actual + ` ${t("forms.cnyLatestValue")} ` + formatMoney(value);
              errEl.append(detail);
            }
          }
        }
        const reload = document.createElement("button");
        reload.type = "button";
        reload.className = "btn btn-secondary";
        reload.textContent = t("forms.discardChangesAndReload");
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
  const debitOptions = COMMON_BANKS.map((b) => `${b}${t("seed.debit")}`);

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel entry-panel">
        <div class="modal-header">
          <h3 class="modal-title">${isEdit ? t("forms.editAccount") : t("forms.addAccount")}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        ${
          !isEdit
            ? `<div class="segmented full" style="margin-bottom:16px;" role="tablist">
                <button type="button" class="segmented-btn active" data-fund-mode="single">${t("forms.singleAccount")}</button>
                <button type="button" class="segmented-btn" data-fund-mode="batch">${t("forms.importFundsOrStocks")}</button>
              </div>`
            : ""
        }
        <form id="fund-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">${t("forms.accountType")}</label>
            <select class="select" name="category" id="fund-cat-select">
              <option value="stock" ${cat === "stock" ? "selected" : ""}>${t("seed.stock")}</option>
              <option value="fund" ${cat === "fund" ? "selected" : ""}>${t("forms.alipayFunds")}</option>
              <option value="debit_card" ${cat === "debit_card" ? "selected" : ""}>${t("seed.debit")}</option>
              <option value="wechat_pay" ${cat === "wechat_pay" ? "selected" : ""}>${t("seed.wechat")}</option>
              <option value="other" ${cat === "other" ? "selected" : ""}>${t("forms.otherCashAccount")}</option>
            </select>
          </div>
          <div class="form-field" id="fund-bank-select-wrap">
            <label class="form-label">${t("forms.debitCardBank")}</label>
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
              }>${t("forms.otherBankCustomName")}</option>
            </select>
          </div>
          <div class="form-field" id="fund-name-input-wrap">
            <label class="form-label">${t("forms.accountName")}</label>
            <input class="input" id="fund-name-input" value="${escapeHtml(
              existing?.name || ""
            )}" placeholder="${t("forms.eGBrokerageOrPayroll")}" />
          </div>
          <div class="form-field">
            <label class="form-label">${t("forms.currentBalanceCny")}</label>
            <input class="input num" name="balance_yuan" required value="${
              existing ? centsToInputYuan(existing.balance_cents) : "0"
            }" placeholder="0.00" />
          </div>
          <div class="form-field" id="fund-pnl-wrap">
            <label class="form-label">${t("forms.dailyReturnCnyPositiveOr")}</label>
            <input class="input num" name="daily_pnl_yuan" id="fund-pnl-input" value="${
              existing ? centsToInputYuan(existing.daily_pnl_cents) : "0"
            }" placeholder="${t("forms.eG32050Or")}" />
          </div>
          <div class="form-field full" id="fund-autosync-wrap" style="display:none;">
            <div class="auto-sync-panel">
              <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--ink);cursor:pointer;">
                <input type="checkbox" id="fund-autosync-check" name="auto_sync" ${
                  Number(existing?.auto_sync) === 1 ? "checked" : ""
                } />
                <span>${t("forms.updatePricesAutomaticallyForA")}</span>
              </label>
              <div class="text-subtle" style="font-size:12px;margin-top:4px;">
                ${t("forms.linkA6DigitTicker")}
              </div>
              <div id="fund-autosync-fields" style="display:none;margin-top:12px;">
                <div class="form-grid">
                  <div class="form-field">
                    <label class="form-label" id="fund-ticker-label" for="fund-ticker-input">${t("forms.stockEtfTicker")}</label>
                    <div style="display:flex;gap:6px;">
                      <input class="input num" id="fund-ticker-input" name="ticker" value="${escapeHtml(
                        existing?.ticker || ""
                      )}" placeholder="${t("forms.eG510300600519")}" />
                      <button type="button" class="btn btn-secondary btn-sm" id="btn-lookup-quote" style="white-space:nowrap;">
                        ${icons.search} ${t("forms.getPrice")}
                      </button>
                    </div>
                  </div>
                  <div class="form-field">
                    <label class="form-label" id="fund-shares-label" for="fund-shares-input">${t("forms.sharesUnits")}</label>
                    <input class="input num" id="fund-shares-input" name="shares" inputmode="decimal" value="${
                      existing?.shares_micros ? decimal(existing.shares_micros) : ""
                    }" placeholder="${t("forms.eG1000")}" />
                  </div>
                </div>
                <div id="quote-preview-mount"></div>
              </div>
            </div>
          </div>
          <div id="modal-err" class="form-field full"></div>
          <div class="modal-footer" style="margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">${t("dialog.cancel")}</button>
            ${
              !isEdit
                ? `<button type="button" class="btn btn-secondary" id="btn-save-and-continue">${t("forms.saveAndAddAnother")}</button>`
                : ""
            }
            <button type="submit" class="btn btn-primary">${t("forms.saveAccount")}</button>
          </div>
        </form>
        ${
          !isEdit
            ? `<form id="fund-batch-form" style="display:none;flex-direction:column;gap:12px;">
                <div class="form-field">
                  <label class="form-label">${t("forms.importType")}</label>
                  <select class="select" name="batch_category" id="fund-batch-cat">
                    <option value="fund" selected>${t("forms.alipayMutualFunds")}</option>
                    <option value="stock">${t("forms.aSharesEtfs")}</option>
                  </select>
                </div>
                <div class="form-field">
                  <label class="form-label">${t("forms.oneHoldingPerLineEnter")}</label>
                  <textarea class="input num" id="fund-batch-text" rows="7" style="min-height:150px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;line-height:1.6;" placeholder="005827 15000&#10;161725 20000&#10;006479 6038.84"></textarea>
                  <div class="text-subtle" style="font-size:12px;margin-top:4px;">
                    ${t("forms.theLatestPricesAndNames")}
                  </div>
                </div>
                <div id="batch-err"></div>
                <div class="modal-footer" style="margin-top:4px;">
                  <button type="button" class="btn btn-secondary" id="batch-cancel">${t("dialog.cancel")}</button>
                  <button type="submit" class="btn btn-primary">${t("forms.getPricesAndSaveAll")}</button>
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
    hint.textContent = t("forms.useTransactionsOrReversalsTo");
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
        tickerLabel.textContent = t("forms.alipayMutualFundCode6");
        tickerInput.placeholder = t("forms.eG005827110011");
        sharesLabel.textContent = t("forms.unitsHeld");
      } else {
        tickerLabel.textContent = t("forms.aShareEtfTicker6");
        tickerInput.placeholder = t("forms.eG510300600519");
        sharesLabel.textContent = t("forms.sharesHeld");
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
      showToast(t("forms.enterA6DigitStock"), true);
      return;
    }
    lookupBtn.disabled = true;
    lookupBtn.textContent = t("entry.searching");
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
      lookupBtn.innerHTML = `${icons.search} ${t("forms.getPrice")}`;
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
      errEl.innerHTML = `<div class="error-box">${t("forms.enterAnAccountName")}</div>`;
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
        showToast(`${t("forms.added")}${finalName}${t("forms.youCanAddAnother")}`);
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
        showToast(isEdit ? t("forms.accountUpdated") : t("forms.accountAdded"));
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
          batchErr.innerHTML = `<div class="error-box">${t("forms.enterOneHoldingPerLine")}</div>`;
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
              ? `${t("forms.addedLabel")} ${res.createdCount} ${t("forms.holdings")}${res.failedCount} ${t("forms.skippedDueToFormatOr")}`
              : `${t("forms.addedLabelText")} ${res.createdCount} ${t("forms.holdingsAndUpdatedPrices")}`
          );
          await appActions.refreshDashboard();
        } catch (err) {
          batchErr.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
        }
      },
      t("forms.gettingPricesAndSaving")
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
          <h3 class="modal-title">${isEdit ? t("forms.editCreditOrDebt") : t("forms.addCardOrDebt")}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="credit-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">${t("forms.debtType")}</label>
            <select class="select" name="category" id="credit-cat-select">
              <option value="credit_card" ${cat === "credit_card" ? "selected" : ""}>${t("forms.bankCreditCard")}</option>
              <option value="huabei" ${cat === "huabei" ? "selected" : ""}>${t("seed.huabei")}</option>
              <option value="baitiao" ${cat === "baitiao" ? "selected" : ""}>${t("seed.jd")}</option>
              <option value="other" ${cat === "other" ? "selected" : ""}>${t("forms.otherCredit")}</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" id="credit-bank-label">${t("forms.cardIssuer")}</label>
            <select class="select" id="credit-bank-select"></select>
          </div>
          <div class="form-field full" id="credit-custom-bank-wrap" style="display:none;">
            <label class="form-label">${t("forms.customBankOrProviderName")}</label>
            <input class="input" id="credit-custom-bank-input" value="${escapeHtml(
              existing?.bank_or_platform || ""
            )}" placeholder="${t("forms.enterABankOrProvider")}" />
          </div>
          <div class="form-field full">
            <label class="form-label">${t("forms.cardNoteOmitTheFull")}</label>
            <input class="input" name="card_alias" value="${escapeHtml(
              existing?.card_alias || ""
            )}" placeholder="${t("forms.eGPlatinumEnds8821")}" />
            <span class="form-hint">${t("forms.neverEnterFullCardNumbers")}</span>
          </div>
          <div class="form-field" id="credit-limit-wrap">
            <label class="form-label">${t("forms.creditLimitCnyDisplayOnly")}</label>
            <input class="input num" id="credit-limit-input" name="credit_limit_yuan" value="${
              existing ? centsToInputYuan(existing.credit_limit_cents) : ""
            }" placeholder="${t("forms.eG50000")}" />
            <span class="form-hint">${t("forms.fixedLimitExcludedFromAssets")}</span>
          </div>
          <div class="form-field" id="credit-remaining-wrap">
            <label class="form-label">${t("forms.availableCreditCnyAsShown")}</label>
            <input class="input num" id="credit-remaining-input" name="remaining_limit_yuan" value="${
              existing ? centsToInputYuan(existing.remaining_limit_cents) : ""
            }" placeholder="${t("forms.eG46500")}" />
            <span class="form-hint">${t("forms.debtIsTheCreditLimit")}</span>
          </div>
          <div class="form-field full" id="credit-calc-preview" style="padding:10px 13px;border-radius:10px;background:var(--surface-subtle);border:1px solid var(--border);font-size:12.5px;"></div>
          <div class="form-field full" id="credit-debt-wrap" style="display:none;">
            <label class="form-label">${t("forms.currentDebtCny")}</label>
            <input class="input num" id="credit-debt-input" name="current_debt_yuan" value="${
              existing ? centsToInputYuan(existing.current_debt_cents) : "0"
            }" placeholder="0.00" />
          </div>
          <div id="modal-err" class="form-field full"></div>
          <div class="modal-footer" style="margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">${t("dialog.cancel")}</button>
            <button type="submit" class="btn btn-primary">${t("forms.saveDebtAccount")}</button>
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
      calcPreview.innerHTML = `<span class="text-muted">${t("forms.enterTheCreditLimitAnd")}</span>`;
      return;
    }
    const debt = Math.max(0, lim - rem);
    const overflow = Math.max(0, rem - lim);
    if (overflow > 0) {
      calcPreview.innerHTML = `${t("forms.calculatedDebt")}<strong class="num">¥0.00</strong> <span class="text-muted num">${t("forms.availableCreditExceedsTheLimit")} ${formatMoney(
        overflow
      )}，${existing?.ledger_since ? t("forms.countedAsOverpayment") : t("forms.countedAsZeroDebt")}）</span>`;
    } else {
      calcPreview.innerHTML = `${t("forms.calculatedDebt")}<strong class="num ${
        debt > 0 ? "text-loss" : ""
      }">${formatMoney(debt)}</strong> <span class="text-subtle num">${t("forms.limit")} ${formatMoney(
        lim
      )} ${t("forms.availableCreditLabel")} ${formatMoney(rem)}）</span>`;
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
      bankLabel.textContent = t("forms.cardIssuer");
      presets = COMMON_BANKS;
    } else if (v === "huabei") {
      bankLabel.textContent = t("forms.provider");
      presets = [t("seed.huabei")];
    } else if (v === "baitiao") {
      bankLabel.textContent = t("forms.provider");
      presets = [t("seed.jd")];
    } else {
      bankLabel.textContent = t("forms.chooseAProvider");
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
        v === "credit_card" ? t("forms.otherBankEnterName") : t("forms.otherProviderEnterName")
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
      errEl.innerHTML = `<div class="error-box">${t("forms.selectOrEnterABank")}</div>`;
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
      showToast(isEdit ? t("forms.creditAccountUpdated") : t("forms.creditAccountAdded"));
      await appActions.refreshDashboard();
    } catch (err) {
      errEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
    }
  });
}
