// Run as an async expression in a mobile viewport after signing into
// scripts/isolated-preview.mjs with disposable data. Never run on a live ledger.
(async () => {
  const $ = selector => document.querySelector(selector);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const tabs = $(".phone-tabs");
  const button = key => tabs.querySelector("[data-tab=" + key + "]");
  check(location.hostname === "127.0.0.1" && tabs?.offsetHeight && !$("#app").inert, "请使用隔离的手机预览");
  const until = async (test, message) => {
    for (let n=0; n<150; n++) {
      if (test()) return;
      await wait(20);
    }
    throw Error(message);
  };
  const ready = key => until(() => $("#tab-content").dataset.view === key &&
    !$("#app").matches("[aria-busy],[data-refreshing]") && !$("#retry-tab"), "未完成切页 " + key);
  const hit = element => {
    const b = element.getBoundingClientRect();
    const receiver = document.elementFromPoint(b.x+b.width/2, b.y+b.height/2);
    check(receiver?.closest("button") === element, "点击被遮挡 " + element.id + " " + receiver?.tagName);
    receiver.dispatchEvent(new PointerEvent("pointerdown", {bubbles:true, pointerType:"touch"}));
    receiver.dispatchEvent(new PointerEvent("pointerup", {bubbles:true, pointerType:"touch"}));
    receiver.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true}));
  };
  const original = window.fetch;
  let reads=0, aborted=0, mode="slow", maxFeedback=0;
  window.fetch = async (url, options) => {
    if (!String(url).startsWith("/api/dashboard?")) return original(url, options);
    reads++;
    options.signal?.addEventListener("abort", () => aborted++, {once:true});
    if (mode === "offline") throw TypeError("模拟断线");
    if (mode === "slow") await wait(400);
    return original(url, options);
  };
  try {
    if ($("#tab-content").dataset.view !== "overview") {
      mode = "normal";
      hit(button("overview"));
      await ready("overview");
      mode = "slow";
      reads = 0;
    }
    const order = ["accounts","expenses","bills","overview"];
    for (let i=0; i<50; i++) {
      const key = order[i%4], btn = button(key);
      const start = performance.now();
      hit(btn);
      check(tabs.isConnected && btn.matches(".selected[aria-current=page]") &&
        $(".workspace-title h1").textContent === btn.title, "底栏或标题反馈延迟 " + key);
      check($("#tab-content").dataset.view === key && $("#tab-content").childElementCount &&
        !$("#tab-content .tab-status"), "首帧缺少目标页内容 " + key);
      maxFeedback = Math.max(maxFeedback, performance.now()-start);
      if (i%5 === 0) await wait(100);
      else await wait(15);
    }
    for (let i=0; i<12; i++) hit(button("expenses"));
    hit($("#more-pages"));
    await ready("expenses");
    check($("#modal-bg") && $("#app").inert, "请求完成干扰弹窗");
    $("#modal-close").click();
    check(aborted > 0 && reads < 50, "没有取消或合并过期读取");
    const burstReads = reads;
    mode = "normal";
    for (let i=0; i<20; i++) {
      hit($("#more-pages"));
      check($("#app").inert && $("#modal-bg"), "弹窗未打开");
      hit($("#modal-close"));
      check(!$("#app").inert && !$("#modal-root").firstElementChild, "关闭后仍锁定");
    }
    for (const key of ["wool","stockpile","history","flow","review"]) {
      hit($("#more-pages"));
      const option = $("#modal-root [data-tab=" + key + "]");
      option.scrollIntoView({block:"nearest",behavior:"instant"});
      hit(option);
      check($("#more-pages").matches(".selected[aria-current=page]"), "更多选中态错误");
      await ready(key);
    }
    mode = "offline";
    hit(button("accounts"));
    await until(() => $("#retry-tab"), "断线后没有重试入口");
    check($("#tab-content").dataset.view === "accounts" && !$("#tab-content .tab-status"),
      "后台更新失败清空了账户内容");
    mode = "normal";
    hit($("#retry-tab"));
    await ready("accounts");
    history.back();
    await ready("review");
    history.forward();
    await ready("accounts");
    hit($("#add-anywhere"));
    const input = $("#expense-amount-input");
    input.value = "1";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.blur();
    $("#modal-close").click();
    $("[data-confirm-cancel]").click();
    check(input.isConnected && input.value && $("#app").inert, "未保存内容丢失");
    $("#modal-close").click();
    $(".confirm-backdrop:not(.is-closing) [data-confirm-ok]").click();
    await wait(0);
    hit(button("bills"));
    await ready("bills");
    check(!$("#app").inert && !$("#modal-root").inert && tabs.isConnected, "导航失效");
    check(maxFeedback < 100, "反馈超出 100ms");
    return {switches:50, repeats:12, dismissals:20, extraPages:5, burstReads, aborted,
      maxFeedbackMs:Math.ceil(maxFeedback), final:$("#tab-content").dataset.view};
  } finally {
    window.fetch = original;
  }
})()
