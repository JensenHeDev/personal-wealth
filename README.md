# Personal Ledger · 个人资产管理仪表盘（v2.0.0）

清爽、可信、克制的私有个人财务与每日净资产工作台。支持 **本地 SQLite 单机零配置运行** 与 **Vercel + Neon PostgreSQL / Turso 云端永久免费部署**。

## 核心特性与口径
1. **登录、数据隔离与备份闭环**
   - 密码使用 `crypto.scrypt` 加随机盐哈希存储，会话令牌经 `HMAC-SHA256` 哈希后存入数据库，Cookie 启用 `HttpOnly` + `SameSite=Lax`（HTTPS 下自动启用 `Secure`）。
   - 支持通过环境变量 `ALLOW_REGISTRATION=false` 在创建完自己的账号后关闭公开注册。
   - 支持一键隐藏全站金额（`¥ ••••••`，快捷键 `M`）、导出全量 JSON / CSV 备份，以及 **从 JSON 备份一键恢复当前账号数据**。
2. **信用付 / 负债**
   - **信用卡**：内置 30+ 家发卡银行下拉框（并支持自定义输入），只需填写**授权额度**与**剩余额度（云闪付可用额度）**，系统自动按 `当前欠款 = max(0, 授权额度 − 剩余额度)` 实时算出欠款并联动「每日快速盘点」。
   - **花呗 / 白条 / 其他信用付**：直接手动填写当前欠款。
   - `负债总额 = 所有信用卡自动算出的欠款 + 花呗欠款 + 白条欠款`；信用卡授权额度与剩余额度仅做展示，不计入负债或资产。
   - 安全红线：拦截完整银行卡号输入，不收集网银密码、短信验证码或 CVV。
3. **理财与资金账户（支持 A 股 / 场内 ETF / 支付宝公募基金自动行情与批量导入）**
   - 现金账户（储蓄卡、微信零钱等）手动录入；股票/ETF 与支付宝公募基金支持 **单条连续录入（「保存并继续添加」）** 与 **多行文本批量导入（`POST /api/fund-accounts/batch`，每行 `代码 份额` 一次查净值自动命名入库）**。
   - 左栏支持按 **股票/ETF、支付宝/公募基金、现金/储蓄卡** 三大可折叠分组展示（含每组小计与当日盈亏）、分类筛选与中文/代码实时搜索；「快速盘点」自动置顶手动现金与信用账户，并将已开自动行情的持仓收进底部折叠区（附一键同步）。
   - **零依赖三级降级行情引擎（`server/market.mjs`）**：
     - A 股 / 场内 ETF / 可转债：`腾讯财经` → `新浪财经` → `东方财富`（批量合并请求 + 北交所老号段僵尸报价拦截）。
     - 支付宝 / 场外公募基金：`天天基金实时估值` → `天天基金静态净值档案` → `新浪基金净值`。
     - 内置 60 秒缓存 + 按源 5 分钟熔断冷却（Circuit Breaker），单源限流自动无缝切备胎，断网或异常不阻塞记账。
   - `资金总额 = 各资金账户当前余额合计`；`当日投资盈亏 = 股票当日盈亏 + 基金当日盈亏`。
4. **每日消费与预算（独立统计，不二次扣减净资产）**
   - 精选 8 大高频分类，配备 **月度消费分类环形图（点击扇区联动过滤明细）** 与 **近 14 天每日消费趋势柱状图**，支持固定语义快捷周期筛选、中文 IME 安全关键词搜索与定高内部吸顶滑动框。
   - 支持设置「月度消费预算上限」（满 85% 自动变红预警），自动按日常日均推算 **月底预计总花费与预计结余/超支**，并支持勾选「大额/偶发支出」。
5. **薅羊毛账本（独立统计，不计入净资产）**
   - 提供羊毛类型落袋收益分布、兑现转化进度、固定快捷周期 + 状态筛选、中文关键词搜索与定高滑动明细框；未兑现立减金/优惠券仅展示面值，不当现金。
6. **囤货估值**
   - 支持在「成本价」与「当前估值」两种统计口径间一键切换，配备 **Top 6 成本 vs 当前估值对比条形图**、单品浮盈率展示、关键词搜索与定高滑动清单。
7. **每日资产快照（含时光机切片与夜间自动同步归档）**
   - `当日净资产 = 资金总额 − 负债总额 + 囤货估值（当前选定口径）`
   - 点击历史快照任意一行「明细」可打开 **当日资产时光机**，回看当日每只资金/投资与信用负债切片。
   - **自动兜底快照**：内置 Vercel Cron（`50 15 * * *` UTC，北京时间每晚 23 点档）与本地常驻 `23:50` 定时调度；归档前自动为开启自动行情的投资账户拉取当日收盘估值并更新当日盈亏，未开启自动同步且当日未手动更新的账户当日盈亏按 `0` 记入。
