import assert from "node:assert/strict";
import test from "node:test";

// Load the same page controller as the browser, with no persistent preferences
// and no HTTP transport. Each test controls the exact order of the responses.
Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null}});
globalThis.window = {matchMedia:()=>({matches:false})};
globalThis.document = {querySelector:()=>null,documentElement:{dataset:{},style:{}}};
const {apiFetch,setLedgerOwner} = await import("../public/js/api.js");
const {state,resetSession,appActions} = await import("../public/js/state.js");
const {fetchPage,invalidatePages,readDashboardPage,clearDashboardHistory,preparedDashboard,prepareNavigation} = await import("../public/js/pages.js");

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

test("写入回执 · 空响应、网页和缺失确认不能当作保存成功或广播变更",async t=>{
  setLedgerOwner(1);
  let writes = 0;
  window.dispatchEvent = event => { if (event.type === "ledger-write") writes++; };
  t.after(()=>{setLedgerOwner(undefined);delete window.dispatchEvent});
  let reply;
  t.mock.method(globalThis,"fetch",async ()=>reply);
  const save = ()=>apiFetch("/api/settings",{method:"PATCH",body:{reserve_yuan:"2"}});
  for (reply of [new Response(""),new Response("<html>"),Response.json(null),Response.json({}),Response.json({ok:false})]) {
    await assert.rejects(save(),/确认|响应/);
  }
  reply = new Response("服务暂时不可用",{status:503});
  await assert.rejects(save(),{status:503});
  assert.equal(writes,0);
  reply = Response.json({ok:true});
  assert.equal((await save()).ok,true);
  assert.equal(writes,1);
  reply = Response.json({upload:"fixture",partBytes:256,received:[]});
  assert.equal((await apiFetch("/api/import/start",{method:"POST",body:{bytes:20}})).upload,"fixture");
});

