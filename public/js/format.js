import { t } from "./i18n.js";
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatMoney(cents, options = {}) {
  if (options.masked) {
    return "¥ ••••••";
  }
  const numCents = Number(cents || 0);
  const isNeg = numCents < 0;
  const isPos = numCents > 0;
  const yuan = Math.abs(Math.round(numCents)) / 100;
  const formatted = yuan.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = isNeg ? "-" : options.showSign && isPos ? "+" : "";
  return `${sign}¥${formatted}`;
}

export function centsToInputYuan(cents) {
  const num = Number(cents || 0);
  if (num === 0) return "0";
  const isNeg = num < 0;
  const abs = Math.abs(Math.round(num));
  const yuan = (abs / 100).toFixed(2).replace(/\.?0+$/, "");
  return `${isNeg ? "-" : ""}${yuan}`;
}

export function parseYuanPreviewCents(raw) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().replace(/,/g, "").replace(/^¥/, "");
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

export function pnlClass(cents) {
  const n = Number(cents || 0);
  if (n > 0) return "text-gain";
  if (n < 0) return "text-loss";
  return "";
}

export function pillClassForDelta(cents) {
  const n = Number(cents || 0);
  if (n > 0) return "pill-gain";
  if (n < 0) return "pill-loss";
  return "pill-neutral";
}

export function deltaArrow(cents) {
  const n = Number(cents || 0);
  if (n > 0) return "▲ ";
  if (n < 0) return "▼ ";
  return "";
}

export function assetShares(fundsCents, stockpileCents) {
  const funds = Math.max(0, fundsCents);
  const stockpile = Math.max(0, stockpileCents);
  const total = funds + stockpile;
  if (!total) return { fundsPct: 0, stockpilePct: 0 };
  const fundsPct = Math.round((funds / total) * 100);
  return { fundsPct, stockpilePct: 100 - fundsPct };
}

export const FUND_CATEGORY_LABELS = {
  get stock() { return t("fund.stock"); },
  get fund() { return t("fund.fund"); },
  get debit_card() { return t("fund.debit_card"); },
  get wechat_pay() { return t("fund.wechat_pay"); },
  get other() { return t("fund.other"); },
};

export const CREDIT_CATEGORY_LABELS = {
  get credit_card() { return t("credit.credit_card"); },
  get huabei() { return t("credit.huabei"); },
  get baitiao() { return t("credit.baitiao"); },
  get other() { return t("credit.other"); },
};

export const WOOL_TYPE_LABELS = {
  get instant_discount() { return t("rewardType.instant_discount"); },
  get coupon() { return t("rewardType.coupon"); },
  get resale() { return t("rewardType.resale"); },
  get cashback() { return t("rewardType.cashback"); },
  get other() { return t("rewardType.other"); },
};

export const WOOL_STATUS_LABELS = {
  get pending() { return t("rewardStatus.pending"); },
  get sold() { return t("rewardStatus.sold"); },
  get expired() { return t("rewardStatus.expired"); },
};

export const EXPENSE_CATEGORY_LABELS = {
  get dining() { return t("category.dining"); },
  get shopping() { return t("category.shopping"); },
  get transport() { return t("category.transport"); },
  get housing() { return t("category.housing"); },
  get entertainment() { return t("category.entertainment"); },
  get medical() { return t("category.medical"); },
  get social() { return t("category.social"); },
  get other() { return t("category.other"); },
};

export const COMMON_BANKS = [
  "招商银行",
  "工商银行",
  "建设银行",
  "农业银行",
  "中国银行",
  "交通银行",
  "邮储银行",
  "中信银行",
  "浦发银行",
  "兴业银行",
  "民生银行",
  "光大银行",
  "平安银行",
  "广发银行",
  "华夏银行",
  "北京银行",
  "上海银行",
  "江苏银行",
  "宁波银行",
  "南京银行",
  "杭州银行",
  "浙商银行",
  "渤海银行",
  "徽商银行",
  "成都银行",
  "微众银行",
  "网商银行",
  "汇丰银行",
  "渣打银行",
  "花旗银行",
  "美国运通",
];

export const OTHER_CREDIT_PLATFORMS = [
  "美团月付",
  "抖音月付",
  "微信分付",
  "拼多多先用后付",
  "分期乐",
  "招联好期贷",
  "度小满",
];
