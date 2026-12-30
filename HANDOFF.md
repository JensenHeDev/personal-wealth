# Personal Ledger · Windows 3.0.2 和 Android 3.0.1

## 服务端与静态资源性能优化 · 2026-12-31

### 当前进度

完成服务端数据库适配层、静态资源缓存与 JSON Gzip 压缩优化，全部 214 项单元测试通过（隔离内存库压测，未触及真实账本）。

### 已改文件

- `server/db.mjs`：为本地 SQLite 适配器启用 `PRAGMA synchronous=NORMAL`、`temp_store=MEMORY`、`cache_size=-16000` 与预处理语句缓存（`stmtCache`，上限 256 条），并优化 `normalizeRow` 避免 `Object.entries` 与多余对象分配。
- `server/index.mjs`：新增基于 `mtimeMs + size` 校验的静态资源内存缓存与预压缩 gzip 缓存。
- `server/routes.mjs`：`sendJson` 对 `>= 1 KiB` 的 JSON 响应自动启用 `Z_BEST_SPEED` gzip 压缩。

### 验证结果

- `npm test`：**214 / 214** 项全通过（耗时 `13.6 s`）。
- 隔离内存库基准（2,000 条消费 + 800 条立减金 + 365 条快照）：`/api/dashboard?scope=full` 传输体积由 `789,164 B` 降至 `32,666 B`（↓ 95.9%）；`getDashboardPayload` 聚合耗时由 `9.66 ms` 降至 `5.92 ms`（↓ 38.7%）；静态首页响应由 `14.09 ms` 降至 `0.49 ms`（↓ 96.5%）；`db.all` 高频查询由 `0.520 ms` 降至 `0.432 ms`（↓ 16.9%）。

---

## Windows 3.0.2 发布 · 2026-12-30

### 当前进度

