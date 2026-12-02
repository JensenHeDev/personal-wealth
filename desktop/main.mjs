import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let connectWindow = null;
let localServer = null;
let localPort = null;
let autoSnapshotTimer = null;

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

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  localServer = server;
  localPort = typeof addr === "object" && addr ? addr.port : 3080;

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
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (cfg.mode === "cloud" && cfg.cloudUrl) {
    mainWindow.setTitle(`Personal Ledger · 云端同步 (${new URL(cfg.cloudUrl).host})`);
    try {
      await mainWindow.loadURL(cfg.cloudUrl);
    } catch (err) {
      dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: "无法连接云端服务",
        message: `连接 ${cfg.cloudUrl} 失败：${err.message}`,
        detail: "你可以在菜单「连接模式」中检查网址或切换回本地离线模式。",
      });
    }
    return;
  }

  const localUrl = await ensureLocalServer(cfg);
  mainWindow.setTitle("Personal Ledger · 本地离线模式");
  await mainWindow.loadURL(localUrl);
}

function openConnectModal() {
  if (connectWindow && !connectWindow.isDestroyed()) {
    connectWindow.focus();
    return;
  }
  connectWindow = new BrowserWindow({
    width: 470,
    height: 365,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow || undefined,
    modal: Boolean(mainWindow),
    title: "连接模式设置 · Personal Ledger",
    icon: path.join(__dirname, "assets", "icon.ico"),
    autoHideMenuBar: true,
    backgroundColor: "#0b1320",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  connectWindow.loadFile(path.join(__dirname, "connect.html"));
  connectWindow.on("closed", () => {
    connectWindow = null;
  });
}

function buildMenu(cfg) {
  const isCloud = cfg.mode === "cloud" && Boolean(cfg.cloudUrl);
  const template = [
    {
      label: "连接模式",
      submenu: [
        {
          label: "本地离线模式（本机 SQLite）",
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
          label: isCloud ? `云端同步模式 (${cfg.cloudUrl})` : "云端同步模式（未配置网址）",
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
          label: "配置云端网址 / 切换模式…",
          accelerator: "CmdOrCtrl+,",
          click: () => openConnectModal(),
        },
        {
          label: "打开本地数据目录（备份 wealth.db）",
          click: () => {
            const dataDir = path.join(app.getPath("userData"), "data");
            fs.mkdirSync(dataDir, { recursive: true });
            shell.openPath(dataDir);
          },
        },
        { type: "separator" },
        { label: "退出", role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { label: "撤销", role: "undo" },
        { label: "重做", role: "redo" },
        { type: "separator" },
        { label: "剪切", role: "cut" },
        { label: "复制", role: "copy" },
        { label: "粘贴", role: "paste" },
        { label: "全选", role: "selectAll" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { label: "重新加载", role: "reload" },
        { label: "强制刷新", role: "forceReload" },
        { type: "separator" },
        { label: "实际大小", role: "resetZoom" },
        { label: "放大", role: "zoomIn" },
        { label: "缩小", role: "zoomOut" },
        { type: "separator" },
        { label: "开发者工具", role: "toggleDevTools" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow() {
  const cfg = loadConfig();

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: "Personal Ledger · 个人资产仪表盘",
    icon: path.join(__dirname, "assets", "icon.ico"),
    backgroundColor: "#0d1b2a",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  buildMenu(cfg);
  await loadTargetIntoMainWindow(cfg);
}

ipcMain.handle("desktop:get-config", () => {
  const cfg = loadConfig();
  return { mode: cfg.mode, cloudUrl: cfg.cloudUrl };
});

ipcMain.handle("desktop:save-config", async (_event, payload) => {
  const mode = payload?.mode === "cloud" ? "cloud" : "local";
  const cloudUrl = String(payload?.cloudUrl || "").trim().replace(/\/+$/, "");
  if (mode === "cloud" && !/^https?:\/\/.+/i.test(cloudUrl)) {
    return { ok: false, error: "请输入有效的 http(s) 网址" };
  }
  const next = { ...loadConfig(), mode, cloudUrl };
  saveConfig(next);
  buildMenu(next);
  if (connectWindow && !connectWindow.isDestroyed()) {
    connectWindow.close();
  }
  await loadTargetIntoMainWindow(next);
  return { ok: true };
});

ipcMain.handle("desktop:close-connect", () => {
  if (connectWindow && !connectWindow.isDestroyed()) {
    connectWindow.close();
  }
});

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(createMainWindow);

app.on("window-all-closed", () => {
  if (autoSnapshotTimer) clearInterval(autoSnapshotTimer);
  if (localServer) {
    try {
      localServer.close();
    } catch {}
  }
  app.quit();
});
