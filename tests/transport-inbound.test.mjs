import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';
import {transportFixture} from './transport-fixture.mjs';
import {reconcileTransportInbound} from '../server/transport-inbound.mjs';
import {transportBatchProgress} from '../lib/transport-workflow.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {manageBestTracking} from '../lib/best-tracking.mjs';
import {transportVoidCandidates} from '../lib/transport-void.mjs';

const warehouse={id:10,name:'测试目的仓',country:'ID',status:'UNLOCK'};
const now=()=>new Date('2026-12-23T08:30:00.000Z');
const no='BS120004000';
const log=(qty,uniqueId=51,extra={})=>({uniqueId,warehouseName:warehouse.name,warehouseId:10,sku:'BAG-A',
 billNumber:'IN-42',bizType:'I_FIRST_LEG',billType:'ASN',inventoryDiff:qty,inventoryBefore:40,inventoryAfter:40+qty,
 operateTime:'2026-12-22 12:00:00',...extra});
const asn=(good,damaged=0,status='RECEIVING',expected=10)=>({asnNumber:'ASN-42',businessNumber:'IN-42',warehouseName:warehouse.name,
 warehouseId:10,type:'FIRST_LEG',status,trackNumber:no,asnSkuVOList:[{sku:'BAG-A',expectQuantity:expected,receiveQuantity:good+damaged,goodNum:good,damageNum:damaged}]});

async function setup(t,{total=10}={}){
 const f=await transportFixture(),db=f.sqlite;
 t.after(()=>db.close());
 assert.equal((await f.createTransport()).status,200);
 const one=(sql,...args)=>db.prepare(sql).get(...args);
 const leg=()=>one('SELECT * FROM transport_legs'),item=()=>one('SELECT * FROM transport_leg_items');
 const stock=()=>one("SELECT * FROM inventory_balances WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");
 db.prepare("UPDATE transport_batches SET carrier_name='百世集团',status='active',total_shipped_qty=?").run(total);
 db.prepare("UPDATE transport_legs SET stage='awaiting_receipt',etd='2026-11-02',total_qty=?").run(total);
 db.prepare("UPDATE transport_leg_items SET qty=?").run(total);
 db.prepare("UPDATE transport_batch_items SET shipped_qty=?").run(total);
 db.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1").run(JSON.stringify([{id:'10',name:warehouse.name,site:'印尼',allocation:'shared'}]));
 const state={logs:[],docs:[]};
 const client={list:async(type)=>{
  if(type==='QUERY_WAREHOUSE_LIST')return [warehouse];
  if(type==='QUERY_SIMPLE_LIST_INVENTORY_V2')return [{warehouseId:10,warehouse:warehouse.name,sku:'BAG-A',total,available:total,allocated:0,unavailable:0}];
  if(type==='QUERY_ASN_LIST')return state.docs;
  if(type==='QUERY_INVENTORY_LOG_LIST')return state.logs;
  throw Error('Unexpected call '+type);
 }};
 const api=createQianyiSync({db,now,client});
 const pull=async(logs,docs=[])=>{
  Object.assign(state,{logs,docs});
  const result=await api.sync(f.users.admin,{stockOnly:true});
  assert.ok(one("SELECT * FROM qianyi_snapshots WHERE kind='inventoryLogs'"),JSON.stringify(result));
 };
 const match=()=>reconcileTransportInbound(db,now().toISOString());
 const issues=()=>db.prepare('SELECT * FROM transport_inbound_issues').all().map(r=>r.message).join(',');
 const track=async()=>manageBestTracking(f.db,{},f.users.supply,{legId:leg().id,waybill:no,action:'link'},
  async()=>({country:'ID',groups:[{events:[{kind:'actual',state:'Signed',at:'2026-12-23T03:00:00Z'}]}]}));
 const shelf=async(shelvedQty,confirmationId)=>f.post(f.users.indonesia,'confirmTransportShelf',{legItemId:item().id,shelvedQty,confirmationId,listingRef:'PAGE-1'});
 const receive=async(receiptNo,receivedQty)=>f.post(f.sea,'receiveTransportLeg',{legId:leg().id,version:leg().version,receiptNo,proofRef:'RECEIPT-IMG',items:[{id:item().id,receivedQty}]});
 const ref=(documentNo,actor=f.sea,remove=false)=>f.post(actor,'linkTransportInbound',{legId:leg().id,version:leg().version,documentNo,remove});
 return {...f,leg,item,stock,pull,match,issues,track,shelf,receive,one,ref};
}

