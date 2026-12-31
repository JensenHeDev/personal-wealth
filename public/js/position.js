import { t } from "./i18n.js";
// 份额以百万分之一为单位。沿用旧库 quote_nav_micros 的实际比例，单价一万分之一元。
export function safeInteger(value) {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error(t("forms.quantityOrAmountExceedsThe"));
  return result;
}

export function fixed(value, digits = 6) {
  const input = String(value ?? "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(input) || input.length > 24 || (input.split(".")[1]?.length ?? 0) > digits) {
    throw new Error((digits === 6 ? t("forms.units") : t("investments.unitPrice")) + `${t("forms.mustBeNonnegativeUpTo")} ` + digits + ` ${t("forms.decimalPlaces")}`);
  }
  const [whole, fraction = ""] = input.split(".");
  return safeInteger(BigInt(whole + fraction.padEnd(digits, "0")));
}

export function decimal(value, digits = 6) {
  const n = String(value).padStart(digits + 1, "0");
  return (n.slice(0, -digits) + "." + n.slice(-digits)).replace(/\.?0+$/, "");
}

// 绝对值四舍五入后恢复符号。先乘后除，中间值不经浮点数。
export function rounded(n, d) {
  if (n < 0n) return -rounded(-n, d);
  return safeInteger((n + d / 2n) / d);
}
export const marketCents = (units, price) => rounded(BigInt(units) * BigInt(price), 100000000n);

// 仅外部报价和旧库浮点数允许超过规定精度，在边界转换一次。
export function quantize(value, digits) {
  const input = String(value);
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(input);
  if (!match || !Number.isFinite(+value) || Math.abs(Number(match[3] ?? 0)) > 325) throw new Error(t("forms.invalidQuoteOrQuantity"));
  const frac = match[2] || "";
  const scale = digits + Number(match[3] || 0) - frac.length;
  const n = BigInt(match[1] + frac);
  return scale >= 0 ? safeInteger(n * 10n ** BigInt(scale)) : rounded(n, 10n ** BigInt(-scale));
}

export function valuation(units, quote) {
  const navMicros = quantize(quote.price, 4);
  if (!navMicros) throw new Error(t("forms.quotedPriceIsBelowThe"));
  const balanceCents = marketCents(units, navMicros);
  const change = quote.prevClose > 0 && quote.hasComparison !== false ? balanceCents - marketCents(units, quantize(quote.prevClose, 4)) : null;
  return { balanceCents, navMicros, changePct: Number(quote.changePct || 0),
    dailyPnlCents: change ?? 0, valueChangeCents: change };
}
