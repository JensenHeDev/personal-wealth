[简体中文](../zh-CN/clients.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# Clients, language and local drafts

To share a ledger, connect every device to the same service and sign in to the same account. Verify the service address and balances on a new device.

- **Web and PWA** share language changes across same-origin tabs. The static cache holds interface assets and offline guidance. Ledger API responses are excluded. A cold start offline is unreliable. Existing editors retain input. Reopen them for fully updated labels.
- **Windows** local mode stores `data/wealth.db` under the app’s user data directory. The desktop stores a separate language preference that survives loopback port changes. Remote pages have independent preferences and no access to local file pickers or native reminders. Switching modes keeps each ledger in place.
- **Android** opens the [default service](https://personal-wealth-liart.vercel.app). Long-press the icon for connection settings or enter your own HTTPS address after a connection failure. Native screens use the device language. Choose the web language independently. Browser and app sessions are separate. The remote view has no native bridge.

## After losing connectivity

Once signed in with a loaded ledger, you can save entries and bill payments or receipts as local drafts. Foreground version checks normally run about every five seconds, or every 15 seconds in data saver mode. Tabs also notify one another after saves. Active forms retain input.

On reconnect or resume, check the service, account, date and revision before confirming each draft. Look up the original receipt if the outcome is uncertain. Nothing posts automatically. Restores, deletions and settings are never queued. Drafts survive sign-out on the same device. Resolve them before clearing site data. See [backups](backup.md).
