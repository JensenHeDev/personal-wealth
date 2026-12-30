import "./isolated-env.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { expenseChartDays, renderDonutChart, renderExpenseBarChart, renderNetWorthChart } from "../public/js/chart.js";
import { assetShares, deltaArrow, formatMoney } from "../public/js/format.js";

test("空账本的构成条为空，有余额时两项合计 100%", () => {
  assert.deepEqual(assetShares(0, 0), { fundsPct: 0, stockpilePct: 0 });
  assert.deepEqual(assetShares(0, 500), { fundsPct: 0, stockpilePct: 100 });
  assert.deepEqual(assetShares(1500, 0), { fundsPct: 100, stockpilePct: 0 });
  assert.deepEqual(assetShares(100, 200), { fundsPct: 33, stockpilePct: 67 });
});

test("盈亏有方向提示，防窥时正负金额显示相同", () => {
  assert.deepEqual([123, 0, -123].map(deltaArrow), ["▲ ", "", "▼ "]);
  const masked = (value) => formatMoney(value, { masked: true, showSign: true });
  assert.equal(masked(123), masked(-456));
  assert.doesNotMatch(masked(123), /\d/);
});

test("空序列与非正分项只给出文字提示，不创建空的交互图表", () => {
  const mount = {};
  renderNetWorthChart(mount, []);
  assert.match(mount.innerHTML, /尚未生成每日资产快照/);
  assert.doesNotMatch(mount.innerHTML, /<svg|tabindex/);
  renderExpenseBarChart(mount, { today: "2024-03-03" });
  assert.match(mount.innerHTML, /暂无消费记录/);
  assert.doesNotMatch(mount.innerHTML, /<svg|tabindex/);
  renderDonutChart(mount, { segments: [{ valueCents: 0 }, { valueCents: -500 }] });
  assert.match(mount.innerHTML, /暂无数据/);
  assert.doesNotMatch(mount.innerHTML, /<svg|tabindex/);
});

test("消费趋势单日有记录，跨闰日补齐 14 天并保留零值", () => {
  const days = expenseChartDays([{ expense_date: "2024-02-29", amount_cents: 123 }], "2024-03-03");
  assert.equal(days.length, 14);
  assert.equal(days[0].date, "2024-02-19");
  assert.deepEqual(days[10], { date: "2024-02-29", totalCents: 123, count: 1 });
  assert.equal(days.filter((d) => !d.count && !d.totalCents).length, 13);
});

test("多日趋势按日汇总，跨年首尾都计入，忽略范围外的记录", () => {
  const days = expenseChartDays([
    { expense_date: "2025-12-30", amount_cents: 900 },
    { expense_date: "2025-12-31", amount_cents: 100 },
    { expense_date: "2026-01-06", amount_cents: 25 },
    { expense_date: "2026-01-06", amount_cents: 76 },
    { expense_date: "2026-01-13", amount_cents: 250 },
    { expense_date: "2026-01-14", amount_cents: 900 },
  ], "2026-01-13");
  assert.deepEqual(days.filter((d) => d.count), [
    { date: "2025-12-31", totalCents: 100, count: 1 },
    { date: "2026-01-06", totalCents: 101, count: 2 },
    { date: "2026-01-13", totalCents: 250, count: 1 },
  ]);
});
