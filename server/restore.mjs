import { problem } from "./messages.mjs";
import { createHash, randomUUID } from "node:crypto";
import { makeBackup, packBackup, unpackBackup, validateBackup, MAX_RESTORE_BYTES } from "./backup.mjs";
import { cleanRestoreUploads, restoredTables } from "./restore-schema.mjs";
import { restoreRows } from "./restore-rows.mjs";
import { getDashboardPayload } from "./summary.mjs";
import { getNowTimestampString } from "./money.mjs";

export const MAX_FILE_BYTES = 48 * 1024 * 1024;
export const PART_BYTES = 256 * 1024;
export const MAX_PART_BODY = Math.ceil(PART_BYTES / 3) * 4 + 1024;
const lifetime = 60 * 60 * 1000;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
function conflict(key = "restore.changed") {
  return Object.assign(problem(key), { status: 409 });
}

async function revision(db, id) {
  return (await db.get("SELECT revision FROM ledger_versions WHERE user_id=?", [id]))?.revision ?? 0;
}

// Check both ends of the multi-query read. A writer can still run after this
// check, so the write transaction compares and locks the same revision again.
export async function readExportSnapshot(db, user, conflictKey) {
  const version = await revision(db, user.id);
  const payload = await getDashboardPayload(user, undefined, "backup", undefined, db);
  if (await revision(db, user.id) !== version) throw conflict(conflictKey);
  return { payload, version };
}

export async function currentBackup(db, user) {
  const { payload, version } = await readExportSnapshot(db, user);
  return { backup:makeBackup(payload), version };
}

function differences(previous, next) {
  const collections = {};
  for (const [key, before] of Object.entries(previous.counts)) {
    const after = next[key]?.length ?? (key === "cashTransactions"
      ? next.billPayments?.filter(p => p.mode === "account").length : 0) ?? 0;
    collections[key] = {
      before, after, changed: before !== after || JSON.stringify(previous[key]) !== JSON.stringify(next[key] ?? []),
    };
  }
  const settings = ["monthlyBudgetCents", "stockpileValuationMode", "reserveCents", "homeLayout"]
    .filter(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key]));
  return { collections, settings };
}

async function start(db, id, { bytes, digest = "", resume }) {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_FILE_BYTES) throw problem("restore.size");
  if (typeof digest !== "string" || (digest && !/^[a-f0-9]{64}$/.test(digest))) throw problem("restore.digest");
  await cleanRestoreUploads(db);
  // Without Web Crypto, only the open dialog holding the original File can
  // resume. Never combine different files just because their sizes match.
  const sameFile = typeof resume === "string" && resume.length === 36;
  const existing = (digest || sameFile) && await db.get(`SELECT upload_id FROM restore_uploads
    WHERE user_id=? AND digest=? AND byte_count=? ${digest ? "" : "AND upload_id=?"}`,
    [id,digest,bytes,...(digest ? [] : [resume])]);
  const upload = existing?.upload_id ?? randomUUID();
  if (!existing) {
    await db.batch([
      { sql: "DELETE FROM restore_uploads WHERE user_id=?", params: [id] },
      { sql: `INSERT INTO restore_uploads(user_id,upload_id,byte_count,digest,expires_at)
        VALUES (?,?,?,?,?)`, params: [id,upload,bytes,digest,Date.now()+lifetime] },
    ]);
  }
  const parts = await db.all("SELECT part_no FROM restore_parts WHERE user_id=? AND upload_id=?", [id,upload]);
  return { upload, partBytes: PART_BYTES, received: parts.map(p => Number(p.part_no)) };
}

async function putPart(db, id, session, { index, encoded }) {
  const size = Number(session.byte_count);
  if (!Number.isSafeInteger(index) || index < 0 || index >= Math.ceil(size / PART_BYTES) ||
      typeof encoded !== "string") throw problem("restore.part");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length !== Math.min(PART_BYTES,size-index*PART_BYTES) || bytes.toString("base64") !== encoded)
    throw problem("restore.encoding");
  const result = await db.run(`INSERT INTO restore_parts(user_id,upload_id,part_no,encoded)
    VALUES (?,?,?,?) ON CONFLICT(user_id,upload_id,part_no) DO UPDATE SET encoded=excluded.encoded
    WHERE restore_parts.encoded=excluded.encoded`, [id,session.upload_id,index,encoded]);
  if (!result.changes) throw conflict("restore.different");
  return { ok: true, index };
}

async function assemble(db, id, session) {
  const size = Number(session.byte_count);
  const bytes = Buffer.alloc(size);
  const count = Math.ceil(size / PART_BYTES);
  // Limit each remote database response, even for a 48 MiB input.
  for (let first = 0; first < count; first += 8) {
    const parts = await db.all(`SELECT part_no,encoded FROM restore_parts
      WHERE user_id=? AND upload_id=? AND part_no>=? ORDER BY part_no LIMIT 8`,
      [id,session.upload_id,first]);
    for (let n = 0; n < Math.min(8, count-first); n++) {
      const pos = (first+n)*PART_BYTES;
      if (Number(parts[n]?.part_no) !== first+n ||
          bytes.write(parts[n].encoded,pos,"base64") !== Math.min(PART_BYTES,size-pos))
        throw conflict("restore.missing");
    }
  }
  if (session.digest && sha(bytes) !== session.digest) throw problem("restore.integrity");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw problem("restore.read");
  }
}

async function receipt(db, id, input) {
  const saved = await db.get("SELECT result_json FROM restore_receipts WHERE user_id=? AND upload_id=? AND proof=?",
    [id,input.upload,input.proof]);
  return saved && JSON.parse(saved.result_json);
}

