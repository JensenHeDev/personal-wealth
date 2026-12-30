import assert from "node:assert/strict";
import test from "node:test";
import { editUnsentDraft, entryDraft, reviewDraft, replayDraft, sendDraft } from "../public/js/draft-queue.js";
import "./parallel/offline-draft-policy.test.mjs";

const live = {userId:1,serviceUrl:"https://ledger.example/book",authenticated:true,online:true,epoch:1};
const db = {user:{id:1},ledgerVersion:0,today:"2027-01-01",openCreditBills:[],
  fundAccounts:[{id:1,revision:0},{id:2,revision:5}],creditAccounts:[]};
const transfer = {transaction_id:"sample-transfer",kind:"transfer",posted_on:db.today,mode:"account",
  amount_yuan:"12.30",fund_id:1,fund_revision:0,to_fund_id:2,to_fund_revision:5};
const saved = () => entryDraft(live,db,transfer);
const ok = {kind:"http",status:200,data:{ok:true,requestId:transfer.transaction_id,owner:1}};
function harness(row = saved()) {
  let current = row, session = live;
  const deps = {
    session:()=>session,
    update:async (_,change) => {
      const next = change(current);
      if (next !== undefined) current = next;
      return next;
    },
  };
  return { get:()=>current, switch:overrides => { session = {...live,...overrides}; },
    run:(original,probe,send) => replayDraft(original,probe ? null : reviewDraft(original,live,db).candidate,
      {...live,today:db.today,revisions:original.revisions},{...deps,send}) };
}

test("草稿按服务路径及用户隔离，转账核对双方，跨日和缺失账户禁止重放",()=>{
  const row = saved();
  assert.equal(row.amount_cents,1230);
  assert.deepEqual(row.revisions,{"fund:1":0,"fund:2":5});
  assert.equal(reviewDraft(row,live,db).changed,false);
  for (const ctx of [{userId:2},{serviceUrl:"https://ledger.example/other"},{authenticated:false}])
    assert.throws(()=>reviewDraft(row,{...live,...ctx},db));
  assert.throws(()=>entryDraft(live,db,{...transfer,kind:"import"}));
  assert.throws(()=>reviewDraft(row,live,{...db,today:"2027-01-02"}));
  assert.throws(()=>reviewDraft(row,live,{...db,fundAccounts:[]}));
  const review = reviewDraft(row,live,{...db,ledgerVersion:1,fundAccounts:[db.fundAccounts[0],{id:2,revision:6}]});
  assert.equal(review.changed,true);
  assert.equal(review.candidate.entry.to_fund_revision,6);
  assert.equal(row.entry.to_fund_revision,5);
});

test("草稿修改保留原编号，拒绝迟到编辑、已发草稿和额外字段",()=>{
  const row = entryDraft(live,db,{...transfer,unrelated:"ignore"});
  assert.equal(row.entry.unrelated,undefined);
  assert.throws(()=>editUnsentDraft(row,row,"0.001",""));
  const edit = editUnsentDraft(row,row,"0.10"," 样本 ");
  assert.equal(edit.amount_cents,10);
  assert.equal(edit.entry.note,"样本");
  assert.equal(edit.requestId,row.requestId);
  assert.equal(edit.editVersion,2);
  assert.throws(()=>editUnsentDraft(edit,row,"1.20",""));
  const sent = entryDraft(live,db,transfer,true);
  assert.throws(()=>editUnsentDraft(sent,sent,"1.20",""));
});

test("模拟端点丢回执，重启只查原单，已入账只移除一次", async()=>{
  const h = harness();
  const first = h.get();
  await h.run(first,false,async()=>({kind:"timeout"}));
  assert.equal(h.get().state,"retry");
  const retry = h.get();
  assert.equal(await h.run(retry,true,async(row,ctx,probe)=>{
    assert.equal(probe,true);
    assert.equal(row.requestId,first.requestId);
    return {...ok,data:{...ok.data,deduplicated:true}};
  }),"confirmed");
  assert.equal(h.get(),null);
  await assert.rejects(h.run(retry,true,async()=>ok));
});

test("标签页竞争只发送一次，换用户或换会话后旧响应不删除原草稿", async()=>{
  for (const change of [{userId:2},{serviceUrl:"https://ledger.example/b"},{epoch:2}]) {
    const h = harness(), row = h.get();
    let release;
    const wait = new Promise(resolve=>{release=resolve;});
    const inFlight = h.run(row,false,()=>wait);
    await assert.rejects(h.run(row,false,async()=>ok));
    h.switch(change);
    release(ok);
    await inFlight;
    assert.equal(h.get().state,"sending");
  }
});

test("模拟端点身份或回执缺失不可确认，非成功保留，探测未入账才允许按原号重试",async()=>{
  for (const [status,state] of [[409,"conflict"],[400,"failed"],[401,"auth"],[503,"retry"],[202,"unknown"]]) {
    const h = harness();
    assert.equal(await h.run(h.get(),false,async()=>({kind:"http",status,data:{}})),state);
    assert.equal(h.get().state,state);
  }
  for (const data of [{ok:true},{...ok.data,owner:2},{...ok.data,requestId:"foreign-id"}]) {
    const res = await sendDraft(saved(),live,false,async()=>Response.json(data));
    assert.equal(res.kind,"unknown");
  }
  const h = harness(entryDraft(live,db,transfer,true));
  const send = (row,ctx,probe) => sendDraft(row,ctx,probe,async(url,opts)=>{
    assert.equal(url,"/api/sync/entries");
    assert.equal(opts.cache,"no-store");
    const request = JSON.parse(opts.body);
    assert.equal(request.entry.transaction_id,transfer.transaction_id);
    assert.equal(request.probe,probe);
    return Response.json(probe ? {found:false,owner:1,requestId:row.requestId} : ok.data);
  });
  assert.equal(await h.run(h.get(),true,send),"missing");
  assert.equal(await h.run(h.get(),false,send),"confirmed");
  assert.equal(h.get(),null);
});