test('百世运单 → 千易入库流水 → 分批上架，2000 件先收 1600，不重复增加千易库存',async t=>{
 const f=await setup(t,{total:2000});
 await f.track();
 assert.equal(f.match().received,0);
 await f.pull([log(1600)],[asn(1600,0,'RECEIVING',2000)]);
 const before=f.stock().qty;
 assert.deepEqual(f.match(),{received:1600,history:0,verified:0,issues:0});
 assert.equal(f.stock().qty,before);
 assert.equal(f.match().received,0);
 assert.equal(f.stock().pending_shelf_qty,1600);
 const data=await f.read(f.users.admin);
 const leg=data.transportBatches[0].legs[0],progress=transportBatchProgress([leg]);
 assert.equal(leg.inboundLinks[0].waybill,no);
 assert.equal(leg.inboundLinks[0].asnNo,'ASN-42');
 assert.equal(progress.percent,'80%');assert.equal(progress.remaining,400);
 assert.equal((await f.receive('ASN-42',100)).status,409);
 assert.equal((await f.shelf(1600,'partial')).status,200);
 assert.equal(f.leg().stage,'awaiting_receipt');
 assert.equal(f.stock().qty,before);
 await f.pull([log(1600),log(400,52)],[asn(2000,0,'FINISHED',2000)]);
 assert.equal(f.match().received,400);
 assert.equal(f.stock().pending_shelf_qty,400);
 assert.equal(f.leg().stage,'shelf_pending');
 assert.equal((await f.shelf(400,'final')).status,200);
 assert.equal(f.item().sellable_qty,2000);
 assert.equal(f.match().issues,0);
 assert.equal(f.leg().stage,'on_shelf');
 assert.equal(f.one('SELECT status FROM transport_batches').status,'completed');
 assert.equal(f.one('SELECT count(*) n FROM transport_receipts').n,2);
});

test('已手工签收同单只挂凭据，冲销、数量变化不回写，不能凭承运商签收新增库存',async t=>{
 const f=await setup(t);
 await f.track();assert.equal(f.match().received,0);
 assert.equal((await f.receive('IN-42',4)).status,200);
 await f.pull([log(4)]);
 const before=f.stock();
 assert.equal(f.match().verified,4);
 assert.deepEqual(f.stock(),before);
 assert.equal(f.item().received_qty,4);
 await f.pull([log(6)]);
 assert.match((f.match(),f.issues()),/变更/);
 await f.pull([]);
 assert.match((f.match(),f.issues()),/撤销/);
 assert.equal(f.item().received_qty,4);
});

test('只补单号必须有权限，跨仓、超量、退货、歧义不自动记账，移除待核后可恢复',async t=>{
 const f=await setup(t);
 assert.equal((await f.ref('IN-42',f.users.indonesia)).status,403);
 assert.equal((await f.ref('IN-42')).status,200);
 await f.pull([log(4,1,{bizType:'I_RETURN'})]);
 assert.equal(f.match().received,0);
 await f.pull([log(11,1)]);
 assert.equal(f.match().received,0);assert.match(f.issues(),/超过/);
 f.sqlite.exec("UPDATE transport_legs SET warehouse_name='未确认仓'");
 await f.pull([log(4,1)]);
 assert.equal(f.match().received,0);assert.match(f.issues(),/目的仓/);
 assert.equal((await f.ref('IN-42',f.sea,true)).status,200);
 assert.equal(f.match().issues,0);
 f.sqlite.exec("UPDATE transport_legs SET warehouse_name='测试目的仓'");
 assert.equal((await f.ref('IN-42')).status,200);
 assert.equal(f.match().received,4);
 assert.equal((await f.ref('IN-42',f.sea,true)).status,409);
});

test('千易明确结束才报短收，破损仅列异常，合格数量可先上架',async t=>{
 const f=await setup(t);
 await f.track();await f.pull([log(6)],[asn(6,2,'FINISHED')]);
 assert.equal(f.match().received,6);
 assert.match(f.issues(),/破损 2 件/);assert.match(f.issues(),/短收 2 件/);
 assert.equal((await f.shelf(7,'wrong')).status,409);
 assert.equal((await f.shelf(6,'good')).status,200);
 assert.equal(f.item().received_qty,6);
 assert.equal(f.match().issues,2);
});

