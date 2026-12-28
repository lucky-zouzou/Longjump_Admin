import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {svc as api,race} from './system-fixture.mjs';
import {readHistory,historyCsv} from '../lib/history-query.mjs';
import {readErpReconciliation} from '../lib/erp-reconciliation.mjs';
import {personalSalesScope,personalRecords} from '../lib/sales-shop-scope.mjs';
import {createQianyiStock} from '../server/qianyi-stock.mjs';
import {readField} from '../lib/field-sales.mjs';
import {fixture} from '../tests/fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {persistDayEvidence} from '../server/erp-evidence.mjs';
import {operatorWorkspaceActor} from '../lib/operator-workspace.mjs';
import {readSalesTargets,saveSalesTarget,salesTargetHistory} from '../lib/sales-targets.mjs';
import {shopAttribution} from '../lib/shop-target-attribution.mjs';
import {buildTargetReport} from '../lib/sales-target-model.mjs';
import {readSalesDashboard} from '../lib/sales-dashboard.mjs';
async function prepare({day='2026-12-01',initialOwner=false}={}){
const f=fixture(),now=new Date('2026-12-02T08:00:00Z');
if(initialOwner)directory(f,1,day,f.users.malaysia);
const shops=[1,2].map(i=>({shopId:i,name:'MY'+i,siteCode:'MY',platform:'TIKTOK',currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'}));
const records=shops.map(({shopId,name},i)=>({orderNumber:'TEST-ORDER'+i,onlineOrderNumber:'TEST-ONLINE'+i,shopId,shop:name,siteCode:'MY',platform:'TIKTOK',currency:'MYR',shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,tag:{},skuList:[{orderSkuId:i+1,sku:i?'BAG-B':'BAG-A',quantity:i?7:2,payAmount:i?70:20,tag:{}}]}));
f.stock('BAG-B',88,88,'马来西亚');
const client={orders:async()=>records,list:async t=>t==='QUERY_SHOP_LIST'?shops:t==='QUERY_SIMPLE_LIST_SKU'?[{sku:'BAG-A',title:'TEST'},{sku:'BAG-B',title:'TEST'}]:[]};
const svc=createQianyiSync({db:f.sqlite,client,credentials:()=>null,now:()=>now});
svc.configure(f.users.admin,{version:svc.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});
f.sqlite.exec("UPDATE qianyi_settings SET stock_source='qianyi'");

const sync=()=>svc.sync(f.users.admin,{date:day});
await sync();
api.setDb(f.db);
const targets=a=>readSalesTargets(f.db,a,'2026-12',{fx:{rates:{CNY:1,MYR:.5}},now});
const revise=async qty=>{Object.assign(records[0].skuList[0],{quantity:qty,payAmount:qty*10});return sync();};
const request=(state)=>{
 const p={...state.reviewCandidates[0],action:'previewDaily'};
 const preview=svc.dailyReview(f.users.admin,p);
 const r=svc.dailyReview(f.users.admin,{...p,token:preview.token,action:'requestDaily',evidence:'重新比对订单数量',confirmed:true});
 return {action:'approve',id:r.dailyReplacements.find(x=>x.status==='pending').id,evidence:'核对原币及发货单',confirmed:true};
};
return {...f,day,targets,svc,sync,revise,request,records};
}
test('9→16 复核前保留旧版，独立核准后只有一份有效日报，重读不扣库存',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());
 const state=await f.revise(9),p=f.request(state),{admin,finance,malaysia}=f.users;
 const old=(await f.targets(malaysia)).rows[0];
 assert.equal(old.qty,9);assert.equal(old.qtyComplete,false);assert.equal(old.revenueComplete,false);assert.equal(old.reviews[0].pendingQty,16);
 await assert.rejects(api.reverseSalesImport(admin,{importId:state.batches[0].import_id,reason:'不得直接冲销日报'}),/版本替代/);
 assert.throws(()=>f.svc.dailyReview(admin,p),/财务/);
 f.svc.dailyReview(finance,p);assert.throws(()=>f.svc.dailyReview(finance,p),/已处理/);
 await f.sync();const current=(await f.targets(malaysia)).rows[0];assert.equal(current.qty,16);assert.ok(current.qtyComplete&&current.revenueComplete);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_imports WHERE reversed_at IS NULL').get().n,1);
 assert.equal(f.sqlite.prepare('SELECT total_qty FROM sales_imports WHERE reversed_at IS NOT NULL').get().total_qty,9);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);
});
test('已冲销日报可恢复，来源再变化必须退回，阻断重复核准',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());
 f.sqlite.exec("UPDATE sales_imports SET reversed_at='2026-12-02',report_kind='partial';UPDATE sales_records SET reversed_at='2026-12-02'");
 const p=f.request(await f.sync());const latest=await f.revise(9);
 assert.throws(()=>f.svc.dailyReview(f.users.finance,p),/已更新/);
 f.svc.dailyReview(f.users.finance,{...p,action:'reject'});
 f.svc.dailyReview(f.users.finance,f.request(latest));
 assert.equal((await f.targets(f.users.malaysia)).rows[0].qty,16);
});
test('同国家两人分店只见 2 与 7，跨国归属一致，主管合计 9，含导出与停权',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());const {admin,malaysia,indonesia}=f.users;
 const p={month:'2026-12',site:'马来西亚',channel:'TikTok',revenueCny:1000,quantity:100,budgetCny:100,note:'TEST',reason:'本月经营目标',version:0};
 await saveSalesTarget(f.db,admin,{...p,ownerId:malaysia.id});
 for(const [id,user]of [['1',malaysia],['2',indonesia]]){
  f.sqlite.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)').run(id,user.id,'TEST',admin.id,'2026-12-01');
  await saveSalesTarget(f.db,admin,{...p,ownerId:user.id,shopId:id});
 }
 const switched=await operatorWorkspaceActor(f.db,indonesia,{site:p.site,channel:p.channel});
 for(const [id,actor,qty]of [['1',malaysia,2],['2',switched,7]]){
  assert.deepEqual(f.svc.status(actor).daily[0].groups[0].shopIds,[id]);
  const dashboard=await readSalesDashboard(f.db,actor,{from:f.day,to:f.day},'2026-12-02');
  assert.equal(dashboard.totalQty,qty);assert.equal(dashboard.daily[0].salesComplete,true);
  const row=(await f.targets(actor)).rows[0];assert.equal(row.qty,qty);assert.ok(row.ownerValid);assert.ok(row.qtyComplete);
  assert.equal((await readHistory(f.db,actor,{history:'sales',export:'1'})).rows[0].qty,qty);
  assert.equal((await readHistory(f.db,actor,{history:'imports',export:'1'})).rows[0].total_qty,qty);
 }
 const team=await f.targets(admin);assert.equal(team.total.qty,9);assert.ok(team.shopRows.every(r=>r.ownerValid));
 assert.equal(team.people.reduce((n,p)=>n+p.qty,0),9);
 await assert.rejects(salesTargetHistory(f.db,malaysia,team.shopRows[1].target.id),/无权/);
 f.sqlite.exec("UPDATE qianyi_shops SET active=0 WHERE id='2'");
 assert.throws(()=>f.svc.status(switched),/未授权/);
 assert.equal((await f.targets(switched)).rows.length,0);
});
const now=()=>new Date('2026-12-04T06:00:00Z');
const warehouse={id:1,name:'TEST WAREHOUSE',country:'ID',status:'UNLOCK'};
const rules=[{id:'1',name:warehouse.name,site:'印尼',allocation:'shared'}];
const row=(qty=101)=>({warehouseId:1,warehouse:warehouse.name,sku:'BAG-A',total:qty+7,available:qty,allocated:5,unavailable:2});
function setup(clock=now){
 const f=fixture(),db=f.sqlite,stock=createQianyiStock({db,now:clock});let n=0;
 db.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1").run(JSON.stringify(rules));
 const snapshot=(inventory=[row()],readCursor=stock.cursor())=>{const id='stock-run-'+ ++n;db.prepare('INSERT INTO qianyi_runs(id,status,started_at) VALUES(?,?,?)').run(id,'success',clock().toISOString());db.prepare('INSERT INTO qianyi_stock_reads VALUES(?,?,?)').run(id,readCursor,clock().toISOString());for(const [kind,data]of [['warehouses',[warehouse]],['inventory',inventory]])db.prepare('INSERT INTO qianyi_snapshots VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(kind,scope) DO UPDATE SET payload_json=excluded.payload_json,count=excluded.count,fetched_at=excluded.fetched_at,run_id=excluded.run_id').run(kind,'all','2026-12-03','2026-12-03',JSON.stringify(data),data.length,clock().toISOString(),id);};
 const qty=ch=>db.prepare('SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?').get('印尼',ch,'BAG-A').qty;
 snapshot();return {...f,stock,snapshot,qty};
}


