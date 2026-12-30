# Personal Ledger · Android 3.0.1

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
