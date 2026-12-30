import assert from "node:assert/strict";
import test from "node:test";

// Load the same page controller as the browser, with no persistent preferences
// and no HTTP transport. Each test controls the exact order of the responses.
Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null}});
globalThis.window = {matchMedia:()=>({matches:false})};
globalThis.document = {querySelector:()=>null,documentElement:{dataset:{},style:{}}};
const {state,resetSession} = await import("../public/js/state.js");
const {fetchPage,invalidatePages,readDashboardPage} = await import("../public/js/pages.js");

function setup(t,tab) {
  resetSession();
  state.activeTab = tab;
  state.dashboard = {user:{id:1},today:"2026-01-01",page:{page:1}};
  const requests = [];
  t.mock.method(globalThis,"fetch",(url,{signal})=>new Promise(resolve=>{
    requests.push({
      query:new URL(url,"http://127.0.0.1").searchParams, signal,
      respond:(body,status=200)=>resolve(Response.json({
        owner:1,today:"2026-01-01",page:{page:1},...body,
      },{status})),
    });
  }));
  t.after(invalidatePages);
  return requests;
}

test("快速筛选 · 合并尚未完成的权益条件，迟到的旧响应不能覆盖新结果",async t=>{
  const requests = setup(t,"wool");
  const first = fetchPage("wool",{woolStatusFilter:"pending"});
  const next = fetchPage("wool",{woolSearch:"模拟券"});
  assert.equal(requests[0].signal.aborted,true);
  assert.equal(requests[1].query.get("status"),"pending");
  assert.equal(requests[1].query.get("q"),"模拟券");
  requests[1].respond({filteredNet:200});
  assert.equal(await next,true);
  requests[0].respond({filteredNet:100});
  assert.equal(await first,false);
  assert.equal(state.dashboard.filteredNet,200);
  assert.equal(state.woolSearch,"模拟券");
});

test("写后局部刷新 · 等待筛选完成，用新条件重读余额和页码",async t=>{
  const requests = setup(t,"expenses");
  const refresh = readDashboardPage("expenses","/api/pages?refresh=1&scope=expenses",()=>true);
  const change = fetchPage("expenses",{expenseSearch:"样本",expensePage:4});
  requests[0].respond({balances:{funds:[]}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,2);
  requests[1].respond({page:{page:2}});
  assert.equal(await change,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,3);
  const last = requests[2];
  assert.equal(last.query.get("q"),"样本");
  assert.equal(last.query.get("page"),"2");
  assert.equal(last.query.get("refresh"),"1");
  last.respond({balances:{funds:[{id:7,revision:9}]},page:{page:2}});
  const data = await refresh;
  assert.equal(data.page.page,2);
  assert.equal(data.balances.funds[0].revision,9);
});

test("切页 · 取消只读请求，即使传输未结束也要释放等待中的调用方",async t=>{
  const requests = setup(t,"expenses");
  const controller = new AbortController();
  const read = readDashboardPage("expenses","/api/dashboard?scope=expenses",()=>true,controller.signal);
  assert.equal(requests[0].signal,controller.signal);
  controller.abort();
  await assert.rejects(read,{name:"AbortError"});
  requests[0].respond({page:{page:9}});
  assert.equal(state.dashboard.page.page,1);
});

test("切页 · 取消等待中的刷新不应中止仍在操作的筛选",async t=>{
  const requests = setup(t,"wool");
  const controller = new AbortController();
  const read = readDashboardPage("wool","/api/dashboard?scope=wool",()=>true,controller.signal);
  const change = fetchPage("wool",{woolSearch:"测试"});
  requests[0].respond({});
  await new Promise(resolve=>setImmediate(resolve));
  controller.abort();
  await assert.rejects(read,{name:"AbortError"});
  assert.equal(requests[1].signal.aborted,false);
  requests[1].respond({});
  assert.equal(await change,true);
  assert.equal(requests.length,2);
});

test("历史翻页 · 失败留在原页，拒绝跨日跨用户响应及离开后的结果",async t=>{
  const requests = setup(t,"history");
  for (const [payload,code] of [[{error:"模拟异常"},503],[{owner:2},200],[{today:"2026-01-02"},200]]) {
    const request = fetchPage("history",{snapshotRange:"all",snapshotPage:2});
    requests.at(-1).respond({...payload,page:{page:2}},code);
    await assert.rejects(request,/模拟异常|日期或账本已变化/);
    assert.equal(state.snapshotRange,"7");
    assert.equal(state.dashboard.page.page,1);
  }
  const stale = fetchPage("history",{snapshotPage:2});
  state.activeTab = "expenses";
  requests.at(-1).respond({page:{page:2}});
  assert.equal(await stale,false);
  assert.equal(state.snapshotPage,1);
});