test('可用 101→缺行→明确零，个人业绩与外勤不再引用历史 51',async t=>{
 const f=setup();t.after(()=>f.sqlite.close());f.sqlite.exec("DELETE FROM inventory_balances WHERE sku='BAG-B'");
 for(const [inventory,expected] of [[[row()],51],[[],null],[[row(0)],0]]){
  f.snapshot(inventory);f.stock.apply(f.users.admin);
  const r=(await readSalesTargets(f.db,f.users.indonesia,'2026-12',{fx:{rates:{CNY:1,IDR:2000}},now:now()})).rows[0];
  const field=(await readField(f.db,f.users.sales,'2026-12')).inventory.find(s=>s.sku==='BAG-A');
  assert.equal(r.available,expected);assert.equal(field.indonesia,expected===51?101:expected);
  if(expected==null){assert.equal(r.inventoryHistory[0].qty,51);assert.equal(field.history[0].reason,'本次未返回');}
 }
});

function reviewHtml(data,params={}){
 const url=new URL('../app/qianyi-daily-review.tsx',import.meta.url),m={exports:{}};
 const js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('require','exports',js)(createRequire(url),m.exports);
 return renderToStaticMarkup(React.createElement(m.exports.default,{data,busy:false,manage:!!data.admin,...params}));
}
test('待核日报按来源分流，原单定位跨过首屏，待财务复核时不重复申请，核准后移出待办',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());const {admin,finance,malaysia}=f.users;
 const state=await f.revise(9),key='QIANYI:'+f.day+':马来西亚:TikTok';
 const batch=state.batches[0],c=state.reviewCandidates[0];
 assert.equal(c.next,'compare');
 const html=reviewHtml({...state,batches:[...Array.from({length:23},(_,i)=>({...batch,site:'other'+i})),batch]},{initialBatchId:key});
 assert.match(html,/比对分店差异/);assert.doesNotMatch(html,/核对已有日报|other0/);
 assert.match(reviewHtml(state,{initialBatchId:key+'-unknown'}),/未返回这组日报/);
 const p=f.request(state),waiting=f.svc.status(admin);
 assert.equal(waiting.reviewCandidates[0].requestId,p.id);
 assert.doesNotMatch(reviewHtml(waiting),/比对分店差异|核对已有日报/);
 assert.equal(f.svc.status(malaysia).dailyReplacements.length,0);
 assert.equal(f.svc.status(malaysia).reviewCandidates.length,0);
 const financeState=f.svc.status(finance);
 assert.ok(reviewHtml(financeState,{initialReviewId:p.id}).includes('<details open=""><summary data-entity-id="'+p.id+'">'));
 assert.match(reviewHtml(financeState,{initialReviewId:'old-id'}),/未返回这笔申请/);
 f.svc.dailyReview(finance,p);
 const done=f.svc.status(admin);
 assert.equal(done.reviewCandidates.length,0);assert.equal(done.pendingReplacements,0);
 assert.equal(done.batches[0].status,'imported');
 assert.doesNotMatch(reviewHtml(done),/查看待复核申请|确认替代 ·/);
});
test('超过 24 小时提示原日期重读，重读后按版本恢复或退回，保留原日报',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());const {admin,finance}=f.users;
 const p=f.request(await f.revise(9));
 f.sqlite.exec("UPDATE qianyi_snapshots SET fetched_at='2026-12-01T07:59:59Z' WHERE kind='daily'");
 const stale=f.svc.status(admin),blocked=f.svc.status(finance);
 assert.equal(stale.reviewCandidates[0].next,'refresh');
 assert.match(reviewHtml(stale),/重读该发货日/);
 assert.match(blocked.dailyReplacements[0].blocker,/24 小时/);
 assert.match(reviewHtml(blocked,{initialReviewId:p.id}),/disabled="" value="approve"/);
 assert.throws(()=>f.svc.dailyReview(finance,p),/重新读取/);
 await f.sync();
 assert.equal(f.svc.status(finance).dailyReplacements[0].blocker,undefined);
 await f.revise(12);
 assert.match(f.svc.status(finance).dailyReplacements[0].blocker,/源单已变化/);
 f.svc.dailyReview(finance,{...p,action:'reject'});
 assert.equal(f.svc.status(admin).reviewCandidates[0].next,'compare');
 assert.equal(f.sqlite.prepare('SELECT total_qty FROM sales_imports WHERE reversed_at IS NULL').get().total_qty,9);
});

