import test from 'node:test';
import assert from 'node:assert/strict';
import {transportFixture} from './transport-fixture.mjs';
import {race,svc} from './system-fixture.mjs';
import {loadTransitLots} from '../lib/transit-stock.mjs';
import {readClosureCenter,mutateClosureCenter} from '../lib/closure-center.mjs';
import {updateAssignedCase} from '../lib/reconciliation-work.mjs';
import {changedInboundIssue} from '../lib/transport-inbound.mjs';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';

async function setup(t){
 const f=await transportFixture(),sql=f.sqlite;
 t.after(()=>sql.close());
 const created=await f.createTransport();assert.equal(created.status,200,created.error);
 sql.exec("UPDATE transport_legs SET stage='awaiting_receipt'; UPDATE transport_batches SET status='active'");
 const leg=()=>sql.prepare('SELECT * FROM transport_legs').get();
 const item=()=>sql.prepare('SELECT * FROM transport_leg_items').get();
 const batch=()=>sql.prepare('SELECT status FROM transport_batches').get().status;
 const stock=()=>sql.prepare("SELECT * FROM inventory_balances WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").get();
 const payload=(receiptNo,receivedQty,quarantineQty=0)=>({legId:leg().id,receiptNo,proofRef:'TEST-PROOF',items:[{id:item().id,receivedQty,quarantineQty}]});
 const receive=(...args)=>f.post(f.sea,'receiveTransportLeg',payload(...args));
 const shelf=(shelvedQty,confirmationId,actor=f.users.indonesia)=>f.post(actor,'confirmTransportShelf',{legItemId:item().id,shelvedQty,confirmationId,listingRef:'TEST-PAGE'});
 const tasks=async actor=>(await workspaceTasks(f.db,actor)).filter(r=>r.tab==='batches'&&r.entity===leg().id);
 return {...f,leg,item,batch,stock,payload,receive,shelf,tasks};
}

test('分批收货期间先上架合格品，按渠道分配待办，余货单独保留在途',async t=>{
 const f=await setup(t),before=f.stock().qty;
 assert.equal((await f.receive('FIRST',8,2)).status,200);
 const tasks=await f.tasks(f.users.indonesia);
 assert.equal(tasks.length,1);assert.equal(tasks[0].title,'确认上架');assert.match(tasks[0].detail,/6 件/);
 assert.deepEqual(await f.tasks(f.users.malaysia),[]);
 assert.equal((await f.shelf(6,'S1',f.users.malaysia)).status,403);
 assert.equal((await f.shelf(7,'OVER')).status,409);
 assert.equal((await f.shelf(4,'S1')).status,200);
 assert.equal((await f.shelf(4,'S1')).replayed,true);
 assert.equal((await f.shelf(2,'S2')).status,200);
 assert.equal(f.leg().stage,'awaiting_receipt');assert.equal(f.leg().stage_owner,'海运');
 assert.equal(f.batch(),'active');assert.equal(f.item().sellable_qty,6);
 assert.equal(f.stock().qty,before+6);assert.equal(f.stock().quarantine_qty,2);
 assert.deepEqual(await f.tasks(f.users.indonesia),[]);
 assert.equal((await loadTransitLots(f.db)).find(l=>l.source==='transport:'+f.item().id).qty,2);
 assert.equal((await f.shelf(1,'HELD')).status,409);
 assert.ok((await f.tasks(f.users.supply)).some(r=>r.title==='处理隔离件'));
 const release=await f.post(f.users.supply,'resolveInventoryHold',{legItemId:f.item().id,resolution:'release',qty:2,reason:'补充质检凭证'});
 assert.equal(release.status,200,release.error);assert.equal((await f.shelf(2,'S3')).status,200);
 assert.equal(f.leg().stage,'awaiting_receipt');assert.equal(f.stock().qty,before+8);
 assert.equal((await f.receive('FINAL',2)).status,200);
 assert.equal(f.leg().stage,'shelf_pending');assert.equal(f.batch(),'active');
 assert.equal((await f.shelf(2,'S4')).status,200);assert.equal(f.leg().stage,'on_shelf');
 assert.equal(f.batch(),'completed');assert.equal(f.stock().qty,before+10);
 assert.equal((await f.shelf(4,'S1')).replayed,true);assert.equal(f.stock().qty,before+10);
});