test("跨端筛选 · 版本不同则整页重取，失败和取消都保留原有余额和筛选",async t=>{
  const requests = setup(t,"expenses");
  const old = state.dashboard;
  Object.assign(old,{ledgerVersion:2,expenseRecords:[{id:1}]});
  const change = fetchPage("expenses",{expenseSearch:"跨端"});
  requests[0].respond({version:3,expenseRecords:[{id:2}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,2);
  assert.equal(requests[1].query.get("q"),"跨端");
  requests[1].respond({error:"读取失败"},503);
  await assert.rejects(change,/读取失败/);
  assert.equal(state.expenseSearch,"");
  assert.deepEqual(old.expenseRecords,[{id:1}]);
  const next = fetchPage("expenses",{expenseSearch:"重试"});
  requests[2].respond({version:3});
  await new Promise(resolve=>setImmediate(resolve));
  invalidatePages();
  assert.equal(requests[3].signal.aborted,true);
  requests[3].respond({ledgerVersion:3,user:{id:1},scope:"expenses"});
  assert.equal(await next,false);
  assert.equal(state.dashboard,old);
  assert.equal(state.expenseSearch,"");
});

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

test("回访页面 · 原样复用需要服务端确认，不混用筛选、写后刷新或跨登录结果",async t=>{
  setup(t,"expenses");
  const payload = {user:{id:1},today:"2026-01-01",ledgerVersion:7,page:{page:1}};
  state.dashboard = {...payload};
  const seen = [];
  let reply = payload;
  t.mock.method(globalThis,"fetch",async (_url,{headers})=>{
    seen.push(headers["X-Dashboard-Version"]);
    return Response.json(reply);
  });
  const read = (reuse=true) => readDashboardPage("expenses","/api/dashboard?scope=expenses",()=>true,undefined,0,reuse);
  const first = await read();
  first.page.page = 10;
  reply = {unchanged:true,owner:1,today:payload.today,version:7};
  assert.equal((await read()).page.page,1);
  assert.equal(seen.at(-1),"2026-01-01/7");
  reply = {...reply,owner:2};
  await assert.rejects(read(),{status:401});
  reply = payload;
  state.expenseSearch = "分类";
  await read();
  assert.equal(seen.at(-1),undefined);
  await read(false);
  assert.equal(seen.at(-1),undefined);
  clearDashboardHistory();
  await read();
  assert.equal(seen.at(-1),undefined);
  clearDashboardHistory();
});

test("首帧 · 总览附带的首屏可同步打开，跨登录、版本、日期和筛选均隔离",async t=>{
  resetSession();
  t.after(clearDashboardHistory);
  const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date());
  const live = {user:{id:1},today,ledgerVersion:12,scope:"overview"};
  const data = {...live,navigation:{
    accounts:{investmentEvents:[]},bills:{billPlans:[]},flow:{},
    expenses:{owner:1,today,page:{page:1},expenseSummary:{categories:[]}},
  }};
  const calls = [];
  t.mock.method(globalThis,"fetch",async url=>{calls.push(url);return Response.json(data)});
  state.authenticated = true;
  state.dashboard = await readDashboardPage("overview","/api/dashboard?scope=overview",()=>true);
  assert.deepEqual(calls,["/api/dashboard?scope=overview&navigation=1"]);
  assert.equal(state.dashboard.navigation,undefined);
  for (const tab of ["accounts","bills","expenses","flow","overview"]) {
    assert.equal(preparedDashboard(tab).scope,tab);
  }
  preparedDashboard("expenses").page.page = 8;
  assert.equal(preparedDashboard("expenses").page.page,1);
  state.expenseFilterMonth = today.slice(0,7);
  assert.equal(preparedDashboard("expenses")?.page.page,1);
  state.expenseFilterMonth = "2000-01";
  assert.equal(preparedDashboard("expenses"),undefined);
  state.expenseFilterMonth = "";
  state.expenseSearch = "条件";
  assert.equal(preparedDashboard("expenses"),undefined);
  state.expenseSearch = "";
  state.chartRange = "all";
  assert.equal(preparedDashboard("overview"),undefined);
  for (const change of [{user:{id:2}},{ledgerVersion:13},{today:"2001-01-01"}]) {
    state.dashboard = {...live,...change};
    assert.equal(preparedDashboard("accounts"),undefined);
  }
  state.dashboard = live;
  state.authenticated = false;
  assert.equal(preparedDashboard("bills"),undefined);
  state.authenticated = true;
  clearDashboardHistory();
  assert.equal(preparedDashboard("bills"),undefined);
  assert.equal(calls.length,1);
});

test("保存后 · 取回精确的收支筛选和其余四页，同一页核对后保留已挂载对象",async t=>{
  resetSession();
  clearDashboardHistory();
  t.after(clearDashboardHistory);
  const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date());
  const base = {user:{id:1},today,ledgerVersion:9,scope:"overview"};
  state.authenticated = true;
  state.activeTab = "expenses";
  state.expenseSearch = "餐 & 茶";
  state.expensePage = 2;
  const journal = {owner:1,today,page:{page:2},expenseRecords:[{id:11}]};
  const nav = {expenses:journal,bills:{billPlans:[]},accounts:{portfolios:[]},flow:{}};
  const requests = [];
  let reply = {...base,navigation:nav};
  t.mock.method(globalThis,"fetch",async url=>{
    requests.push(new URL(url,"http://127.0.0.1").searchParams);
    return Response.json(reply);
  });
  const read = reuse=>readDashboardPage("expenses","/api/dashboard?scope=expenses",()=>true,undefined,0,reuse);
  state.dashboard = await read(false);
  assert.equal(requests.length,1);
  assert.equal(requests[0].get("navigation"),"journal");
  assert.equal(requests[0].get("q"),state.expenseSearch);
  assert.equal(requests[0].get("page"),"2");
  assert.equal(state.dashboard.scope,"expenses");
  assert.deepEqual(preparedDashboard("expenses").expenseRecords,journal.expenseRecords);
  for (const key of ["overview","accounts","bills","flow"]) {
    assert.equal(preparedDashboard(key).ledgerVersion,9);
    assert.equal(preparedDashboard(key).page,undefined);
  }
  reply = {unchanged:true,owner:1,version:9,today};
  assert.equal(await read(true),state.dashboard);
  reply = {...journal,version:9,expenseRecords:[{id:12}]};
  assert.equal(await fetchPage("expenses",{expenseSearch:"选择一"}),true);
  assert.equal(preparedDashboard("expenses").expenseRecords[0].id,12);
  // The second request must include fresh balances and the exact filter.
  const full = {...base,...journal,scope:"expenses",ledgerVersion:10,fundAccounts:[{revision:8}]};
  const install = t.mock.method(appActions,"installDashboard",(tab,data)=>{state.dashboard=data;});
  const transport = globalThis.fetch;
  transport.mock.mockImplementation(async url => Response.json(url.startsWith("/api/pages?") ?
    {...journal,version:10} : full));
  assert.equal(await fetchPage("expenses",{expenseSearch:"选择二"}),false);
  assert.equal(install.mock.callCount(),1);
  const last = transport.mock.calls.at(-1).arguments[0];
  assert.ok(last.startsWith("/api/dashboard?scope=expenses&"));
  assert.equal(new URL(last,"http://127.0.0.1").searchParams.get("q"),"选择二");
  assert.equal(state.expenseSearch,"选择二");
  assert.equal(preparedDashboard("expenses").fundAccounts[0].revision,8);
  assert.equal(preparedDashboard("accounts"),undefined);
  state.expenseSearch = "";
  assert.equal(preparedDashboard("expenses"),undefined);
});

test("新客户端连接旧服务 · 不会把总览挂在收支页",async t=>{
  resetSession();
  clearDashboardHistory();
  t.after(clearDashboardHistory);
  state.authenticated = true;
  const calls = [];
  t.mock.method(globalThis,"fetch",async url=>{
    const scope = new URL(url,"http://127.0.0.1").searchParams.get("scope");
    calls.push(scope);
    return Response.json({user:{id:1},scope});
  });
  const result = await readDashboardPage("expenses","/api/dashboard?scope=expenses",()=>true);
  assert.deepEqual(calls,["overview","expenses"]);
  assert.equal(result.scope,"expenses");
});

test("首帧 · 退出后才返回的预取不能重新填充缓存",async t=>{
  resetSession();
  state.authenticated = true;
  state.dashboard = {user:{id:1},today:new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date()),ledgerVersion:3};
  const waits = [];
  t.mock.method(globalThis,"fetch",(url,{signal})=>new Promise(resolve=>waits.push({url,signal,resolve})));
  Object.defineProperty(navigator,"onLine",{value:true,configurable:true});
  t.after(()=>{ delete navigator.onLine; });
  prepareNavigation();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(waits.length,2);
  clearDashboardHistory();
  for (const {signal,resolve} of waits) {
    assert.ok(signal.aborted);
    resolve(Response.json({...state.dashboard,scope:"accounts"}));
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(preparedDashboard("accounts"),undefined);
  assert.equal(waits.length,2);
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
