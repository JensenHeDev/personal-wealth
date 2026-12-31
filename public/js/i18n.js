import { csv } from "./locales/csv.js";
import { statement } from "./locales/statement.js";
import { forms } from "./locales/forms.js";
import { entry } from "./locales/entry.js";
import { views } from "./locales/views.js";
import { review } from "./locales/review.js";
import { report } from "./locales/report.js";
import { navigation } from "./locales/navigation.js";
import { common } from "./locales/common.js";
import { settings } from "./locales/settings.js";

// The first column preserves the public API's original Simplified Chinese default.
export const catalogs = [csv, statement, forms, entry, views, common, settings, review, report, navigation];
const messages = Object.assign(Object.create(null), ...catalogs);

export const preferenceOf = value => value === "en" || value === "zh-CN" ? value : "system";

export function resolveLanguage(preference, systemLanguage) {
  const selected = preferenceOf(preference);
  if (selected !== "system") return selected;
  return /^zh(?:-|$)/i.test(systemLanguage || "") ? "zh-CN" : "en";
}

export function translator(language) {
  const column = language === "en" ? 1 : 0;
  return (key, params = {}) => {
    const message = messages[key]?.[column];
    if (!message) throw new Error("Unknown message " + key);
    return message.replace(/\{(\w+)\}/g, (_, name) => {
      if (!Object.hasOwn(params, name)) throw new Error("Missing " + key + "." + name);
      return String(params[name]);
    });
  };
}

// No mutable process-wide locale. Server code passes an explicit translator.
const chinese = translator("zh-CN");
const english = translator("en");
export const currentLanguage = () => globalThis.document?.documentElement?.lang === "en" ? "en" : "zh-CN";
export const t = (key, params) => (currentLanguage() === "en" ? english : chinese)(key, params);
