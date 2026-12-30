import { nativeTheme } from "electron";

// 在已注册的回环测试账本中操作。使用默认手动账户和一张合成信用卡，所有保存都经过应用 API。
async function prepareHistory() {
  const { apiFetch } = await import("/js/api.js");
  const { state, appActions } = await import("/js/state.js");
  await apiFetch("/api/credit-accounts", {
    method: "POST",
    body: {
      category: "credit_card", bank_or_platform: "模拟发卡行", card_alias: "盘点样本",
      credit_limit_yuan: "300", remaining_limit_yuan: "300",
    },
  });
  await appActions.navigate("history");
  $("#btn-custom-snapshot").focus();
  $("#btn-custom-snapshot").click();
  const form = $("#snap-form");
  const yesterday = new Date(state.dashboard.today + "T00:00:00Z");
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  form.elements.snapshot_date.value = yesterday.toISOString().slice(0, 10);
  form.elements.snapshot_date.dispatchEvent(new Event("change", { bubbles: true }));
  for (const name of ["funds", "debt", "cost", "market"]) form.elements[name + "_yuan"].value = "0";
  form.elements.note.value = "上一日基准";
  form.elements.note.dispatchEvent(new Event("input", { bubbles: true }));
  form.requestSubmit();
  await until(() => !$("#modal-bg") && state.dashboard.snapshots.some(s => s.note === "上一日基准"), "补录上一日快照失败");
  state.snapshotRange = "all";
  await appActions.navigate("overview");
  check(state.dashboard.snapshots.length === 2, "补录后未刷新总览");
}

async function checkTheme(system, preference) {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const effective = preference === "system" ? system : preference;
  await until(() => dark.matches === (system === "dark") &&
    document.documentElement.dataset.theme === effective, "外观未按偏好响应系统切换 " + preference);
  check(document.documentElement.style.colorScheme === effective &&
    $('meta[name="theme-color"]').content === (effective === "dark" ? "#0b0f17" : "#f5f6f8"),
    "页面、表单和浏览器颜色不同步");
  check(localStorage.getItem("pw_theme") === (preference === "system" ? null : preference),
    "系统变化覆盖了手动偏好");
}

