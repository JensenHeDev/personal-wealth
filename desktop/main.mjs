import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, shell } from "electron";
import { attachConnection, attachLedger, webUrl } from "./native.mjs";
import { listenOnLoopback } from "./loopback.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}
if (process.platform === "win32") app.setAppUserModelId("com.personalledger.desktop");

let mainWindow = null;
let connectWindow = null;
let localServer = null;
let localPort = null;
let autoSnapshotTimer = null;
let dispatchMenu;
let localReady;
let targetVersion = 0;

function getConfigPath() {
  return path.join(app.getPath("userData"), "desktop-config.json");
}

function loadConfig() {
  const cfgPath = getConfigPath();
  let cfg = {
    mode: "local",
    cloudUrl: "https://personal-wealth-liart.vercel.app",
    sessionSecret: "",
  };
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      cfg = { ...cfg, ...parsed };
    }
  } catch {
    // ignore corrupt config and regenerate defaults
  }
  if (!cfg.sessionSecret || cfg.sessionSecret.length < 32) {
    cfg.sessionSecret = crypto.randomBytes(32).toString("hex");
    saveConfig(cfg);
  }
  return cfg;
}

function saveConfig(cfg) {
  const cfgPath = getConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf8");
}

function getBackendDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "server");
  }
  return path.resolve(__dirname, "../server");
}

async function ensureLocalServer(cfg) {
  if (localServer && localPort) {
    return `http://127.0.0.1:${localPort}`;
  }

  const dataDir = path.join(app.getPath("userData"), "data");
  fs.mkdirSync(dataDir, { recursive: true });

  process.env.DATABASE_PATH = path.join(dataDir, "wealth.db");
  process.env.SESSION_SECRET = cfg.sessionSecret;
  process.env.ALLOW_REGISTRATION = "true";

  const backendDir = getBackendDir();
  const dbMod = await import(pathToFileURL(path.join(backendDir, "db.mjs")).href);
  const indexMod = await import(pathToFileURL(path.join(backendDir, "index.mjs")).href);
  const routesMod = await import(pathToFileURL(path.join(backendDir, "routes.mjs")).href);
  const moneyMod = await import(pathToFileURL(path.join(backendDir, "money.mjs")).href);

  await dbMod.getDb();
  const server = indexMod.createAppServer();

  localPort = await listenOnLoopback(server);
  localServer = server;

  // 本地离线模式：每晚北京时间 23:50 自动兜底生成当日快照
  let lastAutoDate = "";
  autoSnapshotTimer = setInterval(async () => {
    try {
      const nowStr = moneyMod.getNowTimestampString();
      const datePart = nowStr.slice(0, 10);
      const hhmm = nowStr.slice(11, 16);
      if (hhmm === "23:50" && lastAutoDate !== datePart) {
        lastAutoDate = datePart;
        await routesMod.runAutoDailySnapshots(datePart);
      }
    } catch (err) {
      console.error("自动快照任务异常:", err);
    }
  }, 30 * 1000);
  autoSnapshotTimer.unref();

  return `http://127.0.0.1:${localPort}`;
}

async function loadTargetIntoMainWindow(cfg) {
  const version = ++targetVersion;
  const local = cfg.mode !== "cloud";
  let target;
  if (local) {
    localReady ??= ensureLocalServer(cfg).finally(() => { localReady = null; });
    target = await localReady;
  } else {
    target = webUrl(cfg.cloudUrl)?.href;
  }
  if (version !== targetVersion) return;
  if (!target) {
    openConnectModal();
    return;
  }
  // 分区和预加载脚本在窗口创建时固定。即使配置的云端地址碰巧也是回环地址，也不授予本机能力。
  const text = desktopText(cfg);
  const win = createLedgerWindow(target, local);
  win.setTitle(local ? text("Personal Ledger · 本地离线模式", "Personal Ledger · Local") :
    text("Personal Ledger · 云端同步", "Personal Ledger · Cloud") + ` (${new URL(target).host})`);
  try {
    await win.loadURL(target);
  } catch {
    if (win.isDestroyed() || version !== targetVersion) return;
    win.show();
    dialog.showMessageBox(win, {
      type: "warning",
      title: text("无法连接账本", "Cannot reach the ledger"),
      message: text("未能打开账本页面。", "The ledger page could not be opened."),
      detail: text("你可以在菜单「连接模式」中检查网址或切换回本地离线模式。", "Check the address or choose local mode in the Connection menu."),
    });
  }
}

