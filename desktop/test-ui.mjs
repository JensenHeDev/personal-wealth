import { listenForTests } from "../tests/isolated-env.mjs";
import assert from "node:assert/strict";
import { app, BrowserWindow, nativeTheme } from "electron";
import { createAppServer } from "../server/index.mjs";
import { checkDesktopShell, checkEntryPages } from "./test-entries.mjs";
import { readFileSync } from "node:fs";
import { checkPhoneTaps, checkDesktopNavigation } from "./test-navigation.mjs";
import { checkDailyFlow } from "./test-daily.mjs";
import { checkPwaInstall, checkPwaOffline } from "./test-pwa.mjs";
import { checkNativeWindows } from "./test-native.mjs";

// 使用独立的非持久化浏览器分区，不加载桌面用户配置或真实账本。
const profile = app.commandLine.getSwitchValue("user-data-dir");
if (!profile) throw new Error("请通过 npm run test:ui 使用临时用户目录");
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.commandLine.appendSwitch("force-prefers-reduced-motion");
const server = createAppServer();
let win;

// 在应用页面中执行用例。只把断言结果传回主进程，避免输出表单内容。
async function runInPage(test, ...args) {
  const $ = (selector) => document.querySelector(selector);
  const check = (condition, label) => {
    if (!condition) throw new Error(label);
  };
  const until = async (predicate, label) => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(label);
  };
  const source = `(async () => {
    const $ = ${$}, check = ${check}, until = ${until};
    try { await (${test})(...${JSON.stringify(args)}); }
    catch (error) { throw Error("${test.name || "页面检查"} [" + innerWidth + "] " + error.message + " " + (error.stack?.split("\\n")[1] || "")); }
  })()`;
  await win.webContents.executeJavaScript(source);
}

async function checkLanguage() {
  await until(() => $("#auth-form"), "语言选择器未加载");
  const form = $("#auth-form");
  const select = $("#auth-language");
  const password = form.elements.password;
  const sample = crypto.randomUUID();
  password.value = sample;
  form.elements.username.value = "语言测试";
  password.focus();
  password.setSelectionRange(2, 4);
  for (const value of ["zh-CN","system","en"]) {
    select.value = value;
    select.dispatchEvent(new Event("change",{bubbles:true}));
    const expected = value !== "system" ? value : /^zh(-|$)/i.test(navigator.language) ? "zh-CN" : "en";
    check(document.documentElement.lang === expected, "页面语言未跟随偏好");
    check(document.activeElement === password && password.selectionStart === 2 &&
      password.selectionEnd === 4 && password.value === sample && form.elements.username.value === "语言测试",
      "切换语言改动了表单或焦点");
    check(!JSON.stringify(localStorage).includes(sample) && !JSON.stringify(sessionStorage).includes(sample),
      "密码不应持久化");
  }
  check($(".auth-brand h1").textContent === "Create your ledger", "英文标题未生效");
  check(document.documentElement.scrollWidth <= innerWidth + 1, "英文注册页横向溢出");
}

async function checkRegistration() {
  await until(() => $("#auth-form"), "注册页未加载");
  const form = $("#auth-form");
  const language = $("#auth-language");
  check(language.value === "en" && document.documentElement.lang === "en", "重载后语言偏好丢失");
  language.value = "zh-CN";
  language.dispatchEvent(new Event("change", {bubbles:true}));
  check($(".auth-brand h1").textContent === "创建个人账本", "未恢复中文注册页");
  form.elements.username.value = "ui_fixture";
  $("#btn-toggle-theme-auth").click();
  check($("#auth-form") === form, "外观切换清空了注册表单");
  check(document.documentElement.dataset.theme === "dark", "深色外观未应用");
  check(getComputedStyle($(".switch-to-dark")).display === "none", "主题图标未同步");
  form.elements.password.value = form.elements.confirmPassword.value = crypto.randomUUID();
  form.requestSubmit();
  await until(() => $(".balance-band"), "测试账本未进入总览");
  check($("#chart-mount .welcome-empty") && $("#asset-donut-mount .welcome-empty"), "空账本不应显示趋势或占比");
  check(!$(".balance-band svg.nw-svg") && $("#first-balance") && $("#first-snapshot"), "空账本缺少下一步操作");
  check($("#btn-save-snapshot").title === "记录今日快照", "新账本的归档状态错误");
}

async function checkPlatformModules() {
  const { parseLedgerText } = await import("/js/local-entry-parser.js");
  const { getCapabilities, invokeNative, onNativeAction } = await import("/js/platform/native.js");
  const options = { referenceDate: "2024-03-01" };
  const draft = parseLedgerText("昨天午餐花了三十五块六", options);
  check(draft.kind === "expense" && draft.amountCents === 3560 && draft.date === "2024-02-29" &&
    draft.note === "午餐" && !draft.issues.length, "浏览器解析结果与合成样例不一致");
  const uncertain = parseLedgerText("昨天收入10元，今天支出5元", options);
  check(uncertain.amountCents === null && uncertain.issues.includes("MULTIPLE_ENTRIES"), "多笔输入未标记");
  const caps = getCapabilities();
  check(["onNativeAction", "openBackup", "saveBackup", "showReminder"].every((key) => caps[key] === false),
    "普通网页不应取得原生权限");
  const stop = onNativeAction(() => {});
  stop();
  stop();
  const result = await invokeNative("openBackup");
  check(result.ok === false && result.code === "UNSUPPORTED", "无桥接时未安全降级");
}

async function checkLayout(width) {
  check(document.documentElement.scrollWidth <= width + 1, "总览横向溢出 " + width);
  check($(".workspace") && $(".balance-band") && $("#tab-content"), "缺少工作区");
  check($(".rail [aria-current=page]").dataset.tab === "overview", "导航未同步");
  const visible = (selector) => [...document.querySelectorAll(selector)].filter(b => b.offsetWidth);
  check(visible(".rail nav button, .phone-tabs button").length >= 5, "缺少导航入口 " + width);
  for (const button of visible(".workspace-actions button, .phone-tabs button, .workspace-tools button")) {
    const rect = button.getBoundingClientRect();
    check(rect.left >= -1 && rect.right <= width + 1, "工作区按钮越界 " + button.id + width);
    if (width <= 640) check(rect.height >= 44 && rect.width >= 44, "触控区域不足 " + button.id + width);
    if (rect.bottom <= innerHeight && rect.top >= 0) {
      check(button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
        "按钮被遮挡 " + (button.id || button.dataset.tab) + " / " + width);
    }
  }
}


