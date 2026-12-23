import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {transportFixture} from './transport-fixture.mjs';
import {qianyiInboundEvidence} from '../server/qianyi-inbound.mjs';
import {persistInventoryLogs} from '../server/qianyi-outbound.mjs';
import {createQianyiStock} from '../server/qianyi-stock.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';

const now=()=>new Date('2026-12-22T12:00:00Z');
const ph={id:88,name:'PH Manila',country:'PH',status:'UNLOCK'};
const row=(id,extra={})=>({warehouseName:ph.name,warehouseId:ph.id,sku:'bag-a',uniqueId:id,
 billNumber:'FL-500',billType:'ASN',bizType:'I_FIRST_LEG',operateType:'MODIFY',
 inventoryDiff:8,inventoryBefore:100,inventoryAfter:108,operateTime:'2026-12-21 10:00:00',...extra});
const item=(extra={})=>({sku:'BAG-A',expectQuantity:20,receiveQuantity:18,goodNum:16,damageNum:2,...extra});
const asn=(extra={})=>({asnNumber:'A-2',businessNumber:'FL-500',customNumber:'TR-4',trackNumber:'BEST-66',
 warehouseId:ph.id,warehouseName:ph.name,status:'RECEIVING',type:'FIRST_LEG',remark:'PRIVATE',asnSkuVOList:[item()],...extra});

function connect(f,state,warehouse=ph,site='菲律宾'){
 const db=f.sqlite;
 db.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1")
  .run(JSON.stringify([{id:String(warehouse.id),site,name:warehouse.name,allocation:'shared'}]));
 const client={async list(name,params,limit){
  if(name==='QUERY_WAREHOUSE_LIST')return [warehouse];
  if(name==='QUERY_INVENTORY_LOG_LIST')return params.billNumber?state.old(params,limit):state.rows;
  if(name==='QUERY_SIMPLE_LIST_INVENTORY_V2')return [{warehouseId:warehouse.id,warehouse:warehouse.name,sku:'BAG-A',
    total:state.available,available:state.available,allocated:0,unavailable:0}];
  if(name==='QUERY_ASN_LIST'){
   state.calls++;
   assert.equal(params.timeType,'STOCK_IN_TIME');assert.equal(limit,4);
   if(state.docs instanceof Error)throw state.docs;
   return state.docs;
  }
  throw Error('unexpected service');
 }};
 const sync=createQianyiSync({db,client,credentials:()=>null,now});
 return async()=>sync.sync(f.users.admin,{stockOnly:true});
}

test('菲律宾分批头程按独立流水取数，ASN 仅补运单号、破损和结单短收，不重复累计',async t=>{
 const f=fixture(),db=f.sqlite;t.after(()=>db.close());
 const state={rows:[row(1,{batchNumber:'LOT-1'}),row(2)],docs:[asn()],available:91,calls:0},sync=connect(f,state);
 await sync();
 const first=qianyiInboundEvidence(db);assert.equal(first.length,2);
 assert.deepEqual(first.map(x=>[x.site,x.sku,x.qty,x.damageQty,x.shortQty,x.issue]),[
  ['菲律宾','BAG-A',8,2,0,''],['菲律宾','BAG-A',8,0,0,'']]);
 assert.deepEqual(first[0].references,['FL-500','LOT-1','A-2','TR-4','BEST-66']);
 assert.equal(db.prepare("SELECT payload_json FROM qianyi_snapshots WHERE kind='inventoryAsn'").get().payload_json.includes('PRIVATE'),false);
 assert.equal(qianyiInboundEvidence(db,{bills:['OTHER']}).length,0);
 state.docs=[asn({status:'CLOSED',asnSkuVOList:[item(),item({sku:'BAG-B',receiveQuantity:1,goodNum:0,damageNum:1})]})];
 await sync();
 const again=qianyiInboundEvidence(db,{bills:['FL-500']});assert.equal(again[0].shortQty,2);
 assert.deepEqual(again[0].extraIssues,[{sku:'BAG-B',damageQty:1,shortQty:19}]);
 assert.deepEqual(first.map(r=>r.sourceHash),again.map(r=>r.sourceHash));
 assert.equal(state.calls,2);
 assert.equal(db.prepare("SELECT available FROM qianyi_physical_stock WHERE site='菲律宾' AND sku='BAG-A'").get().available,91);
});

