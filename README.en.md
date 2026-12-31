[简体中文](README.md) | **English**

![Personal Ledger, a personal finance and asset tracker](docs/assets/brand/pw-hero-banner-en.jpg)

[![Web 3.0.0](https://img.shields.io/badge/Web-3.0.0-126b65)](package.json) [![Windows x64 3.0.2](https://img.shields.io/badge/Windows_x64-3.0.2-2563eb)](desktop/package.json) [![Android 3.0.1](https://img.shields.io/badge/Android-3.0.1-247346)](mobile/package.json) [![简体中文 / English](https://img.shields.io/badge/简体中文-English-475569)](public/js/i18n.js) [![GitHub stars](https://img.shields.io/github/stars/JensenHeDev/personal-wealth?style=flat)](https://github.com/JensenHeDev/personal-wealth) [![MIT](https://img.shields.io/badge/License-MIT-475569)](LICENSE)

# Personal Ledger

**How much did you spend, what do you own, and what can you afford to spend next?** Start with a balance check. Track individual transactions where you need detail, then see how credit bills, investments and inventory affect your net worth.

[User guide](docs/en/guide.md) · [Worked examples](docs/en/accounting.md) · [Backups and migration](docs/en/backup.md) · [Self-hosting](docs/en/deployment.md) · [Social preview](docs/assets/brand/pw-social-preview-en.png)

## Try a sample ledger

Use Node.js 22.5+ with `node:sqlite` available. A current 22.x maintenance release is recommended. Run these commands from the repository root.

```sh
npm ci
node --no-warnings scripts/isolated-preview.mjs
```

Open the printed loopback address and register with fictitious details. The preview uses an in-memory database and simulated quotes. Ctrl+C discards the ledger. Drafts and preferences may persist in the browser, so use a separate profile.

1. In Accounts, set your cash balance to CNY 1,000. Confirm the opening balance and enable transaction tracking.
2. Select **Add entry** and enter “Spent 35.60 on lunch”. Check the date, category and cash account before saving. Your balance should be CNY 964.40.
3. If the CNY 1,000 balance already included lunch, choose **Statistics only** when logging the expense. It counts toward your budget and leaves cash at CNY 1,000.

![Sample overview showing net worth of CNY 119,600 and available cash of CNY 50,474 over 30 days](docs/assets/screenshots/overview-en.png)

## Choose where to keep your ledger

| Client | Where your data lives |
| --- | --- |
| Web and PWA | Connect to your service. Choose English, Simplified Chinese or System at sign-in or in settings. |
| [Windows x64](https://github.com/JensenHeDev/personal-wealth/releases/tag/v3.0.2) | The installer and portable app both support local SQLite and remote services. Switching modes leaves each ledger in place. |
| [Android](https://github.com/JensenHeDev/personal-wealth/actions/workflows/build-android.yml) | Connect over HTTPS. Long-press the app icon for connection settings. Download a debug APK from a successful build. |

Version badges reflect the source manifests. The bilingual changes are in this source tree. Previously published packages are unchanged. The interface, messages and reports follow your language choice. Calculations use integer CNY cents and Beijing dates. Names and notes stay as entered.

**Export a full JSON backup before moving devices.** Restoring replaces the current account’s ledger. CSV is for analysis and cannot restore a ledger. Offline drafts stay on the device until you review them. Reconnecting never posts them automatically.

## Documentation

| Task | Start here |
| --- | --- |
| Record, import and review | [User guide](docs/en/guide.md) · [Accounting and valuation](docs/en/accounting.md) |
| Sync, migrate and deploy | [Clients and drafts](docs/en/clients.md) · [Backups and restore](docs/en/backup.md) · [Deployment](docs/en/deployment.md) |
| Explore the code and API | [Architecture](docs/en/architecture.md) · [Data model](docs/en/data-model.md) · [API](docs/en/api.md) |
| Build, test and report issues | [Development](docs/en/development.md) · [Contributing](CONTRIBUTING.en.md) · [Security](SECURITY.en.md) |

### Release Windows x64

For a new release, update the desktop manifest and lockfile together and add `docs/windows/<version>.md`. In [Release Windows x64](https://github.com/JensenHeDev/personal-wealth/actions/workflows/release-windows.yml), select main and enter the desktop version without v. The workflow tests installation and startup, checks draft assets and publishes automatically. Check existing runs before starting one. Retry failed jobs and verify existing releases without replacing their assets. See the [3.0.2 release notes](docs/windows/3.0.2.md).

The code is [MIT licensed](LICENSE). Redistribute it with the [third-party notices](public/NOTICE.txt), [Vue license](public/js/components/vue-LICENSE.txt), [SheetJS CE attribution](public/vendor/sheetjs/README.md) and [Apache-2.0 license](public/vendor/sheetjs/LICENSE).