async function checkEnglishViews() {
  const {appActions, state} = await import("/js/state.js");
  const selectLanguage = async (value) => {
    $("#btn-open-settings").click();
    const picker = $("#settings-language");
    picker.value = value;
    picker.dispatchEvent(new Event("change", {bubbles:true}));
    $("#modal-close").click();
    await until(() => !$("#modal-bg"), "Settings did not close");
  };
  // Existing account names are ledger data, even when they match a Chinese UI label.
  const names = [...state.dashboard.fundAccounts, ...state.dashboard.creditAccounts]
    .flatMap(x => [x.name, x.bank_or_platform, x.card_alias]).filter(Boolean)
    .sort((a,b) => b.length - a.length);
  const audit = (el, tab) => {
    const values = [el.innerText, ...Array.from(el.querySelectorAll("[aria-label], [title], [placeholder]"),
      node => [node.title, node.placeholder, node.getAttribute("aria-label")].join(" "))].join(" ");
    const rest = names.reduce((s,name) => s.replaceAll(name,""), values);
    check(!/\p{Script=Han}/u.test(rest), tab + " untranslated: " + rest.match(/\p{Script=Han}+/u)?.[0]);
    check(document.documentElement.scrollWidth <= innerWidth + 1, tab + " document overflow");
    check(el.scrollWidth <= el.clientWidth + 1, tab + " content overflow " + el.scrollWidth + "/" + el.clientWidth);
  };
  await selectLanguage("en");
  for (const tab of ["overview","accounts","expenses","bills","wool","stockpile","history","flow","review"]) {
    check(await appActions.navigate(tab), "Cannot open " + tab);
    await until(() => $("#tab-content").dataset.view === tab, "Missing " + tab);
    audit($("#tab-content"),tab);
    if (tab === "expenses") {
      $("#add-anywhere").click();
      await until(() => $("#expense-amount-input"), "Entry did not open");
      audit($(".modal-panel"),"Entry");
      $("#modal-close").click();
      await until(() => !$("#modal-bg"), "Entry did not close");
    }
    if (tab === "bills") {
      const { openPayment } = await import("/js/modals/bills.js");
      for (const [kind, heading] of [["income","Record receipt"],["fixed","Record payment"],["credit","Record repayment"]]) {
        openPayment({ kind, title:"Example", amount_cents:3200, paid_cents:200,
          credit_id:kind === "credit" ? state.dashboard.creditAccounts[0].id : null });
        const sheet = $(".plan-sheet");
        check(sheet?.textContent.includes(heading), "Missing payment heading " + kind);
        check(sheet.querySelector('[name="amount_yuan"]').value === "30", "Incorrect remaining amount");
        audit(sheet, kind);
        $("#modal-close").click();
        await until(() => !$("#modal-bg"), "Payment sheet did not close");
      }
      $('[data-filter="calendar"]').click();
      const month = $("#plan-month");
      month.value = "2024-02";
      month.dispatchEvent(new Event("change"));
      await selectLanguage("zh-CN");
      await selectLanguage("en");
      check($("#plan-month")?.value === "2024-02", "Lost calendar month");
      audit($("#tab-content"),"Calendar");
      $('[data-filter="open"]').click();
    }
  }
  await appActions.navigate("overview");
  await selectLanguage("zh-CN");
  check($(".balance-band").innerText.includes("净资产"), "Overview did not switch back");
}

async function checkSettings() {
  const opener = $("#btn-open-settings");
  opener.focus();
  opener.click();
  await until(() => $(".modal-panel")?.contains(document.activeElement) && $("#app").inert, "弹窗未接管焦点");
  const choices = [...document.querySelectorAll("[data-set-theme]")];
  check(choices.length === 3 && choices.every((el) => el.offsetTop === choices[0].offsetTop),
    "三态外观应在同一行");
  const budget = $("#settings-budget-form input");
  const language = $("#settings-language");
  const secret = $("#pwd-form [name=newPassword]");
  const sample = crypto.randomUUID();
  secret.value = sample;
  budget.value = "321";
  language.focus();
  for (const value of ["en","zh-CN"]) {
    language.value = value;
    language.dispatchEvent(new Event("change", {bubbles:true}));
    check(document.activeElement === language && secret.value === sample && budget.value === "321",
      "切换设置语言重置了表单或焦点");
    check($("#modal-close").ariaLabel === (value === "en" ? "Close dialog" : "关闭对话框"), "读屏标签未切换");
    check($("#settings-language").value === value && localStorage.getItem("pw_language") === value, "偏好未保存");
    if (value === "en") {
      const names = [...document.querySelectorAll(".rail [data-tab]")].map(el => el.getAttribute("aria-label"));
      check(names.length === 9 && names.includes("Financial review") && names.every(name => /^[A-Z]/.test(name)),
        "九个主导航未切换英文");
      check($("#btn-open-settings").title === "Preferences, backup and account", "工具提示未切换英文");
      check(document.documentElement.scrollWidth <= innerWidth + 1, "英文导航横向溢出");
    }
    check(!JSON.stringify(localStorage).includes(sample), "密码被保存");
    check($(".ledger-settings").scrollWidth <= $(".ledger-settings").clientWidth + 1, "设置页横向溢出");
  }
  secret.value = "";
  budget.dispatchEvent(new Event("input", { bubbles: true }));
  $('[data-set-theme="light"]').click();
  check(document.documentElement.dataset.theme === "light", "浅色未应用");
  check($('[data-set-theme="light"]').getAttribute("aria-pressed") === "true", "选择状态未更新");
  check($('meta[name="theme-color"]').content === "#f5f6f8", "浏览器颜色未同步");
  window.__pwMenuAction("quick-checkin");
  window.__pwMenuAction("tab", "expenses");
  check($("#settings-budget-form input")?.value === "321" && $(".balance-band"), "外观或菜单覆盖了编辑内容");
  $('[data-set-theme="system"]').click();
  check(localStorage.getItem("pw_theme") === null, "跟随系统仍有本地覆盖");
  $("#modal-close").click();
  check(document.activeElement === $("[data-confirm-cancel]"), "危险操作应默认取消");
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
  check(document.activeElement === $("[data-confirm-ok]"), "焦点越过确认框");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  check($("#settings-budget-form input")?.value === "321", "取消放弃修改后草稿丢失");
  await until(() => !$(".confirm-backdrop"), "确认框未关闭");
  $("#modal-close").click();
  $("[data-confirm-ok]").click();
  await until(() => !$("#modal-bg"), "未关闭设置");
  check(document.activeElement === opener && !$("#app").inert, "焦点未归还");
}

function dragSheet(distance, end = "touchend") {
  const bar = $(".sheet-grabber");
  check(bar.offsetWidth === 38 && bar.offsetHeight === 5, "抽屉手柄尺寸错误");
  const touch = (type, y) => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, "touches", { value: [{ clientY: y, clientX: 100 }] });
    bar.dispatchEvent(event);
  };
  touch("touchstart", 0);
  touch("touchmove", distance);
  touch(end, distance);
}

