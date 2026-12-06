import test from 'node:test';
import assert from 'node:assert/strict';
import {systemFixture,svc,seedMonthly,race} from './system-fixture.mjs';
import {previewInbound,submitInbound} from '../lib/inbound.mjs';
import {transportVoidCandidates,voidTransportLeg} from '../lib/transport-void.mjs';
import {advanceBestLeg} from '../lib/best-tracking-auto.mjs';
import {loadTransitLots} from '../lib/transit-stock.mjs';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';

const day=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const get=(f,sql,...args)=>f.sqlite.prepare(sql).get(...args);
const all=(f,sql,...args)=>f.sqlite.prepare(sql).all(...args);
const count=(f,table)=>get(f,`SELECT COUNT(*) n FROM ${table}`).n;
const inventory=f=>({balances:all(f,'SELECT * FROM inventory_balances ORDER BY site,channel,sku'),movements:all(f,'SELECT * FROM inventory_movements ORDER BY id')});
const status=code=>error=>error.status===code;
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


import {previewTransportImport} from '../lib/transport-import.mjs';
async function ready(){const f=await setup();await cancelTransportLeg(f.db,f.users.supply,{legId:f.tkId,version:1,reason:'测试导入前释放未发货错单',unshippedConfirmed:true});const order=get(f,'SELECT id,order_ref FROM series_purchase_orders');f.rows=[{orderRef:order.order_ref||order.id,sku:'BAG-A',site:'印尼',channel:'TikTok',warehouseName:'void-tk',qty:200}];return f;}
test('海运文件精确匹配系统订单并由原业务原子创建，一次重复提交不重复发货',async()=>{const f=await ready();try{
 const p=await previewTransportImport(f.db,f.users.supply,{rows:f.rows});assert.equal(p.ok,true,JSON.stringify(p.errors));assert.equal(p.totalQty,200);
 const payload={rows:f.rows,sourceKey:p.sourceKey,batchNo:'IMPORT-CORRECT',carrierName:'核销测试承运商'};
 const r=await f.post(f.users.supply,'importTransportBatch',payload);assert.equal(r.status,200,r.error);assert.equal(r.totalQty,200);
 const replay=await f.post(f.users.supply,'importTransportBatch',payload);assert.equal(replay.status,409);assert.equal(count(f,'transport_batches'),2);
 }finally{f.sqlite.close();}});
test('海运导入拒绝未知订单、SKU、仓库、超量、站点无份额、重复行，整批零写入',async()=>{const f=await ready();try{
 for(const patch of [{orderRef:'NOT-EXIST'},{sku:'UNKNOWN'},{warehouseName:'错仓库'},{qty:401},{site:'马来西亚',warehouseName:'void-my'}]){const p=await previewTransportImport(f.db,f.users.supply,{rows:[{...f.rows[0],...patch}]});assert.equal(p.ok,false);assert.ok(p.errors.length);}
 const duplicate=await previewTransportImport(f.db,f.users.supply,{rows:[...f.rows,...f.rows]});assert.equal(duplicate.ok,false);
 const bad=await f.post(f.users.supply,'importTransportBatch',{rows:[...f.rows,{...f.rows[0],sku:'BAD'}],batchNo:'BAD-IMPORT',carrierName:'核销测试承运商'});assert.equal(bad.status,409);assert.equal(count(f,'transport_batches'),1);
 await assert.rejects(previewTransportImport(f.db,f.users.finance,{rows:f.rows}),e=>e.status===403);
 }finally{f.sqlite.close();}});
test('匹配后剩余可发数量变化要求重新核对',async()=>{const f=await ready();try{
 const p=await previewTransportImport(f.db,f.users.supply,{rows:f.rows});await f.ship('BAG-A',[{channel:'TikTok',qty:100}],'OTHER-SHIPMENT');const r=await f.post(f.users.supply,'importTransportBatch',{rows:f.rows,sourceKey:p.sourceKey,batchNo:'STALE-IMPORT',carrierName:'核销测试承运商'});assert.equal(r.status,409);assert.equal(count(f,'transport_batches'),2);
 }finally{f.sqlite.close();}});

