import { itemList, bindItems } from "./item-list.js";
import { escapeHtml, formatMoney, pnlClass } from "../format.js";
import { icons } from "../icons.js";
import { openItemForm, purposes } from "../modals/items.js";
import { appActions, state } from "../state.js";
import { bindImeSafeSearch, bindPaginationEvents, paginateList } from "../ui.js";

export function renderStockpileTab(container) {
  const { stockpileItems, metrics } = state.dashboard;
  const masked = state.masked;
  const isMarket = metrics.valuationMode === "market";

  const enrichedItems = stockpileItems
    .map((item) => {
      const {rowCost,rowMarket} = item;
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
  const { today, valuationChanges, itemEvents } = state.dashboard;
  const horizon = new Date(Date.parse(today) + 7*86400000).toISOString().slice(0,10);
  const sales = itemEvents.filter(e => e.kind === "sale" && !e.reversed_on);
  const soldPnl = sales.reduce((n,e) => n + e.amount_cents - e.basis_cents,0);
  const filter = state.stockFilter || "all";
  const eligible = enrichedItems.filter(it => filter === "all" || (filter === "due" ?
    it.quantity && it.expires_on && it.expires_on <= horizon : it.purpose === filter));
  const filteredStock = searchQuery
    ? eligible.filter((it) =>
        `${it.name || ""} ${it.note || ""} ${it.unit || ""} ${it.item_key} ${purposes[it.purpose]}`.toLowerCase().includes(searchQuery)
      )
    : eligible;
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

    <div class="notice-banner item-banner">
      <div>累计售出盈亏 <b class="num">${formatMoney(soldPnl,{masked,showSign:true})}</b> · ${sales.length} 笔
        <p>按批次结转成本。切换估值口径只改变账面净资产。</p></div>
      <button type="button" class="btn btn-primary btn-sm" id="btn-add-stockpile">${icons.plus} 新批次入库</button>
    </div>
    ${metrics.stockExpiring + metrics.stockExpired ? `<button class="plan-help item-alert" data-stock-due>
      7 天内到期 ${metrics.stockExpiring} 批 · 已过期 ${metrics.stockExpired} 批 · 查看待处理库存</button>` : ""}
    ${valuationChanges.length ? `<details class="card card-compact item-history"><summary>估值口径变动 · 最近一次
      ${formatMoney(valuationChanges[0].delta_cents,{masked,showSign:true})}</summary>
      ${valuationChanges.map(v => `<p>${escapeHtml(v.changed_at)} · 改按${v.mode==="cost" ? "成本" : "估值"}计入 · 净资产
        ${formatMoney(v.delta_cents,{masked,showSign:true})}</p>`).join("")}</details>` : ""}
    <section class="grid-3">
      <div class="card card-compact" style="${
        !isMarket ? "border-color:var(--ink);" : ""
      }">
        <div class="text-muted" style="font-size:12px;display:flex;justify-content:space-between;">
          <span>按成本价合计</span>
          ${!isMarket ? `<span class="pill pill-neutral" style="padding:1px 7px;font-size:12px;">当前生效</span>` : ""}
        </div>
        <div class="metric-big num">${formatMoney(metrics.stockpileCostCents, {
          masked,
        })}</div>
        <div class="text-subtle" style="font-size:12px;margin-top:4px;">Σ (数量 × 成本单价)</div>
      </div>

      <div class="card card-compact" style="${
        isMarket ? "border-color:var(--ink);" : ""
      }">
        <div class="text-muted" style="font-size:12px;display:flex;justify-content:space-between;">
          <span>按当前估值合计</span>
          ${isMarket ? `<span class="pill pill-neutral" style="padding:1px 7px;font-size:12px;">当前生效</span>` : ""}
        </div>
        <div class="metric-big num">${formatMoney(metrics.stockpileMarketCents, {
          masked,
        })}</div>
        <div class="text-subtle" style="font-size:12px;margin-top:4px;">Σ (数量 × 当前计价单价)</div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">估值账面差额（估值 − 成本）</div>
        <div class="metric-big num ${pnlClass(metrics.stockpileUnrealizedPnlCents)}">
          ${formatMoney(metrics.stockpileUnrealizedPnlCents, { masked, showSign: true })}
        </div>
        <div class="text-subtle" style="font-size:12px;margin-top:4px;">共 ${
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
                ? `<span class="text-subtle" style="font-size:12px;font-weight:400;margin-left:6px;">展示估值 Top 6（共 ${enrichedItems.length} 项）</span>`
                : ""
            }
          </div>
          <div style="display:flex;gap:14px;font-size:12px;color:var(--muted);">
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
          <h2 class="card-title">批次清单</h2>
          <p class="card-subtitle">同名物品分批管理，按登记顺序从最后一笔撤销。</p>
        </div>
        <div class="item-actions">
          <input type="search" id="stockpile-search-input" aria-label="搜索批次" data-search-input class="input input-sm"
            value="${escapeHtml(state.stockpileSearch || "")}" placeholder="物品、批次或备注" />
          <select class="select" id="stock-filter" aria-label="筛选库存">
            ${Object.entries({all:"全部批次",due:"临期和过期",...purposes}).map(([k,v]) =>
              `<option value="${k}" ${filter === k ? "selected" : ""}>${v}</option>`).join("")}
          </select>
        </div>
      </div>
      ${itemList(pageMeta,false)}
    </section>`;
  bindItems(container,false);
  function setFilter(key) {
    state.stockFilter = key;
    state.stockpilePage = 1;
    if (key === "due") state.stockpileSearch = "";
    renderStockpileTab(container);
    container.querySelector("#stock-filter").focus();
  }
  container.querySelector("#stock-filter").onchange = e => setFilter(e.target.value);
  container.querySelector("[data-stock-due]")?.addEventListener("click",() => setFilter("due"));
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

  container.querySelector("#btn-add-stockpile").onclick = () => openItemForm(false,null,"new");
}
