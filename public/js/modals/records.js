import { apiFetch } from "../api.js";
import {
  EXPENSE_CATEGORY_LABELS,
  WOOL_STATUS_LABELS,
  WOOL_TYPE_LABELS,
  centsToInputYuan,
  escapeHtml,
  parseYuanPreviewCents,
} from "../format.js";
import { icons } from "../icons.js";
import { appActions, state } from "../state.js";
import { bindModalDismiss, bindSafeSubmit, closeModal, modalRoot, showToast } from "../ui.js";

export function openWoolModal(existing = null, defaultDate = "") {
  const isEdit = Boolean(existing?.id);
  const type = existing?.type || "instant_discount";
  const status = existing?.status || "pending";
  const dateVal = existing?.record_date || defaultDate || state.dashboard.today;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel">
        <div class="modal-header">
          <h3 class="modal-title">${isEdit ? "编辑薅羊毛记录" : "新增薅羊毛记录"}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="wool-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">日期</label>
            <input type="date" class="input num" name="record_date" required value="${escapeHtml(
              dateVal
            )}" />
          </div>
          <div class="form-field">
            <label class="form-label">类型</label>
            <select class="select" name="type">
              <option value="instant_discount" ${
                type === "instant_discount" ? "selected" : ""
              }>微信/银行立减金</option>
              <option value="coupon" ${type === "coupon" ? "selected" : ""}>优惠券/消费券</option>
              <option value="resale" ${type === "resale" ? "selected" : ""}>买卖转售套利</option>
              <option value="cashback" ${type === "cashback" ? "selected" : ""}>返现/红包</option>
              <option value="other" ${type === "other" ? "selected" : ""}>其他羊毛</option>
            </select>
          </div>
          <div class="form-field full">
            <label class="form-label">项目 / 物品名称</label>
            <input class="input" name="item_name" required value="${escapeHtml(
              existing?.item_name || ""
            )}" placeholder="如：工行微信立减金 10 元、茅台冰淇淋转卖" />
          </div>
          <div class="form-field">
            <label class="form-label">实际现金成本（元）</label>
            <input class="input num" name="cost_yuan" value="${
              existing ? centsToInputYuan(existing.cost_cents) : "0"
            }" placeholder="0.00" />
          </div>
          <div class="form-field">
            <label class="form-label">优惠券/立减金面值（元）</label>
            <input class="input num" name="face_value_yuan" value="${
              existing ? centsToInputYuan(existing.face_value_cents) : "0"
            }" placeholder="标称面值，未兑现不当现金" />
          </div>
          <div class="form-field">
            <label class="form-label">当前状态</label>
            <select class="select" name="status" id="wool-status-select">
              <option value="pending" ${
                status === "pending" ? "selected" : ""
              }>未售出 / 未兑现</option>
              <option value="sold" ${
                status === "sold" ? "selected" : ""
              }>已售出 / 已兑现</option>
              <option value="expired" ${
                status === "expired" ? "selected" : ""
              }>已过期 / 作废</option>
            </select>
          </div>
          <div class="form-field" id="wool-income-wrap">
            <label class="form-label">实际变现收入/抵扣额（元）</label>
            <input class="input num" name="actual_income_yuan" value="${
              existing ? centsToInputYuan(existing.actual_income_cents) : "0"
            }" placeholder="已落袋/实际兑现价值" />
          </div>
          <div class="form-field full">
            <label class="form-label">备注（可选）</label>
            <input class="input" name="note" value="${escapeHtml(
              existing?.note || ""
            )}" placeholder="如：满50可用，闲鱼已回款" />
          </div>
          <div id="modal-err" class="form-field full"></div>
          <div class="modal-footer form-field full" style="margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存记录</button>
          </div>
        </form>
      </div>
    </div>
  `;

  bindModalDismiss();
  const statusSelect = document.getElementById("wool-status-select");
  const incomeWrap = document.getElementById("wool-income-wrap");
  function syncIncomeVisibility() {
    incomeWrap.style.display = statusSelect.value === "sold" ? "flex" : "none";
  }
  syncIncomeVisibility();
  statusSelect.addEventListener("change", syncIncomeVisibility);

  bindSafeSubmit(document.getElementById("wool-form"), async (e) => {
    const fd = new FormData(e.target);
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";
    const payload = {
      id: existing?.id,
      record_date: String(fd.get("record_date") || ""),
      type: String(fd.get("type") || "other"),
      item_name: String(fd.get("item_name") || "").trim(),
      cost_yuan: String(fd.get("cost_yuan") || "0").trim(),
      face_value_yuan: String(fd.get("face_value_yuan") || "0").trim(),
      status: String(fd.get("status") || "pending"),
      actual_income_yuan: String(fd.get("actual_income_yuan") || "0").trim(),
      note: String(fd.get("note") || "").trim(),
    };
    if (!payload.item_name) {
      errEl.innerHTML = `<div class="error-box">请填写项目或物品名称</div>`;
      return;
    }
    const costCents = Math.max(0, parseYuanPreviewCents(payload.cost_yuan) ?? 0);
    const faceCents = Math.max(0, parseYuanPreviewCents(payload.face_value_yuan) ?? 0);
    const incCents = Math.max(0, parseYuanPreviewCents(payload.actual_income_yuan) ?? 0);
    const pnlCents =
      payload.status === "sold"
        ? incCents - costCents
        : payload.status === "expired"
        ? -costCents
        : 0;

    const prevWools = state.dashboard?.woolRecords ? [...state.dashboard.woolRecords] : [];
    if (state.dashboard?.woolRecords) {
      const optRow = {
        id: isEdit ? existing.id : -Date.now(),
        record_date: payload.record_date,
        type: payload.type,
        item_name: payload.item_name,
        cost_cents: costCents,
        face_value_cents: faceCents,
        status: payload.status,
        actual_income_cents: incCents,
        actual_pnl_cents: pnlCents,
        note: payload.note,
      };
      state.dashboard.woolRecords = isEdit
        ? prevWools.map((r) => (r.id === existing.id ? { ...r, ...optRow } : r))
        : [optRow, ...prevWools];
    }

    closeModal();
    showToast(isEdit ? "羊毛记录已更新" : "已添加羊毛记录");
    if (state.activeTab === "wool") {
      const tabEl = document.getElementById("tab-content");
      if (tabEl) {
        import("../views/wool.js").then(({ renderWoolTab }) => renderWoolTab(tabEl));
      }
    }

    try {
      await apiFetch("/api/wool-records", {
        method: isEdit ? "PUT" : "POST",
        body: payload,
      });
      await appActions.refreshDashboard();
    } catch (err) {
      if (state.dashboard) state.dashboard.woolRecords = prevWools;
      showToast(err.message, true);
      await appActions.refreshDashboard();
    }
  });
}

// 7.5 囤货物品弹窗
export function openStockpileModal(existing = null) {
  const isEdit = Boolean(existing);

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel">
        <div class="modal-header">
          <h3 class="modal-title">${isEdit ? "编辑囤货物品" : "添加囤货物品"}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="stockpile-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label">物品名称</label>
            <input class="input" name="name" required value="${escapeHtml(
              existing?.name || ""
            )}" placeholder="如：猫粮、金条、护肤品、纸巾" />
          </div>
          <div class="form-field">
            <label class="form-label">数量</label>
            <input type="number" step="any" min="0" class="input num" name="quantity" required value="${
              existing ? existing.quantity : 1
            }" />
          </div>
          <div class="form-field">
            <label class="form-label">单位</label>
            <input class="input" name="unit" value="${escapeHtml(
              existing?.unit || "件"
            )}" placeholder="件 / 盒 / 克 / 瓶" />
          </div>
          <div class="form-field">
            <label class="form-label">成本单价（元）</label>
            <input class="input num" name="cost_unit_price_yuan" required value="${
              existing ? centsToInputYuan(existing.cost_unit_price_cents) : "0"
            }" placeholder="买入单价" />
          </div>
          <div class="form-field">
            <label class="form-label">当前计价单价（元）</label>
            <input class="input num" name="current_unit_price_yuan" value="${
              existing ? centsToInputYuan(existing.current_unit_price_cents) : ""
            }" placeholder="留空默认等于成本单价" />
          </div>
          <div class="form-field full">
            <label class="form-label">备注（可选）</label>
            <input class="input" name="note" value="${escapeHtml(
              existing?.note || ""
            )}" placeholder="保质期、存放位置或买入渠道" />
          </div>
          <div id="modal-err" class="form-field full"></div>
          <div class="modal-footer form-field full" style="margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存囤货</button>
          </div>
        </form>
      </div>
    </div>
  `;

  bindModalDismiss();
  bindSafeSubmit(document.getElementById("stockpile-form"), async (e) => {
    const fd = new FormData(e.target);
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";
    const payload = {
      id: existing?.id,
      name: String(fd.get("name") || "").trim(),
      quantity: fd.get("quantity"),
      unit: String(fd.get("unit") || "件").trim() || "件",
      cost_unit_price_yuan: String(fd.get("cost_unit_price_yuan") || "0").trim(),
      current_unit_price_yuan: String(fd.get("current_unit_price_yuan") || "").trim(),
      note: String(fd.get("note") || "").trim(),
    };
    if (!payload.name) {
      errEl.innerHTML = `<div class="error-box">请填写物品名称</div>`;
      return;
    }
    const qty = Number(payload.quantity);
    const costCents = Math.max(0, parseYuanPreviewCents(payload.cost_unit_price_yuan) ?? 0);
    const currCents =
      payload.current_unit_price_yuan === ""
        ? costCents
        : Math.max(0, parseYuanPreviewCents(payload.current_unit_price_yuan) ?? costCents);

    const prevItems = state.dashboard?.stockpileItems ? [...state.dashboard.stockpileItems] : [];
    if (state.dashboard?.stockpileItems && Number.isFinite(qty) && qty >= 0) {
      const optRow = {
        id: isEdit ? existing.id : -Date.now(),
        name: payload.name,
        quantity: qty,
        unit: payload.unit,
        cost_unit_price_cents: costCents,
        current_unit_price_cents: currCents,
        note: payload.note,
      };
      state.dashboard.stockpileItems = isEdit
        ? prevItems.map((r) => (r.id === existing.id ? { ...r, ...optRow } : r))
        : [optRow, ...prevItems];
    }

    closeModal();
    showToast(isEdit ? "囤货已更新" : "已添加囤货条目");
    if (state.activeTab === "stockpile") {
      const tabEl = document.getElementById("tab-content");
      if (tabEl) {
        import("../views/stockpile.js").then(({ renderStockpileTab }) => renderStockpileTab(tabEl));
      }
    }

    try {
      await apiFetch("/api/stockpile-items", {
        method: isEdit ? "PUT" : "POST",
        body: payload,
      });
      await appActions.refreshDashboard();
    } catch (err) {
      if (state.dashboard) state.dashboard.stockpileItems = prevItems;
      showToast(err.message, true);
      await appActions.refreshDashboard();
    }
  });
}

