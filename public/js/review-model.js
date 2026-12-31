import { t } from "./i18n.js";

// The server validates the same card IDs the overview can switch on and off.
export const homeCards = {
  get cash() { return t("overview.availableCash"); }, get budget() { return t("layout.budgetLeft"); }, get debt() { return t("overview.currentLiabilities"); }, get investments() { return t("overview.investments"); },
  get agenda() { return t("overview.comingUp"); }, get alerts() { return t("layout.rewardAndInventoryAlerts"); }, get goals() { return t("layout.goalProgress"); },
  get charts() { return t("layout.trendAndAssetMix"); }, get recent() { return t("overview.recentSpending"); }, get extras() { return t("layout.budgetAndOtherRecords"); },
};

// A report's categories and order must not depend on the active translation.
export const reviewKeys = Object.freeze([
  "income", "spending", "investment", "funding", "stock", "switch", "premium", "adjustment",
]);

function reviewMessages(prefix) {
  const labels = {};
  for (const key of reviewKeys) {
    Object.defineProperty(labels, key, { enumerable:true, get:() => t(prefix + "." + key) });
  }
  return labels;
}

export const reviewLabels = reviewMessages("group");
export const reviewNotes = reviewMessages("note");
