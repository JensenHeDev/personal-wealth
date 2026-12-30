import assert from "node:assert/strict";

// Exercise the browser's actual touch -> pointer -> click path, including the
// possibility of a renderer replacing the target between touchstart and end.
export async function checkPhoneTaps(win, runInPage) {
  const page = win.webContents;
  const driver = page.debugger;
  driver.attach();
  try {
    await driver.sendCommand("Emulation.setFocusEmulationEnabled", {enabled:true});
    await driver.sendCommand("Emulation.setTouchEmulationEnabled", {enabled:true});
    await driver.sendCommand("Emulation.setEmulatedMedia", {features:[
      {name:"prefers-reduced-motion", value:"no-preference"},
    ]});
    await runInPage(() => {
      const bar = $(".phone-tabs");
      const stats = window.phoneTest = {bar,downs:0,clicks:0,frames:[],initialHistory:history.length};
      const events = new AbortController();
      let start;
      for (const type of ["pointerdown","click"]) {
        bar.addEventListener(type, event => {
          if (!event.isTrusted || event.pointerType !== "touch") return;
          if (type === "pointerdown") {
            stats.downs++;
            start = performance.now();
          } else {
            stats.clicks++;
            const down = start;
            requestAnimationFrame(() => stats.frames.push(performance.now()-down));
          }
        }, {signal:events.signal});
      }
      const original = window.fetch;
      stats.restore = () => {
        window.fetch = original;
        events.abort();
      };
      window.fetch = async (url, options) => {
        if (url.startsWith("/api/dashboard?")) {
          await new Promise(resolve => setTimeout(resolve, 350));
        }
        return original(url, options);
      };
    });
    const points = await page.executeJavaScript(`Array.from(document.querySelectorAll(".phone-tabs button"), b => {
      const box = b.getBoundingClientRect();
      return {x:box.x + box.width/2, y:box.y + box.height/2};
    })`);
    const touch = async (type, touchPoints) => {
      let timer;
      try {
        await Promise.race([
          driver.sendCommand("Input.dispatchTouchEvent", {type, touchPoints}),
          new Promise((_,reject) => { timer = setTimeout(() => reject(Error(type + " 未收到浏览器响应")), 2500); }),
        ]);
      } finally { clearTimeout(timer); }
    };
    const order = ["accounts", "expenses", "bills", "overview"];
    for (let i=0; i<50; i++) {
      await touch("touchStart", [points[(i+1)%4]]);
      await touch("touchEnd", []);
      await runInPage(key => {
        const btn = $(".phone-tabs [aria-current=page]");
        check(btn?.dataset.tab === key && btn.title === $(".workspace-title h1").textContent,
          "触摸后未及时切换 " + key);
        check(!$("#app").inert && window.phoneTest.bar.isConnected, "触摸目标被替换或仍被锁定");
      }, order[i%4]);
    }
    await runInPage(async () => {
      await until(() => $("#tab-content").dataset.view === "expenses" &&
        !$("#app").hasAttribute("aria-busy"), "连续触摸后未落在收支");
      const stats = window.phoneTest;
      check(stats.downs === 50 && stats.clicks === 50 && stats.frames.length === 50, "触摸事件丢失");
      check(history.length <= stats.initialHistory + 1, "连续切页污染返回栈");
      stats.restore();
    });
    const times = await page.executeJavaScript("window.phoneTest.frames");
    times.sort((a,b) => a-b);
    console.log("PASS  50 次触摸，按下至下一帧 p95 / 最大值 (ms)", Math.ceil(times[47]), Math.ceil(times[49]));
    assert.ok(times[47] < 100, "触摸反馈 p95 超过 100 毫秒");
    await runInPage(checkReadRaces);
    console.log("PASS  写入期间切页、乱序返回、弹窗清理、超时与账本归属");
  } finally {
    await page.executeJavaScript("window.phoneTest?.restore(); delete window.phoneTest");
    driver.detach();
  }
}

async function checkReadRaces() {
  const {appActions} = await import("/js/state.js");
  const {bindModalDismiss, closeModal} = await import("/js/ui.js");
  const original = window.fetch;
  const originalTimer = window.setTimeout;
  let saved, stale, writes = 0, writeSignal;
  try {
    // Keep the transport alive after abort and let a stale 401 arrive last.
    window.fetch = (url, options) => {
      if (url === "/api/snapshots" && options.method === "POST") {
        writes++;
        writeSignal = options.signal;
        return new Promise(resolve => { saved = () => resolve(Response.json({})); });
      }
      if (url.startsWith("/api/dashboard?scope=accounts")) {
        return new Promise(resolve => { stale = () => resolve(Response.json({}, {status:401})); });
      }
      return original(url, options);
    };
    const snapshot = $("#btn-save-snapshot");
    snapshot.click();
    const first = appActions.navigate("accounts");
    appActions.navigate("bills");
    $("#more-pages").click();
    saved();
    await until(() => !snapshot.disabled && $("#tab-content").dataset.view === "bills", "写后刷新覆盖切页");
    stale();
    check(!await first && writes === 1 && !writeSignal?.aborted && $("#modal-bg") && $("#app").inert,
      "切页取消了保存、丢失弹窗或接受了过期响应");
    bindModalDismiss(() => { throw Error("模拟销毁异常"); });
    closeModal();
    check(!$("#app").inert && !$("#modal-root").firstElementChild, "销毁异常导致界面锁定");

    // Exercise the real timeout callback without waiting twelve seconds in CI.
    window.setTimeout = (fn, ms, ...args) => originalTimer(fn, ms === 12000 ? 30 : ms, ...args);
    check(!await appActions.navigate("accounts") && $("#retry-tab") &&
      !$("#app").hasAttribute("aria-busy"), "超时后未解除加载状态");
    stale();
    window.setTimeout = originalTimer;
    window.fetch = async () => Response.json({user:{id:-1}});
    $("#retry-tab").click();
    await until(() => $("#auth-form") && !$("#tab-content") && !$("#app").inert, "错误账本未退回登录");
  } finally {
    window.fetch = original;
    window.setTimeout = originalTimer;
  }
}