test('两张旧表单分批确认同一批时，即使余量充足也不能再次上架；原请求可安全重试',async t=>{
 const f=await setup(t),before=f.stock().qty;
 assert.equal((await f.receive('PART',8)).status,200);
 const version=f.leg().version;
 const confirm=(confirmationId,v=version)=>f.post(f.users.indonesia,'confirmTransportShelf',{
   legItemId:f.item().id,shelvedQty:3,listingRef:'LIST-3',confirmationId,version:v
 });
 assert.equal((await confirm('first')).status,200);
 assert.equal((await confirm('first')).replayed,true);
 const stale=await confirm('second');
 assert.equal(stale.status,409);
 assert.match(stale.error,/刷新.*待上架/);
 assert.equal(f.item().pending_shelf_qty,5);
 assert.equal(f.stock().qty,before+3);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM transport_shelf_confirmations').get().n,1);
 assert.equal((await confirm('second',f.leg().version)).status,200);
 assert.equal(f.item().pending_shelf_qty,2);
 assert.equal(f.stock().qty,before+6);
});

test('千易接管实物时，分批上架只减少本地待上架，不叠加到库存或渠道份额',async t=>{
 const f=await setup(t),before=f.stock().qty;
 f.sqlite.exec("UPDATE qianyi_settings SET stock_source='qianyi'");
 assert.equal((await f.receive('QY-1',8)).status,200);
 assert.equal((await f.shelf(8,'QY-S1')).status,200);
 assert.equal(f.stock().pending_shelf_qty,0);assert.equal(f.item().sellable_qty,8);
 assert.equal(f.stock().qty,before);assert.equal(f.leg().stage,'awaiting_receipt');
 assert.equal(f.sqlite.prepare("SELECT qty_delta FROM inventory_movements WHERE movement_type='确认上架'").get().qty_delta,0);
});

test('分批签收与上架并发时只提交符合版本的操作，重试不丢失余货',async t=>{
 const f=await setup(t);
 assert.equal((await f.receive('FIRST',8)).status,200);
 const [arrival,shelf]=await race(f,()=>svc.receiveTransportLeg(f.sea,f.payload('NEXT',2)),()=>f.shelf(8,'S1'));
 assert.equal(arrival.ok,false);assert.equal(arrival.error.status,409);
 assert.equal(shelf.value.status,200);assert.equal(f.item().received_qty,8);
 assert.equal((await f.receive('NEXT',2)).status,200);assert.equal(f.item().pending_shelf_qty,2);
 assert.equal((await f.shelf(8,'S1')).replayed,true);assert.equal(f.item().pending_shelf_qty,2);
 assert.equal((await f.shelf(2,'S2')).status,200);assert.equal(f.batch(),'completed');
});

test('百世和千易自动核对期间不催人工重报，多条异常合并并按分批负责人流转',async t=>{
 const f=await setup(t),sql=f.sqlite,legId=f.leg().id;
 sql.exec(`UPDATE qianyi_settings SET stock_source='qianyi';
    UPDATE transport_batches SET carrier_name='百世集团';
    UPDATE transport_legs SET eta='2020-01-01';
    INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES('other','other@example.test','海运乙','海运','2026-01-01','2026-01-01')`);
 const now=new Date().toISOString();
 sql.prepare(`INSERT INTO best_transport_tracking(id,leg_id,waybill,snapshot_json,last_success_at,last_attempt_at)
      VALUES('W1',?,'BS123456',?,?,?)`).run(legId,JSON.stringify({country:'ID',status:'签收',groups:[]}),now,now);
 const closure=()=>readClosureCenter(f.db,f.users.admin,{kind:'transport'});
 assert.equal((await f.receive('PART',8)).status,200);
 sql.exec("UPDATE transport_legs SET updated_at='2020-01-01'");
 assert.equal((await closure()).items.length,0);
 for(const actor of [f.sea,f.users.supply,f.users.admin])assert.deepEqual(await f.tasks(actor),[]);
 assert.equal((await f.tasks(f.users.indonesia)).length,1);
 for(const message of ['短收 1 件','破损 1 件'])sql.prepare('INSERT INTO transport_inbound_issues VALUES(?,?,?,?,?)').run(legId,'QY-3','BAG-A',message,now);
 const tasks=await f.tasks(f.sea);
 assert.equal(tasks.length,1);assert.equal(tasks[0].title,'核对到仓异常');assert.match(tasks[0].detail,/2 项/);
 assert.deepEqual(await f.tasks({...f.sea,id:'other'}),[]);
 const diagnosis=await closure();
 assert.equal(diagnosis.items.length,1);
 const issue=diagnosis.items[0];
 assert.ok(issue.eligibleOwnerIds.includes(f.sea.id));assert.ok(!issue.eligibleOwnerIds.includes('other'));
 const assignment={action:'assign',version:diagnosis.version,items:[{key:issue.key,version:0}],
   ownerId:f.sea.id,reviewDate:new Date(Date.now()+86400000).toISOString().slice(0,10),evidence:'请核实签收凭证'};
 await assert.rejects(mutateClosureCenter(f.db,f.users.admin,{...assignment,ownerId:'other'}),/不覆盖/);
 await mutateClosureCenter(f.db,f.users.admin,assignment);
 assert.deepEqual(await f.tasks(f.sea),[]);
 assert.equal((await workspaceTasks(f.db,f.sea)).filter(r=>r.reconciliationKey===issue.key).length,1);
 const [stale]=await race(f,()=>updateAssignedCase(f.db,f.sea,{key:issue.key,version:1,state:'working',
   reviewDate:assignment.reviewDate,evidence:'已核对签收单'}),async()=>sql.exec("UPDATE transport_legs SET assigned_user_id='other'"));
 assert.equal(stale.ok,false);assert.equal(stale.error.status,409);
 assert.equal((await workspaceTasks(f.db,f.sea)).filter(r=>r.reconciliationKey===issue.key).length,0);
 assert.equal((await closure()).items[0].needsTransfer,true);
});

