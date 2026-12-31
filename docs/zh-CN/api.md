**简体中文** | [English](../en/api.md) · [首页](../../README.md) · [使用指南](guide.md)

# HTTP 接口速查

这是网页客户端使用的同源接口。以[路由实现](../../server/routes.mjs)和[客户端封装](../../public/js/api.js)为准。启动隔离预览后，可在该页面的开发者控制台执行以下只读检查。

```js
const response = await fetch("/api/auth/status", { headers: { "Accept-Language": "en" } })
console.log(response.status, response.ok)
```

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/auth/status` | 检查登录与注册状态。注册、登录和退出使用 `POST /api/auth/register`、`/api/auth/login`、`/api/auth/logout`。 |
| `GET /api/dashboard?scope=overview` | 读取总览。`GET /api/pages?scope=expenses` 读取分页收支。 |
| `GET /api/sync/version`、`POST /api/sync/entries` | 核对版本，处理单笔草稿与回执。 |
| `GET /api/review?period=2026-04` | 查看月度复盘。加 `&format=csv&lang=en` 下载英文表格。 |
| `GET /api/export?format=json` | 全量备份。`format=csv` 用于分析。需要在登录会话内自行保存下载文件。 |
| `POST /api/import/start`、`chunk`、`preview`、`commit`、`cancel` | 后四项同属 `/api/import/`。按[恢复流程](../../server/restore.mjs)使用同一任务和预览凭据，提交会覆盖当前账本。 |

写操作带 `X-Requested-With: PersonalWealth`，JSON 请求用 `Content-Type: application/json`。使用会话 Cookie，客户端用 `X-Ledger-Owner` 防止账号切换后错写。部分旧式新增接口用 `X-Idempotency-Key` 在进程内保留成功结果 60 秒，持久业务编号仍须复用。

显式 `lang=en` 或 `lang=zh-CN` 优先于 `Accept-Language`，未指定时兼容中文。按状态码处理失败，禁止通过解析翻译后的错误文本判断业务。400 核对输入，401 检查登录，403 核对请求来源与请求头，409 重新读取并确认，429 等待后重试。详见[安全指南](../../SECURITY.md)。
