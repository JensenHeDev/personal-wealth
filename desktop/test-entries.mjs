import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { Menu, nativeTheme } from "electron";
import { attachConnection, attachLedger, webUrl } from "./native.mjs";

// 只取切换、窗口与菜单函数。连接配置、本地服务和所有窗口均为替身，不导入桌面入口。
export async function checkDesktopShell(origin) {
  const source = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const start = source.indexOf("async function loadTargetIntoMainWindow(");
  const end = source.indexOf('app.on("second-instance"');
  assert.ok(start >= 0 && end > start, "找不到桌面窗口与菜单声明");
  const windows = [];
  const actions = [];
  const events = [];
  let config = { mode: "local", cloudUrl: "" };
  let menu, updateColors;
  const theme = {
    shouldUseDarkColors: false,
    on(name, fn) {
      assert.equal(name, "updated");
      updateColors = fn;
    },
  };
  class WindowStub extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      windows.push(this);
    }
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      isDestroyed: () => false,
      getURL: () => origin + "/",
      ipc: { handle() {} },
      session: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} },
      send: (...args) => events.push(args),
      executeJavaScript: async (script) => runInNewContext(script, {
        window: { __pwMenuAction: (...args) => actions.push(args) },
      }),
    });
    getNormalBounds() { return {}; }
    isMaximized() { return false; }
    destroy() { this.destroyed = true; this.webContents.emit("destroyed"); }
    isDestroyed() { return this.destroyed === true; }
    close() { this.destroy(); this.emit("closed"); }
    setTitle() {}
    loadURL(url) { this.target = url; }
    setBackgroundColor(color) { this.background = color; }
    loadFile() {}
  }
  const { startLocal, saveConnection } = runInNewContext(source.slice(start, end) +
    "\nbuildMenu(loadConfig()); ({ startLocal: () => loadTargetIntoMainWindow(loadConfig()), saveConnection })", {
    app: { getLocale: () => "zh-CN" },
    BrowserWindow: WindowStub, nativeTheme: theme, __dirname: fileURLToPath(new URL(".", import.meta.url)), path: { join },
    pathToFileURL, attachConnection, attachLedger, dialog: {}, Notification: { isSupported: () => true }, URL, webUrl,
    Menu: { buildFromTemplate: (template) => Menu.buildFromTemplate(template), setApplicationMenu: (m) => { menu = m; } },
    loadConfig: () => config, saveConfig: (next) => { config = next; }, ensureLocalServer: async () => origin,
    mainWindow: null, connectWindow: null, dispatchMenu: null, targetVersion: 0, localReady: null,
  });
  await startLocal();
  assert.equal(windows[0].target, origin);
  const initialMenu = menu;
  const items = menu.items.flatMap((group) => group.submenu.items);
  function activate(key) {
    const matches = items.filter((item) => item.accelerator === "CmdOrCtrl+" + key);
    assert.equal(matches.length, 1, "菜单快捷键缺失或冲突 " + key);
    matches[0].click();
  }
  for (const key of ["1", "2", "3", "4", "5", "K", "S", "Shift+M"]) activate(key);
  assert.deepEqual(actions, [
    ...["overview", "accounts", "expenses", "wool", "stockpile"].map((tab) => ["tab", tab]),
    ["quick-checkin", ""], ["save-snapshot", ""], ["toggle-mask", ""],
  ]);
  items.find((item) => item.label === "偏好设置与备份…").click();
  assert.deepEqual(events, actions.map((args) => ["ledger:action", ...args]));
  assert.deepEqual(actions.pop(), ["open-settings", ""]);
  activate(",");
  activate("S");
  assert.equal(actions.length, 8, "连接窗口未阻止账本快捷键");
  assert.equal(events.length, 9, "连接窗口未阻止原生事件");
  assert.equal(windows.length, 2);
  const main = windows[0].options;
  const connect = windows[1].options;
  assert.deepEqual([main.width, main.height, main.minWidth, main.minHeight], [1380, 880, 960, 640]);
  assert.ok(connect.useContentSize && !connect.resizable && connect.modal && connect.parent === windows[0]);
  assert.ok(windows.every((win) => win.options.backgroundColor === "#f5f6f8"));
  for (const dark of [true, false]) {
    theme.shouldUseDarkColors = dark;
    updateColors();
    assert.ok(windows.every((win) => win.background === (dark ? "#0b0f17" : "#f5f6f8")));
  }
  assert.equal((await saveConnection({ mode: "cloud", cloudUrl: "file:///fixture" })).ok, false);
  assert.equal(config.mode, "local");
  config.language = "en";
  assert.equal((await saveConnection({ mode: "cloud", cloudUrl: origin + "///" })).ok, true);
  assert.equal(menu.items[0].label, "Connection");
  assert.ok(menu.items[1].submenu.items.some(item => item.label === "Preferences and backups…"));
  assert.equal(config.cloudUrl, origin);
  assert.equal(windows[2].target, origin + "/");
  assert.ok(windows[0].isDestroyed() && windows[1].isDestroyed());
  const remote = windows[2].options;
  assert.ok(!remote.webPreferences.preload && !remote.webPreferences.additionalArguments);
  assert.notEqual(main.webPreferences.partition, remote.webPreferences.partition);
  for (const options of [main, remote, connect]) {
    const prefs = options.webPreferences;
    assert.ok(prefs.contextIsolation && prefs.sandbox && !prefs.nodeIntegration);
  }
  console.log("PASS  窗口尺寸、双窗口背景、原生菜单映射、连接窗口拦截与分区");
  const { width, height, useContentSize, resizable, autoHideMenuBar } = connect;
  return { main, menu: initialMenu, remote, connect: { width, height, useContentSize, resizable, autoHideMenuBar,
    webPreferences: connect.webPreferences } };
}