8. **宽屏 Bento 视觉与零延迟交互体验**
   - `1380px` 宽屏 Bento Grid 布局（首屏 Hero + 3 流量卡并排、次行双核心图表并排），4 个子工作台在桌面宽屏下 **视口锁底对齐 + 界内吸顶滑动框 + 极简细滚动条**；
   - 支持 **白天 / 黑夜双主题切换**、无闪烁局部刷新、纯 GPU 合成满帧弹窗与自定义确认弹窗、全站 **0 延迟乐观增删改（Optimistic UI）** 及全局快捷键（`1–5` 切页、`M` 防窥、`/` 搜索、`Esc` 关弹窗）。

## 部署到 Vercel（免费在线方案）

1. 在 Vercel 控制台点击 **Add New... → Project**，导入 GitHub 仓库 `JensenHeDev/personal-wealth`。
2. 在导入页面的 **Environment Variables** 添加：
   - `SESSION_SECRET`：任意 32 位以上随机字符串
   - `ALLOW_REGISTRATION`：首次注册时填 `true`，注册好个人账号后可改为 `false`
3. 点击 **Deploy** 完成首次构建后，进入项目顶部的 **Storage** 选项卡 → 点击 **Create Database** → 选择 **Neon (Serverless Postgres)**（或 **Turso**）免费创建并点击 **Connect Project**（Vercel 会自动注入 `DATABASE_URL`）。
4. 回到 **Deployments** 点最新一条右侧菜单 **Redeploy**，即可上线使用。

## 本地快速启动

```bash
# 1. 生成随机安全密钥写入 .env（首次运行）
node -e "const c=require('crypto'),fs=require('fs');if(!fs.existsSync('.env'))fs.writeFileSync('.env','SESSION_SECRET='+c.randomBytes(32).toString('hex')+'\nALLOW_REGISTRATION=true\nDATABASE_PATH=./data/wealth.db\nPORT=3080\n');"

# 2. 运行自动化验证测试
npm test

# 3. 启动本地服务（默认监听 http://127.0.0.1:3080）
npm start
```

## 技术栈与架构总结

本项目采用轻量模块化全栈架构，兼顾本地离线单文件运行与 Serverless 云端部署：

### 1. 后端与运行时
- **Node.js 22（ESM 模块 + Vercel Serverless Functions）**：
  - 本地/容器通过 `node:http` 一体化运行（`server/index.mjs`），云端通过 `api/index.js` + `vercel.json` 无缝运行于 Vercel Serverless。
  - **纯整数“分”金额引擎**：所有金额与汇总均以人民币“分”整数运算，杜绝浮点数误差；日期统一锁定 `Asia/Shanghai` 时区（`server/money.mjs`、`server/summary.mjs`）。

### 2. 多引擎数据库适配层（`server/db.mjs`）
- **本地模式**：Node 22 原生 `node:sqlite`（`data/wealth.db`），零外部数据库依赖。
- **云端模式**：自动识别 `DATABASE_URL` / `POSTGRES_URL` 切换至 `@neondatabase/serverless`（Neon PostgreSQL），或识别 `TURSO_DATABASE_URL` 切换至 `@libsql/client`（Turso 云端 SQLite），首次请求自动建表与索引。
- 支持 **JSON 全量备份** 与 **UTF-8 BOM CSV 导出**（兼容 Excel 中文不乱码）。

### 3. 前端与可视化
- **原生 HTML5 + 现代 CSS3（CSS Variables / Flexbox / Grid）**：手写设计系统，内置白天/黑夜双主题变量、采用 `tabular-nums` 等宽财务数字排版、毛玻璃顶栏、柔和圆角卡片与克制的绿/红语义色（`public/index.html`、`public/styles.css`）。
- **原生 ES Modules（Vanilla JS）**：零打包模块化拆分为状态（`state.js`）、公共 UI/分页/IME 搜索（`ui.js`）、5 个独立视图（`public/js/views/*.js`）、3 个弹窗模块（`public/js/modals/*.js`）及 API/格式化模块。
- **自研交互式可视化与动效引擎**：无外部 CDN 依赖，包含原生 SVG 净资产趋势图、交互环形图（资产分布 & 消费分类联动）、近 14 天消费趋势柱状图（`public/js/chart.js`），以及 Canvas 磁力微点向量场、Hero 空间景深与弹性贝塞尔资产流向拓扑图（`public/js/effects.js`）。

### 4. 安全与隐私技术（`node:crypto`）
- **密码存储**：`crypto.scryptSync` 加随机盐哈希 + `crypto.timingSafeEqual` 常量时间比对（`server/auth.mjs`）。
- **会话与防护**：随机 32 字节会话令牌经 `HMAC-SHA256` 哈希后入库；Cookie 启用 `HttpOnly` + `SameSite=Lax` + 生产环境 `Secure`；所有写接口校验 `X-Requested-With` 防 CSRF；内置登录失败限流与注册开关。
- **数据隔离与脱敏**：全接口强制按 `user_id` 隔离，后端正则拦截 12–19 位完整银行卡号输入，前端支持 `localStorage` 金额防窥脱敏。

### 5. 测试与容器化
- **自动化测试**：Node 22 原生 `node:test` + `node:assert`，覆盖公式核算、权限隔离、CSRF 与 Vercel 路由模拟（`tests/wealth.test.mjs`）。
- **容器化**：提供基于 `node:22-alpine` 的 `Dockerfile`。

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
