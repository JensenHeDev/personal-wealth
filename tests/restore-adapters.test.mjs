import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { neon, neonConfig } from "@neondatabase/serverless";
import { initializeLibsql, initializePostgres } from "../server/db.mjs";
import { migrate } from "../server/migrations.mjs";
import { currentBackup, importBackup } from "../server/restore.mjs";
import { createUserWithAccounts } from "../server/summary.mjs";
import { restoreGroups } from "../server/restore-batch.mjs";
import { draftGuard, runPlanBatch } from "../server/planning.mjs";

test("libSQL · 注册整批回滚后重试，默认账户仅归属新用户", async t => {
  const client = createClient({url:":memory:"});
  t.after(()=>client.close());
  const db = await migrate(await initializeLibsql(client));
  const first = await createUserWithAccounts(db,"fixture-a","");
  await db.run("CREATE TRIGGER interrupt BEFORE INSERT ON fund_accounts BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  await assert.rejects(createUserWithAccounts(db,"fixture-b",""),/test rollback/);
  assert.equal((await db.get("SELECT COUNT(*) AS cnt FROM users")).cnt,1);
  await db.run("DROP TRIGGER interrupt");
  const second = await createUserWithAccounts(db,"fixture-b","");
  assert.notEqual(first,second);
  for (const id of [first,second]) {
    const {backup,version} = await currentBackup(db,{id});
    assert.equal(version,6);
    assert.equal(backup.creditAccounts.length,2);
    assert.equal(backup.fundAccounts.length,4);
    assert.ok([...backup.creditAccounts,...backup.fundAccounts].every(row=>row.user_id===id));
  }
});

test("libSQL · 从 v9 迁移，分段读取、原子多批回写、触发器回滚、幂等清理", async t => {
  const client = createClient({url:":memory:"});
  t.after(()=>client.close());
  const db = await initializeLibsql(client);
  const batch = db.batch;
  await assert.rejects(migrate({...db, batch: rows => {
    if (rows.at(-1).params[0] === 10) throw Error("fixture v9");
    return batch(rows);
  }}), /fixture v9/);
  await db.run("INSERT INTO users(id,username,password_hash,created_at) VALUES(1,'fixture','','')");
  const row = n => ({
    sql:"INSERT INTO daily_expenses(user_id,expense_date,category,amount_cents,note,created_at) VALUES (?,?,?,?,?,?)",
    params:[1,"2024-01-01","dining",n+1,"样本".repeat(400),"2024-01-01"],
  });
  await db.batch([row(0)]);
  await migrate(db);
  await migrate(db);
  assert.equal((await db.get("SELECT count(*) AS cnt FROM schema_migrations WHERE version=10")).cnt,1);
  const user = {id:1};
  const data = Array.from({length:1024},(_,n)=>row(n+1));
  const groups = [...restoreGroups(data)];
  assert.ok(groups.length >= 3);
  assert.ok(groups.every(g=>Buffer.byteLength(JSON.stringify(g)) < 1100*1024));
  await db.restoreBatch(data);
  const {backup,version} = await currentBackup(db,user);
  assert.equal(version,1024);
  const guard = v => draftGuard(1,{version:v,day:"2027-01-01"},"2027-01-01","account");
  await runPlanBatch(db,guard(version));
  await assert.rejects(runPlanBatch(db,[...guard(version-1),row(3)]),{status:409});
  assert.equal((await db.get("SELECT revision FROM ledger_versions WHERE user_id=1")).revision,version);
  assert.equal(backup.expenseRecords.length,1025);
  await assert.rejects(db.restoreBatch([...data,row(null),{sql:"INSERT INTO users(id) VALUES (1)"}]));
  assert.equal((await db.get("SELECT revision FROM ledger_versions WHERE user_id=1")).revision,version);
  await db.run("DELETE FROM daily_expenses WHERE user_id=1");
  const send = (action,input) => importBackup(db,user,action,input);
  const bytes = Buffer.from(JSON.stringify(backup));
  const {upload,partBytes} = await send("start",{bytes:bytes.length});
  for (let pos = 0; pos < bytes.length; pos += partBytes) {
    await send("chunk",{upload,index:pos/partBytes,encoded:bytes.subarray(pos,pos+partBytes).toString("base64")});
  }
  const {proof,collections} = await send("preview",{upload});
  assert.deepEqual(collections.expenseRecords,{before:0,after:1025,changed:true});
  const result = await send("commit",{upload,proof});
  assert.equal(result.restored.expenseRecords,1025);
  assert.deepEqual(await send("commit",{upload,proof}),result);
  assert.equal((await db.get("SELECT count(*) AS cnt FROM restore_parts")).cnt,0);
  assert.equal((await db.get("SELECT SUM(amount_cents) AS total_cents FROM daily_expenses")).total_cents,1025*513);
});

test("Neon · 驱动模拟 v9 升级、版本守卫和大事务的分组、单次提交及失败回滚", async t => {
  const previous = neonConfig.fetchFunction;
  t.after(()=>{neonConfig.fetchFunction=previous});
  let migration;
  neonConfig.fetchFunction = async (_url, options) => {
    const {queries,query} = JSON.parse(options.body);
    const empty = {fields:[],rows:[],command:"UPDATE",rowCount:1};
    if (!queries) {
      if (query.startsWith("SELECT version")) return Response.json({
        fields:[{name:"version",dataTypeID:23}],rows:Array.from({length:9},(_,i)=>[String(i+1)]),command:"SELECT",rowCount:9,
      });
      return Response.json(empty);
    }
    if (queries.at(-1).query.includes("INSERT INTO schema_migrations")) migration = queries;
    if (queries[0].query.startsWith("INSERT INTO ledger_versions")) {
      assert.equal(queries.length,2);
      assert.ok(queries[1].query.includes("revision=$1"));
      assert.deepEqual(queries[1].params.map(Number),[7,1]);
      checkedGuard = true;
    }
    return Response.json({results:queries.map(()=>empty)});
  };
  let checkedGuard = false;
  const calls = [];
  let fail = false;
  const connect = () => ({
    async connect() { calls.push("connected"); },
    async query(sql,params) {
      if (!params) return calls.push(sql);
      assert.ok(!sql.includes("?"));
      assert.equal([...sql.matchAll(/\$(\d+)/g)].length,params.length);
      assert.ok(Buffer.byteLength(JSON.stringify(params)) < 1100*1024);
      if (fail && calls.length > 2) throw Error("fixture rollback");
      calls.push("write");
    },
    async end() { calls.push("closed"); },
  });
  const fixture = new URL("postgresql://fixture.invalid/ledger");
  fixture.username = "fixture";
  const db = await migrate(await initializePostgres(neon(fixture.href),connect));
  assert.equal(Number(migration.at(-1).params[0]),10);
  assert.ok(migration.some(s=>s.query.includes("CREATE TABLE IF NOT EXISTS restore_parts")));
  assert.ok(migration.some(s=>s.query.includes("RETURNS trigger LANGUAGE plpgsql")));
  assert.ok(migration.some(s=>s.query.includes("ON daily_expenses")));
  assert.ok(migration.every(s=>!s.query.includes("?")));
  await runPlanBatch(db,draftGuard(1,{version:7},"2027-01-01","stats"));
  assert.equal(checkedGuard,true);
  const rows = Array.from({length:96},()=>({sql:"INSERT INTO fixture(x) VALUES (?)",params:["x".repeat(60000)]}));
  await db.restoreBatch(rows);
  assert.deepEqual(calls.slice(0,2),["connected","BEGIN"]);
  assert.ok(calls.filter(x=>x==="write").length>=5);
  assert.deepEqual(calls.slice(-2),["COMMIT","closed"]);
  calls.length = 0;
  fail = true;
  await assert.rejects(db.restoreBatch(rows),/fixture rollback/);
  assert.deepEqual(calls.slice(-2),["ROLLBACK","closed"]);
  assert.ok(!calls.includes("COMMIT"));
});