async function checkFirstSnapshot() {
  await until(() => !$("#modal-bg"), "下滑未关闭抽屉");
  $("#btn-save-snapshot").click();
  await until(() => $("#btn-save-snapshot").title === "更新今日快照" && $(".nw-dot"), "快照未归档");
  check(/\d{2}:\d{2}/.test($(".snapshot-status").textContent), "缺少归档时间");
  check($("#btn-save-snapshot").textContent.includes("更新"), "桌面快照操作未同步");
  check(document.querySelectorAll(".nw-dot").length === 1 && !$(".chart-step"), "单条快照不应出现日期切换控件");
  check($("#chart-callout").textContent.includes("首条基准快照"), "单点未给出基准说明");
  check(document.querySelectorAll(".chart-tick").length === 1 && !$("#chart-mount polyline"), "单点日期或曲线错误");
  window.__pwMenuAction("toggle-mask");
  await until(() => $("#btn-toggle-mask").getAttribute("aria-pressed") === "true", "菜单未切换防窥");
  check(!/\d/.test($(".balance-lead strong").textContent), "防窥状态仍显示净资产");
  for (const tab of ["accounts", "expenses", "wool", "stockpile", "overview"]) {
    window.__pwMenuAction("tab", tab);
    await until(() => $(".rail [aria-current=page]").dataset.tab === tab && $("#tab-content").dataset.view === tab && $("#tab-content").childElementCount,
      "菜单导航错误 " + tab);
  }
}

async function seedChartFixtures(tab = "overview") {
  // 覆盖渲染进程内的测试副本，不提交快照或消费记录。
  const { state, appActions } = await import("/js/state.js");
  const dateAt = (i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10);
  const today = dateAt(99);
  state.dashboard = {
    ...state.dashboard,
    today, scope: "history",
    metrics: {
      ...state.dashboard.metrics, stockBalanceCents: 123456789, fundBalanceCents: 32000,
      cashBalanceCents: 0, stockpileActiveValueCents: 250000, totalFundsCents: 123488789,
      totalDebtCents: 3200, expenseMonthTotalCents: 5923, dailyInvestmentPnlCents: -337,
      netWorthCents: 123735589,
    },
    snapshots: Array.from({ length: 100 }, (_, i) => ({
      id: i + 1, snapshot_date: dateAt(i), prev_snapshot_date: i ? dateAt(i - 1) : null,
      net_worth_cents: 123456789 + (i % 2) * 500, net_worth_change_cents: !i ? null : i % 2 ? 500 : -500,
      daily_expense_cents: 5623, daily_investment_pnl_cents: -337, wool_daily_balance_cents: 500,
      stockpile_mode_used: "market",
    })),
    expenseRecords: [
      { id: 1, category: "dining", expense_date: dateAt(86), amount_cents: 4139 },
      { id: 2, category: "dining", expense_date: dateAt(98), amount_cents: 300 },
      { id: 3, category: "transport", expense_date: today, amount_cents: 5623 },
    ],
  };
  state.expenseFilterMonth = today.slice(0, 7);
  state.dashboard.expenseSummary = {
    income: {}, byDay: state.dashboard.expenseRecords,
    categories: [{ category: "transport", total_cents: 5623, regular_cents: 5623 },
      { category: "dining", total_cents: 300, regular_cents: 300 }],
  };
  state.dashboard.page = { page: 1, total: 3, totalPages: 1 };
  state.activeTab = tab;
  state.chartRange = "30";
  check(!state.masked, "图表测试应从显示金额开始");
  appActions.renderMainApp();
}

async function seedJournal() {
  // Use the actual page endpoints so filtering exercises Vue, HTTP and SQLite together.
  const { apiFetch } = await import("/js/api.js");
  const { state } = await import("/js/state.js");
  const today = state.dashboard.today;
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  for (let i = 0; i < 12; i++) {
    const day = i ? yesterday : today;
    const name = i ? "普通记录" : "样本" + "LongName".repeat(6);
    await apiFetch("/api/expenses", { method: "POST", body: {
      expense_date: day, category: i ? "dining" : "transport", amount_yuan: i ? "12" : "987654.32", note: name,
    } });
    await apiFetch("/api/wool-records", { method: "POST", body: {
      record_date: day, item_name: name, type: "coupon", cost_yuan: "0", face_value_yuan: "100",
      status: i ? "sold" : "pending", actual_income_yuan: i ? "80" : "0",
    } });
  }
  window.testCalendar = { today, yesterday };
}

async function seedDetailFixtures() {
  // 账户和库存使用渲染层副本，测试长名称、大额和翻页。
  const { state } = await import("/js/state.js");
  const { metrics } = state.dashboard;
  const { today } = window.testCalendar;
  const large = 987654321099;
  const name = "样本" + "LongName".repeat(6);
  const note = "备注" + "TestNote".repeat(8);
  const rows = (build) => Array.from({ length: 12 }, (_, i) => ({ id: i + 1, ...build(i) }));
  state.expenseFilterMonth = today.slice(0, 7);
  state.dashboard = {
    ...state.dashboard,
    today,
    metrics: {
      ...metrics, totalFundsCents: large + 1200 + 432100, stockBalanceCents: large, cashBalanceCents: 1200,
      fundBalanceCents: 432100, stockDailyPnlCents: -large, dailyInvestmentPnlCents: -large,
      totalCreditLimitCents: large, totalCreditRemainingCents: 1000, totalDebtCents: large - 500,
      monthlyBudgetCents: large, woolTotalRealizedPnlCents: large, woolPendingFaceValueCents: large,
      stockpileCostCents: large, stockpileMarketCents: 2 * large, stockpileUnrealizedPnlCents: large,
    },
    fundAccounts: [
      { id: 1, category: "stock", name, balance_cents: large, daily_pnl_cents: -large },
      { id: 2, category: "other", name: "备用金", balance_cents: 1200 },
      { id: 3, category: "fund", name: "模拟持仓", balance_cents: 432100, auto_sync: 1,
        ticker: "000000", shares: 1000, shares_micros: 1000000000, quote_nav_micros: 43210 },
    ],
    creditAccounts: [
      { id: 1, category: "credit_card", bank_or_platform: name, card_alias: note,
        credit_limit_cents: large, remaining_limit_cents: 1000, current_debt_cents: large - 1000 },
      { id: 2, category: "other", bank_or_platform: "虚拟平台", current_debt_cents: 500 },
    ],
    itemEvents: [], valuationChanges: [],
    stockpileItems: rows((i) => ({
      item_key: "legacy-test-" + i, purpose: "personal", rowCost: i ? 200 : large, rowMarket: i ? 400 : 2 * large,
      name: i ? "常规物品" : name, note: i ? "" : note, quantity: 1, unit: "件",
      cost_unit_price_cents: i ? 200 : large, current_unit_price_cents: i ? 400 : 2 * large,
    })),
  };
}

