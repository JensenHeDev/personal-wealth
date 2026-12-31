**简体中文** | [English](../en/deployment.md) · [首页](../../README.md) · [使用指南](guide.md)

# 部署自己的服务

在独立副本上操作。正式启动会初始化或迁移数据库。先在隔离预览熟悉流程，再为现有账本制作可恢复的[备份](backup.md)。升级背景见[历史记录](../RELEASE-3.0.0.md)。

## 常驻服务与容器

通过私有运行配置提供独立、稳定的 `SESSION_SECRET`，至少 16 个字符，使用强随机值。安装 Node.js 22.5+ 并确认 `node:sqlite` 可用。

```sh
npm ci --omit=dev
npm start
```

默认地址为 `http://127.0.0.1:3080`。未配置远端库时使用 SQLite，默认 `data/wealth.db`，可用 `DATABASE_PATH` 指定。首次注册后配置 `ALLOW_REGISTRATION=false` 并重启。对外使用 HTTPS 和受限反向代理。[Dockerfile](../../Dockerfile) 使用容器端口 3080。持久化挂载 `/app/data` 并限制宿主端口暴露范围。

## Vercel 与定时任务

[函数入口](../../api/index.js)和[路由](../../vercel.json)按站点根路径配置。使用持久化远端数据库。优先识别 Neon PostgreSQL 的 `DATABASE_URL` 或 `POSTGRES_URL`，其次是 Turso 的 `TURSO_DATABASE_URL` 或 `LIBSQL_URL` 及 `TURSO_AUTH_TOKEN`。只配置所需后端。另设独立 `CRON_SECRET`，限制公开注册。

常驻服务从北京时间 23:50 起尝试归档。Windows 本机模式依赖应用运行。Vercel Cron 在 UTC 15:50 请求 `/api/cron/daily-snapshot`，部分失败返回 503。检查当天快照和缺口，停机不会自动补算历史。平台限制可能影响上传、事务和调度。上线前核对[安全指南](../../SECURITY.md)。
