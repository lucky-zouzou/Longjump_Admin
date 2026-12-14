import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {fixture} from './fixtures.mjs';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {createQianyiHandler} from '../server/qianyi-http.mjs';
import {persistInventoryLogs} from '../server/qianyi-outbound.mjs';

const now=()=>new Date('2026-12-14T03:00:00Z');
const w={id:10,name:'印尼海鹭长隆仓',country:'ID',status:'UNLOCK'};
const log=(bill,extra={})=>({warehouseName:w.name,warehouseId:w.id,uniqueId:500,sku:'BAG-A',billNumber:bill,
 inventoryBefore:100,inventoryAfter:96,inventoryDiff:-4,operateTime:'2026-10-21 12:00:00',...extra});
const origin='https://test.example';
async function setup(t){
 t.mock.timers.enable({apis:['Date'],now:now()});
 const f=fixture(),db=f.sqlite,admin=f.users.admin;t.after(()=>db.close());
 const state={available:100,logs:[],history:[],calls:[]};
 const client={list:async(type,p)=>{
  if(type==='QUERY_WAREHOUSE_LIST')return [w];
  if(type==='QUERY_SIMPLE_LIST_INVENTORY_V2')return state.missing?[]:[{warehouseId:10,warehouse:w.name,sku:'BAG-A',total:state.available,available:state.available,allocated:0,unavailable:0}];
  assert.equal(type,'QUERY_INVENTORY_LOG_LIST');
  const day=p.operateTimeFrom.slice(0,10);state.calls.push(day);
  const rows=day<'2026-11-14'?state.history:state.logs;
  if(rows instanceof Error)throw rows;
  return rows;
 }};
 db.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1")
  .run(JSON.stringify([{id:String(w.id),site:'印尼',name:w.name,allocation:'shared'}]));
 const api=createQianyiSync({db,now,client}),handler=createQianyiHandler(api,origin);
 const sync=outboundLink=>api.sync(admin,{stockOnly:true,outboundLink});
 const current=()=>api.status(admin).stock;
 const doc=()=>current().plan.outbound[0];
 const lookup=(extra={})=>({action:'linkOutbound',shipmentKey:doc().shipmentKey,localHash:doc().localHash,
  token:current().directory.token,warehouseId:'10',bill:'00087',logDate:'',...extra});
 const alias=(value,warehouseId='10')=>({action:'mapWarehouse',alias:value,warehouseId,token:current().directory.token});
 const quota=()=>db.prepare("SELECT SUM(qty) n FROM inventory_balances WHERE site='印尼' AND sku='BAG-A' AND channel IN ('TikTok','Shopee')").get().n;
 async function post(payload,user=admin,from=origin){
  const req=Readable.from([JSON.stringify(payload)]);req.method='POST';req.headers={origin:from};
  const res={writeHead(code){this.code=code;},setHeader(){},end(json){this.data=JSON.parse(json);}};
  await handler(req,res,user);return res;
 }
 async function ship(warehouse='10',erpBillNumber=''){
  const id=await f.create({qty:4,businessDate:'2026-10-01'});await f.approve(id);
  await f.ship(id,4,'2026-10-21',{warehouse,erpBillNumber});
 }
 await sync();state.calls=[];
 return {f,db,admin,api,sync,current,doc,lookup,alias,quota,ship,state,post};
}

test('数字仓名不推断，补填跨日单号后回查原仓，重复刷新只释放一笔渠道占用',async t=>{
 const {db,doc,lookup,quota,ship,state,sync,current}=await setup(t);
 await ship();
 const original=db.prepare('SELECT * FROM wholesale_shipments').get();
 state.available=96;state.history=[log('00087',{operateTime:'2026-10-22 12:00:00'})];
 await sync();assert.equal(doc().warehouseId,'');assert.equal(doc().status,'unmatched');assert.equal(quota(),92);
 const target=lookup({bill:' 00087 ',logDate:'2026-10-22'});
 await sync(target);
 assert.equal(doc().status,'matched');assert.equal(doc().bill,'00087');assert.equal(doc().canLink,false);
 assert.ok(state.calls.includes('2026-10-22'));assert.equal(quota(),96);
 assert.deepEqual(db.prepare('SELECT * FROM wholesale_shipments').get(),original);
 await assert.rejects(sync(target),/已变化或已核对/);
 await sync();assert.equal(quota(),96);assert.equal(doc().status,'matched');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM qianyi_outbound_claims').get().n,1);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM sales_imports').get().n,0);
 assert.equal(db.prepare("SELECT total FROM qianyi_physical_stock WHERE site='印尼' AND sku='BAG-A'").get().total,96);
 assert.equal(current().plan.pools.find(p=>p.sku==='BAG-A').pending.length,0);
});

