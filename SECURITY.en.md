[简体中文](SECURITY.md) | **English** · [Home](README.en.md)

# Security

## Report privately

Check the repository’s Security page for private vulnerability reporting. If unavailable, request a private contact channel in a public issue without disclosing details. Keep exploit details, payloads, real records and logs private. Include affected versions, platform, impact, minimal synthetic reproduction steps and any suggested fix in the private report. Revoke or rotate exposed credentials first.

## Protect your ledger

- Use unique strong passwords, HTTPS and restricted registration. The server uses salted scrypt password hashes and HttpOnly session cookies. Supply secrets through private runtime settings. Restrict database and data directory access.
- Use aliases or last digits. Never enter full card numbers, verification codes or banking credentials. Privacy mode only masks the display. JSON, CSV, databases and local drafts can contain sensitive data. Protect them at rest and regularly test [restore](docs/en/backup.md) in isolation.
- Connect only to trusted services. Restore uploads go to the selected service. Automatic quotes contact external providers. On shared devices resolve drafts, sign out and clear site data.
- Keep native bridges unavailable to remote pages. When changing permissions, check origin, main frame, user activation and revocation on navigation. See [clients](docs/en/clients.md).