function checkTrendKeys(isNetWorth) {
  const plot = $(".chart-plot");
  const key = (key) => plot.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const value = () => plot.getAttribute("aria-valuetext");
  const point = () => Number(plot.getAttribute("aria-valuenow"));
  const last = isNetWorth ? 100 : 14;
  check(plot.getAttribute("role") === "slider" && plot.tabIndex === 0, "时间序列缺少键盘入口");
  plot.focus();
  check(point() === last && value().includes("2026-04-10"), "默认日期或读屏提示错误");
  check(!key("Home") && point() === 1, "Home 未定位到首日");
  check(value().includes(isNetWorth ? "首条基准快照" : "41.39"), "首日数值错误");
  key("ArrowLeft");
  check(point() === 1, "方向键越过首日");
  key("ArrowRight");
  check(point() === 2 && value().includes(isNetWorth ? "▲ +¥5.00" : "0 笔"), "日期前进或方向提示错误");
  key("ArrowUp");
  check(point() === 3 && (!isNetWorth || value().includes("▼ -¥5.00")), "净资产减少缺少提示");
  key("ArrowDown");
  check(point() === 2 && key("Tab"), "方向键回退或 Tab 行为错误");
  key("End");
  check(point() === last && (isNetWorth || value().includes("今日")), "End 未定位末日");
  const prev = $('[data-step="-1"]');
  prev.focus();
  prev.click();
  check(point() === last - 1 && document.activeElement === prev, "前后按钮丢失焦点");
  const first = plot.querySelector('[data-idx="0"]');
  first.dispatchEvent(new MouseEvent("mouseenter"));
  check(point() === 1, "鼠标预览未生效");
  plot.dispatchEvent(new MouseEvent("mouseleave"));
  check(point() === last - 1, "悬停覆盖了键盘选定日期");
  first.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  plot.dispatchEvent(new MouseEvent("mouseleave"));
  check(point() === 1 && first.classList.contains("is-current"), "点击后选中标记丢失");
  check(prev.getAttribute("aria-disabled") === "true", "首日未声明按钮边界");
  $('[data-step="1"]').click();
  check(point() === 2, "下一条操作无效");
}

function checkChartLayout(width, tab) {
  if (tab !== "flow") {
    const plot = $(".chart-plot");
    const bounds = plot.getBoundingClientRect();
    const parent = $("#tab-content");
    if (getComputedStyle(parent).overflowY === "hidden") {
      check(parent.scrollHeight <= parent.clientHeight + 1, "固定视口裁切了图表或后续内容 " + width);
    }
    const ticks = [...plot.querySelectorAll(".chart-tick")].filter((tick) => tick.getClientRects().length);
    check(ticks.length >= 2 && (width > 375 || ticks.length <= 3), "窄屏标签密度错误 " + width);
    let right = bounds.left - 1;
    for (const tick of ticks) {
      const rect = tick.getBoundingClientRect();
      const matrix = tick.getScreenCTM();
      const px = parseFloat(getComputedStyle(tick).fontSize);
      check(px * Math.min(matrix.a, matrix.d) >= 12, "实际轴字小于 12px " + width);
      check(rect.left >= right && rect.right <= bounds.right + 1, "轴字重叠或裁切 " + width);
      right = rect.right + 6;
    }
  }
  // 连接点有意跨过卡片边框，单独验证每个节点的文字和操作区。
  for (const selector of [".chart-callout", ".donut-layout", ".donut-legend-item",
    ".flow-node-head", ".flow-node-val", ".flow-node-meta", ".chart-ranges"]) {
    for (const el of document.querySelectorAll(selector)) {
      check(el.scrollWidth <= el.clientWidth + 1, selector + " 横向溢出 " + width);
    }
  }
  for (const el of document.querySelectorAll(".chart-step, .donut-legend-item, [data-chart-range], .flow-node-link")) {
    if (width <= 820) check(el.offsetHeight >= 44 && el.offsetWidth >= 44, "图表触控区域不足 " + width);
  }
  if (tab !== "flow") {
    check(getComputedStyle($(".donut-legend-item")).transitionDuration === "0s", "图例未减少动效");
  } else {
    const boxes = [...document.querySelectorAll(".flow-node")].map((el) => el.getBoundingClientRect());
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        check(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
          "资金流向节点重叠 " + width);
      }
    }
    const node = $(".flow-node");
    check((node.tabIndex === 0) === (width > 820), "流向图断点的焦点顺序错误");
    check($(".flow-node-link").getAttribute("aria-label").includes("前往"), "流向图跳转按钮缺少名称");
    check(getComputedStyle($(".flow-pulse-core")).visibility === "hidden", "减少动效仍显示光点");
  }
}

function checkChartMask() {
  window.__pwMenuAction("toggle-mask");
  const plot = $(".chart-plot");
  plot.focus();
  plot.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  $(".donut-legend-item").focus();
  const accessible = plot.getAttribute("aria-valuetext");
  check(accessible.includes("金额已隐藏") && !/¥|[▲▼]/.test(accessible), "防窥读屏值仍含金额或方向");
  for (const el of document.querySelectorAll(".chart-callout, .donut-layout, .flow-stage")) {
    const text = el.textContent;
    check(text.includes("¥ ••••••") && !/[+\-▲▼]\s*¥|¥\s*\d/.test(text), "图表文字或读屏值泄露了金额");
  }
  check(!$(".chart-callout .text-loss, .chart-callout .text-gain"), "防窥时图表仍显示涨跌方向");
  window.__pwMenuAction("toggle-mask");
}

async function checkLanguageAcrossWindows() {
  const peer = new BrowserWindow({show:false, webPreferences:{partition:"ui-test", backgroundThrottling:false}});
  try {
    await peer.loadURL(new URL("/",win.webContents.getURL()).href);
    const choose = async value => {
      await peer.webContents.executeJavaScript('localStorage.setItem("pw_language",' + JSON.stringify(value) + ')');
      await runInPage(async locale => {
        await until(() => document.documentElement.lang === locale, "Language did not sync");
      }, value);
    };
    await setViewport(320, 700);
    await runInPage(async () => {
      const {appActions} = await import("/js/state.js");
      await appActions.navigate("expenses");
      const search = $("#expense-search-input");
      search.focus();
      search.value = "样本";
      search.dispatchEvent(new Event("input", {bubbles:true}));
    });
    await choose("en");
    await runInPage(async () => {
      const {state} = await import("/js/state.js");
      await until(() => state.expenseSearch === "样本" && $(".journal-result")?.textContent.includes("Showing"),
        "Pending search lost during language change");
      check($("#expense-search-input").value === "样本" && document.documentElement.scrollWidth <= innerWidth + 1,
        "Filtered journal lost its value or overflowed");
      $("#add-anywhere").click();
      await until(() => $("#expense-amount-input"), "Entry did not open");
      const field = $("#expense-amount-input");
      field.value = "35.60";
      field.dispatchEvent(new Event("input", {bubbles:true}));
      field.focus();
      field.setSelectionRange(1,3);
      window.editingField = field;
    });
    await choose("zh-CN");
    await runInPage(async () => {
      const field = $("#expense-amount-input");
      check(field === window.editingField && field.value === "35.60" && field.selectionStart === 1 &&
        field.selectionEnd === 3 && field === document.activeElement, "Another window disrupted editing");
      delete window.editingField;
      const {closeModal} = await import("/js/ui.js");
      closeModal();
      await until(() => !$("#modal-bg"), "Entry did not close");
      const input = $("#expense-search-input");
      input.value = "";
      input.dispatchEvent(new Event("input", {bubbles:true}));
      const {state,appActions} = await import("/js/state.js");
      await until(() => !state.expenseSearch, "Search did not clear");
      await appActions.navigate("overview");
    });
    console.log("PASS  两窗口切换语言保留搜索、金额、焦点和选区");
  } finally { peer.destroy(); }
}

