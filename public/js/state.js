function resolveInitialTheme() {
  const saved = localStorage.getItem("pw_theme");
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export const SNAPSHOT_PAGE_SIZE = 10;

export const state = {
  authChecked: false,
  authenticated: false,
  allowRegistration: true,
  hasAnyUser: false,
  authMode: "login",
  activeTab: "overview", // overview | accounts | expenses | wool | stockpile
  masked: localStorage.getItem("pw_masked") === "1",
  theme: resolveInitialTheme(),
  woolFilterDate: "",
  woolQuickRange: "all", // all | today | 7d | 30d | date
  woolStatusFilter: "all", // all | pending | sold
  woolSearch: "",
  woolPage: 1,
  expenseFilterMonth: "",
  expenseFilterDate: "",
  expenseQuickRange: "month", // month | today | 7d | 14d | date
  expenseCategoryFilter: "",
  expenseSearch: "",
  expensePage: 1,
  stockpileSearch: "",
  stockpilePage: 1,
  accountCategoryFilter: "all", // all | stock | fund | cash
  accountsFundSearch: "",
  accountsFundPage: 1,
  collapsedAccountGroups: {},
  accountsCreditsExpanded: false,
  chartRange: "30", // 14 | 30 | 90 | all
  snapshotRange: "7", // 7 | 30 | all | month
  snapshotMonth: "",
  snapshotPage: 1,
  dashboard: null,
};

applyTheme(state.theme);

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
  refreshDashboard: async () => {},
  toggleValuationMode: async () => {},
};

export function toggleTheme() {
  state.theme = state.theme === "dark" ? "light" : "dark";
  localStorage.setItem("pw_theme", state.theme);
  applyTheme(state.theme);
  appActions.render();
}
