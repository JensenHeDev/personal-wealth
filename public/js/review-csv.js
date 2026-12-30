import { reviewLabels, reviewNotes } from "./review-model.js";

export function csvEscape(val) {
  let str = val == null ? "" : String(val);
  // Keep imported descriptions as text, including after a spreadsheet trims whitespace.
  if (/^\s*[=+@-]/.test(str) && !/^[+-]?\d+(?:\.\d+)?$/.test(str)) str = "'" + str;
  return /[",\n\r]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}

function yuan(n) {
  if (n == null) return "未知";
  const digits = String(Math.abs(n)).padStart(3,"0");
  return (n < 0 ? "-" : "") + digits.slice(0,-2) + "." + digits.slice(-2);
}

// Use the exact report shown on screen, including its original cut-off and
// any missing endpoints. The download button never needs a second live read.
export function reviewCsv(r) {
  const rows = [
    ["财务复盘",r.period,"人民币元","北京时间"],
    ["统计区间",r.start,r.end,r.live ? "截至当前余额" : "历史快照"],
    ...r.warnings.map(w => ["提示",w]),
    ["日期","取值","净资产","资金（含溢缴款）","负债","库存成本","库存计入值"],
    ...[[r.baseline,"期初",r.opening],[r.end,"期末",r.closing]].map(([date,label,p]) =>
      [date,label,...[p?.worth,p?.funds,p?.debt,p?.cost,p?.stock].map(yuan)]),
    [],["指标","金额","口径"],
    ["净资产变化",yuan(r.total?.change)],
    ...r.groups.map(g => [reviewLabels[g.key],yuan(g.cents),reviewNotes[g.key]]),
    ["已归因合计",yuan(r.explained)],["待核对差额",yuan(r.total?.gap)],
    ["确认收支结余",yuan(r.surplus),"已含在归因内"],["其中投资已实现",yuan(r.realized),"已含在投资损益内"],
    ["期末净资产目标",r.goal.worth_cents ? yuan(r.goal.worth_cents) : "未设置"],
    ["收支结余目标",r.goal.surplus_cents ? yuan(r.goal.surplus_cents) : "未设置"],
    [],["基准日（不含）","截止日（含）","净资产变化","资金变化","负债变化","库存成本变化","资金负债差额","库存成本差额","待核对差额"],
    ...r.intervals.map(s => [s.from,s.to,...[s.change,s.funds,s.debt,s.basis,s.accountGap,s.costGap,s.gap].map(yuan)]),
    [],["日期","归因","明细","净影响","其中已实现"],
    ...r.groups.flatMap(g => g.rows.map(e => [e.date,reviewLabels[g.key],e.label,yuan(e.cents),e.realized == null ? "" : yuan(e.realized)])),
    [],["日期","辅助证据（不计入归因）","参考金额"],
    ...r.evidence.map(e => [e.date,e.label,yuan(e.cents)]),
  ];
  return "\uFEFF" + rows.map(row => row.map(csvEscape).join(",")).join("\r\n");
}
