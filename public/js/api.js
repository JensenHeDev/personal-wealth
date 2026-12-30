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
  if (options.body && typeof options.body === "object") {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(options.body);
  }

  const res = await fetch(url, {
    ...options,
    method,
    headers,
    credentials: "same-origin",
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.status = res.status;
    throw err;
  }
  // Notify sibling tabs only after the server acknowledges a mutation.
  // No form contents, identifiers or account data leave this page.
  if (method !== "GET" && ledgerOwner && !url.startsWith("/api/auth/")) {
    window.dispatchEvent(new Event("ledger-write"));
  }
  return data;
}
