// Combine adjacent, identically shaped INSERTs only. Keep account insertion
// order and all SQL lookups intact, including the offsets for remapped IDs.
export function* restoreGroups(statements) {
  let group = [], bytes = 0, last, values;
  for (const stmt of statements) {
    const size = Buffer.byteLength(stmt.sql) + Buffer.byteLength(JSON.stringify(stmt.params ?? []));
    if (group.length && (bytes + size > 1024 * 1024 || group.length >= 128)) {
      yield group;
      group = [];
      bytes = 0;
      last = null;
    }
    const prev = group.at(-1);
    if (values && stmt.sql === last && prev.params.length + stmt.params.length <= 900) {
      prev.sql += "," + values;
      prev.params.push(...stmt.params);
    } else {
      last = stmt.sql;
      values = /^INSERT INTO \w+\s*\([^)]*\)\s*VALUES\s*(\([\s\S]*\))$/i.exec(last)?.[1];
      group.push({ sql: stmt.sql, params: [...(stmt.params ?? [])] });
    }
    bytes += size;
  }
  if (group.length) yield group;
}

export async function libsqlRestore(client, statements) {
  const tx = await client.transaction("write");
  try {
    for (const group of restoreGroups(statements)) {
      await tx.batch(group.map(s => ({ sql: s.sql, args: s.params })));
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  } finally {
    tx.close();
  }
}

// Neon HTTP transactions are one request. Use a single driver connection
// for large jobs so the individual writes stay inside one SQL transaction.
export async function postgresRestore(client, statements, convert) {
  try {
    await client.connect();
    await client.query("BEGIN");
    try {
      for (const group of restoreGroups(statements)) {
        for (const stmt of group) await client.query(convert(stmt.sql), stmt.params);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}