const period='2026-12',workspace={site:'马来西亚',channel:'TikTok'};
function assignShop(f,id,owner,date=f.day){
 f.sqlite.prepare("INSERT OR REPLACE INTO operator_shop_assignments VALUES(?,?,?,?,?)").run(id,owner.id,'TEST',f.users.admin.id,date);
}
function directory(f,rev,date,who){
 const stores=['1','2'].map(id=>({...workspace,id,name:'MY'+id,ownerId:id==='1'?who.id:f.users.malaysia.id,operating:true}));
 f.sqlite.prepare('INSERT INTO business_directory_versions VALUES(?,?,?,?,?,?,?)').run('v'+rev,rev,date,JSON.stringify(stores),'TEST',f.users.admin.id,date);
}
function shopGoal(shopId,owner,more={}){
 return {shopId,ownerId:owner.id,month:period,...workspace,revenueCny:100,quantity:10,budgetCny:30,reason:'月度业务目标',version:0,...more};
}
const sources=(f,actor,key)=>readSalesTargets(f.db,actor,period,{now:new Date('2026-12-02T08:00:00Z'),fx:{rates:{MYR:.5}},source:key});
test('已归属但未设目标也有个人业绩；真实店名、原单、双人隔离及复核状态',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());
 const {admin,malaysia,indonesia}=f.users;
 assignShop(f,'1',malaysia);assignShop(f,'2',indonesia);
 const r=await f.targets(admin);
 assert.equal(r.people.length,2);
 assert.equal(r.shopSummary.qty,r.total.qty);
 assert.deepEqual(r.reconciliation,{qtyDelta:0,revenueDelta:0});
 assert.equal(r.shopSummary.revenueCny,180);
 for(const [u,shopId,qty] of [[malaysia,'1',2],[indonesia,'2',7]]){
  const p=r.people.find(x=>x.id===u.id);
  assert.equal(p.name,u.name);assert.equal(p.revenueCny,qty*20);assert.equal(p.qty,qty);
  assert.equal(p.assigned,0);assert.equal(p.achievement,null);assert.equal(p.revenueGap,null);
  assert.deepEqual(p.scopeLabels,['马来西亚 · TikTok · MY'+shopId]);
  assert.equal(p.inventoryShare,null);
  const actor=await operatorWorkspaceActor(f.db,u,workspace);
  const rows=(await f.targets(actor)).rows;
  assert.equal(rows.length,1);assert.equal(rows[0].ownerName,p.name);
  const detail=await sources(f,actor,rows[0].key);
  assert.equal(detail.rows.length,1);assert.equal(detail.rows[0].orderId,'TEST-ORDER'+(Number(shopId)-1));
  assert.equal(detail.rows[0].qty,qty);assert.equal(detail.rows[0].amount,qty*10);
  await assert.rejects(sources(f,actor,r.shopRows.find(x=>x.shopId!==shopId).key),e=>e.status===404);
 }
 await saveSalesTarget(f.db,admin,shopGoal('1',malaysia));
 await f.revise(9);
 const held=await f.targets(malaysia);
 assert.equal(held.total.qty,2);assert.equal(held.total.achievement,null);assert.equal(held.total.revenueGap,null);
 assert.equal(held.rows[0].reviews[0].pendingQty,9);
});
test('同一千易日报影响两店只计一批，保留两店复核提示和目标暂停，核准后恢复',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());const {admin,malaysia,finance}=f.users;
 for(const id of ['1','2']){
  assignShop(f,id,malaysia);
  await saveSalesTarget(f.db,admin,shopGoal(id,malaysia));
 }
 const state=await f.revise(9),company=await f.targets(admin),mine=await f.targets(malaysia);
 assert.equal(company.total.reviewDays,1);
 for(const s of [company.shopSummary,company.shopSites[0],company.shopGroups[0],company.people[0],mine.total]){
  assert.equal(s.reviewDays,1);assert.equal(s.achievement,null);
 }
 assert.deepEqual(company.shopDifferences,[]);
 assert.equal(mine.shopDifferences,undefined);
 assert.deepEqual(mine.rows.map(s=>[s.reviews.length,s.reviews[0].pendingQty,s.achievement]),[[1,9,null],[1,7,null]]);
 f.svc.dailyReview(finance,f.request(state));
 const after=await f.targets(admin);
 assert.equal(after.shopSummary.reviewDays,0);assert.equal(after.shopSummary.achievement,1.6);
 assert.deepEqual(after.shopDifferences,[]);
});
test('一人两店按指标计算目标，批量保存整批成功或回滚，站点目标不与分店叠加',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());const {admin,malaysia}=f.users;
 assignShop(f,'1',malaysia);assignShop(f,'2',malaysia);
 const team=shopGoal(undefined,malaysia,{revenueCny:200});
 await saveSalesTarget(f.db,admin,team);
 const first=shopGoal('1',malaysia,{note:'保留原备注',quantity:0}),second=shopGoal('2',malaysia,{revenueCny:0});
 await saveSalesTarget(f.db,admin,first);
 const batch=allocations=>saveSalesTarget(f.db,admin,{month:period,reason:'两店月度计划',allocations});
 const partial=(await f.targets(admin)).people[0];
 assert.equal(partial.revenueCny,180);assert.equal(partial.targetActual,40);
 assert.equal(partial.untargetedRevenue,140);assert.equal(partial.achievement,.4);
 assert.equal(partial.revenueGap,60);assert.equal(partial.quantityAchievement,null);
 await assert.rejects(batch([second,first]),e=>e.status===409);
 await assert.rejects(batch([second,second]),/重复/);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM sales_shop_targets').get().n,1);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM sales_shop_target_events').get().n,1);
 const saved=await batch([{...first,note:undefined,version:1},second]);assert.equal(saved.saved.length,2);
 const report=await f.targets(admin),mine=await f.targets(malaysia);
 assert.equal(report.total.targetRevenue,200);assert.equal(report.total.revenueCny,180);
 assert.equal(report.shopSummary.targetRevenue,100);assert.equal(report.shopSummary.achievement,.4);
 assert.equal(mine.total.qty,9);assert.equal(mine.total.quantityAchievement,.7);assert.equal(mine.total.quantityGap,3);
 assert.equal(mine.rows[0].target.note,first.note);assert.equal(mine.people.length,1);
 assert.deepEqual(report.rows.find(r=>r.target).shopAllocation,{revenue:100,quantity:10,budget:60});
});
test('按生效日交接，权限未同步不放行，目标显式转交且不带走前任销量或调整历史',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());const {admin,malaysia,indonesia}=f.users;
 assignShop(f,'1',malaysia);assignShop(f,'2',malaysia);
 directory(f,1,'2026-12-01',malaysia);
 const goal=shopGoal('1',malaysia,{note:'仅原负责人可见'});
 const {id}=await saveSalesTarget(f.db,admin,goal);
 directory(f,2,'2026-12-02',indonesia);
 assert.equal((await f.targets(malaysia)).rows.length,1);
 await assert.rejects(saveSalesTarget(f.db,admin,{...goal,version:1}),e=>e.status===409);
 assignShop(f,'1',indonesia,'2026-12-02');
 const current=await operatorWorkspaceActor(f.db,indonesia,workspace);
 const r=await f.targets(admin),before=await f.targets(current);
 assert.equal(r.people.find(x=>x.id===malaysia.id).qty,9);
 const newRow=r.shopRows.find(x=>x.ownerId===indonesia.id);
 assert.ok(newRow.assignmentConflict);assert.equal(newRow.previousTarget.id,id);
 assert.equal(before.rows[0].qty,null);assert.equal(before.rows[0].target,null);
 assert.equal(before.rows[0].expectedDays,0);assert.ok(!JSON.stringify(before).includes(goal.note));
 await assert.rejects(sources(f,current,r.shopRows.find(x=>x.target).key),e=>e.status===404);
 const move=shopGoal('1',indonesia,{version:1});
 await assert.rejects(saveSalesTarget(f.db,admin,move),/转交/);
 await saveSalesTarget(f.db,admin,{...move,transferFrom:malaysia.id});
 const after=await f.targets(admin),personal=await f.targets(current);
 assert.equal(after.shopSummary.targetRevenue,100);assert.equal(after.shopSummary.qty,9);
 assert.equal(after.people.find(x=>x.id===malaysia.id).qty,9);
 assert.equal(personal.total.targetRevenue,100);assert.equal(personal.total.qty,null);
 assert.equal(personal.rows[0].target.note,'');
 const history=await salesTargetHistory(f.db,current,id);
 assert.equal(history.length,1);assert.equal(history[0].before,null);
 assert.equal((await salesTargetHistory(f.db,admin,id)).length,2);
});
test('批量下达提交前一店交接，整批任务、审计和变更记录一起回滚',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());
 const {admin,malaysia,indonesia}=f.users;
 for(const id of ['1','2'])assignShop(f,id,malaysia);
 const batch={month:period,reason:'两个店铺目标',allocations:['1','2'].map(id=>shopGoal(id,malaysia))};
 const [saved,changed]=await race(f,()=>saveSalesTarget(f.db,admin,batch),async()=>assignShop(f,'2',indonesia));
 assert.ok(changed.ok);assert.equal(saved.error.status,409);
 for(const table of ['sales_shop_targets','sales_shop_target_events'])assert.equal(f.sqlite.prepare('SELECT count(*) n FROM '+table).get().n,0);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE entity_type='sales_monthly_target'").get().n,0);
});

