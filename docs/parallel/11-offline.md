# 第 11 阶段并行模块 · 离线草稿策略

`public/js/offline-draft-policy.js` 只做单条草稿的纯函数决策。应用已接入 [IndexedDB 队列](../../public/js/draft-queue.js)、[同步界面](../../public/js/sync.js)和[服务端核对](../../server/sync.mjs)。[静态缓存](../../public/sw.js)只保存公开资源，草稿独立保存在本机。验证范围见[版本说明](../RELEASE-3.0.0.md)。

## 合成调用

以下示例从仓库根目录导入，模拟一次超时重试。

```js
import { createDraftScope, decideDraftReplay, mergeDraftResult } from "./public/js/offline-draft-policy.js";

const live = {
  serviceUrl: "https://ledger.example/team", userId: 11, authenticated: true, online: true,
  today: "2028-02-29", revisions: { "fund:7": 0 },
};
const draft = {
  scope: createDraftScope(live), requestId: "sample-request-1", editVersion: 1,
  attempt: 0, state: "pending", mode: "account", posted_on: live.today,
  amount_cents: 1234, revisions: { "fund:7": 0 },
};
const first = decideDraftReplay(draft, live);
if (first.action === "send") {
  const sending = { ...draft, ...first.patch };
  const lost = mergeDraftResult(sending, live, first.ticket, { kind: "timeout" });
  const retry = decideDraftReplay({ ...sending, ...lost.patch }, live);
  // retry.ticket.requestId 与首次相同，attempt 为 2。
}
```

## 接入约定

1. 用当前服务的 HTTP(S) 部署基址和已核实的 `dashboard.user.id` 构造作用域。保留端口和服务子路径，规范化默认端口与尾斜线。含用户信息、查询或片段的基址及无效身份返回 `null`，不得入队。切换服务或用户时清空旧视图，重新取当前分区。逐项调用决策，`hide` 不显示、不计数、不发送，`wait` 留待处理，只有 `send` 可发送。
2. `posted_on` 和 `today` 均为显式账本日。仅 `stats` 可补记往日或使用空版本表，`account` 和 `counted` 跨日需复核。把写入依赖的 `revision`、`fund_revision`、`to_fund_revision`、`credit_revision` 按对象类型与编号映射到 `revisions`，用同一作用域最新快照逐项核对。缺失不按零处理，冲突不自动覆盖。
3. 同一写入只生成一次 `requestId`，用作 `transaction_id` 或 `payment_id`。仅对具备持久业务幂等的操作开放重放，不能凭短期 `X-Idempotency-Key` 防重锁确认已入账。发送前再次核对当前会话，原子应用 `patch`，保留原始 `ticket`。每次改内容递增 `editVersion`，已发出的草稿再编辑时先核实原写入，避免重复记账。
4. 归并时重读当前草稿和会话，用原票据传入 `{ kind: "http", status, data }`、`{ kind: "timeout" }` 或 `{ kind: "network" }`。现有 `apiFetch` 成功时只返回正文，接入层需保留实际状态码。仅匹配的在途尝试收到 HTTP 200 且 `data.ok === true` 时可 `remove`，包括 `deduplicated: true`。回显编号须匹配，结算接口可不回显编号，须由调用方绑定原票据。已处理、跨作用域和过期回执返回 `ignore`。
5. `keep` 只应用状态补丁。网络异常、超时、408、429、5xx 进入 `retry`。401/403 进入 `auth` 并隐藏，同一身份重新验证后才可恢复。409/412 进入 `conflict`，其余拒绝或无法确认的回执进入 `failed` 或 `unknown`，保留输入待核对。重启后遗留的 `sending` 也需核实原写入。

## 实际入账流程

联网和回到前台会核对当前账本的归属、日期和版本。页面可见时每 5 秒检查一次，节省流量或网络异常时延长到 15 秒，断网或进入后台后暂停。浏览器支持 BroadcastChannel 时，标签页收到保存通知会提前核对。通知只包含变更标记，各页面自己向服务校验。正在填写的内容会保留，关闭弹窗或离开输入框后再核对并刷新。切页副本只留在当前登录的内存中，按账本、北京时间日期、版本和查询条件区分，未获服务确认的副本 90 秒后失效。

这些检查不会自动入账。队列里的「记一笔」和账单收付须逐笔人工确认。未发送时可修改，可能已经发送时先带原编号查询回执，不能直接改成新单重发。删除本机副本不会撤销服务端交易。退出、切换用户或服务后隐藏其他分区。账本恢复不会回写本机队列，须重新核对版本和账户。

运行 `node --no-warnings --test tests/sync.test.mjs` 核对队列与策略。根目录 `npm test` 另含回环 HTTP 的过期版本、幂等、撤销和恢复后重放检查。

定向验证使用 `node --check public/js/offline-draft-policy.js` 和 `node --test tests/parallel/offline-draft-policy.test.mjs`。
