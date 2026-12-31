[简体中文](../zh-CN/deployment.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# Deploy your own service

Work in a separate checkout. Normal startup initializes or migrates the target database. Try the isolated preview first and create a restorable [backup](backup.md) before upgrading. See the [historical upgrade notes](../RELEASE-3.0.0.md).

## Persistent server and containers

Supply a stable, independently generated `SESSION_SECRET` of at least 16 characters through private runtime settings. Use Node.js 22.5+ with `node:sqlite` available.

```sh
npm ci --omit=dev
npm start
```

The default address is `http://127.0.0.1:3080`. Without a remote database the service uses SQLite at `data/wealth.db`. Set `DATABASE_PATH` to override it. After initial registration, set `ALLOW_REGISTRATION=false` and restart. Use HTTPS and a restricted reverse proxy for external access. The [Dockerfile](../../Dockerfile) uses port 3080. Persist `/app/data` and restrict published host ports.

## Vercel and scheduling

The [function](../../api/index.js) and [routes](../../vercel.json) assume the site root. Use a persistent remote database. Neon PostgreSQL via `DATABASE_URL` or `POSTGRES_URL` takes priority over Turso via `TURSO_DATABASE_URL` or `LIBSQL_URL` with `TURSO_AUTH_TOKEN`. Configure only the selected backend. Set an independent `CRON_SECRET` and restrict registration.

The persistent service attempts daily snapshots from 23:50 Beijing time. Windows local mode requires the app to be running. Vercel Cron requests `/api/cron/daily-snapshot` at 15:50 UTC. Partial failure returns 503. Check snapshots and gaps. Downtime cannot be reconstructed automatically. Hosting limits may affect uploads, transactions and scheduling. Review [security](../../SECURITY.en.md) before going live.