test('普通在途由百世更新，仍保留超期提醒；手工签收和千易单号核对各自独立',async t=>{
 const f=await setup(t),sql=f.sqlite,legId=f.leg().id,now=new Date().toISOString();
 sql.exec("UPDATE transport_batches SET carrier_name='百世集团'; UPDATE transport_legs SET stage='sea_freight',eta='2099-12-31'");
 sql.prepare(`INSERT INTO best_transport_tracking(id,leg_id,waybill,snapshot_json,last_success_at,last_attempt_at)
      VALUES('W2',?,'BS234567',?,?,?)`).run(legId,JSON.stringify({country:'ID',status:'在途',groups:[]}),now,now);
 assert.deepEqual(await f.tasks(f.sea),[]);
 sql.exec("UPDATE transport_legs SET eta='2020-01-01'");
 assert.equal((await f.tasks(f.sea))[0].title,'核对运输延误');
 sql.exec("UPDATE transport_legs SET stage='awaiting_receipt'");
 assert.equal((await f.tasks(f.sea))[0].title,'登记仓库签收数量');
 sql.exec("DELETE FROM best_transport_tracking; UPDATE qianyi_settings SET stock_source='qianyi'");
 sql.prepare('INSERT INTO transport_inbound_refs VALUES(?,?,?,?)').run(legId,'QY-REF',f.sea.id,now);
 assert.deepEqual(await f.tasks(f.sea),[]);
});

test('千易已关联凭证被修改、撤回或撤销时不再催上架，保护并发提交并保留已确认重试',async t=>{
 const f=await setup(t),sql=f.sqlite,now=new Date().toISOString();
 sql.exec("UPDATE qianyi_settings SET stock_source='qianyi'");
 const receipt=await f.receive('QY-ONE',8);assert.equal(receipt.status,200);
 sql.prepare(`INSERT INTO qianyi_inventory_logs(source_key,warehouse_id,warehouse_name,site,sku,bill_number,qty_delta,operated_at,source_hash,payload_json,run_id,fetched_at)
    VALUES('K-1','1','测试目的仓','印尼','BAG-A','QY-ONE',8,?,'first','{}','R1',?)`).run(now,now);
 sql.prepare(`INSERT INTO transport_inbound_links(source_key,source,source_hash,source_kind,source_id,leg_id,leg_item_id,receipt_id,document_no,waybill,site,channel,sku,qty,matched_at)
    VALUES('K-1','qianyi','first','log','K-1',?,?,?,'QY-ONE','BS123456','印尼','TikTok','BAG-A',8,?)`).run(f.leg().id,f.item().id,receipt.receiptId,now);
 const issue=(document,message)=>sql.prepare('INSERT INTO transport_inbound_issues VALUES(?,?,?,?,?)').run(f.leg().id,document,'BAG-A',message,now);
 issue('QY-OTHER',changedInboundIssue);issue('QY-ONE','短收 2 件');
 assert.equal((await f.shelf(2,'S1')).status,200);assert.equal((await f.tasks(f.users.indonesia)).length,1);
 const [stale]=await race(f,()=>f.shelf(2,'S2'),async()=>sql.exec("UPDATE qianyi_inventory_logs SET source_hash='revised'"));
 assert.equal(stale.value.status,409);assert.equal(f.item().pending_shelf_qty,6);
 assert.equal((await f.shelf(2,'S1')).replayed,true);
 assert.equal((await f.shelf(2,'S2')).status,409);assert.deepEqual(await f.tasks(f.users.indonesia),[]);
 sql.exec("UPDATE qianyi_inventory_logs SET source_hash='first'");
 issue('QY-ONE',changedInboundIssue);
 assert.equal((await f.shelf(2,'S2')).status,409);assert.deepEqual(await f.tasks(f.users.indonesia),[]);
 sql.exec("DELETE FROM transport_inbound_issues; DELETE FROM qianyi_inventory_logs");
 const missing=await f.shelf(2,'S2');assert.equal(missing.status,409);assert.match(missing.error,/千易/);
 assert.equal(f.item().sellable_qty,2);assert.equal(f.stock().pending_shelf_qty,6);
});
