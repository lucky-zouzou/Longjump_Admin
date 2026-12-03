import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {marketingSampleCostSummary} from '../lib/marketing-samples.mjs';
import {mutateChannelTransfer as mutate,readChannelTransfers as read,channelTransferTasks} from '../lib/channel-stock-transfers.mjs';
import {inventoryValuation} from '../lib/finance-inventory.mjs';
function setup(base=fixture()){
 const f=base;f.transfer=(actor,p)=>mutate(f.db,actor,{operationId:crypto.randomUUID(),...p});
 f.request=(extra={},actor=f.users.indonesia)=>f.transfer(actor,{action:'create',site:'印尼',fromChannel:'TikTok',toChannel:'Shopee',reason:'同仓库存按渠道销售调整',items:[{sku:'BAG-A',qty:4}],...extra});
 f.record=id=>f.sqlite.prepare('SELECT * FROM channel_stock_transfers WHERE id=?').get(id);
 f.confirm=(id,extra={},actor=f.users.supply)=>f.transfer(actor,{action:'approve',id,version:f.record(id).version,sameLocationConfirmed:true,locationRef:'TEST-ONLY shared warehouse',note:'核实同仓实物并调整平台额度',...extra});
 f.balance=(channel,sku='BAG-A',site='印尼')=>f.sqlite.prepare('SELECT * FROM inventory_balances WHERE site=? AND channel=? AND sku=?').get(site,channel,sku);
 return f;
}
test('运营提交、供应链确认：多SKU双向守恒、财务可追溯、总库存价值参考额不变',async()=>{
 const f=setup(),before=await inventoryValuation(f.db),r=await f.request({items:[{sku:'BAG-A',qty:4},{sku:'BAG-B',qty:2}]});
 assert.equal(f.balance('TikTok').qty,10);assert.equal((await channelTransferTasks(f.db,f.users.supply)).length,1);
 await f.confirm(r.id);assert.equal(f.balance('TikTok').qty,6);assert.equal(f.balance('Shopee').qty,14);assert.equal(f.balance('TikTok','BAG-B').qty,8);
 const m=f.sqlite.prepare('SELECT * FROM inventory_movements WHERE reference_id=?').all(r.id);assert.equal(m.length,4);assert.equal(m.reduce((s,r)=>s+r.qty_delta,0),0);
 const history=await read(f.db,f.users.finance,{site:'印尼'});assert.equal(history.canCreate,false);assert.equal(history.canReview,false);assert.equal(history.orders[0].items[0].from_before,10);assert.equal(history.orders[0].status,'completed');
 assert.equal((await inventoryValuation(f.db)).totals.qty,before.totals.qty);assert.equal((await channelTransferTasks(f.db,f.users.supply)).length,0);
 const reverse=await f.request({fromChannel:'Shopee',toChannel:'TikTok'});await f.confirm(reverse.id);assert.equal(f.balance('TikTok').qty,10);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,0);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM finance_stock_history WHERE source='inventory_balances'").get().n>0,true);
});
test('锁定份额、待上架、隔离不动；缺一个SKU整单不生效',async()=>{
 const f=setup();f.sqlite.prepare("UPDATE inventory_balances SET reserved_qty=7,pending_shelf_qty=100,quarantine_qty=50 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();
 await assert.rejects(f.request(),/可用量不足/);const r=await f.request({items:[{sku:'BAG-A',qty:3},{sku:'BAG-B',qty:2}]});
 f.stock('BAG-B',1,10);await assert.rejects(f.confirm(r.id),/整单未调拨/);assert.equal(f.balance('TikTok').qty,10);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);
 f.stock('BAG-B',10,10);await f.confirm(r.id);const b=f.balance('TikTok');assert.deepEqual([b.qty,b.reserved_qty,b.pending_shelf_qty,b.quarantine_qty],[7,7,100,50]);
});
test('确认必须有同仓依据；角色、站点、停用及范围财务边界在服务端执行',async()=>{
 const f=setup();await assert.rejects(f.request({},f.users.malaysia),e=>e.status===403);await assert.rejects(read(f.db,f.users.malaysia,{site:'印尼'}),e=>e.status===403);await assert.rejects(f.request({},f.users.finance),e=>e.status===403);
 const r=await f.request();await assert.rejects(f.confirm(r.id,{},f.users.indonesia),e=>e.status===403);await assert.rejects(f.confirm(r.id,{sameLocationConfirmed:false}),/同仓/);await assert.rejects(f.confirm(r.id,{locationRef:''}),/凭据/);
 f.sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(f.users.supply.id);await assert.rejects(f.confirm(r.id),e=>e.status===403);
 f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,actor_id,reason,updated_at) VALUES(?,'scoped',?,'test restriction','2026-01-01')").run(f.users.finance.id,f.users.admin.id);
 await assert.rejects(read(f.db,f.users.finance),e=>e.status===403);
});
test('重试相同请求只生效一次；已完成不能取消/删除/改数',async()=>{
 const f=setup(),r=await f.request(),p={action:'approve',id:r.id,version:1,sameLocationConfirmed:true,locationRef:'同仓凭证',note:'核实平台库存额度',operationId:crypto.randomUUID()};
 await mutate(f.db,f.users.supply,p);const replay=await mutate(f.db,f.users.supply,p);assert.equal(replay.replayed,true);assert.equal(f.balance('TikTok').qty,6);
 await assert.rejects(mutate(f.db,f.users.supply,{...p,note:'改变提交内容'}),/标识已使用/);await assert.rejects(f.transfer(f.users.admin,{action:'cancel',id:r.id,version:2,note:'已完成退回'}),/已处理/);
 assert.throws(()=>f.sqlite.prepare('DELETE FROM channel_stock_transfers WHERE id=?').run(r.id),/immutable/);assert.throws(()=>f.sqlite.prepare('UPDATE channel_stock_transfer_lines SET qty=1 WHERE transfer_id=?').run(r.id),/immutable/);
});
test('并发竞争同一库存，原子条件拦截第二单；不会丢更新或超调',async()=>{
 const f=setup(),a=await f.request({items:[{sku:'BAG-A',qty:7}]}),b=await f.request({items:[{sku:'BAG-A',qty:7}]});
 // Simulate another committed transfer after checks but before this transaction.
 const original=f.db.batch;let injected=false;f.db.batch=async sql=>{if(!injected){injected=true;f.db.batch=original;await f.confirm(b.id);}return original(sql);};
 await assert.rejects(f.confirm(a.id),e=>e.status===409);assert.equal(f.record(a.id).status,'pending');assert.equal(f.record(b.id).status,'completed');assert.equal(f.balance('TikTok').qty,3);assert.equal(f.balance('Shopee').qty,17);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements WHERE reference_id=?').get(a.id).n,0);
});
test('任一步写入失败，余额、流水、状态及幂等声明全部回滚',async()=>{
 const f=setup(),r=await f.request();f.sqlite.exec("CREATE TRIGGER test_transfer_failure BEFORE INSERT ON inventory_movements WHEN NEW.movement_type='渠道调拨入' BEGIN SELECT RAISE(ABORT,'test injected failure'); END");
 await assert.rejects(f.confirm(r.id),/test injected/);assert.equal(f.balance('TikTok').qty,10);assert.equal(f.balance('Shopee').qty,10);assert.equal(f.record(r.id).status,'pending');assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);
 f.sqlite.exec('DROP TRIGGER test_transfer_failure');await f.confirm(r.id);assert.equal(f.balance('TikTok').qty,6);
});
test('退回、撤回不改变库存；未授权的人不能撤别人的单',async()=>{
 const f=setup(),r=await f.request();await assert.rejects(f.transfer(f.users.malaysia,{action:'cancel',id:r.id,version:1,note:'取消此调拨申请'}),e=>e.status===403);
 await f.transfer(f.users.indonesia,{action:'cancel',id:r.id,version:1,note:'需求已变化取消'});assert.equal(f.balance('TikTok').qty,10);assert.equal(f.record(r.id).status,'cancelled');
 const s=await f.request();await f.transfer(f.users.supply,{action:'reject',id:s.id,version:1,note:'两个平台仓库不同'});assert.equal(f.record(s.id).status,'rejected');
});
test('寄样库存不足→BD申请调入→供应链调拨→原寄样锁库出库→财务仍只计实际样品',async()=>{
 const f=setup(marketingSamplesFixture());f.sqlite.prepare("UPDATE inventory_balances SET qty=1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();const order=await f.create();await assert.rejects(f.approve(order.id),/可用库存不足/);
 const d=await read(f.db,f.users.bd,{sampleOrderId:order.id});assert.equal(d.canCreate,true);assert.equal(d.stocks.some(s=>s.sku==='BAG-B'),false);
 await assert.rejects(f.request({},f.users.bd),e=>e.status===403);await assert.rejects(read(f.db,f.users.other,{sampleOrderId:order.id}),e=>e.status===403);
 const r=await f.request({sampleOrderId:order.id,fromChannel:'Shopee',toChannel:'TikTok',items:[{sku:'BAG-A',qty:3}]},f.users.bd);
 await f.confirm(r.id);assert.equal(f.balance('TikTok').qty,4);assert.equal(f.balance('Shopee').qty,7);await f.approve(order.id);assert.equal(f.balance('TikTok').reserved_qty,4);
 await assert.rejects(f.request({items:[{sku:'BAG-A',qty:1}]}),/可用量不足/);
 await f.assign(order.id);await f.ship(order.id);assert.equal(f.balance('TikTok').qty,0);await f.cost(order.id,'sample');await f.cost(order.id,'freight');
 const cost=await marketingSampleCostSummary(f.db);assert.equal(cost.shipmentCount,1);assert.equal(cost.lines.length,2);assert.equal(cost.totals.sample.confirmedCnyMinor,1000);assert.equal(cost.totals.freight.confirmedCnyMinor,300);
});
test('寄样撤销之后不能继续调拨；重复申请、错误方向、超量和无关SKU被拒绝',async()=>{
 const f=setup(marketingSamplesFixture()),o=await f.create(),base={sampleOrderId:o.id,fromChannel:'Shopee',toChannel:'TikTok'};
 await assert.rejects(f.request({...base,items:[{sku:'BAG-B',qty:1}]},f.users.bd),/寄样清单/);await assert.rejects(f.request({...base,items:[{sku:'BAG-A',qty:5}]},f.users.bd),/寄样清单/);
 const r=await f.request(base,f.users.bd);await assert.rejects(f.request(base,f.users.bd),e=>e.status===409);
 await f.change(f.users.bd,o.id,'cancel',{reason:'不再寄送取消申请'});await assert.rejects(f.confirm(r.id),/寄样单已取消/);assert.equal(f.balance('Shopee').qty,10);
});
test('调入渠道尚无SKU可建立余额；非法数量、重复SKU、跨站及负库存阻断',async()=>{
 const f=setup();f.sqlite.prepare("DELETE FROM inventory_balances WHERE site='印尼' AND channel='Shopee' AND sku='BAG-A'").run();const r=await f.request();await f.confirm(r.id);assert.equal(f.balance('Shopee').qty,4);
 for(const qty of [0,-1,1.5,Infinity,1000001])await assert.rejects(f.request({items:[{sku:'BAG-A',qty}]}),/整数/);
 await assert.rejects(f.request({items:[{sku:'BAG-A',qty:1},{sku:'BAG-A',qty:1}]}),/不能重复/);await assert.rejects(f.request({toChannel:'TikTok'}),/不同渠道/);await assert.rejects(f.request({site:'国内'}),/同一站点/);
 f.stock('BAG-A',10,-1);const t=await f.request();await assert.rejects(f.confirm(t.id),/库存异常/);
});
test('维护锁、关账及确认瞬间新增锁库都不能绕过',async()=>{
 const f=setup(),r=await f.request();
 f.sqlite.prepare("INSERT INTO finance_period_events(id,month,revision,status,snapshot_json,evidence,actor_id,created_at) VALUES('closed','2099-12',1,'closed','{}','TEST',?,'2026-01-01')").run(f.users.admin.id);
 await assert.rejects(f.confirm(r.id),/关账/);assert.equal(f.balance('TikTok').qty,10);
 f.sqlite.prepare("INSERT INTO finance_period_events(id,month,revision,status,snapshot_json,evidence,actor_id,created_at) VALUES('opened','2099-12',2,'open','{}','TEST',?,'2026-01-02')").run(f.users.admin.id);
 const original=f.db.batch;let injected=false;f.db.batch=async sql=>{if(!injected){injected=true;f.sqlite.prepare("UPDATE inventory_balances SET reserved_qty=9 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();}return original(sql);};
 await assert.rejects(f.confirm(r.id),e=>e.status===409);assert.equal(f.balance('TikTok').qty,10);assert.equal(f.record(r.id).status,'pending');
 f.sqlite.prepare("INSERT INTO system_maintenance(id,mode,expires_at,updated_at) VALUES('global','backup','2099-12-31T00:00:00Z','2026-01-01') ON CONFLICT(id) DO UPDATE SET mode='backup',expires_at=excluded.expires_at").run();
 await assert.rejects(f.request({items:[{sku:'BAG-A',qty:1}]}),/备份或迁移/);
});


test('已完成调拨随全量备份恢复，双边流水、原数量和审计依据完整保留',async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {fileBucket,openDatabase}=await import('../server/storage.mjs'),{createBackup,restoreBackup}=await import('../server/backup.mjs');
 const root=mkdtempSync(join(tmpdir(),'lj-transfer-backup-'));
 try{
  const f=setup(),r=await f.request();await f.confirm(r.id);
  const path=join(root,'backup.tar'),out=join(root,'restored');await createBackup({DB:f.db,WHOLESALE_FILES:fileBucket(join(root,'files'))},path);await restoreBackup(path,out);
  const restored=openDatabase(join(out,'business.sqlite'));
  try{
   assert.deepEqual(restored.sqlite.prepare('SELECT * FROM channel_stock_transfers WHERE id=?').get(r.id),f.record(r.id));
   for(const table of ['channel_stock_transfer_lines','inventory_movements','inventory_balances','audit_logs']){
    assert.deepEqual(restored.sqlite.prepare('SELECT * FROM '+table+' ORDER BY rowid').all(),f.sqlite.prepare('SELECT * FROM '+table+' ORDER BY rowid').all(),table);
   }
  }finally{restored.sqlite.close();}
 }finally{rmSync(root,{recursive:true,force:true});}
});
