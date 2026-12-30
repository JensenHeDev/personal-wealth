# 第 12 阶段原生业务操作

`public/js/native-action-policy.js` 只导出 `createNativeActionPolicy(options)`，返回 `availability(action)`、`invoke(action, ...args)` 和 `subscribe()`。以下示例只使用内存中的合成桥。

```js
import { createNativeActionPolicy } from "./public/js/native-action-policy.js";

const session = {};
const policy = createNativeActionPolicy({
  bridge: {
    getCapabilities: () => ({
      onNativeAction: false, showReminder: false, openBackup: true, saveBackup: false,
    }),
    onNativeAction: () => () => {},
    invokeNative: async () => ({
      ok: true, value: JSON.stringify({ fundAccounts: [], creditAccounts: [] }),
    }),
  },
  getContext: () => ({ runtime: "desktop", authenticated: true, session, userActive: true }),
  previewBackup: parsed => parsed.fundAccounts.length === 0,
});
policy.availability("saveBackup"); // { ok: false, code: "UNSUPPORTED", web: "download" }
const stop = policy.subscribe();
await policy.invoke("openBackup"); // { ok: true, value: "previewed" }
stop();
```

## 页面接入顺序

1. 每页共用一个实例。后续由页面注入约定的 `getCapabilities`、`onNativeAction`、`invokeNative`，无桥可省略 `bridge`。由宿主显式指定本模块的 `runtime` 为 `web`、`desktop` 或 `android`。Android 初始化时先 `await window.ledgerAndroidReady`，就绪后才提供 `androidReady: true`。能力表不含平台信息。
2. `getContext()` 同步读取当前登录状态与用户激活状态。每次登录、换账号或换服务都更换 `session` 对象，仅用其引用判断会话，勿传入凭据。未登录或上下文无效时拒绝操作。渲染时查 `availability`，仅 `UNSUPPORTED` 的 `web` 字段提示保留设置页的 `file-input` 或 `download` 入口，用户自行选择。无桥网页原有 JSON 文件输入、JSON 和 CSV 下载及回滚副本链接继续使用。
3. 用户明确点击时直接调用 `invoke("openBackup")`、`invoke("saveBackup", { text })` 或 `invoke("showReminder")`。此时 `userActive` 必须为真，按当前可信点击和浏览器激活状态传入。保存正文须提前准备并绑定当前会话，若需异步取数，准备好后由用户再点击保存。提醒使用系统固定文案。保存和提醒成功返回 `{ ok: true, value: null }`。
4. 原生备份按 UTF-8 限制为 5 MiB，JSON 须含 `fundAccounts` 和 `creditAccounts` 数组。打开后只交给 `previewBackup(parsed)`，页面复用既有服务端预检和人工确认流程。回调返回或兑现为 `true` 只表示预览完成，`false` 表示取消。提交恢复前须再次核对会话，只有页面收到恢复接口成功响应后才能提示恢复成功。
5. 登录后调用 `subscribe()`，退出或卸载时调用返回的退订函数。桌面原有菜单由 `__pwMenuAction` 处理，订阅仅向 `onAction(action)` 转发 `reminder-click`。Android 另转发 `quick-checkin` 和 `open-settings`。仅空字符串载荷有效。Android 的 `onBack()` 应同步判断是否有弹窗等可关闭内容，启动关闭流程后当场返回 `true`，否则返回 `false`。Promise 不消费返回键。

原生调用和预览共用单个忙碌状态，并发请求直接返回 `BUSY`。桥调用默认等待 120 秒，可用 `timeoutMs` 调整。超时只忽略迟到回执，不能撤销系统操作。已知错误码原样返回，异常、超时和未知错误归为 `FAILED`。取消、拒绝、失败均不自动重试或切换路径。

## 业务接入与复核

[账本宿主](../../public/js/ledger-host.js)按运行环境加载[原生适配器](../../public/js/platform/native.js)。仅在顶层 Electron 回环首页或指定 Android 随包账本页尝试加载。浏览器标识只用于决定是否尝试，权限由适配器与宿主逐次核对。Android 必须先完成 `window.ledgerAndroidReady`。网页、连接页、远端、可选资源缺失和能力查询失败时，原有导出链接和网页选取仍然有效。受限页面用历史状态记录切页，以免增加地址片段导致权限失效。

- 登录页标明服务来源。设置页标明服务与当前账本，切换服务不迁移数据。回环地址只说明连接目标，无法推断数据库所在位置。防窥时隐藏地址、账号及预算，登录页允许临时查看服务地址。
- 订阅按登录和服务隔离。桌面菜单沿用 `__pwMenuAction`，保存快照另需确认。通知点击仅打开录入表单。Android 返回键先处理顶层确认框和未保存内容，无弹窗则交还系统。退出或离开页面后旧监听无效。
- 设置页的系统提醒与系统文件操作逐项按能力显示。先从当前账本准备全量 JSON，确认大小后再次点击另存。只在本次弹窗内存中保留副本，关闭或放弃即释放。选取备份会交由当前服务分块预检，显示差异后再由用户确认覆盖；过期预览须重新核对。取消、拒绝和超限均不会自动改走网页路径。

运行 `node --no-warnings --test tests/native-ledger.test.mjs tests/native.test.mjs tests/mobile.test.mjs` 核对业务策略和原生适配。`npm --prefix desktop run test:ui` 在临时目录运行隐藏 Electron 窗口，覆盖预加载脚本、菜单和网页回退。

Android 3.0.1 启动时在独立的 WebView 打开内置 HTTPS 服务，登录和账本导航均留在 App 内。原生桥只在本地页面注册。云端页面不能使用应用内提醒、原生备份和文件接口。切换服务时，主页面加载成功后才保存新地址。长按应用图标选择「连接设置」可以更换服务，连接失败时也会显示重试入口。系统返回键优先回退账本页面，无历史记录时将应用切到后台。
