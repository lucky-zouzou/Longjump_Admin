import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchImportFixture} from './dispatch-import-fixture.mjs';
import {svc,race} from './system-fixture.mjs';
import {mutateFactoryStock as mutate,readFactoryStock,stockProductionQty,factoryStockTasks} from '../lib/factory-stock.mjs';
import {dispatchAvailability,issueDispatchNotice,changeDispatch} from '../lib/factory-documents.mjs';
import {uploadFactoryFile} from '../lib/factory-document-files.mjs';
import {today} from '../lib/purchase-documents.mjs';
import {purchaseQuantitySource,mutatePurchaseQuantity} from '../lib/purchase-quantity-changes.mjs';
import {systemChecks} from '../lib/system-checks.mjs';
async function setup(t){const f=await dispatchImportFixture({complete:false});t.after(()=>f.sqlite.close());f.sqlite.prepare("UPDATE series_production_orders SET status='awaiting_factory',started_at=NULL").run();f.item=()=>f.sqlite.prepare("SELECT * FROM series_production_order_items WHERE sku='BAG-A'").get();f.lot=()=>f.sqlite.prepare("SELECT * FROM factory_stock_lots WHERE batch_no='FREE-A'").get();f.rows=(x={})=>[{sku:'BAG-A',batchNo:'FREE-A',qty:5,owner:'工厂自有',businessDate:today(),sourceRef:'EXTERNAL-READY-A',evidence:'测试盘点已核对',...x}];f.request=async(x={})=>mutate(f.db,f.factory,{action:'submitImport',factoryId:'factory-partner',mode:'opening',reference:crypto.randomUUID(),reason:'测试未重复登记',scopeConfirmed:true,rows:f.rows(),...x});f.approve=(id,a=f.users.supply)=>mutate(f.db,a,{action:'review',id,decision:'approve',reason:'测试独立核对通过'});f.load=async(x={})=>{const q=await f.request(x);await f.approve(q.id,x.rows?.[0]?.owner==='公司已采购'?f.users.finance:f.users.supply);return f.lot();};f.inspect=()=>mutate(f.db,f.users.supply,{action:'inspect',lotId:f.lot().id,version:f.lot().updated_at,quality:'passed',evidence:'测试质检合格凭据'});f.allocate=async(qty=5)=>{const q=await mutate(f.db,f.users.supply,{action:'allocate',itemId:f.item().id,lotId:f.lot().id,lotVersion:f.lot().updated_at,qty,reason:'测试优先分配现货'});await f.approve(q.id,f.users.admin);return q;};return f;}
test('工厂导入仅生成待审记录；确认与质检前不可用，海外库存不变化',async t=>{const f=await setup(t),before=f.sqlite.prepare('SELECT * FROM inventory_balances').all();const q=await f.request();assert.equal(f.lot(),undefined);await assert.rejects(f.approve(q.id,f.factory),/另一位/);await f.approve(q.id);assert.equal(f.lot().quality,'pending');await assert.rejects(f.allocate(),/质检/);await f.inspect();assert.equal((await readFactoryStock(f.db,f.factory)).summary.free,5);assert.deepEqual(f.sqlite.prepare('SELECT * FROM inventory_balances').all(),before);});
test('严格批次匹配、错误SKU、重复行、重复凭证不入账',async t=>{const f=await setup(t);let r=await f.request({rows:[...f.rows(),...f.rows({sku:'WRONG'})]});assert.equal(r.ok,false);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM factory_stock_requests').get().n,0);r=await f.request({rows:[...f.rows(),...f.rows()]});assert.equal(r.ok,false);await f.load();r=await f.request();assert.equal(r.ok,false);await assert.rejects(f.request({rows:f.rows({batchNo:'ANOTHER'}),scopeConfirmed:false}),/确认/);});
test('公司货权由财务复核，现货分配减少排产与新采购，保留需求总量',async t=>{const f=await setup(t);const q=await f.request({rows:f.rows({owner:'公司已采购'})});await assert.rejects(f.approve(q.id),/财务/);await f.approve(q.id,f.users.finance);await f.inspect();await f.allocate();assert.equal(f.item().planned_qty,10);assert.equal(f.item().stock_qty,5);assert.equal(stockProductionQty(f.item()),5);assert.equal(f.item().company_stock_qty,5);assert.equal((await readFactoryStock(f.db,f.users.finance)).orders.find(i=>i.id===f.item().id).newPurchaseQty,5);assert.equal(f.lot().reserved_qty,5);await assert.rejects(purchaseQuantitySource(f.db,f.users.supply,f.orders[0].purchase_order_id),/先.*释放/);});
test('工厂自有现货减少排产但不减少采购，不能超量锁定',async t=>{const f=await setup(t);await f.load();await f.inspect();await f.allocate(3);assert.equal(f.item().company_stock_qty,0);assert.equal(f.lot().reserved_qty,3);await assert.rejects(f.allocate(3),/不足/);});
test('盘点小于占用、过期盘点不能通过；新增入库和结存区别处理',async t=>{const f=await setup(t);await f.load();await f.inspect();await f.allocate(3);let q=await f.request({mode:'count',rows:f.rows({qty:2})});assert.equal(q.ok,false);q=await f.request({mode:'receipt',rows:f.rows({qty:2,batchNo:'NEW-RECEIPT',sourceRef:'NEW-SOURCE'})});await f.approve(q.id);assert.equal(f.lot().qty,5);assert.equal(f.sqlite.prepare("SELECT qty FROM factory_stock_lots WHERE batch_no='NEW-RECEIPT'").get().qty,2);q=await f.request({mode:'count',rows:f.rows({qty:6})});await f.approve(q.id);assert.equal(f.lot().qty,6);assert.equal(f.lot().reserved_qty,3);});
test('审批前库存变化阻止旧盘点覆盖',async t=>{const f=await setup(t);await f.load();const count=await f.request({mode:'count',rows:f.rows({qty:4})});const incoming=await f.request({mode:'count',rows:f.rows({qty:8})});await f.approve(incoming.id);await assert.rejects(f.approve(count.id),/基数已变化/);assert.equal(f.lot().qty,8);});
test('并发分配只有一份生效，无负库存',async t=>{const f=await setup(t);await f.load();await f.inspect();const p={action:'allocate',itemId:f.item().id,lotId:f.lot().id,lotVersion:f.lot().updated_at,qty:4,reason:'测试并发分配现货'};const q1=await mutate(f.db,f.users.supply,p),q2=await mutate(f.db,f.users.supply,p);const out=await race(f,()=>f.approve(q1.id,f.users.admin),()=>f.approve(q2.id,f.users.admin));assert.equal(out.filter(x=>x.ok).length,1);assert.equal(f.lot().reserved_qty,4);assert.equal(f.item().stock_qty,4);});
test('释放必须独立审批，工厂开工后不可改变排产基数',async t=>{const f=await setup(t);await f.load();await f.inspect();await f.allocate();const a=f.sqlite.prepare('SELECT * FROM factory_stock_allocations').get();const q=await mutate(f.db,f.users.supply,{action:'release',allocationId:a.id,reason:'测试撤回未开工订单'});await f.approve(q.id,f.users.admin);assert.equal(f.item().stock_qty,0);assert.equal(f.lot().reserved_qty,0);f.sqlite.prepare("UPDATE series_production_orders SET status='in_production'").run();await assert.rejects(f.allocate(),/已批准订单/);});
test('现货先发：无需虚构生产完工，出厂只扣一次，退回补正不重复扣',async t=>{const f=await setup(t);await f.load();await f.inspect();await f.allocate();assert.equal((await dispatchAvailability(f.db,f.orders[0].id)).find(i=>i.sku==='BAG-A').available,5);
 const n=await issueDispatchNotice(f.db,f.users.supply,{productionOrderId:f.orders[0].id,noticeNo:'READY-NOTICE',warehouseId:'IMPORT-TK',shippingDate:today(),receiver:'测试人',phone:'TEST',address:'TEST',demandBasis:'测试现货先行发货',items:[{itemId:f.item().id,qty:4}]});const notice=()=>f.sqlite.prepare('SELECT * FROM factory_dispatch_notices WHERE id=?').get(n.id);await changeDispatch(f.db,f.users.admin,{action:'reviewNotice',noticeId:n.id,version:notice().version,decision:'approve',reason:'测试现货已核对'});
 const file=await uploadFactoryFile(f.db,{async put(){},async delete(){}},f.factory,{noticeId:n.id,file:new File(['%PDF-1.7 TEST'],'signed.pdf',{type:'application/pdf'})});const packing=()=>({action:'submitPacking',noticeId:n.id,version:notice().version,number:'READY-PACK',shippedDate:today(),shipper:'测试人',inspector:'测试质检',trackingNo:'TRACK',shippedConfirmed:true,proofIds:[file.id],rows:[{itemId:f.item().id,pcsPerCarton:2,cartons:2,cartonStart:1,length:30,width:20,height:10}]});await changeDispatch(f.db,f.factory,packing());assert.equal(f.lot().qty,1);assert.equal(f.item().produced_qty,0);
 await changeDispatch(f.db,f.users.supply,{action:'reviewPacking',noticeId:n.id,version:notice().version,decision:'return',reason:'测试补正包装说明'});await changeDispatch(f.db,f.factory,packing());assert.equal(f.lot().qty,1);assert.equal(f.sqlite.prepare("SELECT count(*) n FROM factory_stock_movements WHERE kind='departure'").get().n,1);
});
test('剩余生产仅登记缺口，完工自动入仓和质检，不能重复导入',async t=>{const f=await setup(t);await f.load();await f.inspect();await f.allocate();const exp=await(await svc.exportProductionOrder(f.factory,{productionOrderId:f.orders[0].id})).json();assert.equal(exp.document.items.find(i=>i.sku==='BAG-A').newProductionQty,5);await svc.acceptProductionOrder(f.factory,{productionOrderId:f.orders[0].id,promisedCompletionDate:today(),evidenceRef:'TEST',note:'测试核对缺口生产',orderReviewed:true,exportReceiptId:exp.exportReceiptId});await svc.completeProductionOrder(f.factory,{productionOrderId:f.orders[0].id,items:f.sqlite.prepare('SELECT * FROM series_production_order_items').all().map(i=>({id:i.id,producedQty:stockProductionQty(i)})),evidenceRef:'TEST-COMPLETE',note:'测试仅生产剩余部分'});await svc.confirmProductionQc(f.users.supply,{productionOrderId:f.orders[0].id,decision:'pass',evidenceRef:'QC',note:'测试批次全部合格'});assert.equal((await dispatchAvailability(f.db,f.orders[0].id)).find(i=>i.sku==='BAG-A').available,10);const lot=f.sqlite.prepare('SELECT * FROM factory_stock_lots WHERE origin_item_id=?').get(f.item().id);assert.equal(lot.qty,5);assert.equal(lot.quality,'passed');await assert.rejects(mutate(f.db,f.users.supply,{action:'adoptProduction',itemId:f.item().id}),/已经关联/);});
test('岗位隔离：运营无库存金额、工厂不能改成本或跨工厂导入',async t=>{const f=await setup(t);await f.load();const d=await readFactoryStock(f.db,f.users.indonesia);assert.deepEqual(d.lots,[]);assert.equal(d.summary,null);await assert.rejects(mutate(f.db,f.factory,{action:'valueLot'}),/财务/);await assert.rejects(mutate(f.db,f.users.indonesia,{action:'allocate'}),/供应链/);await assert.rejects(f.request({factoryId:'WRONG'}),/工厂/);});
test('公司现货采购计费上限由数据库约束，不能重复列支',async t=>{const f=await setup(t);await f.load({rows:f.rows({owner:'公司已采购'})});await f.inspect();await f.allocate();const po=f.sqlite.prepare('SELECT * FROM series_purchase_orders').get(),data=qty=>JSON.stringify({purchaseOrderId:po.id,lines:[{sku:'BAG-A',qty}]});const insert=qty=>f.sqlite.prepare("INSERT INTO finance_documents(id,kind,business_key,revision,business_date,counterparty,currency,amount_minor,status,data_json,evidence,reason,actor_id,created_at) VALUES(?,'supplier_bill',?,1,?,'供应商甲','CNY',100,'active',?,'TEST','测试费用凭据',?,?)").run(crypto.randomUUID(),crypto.randomUUID(),today(),data(qty),f.users.finance.id,new Date().toISOString());assert.throws(()=>insert(6),/stock_credit/);insert(5);assert.throws(()=>insert(1),/stock_credit/);assert.equal(f.item().company_stock_qty,5);});
test('全部现货无需生产即可建立海运单，物流关联不重复扣工厂库存',async t=>{const f=await setup(t);await f.load({rows:f.rows({qty:10})});await f.inspect();await f.allocate(10);const i=f.item(),n=await issueDispatchNotice(f.db,f.users.supply,{productionOrderId:f.orders[0].id,noticeNo:'ALL-READY',warehouseId:'IMPORT-TK',shippingDate:today(),receiver:'测试人',phone:'TEST',address:'TEST',demandBasis:'全部现货先发本站六件',items:[{itemId:i.id,qty:6}]});const notice=()=>f.sqlite.prepare('SELECT * FROM factory_dispatch_notices WHERE id=?').get(n.id);await changeDispatch(f.db,f.users.admin,{action:'reviewNotice',noticeId:n.id,version:notice().version,decision:'approve',reason:'测试全部现货可发'});const file=await uploadFactoryFile(f.db,{async put(){},async delete(){}},f.factory,{noticeId:n.id,file:new File(['%PDF-1.7 TEST'],'signed.pdf',{type:'application/pdf'})});await changeDispatch(f.db,f.factory,{action:'submitPacking',noticeId:n.id,version:notice().version,number:'ALL-READY-PACK',shippedDate:today(),shipper:'TEST',inspector:'TEST',trackingNo:'TRACK',shippedConfirmed:true,proofIds:[file.id],rows:[{itemId:i.id,pcsPerCarton:2,cartons:3,cartonStart:1,length:30,width:20,height:10}]});await changeDispatch(f.db,f.users.supply,{action:'reviewPacking',noticeId:n.id,version:notice().version,decision:'confirm',reason:'测试装箱复核通过'});const at=new Date().toISOString();f.sqlite.prepare("INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES('sea','sea@example.test','海运','海运',?,?)").run(at,at);f.sqlite.prepare("INSERT INTO business_partners(id,type,code,name,assigned_user_id,created_at,updated_at) VALUES('carrier','carrier','SEA','测试承运商','sea',?,?)").run(at,at);svc.setActor(f.users.supply);const response=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'createTransportBatch',noticeId:n.id,noticeVersion:notice().version,batchNo:'FACTORY-STOCK-SEA',carrierName:'测试承运商'})}));assert.equal(response.status,200,JSON.stringify(await response.clone().json()));assert.equal(f.lot().qty,4);assert.equal(f.sqlite.prepare('SELECT total_shipped_qty FROM transport_batches').get().total_shipped_qty,6);assert.equal(f.item().produced_qty,0);
 const shipmentIssues=async()=>(await systemChecks(f.db)).issues.filter(x=>x.type.startsWith('发运数量超过'));
 assert.deepEqual(await shipmentIssues(),[],'已分配现货发运不能误报超过新生产数量');
 f.sqlite.prepare('UPDATE series_production_order_items SET stock_qty=5 WHERE id=?').run(i.id);
 assert.deepEqual((await shipmentIssues()).map(x=>x.detail),[i.id],'实际发运超过现货和完工合计仍须报警');
});

