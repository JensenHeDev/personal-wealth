import { t } from "../i18n.js";
import { glyph } from "../art.js";
import { escapeHtml as esc, formatMoney, pnlClass } from "../format.js";
import { journalDefaults } from "../ledger.js";
import { openGoals } from "../modals/review.js";
import { reviewCsv } from "../review-csv.js";
import { reviewLabels, reviewNotes } from "../review-model.js";
import { appActions, state } from "../state.js";
import { bindPaginationEvents, paginateList, renderPaginationHtml } from "../ui.js";

const money = (n,showSign=false) => n == null ? t("report.unknown") : formatMoney(n,{masked:state.masked,showSign});
const value = (n,signed=true) => `<b class="num ${signed && !state.masked ? pnlClass(n) : ""}">${money(n,signed)}</b>`;
const link = (tab,label) => `<button class="text-action" data-open="${tab}">${label}${glyph("arrow")}</button>`;

function goalCard(label,amount,target) {
  const known = !state.masked && amount != null && target;
  const percent = known ? Math.min(100,Math.max(0,amount/target*100)) : 0;
  return `<div class="review-goal">
    <span>${label}</span>
    <strong class="num">${money(amount)}</strong>
    ${target ? `<div class="budget-line" aria-hidden="true"><span style="width:${percent}%;background:var(--accent)"></span></div>
      <small>${t("overview.goals")} ${money(target)}${known ? amount >= target ? ` ${t("review.reached")}` : ` ${t("review.shortBy")} `+money(target-amount) : ""}</small>`
      : `<small>${t("review.noTargetSet")}</small>`}
  </div>`;
}

function entry(row) {
  return `<div class="review-entry"><time>${row.date}</time>
    <span>${state.masked ? "••••••" : esc(row.label)}${row.realized == null ? "" :
      `<small>${t("review.realized")} ${money(row.realized,true)} ${t("review.unrealizedChange")} ${money(row.cents-row.realized,true)}</small>`}</span>
    ${value(row.cents)}</div>`;
}

function disclosure(key,title,amount,note,foot="") {
  return `<details class="review-section" data-section="${key}"><summary>
    <span>${title}</span>${amount}${glyph("arrow")}</summary>
    <div class="review-body"><p>${note}</p><div class="review-list" tabindex="-1"></div>${foot}</div></details>`;
}

function interval(s) {
  return `<article class="review-span">
    <div><b>${s.from} ${t("review.exclusiveTo")} ${s.to}</b>${value(s.gap)}</div>
    <div><span>${t("report.assetChange")} ${money(s.funds,true)} ${t("review.changeInDebt")} ${money(s.debt,true)}</span>
      <span>${t("report.accountGap")} ${money(s.accountGap,true)}</span></div>
    <div><span>${t("report.costChange")} ${money(s.basis,true)}</span><span>${t("report.costGap")} ${money(s.costGap,true)}</span></div>
    <button class="text-action" data-span="${s.to}" aria-expanded="false">${t("review.viewIntervalDetails")} ${glyph("arrow")}</button>
    <div class="span-rows" hidden tabindex="-1"></div>
  </article>`;
}

