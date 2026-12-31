[简体中文](../zh-CN/backup.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# Backups, migration and rollback

**Restoring replaces the current account’s ledger and related settings.** Use [statement import](guide.md) to add selected transactions. Both JSON and CSV are plaintext. CSV supports analysis but cannot restore the ledger.

1. Export the full JSON file in settings and store it securely. Download any previous rollback copy you need to keep. A concurrent write can interrupt an export with HTTP 409. Wait for writes to finish, then export again.
2. Verify the target service, account and backup date. Resolve local drafts, then select the JSON file. It goes to the current service for staging and validation. Review counts, changes with equal counts, collections that will be cleared and settings.
3. Confirm again, then check balances, snapshots and linked transactions. Preview again if the ledger changed. If the result is uncertain, retry the original confirmation to check the receipt. To roll back, download and restore the copy made before the latest successful replacement. Only one copy is retained. This does not revert software or schema versions.

The web uploader accepts files up to 48 MiB in 256 KiB chunks, with a 32 MiB limit after formatting is removed. One upload per user expires after an hour. With Web Crypto, reselect the same file to resume. Otherwise retry in the original dialog. Legacy gzip restores have a 32 MiB decompressed limit. Native pickers have a separate 5 MiB limit. Use the web uploader for larger files. Hosting limits may be lower.

The current format is JSON v12. Supported inputs include structurally compatible unversioned backups and v3–v12. Older files can lack newer collections. Drafts, device preferences and local category corrections stay behind. See [security](../../SECURITY.en.md).
