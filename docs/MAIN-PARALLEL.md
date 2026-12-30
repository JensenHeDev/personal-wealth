# personal-wealth 双线分工与交付记录

> **历史记录**　下文保留平台线合并前的分工、版本和自测结果。业务与平台已在 main 集成，当前测试数字、Android 工具链和剩余限制见 [3.0.0 验证记录](RELEASE-3.0.0.md)。

2026-12-30，cownose 在第 4/14 阶段通过 Orca 回信确认以下分工，无待解决的依赖。main 原界面升级已完成，旧计划及交接保存在 [relay-history/ui-4](./relay-history/ui-4/)。本轮编号只用于 main。下表是约定，实际实现与验证结果由各阶段在本文件逐项补充。

| main 阶段 | main 独立交付 | cownose 对接阶段及保留职责 | 验收状态 |
| --- | --- | --- | --- |
| 1 | 中文记账纯函数与合成样本 | 13，规则、分类建议、确认、纠错、写入及撤销 | main 独立实测通过，业务待集成 |
| 2 | PWA 静态缓存、安装与清单验证 | 11，离线草稿、重放、冲突、多端同步及实际资源清单 | main 静态回退实测通过，安装交互已模拟，真机与业务资源待集成 |
| 3 | Electron 原生适配与本地自检 | 12，业务事件来源和页面接入 | main 隐藏窗口与本地前置检查通过，系统交互已模拟，业务接入及安装包待验证 |
| 4 | Android / Capacitor 原生适配与本地构建检查 | 12，业务调用、服务端选择与账本状态 | 连接页、JVM 策略实测通过，系统交互已模拟，缺移动依赖、工程和 SDK，Android 编译、真机及业务待验证 |
| 5 | 平台测试入口、隔离运行和交付复核 | 14，合并获授权后的跨模块回归、迁移和版本收尾 | main 5/5 独立验收完成，旧界面、平台回归和临时 Windows 目录构建通过。Android 工具链有缺口，业务接线与跨树验收待授权 |

