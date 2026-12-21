import test from 'node:test';
import assert from 'node:assert/strict';
import {systemFixture, svc, seedMonthly, race} from './system-fixture.mjs';
import {preparePurchase} from './factory-document-fixture.mjs';
import {dispatchImportFixture} from './dispatch-import-fixture.mjs';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';
import {today} from '../lib/purchase-documents.mjs';
import {transportReference} from '../lib/transport-sources.mjs';
import {readFactoryDocuments,issueDispatchNotice, changeDispatch, dispatchAvailability} from '../lib/factory-documents.mjs';
import {uploadFactoryFile} from '../lib/factory-document-files.mjs';
import {REQUIRED_MONTHLY_SCOPES} from '../lib/rules.mjs';

const destination={site:'马来西亚',channel:'Shopee',warehouseName:'马来虾皮到货仓'};
const batch={batchNo:'TEST-SEA-01',carrierName:'测试承运商'};
const factory={id:'factory-1',name:'工厂甲',role:'工厂'};
const sea={id:'sea',name:'测试海运',role:'海运'};
const get=(f,sql,...args)=>f.sqlite.prepare(sql).get(...args);
const all=(f,sql,...args)=>f.sqlite.prepare(sql).all(...args);
const countBatches=f=>get(f,'SELECT COUNT(*) n FROM transport_batches').n;
const stock=f=>all(f,'SELECT * FROM inventory_balances ORDER BY site,channel,sku');
const factoryQty=f=>get(f,'SELECT SUM(qty) n FROM factory_stock_lots').n;
const line=(order,qty,packingNo='TEST-PL-055',sku='BAG-A')=>({...destination,orderRef:order.orderRef,sku,qty,packingNo});
async function post(actor,action,fields={}){
  svc.setActor(actor);
  const response=await svc.POST(new Request('http://localhost/api/system',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...fields})
  }));
  return {status:response.status,body:await response.json()};
}
function success({status,body}){
  assert.equal(status,200,JSON.stringify(body));
  return body;
}
function blocked({status,body},codes=[400,403,409]){
  assert.ok(codes.includes(status),`HTTP ${status}: ${JSON.stringify(body)}`);
  assert.ok(body.error);
}
async function preview(actor,rows,mode='standard'){
  const result=success(await post(actor,'previewTransportImport',{rows,mode}));
  assert.equal(result.ok,true,JSON.stringify(result.errors));
  return {rows,mode,sourceKey:result.sourceKey,...batch};
}