function pages(host,rows,render,key,after) {
  function display(page,focus) {
    const meta = paginateList(rows,page,8);
    host.innerHTML = rows.length ? meta.items.map(render).join("") + renderPaginationHtml(meta,key) :
      `<p>${t("review.noMatchingEntriesInThis")}</p>`;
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
    <div class="plan-switch" role="group" aria-label="${t("review.reviewPeriod")}">
      <button data-unit="month" aria-pressed="${!year}">${t("review.monthly")}</button>
      <button data-unit="year" aria-pressed="${year}">${t("overview.annual")}</button>
    </div>
    <form id="review-picker">
      <input class="input" name="period" aria-label="${t("review.review")}${year ? t("review.year") : t("review.month")}" required
        ${year ? 'type="number" min="1000" inputmode="numeric"' : 'type="month" min="1000-01"'}
        max="${last}" value="${r.period}">
      <button class="btn btn-secondary">${t("review.view")}</button>
    </form>
    <button class="btn btn-secondary" id="export-review" ${state.masked ? "disabled" : ""}>
      ${state.masked ? t("review.showAmountsToExport") : t("review.exportCsv")}</button>
  </div>`;
}

export function renderReview(container) {
  const {review:r,today} = state.dashboard;
  const {opening:a,closing:b,total,goal} = r;
  const gaps = r.intervals.filter(s => s.accountGap || s.costGap);
  const targetTab = {income:"expenses",spending:"expenses",investment:"accounts",funding:"accounts",adjustment:"accounts",
    stock:"stockpile",switch:"stockpile",premium:"stockpile"};
  const evidence = disclosure("evidence",t("review.supportingEvidence"),`<b>${r.evidence.length} ${t("review.entries")}</b>`,
    t("review.statisticsOnlyEntriesReconciledPayments"),link("expenses",t("review.viewTransactions")));
  container.innerHTML = `
    ${periodControl(r,today)}
    <section class="card review-totals">
      <div class="panel-top"><h2>${r.start} ${t("review.to")} ${r.end}</h2><span>${r.live ? t("report.live") : t("review.fromSnapshots")} ${t("review.beijingTime")}</span></div>
      <div class="review-balance">
        <div><span>${t("review.opening")} ${r.baseline}</span>${value(a?.worth,false)}</div>
        <div><span>${r.live ? t("review.liveWorth") : t("review.closingNetWorth")}</span>${value(b?.worth,false)}</div>
        <div><span>${t("report.change")}</span>${value(total?.change)}</div>
        <button data-jump="gap"><span>${t("report.gap")} ${glyph("arrow")}</span>${value(total?.gap)}</button>
      </div>
      ${r.warnings.length ? `<div class="plan-help">${r.warnings.map(w => `<div>${esc(w)}</div>`).join("")}${link("history",t("review.viewSnapshots"))}</div>` : ""}
    </section>
    <div class="review-columns">
      <section class="card review-ledger">
        <div class="panel-top"><h2>${t("review.whatChangedNetWorth")}</h2><span>${t("review.netImpact")}</span></div>
        ${r.groups.map(g => disclosure(g.key,reviewLabels[g.key],value(g.cents),reviewNotes[g.key],
          (g.key==="investment" ? `<p>${t("report.realizedPart")} ${money(r.realized,true)} ${t("review.unrealizedChange")} ${money(g.cents-r.realized,true)}</p>` : "") +
          link(targetTab[g.key],t("review.openRelatedRecords")))).join("")}
        <div class="review-sum"><b>${t("report.explained")}</b>${value(r.explained)}</div>
        ${disclosure("gap",t("report.gap"),value(total?.gap),
          t("review.changeInNetWorthMinus") +
          (total ? "" : t("review.aBoundaryIsMissingOnly")) +
          ` ${t("review.intervalSummary", {total:r.intervals.length,count:gaps.length})}`,
          link("history",t("review.checkSnapshots"))+link("accounts",t("review.checkAccounts"))+link("stockpile",t("review.checkInventory")))}
        ${evidence}
      </section>
      <div class="review-side">
        <section class="card">
          <div class="panel-top"><h2>${r.period.length===4 ? t("overview.annual") : t("review.monthly")}${t("overview.goals")}</h2>
            <button class="text-action" id="review-goals">${t("review.setGoals")}${glyph("arrow")}</button></div>
          ${goalCard(t("review.closingNetWorth"),b?.worth,goal.worth_cents)}
          ${goalCard(t("report.surplus"),r.surplus,goal.surplus_cents)}
          <p>${t("review.surplusEqualsConfirmedIncomeMinus")}</p>
        </section>
        <section class="card">
          <div class="panel-top"><h2>${t("review.openingAndClosing")}</h2>${link("history",t("review.snapshots"))}</div>
          ${[[t("report.funds"),"funds"],[t("report.debt"),"debt"],[t("review.cost"),"cost"],[t("report.inventory"),"stock"]].map(([label,key]) =>
            `<div class="review-pair"><span>${label}</span><b class="num">${money(a?.[key])} → ${money(b?.[key])}</b></div>`).join("")}
          <p>${t("review.netWorthEqualsFundsMinus")}</p>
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
    pages(target,rows,x => entry({...x,label:(reviewLabels[x.key] || t("review.excluded")) + " · " + x.label}),"span-"+span.to);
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
