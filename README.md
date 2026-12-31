**简体中文** | [English](README.en.md)

![Personal Ledger 个人账本与资产管理](docs/assets/brand/pw-hero-banner-zh.jpg)

[![Web 3.0.0](https://img.shields.io/badge/Web-3.0.0-126b65)](package.json) [![Windows x64 3.0.2](https://img.shields.io/badge/Windows_x64-3.0.2-2563eb)](desktop/package.json) [![Android 3.0.1](https://img.shields.io/badge/Android-3.0.1-247346)](mobile/package.json) [![简体中文 / English](https://img.shields.io/badge/简体中文-English-475569)](public/js/i18n.js) [![GitHub stars](https://img.shields.io/github/stars/JensenHeDev/personal-wealth?style=flat)](https://github.com/JensenHeDev/personal-wealth) [![MIT](https://img.shields.io/badge/License-MIT-475569)](LICENSE)

# Personal Ledger · 个人账本与资产管理

**花了多少钱，账户里还剩多少，月底前有哪些钱不能动？** 用余额盘点建立起点，按需开启逐笔记账，再把信用账单、投资和库存放进同一张资产表。

[使用指南](docs/zh-CN/guide.md) · [核算示例](docs/zh-CN/accounting.md) · [备份与换机](docs/zh-CN/backup.md) · [自建服务](docs/zh-CN/deployment.md) · [社交分享图](docs/assets/brand/pw-social-preview-zh.png)

## 用虚拟账本试一笔

安装带 `node:sqlite` 的 Node.js 22.5+，建议使用最新的 22.x 维护版。在仓库根目录运行下列命令。

```sh
npm ci
node --no-warnings scripts/isolated-preview.mjs
```

打开终端打印的回环地址，用虚构资料注册。预览使用内存数据库和模拟行情。按 Ctrl+C 后账本消失，浏览器里的草稿和偏好可能保留，请使用独立浏览器配置。

1. 在「资金与负债」把现金余额设为 1,000 元，确认期初并开启流水。
2. 选「记一笔」，输入「午餐花了三十五块六」，检查日期、分类和现金账户后保存。余额应为 964.40 元。
3. 如果 1,000 元已经是午餐后的余额，补记时选「仅统计」。消费仍计入预算，现金保持 1,000 元。

![虚拟账本总览，净资产 119,600 元，未来 30 天可用现金 50,474 元](docs/assets/screenshots/overview-zh.png)

## 在自己的设备上使用

| 入口 | 账本位置与使用方式 |
| --- | --- |
| 网页与 PWA | 连接自己的服务。登录页和设置页都能选简体中文、English 或跟随系统。 |
| [Windows x64](https://github.com/JensenHeDev/personal-wealth/releases/tag/v3.0.2) | 安装版与便携版均可选本机 SQLite 或云端服务。切换模式不会搬迁数据。 |
| [Android](https://github.com/JensenHeDev/personal-wealth/actions/workflows/build-android.yml) | 通过 HTTPS 连接服务。长按图标打开连接设置，调试 APK 从成功的构建下载。 |

徽章显示源码清单版本。双语升级随本次源码提供，已发布的安装包保持原样。语言只影响界面、提示与报表。人民币按整数分核算，日期按北京时间，用户录入的名称和备注原样保留。

**换机前导出全量 JSON 并妥善保管。** 恢复会覆盖当前账号的账本。CSV 用于分析，无法恢复账本。离线草稿留在本机，联网后逐笔核对，不会在后台自动入账。

## 文档与开发

| 任务 | 从这里开始 |
| --- | --- |
| 记账、导入、月度复盘 | [使用指南](docs/zh-CN/guide.md) · [核算与估值](docs/zh-CN/accounting.md) |
| 同步、换机、部署 | [跨端与草稿](docs/zh-CN/clients.md) · [备份与恢复](docs/zh-CN/backup.md) · [部署](docs/zh-CN/deployment.md) |
| 阅读源码、接入 API | [架构](docs/zh-CN/architecture.md) · [数据模型](docs/zh-CN/data-model.md) · [API](docs/zh-CN/api.md) |
| 构建、测试与反馈 | [开发指南](docs/zh-CN/development.md) · [贡献指南](CONTRIBUTING.md) · [安全指南](SECURITY.md) |

### Release Windows x64

正式发布前同步桌面清单和锁文件版本，添加 `docs/windows/版本号.md`。在 [Release Windows x64](https://github.com/JensenHeDev/personal-wealth/actions/workflows/release-windows.yml) 选择 main，输入不带 v 的桌面版本。工作流验证安装和启动，核对草稿附件后自动发布。先核对已有运行，失败时重跑失败的作业，已发布的版本只核验下载，不覆盖附件。参见 [3.0.2 发布记录](docs/windows/3.0.2.md)。

项目代码采用 [MIT 许可](LICENSE)。再分发请保留[第三方说明](public/NOTICE.txt)、[Vue 许可](public/js/components/vue-LICENSE.txt)、[SheetJS CE 来源](public/vendor/sheetjs/README.md)和 [Apache-2.0 许可](public/vendor/sheetjs/LICENSE)。
