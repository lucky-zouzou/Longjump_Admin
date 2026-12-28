import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {createQianyiStock,aggregateQianyiStock} from '../server/qianyi-stock.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {reversalStatements} from '../lib/inventory-guard.mjs';
import {absorptionTimeSql,stockProgress} from '../lib/clearance-progress.mjs';
import {inventoryValuation} from '../lib/finance-inventory.mjs';
const now=()=>new Date('2026-12-04T06:00:00Z');
const warehouse={id:1,name:'TEST WAREHOUSE',country:'ID',status:'UNLOCK'};
const rules=[{id:'1',name:warehouse.name,site:'印尼',allocation:'shared'}];
const row=(qty=101)=>({warehouseId:1,warehouse:warehouse.name,sku:'BAG-A',total:qty+7,available:qty,allocated:5,unavailable:2});
function setup(clock=now){
 const f=fixture(),db=f.sqlite,stock=createQianyiStock({db,now:clock});let n=0;
 db.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1").run(JSON.stringify(rules));
 const snapshot=(inventory=[row()],readCursor=stock.cursor())=>{const id='stock-run-'+ ++n;db.prepare('INSERT INTO qianyi_runs(id,status,started_at) VALUES(?,?,?)').run(id,'success',clock().toISOString());db.prepare('INSERT INTO qianyi_stock_reads VALUES(?,?,?)').run(id,readCursor,clock().toISOString());for(const [kind,data]of [['warehouses',[warehouse]],['inventory',inventory]])db.prepare('INSERT INTO qianyi_snapshots VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(kind,scope) DO UPDATE SET payload_json=excluded.payload_json,count=excluded.count,fetched_at=excluded.fetched_at,run_id=excluded.run_id').run(kind,'all','2026-12-03','2026-12-03',JSON.stringify(data),data.length,clock().toISOString(),id);};
 const move=(type,delta,channel='TikTok')=>db.prepare('INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),'印尼',channel,'BAG-A','TEST',type,delta,0,type,'TEST-REF','TEST',f.users.admin.id,clock().toISOString());
 const qty=ch=>db.prepare('SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?').get('印尼',ch,'BAG-A').qty;
 snapshot();return {...f,stock,snapshot,move,qty};
}
test('physical source conserves available quota, dedicated stock and manual transfers',()=>{
 const f=setup();try{
  f.stock.apply(f.users.admin);
  f.sqlite.prepare("UPDATE inventory_balances SET reserved_qty=3 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();
  f.move('渠道库存调拨',-10);f.move('渠道库存调拨',10,'Shopee');f.snapshot();
  f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),41);assert.equal(f.qty('Shopee'),60);
  assert.equal(f.stock.preview().pools.find(p=>p.sku==='BAG-A').status,'ready','our own reconciliation movements are not racing warehouse shipments');
  assert.equal(f.sqlite.prepare("SELECT reserved_qty FROM inventory_balances WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").get().reserved_qty,3);
  const count=f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n;f.stock.apply(f.users.admin);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,count);
  const grouped=aggregateQianyiStock([warehouse],[row()],rules.map(r=>({...r,allocation:'TikTok'})),[{sku:'BAG-A'}]);assert.equal(grouped.pools[0].TikTok,101);assert.equal(grouped.pools[0].shared,0);
 }finally{f.sqlite.close();}
});
test('missing, ambiguous, duplicate, negative and unbalanced sources are never zeroed',()=>{
 assert.throws(()=>aggregateQianyiStock([warehouse],[row(),row()],rules,[{sku:'BAG-A'}]),/重复/);
 assert.throws(()=>aggregateQianyiStock([warehouse],[{...row(),total:0}],rules,[{sku:'BAG-A'}]),/异常/);
 assert.throws(()=>aggregateQianyiStock([warehouse],[{...row(),available:-1}],rules,[{sku:'BAG-A'}]),/异常/);
 assert.throws(()=>aggregateQianyiStock([warehouse],[],[],[]),/全部仓库/);
 const a=aggregateQianyiStock([warehouse],[{...row(),sku:'OTHER'}],rules,[{sku:'BAG-A'}]);assert.equal(a.pools.length,0);assert.equal(a.unmatched[0].total,108);
 const f=setup();try{f.stock.apply(f.users.admin);f.snapshot([]);f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),51);assert.match(f.stock.status().plan.pools.find(p=>p.sku==='BAG-A').issue,/本次未返回/);}finally{f.sqlite.close();}
});
test('pending outbound holds quota without freezing physical mirror',()=>{
 const f=setup();try{f.stock.apply(f.users.admin);f.move('营销样品出库',-3);f.sqlite.exec("UPDATE inventory_balances SET qty=qty-3 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");f.snapshot([row(98)]);
  f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),46);const p=f.stock.preview();assert.match(p.pools.find(p=>p.sku==='BAG-A').issue,/出入库/);
  assert.throws(()=>f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A'},token:p.token,evidence:''}),/单号/);
  f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A'},token:p.token,evidence:'TEST-QY-OUT-001 已核对样品出库'});assert.equal(f.qty('TikTok'),49);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM qianyi_stock_confirmations').get().n,1);
  f.snapshot([row(96)]);f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),48);
 }finally{f.sqlite.close();}
});
test('a local shipment during remote read cannot be acknowledged against that old snapshot',()=>{
 const f=setup();try{const read=f.stock.cursor();f.move('线下发货',-2);f.snapshot([row(90)],read);const p=f.stock.preview();assert.throws(()=>f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A'},token:p.token,evidence:'TEST-OUT 已登记'}),/出入库/);assert.equal(f.qty('TikTok'),10);}finally{f.sqlite.close();}
});
test('an unresolved initial outbound is not forgotten when it ages out of seven days',()=>{
 let date=now();const f=setup(()=>date);try{
  f.move('营销样品出库',-2);f.snapshot();f.stock.apply(f.users.admin);
  assert.equal(f.stock.preview().pools[0].status,'review');
  date=new Date('2026-12-14T06:00:00Z');
  f.snapshot();f.stock.apply(f.users.admin);
  assert.equal(f.stock.preview().pools[0].status,'review');assert.equal(f.qty('TikTok'),49);
 }finally{f.sqlite.close();}
});
test('stale preview is rejected; workflow holds cannot freeze physical mirror',()=>{
 const f=setup();try{
  let p=f.stock.preview();f.move('渠道库存调拨',1);f.move('渠道库存调拨',-1,'Shopee');assert.throws(()=>f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A'},token:p.token,evidence:'TEST 已核对'}),/变化/);
  f.sqlite.exec("UPDATE inventory_balances SET pending_shelf_qty=1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");f.snapshot();f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),52);assert.match(f.stock.preview().pools[0].issue,/待上架/);
  f.sqlite.exec("UPDATE inventory_balances SET pending_shelf_qty=0,reserved_qty=90 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");assert.match(f.stock.preview().pools[0].issue,/已锁/);
 }finally{f.sqlite.close();}
});
test('financial reversal does not restock an external report or a sale absorbed by physical stock',async()=>{
 const f=setup();try{
  assert.deepEqual(reversalStatements(f.db,{source:{inventory_effect:'external'},records:[{sku:'BAG-A',qty:3}]}),[]);
  f.stock.apply(f.users.admin);const source={id:'OLD',site:'印尼',channel:'TikTok',created_at:'2026-12-01T00:00:00Z'};
  f.sqlite.prepare('INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(source.id,'OLD-KEY','2026-12-01',source.site,source.channel,1,3,f.users.admin.id,source.created_at);
  await f.db.batch(reversalStatements(f.db,{source,records:[{sku:'BAG-A',name:'TEST',qty:3}],reason:'TEST REVERSE',actorId:f.users.admin.id,timestamp:now().toISOString()}));assert.equal(f.qty('TikTok'),51);
  f.sqlite.exec("UPDATE qianyi_stock_pools SET applied_at='2026-12-05T06:00:00Z'");
  const reversal=f.sqlite.prepare(`SELECT m.*,${absorptionTimeSql} absorbed_at FROM inventory_movements m WHERE reference_id='OLD'`).get();
  assert.equal(reversal.absorbed_at,now().toISOString());
  const sale={import_id:source.id,qty:3,business_date:'2026-12-01',reversed_at:now().toISOString()};
  const headers=new Map([[source.id,{...source,...sale}]]);
  const matches=proof=>stockProgress([sale],[{reference_id:source.id,reference_type:'销售导入',qty_delta:-3},proof],headers).stockMatched;
  assert(matches(reversal));
  assert(!matches({...reversal,absorbed_at:'2026-12-05T06:00:00Z'}));
  assert(!matches({...reversal,absorbed_at:null}));
 }finally{f.sqlite.close();}
});
test('external sales import succeeds despite negative legacy balance and never deducts it twice',async()=>{
 const f=setup();try{
  f.sqlite.exec("UPDATE qianyi_settings SET stock_source='local'; UPDATE inventory_balances SET qty=-100 WHERE site='印尼' AND sku='BAG-A';UPDATE qianyi_settings SET stock_source='qianyi',import_enabled=1,start_date='2026-12-01'");
  const remote={orders:async()=>[{orderNumber:'QY-1',shopId:1,currency:'IDR',shippingTime:Date.parse('2026-12-03T06:00:00Z'),status:'SHIPPED',skuList:[{orderSkuId:1,sku:'bag-a',quantity:2,payAmount:200}]}],list:async type=>type==='QUERY_SHOP_LIST'?[{shopId:1,name:'TEST',siteCode:'ID',platform:'TIKTOK',currency:'IDR',status:'UNLOCK',authExpiredStatus:'NORMAL'}]:[]};
  const svc=createQianyiSync({db:f.sqlite,client:remote,credentials:()=>null,now});await svc.sync(f.users.admin,{date:'2026-12-03'});await svc.sync(f.users.admin,{date:'2026-12-03'});
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM sales_records').get().n,1);assert.equal(f.sqlite.prepare('SELECT inventory_effect FROM sales_imports').get().inventory_effect,'external');assert.equal(f.qty('TikTok'),-100);assert.equal(f.sqlite.prepare("SELECT count(*) n FROM inventory_movements WHERE reference_type='千易销售同步'").get().n,0);
 }finally{f.sqlite.close();}
});
test('maintenance blocks physical writes atomically',()=>{
 const f=setup();try{f.sqlite.prepare("INSERT INTO system_maintenance(id,mode,token_hash,actor_id,expires_at,updated_at) VALUES('global','backup','TEST',?,'2099-01-01','2026-12-04')").run(f.users.admin.id);assert.throws(()=>f.stock.apply(f.users.admin),/guard_maintenance/);assert.equal(f.qty('TikTok'),10);}finally{f.sqlite.close();}
});
test('finance keeps ERP non-sellable assets separate; stale views remain visible but cannot apply',async()=>{
 const f=setup();try{
  f.stock.apply(f.users.admin);
  const v=(await inventoryValuation(f.db)).rows.find(r=>r.site==='印尼'&&r.sku==='BAG-A'&&r.channel==='千易实物');
  assert.equal(v.totalQty,108);assert.equal(v.reserved,5);assert.equal(v.quarantine,2);assert.equal(v.actualValueCny,null);
  f.sqlite.exec("UPDATE qianyi_snapshots SET fetched_at='2026-12-03T00:00:00Z'");
  assert.equal(f.stock.status().plan.stale,true);assert.equal(f.stock.status().plan.pools[0].available,101);
  assert.throws(()=>f.stock.apply(f.users.admin),/超过1小时/);
 }finally{f.sqlite.close();}
});
test('explicit exclusions stay out of stock and daily sales even if the code later exists',async()=>{
 const f=setup();try{
  const {qianyiDayGroups}=await import('../lib/qianyi-model.mjs');
  const svc=createQianyiSync({db:f.sqlite,client:{},credentials:()=>null,now});
  const s=svc.settings();svc.configure(f.users.admin,{syncEnabled:false,importEnabled:false,startDate:'',version:s.version,stockSource:'qianyi',warehouseRules:rules,excludedSkus:['BAG-A'],confirmed:true});
  const p=f.stock.preview();assert.equal(p.unmatched.length,0);assert.equal(p.pools.some(r=>r.sku==='BAG-A'),false);assert.deepEqual(p.excludedSkus,['BAG-A']);
  f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),10);
  const shop={id:'1',site:'印尼',channel:'TikTok',active:1,auth_status:'NORMAL'};
  const order={shopId:1,orderNumber:'EXCLUDED',status:'SHIPPED',shippingTime:Date.parse('2026-12-03T06:00:00Z'),currency:'IDR',skuList:[{orderSkuId:1,sku:'BAG-A',quantity:2,payAmount:200}]};
  let g=qianyiDayGroups([order],[shop],'2026-12-03',['BAG-A'])[0];assert.equal(g.orderCount,0);assert.deepEqual(g.rows,[]);assert.deepEqual(g.issues,[]);
  g=qianyiDayGroups([{...order,skuList:[...order.skuList,{orderSkuId:2,sku:'KEEP',quantity:3,payAmount:300}]}],[shop],'2026-12-03',['BAG-A'])[0];assert.equal(g.orderCount,1);assert.equal(g.rows[0].sku,'KEEP');assert.equal(g.rows[0].qty,3);assert.equal(g.rows[0].amount,300);
 }finally{f.sqlite.close();}
});