test('待核货权由财务确认后才能使用，核成本保留原库存凭证',async t=>{
 const f=await setup(t);await f.load({rows:f.rows({owner:'待核实'})});await f.inspect();await assert.rejects(f.allocate(),/货权/);
 const payload=()=>({action:'confirmOwnership',lotId:f.lot().id,version:f.lot().updated_at,owner:'company',evidence:'测试原采购已付与货权证明'});
 await assert.rejects(mutate(f.db,f.users.supply,payload()),/财务/);await mutate(f.db,f.users.finance,payload());
 const before=f.lot().evidence;await mutate(f.db,f.users.finance,{action:'valueLot',lotId:f.lot().id,version:f.lot().updated_at,unitCost:'12.50',currency:'CNY',evidence:'测试采购成本凭据'});assert.equal(f.lot().evidence,before);assert.equal(f.lot().unit_cost_minor,1250);assert.equal(f.lot().ownership_evidence,'测试原采购已付与货权证明');await f.allocate();assert.equal(f.item().company_stock_qty,5);
});

test('库存待审进入对应岗位待办，申请人不能自审，公司货权只给财务复核',async t=>{
 const f=await setup(t);const q=await f.request({rows:f.rows({owner:'公司已采购'})});
 assert.equal((await factoryStockTasks(f.db,f.users.finance))[0].title,'复核工厂库存导入');assert.equal((await factoryStockTasks(f.db,f.users.supply)).length,0);
 assert.equal((await factoryStockTasks(f.db,f.factory))[0].title,'跟进工厂库存审核');await f.approve(q.id,f.users.finance);assert.equal((await factoryStockTasks(f.db,f.users.finance)).length,0);
});

