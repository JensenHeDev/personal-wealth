import { currentLanguage, preferenceOf, resolveLanguage, t } from "./i18n.js";

const storageKey = "pw_language";
let preference = "system";
try { preference = preferenceOf(localStorage.getItem(storageKey)); } catch { /* session only */ }

export function languagePicker(id) {
  return `<label class="language-picker" for="${id}">
    <span data-msg="language.name"></span>
    <select class="select" id="${id}" data-language>
      <option value="system" data-msg="language.system"></option>
      <option value="zh-CN" lang="zh-CN">简体中文</option>
      <option value="en" lang="en">English</option>
    </select>
  </label>`;
}

// Only author-marked strings are translated. Never walk arbitrary text nodes,
// rebuild a form, or copy field values (including passwords) into storage.
export function applyMessages(root) {
  for (const el of root.querySelectorAll("[data-msg]")) {
    if (el.matches('form[data-submitting="1"] button[type="submit"]')) continue;
    const value = t(el.dataset.msg, el.dataset);
    if (el.textContent !== value) el.textContent = value;
  }
  for (const attr of ["aria-label","title","placeholder"]) {
    for (const el of root.querySelectorAll("[data-msg-" + attr + "]")) {
      el.setAttribute(attr, t(el.getAttribute("data-msg-" + attr)));
    }
  }
  for (const select of root.querySelectorAll("select[data-language]")) select.value = preference;
  for (const link of root.querySelectorAll("a[data-export-csv]")) {
    link.href = "/api/export?format=csv&lang=" + currentLanguage();
  }
}

function applyLanguage() {
  const language = resolveLanguage(preference, navigator.language);
  const changed = currentLanguage() !== language;
  document.documentElement.lang = language;
  applyMessages(document);
  if (changed) window.dispatchEvent(new Event("ledger-language-change"));
}

export function initLanguage(notify) {
  applyLanguage();
  window.addEventListener("ledger-language-unsaved", () => notify(t("language.unsaved"), true));
  window.addEventListener("languagechange", () => {
    if (preference === "system") applyLanguage();
  });
  window.addEventListener("storage", event => {
    if (event.key !== storageKey && event.key !== null) return;
    preference = preferenceOf(event.newValue);
    applyLanguage();
  });
  document.addEventListener("change", event => {
    if (!event.target.matches("select[data-language]")) return;
    preference = preferenceOf(event.target.value);
    applyLanguage();
    try { localStorage.setItem(storageKey, preference); }
    catch { notify(t("language.unsaved"), true); }
  });
}
