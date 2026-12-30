const serviceUrl = require("./www/service.js");
const rawUrl = (process.env.APP_SERVER_URL || "").trim();
const defaultUrl = serviceUrl(rawUrl);
if (rawUrl && !defaultUrl) throw new Error("APP_SERVER_URL 必须是无凭据、查询或片段的 HTTP(S) 服务地址");

/** @type {import('@capacitor/cli').CapacitorConfig} */
const config = {
  appId: "com.personalledger.app",
  appName: "Personal Ledger",
  webDir: "www",
  backgroundColor: "#f5f6f8",
  // 服务地址只预填连接表单。绝不将用户提供的页面加载到 Capacitor WebView。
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
