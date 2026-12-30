import { fetchPage } from "../pages.js";
import { itemList, bindItems } from "./item-list.js";
import { WOOL_TYPE_LABELS, escapeHtml, formatMoney, pnlClass } from "../format.js";
import { icons } from "../icons.js";
import { openItemForm } from "../modals/items.js";
import { state } from "../state.js";
import { bindImeSafeSearch, bindPaginationEvents, showToast } from "../ui.js";

function daySummary() {
  const { types, today } = state.dashboard;
  const targetDay = state.woolFilterDate || today;
  const net = types.reduce((sum,r)=>sum+(r.effective_status==="pending" ? 0 : r.day_cents),0);
  const face = types.reduce((sum,r)=>sum+(r.effective_status==="pending" ? r.face_cents : 0),0);
  return `<div class="text-muted" style="font-size:12px;">${escapeHtml(targetDay)} 当天结余（兑现及过期净额）</div>
    <div class="metric-big num ${pnlClass(net)}">${formatMoney(net,{masked:state.masked,showSign:true})}</div>
    <div class="text-subtle num" style="font-size:12px;margin-top:4px;">该日待兑现面值 ${formatMoney(face,{masked:state.masked})}</div>`;
}

export function renderWoolTab(container) {
  const { metrics, today, types } = state.dashboard;
  const masked = state.masked;
  const filterDate = state.woolFilterDate;
  const quickRange = state.woolQuickRange || (filterDate ? "date" : "all");
  const statusFilter = state.woolStatusFilter || "all";
  const count = types.reduce((s,r)=>s+r.cnt,0);
  const sold = types.filter(r=>r.effective_status==="sold");
  const pending = types.filter(r=>r.effective_status==="pending");
  const soldCount = sold.reduce((s,r)=>s+r.cnt,0), pendingCount = pending.reduce((s,r)=>s+r.cnt,0);
  const typeBreakdown = sold.map(r=>[r.type,r.net_cents]).sort((a,b)=>b[1]-a[1]);
  const maxTypePnl = Math.max(...typeBreakdown.map(([,v])=>Math.abs(v)),100);
  const convertPct = count ? Math.round(soldCount/count*100) : 0;

  container.innerHTML = `
    <div class="notice-banner item-banner">
      <div>节省 <b class="num">${formatMoney(metrics.woolSavingCents,{masked})}</b> · 实际返现及收款
        <b class="num">${formatMoney(metrics.woolCashbackCents,{masked})}</b>
        <p>两项均为累计金额，旧版未分类记录只计净额。仅关联的返现会增加现金和收入。</p></div>
      <button type="button" class="btn btn-primary btn-sm" id="btn-add-wool">${icons.plus} 领取权益</button>
    </div>
    ${metrics.woolExpiring ? `<button type="button" class="plan-help item-alert" data-wool-status="due">
      ${metrics.woolExpiring} 项权益将在 7 天内到期，最近到期日为 ${escapeHtml(metrics.woolFirstExpiry)} · 查看临期</button>` : ""}
    <section class="grid-3">
      <div class="card card-compact" id="wool-day"></div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">累计权益净额</div>
        <div class="metric-big num ${pnlClass(metrics.woolTotalRealizedPnlCents)}">
          ${formatMoney(metrics.woolTotalRealizedPnlCents, { masked, showSign: true })}
        </div>
        <div class="text-subtle" style="font-size:12px;margin-top:4px;">
          仅统计「已售出 / 已兑现 / 已过期」记录
        </div>
      </div>

      <div class="card card-compact">
        <div class="text-muted" style="font-size:12px;">待用优惠面值（未兑现 · 不当现金）</div>
        <div class="metric-big num" style="color:var(--ink-secondary);">
          ${formatMoney(metrics.woolPendingFaceValueCents, { masked })}
        </div>
        <div class="text-subtle num" style="font-size:12px;margin-top:4px;">
          未售在途垫付成本 ${formatMoney(metrics.woolPendingCostCents, { masked })}
        </div>
      </div>
    </section>

    <section class="bento-charts-even">
      <div class="card card-compact">
        <div style="font-size:13.5px;font-weight:600;color:var(--ink);margin-bottom:12px;">
          各类权益兑现净额
        </div>
        ${
          typeBreakdown.length === 0
            ? `<div class="empty-box" style="padding:18px;">暂无已兑现收益记录。</div>`
            : `<div class="bar-compare-list">
                ${typeBreakdown
                  .map(([type, pnl]) => {
                    const pct = Math.max(6, Math.round((Math.abs(pnl) / maxTypePnl) * 100));
                    return `
                      <div class="bar-compare-row">
                        <div class="bar-compare-head num">
                          <span style="color:var(--ink-secondary);">${escapeHtml(
                            WOOL_TYPE_LABELS[type] || type
                          )}</span>
                          <strong class="${pnlClass(pnl)}">${formatMoney(pnl, {
                            masked,
                            showSign: true,
                          })}</strong>
                        </div>
                        <div class="bar-track">
                          <div class="bar-fill" style="width:${pct}%;background:${
                            pnl >= 0 ? "var(--gain)" : "var(--loss)"
                          };"></div>
                        </div>
                      </div>`;
                  })
                  .join("")}
              </div>`
        }
      </div>

      <div class="card card-compact" style="display:flex;flex-direction:column;justify-content:space-between;">
        <div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;">
            <span style="font-size:13.5px;font-weight:600;color:var(--ink);">兑现转化进度</span>
            <span class="num" style="font-size:13px;font-weight:600;color:var(--gain);">${convertPct}% 已兑现</span>
          </div>
          <div class="bar-track" style="height:10px;">
            <div class="bar-fill" style="width:${convertPct}%;background:var(--gain);"></div>
          </div>
        </div>
        <div class="num" style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:16px;padding-top:12px;border-top:1px solid var(--border);font-size:12px;">
          <div><div class="text-subtle">总记录</div><strong style="font-size:16px;color:var(--ink);">${count}</strong> 笔</div>
          <div><div class="text-subtle">已兑现</div><strong style="font-size:16px;color:var(--gain);">${soldCount}</strong> 笔</div>
          <div><div class="text-subtle">待兑现</div><strong style="font-size:16px;color:var(--ink-secondary);">${pendingCount}</strong> 笔</div>
        </div>
      </div>
    </section>

    <section class="card card-fill">
      <div class="card-header">
        <div>
          <h2 class="card-title">权益明细</h2>
          <p class="card-subtitle">按兑现日、过期次日或领取日筛选。旧记录沿用原日期。</p>
        </div>
      </div>

      <div class="filter-toolbar">
        <div class="filter-group">
          <button type="button" class="btn ${
            quickRange === "all" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="all">全部 (${count})</button>
          <button type="button" class="btn ${
            quickRange === "today" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="today">今天</button>
          <button type="button" class="btn ${
            quickRange === "7d" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="7d">近 7 天</button>
          <button type="button" class="btn ${
            quickRange === "30d" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-range="30d">近 30 天</button>
          <input type="date" id="wool-date-picker" class="input input-sm num date-input-mobile" data-empty="${
            quickRange === "date" && filterDate ? "false" : "true"
          }" style="width:auto;" value="${escapeHtml(
            quickRange === "date" ? filterDate : ""
          )}" title="按具体某天筛选" />
        </div>
        <div class="filter-group">
          <input type="search" id="wool-search-input" aria-label="搜索权益名称或备注" data-search-input class="input input-sm" style="width:168px;" value="${escapeHtml(
            state.woolSearch || ""
          )}" placeholder="搜索项目/备注 (/)" />
          <button type="button" class="btn ${
            statusFilter === "all" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-status="all">全部状态</button>
          <button type="button" class="btn ${
            statusFilter === "pending" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-status="pending">待兑现 (${pendingCount})</button>
          <button type="button" class="btn ${
            statusFilter === "sold" ? "btn-primary" : "btn-secondary"
          } btn-sm" data-wool-status="sold">已兑现 (${soldCount})</button>
          <button type="button" class="btn ${statusFilter === "expired" ? "btn-primary" : "btn-secondary"} btn-sm" data-wool-status="expired">已过期</button>
          <button type="button" class="btn ${statusFilter === "due" ? "btn-primary" : "btn-secondary"} btn-sm" data-wool-status="due">临期</button>
        </div>
      </div>

      <p class="journal-result" role="status" tabindex="-1"></p>
      <div class="wool-results"></div>
    </section>
  `;
  container.querySelector("#btn-add-wool").onclick = () => {
    const day = state.woolFilterDate;
    openItemForm(true,null,"new",day && day <= today ? day : today);
  };
  const search = container.querySelector("#wool-search-input");
  const date = container.querySelector("#wool-date-picker");
  const results = container.querySelector(".wool-results");
  const summary = container.querySelector(".journal-result");
  function syncFilters() {
    date.value = state.woolQuickRange === "date" ? state.woolFilterDate : "";
    date.dataset.empty = String(!date.value);
    for (const btn of container.querySelectorAll(".filter-toolbar button")) {
      const active = btn.dataset.woolRange ? btn.dataset.woolRange === state.woolQuickRange :
        btn.dataset.woolStatus === state.woolStatusFilter;
      btn.classList.toggle("btn-primary",active);
      btn.classList.toggle("btn-secondary",!active);
      btn.setAttribute("aria-pressed",String(active));
    }
  }
  function renderResults() {
    const {page,woolRecords,filteredNet} = state.dashboard;
    syncFilters();
    container.querySelector("#wool-day").innerHTML = daySummary();
    summary.textContent = "筛选结果 "+page.total+" 笔 · 净额 "+formatMoney(filteredNet,{masked,showSign:true});
    results.innerHTML = itemList({...page,items:woolRecords},true);
    bindItems(results,true);
    bindPaginationEvents(results,"wool",page,woolPage=>update({woolPage}));
  }

  let request = 0;
  async function update(changes, delay=0) {
    const id = ++request;
    results.setAttribute("aria-busy","true");
    try {
      if (!await fetchPage("wool",{woolPage:1,woolSearch:search.value,...changes},delay)) return;
      if (changes.woolSearch === "" && state.woolSearch === "") search.value = "";
      renderResults();
      if (changes.woolPage) {
        summary.focus({preventScroll:true});
        summary.scrollIntoView({block:"start"});
      }
    } catch (err) {
      search.value = state.woolSearch;
      syncFilters();
      showToast(err.message,true);
    } finally {
      if (id === request) results.removeAttribute("aria-busy");
    }
  }
  renderResults();
  bindImeSafeSearch(search,val=>update({woolSearch:val},200));
  for (const btn of container.querySelectorAll("[data-wool-range]")) btn.onclick = () =>
    update({woolQuickRange:btn.dataset.woolRange,woolFilterDate:btn.dataset.woolRange==="today" ? today : ""});
  for (const btn of container.querySelectorAll("[data-wool-status]")) btn.onclick = () => {
    if (btn.classList.contains("item-alert")) {
      search.value = "";
      return update({woolStatusFilter:"due",woolFilterDate:"",woolQuickRange:"all"});
    }
    return update({woolStatusFilter:btn.dataset.woolStatus});
  };
  date.onchange = e =>
    update({woolFilterDate:e.target.value,woolQuickRange:e.target.value ? "date" : "all"});
}
