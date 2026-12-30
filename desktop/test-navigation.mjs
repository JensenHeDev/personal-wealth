import assert from "node:assert/strict";

// A clean desktop profile with normal animation timing. Use the same server
// and a second renderer so the signal must cross a real browser context.
export async function checkDesktopNavigation(win, peer, runInPage) {
  const driver = win.webContents.debugger;
  driver.attach();
  try {
    await driver.sendCommand("Emulation.setEmulatedMedia", {features:[
      {name:"prefers-reduced-motion",value:"no-preference"},
    ]});
    await runInPage(async () => {
      const {state,appActions} = await import("/js/state.js");
      const {apiFetch} = await import("/js/api.js");
      const {preparedDashboard} = await import("/js/pages.js");
      const keys = ["accounts","expenses","bills","flow","wool","stockpile","history","review","overview"];
      await until(() => keys.every(key => preparedDashboard(key)), "桌面预取未完成");
      check(!matchMedia("(prefers-reduced-motion:reduce)").matches, "未启用正常动效");
      const original = window.fetch;
      const times = [];
      try {
        window.fetch = async (url,opts) => {
          if (url.startsWith("/api/dashboard?")) await new Promise(resolve => setTimeout(resolve, 450));
          return original(url,opts);
        };
        const rail = $(".rail");
        for (let i=0; i<36; i++) {
          const key = keys[i % keys.length];
          $("#btn-open-settings").click();
          $("#modal-close").click();
          const btn = rail.querySelector("[data-tab="+key+"]");
          const {x,y,width,height} = btn.getBoundingClientRect();
          const hit = document.elementFromPoint(x+width/2,y+height/2);
          check(!$("#app").inert && btn.contains(hit), "关闭弹窗后侧栏仍被遮挡 " + key);
          const start = performance.now();
          // The center may land on an SVG child, which has no HTMLElement.click().
          hit.dispatchEvent(new MouseEvent("click", {
            bubbles:true, cancelable:true, composed:true, clientX:x+width/2, clientY:y+height/2,
          }));
          check($("#tab-content").dataset.view === key && !$(".tab-status") &&
            btn.matches("[aria-current=page]") && rail.isConnected, "桌面首帧缺少目标内容 " + key);
          await new Promise(requestAnimationFrame);
          times.push(performance.now()-start);
        }
        await until(() => !$("#app").matches("[aria-busy],[data-refreshing]"), "桌面切页未完成");
      } finally { window.fetch = original; }
      window.desktopFrames = times.sort((a,b)=>a-b);
      check(await appActions.navigate("expenses"), "未进入收支");
      const v = state.dashboard.ledgerVersion;
      await apiFetch("/api/settings",{method:"PATCH",body:{reserve_yuan:"1"}});
      check(await appActions.refreshPage("expenses") && state.dashboard.ledgerVersion > v,
        "保存后仍使用旧账本版本");
      for (const key of keys.slice(0,4).concat("overview")) {
        check(preparedDashboard(key)?.forecast.reserveCents === 100, "保存后首帧未更新 " + key);
      }
      $("#add-anywhere").click();
      const input = $("#expense-amount-input");
      input.value = "33";
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const times = await win.webContents.executeJavaScript("window.desktopFrames");
    console.log("PASS  桌面 36 次关弹窗立即点侧栏，点击至下一帧 p95 / 最大值 (ms)",
      Math.ceil(times[34]), Math.ceil(times[35]));
    assert.ok(times[34] < 100, "桌面切页 p95 超过 100 毫秒");
    await peer.loadURL(win.webContents.getURL());
    await peer.webContents.executeJavaScript(`(async()=>{
      const {state}=await import("/js/state.js");
      for(let i=0; !state.dashboard && i<200; i++) await new Promise(r=>setTimeout(r,20));
      if (!state.dashboard) throw Error("第二窗口加载失败");
      const {apiFetch}=await import("/js/api.js");
      await apiFetch("/api/settings",{method:"PATCH",body:{reserve_yuan:"2"}});
    })()`);
    await runInPage(async () => {
      const {state,appActions} = await import("/js/state.js");
      const start = performance.now();
      await until(() => $("#ledger-sync").textContent.includes("账本有更新"), "未收到另一窗口写入");
      check(performance.now()-start < 2000 && $("#expense-amount-input").value === "33" &&
        state.dashboard.forecast.reserveCents === 100, "跨窗口更新延迟或覆盖草稿");
      $("#modal-close").click();
      $("[data-confirm-ok]").click();
      await until(() => state.dashboard.forecast.reserveCents === 200, "关弹窗后未应用新数据");
      // An independent device does not send a local BroadcastChannel signal.
      const response = await fetch("/api/settings",{method:"PATCH",headers:{
        "X-Requested-With":"PersonalWealth","Content-Type":"application/json",
      },body:JSON.stringify({reserve_yuan:"0"})});
      check(response.ok,"模拟异端写入失败");
      await new Promise(resolve=>setTimeout(resolve,1500));
      await until(() => state.dashboard.forecast.reserveCents === 0, "持续前台未自动更新");
      check(await appActions.navigate("overview"), "未回到总览");
    });
    console.log("PASS  写后五页、跨窗口通知、草稿保护与持续前台自动更新");
  } finally {
    driver.detach();
    peer.destroy();
  }
}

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
        check($("#tab-content").dataset.view === key && $("#tab-content").childElementCount &&
          !$("#tab-content .tab-status"), "首帧还在等待服务器 " + key);
        check(!$("#app").inert && window.phoneTest.bar.isConnected, "触摸目标被替换或仍被锁定");
      }, order[i%4]);
    }
    await runInPage(async () => {
      await until(() => $("#tab-content").dataset.view === "expenses" &&
        !$("#app").matches("[aria-busy],[data-refreshing]") && window.phoneTest.frames.length === 50,
        "连续触摸后未落在收支");
      const stats = window.phoneTest;
      check(stats.downs === 50 && stats.clicks === 50 && stats.frames.length === 50, "触摸事件丢失");
      check(history.length <= stats.initialHistory + 1, "连续切页污染返回栈");
      stats.restore();
    });
    const times = await page.executeJavaScript("window.phoneTest.frames");
    times.sort((a,b) => a-b);
    console.log("PASS  50 次触摸，按下至下一帧 p95 / 最大值 (ms)", Math.ceil(times[47]), Math.ceil(times[49]));
    assert.ok(times[47] < 100, "触摸反馈 p95 超过 100 毫秒");
    await runInPage(checkReturnAndResume);
    const transfer = await page.executeJavaScript("window.viewTransfer");
    console.log("PASS  收支回访、模拟前后台与输入后返回，首次和回访字节", transfer);
    await runInPage(checkReadRaces);
    console.log("PASS  写入期间切页、乱序返回、弹窗清理、超时与账本归属");
  } finally {
    await page.executeJavaScript("window.phoneTest?.restore(); delete window.phoneTest");
    driver.detach();
  }
}

