import { nativeTheme } from "electron";
import { cacheName, paths } from "../tests/pwa-assets.mjs";

// 复用 test-ui 的临时用户目录、内存分区及回环页面。安装邀请和 iOS 标志为模拟。
export async function checkPwaInstall(runInPage) {
  await runInPage(async (name, expected) => {
    await until(() => navigator.serviceWorker.controller, "页面未被静态 worker 接管");
    const registration = await navigator.serviceWorker.getRegistration();
    check(registration.active.scriptURL === location.origin + "/sw.js" &&
      registration.updateViaCache === "none", "注册入口或更新策略错误");
    const names = await caches.keys();
    check(names.length === 1 && names[0] === name, "当前静态版本错误");
    const cache = await caches.open(name);
    const entries = await cache.keys();
    const urls = new Set(entries.map(({ url }) => url));
    check(entries.length === expected.length && expected.every((path) => urls.has(location.origin + path)),
      "浏览器实际缓存与公开清单不一致");

    $("#btn-open-settings").click();
    const host = $("#pwa-install");
    check(host.hidden, "没有安装邀请时不应出现按钮");
    const { renderInstallOption } = await import("/js/pwa.js");
    Object.defineProperty(navigator, "standalone", { configurable: true, value: false });
    renderInstallOption();
    check(!host.hidden && host.textContent.includes("添加到主屏幕") && !host.querySelector("button"),
      "iOS 手动安装说明错误");
    Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
    renderInstallOption();
    check(host.hidden, "已独立启动时仍显示安装入口");
    delete navigator.standalone;

    let calls = 0;
    for (const outcome of ["dismissed", "error", "accepted"]) {
      const event = new Event("beforeinstallprompt", { cancelable: true });
      const before = calls;
      event.prompt = async () => {
        calls++;
        if (outcome === "error") throw new Error("模拟不支持安装");
      };
      event.userChoice = Promise.resolve({ outcome });
      window.dispatchEvent(event);
      const button = host.querySelector("button");
      check(event.defaultPrevented && calls === before && !host.hidden, "安装必须等待用户操作");
      check(button.offsetHeight >= 44 && host.scrollWidth <= host.clientWidth + 1, "安装入口触控或宽度异常");
      button.focus();
      button.click();
      button.click();
      await until(() => !host.querySelector("button"), "安装邀请未被消费");
      check(calls === before + 1, "同一安装邀请被重复使用");
      const hint = host.querySelector('[role="status"]');
      const expected = { dismissed: "已取消", error: "浏览器菜单", accepted: "系统提示" };
      check(hint.textContent.includes(expected[outcome]) && document.activeElement === hint,
        "安装反馈或焦点错误");
    }
    window.dispatchEvent(new Event("appinstalled"));
    check(host.hidden && document.activeElement === $("#modal-close"), "安装完成未收起入口或焦点丢失");
    $("#modal-close").click();
    await until(() => !$("#modal-bg"), "安装测试后设置弹窗未关闭");
  }, cacheName, paths);
  console.log("PASS  Chromium 静态缓存与注册，模拟安装、取消、失败和 iOS 主屏幕引导");
}

// 原回环服务器已关闭。访问此前没有导航过的地址，排除在线 HTML 命中。
export async function checkPwaOffline(win, origin, runInPage, setViewport) {
  for (const [path, width, height, theme] of [["/index.html", 375, 812, "light"], ["/", 812, 375, "dark"]]) {
    nativeTheme.themeSource = theme;
    await win.loadURL(origin + path);
    await setViewport(width, height);
    await runInPage(async (theme) => {
      await until(() => matchMedia("(prefers-color-scheme: " + theme + ")").matches, "离线页主题未切换");
      const retry = $('a[href="/"]');
      check($("h1")?.textContent.includes("无法连接") && retry?.offsetHeight >= 44 &&
        !$("#app") && !$("form"), "断网后应仅显示静态说明及重试入口");
      document.documentElement.style.fontSize = "200%";
      retry.focus();
      check(document.documentElement.scrollWidth <= innerWidth + 1 && document.activeElement === retry,
        "离线页大字号溢出或重试不可聚焦");
      const style = await fetch("/styles.css", { cache: "reload" });
      check(style.headers.get("Content-Type") === "text/css" && (await style.text()).includes(".boot-screen"),
        "样式表未从当前静态缓存回退");
      for (const url of ["/api/dashboard", "/styles.css?preview", "/uploads/demo.png"]) {
        const reachable = await fetch(url, { cache: "reload" }).then(() => true, () => false);
        check(!reachable, "非白名单请求不应得到离线内容");
      }
    }, theme);
  }
  console.log("PASS  回环服务关闭后首页、样式离线回退，接口、查询与上传路径仍不可用");
}