test('missing values never count as zero/current stock and cannot authorize new holds; explicit zero is current',async()=>{
 const {currentInventory}=await import('../lib/qianyi-inventory-view.mjs');
 const {stockForSku}=await import('../lib/wholesale-catalog.mjs');
 const f=setup();try{
  f.stock.apply(f.users.admin);f.snapshot([]);f.stock.apply(f.users.admin);
  const rows=await currentInventory(f.db,f.sqlite.prepare("SELECT * FROM inventory_balances WHERE site='印尼'").all());
  const a=rows.find(r=>r.sku==='BAG-A');assert.equal(a.physicalTotal,null);assert.equal(a.historicalPhysicalTotal,108);assert.equal(a.sourceState,'missing');assert.equal(a.quotaKnown,false);assert.equal(stockForSku(rows,'BAG-A').available,null);
  assert.throws(()=>f.sqlite.exec("UPDATE inventory_balances SET reserved_qty=1 WHERE site='印尼' AND sku='BAG-A'"),/guard_qianyi_source_missing/);
  assert.throws(()=>f.sqlite.exec("UPDATE inventory_balances SET qty=qty-1 WHERE site='印尼' AND sku='BAG-A'"),/guard_qianyi_source_missing/);
  assert.equal((await inventoryValuation(f.db)).rows.find(r=>r.sku==='BAG-A'&&r.channel==='千易实物').totalQty,null);
  f.snapshot([{...row(0),total:0,allocated:0,unavailable:0}]);f.stock.apply(f.users.admin);
  const zero=(await currentInventory(f.db,f.sqlite.prepare("SELECT * FROM inventory_balances WHERE site='印尼'").all())).find(r=>r.sku==='BAG-A');assert.equal(zero.physicalTotal,0);assert.equal(zero.quotaKnown,true);
 }finally{f.sqlite.close();}
});
test('one missing warehouse row cannot turn a partial country subtotal into current stock',()=>{
 const f=setup(),w2={...warehouse,id:2,name:'SECOND'};try{
  f.sqlite.prepare('UPDATE qianyi_settings SET warehouse_rules_json=?').run(JSON.stringify([...rules,{...rules[0],id:'2',name:w2.name}]));
  const read=xs=>{f.snapshot(xs);f.sqlite.prepare("UPDATE qianyi_snapshots SET payload_json=? WHERE kind='warehouses'").run(JSON.stringify([warehouse,w2]));};
  read([row(100),{...row(20),warehouseId:2,warehouse:w2.name}]);f.stock.apply(f.users.admin);
  read([row(90)]);f.stock.apply(f.users.admin);
  const p=f.sqlite.prepare("SELECT * FROM qianyi_physical_stock WHERE sku='BAG-A' AND site='印尼'").get();assert.equal(p.state,'missing');assert.equal(p.total,134);assert.match(f.stock.preview().pools.find(p=>p.sku==='BAG-A').issue,/本次未返回/);
  read([row(90),{...row(0),warehouseId:2,warehouse:w2.name}]);f.stock.apply(f.users.admin);assert.equal(f.sqlite.prepare("SELECT state FROM qianyi_physical_stock WHERE sku='BAG-A' AND site='印尼'").get().state,'current');
 }finally{f.sqlite.close();}
});
test('physical count updates despite quota deficit or closed month; finance counts physical stock once',async()=>{
 const f=setup();try{
  f.stock.apply(f.users.admin);f.sqlite.exec("UPDATE inventory_balances SET reserved_qty=50,pending_shelf_qty=9,quarantine_qty=2 WHERE site='印尼' AND sku='BAG-A' AND channel='TikTok'");
  f.snapshot([row(20)]);f.stock.apply(f.users.admin);const p=f.stock.preview().pools.find(p=>p.sku==='BAG-A');assert.equal(p.total,27);assert.match(p.issue,/渠道份额不足/);assert.equal(f.qty('TikTok'),10);
  const v=(await inventoryValuation(f.db)).rows.find(r=>r.sku==='BAG-A'&&r.site==='印尼'&&r.channel==='千易实物');assert.equal(v.totalQty,27);
  f.sqlite.prepare("INSERT INTO finance_period_events(id,month,revision,status,snapshot_json,evidence,actor_id,created_at) VALUES('close-test','2026-12',1,'closed','{}','TEST',?,?)").run(f.users.admin.id,now().toISOString());
  f.snapshot([row(80)]);f.stock.apply(f.users.admin);assert.equal(f.sqlite.prepare("SELECT total FROM qianyi_physical_stock WHERE sku='BAG-A' AND site='印尼'").get().total,87);assert.equal(f.qty('TikTok'),10,'closed quota ledger is not rewritten');
 }finally{f.sqlite.close();}
});
const remoteLog=(bill,qty=4,extra={})=>({warehouseName:warehouse.name,warehouseId:1,sku:'BAG-A',billNumber:bill,uniqueId:'LOG-1',inventoryBefore:100,inventoryAfter:100-qty,inventoryDiff:-qty,operateTime:'2026-12-04 12:00:00',...extra});
async function outgoing(f,qty=4){const id=await f.create({qty,businessDate:'2026-12-01'});await f.approve(id);await f.ship(id,qty,'2026-12-04',{warehouse:warehouse.name,erpBillNumber:'QY-OUT-1',erpWarehouse:warehouse.name});return f.sqlite.prepare('SELECT * FROM wholesale_shipments WHERE order_id=?').get(id);}
async function saveLogs(f,raw,options={}){const {persistInventoryLogs}=await import('../server/qianyi-outbound.mjs');const run=f.stock.source().snapshot.run_id;return persistInventoryLogs(f.sqlite,raw,warehouse,run,now().toISOString(),options.range);}
test('offline shipment auto-match covers both channel allocations, is idempotent and does not deduct physical twice',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const f=setup();try{
  f.stock.apply(f.users.admin);const s=await outgoing(f);assert.equal(s.erp_bill_number,'QY-OUT-1');
  assert.equal(f.sqlite.prepare("SELECT SUM(pending_outbound_qty) n FROM qianyi_quota_state WHERE site='印尼' AND sku='BAG-A'").get().n,4);
  f.snapshot([row(97)]);await saveLogs(f,[remoteLog('QY-OUT-1')]);f.stock.apply(f.users.admin);
  assert.equal(f.stock.preview().outbound.find(x=>x.id===s.id||x.shipmentNo===s.shipment_no).status,'matched');
  assert.equal(f.qty('TikTok')+f.qty('Shopee'),97);
  assert.equal(f.sqlite.prepare("SELECT total FROM qianyi_physical_stock WHERE sku='BAG-A' AND site='印尼'").get().total,104);
  f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok')+f.qty('Shopee'),97);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM qianyi_outbound_claims').get().n,1);
  // Later correction invalidates the link, even after its movement watermark advanced.
  t.mock.timers.tick(1000);f.snapshot([row(98)]);await saveLogs(f,[remoteLog('QY-OUT-1',3)]);f.stock.apply(f.users.admin);
  assert.equal(f.stock.preview().outbound[0].status,'changed');assert.equal(f.qty('TikTok')+f.qty('Shopee'),94);
  const p=f.stock.preview();f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A'},token:p.token,evidence:'QY-OUT-1 修订后重新核对出库'});assert.equal(f.qty('TikTok')+f.qty('Shopee'),98);
  f.snapshot([row(98)]);f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok')+f.qty('Shopee'),98,'confirmed changed version does not hold quota again');
 }finally{f.sqlite.close();}
});
test('matching rejects wrong quantity, stale logs, ambiguous local bills and post-snapshot shipments',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const f=setup();try{
  f.stock.apply(f.users.admin);await outgoing(f);f.snapshot([row(97)]);await saveLogs(f,[remoteLog('QY-OUT-1',3)]);assert.equal(f.stock.preview().outbound[0].status,'unmatched');
  await saveLogs(f,[remoteLog('QY-OUT-1')]);f.snapshot([row(97)]);assert.equal(f.stock.preview().outbound[0].status,'unmatched','previous-run unconfirmed log is insufficient');
  await saveLogs(f,[remoteLog('QY-OUT-1')]);assert.equal(f.stock.preview().outbound[0].status,'matched');
  await saveLogs(f,[remoteLog('QY-OUT-1'),remoteLog('QY-OUT-1',1,{uniqueId:'UNKNOWN-LINE',sku:'NOT-IN-CATALOG'})]);
  assert.equal(f.stock.preview().outbound[0].status,'unmatched','unmapped remote SKU must prevent partial document matching');
  const cursor=f.stock.source().readCursor;await outgoing(f);f.snapshot([row(93)],cursor);await saveLogs(f,[remoteLog('QY-OUT-1',8)]);assert.ok(f.stock.preview().outbound.every(r=>r.status==='ambiguous'));
 }finally{f.sqlite.close();}
});
test('sample dispatch matches exact full manifest, warehouse and source number',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const base=setup();try{
  base.stock.apply(base.users.admin);const {marketingSamplesFixture}=await import('./marketing-samples-fixture.mjs');const f=marketingSamplesFixture(base),{id}=await f.create();await f.approve(id);await f.assign(id);await f.ship(id,4,{erpBillNumber:'SAMPLE-QY-1',erpWarehouse:warehouse.name});
  base.snapshot([row(97)]);await saveLogs(base,[remoteLog('SAMPLE-QY-1')]);base.stock.apply(base.users.admin);assert.equal(base.stock.preview().outbound[0].status,'matched');assert.equal(base.qty('TikTok')+base.qty('Shopee'),97);
  const {persistInventoryLogs}=await import('../server/qianyi-outbound.mjs');assert.throws(()=>persistInventoryLogs(base.sqlite,[remoteLog('SAMPLE-QY-1',4,{warehouseName:'WRONG'})],warehouse,'x',now().toISOString()),/仓库不一致/);
  t.mock.timers.tick(1000);base.snapshot([row(101)]);await saveLogs(base,[],{range:{from:'2026-12-01',to:'2026-12-05'}});base.stock.apply(base.users.admin);assert.equal(base.stock.preview().outbound[0].status,'changed','deleted remote evidence reopens reconciliation');
 }finally{base.sqlite.close();}
});
test('denied log API leaves automatic association pending but never blocks physical refresh',async()=>{
 const f=setup();try{
  const remote={orders:async()=>[],list:async type=>{
   if(type==='QUERY_INVENTORY_LOG_LIST')throw Object.assign(Error('no permission'),{code:'NO_PERMISSION'});
   if(type==='QUERY_SHOP_LIST')return[{shopId:1,name:'TEST',siteCode:'ID',platform:'TIKTOK',currency:'IDR',status:'UNLOCK',authExpiredStatus:'NORMAL'}];
   if(type==='QUERY_WAREHOUSE_LIST')return[warehouse];if(type==='QUERY_SIMPLE_LIST_INVENTORY_V2')return[row(80)];return[];
  }};
  await createQianyiSync({db:f.sqlite,client:remote,credentials:()=>null,now}).sync(f.users.admin,{date:'2026-12-03'});
  assert.equal(f.sqlite.prepare("SELECT total FROM qianyi_physical_stock WHERE sku='BAG-A' AND site='印尼'").get().total,87);
  assert.equal(f.qty('TikTok'),40);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM qianyi_outbound_matches').get().n,0);
  const run=f.sqlite.prepare('SELECT summary_json FROM qianyi_runs ORDER BY rowid DESC LIMIT 1').get();assert.match(run.summary_json,/inventoryLogs/);
 }finally{f.sqlite.close();}
});
test('local inbound, historical wholesale returns and manual reports never add or subtract ERP physical stock',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const f=setup();try{
  f.stock.apply(f.users.admin);
  const {previewInbound,submitInbound}=await import('../lib/inbound.mjs');
  f.sqlite.prepare("INSERT INTO warehouses(id,code,site,channel,name,active,created_at,updated_at) VALUES('TEST-IN','TEST-IN','印尼','TikTok','TEST-IN',1,'2026-01-01','2026-01-01')").run();
  const p=await previewInbound(f.db,f.users.admin,{rows:[{receiptNo:'TEST-RECEIVE',businessDate:'2026-12-04',site:'印尼',channel:'TikTok',sku:'BAG-A',qty:3,proofRef:'TEST-RECEIVE-PROOF',warehouseCode:'TEST-IN',note:'TEST physical receipt evidence'}]});
  assert.equal(p.lines[0].after.available,p.lines[0].before.available);
  await submitInbound(f.db,f.users.admin,{rows:p.rows,previewToken:p.token,confirmed:true});assert.equal(f.qty('TikTok'),51);
  const s=await outgoing(f);const before=f.qty('TikTok')+f.qty('Shopee');
  const item=f.sqlite.prepare('SELECT id FROM wholesale_order_items WHERE order_id=?').get(s.order_id);
  await f.change(f.users.admin,s.order_id,'orderReturn',{itemId:item.id,qty:1,resellable:true,businessDate:'2026-12-04',proofRef:'TEST RETURN RECEIPT',reason:'TEST actual returned parcel',receivedConfirmed:true});
  assert.equal(f.qty('TikTok')+f.qty('Shopee'),before,'physical return waits for ERP mirror');
  const {svc}=await import('./system-fixture.mjs');svc.setDb(f.db);
  await svc.salesImport(f.users.indonesia,{site:'印尼',channel:'TikTok',businessDate:'2026-12-03',sourceBatchRef:'TEST-MANUAL',importKey:'TEST-MANUAL-UNIQUE-001',rows:[{sku:'BAG-A',qty:1,amount:200}]});
  assert.equal(f.qty('TikTok')+f.qty('Shopee'),before);assert.equal(f.sqlite.prepare("SELECT inventory_effect FROM sales_imports WHERE source_batch_ref='TEST-MANUAL'").get().inventory_effect,'external');
  assert.equal(f.sqlite.prepare("SELECT total FROM qianyi_physical_stock WHERE site='印尼' AND sku='BAG-A'").get().total,108);
  await assert.rejects(()=>svc.inventoryAdjust(f.users.admin,{site:'印尼',channel:'TikTok',sku:'BAG-A',countedQty:999,reason:'TEST MUST NOT OVERRIDE'}),/guard_qianyi_no_local_count/);
 }finally{f.sqlite.close();}
});

