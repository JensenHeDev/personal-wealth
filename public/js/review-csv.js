import { currentLanguage, translator } from "./i18n.js";

export function csvEscape(val) {
  let str = val == null ? "" : String(val);
  // Keep imported descriptions as text, including after a spreadsheet trims whitespace.
  if (/^\s*[=+@-]/.test(str) && !/^[+-]?\d+(?:\.\d+)?$/.test(str)) str = "'" + str;
  return /[",\n\r]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}

function formatYuan(n) {
  const digits = String(Math.abs(n)).padStart(3,"0");
  return (n < 0 ? "-" : "") + digits.slice(0,-2) + "." + digits.slice(-2);
}

// Use the exact report shown on screen, including its original cut-off and
// any missing endpoints. The download button never needs a second live read.
export function reviewCsv(r, language = currentLanguage()) {
  const t = translator(language);
  const yuan = n => n == null ? t("report.unknown") : formatYuan(n);
  const rows = [
    [t("report.title"),r.period,t("report.currency"),t("report.time")],
    [t("report.period"),r.start,r.end,r.live ? t("report.live") : t("report.history")],
    ...r.warnings.map(w => [t("report.warning"),w]),
    [t("report.date"),t("report.endpoint"),t("report.worth"),t("report.funds"),t("report.debt"),t("review.cost"),t("report.inventory")],
    ...[[r.baseline,t("report.start"),r.opening],[r.end,t("report.end"),r.closing]].map(([date,label,p]) =>
      [date,label,...[p?.worth,p?.funds,p?.debt,p?.cost,p?.stock].map(yuan)]),
    [],[t("report.metric"),t("report.amount"),t("report.method")],
    [t("report.change"),yuan(r.total?.change)],
    ...r.groups.map(g => [t("group." + g.key),yuan(g.cents),t("note." + g.key)]),
    [t("report.explained"),yuan(r.explained)],[t("report.gap"),yuan(r.total?.gap)],
    [t("report.surplus"),yuan(r.surplus),t("report.included")],[t("report.realized"),yuan(r.realized),t("report.includedReturns")],
    [t("report.worthGoal"),r.goal.worth_cents ? yuan(r.goal.worth_cents) : t("report.unset")],
    [t("report.surplusGoal"),r.goal.surplus_cents ? yuan(r.goal.surplus_cents) : t("report.unset")],
    [],[t("report.from"),t("report.to"),t("report.change"),t("report.assetChange"),t("report.debtChange"),t("report.costChange"),t("report.accountGap"),t("report.costGap"),t("report.gap")],
    ...r.intervals.map(s => [s.from,s.to,...[s.change,s.funds,s.debt,s.basis,s.accountGap,s.costGap,s.gap].map(yuan)]),
    [],[t("report.date"),t("report.reason"),t("report.detail"),t("report.impact"),t("report.realizedPart")],
    ...r.groups.flatMap(g => g.rows.map(e => [e.date,t("group." + g.key),e.label,yuan(e.cents),e.realized == null ? "" : yuan(e.realized)])),
    [],[t("report.date"),t("report.evidence"),t("report.reference")],
    ...r.evidence.map(e => [e.date,e.label,yuan(e.cents)]),
  ];
  return "\uFEFF" + rows.map(row => row.map(csvEscape).join(",")).join("\r\n");
}
