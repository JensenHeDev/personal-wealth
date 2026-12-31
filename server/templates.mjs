import { problem } from "./messages.mjs";
import { getDb } from "./db.mjs";
import { expenseCategories, isCash } from "./cash.mjs";
import { conflict, nextRevision, planMoney, runPlanBatch, validKey } from "./planning.mjs";

export const templateFields = ["title", "kind", "amount_cents", "category", "is_large", "note"];

export function validateTemplate(t, fund, credit) {
  if (!validKey(t.template_id) || typeof t.title !== "string" || !t.title.trim() || t.title.length > 24 ||
      typeof t.note !== "string" || t.note.length > 200 || [t.note, t.title].some(s => /\d{13,}/.test(s.replace(/[ -]/g, "")))) {
    throw problem("template.fields");
  }
  if (!["expense", "income"].includes(t.kind) || !Number.isSafeInteger(t.amount_cents) || t.amount_cents <= 0 ||
      !expenseCategories.includes(t.category) || ![0, 1].includes(t.is_large) ||
      (t.kind === "income" && (t.category !== "other" || t.is_large || t.credit_id !== null))) {
    throw problem("template.values");
  }
  if ((t.fund_id !== null && (!isCash(fund) || !fund.ledger_since || t.credit_id !== null)) ||
      (t.credit_id !== null && !credit?.ledger_since)) throw problem("template.account");
}

// Persist the defaults only. Applying a template never reuses an old date,
// balance revision or transaction ID, and never creates a movement here.
export async function saveTemplate(userId, body, method) {
  const db = await getDb();
  const id = body.template_id;
  if (!validKey(id)) throw problem("template.id");
  const read = () => db.get("SELECT * FROM entry_templates WHERE user_id=? AND template_id=?", [userId, id]);
  const current = await read();
  if (!current && method !== "POST") throw conflict();
  if (method === "DELETE") {
    if (current.deleted) return { ok: true, deduplicated: true };
    if (current.revision !== body.revision) throw conflict();
    await runPlanBatch(db, [{
      sql: `UPDATE entry_templates SET deleted=1, ${nextRevision} WHERE user_id=? AND template_id=?`,
      params: [current.revision, userId, id],
    }]);
    return { ok: true };
  }
  const row = {
    template_id: id, title: String(body.title ?? "").trim(), kind: body.kind, amount_cents: planMoney(body.amount_yuan),
    category: body.kind === "income" ? "other" : body.category, is_large: body.kind === "expense" && body.is_large ? 1 : 0,
    note: String(body.note ?? "").trim(), fund_id: body.fund_id ? Number(body.fund_id) : null,
    credit_id: body.credit_id ? Number(body.credit_id) : null,
  };
  const account = (table, key) => key && db.get(`SELECT * FROM ${table} WHERE user_id=? AND id=?`, [userId, key]);
  validateTemplate(row, await account("fund_accounts", row.fund_id), await account("credit_accounts", row.credit_id));
  const matches = saved => saved && !saved.deleted && Object.keys(row).every(k => saved[k] === row[k]);
  if (matches(current)) return { ok: true, template_id: id, deduplicated: true };
  if (current && (current.deleted || method === "POST" || current.revision !== body.revision)) throw conflict();
  const fields = [...templateFields, "fund_id", "credit_id"];
  const values = fields.map(k => row[k]);
  try {
    await runPlanBatch(db, [current ? {
      sql: `UPDATE entry_templates SET ${fields.map(k => k + "=?")}, ${nextRevision} WHERE user_id=? AND template_id=?`,
      params: [...values, current.revision, userId, id],
    } : {
      sql: `INSERT INTO entry_templates (user_id,template_id,${fields}) VALUES (?,?,${fields.map(() => "?")})`,
      params: [userId, id, ...values],
    }]);
  } catch (error) {
    if (matches(await read())) return { ok: true, template_id: id, deduplicated: true };
    throw error;
  }
  return { ok: true, template_id: id };
}
