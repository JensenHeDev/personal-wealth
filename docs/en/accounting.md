[简体中文](../zh-CN/accounting.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# Amounts, balances and valuation

Ledger days use Beijing time (UTC+8). Monetary calculations use integer CNY cents. Changing languages leaves dates, amounts and category codes intact.

| Action | Account change in CNY | Net worth change in CNY | Spending |
| --- | --- | ---: | --- |
| Spend 100 in cash | Cash −100 | −100 | +100 |
| Charge 100 to credit | Debt +100 | −100 | +100 |
| Repay 100 in cash | Cash −100, debt −100 | 0 | No additional spending |
| Transfer 500 | One account −500, another +500 | 0 | None |
| Record 100 for statistics only | None | 0 | +100 |

## Read the three numbers separately

- **Net worth** equals funds less debt plus the included inventory value. Overpayments count toward funds but are unavailable as cash. Unused credit, coupon face values and future wages are excluded.
- **Cash available over 30 days** deducts emergency reserves, overdue obligations and unpaid fixed costs and credit due in the period. Missing bills may require a provisional reserve. A fixed expense included in a credit bill is reserved once. A negative figure is a shortfall.
- **Remaining budget** subtracts this month’s spending, including statistics-only entries, from its budget. Set the budget to zero to turn off reminders for that month.

## Distinguish returns from changes in assets

Confirm brokerage cash, units and total cost first. Buying fees increase cost. Sales use moving weighted-average cost. Units support six decimal places and unit prices four. Monetary values round to cents. Deposits and withdrawals change principal. Review dividends, fees and price movements separately. Without cost data, only changes in market value can be shown. Automatic quotes send tickers to external providers. An estimate can differ from confirmed NAV.

Record savings separately from cashback. Only money received can affect cash. Track purchases, consumption and sales by inventory batch. Reverse events newest first. Switching between cost and current value affects net worth, so review the valuation change separately. See the [data model](data-model.md).