test('原单归属优先于新目录，同日新旧负责人拆开、补齐无主行并保留真实零销量',()=>{
 const now=new Date('2026-12-03T08:00:00Z'),shop={id:'shop',name:'旗舰店',...workspace,active:1,user_id:'b'};
 const users=['a','b'].map(id=>({id,name:'同名运营',active:1,role:'运营',...workspace}));
 const versions=[{effective_date:'2026-12-01',payload_json:JSON.stringify([{...shop,ownerId:'b',operating:true}])}];
 const days=['2026-12-01','2026-12-02'].map(date=>({...workspace,date,shopId:shop.id}));
 const sales=['a','b',null].map((originalOwner,i)=>({...days[0],originalOwner,qty:i+1,currency:'MYR',revenue:10*(i+1),costMissing:1,revenueMissing:0}));
 const build=actor=>{
  const {result,sources}=shopAttribution({actor,shops:[shop],now,month:period,users,versions,sales,days,targets:[],issues:[]});
  return {report:buildTargetReport({...result,now,month:period,users,inventory:[],fx:{rates:{MYR:.5}}}),sources};
 };
 const admin=build({role:'管理员'}).report;
 assert.equal(admin.people.length,2);assert.equal(admin.total.qty,6);assert.equal(admin.total.revenueCny,120);
 assert.equal(admin.people.find(p=>p.id==='a').revenueCny,20);assert.equal(admin.total.scopeCount,1);
 const {report,sources}=build(users[1]);
 assert.equal(report.rows.length,1);assert.equal(report.rows[0].revenueCny,100);
 assert.equal(report.total.qty,5);assert.equal(report.total.completeDays,2);
 assert.deepEqual(sources.get(report.rows[0].key).lines.map(l=>l.owner),['b',null]);
 assert.equal(build(users[0]).report.rows.length,0);
});