test('别名只在核定后采用，新增映射不采信旧快照，撤销不改变已关联原单和审计记录',async t=>{
 const {api,admin,doc,alias,ship,state,sync,db,current}=await setup(t);
 await ship('印尼海鹭长仓','00087');
 state.history=[log('00087')];state.available=96;
 const a=alias('印尼海鹭长仓');
 assert.throws(()=>api.mapWarehouse(admin,alias(w.name)),/已有对应/);
 assert.throws(()=>api.mapWarehouse(admin,alias('A','99')),/已核定/);
 api.mapWarehouse(admin,a);
 assert.equal(doc().status,'unmatched');assert.equal(doc().warehouse,w.name);
 assert.throws(()=>api.mapWarehouse(admin,a),/已变化/);
 await sync();assert.equal(doc().status,'matched');
 api.mapWarehouse(admin,alias(a.alias,''));
 await sync();assert.equal(doc().status,'matched');assert.equal(current().directory.aliases.length,0);
 assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE action='千易出库仓库映射'").get().n,2);
});

test('历史回查失败、撤回、缺货号或数量差异均不误放，重新匹配不影响同仓其他单',async t=>{
 const {db,doc,lookup,ship,state,sync,current,quota}=await setup(t);
 await ship();state.available=96;
 persistInventoryLogs(db,[log('OTHER',{uniqueId:812})],w,current().plan.runId,now().toISOString());
 state.history=Error('temporary');
 const initial=lookup();await sync(initial);
 assert.ok(current().historyError);assert.equal(quota(),92);assert.equal(doc().status,'unmatched');
 await assert.rejects(sync(initial),/已变化/);
 state.history=[log('00087',{inventoryAfter:95,inventoryDiff:-5})];
 await sync();assert.match(doc().reason,/数量/);assert.equal(quota(),92);
 state.history=[log('00087'),log('00087',{uniqueId:501,sku:'NOT-MAPPED'})];
 await sync();assert.equal(doc().status,'unmatched');assert.equal(quota(),92);
 state.history=[log('00087',{isDeleted:1})];
 await sync();assert.equal(doc().status,'unmatched');assert.equal(quota(),92);
 assert.equal(db.prepare("SELECT qty_delta FROM qianyi_inventory_logs WHERE bill_number='OTHER'").get().qty_delta,-4);
 state.history=[log('00088',{uniqueId:502})];await sync(lookup({bill:'00088'}));assert.equal(doc().status,'matched');assert.equal(quota(),96);
});

test('管理员同源才能提交，拒绝伪造日期、重复单号、空值及跨仓输入，补关联在后台运行',async t=>{
 const {post,alias,ship,lookup,f,state,doc,db,current}=await setup(t);
 await ship();await ship(w.name,'TAKEN');
 assert.equal((await post(alias('印尼别名'),f.users.finance)).code,403);
 assert.equal((await post(lookup(),f.users.indonesia)).code,403);
 assert.equal((await post(lookup(),f.users.admin,'https://invalid.example')).code,403);
 for(const entry of [{logDate:'2026-10-19'},{logDate:'2026-11-31'},{logDate:'2026-12-15'},{warehouseId:'99'},{bill:'  '}]){
  assert.equal((await post(lookup(entry))).code,400);
 }
 assert.equal((await post(lookup({bill:'TAKEN'}))).code,409);
 assert.equal(db.prepare('SELECT count(*) n FROM qianyi_outbound_refs').get().n,0);
 state.history=[log('00087')];const response=await post(lookup());
 assert.equal(response.code,202);assert.equal(response.data.running,true);
 for(let i=0;i<10&&current().plan.outbound[0].status!=='matched';i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(doc().status,'matched');
});

test('寄样旧仓使用已确认映射，流水原单号不同时保持待关联，补上正确编号才释放',async t=>{
 const {f,api,admin,alias,lookup,doc,state,sync,quota}=await setup(t);
 const sample=marketingSamplesFixture(f),{id}=await sample.create();await sample.approve(id);await sample.assign(id);await sample.ship(id,4);
 api.mapWarehouse(admin,alias(doc().localWarehouse));
 state.available=96;state.logs=[log('12200',{operateTime:'2026-12-14 09:01:00'})];
 await sync();assert.equal(doc().status,'unmatched');assert.equal(quota(),92);
 await sync(lookup({bill:'12200'}));assert.equal(doc().status,'matched');assert.equal(quota(),96);
});

function assertUnclaimed({db,doc}){
 assert.equal(doc().status,'unmatched');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM qianyi_outbound_matches').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM qianyi_outbound_claims').get().n,0);
}