import {preparePurchase} from './factory-document-fixture.mjs';
import {today} from '../lib/purchase-documents.mjs';
import {issueDispatchNotice,changeDispatch} from '../lib/factory-documents.mjs';
import {uploadFactoryFile} from '../lib/factory-document-files.mjs';
import {REQUIRED_MONTHLY_SCOPES} from '../lib/rules.mjs';
async function packedFixture({modern=true,complete=true}={}){
 const f=systemFixture();seedMonthly(f);f.factory={id:'factory-1',name:'工厂甲',role:'工厂'};
 if(modern){f.sqlite.prepare('DELETE FROM approval_requests').run();for(const scope of REQUIRED_MONTHLY_SCOPES)await svc.monthlySubmit({...f.users.indonesia,...scope},{month:'2026-09',...scope,...(scope.site==='印尼'&&scope.channel==='TikTok'?{items:[{sku:'BAG-A',qty:10,name:'测试包'}]}:{zeroDemand:true,zeroReason:'本月无需备货'})});await preparePurchase(f);await svc.submitPlan(f.users.supply,{month:'2026-09'});}
 const approval=f.sqlite.prepare('SELECT * FROM approval_requests').get();await svc.decideApproval(f.users.admin,{approvalId:approval.id,version:1,decision:'approve',comment:'核对条款数量和采购价'});
 f.order=()=>f.sqlite.prepare('SELECT * FROM series_production_orders').get();f.item=()=>f.sqlite.prepare('SELECT * FROM series_production_order_items').get();
 if(!modern)await svc.confirmPurchaseOrder(f.users.supply,{purchaseOrderId:f.order().purchase_order_id,orderRef:'LEGACY',expectedCompletionDate:today()});
 if(complete){const doc=await(await svc.exportProductionOrder(f.factory,{productionOrderId:f.order().id})).json();await svc.acceptProductionOrder(f.factory,{productionOrderId:f.order().id,promisedCompletionDate:today(),evidenceRef:'CONFIRM-1',note:'核对订单完毕',orderReviewed:true,exportReceiptId:doc.exportReceiptId});await svc.completeProductionOrder(f.factory,{productionOrderId:f.order().id,items:[{id:f.item().id,producedQty:10}],evidenceRef:'FINISH',note:'生产已完成'});await svc.confirmProductionQc(f.users.supply,{productionOrderId:f.order().id,decision:'pass',evidenceRef:'QC-1',note:'抽检全部合格'});}
 const stamp=new Date().toISOString();f.sqlite.prepare('INSERT INTO warehouses(id,site,channel,code,name,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run('WH','印尼','TikTok','WH','印尼仓',stamp,stamp);
 f.sqlite.prepare('INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('sea','sea@example.test','海运','海运',stamp,stamp);
 f.sqlite.prepare('INSERT INTO business_partners(id,type,code,name,assigned_user_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run('carrier','carrier','SEA','承运商','sea',stamp,stamp);
 f.issue=(qty=10,number='NOTICE-1')=>issueDispatchNotice(f.db,f.users.supply,{productionOrderId:f.order().id,noticeNo:number,warehouseId:'WH',shippingDate:today(),receiver:'收货人',phone:'123456',address:'测试集运仓',demandBasis:'已核对实际订单和库存，按批准计划发货',items:[{itemId:f.item().id,qty}]});
 f.notice=id=>f.sqlite.prepare('SELECT * FROM factory_dispatch_notices WHERE id=?').get(id);
 f.bucket={objects:new Map(),async put(k,b){this.objects.set(k,b)},async delete(k){this.objects.delete(k)},async get(k){const b=this.objects.get(k);return b?{body:new ReadableStream({start(c){c.enqueue(new Uint8Array(b));c.close()}})}:null;}};
 f.approve=async id=>changeDispatch(f.db,f.users.admin,{noticeId:id,version:f.notice(id).version,action:'reviewNotice',decision:'approve',reason:'已核对需求和实际库存'});
 f.pack=async(id,qty=10)=>{if(f.notice(id).approval_status==='pending')await f.approve(id);const proof=await uploadFactoryFile(f.db,f.bucket,f.factory,{noticeId:id,file:new File(['%PDF-1.7\nsigned'], 'signed.pdf',{type:'application/pdf'})});return {noticeId:id,version:f.notice(id).version,action:'submitPacking',number:'PACK-'+id,shippedDate:today(),shipper:'发货员',inspector:'质检员',trackingNo:'TRACK-001',shippedConfirmed:true,reason:qty<10?'部分尾货稍后补发':'',proofIds:[proof.id],rows:[{itemId:f.item().id,pcsPerCarton:qty,cartons:1,cartonStart:1,length:58,width:39,height:38}]};};
 return f;
}

test('新版海运导入必须完整匹配复核装箱，保留发货通知关联且不得取消实际出库',async()=>{const f=await packedFixture();try{
 const po=get(f,'SELECT * FROM series_purchase_orders');const rows=[{orderRef:po.order_ref,sku:'BAG-A',site:'印尼',channel:'TikTok',warehouseName:'印尼仓',qty:10}];
 let preview=await previewTransportImport(f.db,f.users.supply,{rows});assert.equal(preview.ok,false);assert.match(preview.errors[0].message,/装箱/);
 const n=await f.issue();await changeDispatch(f.db,f.factory,await f.pack(n.id));await changeDispatch(f.db,f.users.supply,{action:'reviewPacking',noticeId:n.id,version:f.notice(n.id).version,decision:'confirm',reason:'核对实际装箱数量'});
 rows[0].packingNo=f.notice(n.id).packing_no;
 const wrong=await previewTransportImport(f.db,f.users.supply,{rows:[{...rows[0],qty:9}]});assert.equal(wrong.ok,false);
 preview=await previewTransportImport(f.db,f.users.supply,{rows});assert.equal(preview.ok,true,JSON.stringify(preview.errors));
 svc.setActor(f.users.supply);const response=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'importTransportBatch',rows,sourceKey:preview.sourceKey,batchNo:'MODERN-IMPORTED',carrierName:'承运商'})}));const result=await response.json();assert.equal(response.status,200,result.error);assert.equal(f.notice(n.id).transport_batch_id,result.batchId);
 const l=get(f,'SELECT * FROM transport_legs WHERE batch_id=?',result.batchId);await assert.rejects(cancelTransportLeg(f.db,f.users.supply,{legId:l.id,version:l.version,reason:'实际已出库不能误取消',unshippedConfirmed:true}),e=>e.status===409);
 }finally{f.sqlite.close();}});
