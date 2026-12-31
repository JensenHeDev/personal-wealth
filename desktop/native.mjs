import { chooseBackup } from "./backup.mjs";

const denied = { ok: false, code: "PERMISSION_DENIED" };
const failed = { ok: false, code: "FAILED" };

export function webUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\/[^/\\\s]/i.test(value) || /[\\\s]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

function trustedFrame(contents, event, accepts) {
  const frame = event.senderFrame;
  return !contents.isDestroyed() && event.sender === contents && frame && !frame.detached &&
    frame === contents.mainFrame && accepts(frame.url) && accepts(contents.getURL());
}

function restrictWindow(contents, accepts) {
  // loadURL/loadFile 由主进程选定。页面不能打开系统协议、弹窗、子框架或跳往其他来源。
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const restrict = (event) => {
    if (!event.isMainFrame || !accepts(event.url)) event.preventDefault();
  };
  contents.on("will-frame-navigate", restrict);
  contents.on("will-redirect", restrict);
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
}

export function attachConnection(win, fileUrl, handlers) {
  const contents = win.webContents;
  const accepts = (url) => url === fileUrl;
  restrictWindow(contents, accepts);
  for (const [channel, handler] of Object.entries(handlers)) {
    contents.ipc.handle(channel, (event, payload) => {
      if (!trustedFrame(contents, event, accepts)) throw new Error("PERMISSION_DENIED");
      return handler(payload);
    });
  }
}

function reminders(win, dialog, Notification, send, text) {
  let permission;
  let dismiss;
  let lastShown = 0;
  function reset() {
    permission = undefined;
    lastShown = 0;
    dismiss?.();
  }
  async function show(current) {
    if (!Notification.isSupported()) return { ok: false, code: "UNSUPPORTED" };
    if (permission === undefined) {
      const { response } = await dialog.showMessageBox(win, {
        type: "question", title: text("个人账本", "Personal Ledger"), message: text("允许当前本地页面显示记账提醒？", "Allow this local ledger to show reminders?"),
        detail: text("提醒不含金额和账户信息。刷新或切换连接后需重新允许。",
          "Reminders omit balances and account details. You’ll be asked again after reloading or switching connections."),
        buttons: [text("允许", "Allow"), text("不允许", "Don’t allow")], defaultId: 1, cancelId: 1,
      });
      if (!current()) return denied;
      permission = response === 0;
    }
    if (!permission) return denied;
    if (Date.now() - lastShown < 30000) return { ok: false, code: "BUSY" };
    dismiss?.();
    const notice = new Notification({ title: text("个人账本", "Personal Ledger"), body: text("记得打开账本，完成今日记录。", "Open your ledger to finish today’s entries."), silent: true });
    return new Promise((resolve) => {
      const timer = setTimeout(() => close(), 5000);
      function finish(result) {
        clearTimeout(timer);
        resolve(result);
      }
      function close() {
        finish(failed);
        notice.removeAllListeners();
        dismiss = undefined;
        notice.close();
      }
      dismiss = close;
      notice.once("show", () => {
        lastShown = Date.now();
        finish({ ok: true, value: null });
      });
      notice.once("failed", close);
      notice.once("click", () => {
        if (!current()) return;
        if (win.isMinimized()) win.restore();
        win.focus();
        send("reminder-click", "");
      });
      try { notice.show(); } catch { close(); }
    });
  }
  return { show, reset };
}

export function attachLedger(win, { url, local, dialog, Notification, language }) {
  const contents = win.webContents;
  const origin = new URL(url).origin;
  if (local && (origin !== url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))) {
    throw new Error("本地账本需要本机回环服务");
  }
  const sameOrigin = (href) => webUrl(href)?.origin === origin;
  restrictWindow(contents, sameOrigin);
  const home = (href) => href === origin + "/" || href === origin + "/index.html";
  function send(action, payload) {
    if (local && !contents.isDestroyed() && home(contents.getURL())) {
      contents.send("ledger:action", action, payload);
    }
  }
  // 两种模式都保留旧菜单。新订阅只在本地收到通知，不替页面执行或重放业务操作。
  function menu(action, payload) {
    if (contents.isDestroyed() || !sameOrigin(contents.getURL())) return;
    const script = "window.__pwMenuAction && window.__pwMenuAction(" +
      JSON.stringify(action) + ", " + JSON.stringify(payload) + ");";
    contents.executeJavaScript(script).catch(() => {});
    send(action, payload);
  }
  if (!local) return menu;

  // A preference is the only value exchanged here. Remote pages, frames and
  // navigations away from the fixed local home have no access to this handler.
  if (language) contents.ipc.handle("ledger:language", (event, value) => {
    if (!trustedFrame(contents, event, home)) return;
    if (value === undefined) return language.read();
    if (["system", "en", "zh-CN"].includes(value)) language.write(value);
  });
  const text = language?.text ?? (zh => zh);
  const reminder = reminders(win, dialog, Notification, send, text);
  let generation = 0;
  let busy = false;
  function revoke() {
    generation++;
    reminder.reset();
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame) revoke();
  });
  contents.once("destroyed", revoke);
  contents.ipc.handle("ledger:invoke", async (event, action, payload) => {
    const start = generation;
    const current = () => start === generation && trustedFrame(contents, event, home);
    if (!current()) return denied;
    if (!["showReminder", "openBackup", "saveBackup"].includes(action)) return { ok: false, code: "UNSUPPORTED" };
    if (action !== "saveBackup" && payload !== undefined) return { ok: false, code: "INVALID_PAYLOAD" };
    if (busy) return { ok: false, code: "BUSY" };
    busy = true;
    try {
      const result = action === "showReminder"
        ? await reminder.show(current)
        : await chooseBackup(win, dialog, action, payload, current, text);
      return current() ? result : denied;
    } catch (error) {
      if (["EACCES", "EPERM"].includes(error?.code)) return denied;
      if (error?.code === "EEXIST") return { ok: false, code: "FILE_EXISTS" };
      if (error?.code === "ERR_ENCODING_INVALID_ENCODED_DATA") return { ok: false, code: "INVALID_FILE" };
      return failed;
    } finally {
      busy = false;
    }
  });
  return menu;
}