// 7.55 记一笔消费弹窗
export function openExpenseModal(existing = null, defaultDate = "") {
  const isEdit = Boolean(existing?.id);
  const cat = existing?.category || "dining";
  const dateVal = existing?.expense_date || defaultDate || state.dashboard.today;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel">
        <div class="modal-header">
          <h3 class="modal-title">${isEdit ? "编辑消费记录" : "记一笔消费"}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="expense-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">日期</label>
            <input type="date" class="input num" name="expense_date" required value="${escapeHtml(
              dateVal
            )}" />
          </div>
          <div class="form-field">
            <label class="form-label">消费分类</label>
            <select class="select" name="category">
              ${Object.entries(EXPENSE_CATEGORY_LABELS)
                .map(
                  ([val, label]) =>
                    `<option value="${val}" ${cat === val ? "selected" : ""}>${escapeHtml(
                      label
                    )}</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label">金额（元）</label>
            <input class="input num" id="expense-amount-input" name="amount_yuan" required value="${
              existing ? centsToInputYuan(existing.amount_cents) : ""
            }" placeholder="如 28.50" />
          </div>
          <div class="form-field">
            <label class="form-label">说明 / 备注（选填）</label>
            <input class="input" name="note" value="${escapeHtml(
              existing?.note || ""
            )}" placeholder="如：午餐、山姆超市、打车" />
          </div>
          <div class="form-field full" style="margin-top:2px;">
            <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ink-secondary);cursor:pointer;">
              <input type="checkbox" name="is_large" ${
                Number(existing?.is_large) ? "checked" : ""
              } />
              <span>标记为「大额 / 偶发支出」（如房租、数码大件，计算日常日均生活费时自动剔除）</span>
            </label>
          </div>
          <div id="modal-err" class="form-field full"></div>
          <div class="modal-footer" style="margin-top:6px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存消费</button>
          </div>
        </form>
      </div>
    </div>
  `;

  bindModalDismiss();
  const amtInput = document.getElementById("expense-amount-input");
  if (!isEdit && amtInput) {
    amtInput.focus();
  }

  bindSafeSubmit(document.getElementById("expense-form"), async (e) => {
    const fd = new FormData(e.target);
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";
    const payload = {
      id: existing?.id,
      expense_date: String(fd.get("expense_date") || ""),
      category: String(fd.get("category") || "other"),
      amount_yuan: String(fd.get("amount_yuan") || "").trim(),
      note: String(fd.get("note") || "").trim(),
      is_large: fd.get("is_large") === "on",
    };
    const previewCents = parseYuanPreviewCents(payload.amount_yuan);
    if (previewCents === null || previewCents <= 0) {
      errEl.innerHTML = `<div class="error-box">请输入大于 0 的有效消费金额</div>`;
      return;
    }

    const prevRecords = state.dashboard?.expenseRecords ? [...state.dashboard.expenseRecords] : [];
    if (state.dashboard?.expenseRecords) {
      if (isEdit) {
        state.dashboard.expenseRecords = prevRecords.map((r) =>
          r.id === existing.id
            ? {
                ...r,
                expense_date: payload.expense_date,
                category: payload.category,
                amount_cents: previewCents,
                note: payload.note,
                is_large: payload.is_large ? 1 : 0,
              }
            : r
        );
      } else {
        state.dashboard.expenseRecords = [
          {
            id: -Date.now(),
            expense_date: payload.expense_date,
            category: payload.category,
            amount_cents: previewCents,
            note: payload.note,
            is_large: payload.is_large ? 1 : 0,
          },
          ...prevRecords,
        ];
      }
    }

    closeModal();
    showToast(isEdit ? "消费记录已更新" : "已记一笔消费");
    if (state.activeTab === "expenses") {
      const tabEl = document.getElementById("tab-content");
      if (tabEl) {
        import("../views/expenses.js").then(({ renderExpensesTab }) => renderExpensesTab(tabEl));
      }
    }

    try {
      await apiFetch("/api/expenses", {
        method: isEdit ? "PUT" : "POST",
        body: payload,
      });
      await appActions.refreshDashboard();
    } catch (err) {
      if (state.dashboard) {
        state.dashboard.expenseRecords = prevRecords;
      }
      showToast(err.message, true);
      await appActions.refreshDashboard();
    }
  });
}

// 7.56 月度消费预算设置弹窗
export function openBudgetModal() {
  const currentBudget = Number(state.dashboard.metrics.monthlyBudgetCents || 0);

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal-panel">
        <div class="modal-header">
          <h3 class="modal-title">设置月度消费预算上限</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="modal-close">${icons.close}</button>
        </div>
        <form id="budget-form" style="display:flex;flex-direction:column;gap:14px;">
          <div class="form-field">
            <label class="form-label">每月预算金额（元，填 0 表示关闭预算进度条）</label>
            <input class="input num" id="budget-input" name="monthly_budget_yuan" required value="${
              currentBudget > 0 ? centsToInputYuan(currentBudget) : "0"
            }" placeholder="如 4000" />
            <span class="form-hint">当月累计消费达到预算的 85% 时，进度条将变为红色提醒克制开支。</span>
          </div>
          <div id="modal-err"></div>
          <div class="modal-footer" style="margin-top:4px;">
            <button type="button" class="btn btn-secondary" id="modal-cancel">取消</button>
            <button type="submit" class="btn btn-primary">保存预算</button>
          </div>
        </form>
      </div>
    </div>
  `;

  bindModalDismiss();
  bindSafeSubmit(document.getElementById("budget-form"), async (e) => {
    const fd = new FormData(e.target);
    const errEl = document.getElementById("modal-err");
    errEl.innerHTML = "";
    try {
      await apiFetch("/api/settings", {
        method: "PATCH",
        body: { monthly_budget_yuan: fd.get("monthly_budget_yuan") },
      });
      closeModal();
      showToast("月度预算已更新");
      await appActions.refreshDashboard();
    } catch (err) {
      errEl.innerHTML = `<div class="error-box">${escapeHtml(err.message)}</div>`;
    }
  });
}