test('physical history, quota, exact outbound links and review versions survive backup restore',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});
 const {mkdtempSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {createBackup,restoreBackup}=await import('../server/backup.mjs'),{fileBucket,openDatabase}=await import('../server/storage.mjs');
 const dir=mkdtempSync(join(tmpdir(),'lj-qianyi-mirror-backup-')),f=setup();let restored;
 try{
  f.stock.apply(f.users.admin);await outgoing(f);f.snapshot([row(97)]);await saveLogs(f,[remoteLog('QY-OUT-1')]);f.stock.apply(f.users.admin);
  f.snapshot([row(98)]);await saveLogs(f,[remoteLog('QY-OUT-1',3)]);f.stock.apply(f.users.admin);
  const p=f.stock.preview();f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A'},token:p.token,evidence:'QY-OUT-1 真实修订出库已核对'});
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM qianyi_outbound_reviews').get().n,1);
  f.snapshot([]);f.stock.apply(f.users.admin);
  const tables=['qianyi_physical_stock','qianyi_quota_state','qianyi_inventory_logs','qianyi_outbound_matches','qianyi_outbound_claims','qianyi_warehouse_stock_seen','qianyi_outbound_reviews','qianyi_stock_confirmations'];
  const expected=tables.map(t=>f.sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all());
  const file=join(dir,'backup.tar');await createBackup({DB:f.db,WHOLESALE_FILES:fileBucket(join(dir,'files'))},file);
  await restoreBackup(file,join(dir,'restored'));restored=openDatabase(join(dir,'restored','business.sqlite'));
  tables.forEach((t,i)=>assert.deepEqual(restored.sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all(),expected[i],t));
  assert.deepEqual(restored.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{restored?.sqlite.close();f.sqlite.close();rmSync(dir,{recursive:true,force:true});}
});

test('manual confirmation releases a single document even on the same site and SKU',()=>{
 const f=setup();try{
  f.stock.apply(f.users.admin);f.move('线下发货',-4);f.move('线下发货',-4);f.snapshot([row(97)]);
  f.stock.apply(f.users.admin);
  const p=f.stock.preview(),pool=p.pools.find(r=>r.sku==='BAG-A'&&r.site==='印尼');
  const only={site:pool.site,sku:pool.sku},evidence='DOC-1 已核对出库',sum=()=>f.qty('TikTok')+f.qty('Shopee');
  assert.equal(sum(),89);assert.equal(pool.pending.length,2);
  assert.throws(()=>f.stock.apply(f.users.admin,{only,token:p.token,evidence}),/请选择|选择一笔/);
  only.movementId=pool.pending[0].id;
  f.stock.apply(f.users.admin,{only,token:p.token,evidence});assert.equal(sum(),93);
  f.snapshot([row(97)]);f.stock.apply(f.users.admin);assert.equal(sum(),93);
  const fresh=f.stock.preview();
  assert.throws(()=>f.stock.apply(f.users.admin,{only,token:fresh.token,evidence}),/选择一笔/);
  only.movementId=pool.pending[1].id;
  f.stock.apply(f.users.admin,{only,token:fresh.token,evidence:'DOC-2 已核对出库'});assert.equal(sum(),97);
 }finally{f.sqlite.close();}
});

test('闭环08 缺行后历史配额不充当现量，旧审批预检立即失效，明确零有效',async t=>{
 const {checkPlanInventory,confirmPlanInventory,reviewedInventoryGuards}=await import('../lib/plan-integrity.mjs');
 const f=setup(()=>new Date());t.after(()=>f.sqlite.close());f.stock.apply(f.users.admin);
 const items=[{sku:'BAG-A',allocations:[{site:'印尼',channel:'TikTok'}]}];
 const old=await checkPlanInventory(f.db,items);
 assert.equal(old.snapshot[0].qty,51);
 f.snapshot([]);f.stock.apply(f.users.admin);
 const missing=await checkPlanInventory(f.db,items);
 assert.equal(missing.snapshot[0].qty,null);assert.equal(missing.snapshot[0].historicalQuota,51);
 assert.match(missing.issues[0].reason,/本次未返回/);
 assert.throws(()=>confirmPlanInventory(missing,{inventoryAcknowledged:true,inventorySnapshot:old.snapshot}),/库存已变化/);
 await assert.rejects(async()=>await f.db.batch(reviewedInventoryGuards(f.db,f.users.admin,old)));
 await f.db.batch(reviewedInventoryGuards(f.db,f.users.admin,missing));
 f.snapshot([row(0)]);f.stock.apply(f.users.admin);
 assert.equal((await checkPlanInventory(f.db,items)).snapshot[0].qty,0);
});
test('闭环11 千易仓容使用目标实体仓总量，共享仓合并两平台，其他仓互不影响，缺行须待核',async t=>{
 const {transportCapacityGuards}=await import('../lib/transport-capacity.mjs');
 const f=setup(()=>new Date());t.after(()=>f.sqlite.close());f.stock.apply(f.users.admin);
 const names=[['A','TikTok'],['B','Shopee']];
 for(const [id,channel] of names)f.sqlite.prepare("INSERT INTO warehouses(id,site,channel,code,name,capacity_qty,created_at,updated_at) VALUES(?,'印尼',?,?,?,120,'test','test')").run(id,channel,'W-'+id,warehouse.name);
 const other={...warehouse,id:2,name:'OTHER'};
 f.sqlite.prepare("UPDATE qianyi_snapshots SET payload_json=? WHERE kind='warehouses'").run(JSON.stringify([warehouse,other]));
 f.sqlite.prepare("UPDATE qianyi_settings SET warehouse_rules_json=? WHERE id=1").run(JSON.stringify([...rules,{...rules[0],id:'2',name:'OTHER'}]));
 f.sqlite.prepare("UPDATE qianyi_snapshots SET payload_json=? WHERE kind='inventory'").run(JSON.stringify([row(),{...row(800),warehouseId:2,warehouse:'OTHER'}]));
 const warehouses=f.sqlite.prepare('SELECT * FROM warehouses').all();
 const capacity=qty=>transportCapacityGuards(f.db,f.users.admin,warehouses,new Map([['A',10],['B',qty]]));
 await f.db.batch(await capacity(2));
 await assert.rejects(capacity(3),/预计占用121/);
 f.sqlite.prepare("UPDATE qianyi_snapshots SET payload_json='[]' WHERE kind='inventory'").run();
 await assert.rejects(capacity(1),/仓容待核.*本次未返回/);
});

test('two wholesale shipments of one SKU can be independently reviewed without ERP log permission',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const f=setup();try{
  f.stock.apply(f.users.admin);await outgoing(f);await outgoing(f);f.snapshot([row(97)]);f.stock.apply(f.users.admin);
  const sum=()=>f.qty('TikTok')+f.qty('Shopee');
  assert.equal(sum(),89);
  for(const n of [1,2]){
   const p=f.stock.preview(),m=p.pools.find(p=>p.sku==='BAG-A'&&p.site==='印尼').pending[0];
   assert.ok(m.shipmentNo);
   f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A',movementId:m.id},token:p.token,evidence:'核准单据 '+m.shipmentNo});
   f.snapshot([row(97)]);f.stock.apply(f.users.admin);
   assert.equal(sum(),89+4*n);
   assert.equal(f.stock.preview().outbound.filter(r=>r.status==='confirmed').length,n);
  }
 }finally{f.sqlite.close();}
});