test('撤回、删行、未识别 SKU、混入调整均阻断整单，退货和在途不当作海运签收',t=>{
 const f=fixture(),db=f.sqlite;t.after(()=>db.close());
 const save=(logs)=>persistInventoryLogs(db,logs,ph,'r1',now().toISOString(),{from:'2026-12-01',to:'2026-12-23'});
 const log=(bizType,id)=>row(id,{billNumber:'OTHER-'+id,bizType});
 save(['I_RETURN','I_AVAILABLE','I_ASSEMBLY','I_PLAN','I_IMPORT_INBOUND','S_FIRST_LEG','O_ORDER'].map(log));
 assert.deepEqual(qianyiInboundEvidence(db),[]);
 for(const extra of [{isDeleted:1},{sku:'UNKNOWN'},{inventoryDiff:-1,inventoryAfter:99},{operateType:'SHIPPING'},
  {billType:'ODO'},{bizType:'I_FIRST_LEG_WITHDRAW_SHIPPED'},{bizType:'ADJUSTMENT_MANUAL'}]){
  save([row(20),row(21,extra)]);
  assert.equal(qianyiInboundEvidence(db).length,2);
  assert.ok(qianyiInboundEvidence(db).every(r=>r.issue));
 }
 save([row(20),row(21)]);
 assert.ok(qianyiInboundEvidence(db).every(r=>!r.issue));
 save([row(20)]);
 assert.ok(qianyiInboundEvidence(db).every(r=>r.issue));
});

test('入库单不唯一或数量不平时拦截，独立查询未获授权仍同步实物和流水，旧运单不冒充本次结果',async t=>{
 const f=fixture(),db=f.sqlite;t.after(()=>db.close());
 const state={rows:[row(3)],docs:[asn(),asn()],available:40,calls:0},sync=connect(f,state);
 await sync();
 assert.match(qianyiInboundEvidence(db)[0].issue,/重复/);
 state.docs=[asn()];await sync();
 assert.match(qianyiInboundEvidence(db)[0].issue,/良品数/);
 state.docs=new Error('NO_PERMISSION');state.available=50;
 await sync();
 assert.equal(db.prepare("SELECT available FROM qianyi_physical_stock WHERE site='菲律宾' AND sku='BAG-A'").get().available,50);
 assert.deepEqual(qianyiInboundEvidence(db)[0].references,['FL-500']);
 assert.match(qianyiInboundEvidence(db)[0].issue,/良品数/);
 const runs=db.prepare('SELECT * FROM qianyi_runs ORDER BY rowid DESC').all();
 assert.equal(runs[0].status,'success');assert.equal(JSON.parse(runs[0].summary_json).counts.inboundLookupUnavailable,1);
 assert.equal(qianyiInboundEvidence(db,{runId:runs[1].id}).length,0);
});

test('已关联的待上架不生成重复复核，双来源只覆盖同一张签收单，手工新增及隔离仍提示',async t=>{
 const f=await transportFixture(),db=f.sqlite;t.after(()=>db.close());
 const created=await f.createTransport();assert.equal(created.status,200,created.error);
 db.exec("UPDATE transport_legs SET stage='awaiting_receipt'; UPDATE transport_batches SET status='active'");
 const i=db.prepare('SELECT * FROM transport_leg_items').get();
 const receive=async (receiptNo,receivedQty)=>{
  const result=await f.post(f.sea,'receiveTransportLeg',{legId:i.leg_id,receiptNo,proofRef:'TEST',
   items:[{id:i.id,receivedQty,quarantineQty:0}]});
  assert.equal(result.status,200,result.error);
 };
 await receive('MAN-1',4);
 await connect(f,{rows:[],available:10},{...ph,name:'测试目的仓',country:'ID'},'印尼')();
 const stock=createQianyiStock({db,now});
 const issue=()=>stock.preview().pools.find(r=>r.sku==='BAG-A'&&r.site==='印尼').issue;
 assert.match(issue(),/待上架/);
 const post=(id,source,kind)=>db.prepare(`INSERT INTO transport_inbound_links
    (source_key,source,source_hash,source_kind,source_id,leg_id,leg_item_id,receipt_id,document_no,waybill,site,channel,sku,qty,matched_at)
    SELECT ?,?,'SRC',?,?,leg_id,?,id,'DOC-1','BEST-66','印尼','TikTok','BAG-A',4,'2026-12-21'
    FROM transport_receipts WHERE receipt_no='MAN-1'`).run(id,source,kind,id,i.id);
 post('hist-1','history','document');post('log-1','qianyi','log');
 assert.doesNotMatch(issue(),/待上架/);
 db.exec("UPDATE inventory_balances SET quarantine_qty=1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");
 assert.match(issue(),/隔离/);
 db.exec("UPDATE inventory_balances SET quarantine_qty=0 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");
 await receive('MAN-2',2);
 assert.match(issue(),/待上架/);
});

