import { glyph } from "../art.js";
import { escapeHtml as esc, formatMoney, pnlClass } from "../format.js";
import { journalDefaults } from "../ledger.js";
import { openGoals } from "../modals/review.js";
import { reviewCsv } from "../review-csv.js";
import { reviewLabels, reviewNotes } from "../review-model.js";
import { appActions, state } from "../state.js";
import { bindPaginationEvents, paginateList, renderPaginationHtml } from "../ui.js";

const money = (n,showSign=false) => n == null ? "未知" : formatMoney(n,{masked:state.masked,showSign});
const value = (n,signed=true) => `<b class="num ${signed && !state.masked ? pnlClass(n) : ""}">${money(n,signed)}</b>`;
const link = (tab,label) => `<button class="text-action" data-open="${tab}">${label}${glyph("arrow")}</button>`;

function goalCard(label,amount,target) {
  const known = !state.masked && amount != null && target;
  const percent = known ? Math.min(100,Math.max(0,amount/target*100)) : 0;
  return `<div class="review-goal">
    <span>${label}</span>
    <strong class="num">${money(amount)}</strong>
    ${target ? `<div class="budget-line" aria-hidden="true"><span style="width:${percent}%;background:var(--accent)"></span></div>
      <small>目标 ${money(target)}${known ? amount >= target ? " · 已达成" : " · 还差 "+money(target-amount) : ""}</small>`
      : "<small>未设置目标</small>"}
  </div>`;
}

function entry(row) {
  return `<div class="review-entry"><time>${row.date}</time>
    <span>${state.masked ? "••••••" : esc(row.label)}${row.realized == null ? "" :
      `<small>已实现 ${money(row.realized,true)} · 未实现变化 ${money(row.cents-row.realized,true)}</small>`}</span>
    ${value(row.cents)}</div>`;
}

function disclosure(key,title,amount,note,foot="") {
  return `<details class="review-section" data-section="${key}"><summary>
    <span>${title}</span>${amount}${glyph("arrow")}</summary>
    <div class="review-body"><p>${note}</p><div class="review-list" tabindex="-1"></div>${foot}</div></details>`;
}

function interval(s) {
  return `<article class="review-span">
    <div><b>${s.from} 之后至 ${s.to}</b>${value(s.gap)}</div>
    <div><span>资金变化 ${money(s.funds,true)} · 负债变化 ${money(s.debt,true)}</span>
      <span>资金负债差额 ${money(s.accountGap,true)}</span></div>
    <div><span>库存成本变化 ${money(s.basis,true)}</span><span>库存成本差额 ${money(s.costGap,true)}</span></div>
    <button class="text-action" data-span="${s.to}" aria-expanded="false">查看时段明细 ${glyph("arrow")}</button>
    <div class="span-rows" hidden tabindex="-1"></div>
  </article>`;
}

function pages(host,rows,render,key,after) {
  function display(page,focus) {
    const meta = paginateList(rows,page,8);
    host.innerHTML = rows.length ? meta.items.map(render).join("") + renderPaginationHtml(meta,key) :
      "<p>这段时间没有相关记录。</p>";
    bindPaginationEvents(host,key,meta,n => display(n,true));
    after?.(host);
    if (focus) { host.focus(); host.scrollIntoView({block:"nearest"}); }
  }
  display(1,false);
}

function periodControl(r,today) {
  const year = r.period.length === 4;
  const last = today.slice(0,r.period.length);
  return `<div class="review-tools">
    <div class="plan-switch" role="group" aria-label="复盘周期">
      <button data-unit="month" aria-pressed="${!year}">月度</button>
      <button data-unit="year" aria-pressed="${year}">年度</button>
    </div>
    <form id="review-picker">
      <input class="input" name="period" aria-label="复盘${year ? "年份" : "月份"}" required
        ${year ? 'type="number" min="1000" inputmode="numeric"' : 'type="month" min="1000-01"'}
        max="${last}" value="${r.period}">
      <button class="btn btn-secondary">查看</button>
    </form>
    <button class="btn btn-secondary" id="export-review" ${state.masked ? "disabled" : ""}>
      ${state.masked ? "显示金额后可导出" : "导出报告 CSV"}</button>
  </div>`;
}