async function checkCharts() {
  await runInPage(seedJournal);
  await checkLanguageAcrossWindows();
  await runInPage(seedChartFixtures);
  await runInPage(() => {
    for (const [range, count] of [["30", 30], ["14", 14], ["90", 90], ["all", 100]]) {
      const button = $("[data-chart-range='" + range + "']");
      button.focus();
      button.click();
      check($(".chart-plot").getAttribute("aria-valuemax") === String(count), "图表截断 " + range);
      const selected = $("[data-chart-range='" + range + "']");
      check(document.activeElement === selected && selected.getAttribute("aria-pressed") === "true", "时间范围焦点或选中态错误");
    }
  });
  const driver = win.webContents.debugger;
  driver.attach();
  await driver.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  for (const tab of ["overview", "expenses", "flow"]) {
    await runInPage(async (name) => {
      const { state, appActions } = await import("/js/state.js");
      state.activeTab = name;
      appActions.renderMainApp();
    }, tab);
    for (const [width, height] of [[320, 640], [375, 812], [768, 1024], [812, 375], [960, 640], [1121, 768], [1280, 800]]) {
      await setViewport(width, height);
      await runInPage(checkChartLayout, width, tab);
    }
    if (tab === "flow") {
      await runInPage(() => {
        window.__pwMenuAction("toggle-mask");
        const flow = $(".flow-stage").textContent;
        check(flow.includes("¥ ••••••") && !/¥\s*\d/.test(flow), "流向图未隐藏金额");
        window.__pwMenuAction("toggle-mask");
      });
      break;
    }
    await runInPage(checkTrendKeys, tab === "overview");
    if (tab === "expenses") await runInPage(async () => {
      const { state, appActions } = await import("/js/state.js");
      state.expenseFilterMonth = window.testCalendar.today.slice(0, 7);
      await appActions.navigate("expenses");
    });
    await runInPage(() => $(".donut-legend-item").focus());
    for (const [key, code, keyCode] of [["Enter", "Enter", 13], [" ", "Space", 32]]) {
      for (const type of ["keyDown", "keyUp"]) {
        await driver.sendCommand("Input.dispatchKeyEvent", {
          type, key, code, windowsVirtualKeyCode: keyCode,
          text: type === "keyDown" ? String.fromCharCode(keyCode) : "",
        });
      }
      await runInPage(async (pressed) => {
        await until(() => $(".donut-legend-item")?.getAttribute("aria-pressed") === pressed, "图例未完成选择 " + pressed);
        const button = $(".donut-legend-item");
        check(document.activeElement === button, "图例焦点恢复失败");
        check(button.getAttribute("aria-pressed") === pressed, "图例键盘选择失败 " + pressed);
      }, String(key === "Enter"));
    }
    if (tab === "expenses") await runInPage(seedChartFixtures, "expenses");
    await runInPage(checkChartMask);
    nativeTheme.themeSource = "light";
    await runInPage(async () => {
      await until(() => document.documentElement.dataset.theme === "light", "图表未跟随系统外观");
      check(getComputedStyle($(".chart-tick")).fill === "rgb(94, 118, 115)", "浅色轴字未使用图表色");
    });
    nativeTheme.themeSource = "dark";
    await runInPage(async () => {
      await until(() => document.documentElement.dataset.theme === "dark", "图表未切回深色");
      check(getComputedStyle($(".chart-tick")).fill === "rgb(157, 183, 179)", "深色轴字未使用图表色");
    });
    console.log("PASS  图表布局、键盘、点击、读屏数值及防窥", tab);
  }
  await runInPage(() => {
    const node = $(".flow-node");
    $("#btn-reset-flow").click();
    const x = node.offsetLeft;
    node.focus();
    check($(".flow-edge.is-highlight") && $(".flow-edge.is-inactive"), "流向图缺少焦点或静态区分");
    const move = (key) => node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    move("ArrowRight");
    check(node.offsetLeft > x, "方向键无法移动节点");
    move("Home");
    check(node.offsetLeft === x, "节点未复位");
    move("ArrowLeft");
    $("#btn-reset-flow").click();
    check(node.offsetLeft === x, "重置布局未生效");
  });
  for (const value of ["no-preference", "reduce"]) {
    await driver.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
    await runInPage(async (reduced) => {
      await until(() => getComputedStyle($(".flow-pulse-core")).visibility === (reduced ? "hidden" : "visible"),
        "未响应系统动效变化");
    }, value === "reduce");
  }
  driver.detach();
  console.log("PASS  流向图键盘移动与动态切换减少动效");
}

function checkDetailLayout(tab, width) {
  const screen = tab + " " + width;
  const root = $("#tab-content");
  check(document.documentElement.scrollWidth <= innerWidth + 1, "页面超宽 " + screen);
  check(root.scrollHeight <= root.clientHeight + 1 || getComputedStyle(root).overflowY !== "hidden",
    "明细被定高容器裁切 " + screen);
  if (tab !== "accounts") {
    const list = $(tab === "expenses" ? ".journal-list" : ".item-list");
    check(list?.offsetHeight > 0 && list.scrollWidth <= list.clientWidth + 1, "明细列表不可见或溢出 " + screen);
  }
  for (const el of root.querySelectorAll(".card, .metric-big, .account-row, .account-main, .acc-group-head, " +
      ".scroll-box-accounts, .bar-compare-head, .journal-line, .item-list article, .item-actions")) {
    check(el.scrollWidth <= el.clientWidth + 1, "长名称或金额溢出 " + el.classList[0] + " " + screen);
  }
  const controls = [...root.querySelectorAll("button, input, select")].filter((el) => el.offsetWidth && !el.disabled);
  check(controls.some((el) => el.matches("[data-edit-fund], [data-edit-exp], [data-item-action=edit]")),
    "缺少编辑入口 " + screen);
  for (const el of controls) {
    check(el.textContent.trim() || el.getAttribute("aria-label") || el.title, "控件没有名称 " + screen + " " + (el.id || el.className));
    const box = el.getBoundingClientRect();
    check(box.left >= 0 && box.right <= width + 1, "操作列不在可视范围 " + screen + " " + (el.id || el.className));
    if (width <= 820) check(box.width >= 44 && box.height >= 44, "明细热区不足 " + (el.id || el.className) + " " + screen);
    el.focus();
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    check(el === document.activeElement && el.contains(hit), "焦点被遮挡 " + (el.id || el.className) + " " + screen + " " + (hit?.className || hit?.tagName) + " " + Math.round(rect.y));
    if (el.matches(".date-input-mobile")) {
      check(getComputedStyle(el).color !== "rgba(0, 0, 0, 0)", "空日期框聚焦时仍透明");
    }
  }
  if (width <= 820) {
    for (const group of root.querySelectorAll(".account-actions, .mobile-record-actions, .filter-group, .segmented")) {
      if (group.offsetWidth) check(parseFloat(getComputedStyle(group).columnGap) >= 8, "触控间距不足 " + screen);
    }
  }
}

