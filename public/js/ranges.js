export function dateRange(rows, today, range) {
  if (range === "all") return rows;
  const since = new Date(Date.parse(today) - (Number(range) - 1) * 86400000).toISOString().slice(0, 10);
  return rows.filter(s => s.snapshot_date >= since && s.snapshot_date <= today);
}
