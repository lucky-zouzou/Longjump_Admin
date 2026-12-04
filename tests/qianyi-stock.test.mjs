import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {createQianyiStock,aggregateQianyiStock} from '../server/qianyi-stock.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {reversalStatements} from '../lib/inventory-guard.mjs';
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
 const f=setup();try{f.stock.apply(f.users.admin);f.snapshot([]);f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),51);assert.match(f.stock.status().plan.pools.find(p=>p.sku==='BAG-A').issue,/缺少/);}finally{f.sqlite.close();}
});
test('sample and offline movements block snapshot overwrite until evidence is confirmed',()=>{
 const f=setup();try{f.stock.apply(f.users.admin);f.move('营销样品出库',-3);f.sqlite.exec("UPDATE inventory_balances SET qty=qty-3 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");f.snapshot([row(98)]);
  f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),48);const p=f.stock.preview();assert.match(p.pools.find(p=>p.sku==='BAG-A').issue,/出入库/);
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
  assert.equal(f.stock.preview().pools[0].status,'review');assert.equal(f.qty('TikTok'),10);
 }finally{f.sqlite.close();}
});
test('stale preview, pending shelving, and insufficient quota for holds cannot overwrite',()=>{
 const f=setup();try{
  let p=f.stock.preview();f.move('渠道库存调拨',1);f.move('渠道库存调拨',-1,'Shopee');assert.throws(()=>f.stock.apply(f.users.admin,{only:{site:'印尼',sku:'BAG-A'},token:p.token,evidence:'TEST 已核对'}),/变化/);
  f.sqlite.exec("UPDATE inventory_balances SET pending_shelf_qty=1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");f.snapshot();f.stock.apply(f.users.admin);assert.equal(f.qty('TikTok'),10);assert.match(f.stock.preview().pools[0].issue,/待上架/);
  f.sqlite.exec("UPDATE inventory_balances SET pending_shelf_qty=0,reserved_qty=90 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");assert.match(f.stock.preview().pools[0].issue,/已锁/);
 }finally{f.sqlite.close();}
});
test('financial reversal does not restock an external report or a sale absorbed by physical stock',async()=>{
 const f=setup();try{
  assert.deepEqual(reversalStatements(f.db,{source:{inventory_effect:'external'},records:[{sku:'BAG-A',qty:3}]}),[]);
  f.stock.apply(f.users.admin);const source={id:'OLD',site:'印尼',channel:'TikTok',created_at:'2026-12-01T00:00:00Z'};
  f.sqlite.prepare('INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(source.id,'OLD-KEY','2026-12-01',source.site,source.channel,1,3,f.users.admin.id,source.created_at);
  await f.db.batch(reversalStatements(f.db,{source,records:[{sku:'BAG-A',name:'TEST',qty:3}],reason:'TEST REVERSE',actorId:f.users.admin.id,timestamp:now().toISOString()}));assert.equal(f.qty('TikTok'),51);
 }finally{f.sqlite.close();}
});
test('external sales import succeeds despite negative legacy balance and never deducts it twice',async()=>{
 const f=setup();try{
  f.sqlite.exec("UPDATE inventory_balances SET qty=-100 WHERE site='印尼' AND sku='BAG-A';UPDATE qianyi_settings SET import_enabled=1,start_date='2026-12-01'");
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
  const v=(await inventoryValuation(f.db)).rows.find(r=>r.site==='印尼'&&r.sku==='BAG-A'&&r.channel==='千易仓库占用');
  assert.equal(v.totalQty,7);assert.equal(v.reserved,5);assert.equal(v.quarantine,2);assert.equal(v.actualValueCny,null);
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
