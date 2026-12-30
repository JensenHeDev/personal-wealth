// 配置预填、历史值与手动输入共用同一规则，返回规范化地址或空串。
function serviceUrl(value) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (raw.length > 2048 || !/^https?:\/\/[^/]/i.test(raw) || /[\s\x00-\x1f\x7f\\?#@]/.test(raw)) return "";
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/\.+$/, "");
    if (!host || url.username || url.password || host === "ledger.localhost") return "";
    const address = url.href.replace(/\/+$/, "");
    return address.length <= 2048 && !/%(?![0-9a-f]{2})/i.test(address) ? address : "";
  } catch {
    return "";
  }
}

if (typeof module !== "undefined") module.exports = serviceUrl;
