# Personal Ledger 串行升级规则

> **已归档**　下文记录 3.0.0 合并前的开发分工与流程，仅用于追溯。两条开发线都已结束。当前构建和复验方式见[使用指南](../README.md)。

用户已授权在当前 cownose 工作区连续完成全平台升级。每一窗先执行本机全局 codex-relay 提示的 bind 命令，读取根目录 HANDOFF.md、本文件、docs/UPGRADE-ROADMAP.md、relay.config.json 和工作区改动，再直接实现当期任务。评估原文是起始基线，先核实现状，不要重做已完成的阶段。中文沟通。

## 边界

- 只在当前工作树操作。保留既有和未提交的全部改动、MIT LICENSE 和上游元数据。不要重置、切换工作树、跨工作树合并或互写交接，不提交、推送、发布或部署。禁止并行重复派发。
- 已和 main 确认分工。cownose 独立负责账单、预算、还款、关联流水、对账及其他业务。main 负责图表无障碍，避免重复改 chart.js、effects.js、图表挂载与流向图、styles.css 图表规则及其图表用例。cownose 前一窗已在本地拆分 views/archive.js，并在 views/overview.js 保留独立业务区。后续明细和录入 UI 在两边有潜在交集，交接时列出改动边界，禁止自行合并。
- 只用虚构、隔离的样本。严禁读取或遍历 data/ 的真实账本、读取 .env 或真实密钥，禁止连接生产、真实云服务、真实行情或使用用户目录的账本。命令、提示、日志、测试和交接不得泄露凭据、个人数据和私密资料。避免运行默认的 npm start、桌面用户配置或无隔离的预览服务。禁止上传账单。
- 本地预览用 node --no-warnings scripts/isolated-preview.mjs，随机回环端口、独立内存数据库、临时会话配置与模拟行情。通过 orca-cli 技能只操作自己的测试标签，测试结束关闭标签和该预览进程。Node 测试使用 node:test、内存 SQLite 及模拟外部服务。新增测试入口也需保证隔离。禁止真实数据库或凭据。原生、云端和多数据库验证仅限临时隔离环境，缺少条件就明确记录验证边界。

## 实现与验收

### 第 4 窗与 main 对齐的并行边界

保持 cownose 的 14 阶段顺序、当前绑定和守护。两边各自串行，不互写、不合并、不提交、不发布。main 的交付清单、接口及验收结果见其 docs/MAIN-PARALLEL.md，后续仅只读核对。如运行中缓存的旧提示与这里有交集，以本节和 HANDOFF.md 为准。未获明确授权不搬运另一工作树的改动。缺少接口或产物时记录待集成项，避免重做。

| 阶段 | main 独占交付 | cownose 负责 |
| --- | --- | --- |
| 11 | PWA 静态缓存与安装 | 按账户和服务隔离的离线草稿、同步冲突、重放及业务状态 |
| 12 | Electron 与 Android 原生适配和本地构建检查 | 业务界面、原生调用接入与降级 |
| 13 | 独立纯函数中文记账解析器 | 业务规则、解析调用、分类建议、人工确认与纠错 |
| 14 | 平台测试基础设施 | 业务及最终集成回归、版本与文档收尾，标明未实测项 |

第 4 阶段的 CSV、Excel 文件解析和分类规则属于 cownose 账单导入，不涉及第 13 阶段的自然语言解析器。新增静态依赖在本树记录，交由 main 核对缓存范围。

main 通知的预定接口如下，未跨树接入前一律标记待集成。第 11 阶段保留 public/js/statement*.js、public/js/modals/statements.js、public/vendor/sheetjs/xlsx.mjs 和 dist/cpexcel.full.mjs 部署路径，核对 main 的静态清单扩展方式。第 12 阶段对接 public/js/platform/native.js 的 getCapabilities、onNativeAction、invokeNative。第 13 阶段对接 public/js/local-entry-parser.js 的 parseLedgerText(text, { referenceDate })，返回 kind、amountCents、date、note、issues，疑义须人工确认。第 14 阶段核对 npm test 和 npm --prefix desktop run test:ui 的实际验证记录。

- 本工作树用 `node scripts/relay-watch.mjs` 守护全局接力的 resume。脚本从 PATH 查找与 codex-relay.cmd 同目录的 relay.mjs，也可通过 `CODEX_RELAY_CLI` 指定文件。只在监听已退出、未暂停且分支为 JensenHeDev/cownose 时启动。守护只回收确认进程已退出的本树 PID 锁，无法确认时停止。各工作树的运行锁、状态、暂停标记和绑定独立。日常窗口仍只执行收到的 bind 和 check，不得重复启动守护。收到中断后等待本窗口继续，不因中断另派。只有原绑定窗口已完成交接、监听提前退出且用户明确要求恢复时，才可用 `--recover-completed` 核对完成事件并重新独立验证。投递结果不确定、验证失败、压缩或显式暂停时不自动重派。不得操作其他工作树的进程和状态。
- 带错误的结束事件不能证明阶段完成。只有本窗 bind 后更新的交接才有效。此树启用 `recoverFilteredTurn`，服务明确提示疑似凭据被拦截且可新开会话、原窗已结束且本窗未写交接时，允许每阶段一次同阶段新窗恢复，计入阶段窗口上限。再次拦截时停止。保留磁盘改动，按需读取交接和相关代码，禁止读取或转贴先前会话、整段日志、私人配置或真实数据。输出仅保留必要的脱敏摘要。

- 金额使用整数分，日期按北京时间。所有用户数据按用户隔离，新增字段同步更新版本化迁移、SQLite、Turso、Neon、备份导出与预检、恢复和关联映射。保持原备份可读，避免二次扣款。持续兼容无构建本地启动、Vercel、Electron、Capacitor、PWA。
- 保留现有精致的网页与手机 UI，移动优先，深浅主题与防窥同步。新功能走真实本地 HTTP 接口和界面，检查最小手机、常见手机、桌面、错误留表、撤销与冲突。每阶段至少运行 npm test、node scripts/check-source.mjs 和 git -c core.safecrlf=false diff --check。额外的构建、平台验证按阶段完成，不能把未测项报为通过。
- 使用本机 codex-relay 统一串行接力，固定 gpt-6.3-astra 和 xhigh，不切换模型，不压缩或凑轮数。工具已运行时只执行本次给出的 bind 和 check，绝不自行启动第二个接力或用 orca agent launch。每窗接到收尾提醒后先完成当前验证，写根目录 HANDOFF.md，首行严格遵照当前阶段号，总数见配置。正文包含 当前进度、已改文件、验证结果、下一步清单 四个二级标题。保留累计进度与关键规则引用，未完写 CONTINUE，阻塞写 BLOCKED，完整验收后写 DONE。执行全局工具 check 后简短报告并结束，由工具自动验证和衔接。最后阶段完成后不再开窗。
