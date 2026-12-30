export const VALID_CREDIT_CATEGORIES = ["credit_card", "huabei", "baitiao", "other"];
export const VALID_FUND_CATEGORIES = ["stock", "fund", "debit_card", "wechat_pay", "other"];
export function containsFullCardNumber(text) {
  const digitsOnly = String(text || "").replace(/[\s-]/g, "");
  return /\d{12,19}/.test(digitsOnly);
}