function mockBridge() {
  if (location.pathname !== "/connect") return;
  const mode = new URLSearchParams(location.search).get("mode") || "local";
  window.fixture = { saved: [], closed: 0 };
  window.desktopBridge = {
    getConfig: async () => {
      if (mode === "fail") throw new Error("模拟读取失败");
      return { mode, locale: mode === "cloud" ? "en" : "zh-CN", cloudUrl: "http://127.0.0.1/ledger" };
    },
    saveConfig: async (payload) => {
      fixture.saved.push(payload);
      return fixture.reject ? { ok: false, error: "模拟保存失败" } : { ok: true };
    },
    closeWindow: () => { fixture.closed++; },
  };
}

async function checkAppearance(dark) {
  const style = (el) => getComputedStyle(el);
  const luminance = (color) => {
    const rgb = color.match(/\d+/g).map((v) => Number(v) / 255);
    return rgb.reduce((sum, value, i) => sum + [0.2126, 0.7152, 0.0722][i] *
      (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4), 0);
  };
  const contrast = (fg, bg) => {
    const a = luminance(fg), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  await until(() => style(document.body).backgroundColor === (dark ? "rgb(11, 15, 23)" : "rgb(245, 246, 248)"),
    "入口未跟随系统外观");
  const surface = style($(".card")).backgroundColor;
  check(surface === (dark ? "rgb(20, 26, 36)" : "rgb(255, 255, 255)"), "入口卡片颜色错误");
  for (const el of document.querySelectorAll("h1, p, .hint, [role=alert], label, .mode span, button, input[type=url]")) {
    const css = style(el);
    let parent = el;
    while (style(parent).backgroundColor === "rgba(0, 0, 0, 0)") parent = parent.parentElement;
    const bg = style(parent).backgroundColor;
    check(parseFloat(css.fontSize) >= 12 && contrast(css.color, bg) >= 4.5, "文字对比度或字号不足 " + el.tagName);
    if (el.matches("input")) {
      check(contrast(getComputedStyle(el, "::placeholder").color, bg) >= 4.5, "网址示例对比度不足");
    }
    if (el.matches("button, input, .mode")) {
      check(el.offsetWidth >= 44 && el.offsetHeight >= 44, "控件热区不足 " + el.tagName);
      check(contrast(css.borderTopColor, surface) >= 3, "控件边界对比度不足 " + el.tagName);
    }
  }
  check(document.documentElement.scrollWidth <= innerWidth, "入口横向溢出");
}

function checkSafeArea(insets, scale) {
  const [top, right, bottom, left] = insets;
  const root = document.documentElement;
  root.style.fontSize = scale + "%";
  for (const [i, side] of ["top", "right", "bottom", "left"].entries()) {
    root.style.setProperty("--fixture-" + side, insets[i] + "px");
  }
  window.scrollTo(0, 0);
  const padding = getComputedStyle(document.body);
  check(parseFloat(padding.paddingTop) === top + 24 && parseFloat(padding.paddingRight) === right + 18 &&
    parseFloat(padding.paddingBottom) === bottom + 24 && parseFloat(padding.paddingLeft) === left + 18,
    "移动入口四边安全区不匹配 " + innerWidth);
  const card = $(".card").getBoundingClientRect();
  check(card.left >= left + 18 && card.right <= innerWidth - right - 18, "入口未避开横屏安全区");
  check(card.top >= top + 24 && root.scrollHeight - card.bottom >= bottom + 23, "入口未避开上下安全区");
  check(root.scrollWidth <= innerWidth && $(".card").scrollWidth <= $(".card").clientWidth,
    "移动入口横向溢出 " + innerWidth);
  for (const el of [$("#server-url"), $("#btn-go")]) {
    el.scrollIntoView({ block: "center" });
    const rect = el.getBoundingClientRect();
    check(rect.top >= top && rect.bottom <= innerHeight - bottom && rect.height >= 48, "移动控件被系统栏遮挡");
    check(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === el, "控件无法点按");
  }
}

export async function checkEntryPages(win, runInPage, pressKey, setViewport) {
  const { session, debugger: driver } = win.webContents;
  const origin = "http://127.0.0.1";
  const pages = new Map([
    ["/connect", readFileSync(new URL("./connect.html", import.meta.url), "utf8")],
    ["/mobile", readFileSync(new URL("../mobile/www/index.html", import.meta.url), "utf8")],
    ["/ledger", "<title>模拟账本</title>"],
    ...["service.js", "android.js", "connect.js"].map((name) => [
      "/" + name, readFileSync(new URL("../mobile/www/" + name, import.meta.url), "utf8"),
    ]),
  ]);
  session.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !url.startsWith(origin + "/") }));
  session.protocol.handle("http", (request) => {
    const path = new URL(request.url).pathname;
    const body = pages.get(path);
    const type = path.endsWith(".js") ? "text/javascript" : "text/html";
    return new Response(body, { status: body ? 200 : 404, headers: { "Content-Type": type + "; charset=utf-8" } });
  });
  // 在第一个渲染进程就绪后再启用键盘模拟。
  await win.loadURL(origin + "/ledger");
  driver.attach();
  await driver.sendCommand("Page.enable");
  await driver.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  await driver.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: "(" + mockBridge + ")()" });
  await win.loadURL(origin + "/connect");
  await runInPage(async () => {
    check(window.desktopBridge && $("#btn-local"), "模拟桥接或连接页未载入");
    await until(() => document.activeElement === $("#btn-local"), "本地模式未获得焦点");
    check($("#btn-local").checked && $("#cloud-url").disabled, "本地模式状态错误");
    check(document.documentElement.scrollHeight <= innerHeight, "连接窗口高度不足 " + document.documentElement.scrollHeight + "/" + innerHeight);
  });
  await runInPage(checkAppearance, false);
  const checkHover = async (dark) => {
    const point = await win.webContents.executeJavaScript(`(() => {
      const rect = document.querySelector("#btn-save").getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await driver.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await runInPage(async () => {
      await until(() => $("#btn-save").matches(":hover"), "保存按钮悬停未生效");
    });
    await runInPage(checkAppearance, dark);
    await driver.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  };
  await checkHover(false);
  await pressKey("ArrowRight");
  await runInPage(() => {
    check($("#btn-cloud").checked && document.activeElement === $("#btn-cloud"), "方向键未选择云端模式");
    check(getComputedStyle($("#btn-cloud").closest("label")).outlineStyle !== "none", "模式选择缺少焦点环");
    check(!$("#cloud-url").disabled, "云端输入框未启用");
  });
  nativeTheme.themeSource = "dark";
  await runInPage(checkAppearance, true);
  await checkHover(true);
  await pressKey("Tab");
  await runInPage(() => {
    check(document.activeElement === $("#cloud-url"), "Tab 未进入网址");
    $("#cloud-url").value = "invalid";
  });
  await pressKey("Enter");
  await runInPage(() => {
    const input = $("#cloud-url");
    check(input.getAttribute("aria-invalid") === "true" && document.activeElement === input &&
      $("#err-msg").textContent && !fixture.saved.length, "无效网址未拦截或未反馈");
    check($("#btn-save").getBoundingClientRect().bottom <= innerHeight, "错误提示挤出保存按钮");
    input.value = "http://127.0.0.1/ledger///";
    input.dispatchEvent(new Event("input"));
    check(!input.hasAttribute("aria-invalid") && !$("#err-msg").textContent, "编辑未清除旧错误");
    fixture.reject = true;
  });
  await pressKey("Enter");
  await runInPage(async () => {
    await until(() => $("#err-msg").textContent === "模拟保存失败", "未展示保存失败");
    check(fixture.saved[0].mode === "cloud" && fixture.saved[0].cloudUrl === "http://127.0.0.1/ledger",
      "云端保存参数错误");
    $("#btn-cloud").focus();
  });
  await pressKey("ArrowLeft");
  await pressKey("Tab");
  await runInPage(() => {
    check($("#btn-local").checked && document.activeElement === $("#btn-cancel"), "本地模式应跳过网址输入");
    fixture.reject = false;
  });
  await pressKey("Tab");
  await pressKey("Enter");
  await pressKey("Escape");
  await runInPage(() => {
    check(fixture.saved.length === 2 && fixture.saved[1].mode === "local" &&
      fixture.saved[1].cloudUrl === "http://127.0.0.1/ledger", "切换本地丢失已填网址");
    check(fixture.closed === 1, "Escape 未取消");
  });
  await win.loadURL(origin + "/connect?mode=cloud");
  await runInPage(() => {
    check(document.documentElement.lang === "en" && $("h1").textContent === "Connection settings" &&
      !/\p{Script=Han}/u.test(document.body.innerText), "英文连接页仍有中文");
    check($("#btn-cloud").checked && !$("#cloud-url").disabled && $("#cloud-url").value, "未回显云端配置");
    document.documentElement.style.fontSize = "200%";
    check(document.documentElement.scrollWidth <= innerWidth, "连接窗口大字模式横向溢出");
    $("#btn-save").focus();
    const rect = $("#btn-save").getBoundingClientRect();
    check(rect.top >= 0 && rect.bottom <= innerHeight, "放大字号后无法聚焦保存按钮");
  });
  await win.loadURL(origin + "/connect?mode=fail");
  await runInPage(() => {
    check($("#btn-save").disabled && $("#err-msg").textContent && document.activeElement === $("#btn-cancel"),
      "配置读取失败时不应允许覆盖");
  });
  console.log("PASS  隐藏连接窗口浅深色、键盘、校验与模拟桥接", ...win.getContentSize());
  await win.loadURL(origin + "/mobile");
  await setViewport(375, 812);
  await runInPage(checkAppearance, true);
  await runInPage(checkSafeArea, [0, 0, 0, 0], 100);
  await driver.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-contrast", value: "more" }] });
  await runInPage(async () => {
    await until(() => getComputedStyle($(".hint")).color === getComputedStyle($("h1")).color,
      "移动高对比度外观未生效");
  });
  await driver.sendCommand("Emulation.setEmulatedMedia", { features: [] });
  nativeTheme.themeSource = "light";
  await runInPage(checkAppearance, false);
  await runInPage(() => {
    check($('meta[name="viewport"]').content.includes("viewport-fit=cover"), "移动入口未声明安全区");
    // Electron 35 未提供 CDP 安全区覆盖。只替换虚拟页中环境变量的来源，仍由原 CSS 计算布局。
    const sheet = $("style");
    sheet.textContent = sheet.textContent.replace(/env\(safe-area-inset-(\w+), 0px\)/g, "var(--fixture-$1, 0px)");
  });
  for (const [width, height, insets, scale] of [
    [320, 640, [28, 0, 20, 0], 100], [375, 812, [47, 0, 34, 0], 100],
    [812, 375, [0, 44, 21, 0], 100], [812, 375, [0, 0, 21, 44], 100],
    [768, 1024, [24, 0, 20, 0], 100],
    [375, 812, [47, 0, 34, 0], 200],
  ]) {
    await setViewport(width, height);
    await runInPage(checkSafeArea, insets, scale);
  }
  await runInPage(() => {
    document.documentElement.style.fontSize = "";
    $("#server-url").focus();
    $("#server-url").value = "invalid";
  });
  await pressKey("Enter");
  await runInPage(() => {
    const input = $("#server-url");
    check(input.getAttribute("aria-invalid") === "true" && $("#err").textContent && document.activeElement === input,
      "移动网址错误未反馈");
    check(!localStorage.getItem("personal_ledger_server_url"), "无效网址被存储");
    input.value = location.origin + "/ledger///";
    input.dispatchEvent(new Event("input"));
  });
  const ready = once(win.webContents, "did-finish-load");
  await pressKey("Enter");
  await ready;
  assert.equal(win.webContents.getURL(), origin + "/ledger");
  await win.loadURL(origin + "/mobile?reset=1");
  await runInPage(() => {
    check($("#server-url").value === location.origin + "/ledger", "移动重设入口未回填已保存地址");
  });
  // 让虚拟页忽略新特性，核对旧 WebView 能用的基础声明。
  nativeTheme.themeSource = "dark";
  await runInPage(checkAppearance, true);
  await runInPage(() => {
    const sheet = $("style");
    sheet.textContent = sheet.textContent.replaceAll("prefers-color-scheme", "unsupported-theme")
      .replaceAll("100dvh", "100unsupported").replaceAll("env(", "unsupported(");
    check(getComputedStyle(document.body).minHeight === innerHeight + "px", "缺少 vh 回退");
  });
  await runInPage(checkAppearance, false);
  await runInPage(checkSafeArea, [0, 0, 0, 0], 100);
  // 已保存地址时，入口脚本会在加载完成前 replace，等待整条导航结束。
  const redirected = once(win.webContents, "did-stop-loading");
  await runInPage(() => location.replace("/mobile"));
  await redirected;
  assert.equal(win.webContents.getURL(), origin + "/ledger", "移动入口未自动进入模拟账本");
  console.log("PASS  移动浅深色、高对比度、旧版样式回退、模拟安全区、200% 字号、回车提交和重设");

  // HTTPS 也只在本次内存分区提供合成响应，系统端口为替身。外部地址绝不发起网络请求。
  const local = "https://ledger.localhost/";
  session.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !url.startsWith(local) }));
  session.protocol.handle("https", (request) => {
    const path = new URL(request.url).pathname;
    const body = pages.get(path === "/" ? "/mobile" : path);
    const type = path.endsWith(".js") ? "text/javascript" : "text/html";
    return new Response(body, { status: body ? 200 : 404, headers: { "Content-Type": type + "; charset=utf-8" } });
  });
  function androidPort(savedUrl = "https://unit.invalid") {
    window.Capacitor = { getPlatform: () => "android" };
    window.requests = [];
    window.LedgerPort = {
      postMessage(raw) {
        const { id, action, url } = JSON.parse(raw);
        window.requests.push({ action, url });
        const value = action === "init" ? savedUrl : null;
        this.onmessage({ data: JSON.stringify({ id, ok: true, value }) });
      },
    };
  }
  const port = await driver.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: "(" + androidPort + ")()" });
  await win.loadURL(local);
  await setViewport(320, 640);
  await runInPage(async () => {
    await until(() => !$("#btn-go").disabled && $("#server-url").value === "https://unit.invalid",
      "Android 模拟端口没有完成预填");
    check(!window.ledgerAndroid && window.requests.length === 1, "连接页取得账本权限或自动打开地址");
    check(document.documentElement.scrollWidth <= innerWidth, "Android 连接提示横向溢出");
    $("#server-url").value = "https://unit.invalid/ledger///";
    $("#server-url").focus();
  });
  await pressKey("Enter");
  await runInPage(async () => {
    await until(() => window.requests.length === 2, "Android 回车未通过用户激活校验");
    check(window.requests[1].action === "openService" && window.requests[1].url === "https://unit.invalid/ledger",
      "Android 应用内打开请求错误");
    check(!localStorage.getItem("personal_ledger_server_url"), "连接页提前保存了未经确认的地址");
    window.LedgerPort.onmessage({data:JSON.stringify({event:"connection-error",id:2})});
    check($("#err").textContent && !$("#btn-go").disabled, "加载失败后连接入口不可用");
  });
  assert.equal(win.webContents.getURL(), local);
  // Since Android 3.0.1 the native window, not the connection page, persists
  // the service on page commit and supplies it on the next init.
  const saved = await win.webContents.executeJavaScript("window.requests[1].url");
  await driver.sendCommand("Page.removeScriptToEvaluateOnNewDocument", port);
  await driver.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
    source: "(" + androidPort + ")(" + JSON.stringify(saved) + ")",
  });
  await win.loadURL(local);
  await runInPage(() => {
    check($("#server-url").value === "https://unit.invalid/ledger" && window.requests.length === 1,
      "Android 重新进入时没有保留地址或发起了自动跳转");
  });
  console.log("PASS  Android 模拟端口、应用内连接、失败重试与原生地址回填");
  driver.detach();
}