test('同一张入库单不能同时按业务单号和入库单号重复认领，错仓不回退到单号直连',async t=>{
 const f=fixture(),db=f.sqlite;t.after(()=>db.close());
 const state={rows:[row(1),row(2,{billNumber:'A-2'})],docs:[asn()],available:16,calls:0},sync=connect(f,state);
 await sync();
 assert.equal(qianyiInboundEvidence(db).length,2);
 assert.ok(qianyiInboundEvidence(db).every(r=>r.issue.includes('重复')));
 state.docs=[asn({warehouseId:10})];
 await sync();
 assert.ok(qianyiInboundEvidence(db).every(r=>r.issue.includes('仓库')));
});

test('仅授权库存流水时仍可识别明确的采购正向入库，未识别无关单据不额外查询',async t=>{
 const f=fixture(),db=f.sqlite;t.after(()=>db.close());
 const state={rows:[row(1,{bizType:'I_PURCHASE',billNumber:'PO-1'})],docs:Error('NO_PERMISSION'),available:16,calls:0},sync=connect(f,state);
 await sync();
 const [purchase]=qianyiInboundEvidence(db);
 assert.equal(purchase.qty,8);assert.equal(purchase.issue,'');
 assert.deepEqual(purchase.references,['PO-1']);
 state.rows=[row(2,{bizType:'I_RETURN',billNumber:'R-77'})];
 await sync();
 assert.equal(state.calls,1);
});

test('仅按已存明细回查历史单号及原日期，冲突或失败保留旧证据，当前库存正常同步',async t=>{
 const f=await transportFixture(),db=f.sqlite;t.after(()=>db.close());
 assert.equal((await f.createTransport()).status,200);
 db.exec("UPDATE transport_legs SET stage='awaiting_receipt'; UPDATE transport_batches SET status='active'");
 const warehouse={...ph,name:'测试目的仓',country:'ID'};
 const old=row(39,{warehouseName:warehouse.name,operateTime:'2026-10-02 08:00:00'});
 const unrelated={...old,uniqueId:40,billNumber:'ANOTHER'};
 persistInventoryLogs(db,[old,unrelated],warehouse,'old',now().toISOString());
 const calls=[],state={available:22,rows:[],old:(params,limit)=>{
  calls.push({params,limit});
  if(state.denied)throw Error('NO_PERMISSION');
  return [state.reply];
 }};
 const sync=connect(f,state,warehouse,'印尼');
 const run=bill=>db.prepare('SELECT run_id FROM qianyi_inventory_logs WHERE bill_number=?').get(bill).run_id;
 await sync();assert.equal(calls.length,0);
 db.exec("INSERT INTO transport_inbound_refs SELECT id,'FL-500','admin-1','2026-12-01' FROM transport_legs");
 state.denied=true;state.available=48;await sync();
 assert.equal(run('FL-500'),'old');
 assert.equal(db.prepare("SELECT available FROM qianyi_physical_stock WHERE site='印尼' AND sku='BAG-A'").get().available,48);
 state.denied=false;state.reply={...old,inventoryDiff:7,inventoryAfter:107};await sync();
 assert.equal(run('FL-500'),'old');
 db.exec("DELETE FROM transport_inbound_refs; INSERT INTO transport_inbound_issues SELECT id,'FL-500','BAG-A','历史千易流水缺少当次核验','2026-12-01' FROM transport_legs");
 state.reply=old;await sync();
 assert.equal(calls.length,3);
 assert.equal(calls[2].limit,1);
 assert.deepEqual(calls[2].params,{billNumber:'FL-500',warehouseName:warehouse.name,inventoryType:'AVAILABLE',
  operateTimeFrom:'2026-10-02 00:00:00',operateTimeTo:'2026-10-03 00:00:00',
  createTimeFrom:'2026-10-02 00:00:00',createTimeTo:'2026-10-03 00:00:00'});
 assert.equal(run('FL-500'),db.prepare("SELECT run_id FROM qianyi_snapshots WHERE kind='inventoryLogs'").get().run_id);
 assert.equal(run('ANOTHER'),'old');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM transport_receipts').get().n,0);
});
