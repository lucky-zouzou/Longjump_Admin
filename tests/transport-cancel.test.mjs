import test from 'node:test';
import assert from 'node:assert/strict';
import {systemFixture,svc,seedMonthly,race} from './system-fixture.mjs';
import {previewInbound,submitInbound} from '../lib/inbound.mjs';
import {voidTransportLeg} from '../lib/transport-void.mjs';

const day=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const get=(f,sql,...args)=>f.sqlite.prepare(sql).get(...args);
const all=(f,sql,...args)=>f.sqlite.prepare(sql).all(...args);
const count=(f,table)=>get(f,`SELECT COUNT(*) n FROM ${table}`).n;
const inventory=f=>({balances:all(f,'SELECT * FROM inventory_balances ORDER BY site,channel,sku'),movements:all(f,'SELECT * FROM inventory_movements ORDER BY id')});
const leg=(f,id=f.tkId)=>get(f,'SELECT * FROM transport_legs WHERE id=?',id);
const legItem=(f,id=f.tkId)=>get(f,'SELECT * FROM transport_leg_items WHERE leg_id=?',id);

// Approve a genuine monthly plan and create one physical container with two
// destination legs. Extra quantities, when requested, remain available to ship
// through the real transport API in source-reuse tests.
async function setup({repeat=false,extraSku=false}={}){
 const f=systemFixture(),approvalId=seedMonthly(f),now=new Date().toISOString();
 const items=[{sku:'BAG-A',name:'测试包A',total:repeat?900:500,allocations:[{site:'印尼',channel:'TikTok',qty:repeat?800:400},{site:'印尼',channel:'Shopee',qty:100}]}];
 if(extraSku)items.push({sku:'BAG-B',name:'测试包B',total:400,allocations:[{site:'印尼',channel:'TikTok',qty:400}]});
 const payload={items,seriesOrders:[{seriesName:'测试系列',supplierName:'供应商甲',factoryName:'工厂甲',items}]};
 f.sqlite.prepare('UPDATE approval_requests SET payload_json=? WHERE id=?').run(JSON.stringify(payload),approvalId);
 await svc.decideApproval(f.users.admin,{approvalId,version:1,decision:'approve',comment:'测试历史海运核销闭环'});
 f.sqlite.prepare("UPDATE series_production_orders SET status='completed',total_produced_qty=total_planned_qty,qc_status='passed'").run();
 f.sqlite.prepare('UPDATE series_production_order_items SET produced_qty=planned_qty').run();
 f.sea={id:'void-sea',name:'核销测试海运',role:'海运'};
 f.shopee={id:'void-shopee',name:'核销测试运营',role:'运营',site:'印尼',channel:'Shopee'};
 for(const user of [f.sea,f.shopee])f.sqlite.prepare('INSERT INTO users(id,email,name,role,site,channel,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(user.id,user.id+'@example.test',user.name,user.role,user.site??null,user.channel??null,now,now);
 f.sqlite.prepare("INSERT INTO business_partners(id,type,code,name,assigned_user_id,created_at,updated_at) VALUES('void-carrier','carrier','VOID-CARRIER','核销测试承运商',?,?,?)").run(f.sea.id,now,now);
 for(const [id,site,channel] of [['void-tk','印尼','TikTok'],['void-sp','印尼','Shopee'],['void-my','马来西亚','TikTok']])f.sqlite.prepare('INSERT INTO warehouses(id,code,name,site,channel,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id,id,id,site,channel,now,now);
 f.post=async(actor,action,p={})=>{svc.setActor(actor);const response=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...p})}));return {status:response.status,...await response.json()};};
 f.read=async()=>{svc.setActor(f.users.admin);return (await svc.GET(new Request('http://localhost/api/system?module=overview'))).json();};
 f.ship=async(sku,allocations,batchNo)=>{
  const item=get(f,'SELECT * FROM series_production_order_items WHERE sku=?',sku);
  const result=await f.post(f.users.supply,'createTransportBatch',{batchNo,carrierName:'核销测试承运商',items:[{productionOrderItemId:item.id,shippedQty:allocations.reduce((n,a)=>n+a.qty,0),allocations:allocations.map(a=>({site:'印尼',warehouseId:a.channel==='TikTok'?'void-tk':'void-sp',...a}))}]});
  assert.equal(result.status,200,result.error);return result;
 };
 const created=await f.ship('BAG-A',[{channel:'TikTok',qty:400},{channel:'Shopee',qty:100}],'VOID-BASE');
 f.batchId=created.batchId;f.tkId=get(f,"SELECT id FROM transport_legs WHERE batch_id=? AND channel='TikTok'",f.batchId).id;f.spId=get(f,"SELECT id FROM transport_legs WHERE batch_id=? AND channel='Shopee'",f.batchId).id;

 return f;
}


import {cancelTransportLeg} from '../lib/transport-cancel.mjs';