function getWindowBackgroundColor() {
  return nativeTheme.shouldUseDarkColors ? "#0b0f17" : "#f5f6f8";
}

nativeTheme.on("updated", () => {
  for (const win of [mainWindow, connectWindow]) {
    if (win && !win.isDestroyed()) win.setBackgroundColor(getWindowBackgroundColor());
  }
});

function sendMenuAction(action, payload = "") {
  if (!mainWindow || mainWindow.isDestroyed() || connectWindow) return;
  dispatchMenu(action, payload);
}

function openConnectModal() {
  if (connectWindow && !connectWindow.isDestroyed()) {
    connectWindow.focus();
    return;
  }
  const file = path.join(__dirname, "connect.html");
  const fileUrl = pathToFileURL(file).href;
  connectWindow = new BrowserWindow({
    useContentSize: true,
    width: 484,
    height: 464,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow || undefined,
    modal: Boolean(mainWindow),
    title: desktopText(loadConfig())("连接模式设置 · Personal Ledger", "Connection settings · Personal Ledger"),
    icon: path.join(__dirname, "assets", "icon.ico"),
    autoHideMenuBar: true,
    backgroundColor: getWindowBackgroundColor(),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: ["--ledger-connect=" + fileUrl],
      partition: "ledger-connect",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  attachConnection(connectWindow, fileUrl, {
    "desktop:get-config": () => {
      const cfg = loadConfig();
      return { mode: cfg.mode, cloudUrl: cfg.cloudUrl, locale: desktopText(cfg)("zh-CN", "en") };
    },
    "desktop:save-config": saveConnection,
    "desktop:close-connect": () => connectWindow.close(),
  });
  connectWindow.loadFile(file);
  connectWindow.on("closed", () => {
    connectWindow = null;
  });
}

function desktopText(cfg) {
  const english = cfg.language === "en" ||
    (cfg.language !== "zh-CN" && !/^zh(?:-|$)/i.test(app.getLocale()));
  return (zh, en) => english ? en : zh;
}

function buildMenu(cfg) {
  const text = desktopText(cfg);
  const isCloud = cfg.mode === "cloud" && Boolean(cfg.cloudUrl);
  const template = [
    {
      label: text("连接模式", "Connection"),
      submenu: [
        {
          label: text("本地离线模式（本机 SQLite）", "Local mode (SQLite)"),
          type: "radio",
          checked: !isCloud,
          click: async () => {
            const next = { ...loadConfig(), mode: "local" };
            saveConfig(next);
            buildMenu(next);
            await loadTargetIntoMainWindow(next);
          },
        },
        {
          label: isCloud ? text("云端同步模式", "Cloud mode") + ` (${cfg.cloudUrl})` : text("云端同步模式（未配置网址）", "Cloud mode (no URL)"),
          type: "radio",
          checked: isCloud,
          click: async () => {
            const latest = loadConfig();
            if (!latest.cloudUrl) {
              openConnectModal();
              return;
            }
            const next = { ...latest, mode: "cloud" };
            saveConfig(next);
            buildMenu(next);
            await loadTargetIntoMainWindow(next);
          },
        },
        { type: "separator" },
        {
          label: text("配置云端网址 / 切换模式…", "Service address and mode…"),
          accelerator: "CmdOrCtrl+,",
          click: () => openConnectModal(),
        },
        {
          label: text("打开本地数据目录（备份 wealth.db）", "Open data folder (back up wealth.db)"),
          click: () => {
            const dataDir = path.join(app.getPath("userData"), "data");
            fs.mkdirSync(dataDir, { recursive: true });
            shell.openPath(dataDir);
          },
        },
        { type: "separator" },
        { label: text("退出", "Quit"), role: "quit" },
      ],
    },
    {
      label: text("账本", "Ledger"),
      submenu: [
        { label: text("总览与快照", "Overview and snapshots"), accelerator: "CmdOrCtrl+1", click: () => sendMenuAction("tab", "overview") },
        { label: text("资金与负债", "Accounts"), accelerator: "CmdOrCtrl+2", click: () => sendMenuAction("tab", "accounts") },
        { label: text("每日消费", "Transactions"), accelerator: "CmdOrCtrl+3", click: () => sendMenuAction("tab", "expenses") },
        { label: text("薅羊毛", "Rewards"), accelerator: "CmdOrCtrl+4", click: () => sendMenuAction("tab", "wool") },
        { label: text("囤货估值", "Inventory"), accelerator: "CmdOrCtrl+5", click: () => sendMenuAction("tab", "stockpile") },
        { type: "separator" },
        { label: text("快速盘点…", "Check balances…"), accelerator: "CmdOrCtrl+K", click: () => sendMenuAction("quick-checkin") },
        { label: text("记录 / 更新今日快照", "Save or update today’s snapshot"), accelerator: "CmdOrCtrl+S", click: () => sendMenuAction("save-snapshot") },
        { label: text("切换防窥隐藏金额", "Show or hide amounts"), accelerator: "CmdOrCtrl+Shift+M", click: () => sendMenuAction("toggle-mask") },
        { type: "separator" },
        { label: text("偏好设置与备份…", "Preferences and backups…"), click: () => sendMenuAction("open-settings") },
      ],
    },
    {
      label: text("编辑", "Edit"),
      submenu: [
        { label: text("撤销", "Undo"), role: "undo" },
        { label: text("重做", "Redo"), role: "redo" },
        { type: "separator" },
        { label: text("剪切", "Cut"), role: "cut" },
        { label: text("复制", "Copy"), role: "copy" },
        { label: text("粘贴", "Paste"), role: "paste" },
        { label: text("全选", "Select all"), role: "selectAll" },
      ],
    },
    {
      label: text("视图", "View"),
      submenu: [
        { label: text("重新加载", "Reload"), role: "reload" },
        { label: text("强制刷新", "Force reload"), role: "forceReload" },
        { type: "separator" },
        { label: text("实际大小", "Actual size"), role: "resetZoom" },
        { label: text("放大", "Zoom in"), role: "zoomIn" },
        { label: text("缩小", "Zoom out"), role: "zoomOut" },
        { type: "separator" },
        { label: text("开发者工具", "Developer tools"), role: "toggleDevTools" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createLedgerWindow(url, local) {
  const previous = mainWindow;
  const maximized = previous?.isMaximized();
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    ...previous?.getNormalBounds(),
    minWidth: 960,
    minHeight: 640,
    title: "Personal Ledger",
    icon: path.join(__dirname, "assets", "icon.ico"),
    backgroundColor: getWindowBackgroundColor(),
    show: false,
    webPreferences: {
      ...(local && {
        partition: "persist:ledger-local",
        preload: path.join(__dirname, "preload.cjs"),
        additionalArguments: [
          "--ledger-origin=" + url,
          "--ledger-reminders=" + Number(Notification.isSupported()),
        ],
      }),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const win = mainWindow;
  dispatchMenu = attachLedger(win, {
    url, local, dialog, Notification,
    language: {
      read: () => loadConfig().language,
      text: (zh, en) => desktopText(loadConfig())(zh, en),
      write(language) {
        const next = { ...loadConfig(), language };
        saveConfig(next);
        buildMenu(next);
      },
    },
  });
  win.once("ready-to-show", () => {
    if (maximized) win.maximize();
    win.show();
  });
  previous?.destroy();
  return win;
}

async function saveConnection(payload) {
  const mode = payload?.mode;
  const input = typeof payload?.cloudUrl === "string" ? payload.cloudUrl.trim().replace(/\/+$/, "") : "";
  const cloudUrl = webUrl(input) ? input : "";
  if (!["local", "cloud"].includes(mode) || (mode === "cloud" && !cloudUrl)) {
    return { ok: false, error: desktopText(loadConfig())("请输入有效的 http(s) 网址", "Enter a valid HTTP or HTTPS address.") };
  }
  const next = { ...loadConfig(), mode, cloudUrl };
  saveConfig(next);
  buildMenu(next);
  const modal = connectWindow;
  if (mainWindow) modal.close();
  await loadTargetIntoMainWindow(next);
  if (!modal.isDestroyed()) modal.close();
  return { ok: true };
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  const cfg = loadConfig();
  buildMenu(cfg);
  return loadTargetIntoMainWindow(cfg);
});

app.on("window-all-closed", () => {
  if (autoSnapshotTimer) clearInterval(autoSnapshotTimer);
  if (localServer) {
    try {
      localServer.close();
    } catch {}
  }
  app.quit();
});