async function commit(db, user, current, next, restored, session) {
  const now = getNowTimestampString();
  const id = user.id;
  const copy = packBackup(current.backup);
  const result = { ok: true, restored };
  const batch = [
    { sql: "UPDATE users SET home_revision=home_revision WHERE id=?", params: [id] },
    // A failed comparison violates NOT NULL, rolling the entire batch back
    // on SQLite, libSQL and Postgres (including a previously saved copy).
    { sql: `INSERT INTO ledger_versions(user_id,revision) VALUES (?,0)
      ON CONFLICT(user_id) DO UPDATE SET revision=CASE WHEN ledger_versions.revision=?
      THEN ledger_versions.revision ELSE NULL END`, params: [id,current.version] },
  ];
  if (session) {
    batch.push({ sql: "UPDATE restore_uploads SET proof=proof WHERE user_id=?", params: [id] });
  }
  const check = session ? `CASE WHEN EXISTS (SELECT 1 FROM restore_uploads WHERE user_id=? AND upload_id=?
    AND proof=? AND preview_revision=? AND expires_at>?) THEN ? ELSE NULL END` : "?";
  batch.push({
    sql: `INSERT INTO restore_points(user_id,backup_gzip,created_at) VALUES (?,${check},?)
      ON CONFLICT(user_id) DO UPDATE SET backup_gzip=excluded.backup_gzip,created_at=excluded.created_at`,
    params: [id,...(session ? [id,session.upload_id,session.proof,current.version,Date.now()] : []),copy,now],
  });
  const rows = restoreRows(user, next, now);
  for (const row of rows) batch.push(row);
  // Count the persisted rows before the transaction can publish the receipt.
  // A silently ignored insert must fail just like a constraint violation.
  const tables = Object.entries(restoredTables);
  batch.push({
    sql: `UPDATE ledger_versions SET revision=CASE WHEN ${tables.map(([,table]) =>
      `(SELECT COUNT(*) FROM ${table} WHERE user_id=?)=?`).join(" AND ")}
      THEN revision ELSE NULL END WHERE user_id=?`,
    params: [...tables.flatMap(([key]) => [id,restored[key]]),id],
  });
  if (session) {
    batch.push({
      sql: `INSERT INTO restore_receipts(user_id,upload_id,proof,result_json) VALUES (?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET upload_id=excluded.upload_id,proof=excluded.proof,result_json=excluded.result_json`,
      params: [id,session.upload_id,session.proof,JSON.stringify(result)],
    }, { sql: "DELETE FROM restore_uploads WHERE user_id=? AND upload_id=?", params: [id,session.upload_id] });
  }
  try {
    if (db.restoreBatch) await db.restoreBatch(batch);
    else await db.batch(batch);
  } catch (error) {
    if (session) {
      const prior = await receipt(db,id,{ upload: session.upload_id, proof: session.proof });
      if (prior) return prior;
    }
    if (/ledger_versions|backup_gzip|deadlock|serializ/i.test(error.message)) throw conflict();
    throw problem("restore.commit");
  }
  return result;
}

export async function importBackup(db, user, action, input, direct = false) {
  const id = user.id;
  let session, raw;
  if (direct) {
    raw = typeof input?.gzip === "string" ? unpackBackup(input.gzip) : input;
  } else {
    if (!input || typeof input !== "object") throw problem("restore.parameters");
    if (action === "start") return start(db,id,input);
    if (!["chunk","preview","commit","cancel"].includes(action) ||
        typeof input.upload !== "string" || input.upload.length !== 36) throw problem("restore.upload");
    if (action === "cancel") {
      await db.run("DELETE FROM restore_uploads WHERE user_id=? AND upload_id=?", [id,input.upload]);
      return { ok: true };
    }
    if (action === "commit") {
      if (typeof input.proof !== "string" || input.proof.length !== 36) throw conflict("restore.preview");
      const prior = await receipt(db,id,input);
      if (prior) return prior;
    }
    session = await db.get("SELECT * FROM restore_uploads WHERE user_id=? AND upload_id=? AND expires_at>?",
      [id,input.upload,Date.now()]);
    if (!session) {
      await cleanRestoreUploads(db);
      throw conflict("restore.expired");
    }
    if (action === "chunk") return putPart(db,id,session,input);
    if (action === "commit" && session.proof !== input.proof) throw conflict("restore.stale");
    raw = await assemble(db,id,session);
  }
  if (Buffer.byteLength(JSON.stringify(raw) ?? "") > MAX_RESTORE_BYTES) throw problem("restore.compact");
  let next;
  try {
    next = validateBackup(raw);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError) {
      throw problem("restore.records");
    }
    throw error;
  }
  const current = await currentBackup(db,user);
  if (action === "commit" && Number(session.preview_revision) !== current.version) throw conflict();
  // Refuse replacement if the saved point would itself be unreadable.
  try {
    validateBackup(current.backup);
  } catch {
    throw problem("restore.rollback");
  }
  const diff = differences(current.backup,next);
  if (action === "preview" || action === "inspect") {
    if (Buffer.byteLength(JSON.stringify(current.backup)) > MAX_RESTORE_BYTES) throw problem("backup.rollback");
    const proof = session ? randomUUID() : undefined;
    if (session) {
      const saved = await db.run(`UPDATE restore_uploads SET proof=?,preview_revision=?
        WHERE user_id=? AND upload_id=? AND expires_at>?`, [proof,current.version,id,input.upload,Date.now()]);
      if (!saved.changes) throw conflict();
    }
    return { ok: true, version: next.schemaVersion ?? 2, proof, ...diff };
  }
  const restored = Object.fromEntries(Object.entries(diff.collections).map(([key,row]) => [key,row.after]));
  return commit(db,user,current,next,restored,session);
}
