[简体中文](../zh-CN/api.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# HTTP API quick reference

These same-origin endpoints serve the web client. Consult the [router](../../server/routes.mjs) and [client](../../public/js/api.js) for exact payloads. Run this read-only check in the isolated preview’s developer console.

```js
const response = await fetch("/api/auth/status", { headers: { "Accept-Language": "en" } })
console.log(response.status, response.ok)
```

| Method and path | Purpose |
| --- | --- |
| `GET /api/auth/status` | Check session and registration status. Use POST for `/api/auth/register`, `/api/auth/login` and `/api/auth/logout`. |
| `GET /api/dashboard?scope=overview` | Read the overview. `GET /api/pages?scope=expenses` retrieves paginated transactions. |
| `GET /api/sync/version` and `POST /api/sync/entries` | Check the revision and handle individual drafts and receipts. |
| `GET /api/review?period=2026-04` | Read a monthly review. Append `&format=csv&lang=en` for an English CSV. |
| `GET /api/export?format=json` | Download a full backup in an authenticated session. Use `format=csv` for analysis. |
| `POST /api/import/start`, `chunk`, `preview`, `commit`, `cancel` | All share the `/api/import/` prefix. Keep the same session and preview proof through the [restore flow](../../server/restore.mjs). Commit replaces the ledger. |

Writes require `X-Requested-With: PersonalWealth`. For JSON send `Content-Type: application/json`. Authentication uses a session cookie. The client sends `X-Ledger-Owner` to catch account changes. Selected legacy creates use `X-Idempotency-Key` to retain successful responses in the same process for 60 seconds. Reuse persistent business IDs as well.

Explicit `lang=en` or `lang=zh-CN` takes precedence over `Accept-Language`. The legacy default is Chinese. Branch on status codes, keeping translated messages for display. Check inputs on 400, session on 401 and request context and headers on 403. On 409 reload and confirm. Wait before retrying a 429. See [security](../../SECURITY.en.md).
