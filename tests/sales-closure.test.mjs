import test from 'node:test';
import assert from 'node:assert/strict';
import {svc as api} from './system-fixture.mjs';
import {readHistory} from '../lib/history-query.mjs';
import {createQianyiStock} from '../server/qianyi-stock.mjs';
import {readField} from '../lib/field-sales.mjs';
import {fixture} from '../tests/fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {operatorWorkspaceActor} from '../lib/operator-workspace.mjs';
import {readSalesTargets,saveSalesTarget,salesTargetHistory} from '../lib/sales-targets.mjs';
import {readSalesDashboard} from '../lib/sales-dashboard.mjs';
async function prepare(){
const f=fixture(),now=new Date('2026-12-02T08:00:00Z'),day='2026-12-01';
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
return {...f,day,targets,svc,sync,revise,request};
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