[Windows 3.0.2 正式版](https://github.com/JensenHeDev/personal-wealth/releases/tag/v3.0.2) 已公开，安装版、便携版和 SHA256SUMS.txt 在 `desktop/dist/v3.0.2/`。main 和 v3.0.2 均指向 `6b2bc08`，含 `6eb30dc` 和 `a3e297b`。[GitHub Windows 发布](https://github.com/JensenHeDev/personal-wealth/actions/runs/52784949606) 的 build 和 publish 均成功。Windows 包未做发行签名。未在用户电脑上安装或操作真实账本。早期构建已改名为 unreleased-3.0.2-*，禁止分发。网页部署成功，Android 仍为 3.0.1。

### 已改文件

- `desktop/package*.json`、`main.mjs`、`loopback.mjs`、`check-build.mjs`、`tests/isolated-env.mjs` 和 `tests/platform.test.mjs` 同步版本、正式与测试回环端口选择和有限重试。
- `desktop/verify-release.mjs`、`desktop/smoke-release.ps1`、`.github/workflows/release-windows.yml`、`README.md` 与 `docs/windows/3.0.2.md` 实现独立发布、双包核对、临时安装与公开下载验证。
- `server/archive.mjs`、`tests/wealth.test.mjs` 和 `tests/archive-adapters.test.mjs` 修复 SQLite 跨子查询丢失 JSON 类型。PostgreSQL 继续使用原生 JSON 聚合。
- 两次会话结束均有明确的单会话累计 100 次 HTTP 400。上一次开始打包前已有 90 条用量记录。项目本地 `AGENTS.md`、`.codex/session-budget.mjs` 和 `.codex/hooks.json` 仅辅助提前交接，不进入 Git。每轮新请求先运行 `node .codex/session-budget.mjs`，50 次整理，60 次交接。Hook 需由使用者审核信任，计数仅为估算。不要在同会话重发消耗余量。

### 验证结果

最初本机完整平台通过，首轮 GitHub 构建在新版 SQLite 上 9 项失败，公开发布未执行。已用 Node 22.24.0 / SQLite 3.54.1 本地复现并修复，Node 22.23.1 / SQLite 3.51.3 与新版各 214/214 通过。修复后完整平台回归也通过。第二轮 CI 在桌面回归中命中 SVG，`desktop/test-navigation.mjs` 改为在命中节点派发冒泡点击事件。保持遮挡和首帧检查，实测桌面与手机模拟 P95 为 18 和 33 毫秒。

- `npm run check:ui`、`node scripts/check-source.mjs`、46 项补充回归、`npm run test:platform -- --offline-build --require-android` 与单独桌面 UI 回归均通过。GitHub 最终 214/214，两个 EXE 内部载荷相同，102 份资源逐一匹配。临时 Windows 环境实际静默安装并启动安装版及便携版，首页、匿名状态与独立 SQLite 库通过。
- GitHub 依次下载草稿、正式附件核对。本机单连接回下载超时，改为分段下载后重组，两个 EXE 和清单均与 GitHub 的 SHA-256 一致，且两个 EXE 与清单一致。以正式目录中的 SHA256SUMS.txt 为准。
- 本地辅助脚本通过 6 组计数和上下文阈值检查以及去重检查。使用中断前的记录模拟两个 Hook 事件均能识别 99 次。未代用户授予 Hook 信任，也未修改全局配置。

### 下一步清单

本次已全部完成，无需继续发布。下一版本更新桌面版本、锁文件与 docs/windows 说明后按 README 启动独立工作流。中途断开先查 GitHub 运行和已有 Release，不覆盖正式包。当前项目会话提醒可由 Codex 使用者在 /hooks 审查后启用，未启用时仍需执行本地计数命令。

---

## 跨端切页和前台更新 · 2026-12-30

### 当前进度

在上一轮手机首帧修复基础上，复现并修复了网页端保存后所有常用页面失效、持续前台不更新、桌面关弹窗后 115 毫秒内点击被遮挡的问题。用户已明确授权验证后上线网页和服务端。提交 `e9d48a4` 已推送 main，Vercel 部署成功，生产站点已核对。登录后验证只使用隔离测试数据。未替换正式客户端或操作个人账本。

### 已改文件

- `public/js/app.js`、`pages.js`、`sync.js`、`api.js`、`ui.js` 和 `public/sw.js`。保存后按当前筛选刷新，常用页共用新版本。确认版本一致时沿用正文。关闭弹窗立即释放点击。跨标签页只广播变更标记。正常联网前台每 5 秒核对，节省流量或网络异常时约 15 秒，隐藏或断网暂停。编辑期间延后刷新。
- `server/auth.mjs`、`routes.mjs`、`sync.mjs`、`pages.mjs`、`summary.mjs`。读取时合并认证和版本查询，分页读取也可批量执行，收支第一页的记录编号与汇总同时取回，支持保存后按筛选条件打包页面。
- `desktop/test-navigation.mjs`、`desktop/test-ui.mjs`、`tests/pages.test.mjs`、`tests/wealth.test.mjs` 覆盖正常动画、侧栏点击、写后页面数据、跨窗口和独立写入、筛选及旧服务兼容。`tests/isolated-env.mjs` 和 `tests/platform.test.mjs` 处理回环随机端口被 Fetch 禁用的情况。使用离屏渲染测帧，普通隐藏窗口在此环境会被限至每秒一帧。`README.md` 与 `docs/parallel/11-offline.md` 已同步说明。
- 此次已一并发布下文的手机首帧与服务端批量查询改动。发布共 23 个文件，交接记录仅保留于本地。

### 验证结果

- Orca 隔离网页宽 1092 像素，模拟可见状态。修复前写后可用常用页面从 5 个降为 0 个，关设置后侧栏被遮挡。修复后 5 个均可直接打开、20 次关窗后均可立即点侧栏，模拟外部写入后约 5 秒显示新值。测试站点和浏览器页已关闭。
- `npm run test:platform -- --offline-build --require-android` 通过，212/212。四年数据总览 59,585 字节，合并常用页 63,440 字节，本机回环 18 毫秒。离屏 Chromium 桌面 36 次关闭弹窗后立即切页，点击至下一帧 P95 18 毫秒，手机 50 次模拟触摸按下至下一帧 P95 45 毫秒。含双窗口、未保存表单、跨设备模拟、断网回退、Windows x64 临时构建和 Android JDK 21、SDK 35 前置检查。未对本轮改动重做 Android 真机或公网登录压测。
- `npm run check:ui`、PWA 静态摘要、`git diff --check` 通过。单独回归曾遇到随机禁用端口，已在测试服务开始接收请求前解决。
- 发布前再次运行同一完整平台回归，212/212 通过，桌面及手机模拟 P95 分别为 17 毫秒及 33 毫秒。本地 HEAD 与远端 main 一致，GitHub 的 Vercel 状态为 success。线上入口、Service Worker 和清单共 65 个文件与本地一致，重算 62 项摘要相符。全新隔离 Chromium 桌面及 Android WebView 用户代理下登录按钮均可命中，无水平溢出，静态缓存 62 项，API 0 项。匿名登录状态返回 200 且未登录，版本、总览和分页接口均返回 401。

### 下一步清单

1. 本次网页和服务端发布已完成，无需重复推送。Android 3.0.1 和 Windows 远程模式可重新联网打开加载新版，已打开的网页需刷新。Windows 本地模式使用内置资源，若后续要求分发需单独打包升级。
2. 如仍有特定页面卡顿，记录具体入口、设备、网络、是否刚写入及筛选条件，优先使用隔离测试账本复现。未在生产环境登录或执行写入。

## 手机切页首帧显示正文 · 2026-12-30

### 当前进度

用户希望点击后直接显示目标页，避免先出现加载文字。工作区已实现并通过隔离真机回归，尚未提交、推送或部署。线上仍是下文的 `edfe58f`。正式版 3.0.1 使用远程网页，本次无需更新 APK。用户手机只有个人账本，未对其做点击、截图、导出或写入。

### 已改文件

- `server/summary.mjs` 在总览显式请求 `navigation=1` 时一起返回账户、账单、资金流向和默认收支第一页，共用汇总查询。普通查询不变。
- `public/js/pages.js`、`public/js/app.js`、`public/js/sync.js` 在本次登录内按账本、北京时间日期、版本、筛选和页码保存短期页面副本。可用时同步挂载内容，后台核对版本，未变化时保留已挂载的控件。预取最多两路，写后刷新和退出时清理。有新版本、过期或无匹配数据时仍可能需要等待网络。
- `public/workspace.css`、`public/sw.js` 调整保留内容的重试提示并更新静态版本。未持久化账本响应。
- `desktop/test-navigation.mjs`、`tests/mobile-navigation.browser.js`、`tests/pages.test.mjs`、`tests/wealth.test.mjs` 增加首帧内容、跨账本隔离、取消预取及接口等价性检查。
- 会话开始时已有未提交的前后台同步、版本复用和数据库批量读取等改动，涉及上述部分文件及 `server/db.mjs`、`server/routes.mjs`、`tests/archive-adapters.test.mjs`。已保留并一起验证，未擅自发布。

### 验证结果

- 经用户授权，使用独立包名、独立签名及与 3.0.1 相同的原生 Java 代码，经 USB 回环 HTTPS 连接电脑内存数据库。手机为 Android 16。使用合成空账本，网页测试入口增加事件计数，关闭测试站点的 Service Worker。先测线上对应代码，再测工作区版本。临时包已卸载，转发已移除，测试服务已停止，正式版仍为 3.0.1（30001）。
- 工作区版本注入 850 毫秒读取延迟，50 次切换加 12 次重复点击均在下一帧检测到对应正文，共 10 次读取。整轮 86 次底栏点击全部命中，按下到下一帧回调 P95 为 15.1 毫秒，最大 27.1 毫秒。5 个更多入口均在下一帧显示正文。系统返回、软键盘、前后台与草稿恢复、10 轮关弹窗立即切页、503 和 12 秒超时重试通过。未测大账本和公网端到端延迟。
- 真机结束后补充默认复盘月份复用、预取发现身份或版本不符时失效、连续重试保留入口。最终 `npm run test:platform -- --require-android` 通过，含 210 项、隐藏 Chromium 交互回归和 Android 前置检查。`npm run check:ui`、62 个 PWA 文件版本核对、`git diff --check` 通过。单独 `npm test` 最终 210/210。执行期间本机随机回环端口曾出现 `bad port`，并行重复跑整套时出现两次 `fetch failed`，单独复跑全部通过。

### 下一步清单

1. 如用户要求上线，先检查 `git status --short` 与整体差异，保留已有工作区改动，按授权发布网页和服务端，再比对生产静态文件、Service Worker 和匿名入口。不要覆盖手机正式包。
2. 进一步评估真实负载时使用合成大账本，记录初次打开总览的字节数和耗时，以及预取尚未完成、写后刷新或切换筛选时的延迟。不要用个人账本压测。

---

## 手机导航修复和生产验证 · 2026-12-30

### 当前进度

网页导航修复 `b3f2dea` 和缓存兼容修复 `edfe58f` 已推送 main。Vercel 已部署成功，生产入口、Service Worker 和 62 个清单文件与本地一致。线上匿名登录按钮可命中。未修改 Android 原生层、内置登录、正式签名、数据库或服务端。Android 3.0.1 使用远程网页，重新联网打开即可加载新版。

### 已改文件

- `public/js/app.js`、`public/js/pages.js`、`public/js/views/cash.js` 和 `public/workspace.css` 保留底栏节点，立即切换标题、选中态和加载面板。快速切换合并过期读取，12 秒超时后可重试。不会取消写请求，保留账本归属检查，弹窗打开时允许后台切页完成。
- `public/js/ui.js` 在手机端立即解除已关闭弹层的交互锁并防护销毁异常。旧版关掉「更多」立即点击，20 次均命中 BODY。修复后连续开关 20 次均通过。
- `desktop/test-navigation.mjs`、`desktop/test-ui.mjs`、`desktop/test-daily.mjs`、`desktop/test-entries.mjs`、`tests/mobile-navigation.browser.js`、`tests/pages.test.mjs` 覆盖触摸、请求乱序、写入、历史、超时、重试和 Android 3.0.1 的连接行为。
- `public/sw.js` 更新静态清单版本。生产复核发现 Vercel 的内联文件名响应头阻止缓存安装，补充精确匹配和 `tests/pwa.test.mjs` 拒绝错误文件名、下载或内容变化的测试。

### 验证结果

- 登录后测试仅在独立内存账本运行。`npm test` 全部 204 项通过。`npm run check:ui`、`npm run test:platform -- --require-android`、`node mobile/check-build.mjs --require-android`、`node tests/pwa-assets.mjs` 均通过。测试平台用 JDK 21、SDK 35。
- Chromium 离屏渲染触摸 50 次、点击 50 次，单轮按下到下一帧 P95 和最大值均 34 毫秒。另在多种手机宽度下执行 50 次切页和 12 次重复点击，11 次读取、10 次取消、最后一次点击生效，覆盖 5 个更多入口、断网、前进后退、草稿保护及模拟恢复。独立验证 12 秒超时及重试。
- `apksigner verify` 确认 3.0.1 正式包的 V1/V2/V3 签名和 3.0.0 证书一致。`aapt` 核对 30001，`zipalign` 检查通过，下载副本一致。ADB 无可用设备，尚未做真机触摸、系统软键盘和实际切后台测试。

- 最终生产版本 `edfe58f` 已核对远端 main 和 Vercel 成功状态。65 个线上文件与本地一致，已按清单重新计算内容摘要。全新 Chromium 会话以 Android WebView 用户代理访问生产登录页，按钮命中、无残留交互锁，Service Worker 已激活，缓存正好 62 个静态文件，0 个 API。未在生产环境登录或写入数据。

### 下一步清单

- 接上可用测试机后，以正式 3.0.1 和隔离测试账本复查系统返回、收键盘、切后台再回前台及弱网连续点击。无需重签或替换正式包。不要在生产账本做写入压测。

---

## 历史诊断 · 登录后底栏延迟与连续点击失效（已修复）

### 当前进度

用户在 Android 3.0.1 登录成功后反馈，底部「账户、收支、账单」像没响应，「更多」里的入口跳转慢，连续使用后多处按钮无法点击。已定位并复现等待网络才切页及弹窗打断切页的问题。多处按钮持续失效尚未在真机复现，暂不能归因于网络、遮罩或 WebView 中的任何单一因素。此次仅完成诊断和修复方案，尚未修改或部署导航代码。

### 已改文件

本次诊断仅更新 `HANDOFF.md`。此前 Android 3.0.1 已推送至 main，提交 `4a62034`，同名版本标签及 GitHub Release 已发布。Actions 构建成功，公开链接下载校验通过。保留内置登录和正式签名。

### 验证结果

- 用 `node --input-type=module` 和 `node:vm` 直接执行 `public/js/app.js` 的 navigate、refreshDashboard 与 `public/js/pages.js` 的 readDashboardPage，以内存模拟延迟请求和页面渲染，不使用真实账本。依次点击 accounts、expenses、bills，600 毫秒内仍停在 overview，0 次新渲染，3 个并发读取、0 个取消。乱序返回时仅 bills 提交，已有 loadId 防止旧响应覆盖。
- 在请求返回前打开弹层时，`refreshDashboard` 的 `changed && dialogOpen()` 分支丢弃切页。关弹层后测试中能再次切页，未复现持续失效。该测试不包含真实触摸、遮挡、键盘、动画或 Android 生命周期。
- 底栏和「更多」共用 `public/js/app.js` 的 navigate。查阅第 65–140、203–302 行及 `public/js/pages.js` 第 24–32 行。每次切页等待 dashboard，成功后重建整个工作区。弹窗开关及 inert 见 `public/js/ui.js` 第 60–82、177–200、252 行起。底栏样式见 `public/workspace.css` 的 .phone-tabs。同步刷新逻辑见 `public/js/sync.js`。

### 下一步清单

1. 在隔离测试账本用移动视口记录 pointerdown、click、目标元素、弹窗和 inert 状态、请求序号及渲染耗时。使用延迟、乱序、超时和失败的模拟响应，特别复现快速点底栏、更多开合、返回、收起键盘、切后台再返回。避免记录账号、请求正文或账本内容。
2. 先写回归测试，再让选中态、目标标题和加载提示同步更新。保持底栏节点稳定，旧数据不可冒充目标页。合并同目标重复点击，用 AbortController 取消过期只读请求、设置超时与重试，保留 loadId、账本归属和登录失效校验。不要取消保存或记账写入。
3. 检查弹层销毁、异常和动画取消的清理路径。用实际点击命中和 DOM 状态明确持续失效的原因。防止无弹层时残留遮挡和 inert，保留未保存表单保护。测试中切换 50 次、开关更多 20 次，断网后可恢复、最后一次点击生效，目标为 100 毫秒内可见反馈。
4. 运行 `npm test` 与交互回归，改静态文件后按 `node tests/pwa-assets.mjs` 更新并复核 `public/sw.js` 的 REVISION。先验证本地网页与手机 WebView 是否一致。部署前核对权限和目标，确认线上静态资源版本。纯网页修复不需要重装 APK。

---

## 当前进度

Android 3.0.1（30001）已完成应用内登录修复、正式构建和签名。默认连接与桌面版一致的云端服务。首次启动直接显示登录页，有效登录状态由服务管理。仅在手动打开连接设置或加载失败时显示服务地址表单。服务端和 Windows 版仍为 3.0.0。

## 已改文件

- `mobile/android-src/LedgerShell.java`、`LedgerWindow.java`、`LedgerPolicy.java` 负责启动、独立 WebView、同源导航、失败重试、地址保存和返回键。远程页面不注册原生桥。
- `mobile/capacitor.config.js`、`mobile/www/`、`mobile/package*.json`、`mobile/prepare-android.mjs` 更新了默认地址、连接设置、版本和工程同步。
- `mobile/check-build.mjs`、`mobile/check/LedgerPolicyTest.java`、`tests/mobile.test.mjs` 覆盖启动策略和桥隔离。`README.md`、`docs/parallel/12-native.md`、`.github/workflows/build-android.yml` 同步了使用和构建说明。

## 验证结果

- `npm test` 全部 201 项通过。`npm --prefix mobile run sync`、`node mobile/check-build.mjs --require-android` 和 Gradle `:app:assembleRelease` 均通过。
- `apksigner verify` 验证 V1、V2、V3 签名，证书与 3.0.0 正式版一致。`aapt` 核对包名及版本，`zipalign` 核对对齐。APK 内已核对默认地址和独立账本视图。
- 云端首页返回 HTTP 200。375 像素宽的移动视口中可以看到账号和密码输入框，未提交凭据。没有连接真机，尚未验证实际覆盖安装、登录会话及系统返回键。

## 下一步清单

1. 从 [Android 3.0.1 正式发布页](https://github.com/JensenHeDev/personal-wealth/releases/tag/v3.0.1)获取 APK，在装有 3.0.0 正式版的测试机上验证覆盖升级。不要用 Actions 调试包覆盖正式版。
2. 验证首次登录、重新启动、断网重试、返回键和长按图标进入「连接设置」。使用测试账号，避免操作真实账本。
3. 后续 Android 发布继续递增版本代码并沿用正式签名。3.0.0 的服务器、桌面和数据库验证记录见[升级与验证记录](docs/RELEASE-3.0.0.md)。