function checkEntryLayout(formId) {
  const panel = $(".modal-panel");
  check(panel && $(formId)?.offsetWidth && panel.contains(document.activeElement), "录入弹窗未接管焦点 " + formId);
  if (formId === "#quick-form") panel.querySelectorAll("details").forEach(el => el.open = true);
  check(panel.scrollWidth <= panel.clientWidth + 1, "录入弹窗溢出 " + formId);
  for (const field of panel.querySelectorAll("input, select, textarea")) {
    const label = field.labels[0];
    check((label?.textContent.trim() && label.control === field) || field.getAttribute("aria-label")?.trim(), "录入字段未关联标签 " + formId + " " + field.name);
    for (const id of (field.getAttribute("aria-labelledby") || "").split(" ").filter(Boolean)) {
      check(document.getElementById(id)?.textContent.trim(), "盘点字段缺少账户名或项目名");
    }
  }
  for (const el of panel.querySelectorAll("button, input, select, textarea")) {
    if (!el.offsetWidth || el.disabled) continue;
    const target = el.type === "checkbox" ? el.labels[0] : el;
    if (innerWidth <= 820) {
      check(target.offsetWidth >= 44 && target.offsetHeight >= 44, "弹窗热区不足 " + formId + " " + el.id);
    }
    el.focus();
    const r = el.getBoundingClientRect();
    check(el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
      "弹窗控件不可达 " + formId + " " + (el.id || el.name || Object.keys(el.dataset)[0]));
  }
}

function checkTextSize(selector) {
  const root = $(selector);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (walker.currentNode.textContent.trim() && el.getClientRects().length && !el.closest("svg")) {
      check(parseFloat(getComputedStyle(el).fontSize) >= 12, "辅助文字小于 12px " + selector + " " + el.className);
    }
  }
}

async function checkDetailFilters(tab, action) {
  const count = () => [...document.querySelectorAll(action)].filter((el) => el.offsetWidth).length;
  const total = count();
  check(total === (tab === "accounts" ? 3 : tab === "expenses" && window.testCalendar.today.endsWith("-01") ? 1 : 10),
    "明细首屏数量错误 " + tab + " " + total);
  const press = async (selector, expected, attribute = "aria-pressed", value = "true") => {
    $(selector).focus();
    $(selector).click();
    await until(() => count() === expected && $(selector)?.getAttribute(attribute) === value &&
      !$("[aria-busy=true]"), "筛选未生效 " + selector);
    check(count() === expected && document.activeElement === $(selector) && $(selector).getAttribute(attribute) === value,
      "筛选数量、焦点或选中状态错误 " + selector);
  };
  if (tab === "accounts") {
    await press("[data-toggle-group=stock]", 2, "aria-expanded", "false");
    await press("[data-toggle-group=stock]", total, "aria-expanded");
    await press("[data-acc-cat=cash]", 1);
    await press("[data-acc-cat=all]", total);
  }
  if (tab === "expenses" || tab === "wool") {
    const range = tab === "expenses" ? "data-exp-range" : "data-wool-range";
    await press("[" + range + "=today]", 1);
    const picker = "#" + (tab === "expenses" ? "expense" : "wool") + "-date-picker";
    $(picker).focus();
    $(picker).value = window.testCalendar.yesterday;
    $(picker).dispatchEvent(new Event("change", { bubbles: true }));
    await until(() => count() === 10 && !$("[aria-busy=true]"), "指定日期筛选未完成 " + tab);
    check(document.activeElement === $(picker), "指定日期筛选失败 " + tab);
    if (tab === "expenses" && window.testCalendar.today.endsWith("-01")) {
      $("#expense-month-picker").value = window.testCalendar.today.slice(0, 7);
      $("#expense-month-picker").dispatchEvent(new Event("change", { bubbles: true }));
      await until(() => count() === 1, "月初未恢复本月记录");
    }
    await press(tab === "expenses" ? "[data-exp-range=month]" : "[data-wool-range=all]", total);
    if (tab === "wool") {
      await press("[data-wool-status=pending]", 1);
      await press("[data-wool-status=all]", total);
    }
  }
  const search = () => $("[data-search-input]");
  search().focus();
  search().dispatchEvent(new CompositionEvent("compositionstart"));
  search().value = "样本";
  search().dispatchEvent(new Event("input"));
  check(count() === total, "输入法组词期间提前筛选 " + tab);
  // On the first day of a month both the full list and the search result
  // contain one row. Wait for Vue's committed query as well as the row count.
  const { state } = await import("/js/state.js");
  const searched = value => tab !== "expenses" || state.expenseSearch === value;
  search().dispatchEvent(new CompositionEvent("compositionend"));
  await until(() => searched("样本") && count() === 1 && !$("[aria-busy=true]"), "搜索未完成 " + tab);
  check(count() === 1 && document.activeElement === search() && search().selectionStart === 2, "搜索丢失焦点或光标 " + tab);
  search().value = "";
  search().dispatchEvent(new Event("input"));
  await until(() => searched("") && count() === total && !$("[aria-busy=true]"), "清除搜索未恢复列表 " + tab);
}

async function checkDetailMask(tab, edit) {
  $("#btn-toggle-mask").click();
  const content = $("#tab-content").textContent;
  check(content.includes("¥ ••••••") && !/¥\s*\d/.test(content), "明细或隐藏表格泄露了金额 " + tab);
  if (tab === "accounts") check(!/4\.3210|1000 份/.test($(".quote-meta").textContent), "持仓与净值未遮盖");
  const button = [...document.querySelectorAll(edit)].find((el) => el.offsetWidth);
  button.focus();
  button.click();
  // Let the dialog assign its initial focus before simulating the user's next action.
  await until(() => $(".modal-panel")?.contains(document.activeElement), "弹窗未就绪 " + tab);
  await Promise.resolve();
  check(!/¥\s*\d/.test($(".modal-panel").textContent), "弹窗预览未防窥 " + tab);
  const field = [...document.querySelectorAll('.modal-panel input[name$="_yuan"]')].find(el => el.offsetWidth && el.value);
  const hidden = () => getComputedStyle(field).webkitTextSecurity === "disc" || /^•+$/.test(field.value);
  check(field && hidden(), "预填金额未遮盖 " + tab);
  const original = field.value;
  field.focus();
  await until(() => field === document.activeElement && !hidden() && field.value && Number.isFinite(Number(field.value)),
    "编辑时无法核对原金额 " + tab + " " + field.name);
  check(/^•+$/.test(original) || field.value === original, "聚焦时改变了金额 " + tab);
  $("#modal-close").focus();
  await until(() => hidden() && field.value === original, "移开焦点后未恢复防窥 " + tab + " " + field.name);
}

