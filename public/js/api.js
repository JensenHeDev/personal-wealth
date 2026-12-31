export const newBusinessId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  n => n.toString(16).padStart(2, "0")).join("");

let activeModalRequestKey = "";
let ledgerOwner;

export function setLedgerOwner(id) {
  ledgerOwner = id;
}

export function resetModalRequestKey() {
  activeModalRequestKey = `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

export function clearModalRequestKey() {
  activeModalRequestKey = "";
}

export async function apiFetch(url, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = {
    ...(options.headers || {}),
  };
  if (ledgerOwner && !url.startsWith("/api/auth/")) headers["X-Ledger-Owner"] = String(ledgerOwner);
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    headers["X-Requested-With"] = "PersonalWealth";
  }
  if (method === "POST" && activeModalRequestKey && !headers["X-Idempotency-Key"]) {
    headers["X-Idempotency-Key"] = `${method}:${url}:${activeModalRequestKey}`;
  }
  let body = options.body;
  if (body && typeof body === "object") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }

  const res = await fetch(url, {
    ...options,
    body,
    method,
    headers,
    credentials: "same-origin",
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `请求失败 (${res.status})`);
    err.status = res.status;
    throw err;
  }
  // A proxy can return a login page or a truncated response with HTTP 200.
  // The older upload handshake returns a descriptor instead of an ok flag.
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("服务响应无效，请核对账本后重试");
  const upload = url === "/api/import/start" && typeof data.upload === "string" &&
    Number.isSafeInteger(data.partBytes) && data.partBytes > 0 && Array.isArray(data.received);
  if (method !== "GET" && data.ok !== true && !upload) throw Error("未收到保存确认，请先核对账本");
  // Notify sibling tabs only after the server acknowledges a mutation.
  // No form contents, identifiers or account data leave this page.
  if (method !== "GET" && ledgerOwner && !url.startsWith("/api/auth/")) {
    window.dispatchEvent(new Event("ledger-write"));
  }
  return data;
}
