**简体中文** | [English](../en/development.md) · [首页](../../README.md) · [使用指南](guide.md)

# 开发与验证

使用带 `node:sqlite` 的 Node.js 22.5+，建议最新 22.x 维护版。以下命令从仓库根目录运行。测试使用[隔离环境](../../tests/isolated-env.mjs)、内存库、回环 HTTP 和模拟行情。

```sh
npm ci
npm run build:ui
npm run check:ui
npm test
node --no-warnings --test tests/parallel/*.test.mjs
node scripts/check-source.mjs
node tests/pwa-assets.mjs
git diff --check
```

修改 Vue 后保留生成模块和 Vue 许可。修改静态资源时核对 [Service Worker](../../public/sw.js) 的 `STATIC_PATHS`，将摘要命令输出回填 `REVISION` 后重跑测试。词典按语义键配对，两列参数须一致。检查 320 像素窄屏、键盘、读屏标签、防窥和跨标签编辑。

## Windows x64

需要 Windows 桌面会话和命令行可用的 7-Zip。构建输出到 `desktop/dist/`。验证脚本解包对比安装版与便携版、源码及 ASAR 内容，生成校验和。仅从干净副本打包，检查 `public/`、`server/` 和桌面资源。正式发布按[首页流程](../../README.md#release-windows-x64)。

```sh
npm --prefix desktop ci
npm --prefix desktop run test:ui
npm --prefix desktop run build:win
node desktop/verify-release.mjs
```

## Android

设置 `JAVA_HOME` 指向 JDK 21，`ANDROID_HOME` 指向含 API 35、Build Tools 的 SDK。仅在首次生成工程时运行 `add:android`。已有工程跳过这一行。自建服务可在同步前设置公开的 HTTPS 地址 `APP_SERVER_URL`。该值进入 APK，不能含凭据、查询或片段。

```sh
npm --prefix mobile ci
npm --prefix mobile run add:android
npm --prefix mobile run sync
npm --prefix mobile run check:build -- --require-android
```

进入 `mobile/android/` 运行 `./gradlew :app:assembleDebug`，Windows PowerShell 使用 `.\gradlew.bat :app:assembleDebug`。输出在 `app/build/outputs/apk/debug/app-debug.apk`。[Android 工作流](https://github.com/JensenHeDev/personal-wealth/actions/workflows/build-android.yml) 保留调试制品 30 天。没有商店发布签名。

两端依赖齐备后回到根目录执行 `npm run test:platform -- --offline-build --require-android`。此项包含桌面目录打包和 Android 前置检查，仍需独立编译 APK。参见[贡献指南](../../CONTRIBUTING.md)。
