[简体中文](../zh-CN/guide.md) | **English** · [Home](../../README.en.md)

# From your first balance check to month-end

Choose a language at sign-in or in settings. System uses Simplified Chinese for Chinese locales and English elsewhere. Account names, notes and imported merchants stay in their original language. Currency and ledger dates stay the same.

## Establish the starting balance

Suppose your wallet contains CNY 200 after lunch. Enter 200 in Accounts. Record the CNY 35 lunch as **Statistics only**. To track future spending, enable transaction tracking and confirm the date and opening balance. Buy a CNY 12 coffee and charge it to this wallet. The balance should now be CNY 188.

- When a balance differs, record a missing transaction if you have the receipt. If you only know the correct balance, make a balance adjustment and explain why.
- Reverse mistakes. For money returned by a merchant, refund the original expense. Record transfers and repayments separately to avoid counting spending twice.
- **Add entry** accepts a single English or Chinese entry, such as `Spent 12 on coffee yesterday`. Check the date, amount and category. For multiple items, foreign currencies or uncertain amounts, determine the exact CNY value and enter each item separately. Check the date and account each time you use a template.

## Import a statement

Open Transactions and choose the statement import action. Use HTTPS or a loopback address. CSV, TSV, XLS and XLSX files are parsed on your device. Limits are 8 MiB per file, 5,000 rows and 100 columns per sheet, and 1,000 confirmed entries per batch.

1. Check the encoding, sheet and header row. Use a date with amount and direction, or a date with separate debit and credit columns. Try `Date,Direction,Amount,Currency,Merchant`. Verify that all amounts are in CNY.
2. Review status, category, possible duplicates and balance changes. Enter refunds, transfers and repayments separately. Past entries are for statistics only. Today’s entries can affect eligible accounts.
3. Only the selected normalized records and deduplication identifiers go to the service when you confirm. To undo a batch, reverse linked refunds first and then reverse the batch in import history.

## Plan and review the month

Use Bills and plans for income, fixed expenses and credit due dates. Set reminders and recurrence. Record payments or receipts as they happen, in parts if needed. Indicate when the balance already reflects a payment. A due date never initiates a payment.

Compare snapshots, select a month or year in Review and trace unusual changes to their entries. Use historical evidence to fill gaps. A copy of today’s balances is only a reference. See [accounting](accounting.md), [clients and drafts](clients.md) and [backups](backup.md).
