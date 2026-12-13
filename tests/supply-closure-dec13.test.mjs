import test from 'node:test';
import assert from 'node:assert/strict';
import {transportFixture} from './transport-fixture.mjs';
import {loadForecast} from '../lib/forecast.ts';

async function received(t,quarantineQty=0){
 const f=await transportFixture(),db=f.sqlite;t.after(()=>db.close());
 const created=await f.createTransport();assert.equal(created.status,200,created.error);
 db.exec("UPDATE transport_legs SET stage='awaiting_receipt'; UPDATE transport_batches SET status='active'");
 const leg=()=>db.prepare('SELECT * FROM transport_legs').get(),item=()=>db.prepare('SELECT * FROM transport_leg_items').get();
 const receipt=await f.post(f.sea,'receiveTransportLeg',{legId:leg().id,receiptNo:'TEST-RCV',proofRef:'TEST-PROOF',items:[{id:item().id,receivedQty:10,quarantineQty}]});
 assert.equal(receipt.status,200,receipt.error);
 const shelf=(shelvedQty,confirmationId='S1')=>f.post(f.users.indonesia,'confirmTransportShelf',{legItemId:item().id,shelvedQty,listingRef:'LIST-X',confirmationId});
 const hold=(a,p)=>f.post(a,'resolveInventoryHold',{legItemId:item().id,reason:'测试隔离处置依据',...p});
 const batch=()=>db.prepare('SELECT * FROM transport_batches').get();
 const counts=()=>[db.prepare('SELECT COUNT(*) n FROM transport_shelf_confirmations').get().n,db.prepare("SELECT COUNT(*) n FROM inventory_movements WHERE movement_type='确认上架'").get().n,item().pending_shelf_qty,item().sellable_qty];
 return {...f,leg,item,shelf,hold,batch,counts};
}
test('闭环05 上架终态更新失败回滚整笔，重试、重放、存量修复不重复过账',async t=>{
 const f=await received(t),db=f.sqlite;
 db.exec("CREATE TEMP TRIGGER test_shelf_fault BEFORE UPDATE ON transport_batches WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'guard_test_failure'); END");
 const failed=await f.shelf(10);assert.equal(failed.status,409,failed.error);assert.deepEqual(f.counts(),[0,0,10,0]);assert.equal(f.leg().stage,'shelf_pending');
 db.exec('DROP TRIGGER test_shelf_fault');
 for(let i=0;i<2;i++){const result=await f.shelf(10);assert.equal(result.status,200,result.error);}
 assert.equal((await f.shelf(9)).status,409);assert.deepEqual(f.counts(),[1,1,0,10]);assert.equal(f.batch().status,'completed');
 db.exec("UPDATE transport_legs SET stage='shelf_pending'; UPDATE transport_batches SET status='active'");
 const repair=await f.post(f.users.admin,'resolveInventoryHold',{repairShelf:true,legId:f.leg().id});assert.equal(repair.status,200,repair.error);
 assert.equal(f.leg().stage,'on_shelf');assert.equal(f.batch().status,'completed');assert.deepEqual(f.counts(),[1,1,0,10]);
});
test('闭环12 隔离件转供应链，放行转运营，报损经独立审批后销账',async t=>{
 const f=await received(t,2),{supply,admin}=f.users;
 const first=await f.shelf(8);assert.equal(first.status,200,first.error);
 assert.equal(f.leg().stage_owner,'供应链');assert.equal(f.item().quarantine_qty,2);
 const release=await f.hold(supply,{resolution:'release',qty:1});assert.equal(release.status,200,release.error);
 assert.equal(f.leg().stage_owner,'运营');assert.equal((await f.shelf(1,'S2')).status,200);
 assert.equal(f.leg().stage_owner,'供应链');
 const submitted=await f.hold(supply,{resolution:'writeoff',qty:1});assert.ok(submitted.ok,submitted.error);
 const approve={requestId:submitted.id,decision:'approve'};
 assert.equal((await f.hold(supply,approve)).status,403);
 assert.equal((await f.hold(supply,{resolution:'release',qty:1})).status,409);
 const approved=await f.hold(admin,approve);assert.ok(approved.ok,approved.error);
 assert.equal((await f.hold(admin,approve)).status,409);
 assert.equal(f.leg().stage,'on_shelf');assert.equal(f.batch().status,'completed');
 assert.deepEqual(f.counts(),[2,2,0,9]);assert.equal(f.item().quarantine_qty,0);
 assert.equal(f.sqlite.prepare("SELECT SUM(qty) n FROM transport_writeoff_requests WHERE status='approved'").get().n,1);
});
test('闭环11 同一实体仓只计本仓可核定数量，真实超容时阻止建批次',async t=>{
 const f=await transportFixture(),db=f.sqlite;t.after(()=>db.close());
 db.exec("UPDATE warehouses SET capacity_qty=1 WHERE id='warehouse-1'");
 const r=await f.createTransport();assert.equal(r.status,409);assert.match(r.error,/超过容量/);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM transport_batches').get().n,0);
});
test('闭环 日报待核时预测覆盖天数随之撤销',async t=>{
 const f=await transportFixture(),db=f.sqlite;t.after(()=>db.close());
 const date='2026-12-04',stamp=date+'T00:00:00Z';
 db.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,file_name,source_batch_ref,row_count,total_qty,actor_id,created_at,report_kind) VALUES('TEST-COVERAGE','TEST-COVERAGE',?,'印尼','TikTok','TEST','TEST',0,0,?,?,'zero')").run(date,f.users.admin.id,stamp);
 const days=async()=>{const result=await loadForecast(f.db,f.users.admin,'2026-12-05');return result.suggestions.find(r=>r.site==='印尼'&&r.channel==='TikTok'&&r.sku==='BAG-A')?.dataDays;};
 const before=await days();assert.ok(before>0,String(before));
 db.prepare("INSERT INTO qianyi_sales_batches(business_date,site,channel,import_id,fingerprint,status,updated_at) VALUES(?,'印尼','TikTok','TEST-COVERAGE','A','review',?)").run(date,stamp);
 assert.equal(await days(),before-1);
});
