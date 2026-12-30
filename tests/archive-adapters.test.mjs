import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@libsql/client";
import { neon, neonConfig } from "@neondatabase/serverless";
import { initializeLibsql, initializePostgres } from "../server/db.mjs";
import { migrate } from "../server/migrations.mjs";
import { removeSnapshot, snapshotBatch } from "../server/archive.mjs";
import { readPage } from "../server/pages.mjs";
import { getLocalDateString } from "../server/money.mjs";
import { getDashboardPayload } from "../server/summary.mjs";

test("libSQL 内存库 · 归档写入计数、首次原值、分页及同批失败回滚", async t => {
  const client = createClient({ url: ":memory:" });
  t.after(() => client.close());
  const db = await migrate(await initializeLibsql(client));
  const today = getLocalDateString();
  await db.run("INSERT INTO users(id,username,password_hash,created_at) VALUES (1,'fixture','',?)",[today]);
  const save = async method => db.batch(await snapshotBatch(db,1,today,method));
  assert.deepEqual(await save("auto"),[1,1,1,1]);
  assert.deepEqual(await save("auto"),[1,0,0,1]);
  const input = {origin:"backfill",funds_yuan:"9",debt_yuan:"1",cost_yuan:"2",market_yuan:"3",mode:"cost"};
  const replacement = await snapshotBatch(db,1,today,"manual",input);
  const page = scope => readPage(db,1,today,scope,new URLSearchParams({q:"模拟",range:"all"}));
  await assert.rejects(db.batch([...replacement,{sql:"INSERT INTO users(id) VALUES (1)"}]));
  assert.equal((await page("history")).snapshots[0].revision,0);
  assert.deepEqual(await db.batch(replacement),[1,1,1,1]);
  const {snapshots:[snapshot],archive} = await page("history");
  assert.equal(snapshot.revision,1);
  assert.equal(snapshot.net_worth_cents,1000);
  assert.equal(archive.recent[0].attempts,2);
  const first = JSON.parse((await db.get("SELECT first_json FROM daily_snapshots WHERE user_id=1")).first_json);
  assert.equal(first.origin,"copy");
  assert.deepEqual(JSON.parse(first.detail_json),{funds:[],debts:[]});
  for (const scope of ["wool","expenses"]) assert.equal((await page(scope)).page.total,0);
  assert.equal(await removeSnapshot(db,1,snapshot.id),true);
  assert.equal((await page("history")).archive.recent[0].status,"deleted");
});

test("libSQL 切页 · 只读批次与逐条结果一致，不混用用户和写入事务", async t => {
  const client = createClient({url:":memory:"});
  t.after(() => client.close());
  const db = await migrate(await initializeLibsql(client));
  const today = getLocalDateString();
  for (const id of [1,2]) {
    await db.run("INSERT INTO users(id,username,password_hash,created_at) VALUES (?,?, '',?)",[id,"fixture"+id,today]);
    await db.run("INSERT INTO cash_reserves(user_id,amount_cents) VALUES (?,?)",[id,id*100]);
  }
  const reads = [];
  const batch = client.batch.bind(client);
  client.batch = (items,mode) => {
    assert.equal(mode,"read");
    reads.push(items.length);
    return batch(items,mode);
  };
  const query = new URLSearchParams("page=1");
  for (const scope of ["overview","accounts","expenses","bills","history","wool","stockpile","flow","review"]) {
    const load = (id,source) => getDashboardPayload({id},today,scope,query,source);
    const single = {...db,readBatch:undefined};
    const expected = await Promise.all([load(1,single),load(2,single)]);
    reads.length = 0;
    const actual = await Promise.all([load(1,db),load(2,db)]);
    assert.deepEqual(actual,expected,scope);
    assert.equal(reads.filter(n=>n>8).length,2,scope);
  }
});

test("Neon 驱动 · 模拟传输核对整批 fullResults、参数序号和受影响行数", async t => {
  // Only the driver serializes and parses the batch. No network or PostgreSQL server.
  const prior = neonConfig.fetchFunction;
  t.after(() => { neonConfig.fetchFunction = prior; });
  let sent;
  neonConfig.fetchFunction = async (_url, options) => {
    sent = JSON.parse(options.body).queries;
    return Response.json({results:sent.map((_,i) => ({
      fields:[], rows:[], command:"UPDATE", rowCount:[1,0,2,1][i] ?? 0,
    }))});
  };
  const fixture = new URL("postgresql://fixture.invalid/ledger");
  fixture.username = "fixture";
  const db = await initializePostgres(neon(fixture.href));
  const today = getLocalDateString();
  const statements = await snapshotBatch({...db,get:async()=>({stock_revision:0}),all:async()=>[]},1,today,"checkin");
  assert.deepEqual(await db.batch(statements),[1,0,2,1]);
  assert.equal(sent.length,statements.length);
  for (const {query,params} of sent) {
    assert.ok(!query.includes("?"));
    assert.deepEqual([...query.matchAll(/\$(\d+)/g)].map(m=>Number(m[1])),params.map((_,i)=>i+1));
  }
  assert.match(sent[1].query,/json_agg\(json_build_object/);
  assert.doesNotMatch(sent[1].query, /\bjson\(\(SELECT/);
  assert.deepEqual(await db.batch([]),[]);
  neonConfig.fetchFunction = async (_url, options) => {
    const {queries} = JSON.parse(options.body);
    assert.deepEqual(queries.map(q => q.query),["SELECT $1 AS id","SELECT $1 AS id"]);
    return Response.json({results:queries.map((q,i) => ({
      fields:[{name:"id",dataTypeID:20}], rows:i ? [] : [[String(q.params[0])]], command:"SELECT", rowCount:i ? 0 : 1,
    }))});
  };
  const reads = await db.readBatch([{sql:"SELECT ? AS id",params:[7]},{sql:"SELECT ? AS id",params:[8]}]);
  assert.deepEqual(reads,[[{id:7}],[]]);
});