export function renderReview(container) {
  const {review:r,today} = state.dashboard;
  const {opening:a,closing:b,total,goal} = r;
  const gaps = r.intervals.filter(s => s.accountGap || s.costGap);
  const targetTab = {income:"expenses",spending:"expenses",investment:"accounts",funding:"accounts",adjustment:"accounts",
    stock:"stockpile",switch:"stockpile",premium:"stockpile"};
  const evidence = disclosure("evidence","辅助证据",`<b>${r.evidence.length} 条</b>`,
    "仅统计、已盘点、权益节省、内部转账和还款不计入净资产归因。金额仅供比对。",link("expenses","查看收支"));
  container.innerHTML = `
    ${periodControl(r,today)}
    <section class="card review-totals">
      <div class="panel-top"><h2>${r.start} 至 ${r.end}</h2><span>${r.live ? "截至当前余额" : "按历史快照"} · 北京时间</span></div>
      <div class="review-balance">
        <div><span>期初 · ${r.baseline}</span>${value(a?.worth,false)}</div>
        <div><span>${r.live ? "当前" : "期末"}净资产</span>${value(b?.worth,false)}</div>
        <div><span>净资产变化</span>${value(total?.change)}</div>
        <button data-jump="gap"><span>待核对差额 ${glyph("arrow")}</span>${value(total?.gap)}</button>
      </div>
      ${r.warnings.length ? `<div class="plan-help">${r.warnings.map(w => `<div>${esc(w)}</div>`).join("")}${link("history","查看资产快照")}</div>` : ""}
    </section>
    <div class="review-columns">
      <section class="card review-ledger">
        <div class="panel-top"><h2>净资产归因</h2><span>按净影响列示</span></div>
        ${r.groups.map(g => disclosure(g.key,reviewLabels[g.key],value(g.cents),reviewNotes[g.key],
          (g.key==="investment" ? `<p>其中已实现 ${money(r.realized,true)} · 未实现变化 ${money(g.cents-r.realized,true)}</p>` : "") +
          link(targetTab[g.key],"查看相关账本"))).join("")}
        <div class="review-sum"><b>已归因合计</b>${value(r.explained)}</div>
        ${disclosure("gap","待核对差额",value(total?.gap),
          "净资产变化减已归因合计。逐段核对相邻快照，重点检查遗漏流水、补录或撤销、手工余额和旧库存。" +
          (total ? "" : "缺少边界，只能核对已有快照之间的时段。") +
          ` 共 ${r.intervals.length} 段，${gaps.length} 段存在差异。`,
          link("history","核对快照")+link("accounts","核对账户")+link("stockpile","核对库存"))}
        ${evidence}
      </section>
      <div class="review-side">
        <section class="card">
          <div class="panel-top"><h2>${r.period.length===4 ? "年度" : "月度"}目标</h2>
            <button class="text-action" id="review-goals">设置目标${glyph("arrow")}</button></div>
          ${goalCard("期末净资产",b?.worth,goal.worth_cents)}
          ${goalCard("确认收支结余",r.surplus,goal.surplus_cents)}
          <p>结余为确认收入减支出，加上本期退款。仅统计的收支见辅助证据。</p>
        </section>
        <section class="card">
          <div class="panel-top"><h2>期初与期末</h2>${link("history","快照")}</div>
          ${[["资金（含溢缴款）","funds"],["负债","debt"],["库存成本","cost"],["库存计入值","stock"]].map(([label,key]) =>
            `<div class="review-pair"><span>${label}</span><b class="num">${money(a?.[key])} → ${money(b?.[key])}</b></div>`).join("")}
          <p>净资产等于资金减负债，再加库存计入值。库存成本仅供核对。</p>
        </section>
      </div>
    </div>`;

  const picker = container.querySelector("#review-picker");
  const change = async period => {
    if (period === r.period) return;
    if (!await appActions.refreshDashboard("review",period)) picker.elements.period.value = r.period;
  };
  picker.onsubmit = e => { e.preventDefault(); change(picker.elements.period.value); };
  container.querySelectorAll("[data-unit]").forEach(btn => btn.onclick = () => {
    if (btn.getAttribute("aria-pressed") === "true") return;
    change(btn.dataset.unit === "year" ? r.period.slice(0,4) :
      r.period === today.slice(0,4) ? today.slice(0,7) : r.period + "-12");
  });
  container.querySelector("#review-goals").onclick = openGoals;
  container.querySelector("#export-review").onclick = () => {
    if (state.masked) return;
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(new Blob([reviewCsv(r)],{type:"text/csv;charset=utf-8"}));
    anchor.download = "review-" + r.period + ".csv";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href),30000);
  };
  const drill = host => host.querySelectorAll("[data-span]").forEach(btn => btn.onclick = () => {
    const span = r.intervals.find(s => s.to === btn.dataset.span);
    const target = btn.nextElementSibling;
    target.hidden = !target.hidden;
    btn.setAttribute("aria-expanded",String(!target.hidden));
    if (target.hidden || target.childElementCount) return;
    const rows = [...r.groups.flatMap(g => g.rows),...r.evidence].filter(x => x.date > span.from && x.date <= span.to)
      .sort((x,y) => y.date.localeCompare(x.date));
    pages(target,rows,x => entry({...x,label:(reviewLabels[x.key] || "不计入") + " · " + x.label}),"span-"+span.to);
  });
  container.querySelectorAll("details").forEach(section => {
    const key = section.dataset.section;
    section.ontoggle = () => {
      const host = section.querySelector(".review-list");
      if (!section.open || host.childElementCount) return;
      if (key === "gap") {
        const ordered = [...gaps,...r.intervals.filter(s => !s.accountGap && !s.costGap)];
        pages(host,ordered,interval,key,drill);
      } else pages(host,key === "evidence" ? r.evidence : r.groups.find(g => g.key === key).rows,entry,key);
    };
  });
  container.querySelector("[data-jump]").onclick = () => {
    const section = container.querySelector('[data-section="gap"]');
    section.open = true;
    section.querySelector("summary").focus();
    section.scrollIntoView({block:"start"});
  };
  container.querySelectorAll("[data-open]").forEach(btn => btn.onclick = () => {
    if (btn.dataset.open === "expenses") Object.assign(state,journalDefaults(r.period.length === 7 ? r.period : ""));
    if (btn.dataset.open === "history") {
      state.snapshotRange = r.period.length === 7 ? "month" : "all";
      state.snapshotMonth = r.end.slice(0,7);
      state.snapshotPage = 1;
    }
    appActions.navigate(btn.dataset.open);
  });
}