const cancellation=(f,id=f.tkId)=>({legId:id,version:leg(f,id).version,reason:'录入错误，货物尚未发出',unshippedConfirmed:true});
test('未发货错单取消只释放本目的地发货额度，保留原单及同柜其他站点，无库存财务变化',async()=>{
 const f=await setup();try{
 const before=inventory(f),p=cancellation(f),result=await cancelTransportLeg(f.db,f.users.supply,p);
 assert.equal(result.releasedQty,400);assert.equal(legItem(f).qty,0);assert.equal(legItem(f,f.spId).qty,100);
 assert.equal(get(f,'SELECT shipped_qty FROM transport_batch_items').shipped_qty,100);
 assert.equal(get(f,'SELECT total_shipped_qty FROM transport_batches').total_shipped_qty,100);
 assert.deepEqual(inventory(f),before);assert.equal(count(f,'finance_documents'),0);
 assert.equal(JSON.parse(get(f,'SELECT original_json FROM transport_leg_cancellations').original_json).items[0].qty,400);
 assert.equal((await cancelTransportLeg(f.db,f.users.supply,p)).replayed,true);
 await f.ship('BAG-A',[{channel:'TikTok',qty:400}],'CORRECTED-BATCH');
 assert.throws(()=>f.sqlite.prepare("UPDATE transport_legs SET stage='booking' WHERE id=?").run(f.tkId),/guard_transport_void_terminal/);
 }finally{f.sqlite.close();}
});
test('取消未发货错单检查角色、确认、版本及实际出库证据',async()=>{
 for(const scenario of ['role','confirmation','stale','stage','etd','tracking']){
 const f=await setup();try{
 const p=cancellation(f);let actor=f.users.supply;
 if(scenario==='role')actor=f.users.finance;
 if(scenario==='confirmation')p.unshippedConfirmed=false;
 if(scenario==='stale')p.version--;
 if(scenario==='stage')f.sqlite.prepare("UPDATE transport_legs SET stage='sea_freight' WHERE id=?").run(f.tkId);
 if(scenario==='etd')f.sqlite.prepare("UPDATE transport_legs SET etd='2026-12-01' WHERE id=?").run(f.tkId);
 if(scenario==='tracking')f.sqlite.prepare("INSERT INTO best_transport_tracking(id,leg_id,waybill,snapshot_json,last_success_at,last_attempt_at) VALUES('TRACK',?,'WB','{}','2026-12-01','2026-12-01')").run(f.tkId);
 await assert.rejects(cancelTransportLeg(f.db,actor,p));assert.equal(count(f,'transport_leg_cancellations'),0);assert.equal(legItem(f).qty,400);
 }finally{f.sqlite.close();}}
});
test('取消与节点推进竞争整体回滚',async()=>{
 const f=await setup();try{
 const p=cancellation(f);const results=await race(f,()=>cancelTransportLeg(f.db,f.users.supply,p),async()=>{f.sqlite.prepare("UPDATE transport_legs SET stage='sea_freight',version=version+1 WHERE id=?").run(f.tkId);});
 assert.equal(results[0].ok,false);assert.equal(count(f,'transport_leg_cancellations'),0);assert.equal(legItem(f).qty,400);
 }finally{f.sqlite.close();}
});

test('同柜历史另录腿已关闭时，只释放另一条未发货腿的数量',async()=>{const f=await setup();try{
 const preview=await previewInbound(f.db,f.users.admin,{rows:[{receiptNo:'CANCEL-HISTORY',businessDate:day(),site:'印尼',channel:'TikTok',sku:'BAG-A',qty:400,proofRef:'SIGNED-HISTORY',note:'测试同柜历史到仓记录'}]});await submitInbound(f.db,f.users.admin,{rows:preview.rows,previewToken:preview.token,confirmed:true});
 const history=get(f,'SELECT id FROM inbound_documents');await voidTransportLeg(f.db,f.users.admin,{legId:f.tkId,version:1,reason:'实际到仓另录，保留原发运',confirmed:true,historyRefs:[{kind:'document',id:history.id}]});
 const stock=inventory(f);await cancelTransportLeg(f.db,f.users.supply,cancellation(f,f.spId));assert.equal(get(f,'SELECT shipped_qty FROM transport_batch_items').shipped_qty,400);assert.deepEqual(inventory(f),stock);
 assert.throws(()=>f.sqlite.prepare('UPDATE transport_batch_items SET shipped_qty=0').run(),/guard_transport_void_commitment/);
 }finally{f.sqlite.close();}});
test('已关联财务凭据不能释放发运承诺',async()=>{const f=await setup();try{
 f.sqlite.prepare("INSERT INTO finance_documents(id,kind,business_key,revision,business_date,counterparty,currency,amount_minor,status,data_json,evidence,reason,actor_id,created_at) VALUES('cancel-finance','supplier_bill','CANCEL-FEE',1,?,'承运商','CNY',100,'active',?,'TEST','TEST',?,?)").run(day(),JSON.stringify({transportLegId:f.tkId}),f.users.finance.id,day());
 await assert.rejects(cancelTransportLeg(f.db,f.users.supply,cancellation(f)),e=>e.status===409&&e.message.includes('财务'));assert.equal(legItem(f).qty,400);
 }finally{f.sqlite.close();}});