async function pressKey(key, shift = false) {
  const windowsVirtualKeyCode = { Enter: 13, Escape: 27, Tab: 9, ArrowLeft: 37, ArrowRight: 39,
    "/": 191, m: 77 }[key] ?? key.charCodeAt(0);
  const code = { "/": "Slash", m: "KeyM" }[key] ?? (/^\d$/.test(key) ? "Digit" + key : key);
  const text = key === "Enter" ? "\r" : key.length === 1 ? key : "";
  for (const type of ["keyDown", "keyUp"]) {
    await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
      type, key, code, windowsVirtualKeyCode, modifiers: shift ? 8 : 0,
      text: type === "keyDown" ? text : "",
    });
  }
}

async function checkReturn(selector) {
  await runInPage(async (selector) => {
    await until(() => !$("#modal-bg") && !$(".confirm-backdrop"), "对话框未关闭 " + selector);
    check(document.activeElement.matches(selector) && !$("#app").inert, "键盘未回到原操作 " + selector);
    check(document.activeElement.matches(":focus-visible") && getComputedStyle(document.activeElement).outlineStyle !== "none",
      "返回焦点不可见 " + selector);
  }, selector);
}

async function checkEditCancel(edit, form, field, dirty) {
  await runInPage((selector) => {
    [...document.querySelectorAll(selector)].find((el) => el.offsetWidth).focus();
  }, edit);
  await pressKey("Enter");
  await runInPage(checkEntryLayout, form);
  await runInPage(checkTextSize, ".modal-panel");
  if (dirty) {
    await runInPage((selector) => {
      const input = $(selector);
      input.labels[0].click();
      check(document.activeElement === input, "标签没有聚焦字段 " + selector);
      input.value = "临时改动";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      $("#modal-cancel").click();
      check(document.activeElement === $("[data-confirm-cancel]"), "放弃修改应默认继续编辑");
    }, field);
    await pressKey("Escape");
    await runInPage(async (selector) => {
      await until(() => !$(".confirm-backdrop"), "未返回表单");
      check($(selector).value === "临时改动", "返回时未保留草稿");
    }, field);
    await pressKey("Escape");
    await pressKey("Tab");
    await runInPage(() => check(document.activeElement === $("[data-confirm-ok]"), "Tab 未到达放弃按钮"));
    await pressKey("Enter");
  } else {
    await pressKey("Escape");
  }
  await checkReturn(edit);
  await runInPage(() => check(!$("#tab-content").textContent.includes("临时改动"), "取消编辑后记录被修改"));
}

async function checkDetails() {
  const driver = win.webContents.debugger;
  driver.attach();
  await driver.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  await runInPage(async () => {
    await until(() => !$(".toast"), "图表测试提示未消失");
  });
  for (const [tab, kind, form, field] of [
    ["accounts", "fund", "#fund-form", "#fund-name-input"],
    ["expenses", "exp", "#expense-form", "#entry-note"],
    ["wool", "wool", "#wool-form", "#wool-form [name=item_name]"],
    ["stockpile", "stock", "#stockpile-form", "#stockpile-form [name=name]"],
  ]) {
    const items = tab === "wool" || tab === "stockpile";
    const edit = items ? "[data-item='1'] [data-item-action=edit]" : "[data-edit-" + kind + "='1']";
    const del = items ? "[data-item='1'] [data-item-action=delete]" : "[data-del-" + kind + "='1']";
    await runInPage(async (name) => {
      const { state } = await import("/js/state.js");
      if (name === "expenses") state.expenseFilterMonth = window.testCalendar.today.slice(0, 7);
      await window.__pwMenuAction("tab", name);
      await until(() => state.activeTab === name, "菜单未切换 " + name);
    }, tab);
    if (tab === "stockpile" || tab === "accounts") {
      await runInPage(seedDetailFixtures);
      await runInPage(async () => (await import("/js/state.js")).appActions.renderMainApp());
    }
    for (const [width, height] of [[320, 640], [375, 812], [768, 1024], [812, 375], [960, 640], [1121, 768], [1280, 800]]) {
      await setViewport(width, height);
      await runInPage(checkDetailLayout, tab, width);
      await runInPage(checkTextSize, "#tab-content");
      if (width !== 320 && width !== 960) continue;
      await runInPage(checkDetailFilters, tab, items ? "[data-item-action=edit]" : "[data-edit-" + kind + "]");
      await checkEditCancel(edit, form, field, width === 320);
      await runInPage((selector) => {
        [...document.querySelectorAll(selector)].find((el) => el.offsetWidth).focus();
      }, del);
      await pressKey("Enter");
      await runInPage(() => {
        check(document.activeElement === $("[data-confirm-cancel]"), "删除应默认取消");
        check($(".confirm-panel").scrollWidth <= $(".confirm-panel").clientWidth + 1, "长名称撑宽确认框");
      });
      await pressKey("Escape");
      await checkReturn(del);
      await runInPage(checkDetailMask, tab, edit);
      await pressKey("Escape");
      await checkReturn(edit);
      await runInPage(() => $("#btn-toggle-mask").click());
      if (width === 320 && tab === "accounts") {
        await checkEditCancel("[data-edit-credit='1']", "#credit-form", "#credit-form [name=card_alias]", true);
        await runInPage(() => {
          $("#btn-add-fund").focus();
          $("#btn-add-fund").click();
          $('[data-fund-mode="batch"]').click();
        });
        await runInPage(checkEntryLayout, "#fund-batch-form");
        await runInPage(() => {
          const text = $("#fund-batch-text");
          text.value = "未提交的模拟草稿";
          text.dispatchEvent(new Event("input", { bubbles: true }));
          $("#batch-cancel").click();
          check(document.activeElement === $("[data-confirm-cancel]"), "批量取消绕过了草稿确认");
          $("[data-confirm-ok]").click();
        });
        await checkReturn("#btn-add-fund");
      }
      if (width === 320 && (tab === "accounts" || tab === "expenses")) {
        const [button, entry] = tab === "accounts" ? ["#acc-quick-btn", "#quick-form"] : ["#btn-set-budget", "#budget-form"];
        if (tab === "accounts") {
          await runInPage((button) => { $(button).focus(); $(button).click(); }, button);
        } else {
          await runInPage(checkDetailMask, tab, button);
        }
        await runInPage(checkEntryLayout, entry);
        await runInPage(checkTextSize, ".modal-panel");
        await pressKey("Escape");
        await checkReturn(button);
        if (tab !== "accounts") await runInPage(() => $("#btn-toggle-mask").click());
      }
    }
    console.log("PASS  明细布局、筛选、录入标签、键盘取消及防窥", tab);
  }
  driver.detach();
}