根目录运行 `npm run test:platform` 复验 main。需要验证 Windows 离线目录构建时加 `-- --offline-build`。命令、版本差异、模拟边界和交付清单见[第 5 阶段](#main-acceptance)。

## 约定接口

- **中文记账** 使用 `public/js/local-entry-parser.js` 命名导出 `parseLedgerText(text, { referenceDate })`。输入为单条文本和调用方提供的账本日期 `YYYY-MM-DD`。返回普通对象，字段为 `kind`（`income`、`expense` 或 `null`）、`amountCents`（正安全整数分或 `null`）、`date`（日期字符串或 `null`）、`note`（字符串）、`issues`（稳定的字符串代码数组）。不自行取当前时间，不写账，不匹配真实账户，不自动确认。多笔、含糊或不支持的表达必须明确标记，留给调用方确认。CSV、Excel 账单导入及其依赖完全归 cownose。
- **PWA** 由 main 负责 `public/sw.js`、`public/manifest.webmanifest` 与独立的静态清单或安装辅助模块。保留现有注册方式和无构建启动。清单应支持 cownose 按最终部署路径补充本地账单解析器、Excel 静态资源和构建产物。只缓存同源、明确允许的公开静态文件，不缓存账本接口、上传文件、导出内容或带用户信息的响应。不得假定 main 已有 cownose 的资源或写入虚构路径。交付时写明清单入口、更新和失效方式。
- **桌面与 Android** 统一以 `public/js/platform/native.js` 作为可选的浏览器端适配入口。约定命名导出 `getCapabilities()`、`onNativeAction(listener)` 和 `invokeNative(action, payload)`。能力表按操作名返回布尔值，订阅返回取消函数，调用返回 Promise，结果为 `{ ok: true, value }` 或 `{ ok: false, code }`。普通浏览器无桥接时安全降级，未支持操作返回 `UNSUPPORTED`。保留既有连接桥和菜单协议。只按可信来源和最小操作白名单暴露能力，禁止通用路径读写、任意命令或把本地能力暴露给任意远端。提醒默认不带金额或其他私密内容。各端在此补齐实际支持的事件名、字段、失败码、权限和降级路径。
- **平台验证** 基础入口为根目录 `npm test` 和 `npm --prefix desktop run test:ui`。新增 Node 用例放在 `tests/*.test.mjs`，先导入 `tests/isolated-env.mjs`。平台专用检查统一在本文件列出命令、环境要求和退出结果。界面测试只用临时配置、隐藏窗口、本地模拟桥及回环页面。缺少 SDK 或设备时列出缺口，不将模拟结果写成真机通过。

## 合并前的工作边界

1. main 只操作当前 main 工作区。保留全部已有改动，不改 cownose 或其他工作树，不操作它们的接力、交接、配置或进程。业务表单、服务端、数据库、账户规则、账单导入、离线业务和最终版本由 cownose 负责。避免改动共有页面、样式及主路由。如必须接入，仅做最小挂接并单列变更。
2. 本文件供 cownose 只读核对。每阶段更新表格及下方交付记录，写明新增文件、既有文件的必要差异、调用示例、测试命令与结果、限制和对接事项。接口有变更时列出兼容办法，不能默默改变约定。不要复制另一棵树的业务代码或重做对方模块。
3. 两条线各自验收。未获授权不得跨树写入、合并、提交、推送、部署或发布。最终集成前核对两端差异和制品版本。未实际接入的项目保持“待集成”，不能据此宣称双端集成完成。
4. 不读取项目数据目录、环境文件、真实密钥、真实账单、日常客户端配置、签名材料或其他隐私数据。不联网访问云端、行情、外部依赖源或真实设备账户。只用本机已有依赖、合成样本、内存 SQLite、隔离目录及模拟端点。对缺少的运行环境给出可复验说明。
5. 本轮由 main 唯一的 codex-relay 实例自动接力。每个窗口先绑定，再读本文件及根交接，运行配置中全部检查并更新交接。运行中不二次启动、不改模型、不重复派发、不跨树合并。保留 5 个阶段和现有测试基线。

## 交付记录

- 分工已确认。原界面升级 4/4 的 7 项检查已通过。新一轮的实现、各端验收和跨树集成分别记录，不沿用旧结果代替本轮验证。

### 1 · 独立中文记账解析器

新增 `public/js/local-entry-parser.js` 和 `tests/local-entry-parser.test.mjs`。接口保持不变，无外部依赖。既有文件只更新本记录与根交接。未改业务页面、服务、数据库、依赖或接力配置。

```js
import { parseLedgerText } from "./public/js/local-entry-parser.js";

const options = { referenceDate: "2024-03-01" };
parseLedgerText("昨天午餐花了三十五块六", options);
// { kind: "expense", amountCents: 3560, date: "2024-02-29", note: "午餐", issues: [] }
parseLedgerText("昨天收入10元，今天支出5元", options).issues;
// ["MULTIPLE_DATES", "AMBIGUOUS_KIND", "MULTIPLE_ENTRIES"]
```

- 只解析单条有明确方向的人民币收支。支持阿拉伯数字、全角数字、规范千分组、常用中文数字、元角分和块毛口语。用整数运算换算，最终只返回 1 至 `Number.MAX_SAFE_INTEGER` 分。小数限一至两位，不舍入。“三块五”按 3.50 元解析，“一百二”缺少位数信息，请改为“一百二十”或“一百零二”。
- 必须传入有效的 `YYYY-MM-DD` 账本日，年份 0001 至 9999。没有日期词时使用账本日。支持前天、昨日、今天、明天、后天等，以及 1 至 9999 天前后、年月日、年-月-日、年/月/日。省略年份的“2月29日”按账本日所在年校验。使用 UTC 日历运算，不读取设备时钟。
- 成功时 `note` 是去除识别字段后整理的备注。存在问题时 `kind`、`amountCents`、`date` 均为 `null`，`note` 保留去除首尾空白的原文，非字符串则为空。问题码按检查顺序去重，可同时返回多个。调用方应将备注按纯文本展示，保留人工确认，即使 `issues` 为空也不自动写账。

| 问题码 | 调用方需要核对的内容 |
| --- | --- |
| `INVALID_TEXT`、`TEXT_TOO_LONG` | 输入非有效单条文本，或去除首尾空白后超过 512 个 UTF-16 码元 |
| `INVALID_REFERENCE_DATE`、`INVALID_DATE`、`UNSUPPORTED_DATE`、`MULTIPLE_DATES` | 账本日有误、日期不存在或越界、日期表达超出支持范围、出现多个日期 |
| `MISSING_KIND`、`AMBIGUOUS_KIND` | 缺少明确收支动词，或收入和支出同时出现 |
| `MISSING_AMOUNT`、`INVALID_AMOUNT`、`AMBIGUOUS_AMOUNT` | 金额缺失、格式或范围不合法、可能是数量或估算值 |
| `MULTIPLE_ENTRIES`、`UNSUPPORTED_EXPRESSION` | 多笔、多个独立数字、周期或单价表达，或出现外币、否定、计划、分期等不支持的语义 |

**实测**　Windows、Node.js 22.23.1 和本机已有 Electron。阶段配置的 8 项检查均退出 0。

- `npm test` 通过 19/19，其中 `node --test tests/local-entry-parser.test.mjs` 独立用例 12/12。设置 `TZ` 为 `America/New_York`、`Asia/Shanghai`、`Pacific/Kiritimati` 分别复跑均通过。另用临时合成脚本核对 1 至 99,999 的中文整数元和 10,000 个小数金额，结果与预期分值一致。
- `npm --prefix desktop run test:ui` 通过既有隐藏窗口回归。分别对 `desktop/main.mjs`、`desktop/preload.cjs`、`mobile/capacitor.config.js`、`public/sw.js`、`public/js/local-entry-parser.js` 执行 `node --check`，全部通过。阶段配置限定路径的 `git -c core.autocrlf=false diff --check` 通过。

**模拟范围**　解析器只使用合成语句。既有回归通过 `tests/isolated-env.mjs` 隔离，使用内存 SQLite、临时用户目录、回环服务及模拟桥和行情响应。

**待集成与环境缺口**　本阶段所需本地环境齐备。解析器只覆盖上述语法，带数量、多个数字或不明确日期的备注可能需要重新表述。业务页面、分类建议、纠错、确认、写入与撤销留给 cownose 第 13 阶段。未做真实账单、云端、真机或跨树联调，未涉及 CSV、Excel 导入。

### 2 · PWA 安装与静态缓存

**入口与最小挂接**　无需构建。修改 `public/manifest.webmanifest`，以 `/` 保持应用身份、启动地址和作用域，独立窗口显示。沿用原 192 和 512 像素 PNG 及 SVG，另从原图制作不透明的 `public/icons/maskable-512.png`。`public/index.html` 只对齐主屏幕名称和 Apple 图标。

- `public/js/app.js` 将原注册块移到新增的 `public/js/pwa.js`，调用一次 `initPwa()`。支持 Service Worker 的安全 HTTP(S) 上下文在页面加载完毕后注册经典脚本 `/sw.js`，更新检查使用 `updateViaCache: "none"`。普通局域网 HTTP 页面仍能在线使用。
- `public/js/modals/system.js` 只加安装容器和 `renderInstallOption()` 调用。登录后打开设置，收到浏览器邀请时才显示“安装个人账本”，点击后消费一次邀请。iOS 浏览器提供“分享 → 添加到主屏幕”说明。独立窗口、已安装或不支持的环境隐藏入口。浏览器自行决定是否提供安装邀请。

**缓存边界**　`public/sw.js` 的 `STATIC_PATHS` 逐项列出当前 25 个公开文件，覆盖无构建入口依赖、样式、图标、清单和新增的 `public/offline.html`。首页、登录结果、接口响应和账本数据都不写入 CacheStorage。

1. 只在安装时同源匿名获取清单，省略凭据和来源页，拒绝重定向，绕过 HTTP 缓存。检查最终 URL、状态 200、响应类型、MIME 和隐私相关响应头。允许本地静态服务的 `no-cache`，拒绝 `private`、`no-store`、下载、分段和按身份变化的响应。即使浏览器隐藏了部分响应头，仍逐字节核对整组公开内容的 SHA-256，文本按 LF 统一换行。仅保存核对后的内容、类型与 `nosniff`。
2. 版本由有序路径、长度和内容决定。完整写入 `personal-ledger-shell-v2-<REVISION>` 后才跳过等待。校验失败不写缓存，写入失败删除本次新建的缓存，旧版仍可用。激活时只删除本应用原有的 `personal-ledger-shell-v1` 与其他完整的 v2 摘要版本。保留同源其他应用和相似名称缓存，其他来源由浏览器隔离。
3. 运行时只处理无查询的同源清单 GET 和 `/`、`/index.html` 导航。鉴权头、Range、请求 `no-store`、API、用户上传、导出和清单外路径直接交给浏览器。网络响应含错误状态一律原样返回，绝不回写。仅网络失败时读当前版本。首页导航回退到自包含的连接说明和“重新连接”链接，静态文件按原路径回退。首次未成功安装或缓存被系统清除时无法保证离线回退。

**扩展与失效步骤**　供 cownose 第 11 阶段和后续 main 变更使用。

1. 在最终公开目录中确认本地账单解析器、Excel 库及其依赖、构建后的入口、分块、样式和图片。按实际同源路径逐项补入 `STATIC_PATHS`，移除过期哈希文件，保留无构建入口依赖。可直接沿用清单中的 `"/js/app.js"` 写法。当前没有列入尚未接线的独立中文记账解析器，也没有预填另一条线的文件。禁止加入用户工作簿、账单、导出、源映射、远端 URL、通配符或带参数地址。
2. 已支持 `/js/`、`/vendor/`、`/assets/`、`/icons/` 下明确列出的 JS、MJS、CSS、PNG、WebP 和 SVG。若最终目录或文件类型超出范围，同步核对静态服务的实际 MIME、worker 的 `MIME` 和二进制处理、`tests/pwa-assets.mjs` 的路径与字节规则、`tests/pwa.test.mjs` 的模拟响应。每次核对真实文件及传递依赖，不能用 200 状态的 HTML 回退页替代缺失文件。
3. 任何清单内容、路径或顺序变化后运行 `node tests/pwa-assets.mjs`。该只读命令输出一行版本声明。审核变更后用它替换 `public/sw.js` 的 `const REVISION`，再运行 `node --test tests/pwa.test.mjs`、`npm test` 和 `npm --prefix desktop run test:ui`。普通启动无需执行此步骤。清单、脚本及资源必须属于同一版本，服务端额外改写内容会使安装校验失败。大文件会增加整组下载和内存占用。

**实测**　Windows、Node.js 22.23.1、Electron 35.7.5，阶段配置 8 项均退出 0。

- `npm test` 通过 26/26，含 `tests/pwa.test.mjs` 7/7。核对本地公开文件、依赖图、版本、清单和 PNG 尺寸。图标前景位于可裁切安全圆内。
- `npm --prefix desktop run test:ui` 通过。新增 `desktop/test-pwa.mjs`，在 `desktop/test-ui.mjs` 既有回归末尾接入。隐藏 Chromium 窗口实际注册并接管页面，CacheStorage 键与 25 项清单逐项一致。关闭回环服务后验证两个首页入口、样式表回退、接口及非清单请求失败。覆盖 375×812 浅色和 812×375 深色、200% 字号、重试链接焦点。
- 对 `desktop/main.mjs`、`desktop/preload.cjs`、`mobile/capacitor.config.js`、`public/sw.js`、`public/js/local-entry-parser.js` 的 `node --check` 和阶段限定路径的 `git -c core.autocrlf=false diff --check` 均通过。

**模拟范围**　Node VM 执行实际 worker，模拟安装、激活、旧缓存、写入失败、断网、敏感头、同 MIME 私有正文和跨源等请求。安装邀请、接受、取消、失败、已安装事件和 iOS 标志为合成输入。沿用 `tests/isolated-env.mjs`、内存 SQLite、临时目录、隐藏窗口与回环服务。

**待集成与环境缺口**　本地验证环境齐备。未做系统级安装、真机 Safari 或 Android、生产 HTTPS、云端或跨树联调。cownose 仍需按最终制品核对清单和版本。未增加账本离线读写、草稿、重放、冲突处理或同步。未改服务、数据库、依赖或接力配置。

### 3 · Electron 原生能力与隔离验收

**交付范围**　新增 `public/js/platform/native.js`，按约定导出三个函数。修改 `desktop/main.mjs`、`desktop/preload.cjs`，新增 `desktop/native.mjs` 处理窗口来源、菜单事件和提醒，新增 `desktop/backup.mjs` 处理备份选择。将两个主进程模块加入 `desktop/package.json` 的构建清单，新增 `desktop/check-build.mjs` 与 `check:build` 脚本。未增加依赖，未改业务页面、服务、数据库或接力配置。

**调用方式**　普通浏览器可以直接导入同一模块。能力表同步返回布尔值，表示当前桥是否支持该操作。系统授权及执行结果以每次调用为准。无桥接时所有值为 `false`，退订仍可调用，调用结果为 `{ ok: false, code: "UNSUPPORTED" }`。保留既有网页文件输入、下载和菜单处理。

```js
import { getCapabilities, onNativeAction, invokeNative } from "/js/platform/native.js";

const caps = getCapabilities();
const stop = onNativeAction(({ action }) => {
  if (action === "reminder-click") document.querySelector("#btn-quick-checkin")?.focus();
});
// 在用户点击处理函数内直接调用，异步等待之后可能已失去用户激活状态。
async function chooseFromButton() {
  if (!caps.openBackup) return { ok: false, code: "UNSUPPORTED" };
  return invokeNative("openBackup");
}
// 页面卸载或组件销毁时调用 stop()，重复调用安全。
```

| 能力键 | 用法和返回值 |
| --- | --- |
| `onNativeAction` | 订阅接收 `{ action, payload }`。菜单 `tab` 的载荷为 `overview`、`accounts`、`expenses`、`wool` 或 `stockpile`。菜单 `quick-checkin`、`save-snapshot`、`toggle-mask`、`open-settings` 和通知 `reminder-click` 的载荷均为空字符串。仅供订阅，不是可调用命令。 |
| `showReminder` | `await invokeNative("showReminder")` 无载荷。首次弹窗确认，默认拒绝，选择只对当前本地页面有效。收到系统通知的 show 事件后返回 `{ ok: true, value: null }`，30 秒内不重复显示。仅即时、静音、固定文案“记得打开账本，完成今日记录。”，不接受自定义正文。点击后恢复并聚焦当前窗口，发送 `reminder-click`。 |
| `openBackup` | `await invokeNative("openBackup")` 无载荷。选择单个 UTF-8 JSON 备份，成功返回 `{ ok: true, value: text }`。只返回正文，需由业务方校验、预览及明确确认恢复。 |
| `saveBackup` | `await invokeNative("saveBackup", { text })`，合成示例可用 `JSON.stringify({ fundAccounts: [], creditAccounts: [] })`。成功新建后返回 `{ ok: true, value: null }`。已有文件不会覆盖，需另选新文件名。 |

**权限与失败码**

- 失败统一为 `{ ok: false, code }`。未知命令或不支持为 `UNSUPPORTED`，权限、手势或来源不符为 `PERMISSION_DENIED`，取消选取为 `CANCELLED`，已有请求或提醒过频为 `BUSY`。其余为参数错误 `INVALID_PAYLOAD`、格式或选择错误 `INVALID_FILE`、超过 5 MiB 的 `TOO_LARGE`、重名 `FILE_EXISTS`、系统失败或通知超时 `FAILED`。拒绝与取消应结束本次操作，不能自动换另一种方式重试。
- 文件交互要求用户激活，路径仅从主进程的系统对话框取得。限制为 `.json`，Windows 排除 UNC、设备路径及备用数据流，读取前检查普通文件与大小，再核对打开的文件并限量读取。只做基本结构检查，需包含 `fundAccounts` 和 `creditAccounts` 数组。备份为明文，可能含私密数据。不要记录正文。没有任意路径、通用读写、命令执行、连接配置或原始 IPC 的账本接口。
- 主进程按窗口注册 IPC，核对调用窗口、当前顶层帧和完整地址。本地只允许应用实际监听的 `http://127.0.0.1:<动态端口>/` 和对应的 `/index.html`，不接受参数或片段。切换连接时重新创建窗口，保留窗口尺寸与最大化状态。导航或销毁后撤销提醒与未完成选择的权限。本地独立持久分区可能需要首次重新登录，远端沿用默认分区，即使指定相同回环地址也没有预加载脚本和本地能力。连接窗口使用单独的内存分区，只有随包的 `connect.html` 顶层可调用原 `desktopBridge.getConfig/saveConfig/closeWindow`。
- 窗口启用沙箱和上下文隔离，关闭 Node 集成。仅接受无内嵌凭据的 HTTP(S) 服务地址。拦截跨源跳转、跨源重定向、子框架导航和新窗口，默认拒绝网页权限申请。原生菜单的“打开本地数据目录”仍只由主进程菜单触发。两种连接均保留原 `window.__pwMenuAction(action, payload)` 及快捷键，连接弹窗打开时阻止账本菜单。订阅只观察菜单意图，不能据此判定保存成功或重复执行同一业务操作。

**实测**　Windows、Node.js 22.23.1、Electron 35.7.5、electron-builder 25.1.8。使用已有依赖。阶段配置 9 项检查均退出 0。

- `npm test` 通过 35/35，其中 `node --test tests/native.test.mjs` 通过 9/9。真实临时目录使用合成 JSON 测试新建、读回、取消、不覆盖、错误编码、格式和大小限制。使用 `tests/isolated-env.mjs` 与内存 SQLite。
- `npm --prefix desktop run test:ui` 通过。扩展 `desktop/test-entries.mjs` 的窗口与菜单检查，新增 `desktop/test-native.mjs`。隐藏 Electron 使用临时用户目录、内存分区、真实预加载脚本、上下文隔离、窗口 IPC 和回环页面。覆盖连接桥隔离、菜单兼容、事件退订、缺少用户激活、权限拒绝、取消、导航限制、同址远端及无桥接回退。保留原界面测试及最后的 PWA 断网测试。首次整套在离线段达到 45 秒上限，`desktop/test-ui.mjs` 改为断网时关闭测试服务的剩余连接，总时限 90 秒，计时复跑 35.9 秒，最终复跑通过。
- `npm --prefix desktop run check:build` 退出 0。只读检查 Node 版本、已装依赖与锁文件、Windows Electron 可执行文件、入口和语法、图标、NSIS / portable x64 目标及必要资源。未调用 builder、写制品或下载工具。
- 分别对 `desktop/main.mjs`、`desktop/preload.cjs`、`mobile/capacitor.config.js`、`public/sw.js`、`public/js/local-entry-parser.js` 和 `public/js/platform/native.js` 运行 `node --check`，并对新增模块和测试做语法检查。阶段限定路径的 `git -c core.autocrlf=false diff --check` 通过。

**模拟、待集成与环境缺口**　连接配置、模式切换的窗口替身、远端服务、通知支持与交付、权限对话框、文件选择器、用户手势和菜单点击均为隔离模拟。未运行已配置的客户端、真实远端、安装包、系统通知中心或系统文件选择器。构建前置依赖齐备，签名、打包、系统快捷键冲突、通知送达与点击、原生文件选取仍待获授权的安装环境复验。没有定时或退出后提醒。cownose 第 12 阶段负责业务事件、确认和页面接入。独立适配器目前不在入口依赖图中，接入后按第 2 阶段补清单并更新版本。Android 在 main 第 4 阶段沿用上述命名导出，按实际支持扩展。

### 4 · Android / Capacitor 适配与离线自检

**交付状态**　当前 `mobile/www` 仍只有连接页。已提供可接入的 Android 源码和浏览器适配器，尚无生成的 Android 工程、随包账本页或 APK。连接页、外部服务和无桥浏览器的账本能力均为 `false`。下列 Android 系统行为是源码约定，实测和模拟范围分列在后。

**服务地址和本地能力**

- 修改 `mobile/capacitor.config.js` 与 `mobile/www/index.html`，新增同目录 `service.js`、`connect.js`、`android.js`。保留连接表单、存储键、重设入口和 CSS 四边安全区。固定包内源 `https://ledger.localhost`，禁用混合内容、明文加载和 WebView 调试。没有 `server.url` 或外部导航白名单。配置、历史值和输入只接受无凭据、查询或片段的 HTTP(S) 服务网址，拒绝包内主机。建议使用 HTTPS。
- **兼容变化**　`APP_SERVER_URL` 只预填，不能让服务页取得应用桥。预填值会进入包内配置，不能含秘密。Android 上已保存地址也要明确点击，使用系统 `ACTION_VIEW` 在应用外打开，返回后可重新修改。外部处理程序由系统决定。来源变化可能需要重填地址和重新登录。独立浏览器版保留校验后的自动进入与 `?reset=1` 回填。插件不在、握手失败或 WebView 缺少必要能力时提示用系统浏览器，不在原生壳内跳转。
- 新增 `mobile/android-src/MainActivity.java`、`LedgerShell.java`、`LedgerActions.java`、`LedgerDocuments.java` 和 `LedgerPolicy.java`。通过 Capacitor 插件生命周期安装限定源的 AndroidX WebKit 消息监听，未声明通用插件方法。检查主帧、当前地址、消息回传对象、操作名及参数，配置有远端加载或额外导航时不安装端口。连接页仅允许首页或 `/index.html` 及其精确的 `?reset=1` 形式，只可请求打开外部服务。账本专用页必须是随包存在的 `/ledger.html`，不带查询或片段，不能调用打开服务。页面退出、请求超时和后续选择结果均检查会话，已开始的系统操作无法保证回滚。

**对接方式**　扩展 `public/js/platform/native.js` 的桥选择与 `back` 事件。原三个导出、能力键、桌面菜单及错误结构不变。cownose 第 12 阶段如接入本地业务页，需随包提供经过审核的 `ledger.html`、经典脚本 `/android.js` 和共享模块 `/js/platform/native.js`。让经典脚本先执行，再在模块内等待就绪。禁止将服务响应当作本地 HTML、脚本或子框架载入。当前未修改公共业务入口、PWA 清单和版本，后续接线按第 2 阶段复核。

```js
import { getCapabilities, onNativeAction, invokeNative } from "/js/platform/native.js";

await window.ledgerAndroidReady;
const caps = getCapabilities();
const stop = onNativeAction(({ action }) => {
  if (action === "back") {
    const dialog = document.querySelector("dialog[open]");
    if (!dialog) return false;
    dialog.requestClose?.();
    return typeof dialog.requestClose === "function";
  }
  // 快捷操作及通知点击只提供界面意图，由业务方检查登录、草稿和确认。
});
// 在用户点击处理函数内直接调用。销毁组件时调用 stop()。
const choose = () => caps.openBackup ? invokeNative("openBackup") : { ok: false, code: "UNSUPPORTED" };
```

| 功能 | Android 源码行为及边界 |
| --- | --- |
| 返回键、安全区 | `OnBackPressedDispatcher` 转发 `back`，订阅者同步返回 `true` 表示已处理。连接页先取消输入焦点，未消费或 500 毫秒没有应答则把任务移到后台。原生边距采用系统栏、刘海和输入法各边的最大值，消费 Insets，关闭 Capacitor 重复边距。保留网页 `env()` 与旧版 CSS 回退。 |
| 快捷操作 | API 25 起尝试注册动态快捷方式。仅有连接页时只提供“连接设置”聚焦输入框。账本页随包存在后才提供 `quick-checkin` 和账本 `open-settings`。启动器可能限制或拒绝。冷启动事件等待握手和订阅，只发送名称与空字符串，不执行写账或保存。 |
| 即时提醒 | `invokeNative("showReminder")` 无载荷。Android 13+ 需声明并按需请求 `POST_NOTIFICATIONS`，缺少声明时能力为假。检查通知和渠道开关，每个活动实例间隔至少 30 秒。固定静音文案与桌面一致，点击发送 `reminder-click`。成功表示已提交系统，不能证明送达。不支持定时、后台调度或自定义正文。 |
| 备份 | 与第 3 阶段相同的 `openBackup`、`saveBackup`、`{ text }` 和结果结构。通过系统文档选择器请求本地单个 JSON，不索取通用存储权限或持久授权。只接受系统返回的文档 URI，检查扩展名、UTF-8、5 MiB、两组账户数组。新建时拒绝非空或大小不明的目标，不传递 URI 或路径。第三方提供程序对本地筛选、新建与失败清理的行为待真机复核。明文内容需由业务方再做校验、预览与确认。 |

所有账本调用要求当前页面的用户激活，不允许并发。拒绝、取消、繁忙、文件与参数错误等沿用第 3 阶段的失败码，超时返回 `FAILED`。系统选择器取消后不自动切换到其他方式。普通网页原有文件输入和下载可继续使用。

**本地验证与模拟**

- Windows、Node.js 22.23.1、Electron 35.7.5，阶段配置 9 项均退出 0。`npm test` 通过 42/42，`npm --prefix desktop run test:ui` 通过。配置的 6 个 `node --check`、限定路径 `git -c core.autocrlf=false diff --check` 以及另外 6 个移动脚本、自检和测试文件的语法检查均通过。沿用临时用户目录、内存分区、内存 SQLite 和合成数据。
- `tests/mobile.test.mjs` 首先导入 `tests/isolated-env.mjs`。运行 `node --test tests/mobile.test.mjs` 通过 7/7。使用真实脚本和隔离 VM，模拟 WebKit 消息、握手与超时、权限、快捷意图、返回、合成备份、取消和换页，覆盖子框架、仿冒主机、端口、非法配置及无桥接回退。
- `desktop/test-entries.mjs` 仅补入口脚本响应和合成 Android 端口。隐藏 Chromium 实际加载连接页、执行 CSP 和地址校验、回车激活及重载，确认只产生一次外部打开请求且页面保持本地。保留浏览器跳转回归、模拟四边安全区、横竖屏和 200% 字号。未调用系统浏览器、真实服务、Android WebView、通知、启动器或文档提供程序。
- 新增 `mobile/check-build.mjs`、`mobile/check/LedgerPolicyTest.java` 和 `mobile/package.json` 的 `check:build`。仅将白名单源码复制到新临时目录，清空子进程的服务地址，结束时清理。Windows 默认 JDK 8，本次仅为检查进程指定已安装的 JDK 21.0.13.1。运行 `npm --prefix mobile run check:build` 退出 0，入口和配置通过，JDK 解析 5 份 Java 源码语法，实际编译运行纯 Java 策略及 UTF-8、大小边界测试。未执行 Android 类型检查。加 `-- --require-android` 按预期退出 2，专门报告环境缺口。

**环境缺口与后续复验**

1. 当前缺少 `mobile/node_modules` 中的 `@capacitor/core`、`@capacitor/cli` 和 `@capacitor/android` 7.x，缺生成的 Android 工程及 wrapper，未找到 SDK 35 和 Build Tools。本机仅发现缓存的 Gradle 8.8，未运行，不能据此认定匹配工程。没有下载、同步工程、访问签名材料、打包或装机。
2. 待获授权的隔离环境具备匹配的离线依赖、JDK 21、SDK 和 Gradle 后，在全新临时副本使用已安装的本地 Capacitor CLI 生成并同步 Android 工程。把 4 个 `Ledger*.java` 放入 `android/app/src/main/java/com/personalledger/app/`，按 `MainActivity.java` 示例合入注册语句，保留原有逻辑。核对 AndroidX WebKit、Activity、Core 的编译可见性，使用工程已有依赖。需要提醒时在应用清单声明 `android.permission.POST_NOTIFICATIONS`。运行严格前置检查，再用匹配的已安装 Gradle 在临时工程执行 `gradle --offline --no-daemon :app:compileDebugJavaWithJavac`。禁止让 wrapper 联网补依赖。
3. 在单独获准的测试设备环境中核对手势返回、软键盘、旋转、刘海、启动器冷暖启动、通知权限拒绝与点击、选择器取消、重名、超限和进程重建。cownose 负责服务选择、账本状态和业务确认。本轮无真机、安装包或跨树集成验收。

<a id="main-acceptance"></a>

### 5 · main 平台验收与复验入口

2026-12-30，main 5/5 完成独立验收。旧界面回归及前四阶段交付已在本工作区复跑。以下结果只覆盖 main。没有读取另一工作树、接线业务、修改版本、合并、提交、发布或部署。

#### 如何复验

在根目录运行，使用已有本地依赖。统一入口面向 Windows x64，需能直接加载 `node:sqlite` 的 Node.js 22.5+、可用的桌面会话、已解压的 Windows Electron 和匹配锁文件的 builder。其他环境可分开跑 Node 和移动检查。JDK 21+ 用于 Java 部分。本机默认 JDK 8，复验时只给当前检查进程指定已有 JDK 21。以下 PowerShell 示例在子作用域结束时恢复变量。

```powershell
& {
  $previous = $env:JAVA_HOME
  try {
    $env:JAVA_HOME = 'C:/path/to/jdk-21'  # 替换为本机 JDK 21 目录
    npm run test:platform -- --offline-build
    if ($LASTEXITCODE -ne 0) { throw "平台复验失败，退出码 $LASTEXITCODE" }
  } finally {
    $env:JAVA_HOME = $previous
  }
}
```

| 根目录命令 | 本次退出结果与用途 |
| --- | --- |
| `npm run test:platform` | 0。依次跑全部 Node 用例、6 个平台入口语法检查、桌面前置检查、隐藏窗口回归、移动自检。缺少移动工具链逐项打印 `GAP`，跳过的步骤标 `SKIP` |
| `npm run test:platform -- --offline-build` | 0。在上述流程中额外构建并检查 Windows x64 临时目录。需要本地 `@electron/asar` 和可容纳一份 Electron 运行时的临时空间 |
| `npm run test:platform -- --require-android` | 2。只有移动前置检查明确报告缺口时才返回 2。可与 `--offline-build` 同用。严格模式也不运行 Gradle |
| `npm test` · `npm --prefix desktop run test:ui` | 均为 0。保留原入口，统一命令直接复用相同的 Node 用例与 `desktop/run-ui-test.mjs` |
| `npm --prefix desktop run check:build` | 0。默认只读。加 `-- --offline-build` 单独复验临时构建，退出 0 |
| `npm --prefix mobile run check:build` | 0。入口、配置与 JVM 通过。加 `-- --require-android` 单独核对工具链，退出 2 |
| `node --test tests/platform.test.mjs` · `node tests/pwa-assets.mjs` | 隔离及接入路径 4/4。后者只打印当前文件对应的版本声明，是否与 worker 一致由 PWA 用例断言 |

普通模式只容许已列出的移动环境缺口。必需依赖缺失、断言失败或子进程异常均会使统一入口失败。根锁文件版本或可选云端驱动的差异只给出提示，不加载驱动。接力另执行限定路径的 Git 空白检查，统一入口不依赖 Git。

#### 版本和差异清单

| 项目 | 本次核对结果 |
| --- | --- |
| 应用与锁文件 | 根、`desktop`、`mobile` 三份应用清单均为 2.0.0。桌面锁文件一致。根 `package-lock.json` 顶层 2.0.0，已有的 `packages[""].version` 为 1.0.0。记录该差异，留给获授权的版本收尾处理。移动端无锁文件 |
| 运行时与依赖 | Windows x64、Node.js 22.23.1、SQLite 3.51.3、npm 10.9.8、Electron 35.7.5、electron-builder 25.1.8、随包依赖 `@electron/asar` 3.4.1、javac 21.0.13.1。根目录 `@libsql/client` 0.18.0、`@neondatabase/serverless` 1.2.1 仅比对本地清单及锁定值 |
| 静态版本 | `/sw.js` 使用 `personal-ledger-shell-v2-` 加 `98a0c61020d9fa453eaa035103f0012cb165c63052dc4ee9ce4d0e83508fbea5`。25 项公开资源，本阶段未改动。当前解析器与可选桥可在线导入，均未进入静态缓存 |
| Android | `com.personalledger.app`。三个 Capacitor 包均声明 `^7.2.0`，本机缺失。未发现生成工程及 wrapper、SDK 35 或含 aapt2 与 d8 的 Build Tools。未验证 Gradle 版本与工程的匹配性 |

| 待对接模块 | main 路径及现状 | 接入时需核对的差异 |
| --- | --- | --- |
| 静态缓存与安装（11） | `public/js/app.js` 调用 `initPwa()`，`public/js/modals/system.js` 调用 `renderInstallOption()`，`public/index.html`、`/manifest.webmanifest` 和 `/sw.js` 使用站点根路径 | 保留安装挂接。按第 2 节复核最终清单、构建分块和离线说明，重算版本。未提供离线账本、草稿或同步 |
| 桌面（12） | `desktop/main.mjs` → `preload.cjs` → `/js/platform/native.js`。主进程依赖 `native.mjs`、`backup.mjs`，已列入桌面构建清单 | 保留 `desktopBridge` 与 `__pwMenuAction`。本地与远端分区不同，可能需重新登录。菜单订阅避免重复执行。远端无本地能力 |
| Android（12） | `mobile/www/index.html` 顺序加载 `service.js`、`android.js`、`connect.js`。原生注册样例在 `mobile/android-src/MainActivity.java` | 服务地址只预填，确认后交给外部打开。当前仅有连接页。后续随包 `/ledger.html` 先加载 `/android.js`，等待 `window.ledgerAndroidReady`，再查共享桥能力。工程、权限与真机步骤见第 4 节 |
| 中文记账（13） | `/js/local-entry-parser.js` 只生成草稿，账本日由调用方提供 | 保留问题码及人工确认。规则、分类、纠错、落账、撤销和账单导入待业务接入 |
| 回归（14） | `package.json` 仅新增 `test:platform`，新增 `tests/platform.mjs`、`tests/platform.test.mjs`、`desktop/check-offline.mjs` | `tests/isolated-env.mjs` 与 `desktop/run-ui-test.mjs` 隔离请求和子进程。扩展 `desktop/test-ui.mjs`、两端 `check-build.mjs`。未改生产代码、依赖、锁文件或接力配置。最终制品与跨模块回归另验 |

**合成示例**　以下片段用于普通回环页面的模块环境。隐藏 Chromium 已按这两个 URL 实际导入并核对结果，不调用业务写入。

```js
import { parseLedgerText } from "/js/local-entry-parser.js";
import { getCapabilities, invokeNative, onNativeAction } from "/js/platform/native.js";

const options = { referenceDate: "2024-03-01" };
const draft = parseLedgerText("昨天午餐花了三十五块六", options);
// expense，3560 分，2024-02-29，备注“午餐”，issues 为空
const ambiguous = parseLedgerText("昨天收入10元，今天支出5元", options);
// amountCents 为 null，issues 含 MULTIPLE_ENTRIES
const stop = onNativeAction(() => {});
stop();
stop();
if (!getCapabilities().openBackup) {
  const result = await invokeNative("openBackup"); // { ok: false, code: "UNSUPPORTED" }
}
```

#### 验收证据和限制

- **接力检查**　第 5 阶段 9/9 退出 0。两条原始 npm 命令均已单独执行。`node --check` 覆盖 `desktop/main.mjs`、`desktop/preload.cjs`、`mobile/capacitor.config.js`、`public/sw.js`、`public/js/local-entry-parser.js`、`public/js/platform/native.js`。本轮及原界面计划限定路径的 `git -c core.autocrlf=false diff --check` 均通过。另核对本阶段 8 个测试及检查脚本语法。
- **实测**　Node 46/46，失败、跳过均为 0。原总览 5 与服务 2 项全部保留，另有解析 12、PWA 7、桌面桥 9、移动桥 7、本阶段 4 项。新增检查验证子进程环境白名单、默认数据库 `PRAGMA database_list` 仅有无文件名的 main、Node fetch 限回环且拒绝重定向，以及 29 个公开 URL 的状态、MIME 与文件字节。测试启动前设置测试环境，临时用户目录与内存分区用后清理。
- **旧界面与新增能力**　隐藏 Electron 实测默认和最小内容区 1364×841、944×575，另覆盖 6 个代表视口、三态外观、键盘焦点、图表、四类明细、盘点、草稿保护、防窥、快照与重复提交。保留连接页、横竖屏、安全区模拟和 200% 字号回归。真实预加载与窗口 IPC、无桥回退、Service Worker 接管、25 项 CacheStorage 和关闭回环服务后的首页与样式回退通过。Electron 的 SQLite 实验特性提示未影响退出。
- **离线构建**　只把指定桌面文件、服务模块和公开清单复制到全新临时目录。使用已解压的 Electron，禁用更新检查、依赖重建、签名、可执行文件资源编辑和发布。核对主程序存在、ASAR 入口与版本、7 个应用文件和 37 个外部资源的内容。未启动构建出的客户端，未生成 NSIS 或 portable 安装制品，未写入工作区输出目录。移动端在临时目录解析 5 份 Java 源码，编译运行纯 JVM 策略测试，未做 Android 类型检查。
- **模拟**　合成账本、行情、云函数回环入口、远端模式、菜单意图、安装邀请、iOS 标志、Android 消息端口、手势与系统权限、通知和文件选择。桌面备份内容仅在临时目录读写。未调用真实服务或设备账户。
- **待验证**　需在授权环境核对桌面安装、系统快捷键、读屏、通知和选择器，补齐 Android 工具链后做离线编译、真机返回与输入法、启动器和权限测试。移动端静态启动背景、系统安全区和 iOS 安装仍需实机复核。跨树差异、最终资源版本、业务流程、迁移与发布均未验收。