async function verifyPersonalSales(f,actor,expected){
 const filter={from:f.day,to:f.day};
 for(const fxMode of ['reference','financial']){
  const trend=await readSalesDashboard(f.db,actor,{...filter,fxMode},'2026-12-02');
  assert.equal(trend.totalQty,expected,'trend '+fxMode);
  if(!expected)assert.deepEqual(trend.daily,[],'predecessor sales cannot count as a confirmed zero');
 }
 for(const history of ['sales','imports']){
  const r=await readHistory(f.db,actor,{history,...filter,export:'1'});
  assert.equal(r.rows.reduce((n,x)=>n+(x.qty??x.total_qty),0),expected,'export '+history);
  assert.equal(historyCsv(r).split('\r\n').length,r.rows.length+1);
 }
 const detail=await readErpReconciliation(f.db,actor,{view:'sales',...filter});
 assert.equal(detail.shops.flatMap(s=>s.amounts).reduce((n,x)=>n+x.qty,0),expected,'shop source');
 const snap=f.svc.status(actor);
 assert.equal(snap.daily.flatMap(d=>d.groups.flatMap(g=>g.rows)).reduce((n,x)=>n+x.qty,0),expected,'recent ERP lines');
}

test('移交生效但权限未同步时所有入口只见其余店铺，接管后不继承前任历史',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());
 const {admin,malaysia,indonesia}=f.users;
 for(const id of ['1','2'])assignShop(f,id,malaysia);
 directory(f,1,f.day,malaysia);
 await verifyPersonalSales(f,malaysia,9);
 const old=await personalSalesScope(f.db,malaysia,{from:f.day,to:f.day});
 directory(f,2,'2026-12-02',indonesia);
 assert.deepEqual(f.sqlite.prepare('SELECT qty FROM '+personalRecords).all(old.rows),[],'stale grants blocked at SQL read');
 assert.equal((await f.targets(malaysia)).total.qty,7);
 await verifyPersonalSales(f,malaysia,7);
 api.setActor(malaysia);
 const response=await api.GET(new Request('http://localhost/api/system'));
 const system=await response.json();
 assert.equal(response.status,200,JSON.stringify(system.error));
 assert.equal(system.sales.reduce((n,r)=>n+r.qty,0),7);
 assert.equal(system.imports.reduce((n,r)=>n+r.total_qty,0),7);
 assignShop(f,'1',indonesia,'2026-12-02');
 const current=await operatorWorkspaceActor(f.db,indonesia,workspace);
 await verifyPersonalSales(f,current,0);
 assert.equal((await f.targets(current)).total.qty,null);
 const all=await f.targets(admin);
 assert.equal(all.total.qty,9);assert.equal(all.shopSummary.qty,9);
 assert.equal(all.people.find(p=>p.id===malaysia.id).qty,9);
});

