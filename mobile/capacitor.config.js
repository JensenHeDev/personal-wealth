const serviceUrl = require("./www/service.js");
// 与桌面版共用公开的生产服务。自建部署可在构建时覆盖。
const rawUrl = (process.env.APP_SERVER_URL || "").trim() || "https://personal-wealth-liart.vercel.app";
const defaultUrl = serviceUrl(rawUrl);
if (!defaultUrl || !defaultUrl.startsWith("https://")) throw new Error("APP_SERVER_URL 必须是无凭据、查询或片段的 HTTPS 服务地址");

/** @type {import('@capacitor/cli').CapacitorConfig} */
const config = {
  appId: "com.personalledger.app",
  appName: "Personal Ledger",
  webDir: "www",
  backgroundColor: "#f5f6f8",
  // 带原生桥的 WebView 只加载本地资源。云端由独立的 WebView 显示。
  server: { hostname: "ledger.localhost", androidScheme: "https", cleartext: false },
  plugins: { LedgerShell: { defaultUrl } },
  android: {
    allowMixedContent: false,
    adjustMarginsForEdgeToEdge: "disable",
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
};

module.exports = config;