test('负向库存调整即使同仓同号同量也不能替代发货出库凭据',async t=>{
 const f=await setup(t),{ship,state,sync,lookup,quota,doc}=f;
 await ship();state.available=96;
 state.history=[log('00087',{bizType:'ADJUSTMENT_AUTO',billType:'ADJUSTMENT'})];
 await sync(lookup());assertUnclaimed(f);assert.equal(quota(),92);
 state.history=[log('00088',{uniqueId:501,bizType:'O_ORDER',billType:'ODO'})];
 await sync(lookup({bill:'00088'}));assert.equal(doc().status,'matched');assert.equal(quota(),96);
});

test('常规与历史窗口返回相同流水编号但方向相反，历史出库不得覆盖撤回',async t=>{
 const f=await setup(t),{db,ship,state,sync,lookup,quota}=f;
 await ship();state.available=96;
 state.logs=[log('00087',{operateTime:'2026-12-13 12:00:00',inventoryDiff:4,inventoryAfter:104})];
 state.history=[log('00087')];
 await sync(lookup());assertUnclaimed(f);assert.equal(quota(),92);
 const row=db.prepare("SELECT qty_delta FROM qianyi_inventory_logs WHERE bill_number='00087'").get();
 assert.notEqual(row?.qty_delta,-4);
});

test('未填历史流水日期只认发货日，回查失败或返回空时不借用近期同号单',async t=>{
 const f=await setup(t),{ship,state,sync,lookup,quota,doc,current}=f;
 await ship();state.available=96;
 state.logs=[log('00087',{operateTime:'2026-12-13 12:00:00'})];
 state.history=Error('temporary');
 await sync(lookup());assert.ok(current().historyError);assertUnclaimed(f);assert.equal(quota(),92);
 state.history=[];
 await sync();assertUnclaimed(f);assert.equal(quota(),92);
 await sync(lookup({logDate:'2026-12-13'}));assert.equal(doc().status,'matched');assert.equal(quota(),96);
});

test('出库凭据齐全但千易实物缺行时不能认领，次轮仍需有效的同轮库存与流水',async t=>{
 const f=await setup(t),{ship,state,sync,lookup,quota,doc,current}=f;
 await ship();state.available=96;state.missing=true;state.history=[log('00087')];
 await sync(lookup());
 assert.ok(current().plan.pools.find(p=>p.site==='印尼'&&p.sku==='BAG-A').missing);
 assertUnclaimed(f);
 state.missing=false;state.logs=Error('temporary');
 await sync();assert.ok(current().logError);assertUnclaimed(f);assert.equal(quota(),92);
 state.logs=[];
 await sync();assert.equal(doc().status,'matched');assert.equal(quota(),96);
});

test('后来填写的重复单号不能撤销原关联或再次释放占用',async t=>{
 const {ship,state,sync,quota,current,db}=await setup(t);
 await ship(w.name,'00087');state.available=96;state.history=[log('00087')];await sync();assert.equal(quota(),96);
 await ship(w.name,'00087');await sync();
 assert.deepEqual(current().plan.outbound.map(s=>s.status).sort(),['ambiguous','matched']);
 assert.equal(quota(),92);assert.equal(db.prepare('SELECT COUNT(*) n FROM qianyi_outbound_claims').get().n,1);
});

test('历史回查空结果显示具体原因，手动更正单号优先回查',async t=>{
 const {ship,state,sync,quota,doc,lookup}=await setup(t);
 await ship(w.name,'00087');state.available=96;await sync();
 state.calls=[];await sync();assert.match(doc().reason,/上次回查未找到同号/);
 assert.ok(!state.calls.includes('2026-10-21'));assert.equal(quota(),92);
 state.history=[log('00088')];await sync(lookup({bill:'00088'}));
 assert.ok(state.calls.includes('2026-10-21'));assert.equal(doc().status,'matched');assert.equal(quota(),96);
});