test('交接当天旧单归原负责人，新发订单归接手人，复核替代与冲销不重复计入',async t=>{
 const f=await prepare({initialOwner:true});t.after(()=>f.sqlite.close());
 const {admin,malaysia,indonesia,finance}=f.users;
 assignShop(f,'1',indonesia);assignShop(f,'2',malaysia);
 directory(f,2,f.day,indonesia);
 const current=await operatorWorkspaceActor(f.db,indonesia,workspace);
 await verifyPersonalSales(f,current,0);
 const extra=structuredClone(f.records[0]);
 extra.orderNumber='NEW-ORDER';extra.onlineOrderNumber='NEW-ONLINE';
 Object.assign(extra.skuList[0],{orderSkuId:10,quantity:4,payAmount:40});
 f.records.push(extra);
 const state=await f.sync();
 const approve=f.request(state);
 assert.equal((await f.targets(current)).total.qty,null);
 f.svc.dailyReview(finance,approve);
 const mine=await f.targets(current);
 assert.equal(mine.total.qty,4);assert.equal(mine.total.revenueCny,80);
 const detail=await sources(f,current,mine.rows[0].key);
 assert.deepEqual(detail.rows.map(r=>r.orderId),['NEW-ORDER']);
 await verifyPersonalSales(f,current,4);await verifyPersonalSales(f,malaysia,7);
 const all=await f.targets(admin);
 assert.equal(all.total.qty,13);assert.equal(all.shopSummary.qty,13);
 assert.equal(all.people.find(p=>p.id===malaysia.id).qty,9);
 assert.equal(all.people.find(p=>p.id===indonesia.id).qty,4);
 assert.equal((await readSalesDashboard(f.db,admin,{from:f.day,to:f.day},'2026-12-02')).totalQty,13);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM sales_imports WHERE reversed_at IS NOT NULL').get().n,1);
});

