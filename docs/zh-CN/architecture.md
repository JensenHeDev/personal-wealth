**简体中文** | [English](../en/architecture.md) · [首页](../../README.md) · [使用指南](guide.md)

# 请求如何走到账本

1. [应用入口](../../public/js/app.js)管理登录、导航与加载状态。[页面数据](../../public/js/pages.js)按账本所有者、日期、版本和筛选条件复用结果。筛选期间发现新版本时，重新读取同条件整页，再一起替换余额与明细。
2. 页面通过原生 ES 模块渲染。[Vue 组件](../../frontend/index.ts)负责局部表单和收支明细，构建到 `public/js/components/ledger.js`。切换页面时销毁组件订阅。切换语言时保留弹窗，等待正在提交的筛选处理完毕。
3. [请求封装](../../public/js/api.js)发送语言偏好和写入上下文。[路由](../../server/routes.mjs)分别校验会话、用户与输入，再调用业务模块。服务端按请求选词，底层校验错误携带键和参数，响应时才格式化。
4. [数据库适配层](../../server/db.mjs)支持 SQLite、Neon 和 libSQL。关联写入使用事务或原子批处理，冲突返回 409。[汇总](../../server/summary.mjs)构建视图，[复盘](../../server/review.mjs)按业务枚举聚合。
5. [同步](../../public/js/sync.js)在前台检查版本。[Service Worker](../../public/sw.js)仅缓存白名单静态资源。设备权限边界见[跨端指南](clients.md)。

追踪不同端显示不一致的问题时，先比对服务、用户、账本日和版本，再比较[业务记录](data-model.md)与[API](api.md)响应。不要把真实账本贴到问题报告中。