// Create real workflow-v1 POs so two different orders can carry the same SKU.
async function purchase(f,month){
  const {supply,admin,malaysia}=f.users;
  const items=['BAG-A','BAG-B'].map(sku=>({sku,qty:10,name:'测试包'+sku}));
  for(const scope of REQUIRED_MONTHLY_SCOPES){
    const demand=scope.site===destination.site&&scope.channel===destination.channel
      ? {items} : {zeroDemand:true,zeroReason:'本月无需备货'};
    await svc.monthlySubmit({...malaysia,...scope},{month,...scope,...demand});
  }
  await preparePurchase(f,month);
  await svc.submitPlan(supply,{month});
  const approvalId=get(f,'SELECT id FROM approval_requests WHERE month=?',month).id;
  await svc.decideApproval(admin,{approvalId,version:1,decision:'approve',comment:'已核对采购数量及条款'});
  const order=get(f,`SELECT o.id productionOrderId,p.order_ref orderRef FROM series_production_orders o
    JOIN series_purchase_orders p ON p.id=o.purchase_order_id WHERE o.month=? AND p.workflow_version=1`,month);
  const {productionOrderId}=order;
  const source=all(f,'SELECT id,sku FROM series_production_order_items WHERE production_order_id=?',productionOrderId);
  order.itemId=sku=>source.find(item=>item.sku===sku).id;
  const {exportReceiptId}=await (await svc.exportProductionOrder(factory,{productionOrderId})).json();
  await svc.acceptProductionOrder(factory,{productionOrderId,promisedCompletionDate:today(),evidenceRef:'TEST-ACCEPT-'+month,note:'已核对订单',orderReviewed:true,exportReceiptId});
  await svc.completeProductionOrder(factory,{productionOrderId,items:source.map(({id})=>({id,producedQty:10})),evidenceRef:'TEST-FINISH-'+month,note:'生产已完成'});
  await svc.confirmProductionQc(supply,{productionOrderId,decision:'pass',evidenceRef:'TEST-QC-'+month,note:'抽检全部合格'});
  return order;
}
function addCarrier(f){
  const now=new Date().toISOString();
  f.sqlite.prepare('INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(sea.id,'sea@example.test',sea.name,sea.role,now,now);
  f.sqlite.prepare(`INSERT INTO business_partners(id,type,code,name,assigned_user_id,created_at,updated_at)
    VALUES('carrier','carrier','SEA',?,?,?,?)`).run(batch.carrierName,sea.id,now,now);
}
async function setup(t,{two=false}={}){
  const f=systemFixture();
  t.after(()=>f.sqlite.close());
  const seeded=seedMonthly(f),now=new Date().toISOString();
  f.sqlite.prepare('DELETE FROM approval_requests WHERE id=?').run(seeded);
  addCarrier(f);
  f.sqlite.prepare(`INSERT INTO warehouses(id,site,channel,code,name,created_at,updated_at)
    VALUES('WH',?,?,'MY-SP',?,?,?)`).run(destination.site,destination.channel,destination.warehouseName,now,now);
  f.first=await purchase(f,'2026-09');
  if(two)f.second=await purchase(f,'2026-10');
  return f;
}

function issue(f,order,number,quantities){
  const items=Object.entries(quantities).map(([sku,qty])=>({itemId:order.itemId(sku),qty}));
  return issueDispatchNotice(f.db,f.users.supply,{productionOrderId:order.productionOrderId,
    noticeNo:'TEST-N-'+number,warehouseId:'WH',shippingDate:today(),receiver:'收货人',phone:'123456',
    address:'测试集运仓',demandBasis:'按批准计划发货',items});
}
async function pack(f,order,number,quantities,{confirm=true}={}){
  const {id}=await issue(f,order,number,quantities);
  const notice=()=>get(f,'SELECT * FROM factory_dispatch_notices WHERE id=?',id);
  const change=(actor,action,fields)=>changeDispatch(f.db,actor,{noticeId:id,version:notice().version,action,...fields});
  await change(f.users.admin,'reviewNotice',{decision:'approve',reason:'已核对需求和实际库存'});
  const file=new File(['%PDF-1.7\nsigned'], 'signed.pdf',{type:'application/pdf'});
  const proof=await uploadFactoryFile(f.db,{async put(){},async delete(){}},factory,{noticeId:id,file});
  const rows=Object.entries(quantities).map(([sku,pcsPerCarton],index)=>({
    itemId:order.itemId(sku),pcsPerCarton,cartons:1,cartonStart:index+1,length:58,width:39,height:38
  }));
  await change(factory,'submitPacking',{number,shippedDate:today(),shipper:'发货员',inspector:'质检员',
    trackingNo:'TEST-TRACK-'+number,shippedConfirmed:true,proofIds:[proof.id],rows});
  if(confirm)await change(f.users.supply,'reviewPacking',{decision:'confirm',reason:'核对实际装箱数量'});
  return notice();
}

test('同仓跨采购单同 SKU、同订单多装箱单，逐单核销后按目的仓收货',async t=>{
  const f=await setup(t,{two:true}),{supply}=f.users;
  const before=stock(f);
  await pack(f,f.first,'TEST-P1',{'BAG-A':3,'BAG-B':2});
  await pack(f,f.first,'TEST-P2',{'BAG-A':4});
  await pack(f,f.second,'TEST-P3',{'BAG-A':8});
  assert.equal(factoryQty(f),23);
  const reference=await transportReference(f.db,supply);
  assert.equal(reference.notices.length,3);
  assert.equal((await transportReference(f.db,f.users.supply2)).notices.length,0);
  await assert.rejects(transportReference(f.db,f.users.finance),e=>e.status===403);
  for(const n of reference.notices){
    assert.equal(n.receiver,undefined);
    assert.equal(n.packing.proofIds,undefined);
    assert.equal(n.packing_json,undefined);
  }
  const firstRef=reference.orders.find(o=>o.orderRef===f.first.orderRef);
  assert.equal(firstRef.available.find(i=>i.sku==='BAG-A').available,3);
  const rows=[line(f.first,3,'TEST-P1'),line(f.first,2,'TEST-P1','BAG-B'),line(f.second,8,'TEST-P3'),line(f.first,4,'TEST-P2')];
  const request=await preview(supply,rows);
  const {batchId,totalQty,legCount}=success(await post(supply,'importTransportBatch',request));
  assert.equal(totalQty,17);
  assert.equal(get(f,'SELECT sku_count FROM transport_batches WHERE id=?',batchId).sku_count,2);
  assert.equal(factoryQty(f),23,'系统装箱已扣工厂现货，建运输批次不能重复扣减');
  assert.equal(legCount,1);
  assert.equal(get(f,"SELECT COUNT(*) n FROM factory_dispatch_notices WHERE status='linked' AND transport_batch_id=?",batchId).n,3);
  const items=all(f,`SELECT b.production_order_item_id id,b.shipped_qty shipped,l.qty,l.id legItemId
    FROM transport_batch_items b JOIN transport_leg_items l ON b.id=l.batch_item_id WHERE b.batch_id=?`,batchId);
  assert.equal(items.length,3);
  for(const [order,sku,qty] of [[f.first,'BAG-A',7],[f.first,'BAG-B',2],[f.second,'BAG-A',8]]){
    const item=items.find(i=>i.id===order.itemId(sku));
    assert.equal(item.shipped,qty);
    assert.equal(item.qty,qty);
    const availability=await dispatchAvailability(f.db,order.productionOrderId);
    assert.equal(availability.find(i=>i.sku===sku).available,10-qty);
  }
  blocked(await post(supply,'importTransportBatch',{...request,batchNo:'TEST-REPLAY'}),[409]);
  assert.equal(countBatches(f),1);
  assert.deepEqual(stock(f),before);
  const leg=()=>get(f,'SELECT * FROM transport_legs WHERE batch_id=?',batchId);
  for(let n=0;n<5;n++){
    success(await post(n===0?supply:sea,'advanceTransportLeg',{legId:leg().id,version:leg().version,
      evidenceRef:'TEST-SEA-'+n,note:'隔离环境运输凭证',etd:today(),eta:today(),ata:today(),portName:'TEST-PORT'}));
  }
  const receipt=success(await post(supply,'receiveTransportLeg',{legId:leg().id,receiptNo:'TEST-RCV',proofRef:'TEST-ARRIVAL',
    items:items.map(i=>({id:i.legItemId,receivedQty:i.qty,quarantineQty:0}))}));
  assert.equal(receipt.totalReceived,17);
  assert.equal(leg().stage,'shelf_pending');
  const balances=()=>stock(f).filter(i=>i.site===destination.site&&i.channel===destination.channel)
    .map(i=>[i.sku,i.qty,i.pending_shelf_qty]);
  assert.deepEqual(balances(),[['BAG-A',88,15],['BAG-B',0,2]]);
  for(const item of items){
    success(await post({...f.users.malaysia,channel:'Shopee'},'confirmTransportShelf',{
      legItemId:item.legItemId,shelvedQty:item.qty,listingRef:'TEST-LIST-'+item.legItemId,note:'已核对待上架数量'
    }));
  }
  assert.equal(leg().stage,'on_shelf');
  assert.deepEqual(balances(),[['BAG-A',103,0],['BAG-B',2,0]]);
  assert.deepEqual(all(f,'PRAGMA foreign_key_check'),[]);
});

test('缺整单中的一行、混用空号、挪用数量、未复核和并发转单均不能留下半批',async t=>{
  const f=await setup(t),{supply,supply2}=f.users;
  const first=await pack(f,f.first,'TEST-P1',{'BAG-A':2,'BAG-B':3});
  const second=await pack(f,f.first,'TEST-P2',{'BAG-A':4});
  await pack(f,f.first,'TEST-P3',{'BAG-A':1},{confirm:false});
  const rows=[line(f.first,2,'TEST-P1'),line(f.first,3,'TEST-P1','BAG-B'),line(f.first,4,'TEST-P2')];
  const request=await preview(supply,rows);
  for(const wrong of [
    [rows[0],rows[2]],
    [rows[0],rows[1],{...rows[2],packingNo:''}],
    [{...rows[0],qty:3},rows[1],{...rows[2],qty:3}],
    [...rows,line(f.first,1,'TEST-P3')]
  ]){
    blocked(await post(supply,'importTransportBatch',{...request,rows:wrong}),[409]);
  }
  blocked(await post(supply2,'importTransportBatch',request));
  assert.equal(countBatches(f),0);
  const [merged,single]=await race(f,
    ()=>post(supply,'importTransportBatch',request),
    ()=>post(supply,'createTransportBatch',{...batch,batchNo:'TEST-SINGLE',noticeId:second.id,noticeVersion:second.version})
  );
  const winner=success(single.value);
  blocked(merged.value,[409]);
  assert.equal(countBatches(f),1);
  assert.equal(get(f,'SELECT status FROM factory_dispatch_notices WHERE id=?',first.id).status,'confirmed');
  assert.equal(get(f,'SELECT transport_batch_id FROM factory_dispatch_notices WHERE id=?',second.id).transport_batch_id,winner.batchId);
  assert.equal(get(f,'SELECT SUM(shipped_qty) n FROM transport_batch_items').n,4);
});

async function offline(f,rows=[line(f.first,6)],actor=f.users.supply){
  return {...await preview(actor,rows,'offline'),shippedDate:today(),evidenceRef:'TEST-PROOF-01',reason:'线下出货后补录'};
}
const list=async actor=>success(await post(actor,'listOfflineTransport')).requests;
const submit=(actor,request)=>post(actor,'submitOfflineTransport',request);
const review=(actor,id,decision='approve',fields={})=>post(actor,'reviewOfflineTransport',{
  id,decision,reviewNote:'已核对线下发运凭证',...fields
});

test('线下合并补录只占用单号，独立管理员按原申请审核后才核销，不自动到仓或重复发运',async t=>{
  const f=await setup(t,{two:true}),{supply,supply2,admin,finance}=f.users;
  const before=stock(f),request=await offline(f,[line(f.first,6),line(f.second,7)]);
  blocked(await post(supply,'importTransportBatch',request));
  blocked(await post(supply,'createTransportBatch',{...request,offline:true,items:[{
    productionOrderItemId:f.first.itemId('BAG-A'),shippedQty:6,allocations:[{...destination,warehouseId:'WH',qty:6}]
  }]}));
  blocked(await submit(finance,request),[403]);
  blocked(await submit(supply2,request));
  success(await submit(supply,request));
  const [pending]=await list(admin);
  assert.equal(pending.status,'pending');
  const reviewTask=async()=> (await workspaceTasks(f.db,admin)).find(task=>task.entity===pending.id);
  assert.equal((await reviewTask()).tab,'batches');
  assert.equal(pending.canReview,true);
  assert.equal(pending.totalQty,13);
  assert.equal(pending.rows.length,2);
  assert.equal(pending.evidenceRef,request.evidenceRef);
  assert.equal((await list(supply))[0].canWithdraw,true);
  assert.equal(factoryQty(f),40,'申请时只登记待审，不扣工厂库存');
  assert.deepEqual(await list(supply2),[]);
  blocked(await post(finance,'listOfflineTransport'),[403]);
  blocked(await review(supply,pending.id),[403]);
  blocked(await review(admin,pending.id,'approve',{reviewNote:'好'}));
  assert.equal(countBatches(f),0);
  assert.equal((await dispatchAvailability(f.db,f.first.productionOrderId)).find(i=>i.sku==='BAG-A').available,10);

  // Review must use the immutable application, even when the client posts other batch fields.
  const {batchId}=success(await review(admin,pending.id,'approve',{rows:[line(f.first,1)],batchNo:'CHANGED'}));
  assert.ok(batchId);
  const [approved]=await list(admin);
  assert.equal(approved.status,'approved');
  assert.equal(await reviewTask(),undefined);
  svc.setActor(admin);
  const snapshot=await (await svc.GET(new Request('http://test/api/system?module=batches'))).json();
  const view=snapshot.transportBatches.find(b=>b.id===batchId);
  assert.equal(view.offlineShippedDate,request.shippedDate);
  assert.equal(view.offlinePackingNo,request.rows[0].packingNo);
  assert.equal(new Set(view.legs[0].items.map(i=>i.orderRef)).size,2);
  assert.ok(!JSON.stringify(view).includes(request.evidenceRef));
  assert.equal(approved.batchId,batchId);
  assert.equal(approved.canReview,false);
  assert.equal(get(f,'SELECT batch_no FROM transport_batches WHERE id=?',batchId).batch_no,request.batchNo);
  const quantities=all(f,'SELECT production_order_id,shipped_qty FROM transport_batch_items WHERE batch_id=?',batchId);
  assert.equal(quantities.length,2);
  for(const [order,qty] of [[f.first,6],[f.second,7]]){
    assert.equal(quantities.find(i=>i.production_order_id===order.productionOrderId).shipped_qty,qty);
    assert.equal((await dispatchAvailability(f.db,order.productionOrderId)).find(i=>i.sku==='BAG-A').available,10-qty);
  }
  const leg=get(f,'SELECT * FROM transport_legs WHERE batch_id=?',batchId);
  assert.equal(leg.total_qty,13);
  assert.equal(leg.stage,'booking');
  assert.ok(JSON.parse(leg.evidence_json).some(e=>e.kind==='offline_dispatch'&&e.shippedDate===request.shippedDate));
  blocked(await post(supply,'cancelTransportLeg',{legId:leg.id,version:leg.version,reason:'尝试取消发货',unshippedConfirmed:true}),[409]);
  blocked(await review(admin,pending.id));
  blocked(await submit(supply,request));
  assert.equal(countBatches(f),1);
  assert.equal(get(f,'SELECT COUNT(*) n FROM factory_dispatch_notices').n,0);
  assert.equal(get(f,'SELECT COUNT(*) n FROM transport_receipts').n,0);
  assert.equal(factoryQty(f),27);
  assert.equal(get(f,'SELECT SUM(qty) n FROM offline_stock_dispatches WHERE request_id=?',pending.id).n,13);
  assert.deepEqual(stock(f),before);
});

test('补录必填项、重号、撤回重报、本人不可自审与驳回留痕',async t=>{
  const f=await setup(t),{admin,supply,supply2}=f.users;
  const request=await offline(f);
  for(const invalid of [{evidenceRef:''},{reason:'补单'},{shippedDate:'2099-12-31'},{shippedDate:'2026-02-30'},
    {carrierName:'未绑定的承运商'},{sourceKey:'invalid'},{rows:[line(f.first,1)]}]){
    blocked(await submit(supply,{...request,...invalid}),[400,409]);
  }
  assert.deepEqual(await list(admin),[]);
  success(await submit(supply,request));
  const alternate={...await offline(f,[line(f.first,2,'TEST-PL-056')]),batchNo:'TEST-SEA-02',evidenceRef:'TEST-PROOF-02'};
  for(const duplicate of [
    {...alternate,batchNo:request.batchNo.toLowerCase()},
    {...alternate,evidenceRef:request.evidenceRef.toLowerCase()},
    {...request,batchNo:alternate.batchNo,evidenceRef:alternate.evidenceRef}
  ])blocked(await submit(supply,duplicate),[409]);
  const [pending]=await list(admin);
  blocked(await review(supply2,pending.id,'withdraw'));
  success(await review(supply,pending.id,'withdraw',{reviewNote:''}));
  blocked(await review(admin,pending.id));
  success(await submit(supply,request));
  const retry=(await list(admin)).find(r=>r.status==='pending');
  success(await review(admin,retry.id,'reject'));
  success(await submit(admin,await offline(f,[line(f.first,6)],admin)));
  const own=(await list(admin)).find(r=>r.status==='pending');
  assert.equal(own.canReview,false);
  blocked(await review(admin,own.id),[403]);
  assert.deepEqual((await list(admin)).map(r=>r.status).sort(),['pending','rejected','withdrawn']);
  assert.equal(countBatches(f),0);
});

test('线下审批前可发数有变需重新匹配，审批过程中其他通知占用时整批回滚',async t=>{
  const f=await setup(t),{supply,admin}=f.users;
  const request=await offline(f);
  success(await submit(supply,request));
  const [pending]=await list(admin);
  const [approval,notice]=await race(f,()=>review(admin,pending.id),()=>issue(f,f.first,'RACE',{'BAG-A':2}));
  assert.ok(notice.ok,notice.error);
  blocked(approval.value,[409]);
  blocked(await review(admin,pending.id),[409]);
  assert.equal((await list(admin))[0].status,'pending');
  assert.equal(countBatches(f),0);
  assert.equal(get(f,'SELECT COUNT(*) n FROM transport_leg_items').n,0);
  assert.equal(factoryQty(f),20);
  assert.equal(get(f,'SELECT COUNT(*) n FROM offline_stock_dispatches').n,0);
});

test('相反顺序竞态下补录已核销，先读到旧可发数的通知不得超发',async t=>{
  const f=await setup(t),{supply,admin}=f.users;
  success(await submit(supply,await offline(f)));
  const [pending]=await list(admin);
  const [notice,approval]=await race(f,()=>issue(f,f.first,'RACE',{'BAG-A':8}),()=>review(admin,pending.id));
  success(approval.value);
  assert.equal(notice.ok,false);
  assert.equal(notice.error.status,409);
  assert.equal(get(f,'SELECT COUNT(*) n FROM factory_dispatch_notices').n,0);
  assert.equal(countBatches(f),1);
});


test('同月跨系列两张采购单共用一个线下装箱号，分别核销各站点份额',async t=>{
  const f=await dispatchImportFixture({separate:true});
  t.after(()=>f.sqlite.close());
  addCarrier(f);
  const {supply,admin}=f.users;
  const sources=all(f,`SELECT p.order_ref orderRef,i.sku FROM series_production_order_items i
    JOIN series_production_orders o ON o.id=i.production_order_id
    JOIN series_purchase_orders p ON p.id=o.purchase_order_id ORDER BY i.sku`);
  assert.equal(sources.length,2);
  const rows=sources.flatMap(({orderRef,sku})=>[
    {site:'印尼',channel:'TikTok',warehouseName:'TikTok测试仓',qty:6,packingNo:'TEST-PL-055',sku,orderRef},
    {site:'印尼',channel:'Shopee',warehouseName:'Shopee测试仓',qty:4,packingNo:'TEST-PL-055',sku,orderRef}
  ]);
  success(await submit(supply,await offline(f,rows)));
  const [pending]=await list(admin);
  const {batchId}=success(await review(admin,pending.id));
  assert.equal(get(f,'SELECT series_count FROM transport_batches WHERE id=?',batchId).series_count,2);
  const legs=all(f,'SELECT channel,total_qty FROM transport_legs WHERE batch_id=? ORDER BY channel',batchId);
  assert.deepEqual(legs.map(l=>[l.channel,l.total_qty]),[['Shopee',8],['TikTok',12]]);
  assert.equal(factoryQty(f),0);
  const documents=await readFactoryDocuments(f.db,supply);
  assert.ok(documents.orders.every(o=>o.next.label.includes('已进入运输')));
  for(const order of f.orders){
    const [item]=await dispatchAvailability(f.db,order.id);
    assert.equal(item.available,0);
    assert.deepEqual(item.allocations.map(a=>a.qty),[0,0]);
  }
});

test('线下待审号码保护系统装箱与转运入口，并发审核只能核销一次',async t=>{
  const f=await setup(t),{supply,admin}=f.users;
  const notice=await pack(f,f.first,'TEST-ONLINE',{'BAG-B':1});
  const request=await offline(f);
  const {id}=success(await submit(supply,request));
  blocked(await post(supply,'createTransportBatch',{...batch,noticeId:notice.id,noticeVersion:notice.version}),[409]);
  await assert.rejects(pack(f,f.first,'test-pl-055',{'BAG-B':1}),error=>error.status===409&&/补录/.test(error.message));
  assert.equal(countBatches(f),0);
  const [held,committed]=await race(f,()=>review(admin,id),()=>review(admin,id));
  const {batchId}=success(committed.value);
  blocked(held.value,[409]);
  assert.equal(countBatches(f),1);
  assert.equal((await list(admin))[0].batchId,batchId);
  assert.equal(factoryQty(f),13);
  assert.equal(get(f,'SELECT SUM(qty) n FROM offline_stock_dispatches').n,6);
  assert.equal(get(f,'SELECT status FROM factory_dispatch_notices WHERE id=?',notice.id).status,'confirmed');
});