test('首次名单不倒推上月，补拉旧单保留无主，新月份正常归属',async t=>{
 const f=await prepare({day:'2026-11-30'});t.after(()=>f.sqlite.close());
 const {admin,malaysia}=f.users;
 for(const id of ['1','2'])assignShop(f,id,malaysia,'2026-12-01');
 directory(f,1,'2026-12-01',malaysia);
 const report=a=>readSalesTargets(f.db,a,'2026-11',{fx:{rates:{CNY:1,MYR:.5}},now:new Date('2026-12-02T08:00:00Z')});
 const all=await report(admin);
 assert.equal(all.total.qty,9);assert.equal(all.shopSummary.qty,9);
 assert.equal(all.people.find(p=>p.id==='unassigned').qty,9);
 assert.equal((await report(malaysia)).total.qty,null);
 await verifyPersonalSales(f,malaysia,0);
 const row=all.shopRows.find(s=>s.shopId==='1'&&!s.ownerId);
 const evidence=await readSalesTargets(f.db,admin,'2026-11',{source:row.key});
 assert.equal(evidence.rows[0].basis,'归属待核实');
 await assert.rejects(readSalesTargets(f.db,malaysia,'2026-11',{source:row.key}),e=>e.status===404);
 const old={date:f.day,...workspace,lines:[{shopId:'1',orderNumber:'BACKFILL',lineId:'X',sku:'BAG-A',qty:1,amount:20,currency:'MYR'}]};
 persistDayEvidence(f.sqlite,old,f.sqlite.prepare('SELECT id FROM qianyi_runs LIMIT 1').get().id,'2026-12-02');
 assert.equal(f.sqlite.prepare("SELECT json_extract(payload_json,'$.ownerId') owner FROM erp_facts WHERE id=?").get(old.lines[0].factId).owner,null);
 for(const r of f.records){
  r.orderNumber='NEXT-'+r.orderNumber;r.onlineOrderNumber='NEXT-'+r.onlineOrderNumber;
  r.shippingTime=Date.parse('2026-12-01T08:00:00+08:00');
 }
 await f.svc.sync(admin,{date:'2026-12-01'});
 assert.equal((await f.targets(malaysia)).total.qty,9);
 const cross={from:f.day,to:'2026-12-01'};
 assert.equal((await readSalesDashboard(f.db,malaysia,cross,'2026-12-02')).totalQty,9);
 assert.equal((await readSalesDashboard(f.db,admin,cross,'2026-12-02')).totalQty,18);
});

