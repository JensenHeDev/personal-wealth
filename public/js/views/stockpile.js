import { apiFetch } from "../api.js";
import { escapeHtml, formatMoney, pnlClass } from "../format.js";
import { icons } from "../icons.js";
import { openStockpileModal } from "../modals/records.js";
import { appActions, state } from "../state.js";
import { bindImeSafeSearch, bindPaginationEvents, bindSafeClick, confirmDialog, paginateList, renderPaginationHtml, showToast } from "../ui.js";

export function renderStockpileTab(container) {
  const { stockpileItems, metrics } = state.dashboard;
  const masked = state.masked;
  const isMarket = metrics.valuationMode === "market";

  const enrichedItems = stockpileItems
    .map((item) => {
      const rowCost = Math.round(Number(item.quantity) * Number(item.cost_unit_price_cents));
      const rowMarket = Math.round(Number(item.quantity) * Number(item.current_unit_price_cents));
      const pnl = rowMarket - rowCost;
      const pct = rowCost > 0 ? Number(((pnl / rowCost) * 100).toFixed(1)) : 0;
      return { ...item, rowCost, rowMarket, pnl, pct };
    })
    .sort((a, b) => b.rowMarket - a.rowMarket);
  const maxBarVal = Math.max(
    ...enrichedItems.map((x) => Math.max(x.rowCost, x.rowMarket)),
    100
  );
  const searchQuery = (state.stockpileSearch || "").trim().toLowerCase();
  const filteredStock = searchQuery
    ? enrichedItems.filter((it) =>
        `${it.name || ""} ${it.note || ""} ${it.unit || ""}`.toLowerCase().includes(searchQuery)
      )
    : enrichedItems;
  const pageMeta = paginateList(filteredStock, state.stockpilePage, 10);
  state.stockpilePage = pageMeta.page;

  container.innerHTML = `
    <div class="notice-banner">
      <div>
        当前净资产统计口径：
        <strong style="color:var(--ink);">
          ${isMarket ? "按当前估值单价合计" : "按成本单价合计（默认稳健口径）"}
        </strong>
      </div>
      <div class="segmented">
        <button type="button" class="segmented-btn ${
          !isMarket ? "active" : ""
        }" data-mode="cost">按成本价统计</button>
        <button type="button" class="segmented-btn ${
          isMarket ? "active" : ""
        }" data-mode="market">按当前估值统计</button>
      </div>
    </div>

    <section class="grid-3">
      <div class="card card-compact" style="${
        !isMarket ? "border-color:var(--ink);" : ""
      }">
        <div class="text-muted" style="font-size:12px;display:flex;justify-content:space-between;">
          <span>按成本价合计</span>
          ${!isMarket ? `<span class="pill pill-neutral" style="padding:1px 7px;font-size:11px;">当前生效</span>` : ""}
        </div>
        <div class="metric-big num">${formatMoney(metrics.stockpileCostCents, {
          masked,
        })}</div>
        <div class="text-subtle" style="font-size:11.5px;margin-top:4px;">Σ (数量 × 成本单价)</div>
      </div>

      <div class="card card-compact" style="${
        isMarket ? "border-color:var(--ink);" : ""
      }">
        <div class="text-muted" style="font-size:12px;display:flex;justify-content:space-between;">
          <span>按当前估值合计</span>
          ${isMarket ? `<span class="pill pill-neutral" style="padding:1px 7px;font-size:11px;">当前生效</span>` : ""}
        </div>
        <div class="metric-big num">${formatMoney(metrics.stockpileMarketCents, {
          masked,
        })}</div>
        <div class="text-subtle" style="font-size:11.5px;margin-top:4px;">Σ (数量 × 当前计价单价)</div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">估值账面差额（估值 − 成本）</div>
        <div class="metric-big num ${pnlClass(metrics.stockpileUnrealizedPnlCents)}">
          ${formatMoney(metrics.stockpileUnrealizedPnlCents, { masked, showSign: true })}
        </div>
        <div class="text-subtle" style="font-size:11.5px;margin-top:4px;">共 ${
          stockpileItems.length
        } 项囤货条目</div>
      </div>
    </section>

    ${
      enrichedItems.length > 0
        ? `
      <section class="card card-compact">
        <div style="display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:14px;">
          <div style="font-size:13.5px;font-weight:600;color:var(--ink);">
            囤货成本 vs 当前估值对比
            ${
              enrichedItems.length > 6
                ? `<span class="text-subtle" style="font-size:11.5px;font-weight:400;margin-left:6px;">展示估值 Top 6（共 ${enrichedItems.length} 项）</span>`
                : ""
            }
          </div>
          <div style="display:flex;gap:14px;font-size:11.5px;color:var(--muted);">
            <span style="display:inline-flex;align-items:center;gap:5px;"><span class="donut-dot" style="background:var(--subtle);"></span>成本小计</span>
            <span style="display:inline-flex;align-items:center;gap:5px;"><span class="donut-dot" style="background:var(--gain);"></span>当前估值（盈利）</span>
          </div>
        </div>
        <div class="bar-compare-list">
          ${enrichedItems
            .slice(0, 6)
            .map((it) => {
              const costW = Math.max(4, Math.round((it.rowCost / maxBarVal) * 100));
              const mktW = Math.max(4, Math.round((it.rowMarket / maxBarVal) * 100));
              const chipCls = it.pnl > 0 ? "up" : it.pnl < 0 ? "down" : "flat";
              return `
                <div class="bar-compare-row">
                  <div class="bar-compare-head num">
                    <div style="display:flex;align-items:center;gap:8px;">
                      <strong style="color:var(--ink);font-weight:500;">${escapeHtml(it.name)}</strong>
                      <span class="quote-pct-chip ${chipCls}">${it.pct > 0 ? "+" : ""}${it.pct}%</span>
                    </div>
                    <div style="display:flex;gap:12px;font-size:12px;">
                      <span class="text-subtle">成本 ${formatMoney(it.rowCost, { masked })}</span>
                      <strong style="color:var(--ink);">现估 ${formatMoney(it.rowMarket, { masked })}</strong>
                    </div>
                  </div>
                  <div class="bar-dual-track">
                    <div class="bar-track"><div class="bar-fill" style="width:${costW}%;background:var(--subtle);opacity:0.65;"></div></div>
                    <div class="bar-track"><div class="bar-fill" style="width:${mktW}%;background:${
                      it.pnl >= 0 ? "var(--gain)" : "var(--loss)"
                    };"></div></div>
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      </section>`
        : ""
    }

    <section class="card card-fill">
      <div class="card-header">
        <div>
          <h2 class="card-title">囤货清单</h2>
          <p class="card-subtitle">当前表格高亮列采用「${
            isMarket ? "当前估值" : "成本价"
          }」口径计入净资产</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <input type="search" id="stockpile-search-input" data-search-input class="input input-sm" style="width:180px;" value="${escapeHtml(
            state.stockpileSearch || ""
          )}" placeholder="搜索囤货物品/备注 (/)" />
          <button type="button" class="btn btn-primary btn-sm" id="btn-add-stockpile">
            ${icons.plus} 添加囤货物品
          </button>
        </div>
      </div>

      ${
        filteredStock.length === 0
          ? `<div class="empty-box">${
              searchQuery
                ? `未找到包含「${escapeHtml(state.stockpileSearch)}」的囤货物品`
                : "暂无囤货记录，点击右上角「添加囤货物品」录入你的库存与估值。"
            }</div>`
          : `<div class="table-wrap scroll-box desktop-table-only">
              <table class="clean-table">
                <thead>
                  <tr>
                    <th>物品</th>
                    <th class="right">数量</th>
                    <th class="right">成本单价</th>
                    <th class="right">当前计价单价</th>
                    <th class="right">成本小计</th>
                    <th class="right">当前估值小计</th>
                    <th class="right">浮盈亏 / 盈亏率</th>
                    <th>备注</th>
                    <th class="right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredStock
                    .map((item) => {
                      const rowCost = item.rowCost;
                      const rowMarket = item.rowMarket;
                      const chipCls = item.pnl > 0 ? "up" : item.pnl < 0 ? "down" : "flat";
                      return `
                        <tr>
                          <td style="font-weight:500;color:var(--ink);">${escapeHtml(
                            item.name
                          )}</td>
                          <td class="right num">${escapeHtml(item.quantity)} ${escapeHtml(
                        item.unit || "件"
                      )}</td>
                          <td class="right num">${formatMoney(item.cost_unit_price_cents, {
                            masked,
                          })}</td>
                          <td class="right num">${formatMoney(item.current_unit_price_cents, {
                            masked,
                          })}</td>
                          <td class="right num" style="${
                            !isMarket ? "font-weight:600;color:var(--ink);" : ""
                          }">${formatMoney(rowCost, { masked })}</td>
                          <td class="right num" style="${
                            isMarket ? "font-weight:600;color:var(--ink);" : ""
                          }">${formatMoney(rowMarket, { masked })}</td>
                          <td class="right num">
                            <span class="${pnlClass(item.pnl)}" style="font-weight:600;">${formatMoney(
                              item.pnl,
                              { masked, showSign: true }
                            )}</span>
                            <span class="quote-pct-chip ${chipCls}" style="margin-left:4px;">${
                              item.pct > 0 ? "+" : ""
                            }${item.pct}%</span>
                          </td>
                          <td class="text-muted">${escapeHtml(item.note || "—")}</td>
                          <td class="right" style="white-space:nowrap;">
                            <button type="button" class="btn btn-ghost btn-sm" data-edit-stock="${
                              item.id
                            }" title="编辑">${icons.edit}</button>
                            <button type="button" class="btn btn-danger-ghost btn-sm" data-del-stock="${
                              item.id
                            }" title="删除">${icons.trash}</button>
                          </td>
                        </tr>
                      `;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>
            <div class="mobile-card-list">
              ${filteredStock
                .map((item) => {
                  const chipCls = item.pnl > 0 ? "up" : item.pnl < 0 ? "down" : "flat";
                  return `
                    <div class="mobile-record-card">
                      <div class="mobile-record-top">
                        <div class="mobile-record-title-wrap">
                          <span class="mobile-record-title">${escapeHtml(item.name)}</span>
                          <span class="text-subtle num" style="font-size:12px;">×${escapeHtml(
                            item.quantity
                          )}${escapeHtml(item.unit || "件")}</span>
                          <span class="quote-pct-chip ${chipCls}">${item.pct > 0 ? "+" : ""}${item.pct}%</span>
                        </div>
                        <div class="num mobile-record-amt">${formatMoney(
                          isMarket ? item.rowMarket : item.rowCost,
                          { masked }
                        )}</div>
                      </div>
                      <div class="mobile-record-meta num">
                        <span>成本 ${formatMoney(item.rowCost, { masked })}</span>
                        <span>现估 ${formatMoney(item.rowMarket, { masked })}</span>
                        <span class="${pnlClass(item.pnl)}">浮盈 ${formatMoney(item.pnl, {
                    masked,
                    showSign: true,
                  })}</span>
                      </div>
                      <div class="mobile-record-foot">
                        <span class="text-subtle" style="font-size:11.5px;">${escapeHtml(
                          item.note || "无备注"
                        )}</span>
                        <div class="mobile-record-actions">
                          <button type="button" class="btn btn-ghost btn-sm" data-edit-stock="${item.id}" title="编辑">${icons.edit}</button>
                          <button type="button" class="btn btn-danger-ghost btn-sm" data-del-stock="${item.id}" title="删除">${icons.trash}</button>
                        </div>
                      </div>
                    </div>`;
                })
                .join("")}
            </div>
            ${
              filteredStock.length > 6
                ? `<div class="scroll-hint num"><span>共 ${filteredStock.length} 项囤货</span><span>框内上下滑动查看全部</span></div>`
                : ""
            }`
      }
    </section>
  `;

  container.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const next = btn.getAttribute("data-mode");
      if (next !== metrics.valuationMode) {
        await appActions.toggleValuationMode(next);
      }
    });
  });

  bindImeSafeSearch(container.querySelector("#stockpile-search-input"), (val, pos) => {
    state.stockpileSearch = val;
    state.stockpilePage = 1;
    renderStockpileTab(container);
    const nextInput = container.querySelector("#stockpile-search-input");
    if (nextInput) {
      nextInput.focus();
      if (pos !== null) nextInput.setSelectionRange(pos, pos);
    }
  });

  bindPaginationEvents(container, "stock", pageMeta, (nextPage) => {
    state.stockpilePage = nextPage;
    renderStockpileTab(container);
  });

  container.querySelector("#btn-add-stockpile").addEventListener("click", () => {
    openStockpileModal();
  });

  container.querySelectorAll("[data-edit-stock]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-edit-stock"));
      const item = stockpileItems.find((x) => x.id === id);
      if (item) openStockpileModal(item);
    });
  });

  container.querySelectorAll("[data-del-stock]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-stock");
      const ok = await confirmDialog({
        title: "删除该囤货条目？",
        message: "删除后该物品的成本与估值将从囤货合计与净资产中移除。",
        confirmText: "确认删除",
      });
      if (!ok) return;
      const prevStock = state.dashboard.stockpileItems;
      state.dashboard.stockpileItems = prevStock.filter((x) => String(x.id) !== String(id));
      renderStockpileTab(container);
      showToast("囤货条目已删除");
      try {
        await apiFetch(`/api/stockpile-items?id=${id}`, { method: "DELETE" });
        await appActions.refreshDashboard();
      } catch (err) {
        state.dashboard.stockpileItems = prevStock;
        renderStockpileTab(container);
        showToast(err.message, true);
      }
    });
  });
}