async function checkReturnAndResume() {
  const {appActions} = await import("/js/state.js");
  const original = window.fetch;
  let checks = 0;
  const lengths = [];
  window.fetch = async (url, options) => {
    if (url === "/api/sync/version") checks++;
    const response = await original(url, options);
    if (url.startsWith("/api/dashboard?scope=expenses") || url.includes("navigation=journal")) {
      lengths.push((await response.clone().arrayBuffer()).byteLength);
    }
    return response;
  };
  try {
    check(await appActions.refreshDashboard(), "无法加载收支");
    check(await appActions.navigate("accounts"), "无法进入账户");
    history.back();
    await until(() => $("#tab-content").dataset.view === "expenses" &&
      !$("#app").matches("[aria-busy],[data-refreshing]"), "返回未恢复收支");
    check(lengths.length === 2 && lengths[1] < lengths[0] / 2 && $("#journal"), "回访未复用已核对的收支页");
    window.viewTransfer = lengths;
    $("#add-anywhere").click();
    const input = $("#expense-amount-input");
    input.focus();
    input.value = "23";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.blur();
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await until(() => checks > 0, "回到前台后没有检查更新");
    await new Promise(resolve => setTimeout(resolve,150));
    check(checks === 1, "重复触发前台检查 " + checks);
    check(input.isConnected && input.value === "23" && $("#app").inert, "收起输入或恢复时覆盖了表单");
    history.back();
    await until(() => $("[data-confirm-cancel]"), "返回时未保护草稿");
    $("[data-confirm-cancel]").click();
    check(input.isConnected && input.value === "23", "继续编辑时草稿丢失");
    $("#modal-close").click();
    $("[data-confirm-ok]").click();
    await until(() => !$("#app").inert && !$("#modal-bg"), "放弃草稿后未解除交互锁");
    check($("#tab-content").dataset.view === "expenses", "关闭弹窗误跳页");
  } finally {
    window.fetch = original;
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