function fillCheckin(balance, archive) {
  const input = (selector, value) => {
    const field = $(selector);
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  check($("#quick-save-snap").checked, "快速盘点应默认同时归档");
  input("[data-qfund-bal]", balance);
  input("[data-qfund-pnl]", "-3.75");
  input("[data-qcredit-rem]", "270");
  check($("[data-qcredit-preview]").textContent.includes("¥30.00"), "信用卡欠款预览错误");
  if (!archive) $("#quick-save-snap").click();
  $("#modal-bg").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  check(!$(".is-closing, .confirm-backdrop"), "点击遮罩误关草稿");
  $(".modal-panel").scrollTop = 0;
}

async function checkArchive(net, masked) {
  const { state, appActions } = await import("/js/state.js");
  await until(() => state.dashboard.snapshots.at(-1)?.net_worth_cents === net, "今日快照未更新");
  const { snapshots, today, metrics } = state.dashboard;
  const snap = snapshots.at(-1);
  check(snapshots.length === 2 && snap.snapshot_date === today && snap.daily_investment_pnl_cents === -375 &&
    snap.net_worth_change_cents === net && metrics.totalDebtCents === 3000, "同日重复归档或快照口径错误");
  check($(".snapshot-status").textContent.includes(snap.updated_at.slice(11, 16)) &&
    $("#btn-save-snapshot").textContent.includes("更新今日快照"), "归档时间或跨端按钮未同步");
  check($("#btn-toggle-mask").getAttribute("aria-pressed") === String(masked), "防窥按钮状态错误");
  const summary = $(".balance-band").textContent;
  if (masked) {
    check(!/¥\s*\d/.test($("#tab-content").textContent) && $(".balance-lead strong").textContent === "¥ ••••••",
      "总览仍显示金额");
    check(!/[▲▼]/.test(summary), "隐藏时仍显示涨跌方向");
  } else check(summary.includes("¥"), "总览未显示净资产");
  state.snapshotRange = "all";
  await appActions.navigate("history");
  const details = [...document.querySelectorAll("[data-view-snapshot]")].filter((el) => el.offsetWidth);
  check(details.length === 2 && Number(details[0].dataset.viewSnapshot) === snap.id, "今日快照明细入口错误");
  details[0].scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  details[0].focus();
  // 连续保存时右下角可能叠放多条短暂提示，等实际命中明细按钮再打开。
  await until(() => {
    const box = details[0].getBoundingClientRect();
    return details[0].contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }, "快照明细入口被遮挡 " + innerWidth);
  details[0].click();
  await until(() => $("#modal-root .modal-panel .modal-title"), "快照明细未加载");
  const panel = $("#modal-root .modal-panel");
  check(panel.scrollWidth <= panel.clientWidth + 1, "快照明细弹窗溢出 " + innerWidth);
  check(panel.querySelector(".modal-title").textContent.includes(today) && panel.textContent.includes("盘点样本"),
    "快照未保留逐账户切片");
  check(masked ? panel.textContent.includes("¥ ••••••") && !/¥\s*\d/.test(panel.textContent)
    : panel.textContent.includes("-¥3.75") && panel.textContent.includes("¥30.00"), "快照明细金额或防窥错误");
  $("#modal-cancel").click();
  await until(() => !$("#modal-bg"), "快照明细未关闭");
  check(document.activeElement === details[0], "快照明细未归还焦点");
  await appActions.navigate("overview");
}

export async function checkDailyFlow(win, runInPage, setViewport, pressKey, dragSheet, reopen) {
  const driver = win.webContents.debugger;
  driver.attach();
  await driver.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  await setViewport(1280, 800);
  await pressKey("m"); // 首次归档用例结束时已开启防窥
  for (const [key, tab] of [[9, "review"], [8, "flow"], [7, "history"], [6, "stockpile"], [5, "wool"], [4, "bills"], [3, "expenses"], [2, "accounts"], [1, "overview"]]) {
    await pressKey(String(key));
    await runInPage(async (tab) => until(() => $('.rail [aria-current="page"]')?.dataset.tab === tab &&
      $("#tab-content").dataset.view === tab, "数字键切页失败 " + tab), tab);
    if (tab === "review") {
      await setViewport(320, 640);
      await runInPage(() => {
        const button = $("#review-picker button");
        check(button?.offsetWidth >= 44 && button.offsetHeight >= 44, "复盘查看按钮热区不足");
        check(document.documentElement.scrollWidth <= innerWidth + 1, "复盘页在窄屏溢出");
      });
      await setViewport(1280, 800);
    }
    if (tab !== "accounts") continue;
    await pressKey("/");
    await runInPage(() => check(document.activeElement === $("[data-search-input]"), "/ 未聚焦搜索"));
    await pressKey("m");
    await pressKey("1");
    await runInPage(() => {
      const field = $("[data-search-input]");
      check(field?.value === "m1" && $("#btn-toggle-mask").getAttribute("aria-pressed") === "false",
        "输入时触发了防窥或导航");
      field.value = "";
      field.dispatchEvent(new Event("input"));
      document.activeElement.blur();
    });
  }
  await runInPage(prepareHistory);
  let previousNet = 0;
  for (const [width, height, preference, system, balance, archive] of [
    [1280, 800, "light", "dark", 1200, false],
    [320, 640, "dark", "light", 1400, true],
    [375, 812, "system", "dark", 1600, false],
    [812, 375, "system", "light", 1800, true],
  ]) {
    await setViewport(width, height);
    const mobile = width <= 768;
    const opener = "#btn-quick-checkin";
    nativeTheme.themeSource = system === "dark" ? "light" : "dark";
    await runInPage(async (preference, opener) => {
      $("#btn-open-settings").click();
      $('[data-set-theme="' + preference + '"]').click();
      check($('[data-set-theme][aria-pressed="true"]').dataset.setTheme === preference, "外观选中态错误");
      $("#modal-close").click();
      await until(() => !$("#modal-bg"), "设置未关闭");
      for (const button of document.querySelectorAll(".workspace-actions button")) {
        if (!button.offsetWidth) continue;
        button.scrollIntoView({ block: "center", behavior: "instant" });
        check(button.offsetWidth >= 44 && button.offsetHeight >= 44, "入口热区不足 " + button.id);
        await until(() => {
          const box = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }, "盘点或快照入口无法触及 " + button.id);
      }
      $(opener).focus();
    }, preference, opener);
    await runInPage(checkTheme, nativeTheme.themeSource, preference);
    if (mobile) await runInPage((id) => $(id).click(), opener);
    else await pressKey("Enter");
    await runInPage(() => $("#modal-close").focus());
    await pressKey("Tab");
    await runInPage(() => {
      const active = document.activeElement;
      check($("#quick-form").contains(active),
        `Tab 未进入盘点表单 ${innerWidth}，当前焦点 ${active.tagName}#${active.id}`);
    });
    await runInPage(fillCheckin, balance, archive);
    nativeTheme.themeSource = system;
    await runInPage(checkTheme, system, preference);
    if (mobile) await runInPage(dragSheet, 100);
    else await pressKey("Escape");
    await runInPage(() => {
      check(document.activeElement === $("[data-confirm-cancel]") && $("#modal-root").inert, "草稿确认未默认继续编辑");
      for (const action of ["toggle-mask", "quick-checkin", "save-snapshot", "open-settings", "tab"]) {
        window.__pwMenuAction(action, "expenses");
      }
    });
    await pressKey("Tab", true);
    await runInPage(() => check(document.activeElement === $("[data-confirm-ok]"), "Shift+Tab 逃出确认框"));
    await pressKey("Escape");
    await runInPage(async (balance, archive) => {
      await until(() => !$(".confirm-backdrop"), "未返回盘点表单");
      check($(".balance-band") && $("#app").inert && !$("#modal-root").inert &&
        $("[data-qfund-bal]")?.value === String(balance) && $("#quick-save-snap").checked === archive,
        "系统外观、菜单或取消放弃导致草稿丢失");
      $('#quick-form button[type="submit"]').focus();
    }, balance, archive);
    await pressKey("Enter");
    const net = (balance - 30) * 100;
    await runInPage(async (net, previousNet, archive, opener) => {
      const { state } = await import("/js/state.js");
      await until(() => !$("#modal-bg") && state.dashboard.metrics.netWorthCents === net, "快速盘点未保存");
      check(document.activeElement === $(opener), "盘点刷新后焦点未归还 " + opener);
      check(state.dashboard.snapshots.at(-1).net_worth_cents === (archive ? net : previousNet),
        "未按复选框选择更新快照");
      if (!archive) {
        const button = $("#btn-save-snapshot");
        if (innerWidth === 375) {
          const saving = window.__pwMenuAction("save-snapshot");
          await until(() => $("[data-confirm-ok]"), "菜单归档未要求确认");
          window.__pwMenuAction("save-snapshot");
          $("[data-confirm-ok]").click();
          await saving;
        } else {
          button.click();
          button.click();
          window.__pwMenuAction("save-snapshot");
        }
      }
    }, net, previousNet, archive, opener);
    await runInPage(checkArchive, net, false);
    await runInPage(() => $("#btn-toggle-mask").click());
    await reopen(width, height, async () => {
      await runInPage(async () => until(() => $(".balance-band"), "重新打开后未恢复账本"));
      await runInPage(checkTheme, system, preference);
      await runInPage(checkArchive, net, true);
    });
    await runInPage(async () => {
      $("#btn-quick-checkin").click();
      check(!$("#quick-form"), "防窥时不应暴露盘点余额");
      await window.__pwMenuAction("quick-checkin");
      check(!$("#quick-form"), "菜单绕过防窥");
      $("#btn-toggle-mask").click();
      $("#btn-quick-checkin").click();
      const rem = $("[data-qcredit-rem]");
      rem.value = "250";
      rem.dispatchEvent(new Event("input", { bubbles: true }));
      $("#modal-cancel").click();
      $("[data-confirm-ok]").click();
      await until(() => !$("#modal-bg") && !$(".confirm-backdrop"), "未放弃盘点草稿");
      const { apiFetch } = await import("/js/api.js");
      const saved = await apiFetch("/api/dashboard");
      check(saved.metrics.totalDebtCents === 3000, "已放弃的余额修改写入了账本");
    });
    previousNet = net;
    console.log("PASS  盘点、草稿保护、同日快照、明细和防窥", width, "×", height, preference, system);
  }
  driver.detach();
}
