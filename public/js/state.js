import { journalDefaults } from "./ledger.js";

function resolveThemePreference() {
  const saved = localStorage.getItem("pw_theme");
  if (saved === "dark" || saved === "light" || saved === "system") return saved;
  return "system";
}

function resolveEffectiveTheme(pref) {
  if (pref === "dark" || pref === "light") return pref;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  window.dispatchEvent?.(new Event("ledger-theme-change"));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "dark" ? "#0b0f17" : "#f5f6f8");
  }
}

export const SNAPSHOT_PAGE_SIZE = 10;

const initialState = () => ({
  authChecked: false,
  authenticated: false,
  allowRegistration: true,
  hasAnyUser: false,
  authMode: "login",
  activeTab: "overview",
  reviewPeriod: "",
  billFilter: "open",
  masked: localStorage.getItem("pw_masked") === "1",
  themePreference: resolveThemePreference(),
  theme: resolveEffectiveTheme(resolveThemePreference()),
  woolFilterDate: "",
  woolQuickRange: "all", // all | today | 7d | 30d | date
  woolStatusFilter: "all", // all | pending | sold
  woolSearch: "",
  woolPage: 1,
  ...journalDefaults(),
  stockpileSearch: "",
  stockpilePage: 1,
  accountCategoryFilter: "all", // all | stock | fund | cash
  accountsFundSearch: "",
  accountsFundPage: 1,
  investmentId: null,
  investmentDay: "",
  collapsedAccountGroups: {},
  accountsCreditsExpanded: false,
  chartRange: "30", // 14 | 30 | 90 | all
  snapshotRange: "7", // 7 | 30 | all | month
  snapshotMonth: "",
  snapshotPage: 1,
  dashboard: null,
});

export const state = initialState();
export function resetSession() {
  const { authChecked, allowRegistration, hasAnyUser, authMode, theme, masked } = state;
  Object.assign(state, initialState(), { authChecked, allowRegistration, hasAnyUser, authMode, theme, masked });
}

applyTheme(state.theme);

if (typeof window !== "undefined" && window.matchMedia) {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onSystemThemeChange = () => {
    if (state.themePreference !== "system") return;
    const next = mq.matches ? "dark" : "light";
    if (next !== state.theme) {
      state.theme = next;
      applyTheme(state.theme);
    }
  };
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onSystemThemeChange);
  } else if (typeof mq.addListener === "function") {
    mq.addListener(onSystemThemeChange);
  }
}

const effectCleanups = {
  authField: null,
  heroSpatial: null,
  flowGraph: null,
};

export function setEffectCleanup(key, fn) {
  if (effectCleanups[key]) {
    effectCleanups[key]();
  }
  effectCleanups[key] = fn || null;
}

export function cleanupViewEffects() {
  for (const key of Object.keys(effectCleanups)) {
    if (effectCleanups[key]) {
      effectCleanups[key]();
      effectCleanups[key] = null;
    }
  }
}

export const appActions = {
  render: () => {},
  renderMainApp: () => {},
  installDashboard: () => {},
  refreshDashboard: async () => {},
  refreshPage: async () => {},
  navigate: async () => {},
  loadRoute: async () => {},
  toggleValuationMode: async () => {},
};

export function setThemePreference(pref) {
  const normalized = pref === "dark" || pref === "light" || pref === "system" ? pref : "system";
  state.themePreference = normalized;
  state.theme = resolveEffectiveTheme(normalized);
  if (normalized === "system") {
    localStorage.removeItem("pw_theme");
  } else {
    localStorage.setItem("pw_theme", normalized);
  }
  applyTheme(state.theme);
}

export function toggleTheme() {
  setThemePreference(state.theme === "dark" ? "light" : "dark");
}