test('两店目标交接只计一次，现任待接收时不显示全部落实，转交后旧业绩仍归原人',async t=>{
 const f=await prepare();t.after(()=>f.sqlite.close());
 const {admin,malaysia,indonesia}=f.users;
 for(const id of ['1','2'])assignShop(f,id,malaysia);
 directory(f,1,f.day,malaysia);
 await saveSalesTarget(f.db,admin,{month:period,reason:'原主管两家店铺目标',allocations:['1','2'].map(id=>shopGoal(id,malaysia))});
 const start=(await f.targets(admin)).shopSummary;
 assert.equal(start.ownerAssigned,2);
 assert.equal(start.achievement,.9);
 directory(f,2,'2026-12-02',indonesia);assignShop(f,'1',indonesia,'2026-12-02');
 const {shopSummary:s,shopRows}=await f.targets(admin);
 assert.deepEqual([s.assigned,s.scopeCount,s.ownerAssigned,s.pendingHandover],[2,2,1,1]);
 assert.equal(s.targetRevenue,200);assert.equal(s.budgetCny,60);
 assert.equal(s.revenueCny,180);assert.equal(s.achievement,null);assert.equal(s.quantityAchievement,null);
 assert.equal(shopRows.filter(r=>r.assignmentConflict).length,1);
 const next=await operatorWorkspaceActor(f.db,indonesia,workspace);
 const personal=await f.targets(next);
 assert.equal(personal.total.pendingHandover,1);
 assert.equal(personal.rows[0].target,null);
 assert.equal(personal.rows[0].previousTarget,undefined);
 await saveSalesTarget(f.db,admin,shopGoal('1',indonesia,{version:1,transferFrom:malaysia.id}));
 const after=await f.targets(admin);
 assert.equal(after.shopSummary.ownerAssigned,2);assert.equal(after.shopSummary.pendingHandover,0);
 assert.equal(after.shopSummary.revenueCny,180);
 assert.equal(after.people.find(r=>r.id===malaysia.id).qty,9);
 assert.equal((await f.targets(next)).rows[0].target.owner_id,indonesia.id);
});