async function setViewport(width, height) {
  win.webContents.enableDeviceEmulation({
    screenPosition: width <= 812 ? "mobile" : "desktop",
    screenSize: { width, height }, viewSize: { width, height },
    viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, scale: 1,
  });
  await runInPage(async (width) => {
    await until(() => Math.abs(innerWidth - width) <= 1, "测试视口未生效 " + width);
    await until(() => !$(".flow-node") || Boolean($(".flow-node").style.left) === (width > 820),
      "流向图布局未切换 " + width);
  }, width);
}

async function runChecks() {
  await listenForTests(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { main, connect, menu, remote } = await checkDesktopShell(origin);
  nativeTheme.themeSource = "light";
  win = new BrowserWindow({
    ...connect, show: false,
    webPreferences: { partition: "entry-test", backgroundThrottling: false },
  });
  await checkEntryPages(win, runInPage, pressKey, setViewport);
  const entryWindow = win;

  await checkNativeWindows({ main, connect, remote, origin });
  nativeTheme.themeSource = "light";
  win = new BrowserWindow({
    ...main, show: false,
    webPreferences: { partition: "ui-test", backgroundThrottling: false },
  });
  entryWindow.destroy();
  win.setMenu(menu);
  const initialSize = win.getContentSize();
  win.setSize(main.minWidth, main.minHeight);
  const minimumSize = win.getContentSize();
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(origin + "/") && !details.url.startsWith("data:") });
  });
  let pageErrors = 0;
  win.webContents.on("console-message", (event) => {
    if (event.level === "error") pageErrors++;
  });
  await win.loadURL(origin);
  await runInPage(checkLanguage);
  await win.loadURL(origin);
  await runInPage(checkRegistration);
  console.log("PASS  注册与空账本");
  await runInPage(async () => {
    $("#find-ledger").click();
    const search = $("#ledger-search");
    search.value = "financial review";
    search.dispatchEvent(new Event("input", {bubbles:true}));
    check($(".command-list button")?.textContent.includes("财务复盘"), "英文查找中文页面失败");
    $("#modal-close").click();
    await until(() => !$("#modal-bg"), "搜索框未关闭");
  });
  for (const width of [1280, 320]) {
    await setViewport(width, 800);
    await runInPage(checkEnglishViews);
    console.log("PASS  English views, forms and calendar", width);
  }
  await runInPage(checkPlatformModules);
  console.log("PASS  浏览器实际导入中文解析器与可选桥、合成样例及无桥接回退");
  for (const [width, height] of [initialSize, minimumSize]) {
    await setViewport(width, height);
    await runInPage(checkLayout, width);
    console.log("PASS  桌面实际内容区", width, "×", height);
  }
  for (const [width, height] of [[1280, 800], [960, 640], [812, 375], [768, 1024], [320, 640], [375, 812]]) {
    await setViewport(width, height);
    await runInPage(checkLayout, width);
    console.log("PASS ", width, "×", height);
  }
  // Offscreen rendering acknowledges touch frames even though the test window
  // is hidden. A regular hidden BrowserWindow may suspend compositor input.
  const desktop = win;
  win = new BrowserWindow({width:1280, height:800, useContentSize:true, show:false,
    webPreferences: {partition:"ui-test", offscreen:true, backgroundThrottling:false}});
  try {
    await win.loadURL(origin);
    await runInPage(async () => until(() => $(".balance-band"), "桌面测试未进入总览"));
    await checkDesktopNavigation(win, new BrowserWindow({show:false,
      webPreferences:{partition:"ui-test",backgroundThrottling:false}}), runInPage);
    await setViewport(375,812);
    await checkPhoneTaps(win, runInPage);
  } finally {
    win.destroy();
    win = desktop;
  }
  await runInPage(async () => {
    const {appActions} = await import("/js/state.js");
    check(await appActions.refreshDashboard(), "未重新加载测试账本");
  });
  const navigation = readFileSync(new URL("../tests/mobile-navigation.browser.js", import.meta.url), "utf8");
  const stress = await win.webContents.executeJavaScript(navigation);
  console.log("PASS  连续切页、更多、重试、返回与草稿", stress);
  await runInPage(async () => {
    const { appActions } = await import("/js/state.js");
    check(await appActions.navigate("overview"), "无法返回总览");
  });
  await runInPage(checkSettings);
  console.log("PASS  响应式布局与设置弹窗");
  nativeTheme.themeSource = "dark";
  await runInPage(async () => {
    await until(() => document.documentElement.dataset.theme === "dark", "未跟随系统切换");
    check($('meta[name="theme-color"]').content === "#0b0f17", "系统深色未同步");
  });
  await runInPage(() => $("#btn-quick-checkin").click());
  for (const [distance, end] of [[100, "touchcancel"], [82, "touchend"]]) {
    await runInPage(dragSheet, distance, end);
    await runInPage(() => check(!$(".modal-backdrop.is-closing"), "手势取消或距离不足时误关抽屉"));
  }
  await runInPage(dragSheet, 100);
  await runInPage(checkFirstSnapshot);
  // 一次补录、两次单独更新。盘点内勾选归档走 quick-balances，不应另发快照请求。
  let snapshotWrites = 0;
  const countSnapshots = (request) => {
    if (request.method === "POST" && request.url === "/api/snapshots") snapshotWrites++;
  };
  server.on("request", countSnapshots);
  await checkDailyFlow(win, runInPage, setViewport, pressKey, dragSheet, async (width, height, verify) => {
    // A separate renderer exercises persistence without losing the hidden keyboard target on reload.
    const editing = win;
    win = new BrowserWindow({ ...main, show: false,
      webPreferences: { partition: "ui-test", backgroundThrottling: false } });
    try {
      await win.loadURL(origin);
      await setViewport(width, height);
      await verify();
    } finally {
      win.destroy();
      win = editing;
    }
  });
  server.off("request", countSnapshots);
  assert.equal(snapshotWrites, 3, "菜单绕过弹窗保护或并发重复保存快照");
  console.log("PASS  弹窗期间拦截菜单、按钮与菜单同时归档只提交一次");
  await checkCharts();
  await checkDetails();
  await setViewport(375, 812);
  await checkPwaInstall(runInPage);
  assert.equal(pageErrors, 0, "渲染进程出现错误");
  console.log("PASS  注册、6 个视口、外观、弹窗、下滑、快照、防窥及 5 个菜单页面");
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  await checkPwaOffline(win, origin, runInPage, setViewport);
  win.destroy();
}

// Electron 需要先结束入口模块求值，才能触发 ready。为多窗口加载及 Windows 断网重试留出时间。
setTimeout(() => {
  console.error("FAIL  界面测试超过 90 秒");
  app.exit(1);
}, 90000).unref();
app.whenReady().then(runChecks).then(() => app.exit(0)).catch((error) => {
  console.error("FAIL", error.message, error.stack?.split("\n").slice(1,3).join(" "));
  app.exit(1);
});
