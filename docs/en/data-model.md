[简体中文](../zh-CN/data-model.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# Data model and invariants

The [schema](../../server/db.mjs) and [migrations](../../server/migrations.mjs) define storage. [Backup validation](../../server/backup.mjs) and [restore mapping](../../server/restore-rows.mjs) define interchange. JSON v12 identifies the backup format independently of client versions.

| Domain | Relationships and invariants |
| --- | --- |
| Users and accounts | Reads and writes are scoped to the owner. Asset and credit accounts track balances and debts separately. Tracking preserves an opening balance. Row revisions prevent stale overwrites. |
| [Transactions](../../server/cash.mjs) | An ID identifies each operation. Refunds reference an expense. Transfers reference both accounts. Past entries may affect statistics alone. Reversals retain a trace. |
| [Plans](../../server/planning.mjs) and [payments](../../server/payments.mjs) | A schedule produces occurrences. Payments reference a plan and optionally an account. Outstanding payments and current cash are calculated separately. |
| [Investments](../../server/investments.mjs) and [inventory](../../server/items.mjs) | Positions reference investment events. Batches carry quantity and valuation events. Order matters. Reverse the newest event first. |
| [Snapshots](../../server/archive.mjs) | Owner and ledger day identify a snapshot. Source, original values and revisions distinguish copied, backdated and verified balances. |
| [Imports](../../server/statements.mjs) | Batch and row identifiers connect source transactions to entries. Upload chunks, restore previews and ledger revisions protect replacements. |

Monetary fields usually end in `_cents`. Distinguish integer cents in storage from decimal yuan strings accepted by some endpoints. Keep translated labels out of type fields. See [accounting](accounting.md) and [restore](backup.md).