function stockJob(f,{logs=[remoteLog('QY-OUT-1')],inventory=[row(97)],shopError=false}={}){
 const seen=[];
 const client={list:async type=>{
  seen.push(type);
  if(type==='QUERY_WAREHOUSE_LIST')return [warehouse];
  if(type==='QUERY_INVENTORY_LOG_LIST'){if(logs instanceof Error)throw logs;return logs;}
  if(type==='QUERY_SIMPLE_LIST_INVENTORY_V2'){if(inventory instanceof Error)throw inventory;return inventory;}
  if(type==='QUERY_SHOP_LIST'&&shopError)throw Object.assign(Error('shop query failed'),{code:'DENIED'});
  throw Error('Stock-only refresh called an unrelated query');
 }};
 return {seen,service:createQianyiSync({db:f.sqlite,client,credentials:()=>null,now})};
}
test('仅刷新库存和出库，失败不丢占用，授权后重试精准匹配原单且不重复写销售',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const f=setup();t.after(()=>f.sqlite.close());
 f.stock.apply(f.users.admin);await outgoing(f);
 const blocked=stockJob(f,{logs:Object.assign(Error('PRIVATE'),{code:'NO_PERMISSION'})});
 await assert.rejects(blocked.service.sync(f.users.finance,{stockOnly:true}),e=>e.status===403);
 assert.equal(blocked.seen.length,0);
 await blocked.service.sync(f.users.admin,{stockOnly:true});
 assert.deepEqual(blocked.seen,['QUERY_WAREHOUSE_LIST','QUERY_INVENTORY_LOG_LIST','QUERY_SIMPLE_LIST_INVENTORY_V2']);
 const pending=blocked.service.status(f.users.admin).stock;
 assert.equal(pending.logCode,'NO_PERMISSION');assert.doesNotMatch(pending.logError,/PRIVATE/);
 assert.equal(pending.plan.outbound[0].status,'unmatched');
 const pool=pending.plan.pools.find(p=>p.sku==='BAG-A');
 assert.equal(pool.total,104);assert.equal(pool.quotaQty[0]+pool.quotaQty[1],93);
 const {service}=stockJob(f);
 await service.sync(f.users.admin,{stockOnly:true});await service.sync(f.users.admin,{stockOnly:true});
 const done=service.status(f.users.admin).stock;
 assert.equal(done.logCode,'');assert.equal(done.plan.outbound[0].status,'matched');assert.equal(done.plan.outbound[0].kind,'wholesale');
 assert.equal(f.qty('TikTok')+f.qty('Shopee'),97);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM qianyi_outbound_claims').get().n,1);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_imports').get().n,0);
 assert.equal(f.sqlite.prepare('SELECT state FROM reconciliation_cases WHERE case_key=?').get(JSON.stringify(['stock','印尼','BAG-A'])).state,'resolved');
});
test('库存读取或校验失败不会单独发布新仓库、流水和游标，旧快照仍可追溯',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const f=setup();t.after(()=>f.sqlite.close());
 f.stock.apply(f.users.admin);await outgoing(f);
 const original=f.stock.source().snapshot.run_id;
 for(const inventory of [Object.assign(Error('disconnect'),{code:'NETWORK'}),[row(97),row(97)]]){
  const {service}=stockJob(f,{inventory});
  await service.sync(f.users.admin,{stockOnly:true});
  const status=service.status(f.users.admin).stock;
  assert.ok(status.inventoryError);
  assert.equal(status.plan.runId,original);assert.equal(status.logRead,null);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM qianyi_inventory_logs').get().n,0);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM qianyi_outbound_matches').get().n,0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM qianyi_stock_reads').get().n,1);
 }
});
test('坏流水整批回滚但不阻止实物同步，店铺读取失败也保留库存刷新',async t=>{
 const f=setup();t.after(()=>f.sqlite.close());f.stock.apply(f.users.admin);
 const {service}=stockJob(f,{shopError:true,logs:[remoteLog('BILL-1'),remoteLog('BILL-2',2,{uniqueId:'LOG-2',inventoryAfter:500})]});
 await service.sync(f.users.admin);
 const data=service.status(f.users.admin);
 assert.equal(data.stock.plan.pools.find(p=>p.sku==='BAG-A').total,104);
 assert.match(data.stock.logError,/数量/);
 assert.deepEqual(data.runs[0].summary.errors.map(e=>e.resource),['shops','inventoryLogs']);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM qianyi_inventory_logs').get().n,0);
});
test('未返回 SKU 只显示上次实物时间与历史量，从未读取的 SKU 不虚构历史零',async t=>{
 const f=setup();t.after(()=>f.sqlite.close());f.stock.apply(f.users.admin);
 const {service}=stockJob(f,{inventory:[],logs:[]});await service.sync(f.users.admin,{stockOnly:true});
 const pending=service.status(f.users.admin).stock.plan.pools;
 assert.deepEqual(pending.find(p=>p.sku==='BAG-A').history,{at:now().toISOString(),total:108});
 assert.equal(pending.find(p=>p.sku==='BAG-B').history,null);
 assert.ok(pending.every(p=>p.missing));
});
test('人工核单只处理选中 SKU，不代复查日报，失败读取的旧快照不能释放其他占用',async t=>{
 t.mock.timers.enable({apis:['Date'],now:now()});const f=setup();t.after(()=>f.sqlite.close());
 f.stock.apply(f.users.admin);f.move('线下发货',-3);f.move('线下发货',-4);
 const {service}=stockJob(f,{logs:[]});await service.sync(f.users.admin,{stockOnly:true});
 const {refreshCase}=await import('../server/erp-evidence.mjs');
 const day='2026-12-01',key=JSON.stringify(['daily',day,'印尼','TikTok']);
 f.sqlite.prepare("INSERT INTO qianyi_sales_batches VALUES(?,'印尼','TikTok',NULL,'fp','review','待核对',?)").run(day,now().toISOString());
 refreshCase(f.sqlite,{key,kind:'daily',scope:{site:'印尼',channel:'TikTok',date:day},sourceVersion:'fp',issue:'待核对',at:now().toISOString()});
 f.sqlite.prepare("UPDATE reconciliation_cases SET state='recheck' WHERE case_key=?").run(key);
 const args=()=>{
  const plan=service.status(f.users.admin).stock.plan;
  const pool=plan.pools.find(p=>p.sku==='BAG-A');
  return {token:plan.token,site:pool.site,sku:pool.sku,movementId:pool.pending[0].id,evidence:'QY-人工复核凭据'};
 };
 service.confirmStock(f.users.admin,args());
 assert.equal(f.qty('TikTok')+f.qty('Shopee'),93);
 assert.equal(f.sqlite.prepare('SELECT state FROM reconciliation_cases WHERE case_key=?').get(key).state,'recheck');
 const {service:failed}=stockJob(f,{inventory:Error('read failure')});
 await failed.sync(f.users.admin,{stockOnly:true});
 assert.throws(()=>failed.confirmStock(f.users.admin,args()),/先刷新库存/);
 assert.equal(f.qty('TikTok')+f.qty('Shopee'),93);
});
test('按需库存刷新只允许管理员同源发起，同步途中拒绝重复点击',async t=>{
 const f=setup();t.after(()=>f.sqlite.close());
 const {service}=stockJob(f);
 const {createQianyiHandler}=await import('../server/qianyi-http.mjs');
 const {Readable}=await import('node:stream');
 const origin='https://test.example',handler=createQianyiHandler(service,origin);
 async function call(actor,from=origin){
  const req=Readable.from([JSON.stringify({action:'syncStock'})]);req.method='POST';req.headers={origin:from};
  let code=0;await handler(req,{writeHead(s){code=s;},setHeader(){},end(){}},actor);return code;
 }
 assert.equal(await call(f.users.admin,'https://another.example'),403);
 assert.equal(await call(f.users.finance),403);
 const {promise,resolve}=Promise.withResolvers();
 const held=createQianyiSync({db:f.sqlite,client:{list:async()=>promise},now});
 const job=held.sync(f.users.admin,{stockOnly:true});
 const state=await call(f.users.admin);resolve([]);await job;
 assert.equal(state,409);
 assert.equal(await call(f.users.admin),202);
 while(service.status(f.users.admin).running)await new Promise(r=>setImmediate(r));
 assert.equal(service.status(f.users.admin).runs[0].summary.stockOnly,true);
});