function history(f,qty=4,state='available',ref=f.leg().leg_no){
 f.sqlite.prepare("INSERT INTO inbound_documents VALUES('doc','IN-42','2026-12-21','印尼',?,'历史',?,1,'admin-1','管理员','2026-12-21')").run(ref,qty);
 f.sqlite.prepare(`INSERT INTO inbound_document_lines VALUES('doc-item','doc','BAG-A','包','印尼','TikTok','warehouse-1','W1','测试目的仓','',?,?,0,'{}','{}','2026-12-21')`).run(qty,state);
}
test('历史已入账直接补运输履约，再收到同一张千易单也不增加待上架或实物数',async t=>{
 const f=await setup(t);history(f);
 const before=f.stock();
 assert.equal(f.match().history,4);
 assert.equal(f.item().sellable_qty,4);assert.deepEqual(f.stock(),before);
 assert.equal(f.match().history,0);
 const source=await transportVoidCandidates(f.db,f.users.admin,{legId:f.leg().id});
 assert.equal(source.candidates[0].selectable,false);
 assert.equal((await f.receive('IN-42',1)).status,409);
 await f.pull([log(4)]);
 assert.equal(f.match().verified,4);
 assert.equal(f.item().received_qty,4);assert.equal(f.stock().pending_shelf_qty,0);
 assert.equal(f.one('SELECT count(*) n FROM transport_receipts').n,1);
 assert.equal(f.one('SELECT count(*) n FROM transport_shelf_confirmations').n,1);
});

test('已有历史待上架只补来源，不加第二次余额，待上架数量不足时拒绝',async t=>{
 const f=await setup(t);history(f,4,'pending');
 assert.equal(f.match().history,0);
 f.sqlite.exec("UPDATE inventory_balances SET pending_shelf_qty=4 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");
 assert.equal(f.match().history,4);
 assert.equal(f.stock().pending_shelf_qty,4);
 assert.equal((await f.shelf(4,'old')).status,200);
 assert.equal(f.stock().pending_shelf_qty,0);
});

test('同 SKU 同数量但无运输标识不猜测，异常回滚不留半笔',async t=>{
 const f=await setup(t);
 history(f,4,'UNRELATED','NO-REF');
 assert.equal(f.match().history,0);
 await f.track();
 await f.pull([log(4,1,{billNumber:no})]);
 f.sqlite.exec("CREATE TRIGGER test_failure BEFORE INSERT ON transport_inbound_links BEGIN SELECT RAISE(ABORT,'test abort'); END");
 assert.throws(()=>f.match(),/test abort/);
 assert.equal(f.item().received_qty,0);
 assert.equal(f.stock().pending_shelf_qty,0);
 assert.equal(f.one('SELECT count(*) n FROM transport_receipts').n,0);
});

test('晚到的百世关联补齐历史已入库单，账面不变，旧凭据不能再次核销',async t=>{
 const f=await setup(t);
 history(f,10,'available','OLD-PROOF');
 await f.pull([log(10)],[asn(10,0,'FINISHED')]);
 const before=f.stock();
 assert.equal(f.match().received,0);
 await f.track();
 assert.deepEqual(f.match(),{received:0,history:10,verified:10,issues:0});
 assert.equal(f.leg().stage,'on_shelf');
 assert.deepEqual(f.stock(),before);
 assert.equal(f.one('SELECT COUNT(*) n FROM transport_receipts').n,1);
 assert.equal(f.match().issues,0);
});

test('单据正向流水有不同批次或不同渠道指向时，不凭同款同量自动签收',async t=>{
 const f=await setup(t);
 await f.track();
 f.sqlite.exec(`INSERT INTO transport_batches(id,batch_no,carrier_name,status,total_shipped_qty,sku_count,series_count,creator_id,created_at,updated_at)
   SELECT 'conflict','TR-CONFLICT',carrier_name,status,total_shipped_qty,sku_count,series_count,creator_id,created_at,updated_at FROM transport_batches;
   INSERT INTO transport_legs(id,batch_id,leg_no,site,channel,warehouse_name,stage,stage_owner,total_qty,created_at,updated_at)
   SELECT 'conflict-leg','conflict','TR-CONFLICT-01',site,channel,warehouse_name,stage,stage_owner,total_qty,created_at,updated_at FROM transport_legs;`);
 await f.pull([log(5)],[{...asn(5),customNumber:'TR-CONFLICT'}]);
 assert.equal(f.match().received,0);
 assert.match(f.issues(),/不同运输批次/);
 assert.equal(f.one('SELECT count(*) n FROM transport_receipts').n,0);
});

