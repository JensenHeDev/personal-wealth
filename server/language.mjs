// API callers that send no preference (including "*") retain the legacy language.
// Download links cannot override the browser header, so accept an explicit choice.
export function requestLanguage(headers, query) {
  const language = query.get("lang");
  if (language === "en" || language === "zh-CN") return language;
  let selected = "zh-CN", best = 0;
  for (const entry of String(headers["accept-language"] || "").split(",")) {
    const match = /^\s*(en|zh)(?:-[a-z0-9-]+)?\s*(?:;\s*q=(0(?:\.\d+)?|1(?:\.0+)?))?\s*$/i.exec(entry);
    if (!match) continue;
    const weight = Number(match[2] ?? 1);
    if (weight > best) {
      selected = match[1].toLowerCase() === "en" ? "en" : "zh-CN";
      best = weight;
    }
  }
  return selected;
}
