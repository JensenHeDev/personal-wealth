const rawUrl = (process.env.APP_SERVER_URL || "").trim().replace(/\/+$/, "");

/** @type {import('@capacitor/cli').CapacitorConfig} */
const config = {
  appId: "com.personalledger.app",
  appName: "Personal Ledger",
  webDir: "www",
  backgroundColor: "#0d1b2a",
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  ...(rawUrl
    ? {
        server: {
          url: rawUrl,
          cleartext: rawUrl.startsWith("http://"),
        },
      }
    : {}),
};

module.exports = config;