test('入库单补查中断时保留已知破损，不生成第二笔异常；新单据纠正后清除',async t=>{
 const f=await setup(t);
 await f.track();await f.pull([log(5)],[asn(5,1)]);
 assert.equal(f.match().issues,1);
 await f.pull([log(5)]);
 assert.equal(f.match().issues,1);
 assert.match(f.issues(),/破损/);
 await f.pull([log(5)],[asn(5)]);
 assert.equal(f.match().issues,0);
 assert.equal(f.item().received_qty,5);
});

test('百世交仓后等待完整流水，超过两天才给出一项未匹配提示，不把在途判成短收',async t=>{
 const f=await setup(t);
 await f.track();await f.pull([]);
 assert.equal(f.match().issues,0);
 f.sqlite.exec("UPDATE qianyi_snapshots SET fetched_at='2026-12-26T10:00:00Z' WHERE kind='inventoryLogs'");
 assert.equal(reconcileTransportInbound(f.sqlite,'2026-12-26T10:01:00Z').issues,1);
 assert.match(f.issues(),/未匹配/);assert.doesNotMatch(f.issues(),/短收/);
 assert.equal(f.item().received_qty,0);
});

test('千易先到、确认单后补，维护窗口只读且异常实时拦截上架',async t=>{
 const f=await setup(t);
 await f.pull([log(2)]);
 assert.equal(f.match().received,0);
 await f.track();
 f.sqlite.exec("INSERT OR REPLACE INTO system_maintenance(id,mode,expires_at,updated_at) VALUES('global','backup','2099-01-01','2026-12-23')");
 assert.deepEqual(f.match(),{maintenance:true});
 f.sqlite.exec("UPDATE system_maintenance SET mode='normal'");
 await f.pull([log(2)],[asn(2)]);
 assert.equal(f.match().received,2);
 await f.pull([]);
 assert.equal((await f.shelf(2,'blocked')).status,409);
 const data=await f.read(f.users.indonesia);
 assert.equal(data.transportBatches[0].legs[0].items[0].shelfBlocked,true);
 assert.equal(f.item().sellable_qty,0);
});

test('先按千易单号匹配，后到的百世核验和入库单明细只补单号，不改实收',async t=>{
 const f=await setup(t);
 assert.equal((await f.ref('IN-42')).status,200);
 await f.pull([log(3)]);
 assert.equal(f.match().received,3);
 assert.equal(f.one('SELECT waybill FROM transport_inbound_links').waybill,'');
 await f.track();
 await f.pull([log(3)],[asn(3)]);
 assert.equal(f.match().received,0);
 assert.equal(f.item().received_qty,3);
 assert.equal(f.one('SELECT waybill FROM transport_inbound_links').waybill,no);
 assert.equal(f.one('SELECT asn_no FROM transport_inbound_links').asn_no,'ASN-42');
});

test('千易明确的百世跟踪号与当前绑定不同，即使单号已补也不入账',async t=>{
 const f=await setup(t);
 await f.track();
 assert.equal((await f.ref('IN-42')).status,200);
 await f.pull([log(3)],[{...asn(3),trackNumber:'BS111999777'}]);
 assert.equal(f.match().received,0);
 assert.match(f.issues(),/跟踪号/);
});

test('同单异号晚到，重复手工签收暂停上架，管理员核对冲回待上架后可继续分批',async t=>{
 const f=await setup(t);
 await f.ref('IN-42');await f.pull([log(5)]);assert.equal(f.match().received,5);
 const before=f.stock();assert.equal((await f.receive('ASN-42',5)).status,200);
 await f.pull([log(5)],[asn(5)]);
 assert.equal((await f.shelf(10,'before-match')).status,409);
 for(let i=0;i<2;i++)assert.equal(f.match().issues,1);
 assert.match(f.issues(),/重复签收/);
 assert.equal((await f.shelf(10,'bad')).status,409);
 assert.equal((await workspaceTasks(f.db,f.users.indonesia)).some(r=>r.entity===f.leg().id),false);
 const view=async a=>(await f.read(a)).transportBatches[0].legs[0];
 assert.equal((await view(f.users.indonesia)).corrections,undefined);
 const [row]=(await view(f.users.admin)).corrections;
 const {rowId,linkedId,qty,version}=row;
 const fix=(actor,patch={})=>f.post(actor,'correctDuplicateReceipt',{rowId,linkedId,qty,version,legId:f.leg().id,reason:'原单和待核单为同一笔',confirmed:true,...patch});
 assert.equal((await fix(f.sea)).status,403);
 assert.equal((await fix(f.users.admin,{qty:6})).status,409);
 assert.equal((await fix(f.users.admin,{confirmed:false})).status,400);
 const ok=await fix(f.users.admin);assert.equal(ok.status,200,ok.error);
 assert.equal((await fix(f.users.admin)).status,409);
 assert.equal(f.match().issues,0);assert.equal(f.item().received_qty,5);
 assert.equal(f.leg().stage,'awaiting_receipt');assert.equal(f.stock().qty,before.qty);
 assert.equal(f.stock().pending_shelf_qty,5);
 assert.equal(f.one("SELECT total_received_qty qty FROM transport_receipts WHERE receipt_no='ASN-42'").qty,0);
 assert.equal(f.one("SELECT json_extract(detail_json,'$.before.qty') qty FROM audit_logs WHERE action='更正重复待上架签收'").qty,5);
 assert.equal((await f.shelf(5,'first')).status,200);
 await f.pull([log(5),log(5,52)],[asn(10,0,'FINISHED')]);
 assert.equal(f.match().received,5);assert.equal(f.match().issues,0);
 assert.equal((await f.shelf(5,'last')).status,200);
 assert.equal(f.one('SELECT status FROM transport_batches').status,'completed');
});

