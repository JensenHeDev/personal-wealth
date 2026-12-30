import { conflict, validKey } from "./planning.mjs";
import { recordCash } from "./cash.mjs";
import { settlePlan } from "./payments.mjs";

// A probe never creates a missing row. Resolve existing receipts through the
// original business validators, including reversed entries and reused IDs.
export async function syncEntry(userId, request) {
  const { owner, version, day, entry, probe } = request;
  if (owner !== Number(userId)) throw conflict();
  if (!Number.isSafeInteger(version) || version < 0 || typeof probe !== "boolean" ||
      !entry || typeof entry !== "object" || Array.isArray(entry)) throw Error("草稿无效");
  const payment = Object.hasOwn(entry, "payment_id");
  const id = payment ? entry.payment_id : entry.transaction_id;
  if (!validKey(id) || (payment ? Object.hasOwn(entry, "transaction_id") :
      !["expense","income","repayment","transfer"].includes(entry.kind) || entry.posted_on !== day)) {
    throw Error("不支持此草稿");
  }
  const write = payment ? settlePlan : recordCash;
  const receipt = await write(userId, entry, false, { version, day, probe });
  return { ...receipt, owner, requestId: id };
}