async function finishOrder(f,quantities){
 const productionOrderId=f.orders[0].id;
 const rows=f.sqlite.prepare('SELECT id,sku FROM series_production_order_items WHERE production_order_id=?').all(productionOrderId);
 const payload={productionOrderId,evidenceRef:'PRODUCTION-FIXTURE',note:'测试逐项完工数量'};
 const result=await (await svc.completeProductionOrder(f.factory,{...payload,items:rows.map(i=>({id:i.id,producedQty:quantities[i.sku]}))})).json();
 await svc.confirmProductionQc(f.users.supply,{...payload,decision:'pass'});
 return result;
}
test('闭环09 A短产4与B超产4分列，质检后可发16，余4件在原厂可用',async t=>{
 const f=await setup(t);f.sqlite.exec("UPDATE series_production_orders SET status='in_production'");
 const result=await finishOrder(f,{'BAG-A':6,'BAG-B':14});
 assert.deepEqual([result.shortQty,result.surplusQty,result.status],[4,4,'completed_with_variance']);
 svc.setActor(f.users.admin);
 const response=await (await svc.GET(new Request('http://localhost/api/system'))).json();
 const order=response.productionOrders.find(r=>r.id===f.orders[0].id);
 assert.deepEqual([order.shortQty,order.surplusQty,order.remainingToShip],[4,4,16]);
 const b=f.sqlite.prepare("SELECT * FROM factory_stock_lots WHERE sku='BAG-B'").get();
 assert.equal(b.qty-b.reserved_qty,4);assert.equal(b.quality,'passed');assert.equal(b.owner,'vendor');
});
for(const makeup of [true,false])test('闭环10 已分配5、生产4，审批'+(makeup?'补产1':'减至9')+'保留已占用现货',async t=>{
 const f=await setup(t);await f.load();await f.inspect();await f.allocate();
 f.sqlite.exec("UPDATE series_production_orders SET status='in_production'");
 await finishOrder(f,{'BAG-A':4,'BAG-B':10});
 const orderId=f.orders[0].purchase_order_id,source=await purchaseQuantitySource(f.db,f.users.supply,orderId);
 const a=source.items.find(i=>i.sku==='BAG-A');assert.equal(a.shortQty,1);
 if(!makeup)a.allocations[0].qty-=1;
 const change=await mutatePurchaseQuantity(f.db,f.users.supply,{action:'quantityChangeSubmit',orderId,sourceKey:source.sourceKey,items:source.items,makeup,reason:'审批短产缺口'});
 await mutatePurchaseQuantity(f.db,f.users.admin,{action:'quantityChangeDecide',changeId:change.id,version:1,decision:'approve',reason:'核对短产缺口'});
 const current=f.sqlite.prepare('SELECT * FROM series_production_orders WHERE id=?').get(f.orders[0].id);
 if(makeup){
  assert.equal(current.status,'in_production');assert.equal(current.qc_status,'pending');assert.equal(current.completed_at,null);
  await finishOrder(f,{'BAG-A':5,'BAG-B':10});
 }else assert.equal(current.status,'completed');
 const available=(await dispatchAvailability(f.db,f.orders[0].id)).find(i=>i.sku==='BAG-A').available;
 assert.equal(available,makeup?10:9);assert.equal(f.lot().reserved_qty,5);
 assert.equal(f.item().produced_qty,makeup?5:4);
});