test('已返回的千易别名在核对任务运行前拦截重复人工签收',async t=>{
 const f=await setup(t);await f.ref('IN-42');await f.pull([log(5)]);f.match();
 await f.pull([log(5)],[asn(5)]);
 assert.equal((await f.receive('asn-42',5)).status,409);
 assert.equal(f.item().received_qty,5);
});
test('晚到别名发现已上架重复，保留原记录及异常，不提供待上架冲回',async t=>{
 const f=await setup(t);await f.ref('IN-42');await f.pull([log(5)]);f.match();
 await f.receive('ASN-42',5);await f.shelf(10,'done');await f.pull([log(5)],[asn(5)]);
 assert.equal(f.match().issues,1);assert.equal(f.item().sellable_qty,10);
 assert.equal((await f.read(f.users.admin)).transportBatches[0].legs[0].corrections,undefined);
});
test('已完成只允许留痕移除待核错号，保留已匹配凭据与全部业务数量',async t=>{
 const f=await setup(t);await f.ref('ERR-99');await f.ref('IN-42');
 f.sqlite.exec("UPDATE transport_inbound_refs SET created_at='2026-12-22'");
 await f.pull([log(10)],[asn(10,0,'FINISHED')]);assert.equal(f.match().issues,1);
 await f.shelf(10,'done');const before=f.stock(),item=f.item();
 const remove=(actor,patch={})=>f.post(actor,'linkTransportInbound',{legId:f.leg().id,version:f.leg().version,documentNo:'ERR-99',reason:'原单号抄错',remove:true,...patch});
 assert.equal((await remove(f.users.indonesia)).status,403);
 assert.equal((await remove(f.sea,{documentNo:'IN-42'})).status,409);
 assert.equal((await remove(f.users.admin,{remove:false})).status,409);
 assert.equal((await remove(f.users.admin,{reason:''})).status,400);
 assert.equal((await remove(f.sea)).status,200);
 assert.equal(f.issues(),'');assert.equal(f.match().issues,0);
 assert.deepEqual(f.stock(),before);assert.deepEqual(f.item(),item);
 assert.equal(f.one("SELECT json_extract(detail_json,'$.reason') reason FROM audit_logs WHERE action='移除千易待核单号'").reason,'原单号抄错');
 assert.equal(f.one('SELECT status FROM transport_batches').status,'completed');
});

test('千易流水晚于两笔同单异号的手工签收，只关联原业务号，待核入库单号由管理员留痕更正',async t=>{
 const f=await setup(t);
 await f.receive('IN-42',5);await f.receive('ASN-42',5);await f.pull([log(5)],[asn(5)]);
 assert.equal(f.match().verified,5);assert.equal(f.match().issues,1);
 assert.equal((await f.shelf(10,'bad')).status,409);
 const [row]=(await f.read(f.users.admin)).transportBatches[0].legs[0].corrections;
 assert.equal(row.receipt_no,'ASN-42');
 const {rowId,linkedId,qty,version}=row;
 const result=await f.post(f.users.admin,'correctDuplicateReceipt',{rowId,linkedId,qty,version,legId:f.leg().id,reason:'核对重复签收凭证',confirmed:true});
 assert.equal(result.status,200,result.error);assert.equal(f.match().issues,0);
 assert.equal((await f.shelf(5,'good')).status,200);assert.equal(f.item().sellable_qty,5);
});