test('交期提醒保留在产跟进，可通知数量只计已分配现货与通过质检的生产量',async t=>{
 const f=await setup(t);await f.load();await f.inspect();await f.allocate(5);
 const {workspaceTasks}=await import('../lib/workspace-tasks.mjs');
 const id=f.orders[0].id;
 const due=async()=>(await workspaceTasks(f.db,f.users.supply)).filter(task=>task.entity===id);
 const doc=await(await svc.exportProductionOrder(f.factory,{productionOrderId:id})).json();
 await svc.acceptProductionOrder(f.factory,{productionOrderId:id,promisedCompletionDate:today(),evidenceRef:'TEST',note:'核对现货生产量',orderReviewed:true,exportReceiptId:doc.exportReceiptId});
 const active=await due();
 assert.ok(active.some(t=>t.title.includes('跟进工厂完工质检')));
 assert.ok(active.some(t=>t.title.includes('剩余可通知 5 件')));
 await finishOrder(f,{'BAG-A':5,'BAG-B':10});
 const done=await due();
 assert.ok(!done.some(t=>t.title.includes('跟进工厂完工质检')));
 assert.equal((await dispatchAvailability(f.db,id)).reduce((n,i)=>n+i.available,0),20);
 assert.ok(done.some(t=>t.title.includes('剩余可通知 20 件')));
});
