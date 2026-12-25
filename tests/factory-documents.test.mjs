import {readStyleOperations} from '../lib/style-operations.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as X from 'xlsx';
import {systemFixture,svc,seedMonthly,race} from './system-fixture.mjs';
import {preparePurchase} from './factory-document-fixture.mjs';
import {purchasePreparation,savePurchaseDraft,normalizePurchaseDocuments,today} from '../lib/purchase-documents.mjs';
import {issueDispatchNotice,readFactoryDocuments,changeDispatch,dispatchAvailability,packingTransportContext} from '../lib/factory-documents.mjs';
import {uploadFactoryFile,readFactoryFile} from '../lib/factory-document-files.mjs';
import {purchaseWorkbook,noticeWorkbook,packingWorkbook} from '../lib/factory-document-export.mjs';
import {REQUIRED_MONTHLY_SCOPES} from '../lib/rules.mjs';
import {ticketRows,orderPayload,importRows,review} from './cost-fixture.mjs';
import {mutateCost,readCostProfit} from '../lib/cost-profit.mjs';
import {localDay} from '../lib/promotion-model.mjs';
import {answerWithKnowledge} from '../lib/employee-assistant.mjs';
import {deliveryStep} from '../lib/dispatch-demand.mjs';
test('发货下一步指引区分未安排、待审核与已进入运输',()=>{
 const order={qc_status:'passed',productionStatus:'completed',promised_completion_date:'2026-11-04'};
 assert.match(deliveryStep(order,[],[],'2026-11-04').label,/等待供应链/);
 assert.match(deliveryStep(order,[],[{status:'issued',approval_status:'pending'}],'2026-11-04').label,/管理员审核/);
 assert.match(deliveryStep(order,[],[{status:'linked',approval_status:'approved'}],'2026-11-04').label,/已进入运输/);
 assert.match(deliveryStep(order,[{available:4}],[{status:'linked',approval_status:'approved'}],'2026-11-04').label,/提交发货通知/);
 assert.equal(deliveryStep({...order,productionStatus:'awaiting_factory'},[],[],'2026-11-04').dueLabel,'采购要求交期');
});
async function setup({modern=true,complete=true}={}){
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
test('发货入口按采购单与生产单读取有效负责人，隐藏工厂端人员信息，不重复计算待审核的预占',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());
 f.sqlite.prepare('UPDATE users SET name=? WHERE id=?').run('装箱经办甲',f.factory.id);
 const n=await f.issue(4);
 for(const actor of [f.users.admin,f.users.supply,f.users.supply2]){
  const {orders:[order],notices:[notice]}=await readFactoryDocuments(f.db,actor);
  assert.equal(order.supplyName,f.users.supply.name);
  assert.equal(order.factoryOperatorName,'装箱经办甲');
  assert.equal(order.factoryName,'工厂甲');
  assert.equal(order.available[0].available,6);
  assert.equal(notice.id,n.id);
  assert.equal(notice.production_order_id,order.productionId);
  assert.equal(notice.supply_user_id,order.supplyUserId);
  assert.equal(notice.approval_status,'pending');
 }
 const factoryView=await readFactoryDocuments(f.db,f.factory);
 assert.equal(factoryView.notices.length,0);
 assert.equal(factoryView.orders[0].supplyName,null);
 assert.equal(factoryView.orders[0].factoryOperatorName,null);
 assert.equal(factoryView.orders[0].factoryName,'工厂甲');
 f.sqlite.prepare('UPDATE users SET active=0 WHERE id IN (?,?)').run(f.users.supply.id,f.factory.id);
 const inactive=(await readFactoryDocuments(f.db,f.users.admin)).orders[0];
 assert.equal(inactive.supplyName,null);
 assert.equal(inactive.factoryOperatorName,null);
 assert.equal(inactive.supplyUserId,f.users.supply.id);
 f.sqlite.prepare('UPDATE series_purchase_orders SET assigned_supply_user_id=NULL').run();
 assert.equal((await readFactoryDocuments(f.db,f.users.admin)).orders[0].supplyName,null);
});
test('采购准备→管理员批准锁定并下发→工厂导出可见采购价，销售价始终隔离',async()=>{
 const f=await setup({complete:false});try{const po=f.sqlite.prepare('SELECT * FROM series_purchase_orders').get(),d=JSON.parse(po.document_json);assert.equal(po.workflow_version,1);assert.equal(f.order().status,'awaiting_factory');assert.equal(d.totalAmount,255);assert.equal(d.approvedBy,f.users.admin.name);
 const exported=await(await svc.exportProductionOrder(f.factory,{productionOrderId:f.order().id})).json();assert.equal(exported.purchaseDocument.items[0].purchasePrice,25.5);
 const own=await readFactoryDocuments(f.db,f.factory);assert.equal(own.orders.length,1);assert.equal((await readFactoryDocuments(f.db,{...f.factory,id:'other'})).orders.length,0);
 await assert.rejects(readFactoryDocuments(f.db,f.users.indonesia),e=>e.status===403);assert.ok(!JSON.stringify(own).includes('unit_price'));
 const b=X.read(X.write(purchaseWorkbook(X,d),{type:'buffer',bookType:'xlsx'}),{type:'buffer'});assert.equal(b.Sheets['采购订单'].G8.v,25.5);assert.equal(b.Sheets['采购订单'].I8.v,255);assert.equal(b.Sheets['采购订单'].I8.f,'ROUND(F8*G8,2)');assert.equal(b.Sheets['站点需求分配'].F2.v,10);
 await assert.rejects(preparePurchase(f),/已更新|变化/);
 }finally{f.sqlite.close();}
});
test('小品按月度计划追踪实际出厂、装箱复核、订舱和到仓，不重复累计同批货',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());
 const ask=async()=>answerWithKnowledge(f.db,f.users.supply,{question:'印尼2026年9月备货计划到哪一步了？发出去了多少？',mode:'internal'});
 const n=await f.issue();
 const requested=await ask();assert.match(requested.answer,/完工 10 件，已发出 0 件，仓库已实收 0 件/);assert.match(requested.answer,/发货通知待管理员审核/);
 await changeDispatch(f.db,f.factory,await f.pack(n.id,8));
 assert.match((await ask()).answer,/已发出 8 件/);assert.match((await ask()).answer,/8 件 为工厂回传|8 件为工厂回传/);
 await changeDispatch(f.db,f.users.supply,{action:'reviewPacking',noticeId:n.id,version:3,decision:'confirm',reason:'核实八件部分发货'});
 svc.setActor(f.users.supply);
 const result=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'createTransportBatch',noticeId:n.id,noticeVersion:4,batchNo:'PACK-TRACK',carrierName:'承运商'})}));assert.equal(result.status,200,JSON.stringify(await result.clone().json()));
 const booked=await ask();assert.match(booked.answer,/已发出 8 件/);assert.match(booked.answer,/8 件 待补到仓日期/);assert.ok(booked.brief.details.some(d=>d.includes('订舱交接')));
 const leg=f.sqlite.prepare('SELECT id FROM transport_legs').get();
 f.sqlite.prepare("UPDATE transport_legs SET stage='awaiting_receipt',eta='2020-01-01' WHERE id=?").run(leg.id);
 f.sqlite.prepare('UPDATE transport_leg_items SET received_qty=3 WHERE leg_id=?').run(leg.id);
 const arrived=await ask();assert.match(arrived.answer,/已发出 8 件，仓库已实收 3 件/);assert.match(arrived.answer,/5 件 的预计到仓日已过/);
});
test('三单闭环：装箱复核后按实发转海运，不改海外库存、不允许重复转单',async()=>{
 const f=await setup();try{const before=f.sqlite.prepare('SELECT * FROM inventory_balances').all(),n=await f.issue();let a=await dispatchAvailability(f.db,f.order().id);assert.equal(a[0].available,0);
 await changeDispatch(f.db,f.factory,await f.pack(n.id,8));assert.equal(f.notice(n.id).status,'packing_submitted');
 await changeDispatch(f.db,f.users.supply,{action:'reviewPacking',noticeId:n.id,version:3,decision:'confirm',reason:'核对签字箱数实发八件'});
 svc.setActor(f.users.supply);const response=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'createTransportBatch',noticeId:n.id,noticeVersion:4,batchNo:'TR-PACK-1',carrierName:'承运商'})}));assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 assert.equal(f.notice(n.id).status,'linked');assert.equal(f.sqlite.prepare('SELECT total_shipped_qty FROM transport_batches').get().total_shipped_qty,8);assert.equal((await dispatchAvailability(f.db,f.order().id))[0].available,2);
 const reminder=(await (await import('../lib/workspace-tasks.mjs')).workspaceTasks(f.db,f.users.supply)).find(t=>t.entity===f.order().id&&t.title.includes('提交发货通知'));
 assert.match(reminder.title,/剩余可通知 2 件/);
 assert.match(reminder.detail,/通知占用 0 件 · 已发 8 件/);
 await assert.rejects(packingTransportContext(f.db,f.users.supply,{noticeId:n.id,noticeVersion:4}),/已转海运/);
 assert.deepEqual(f.sqlite.prepare('SELECT * FROM inventory_balances').all(),before);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);
 const view=await readFactoryDocuments(f.db,f.users.admin),wb=packingWorkbook(X,view.notices[0]);assert.equal(wb.Sheets['商品装箱清单'].F6.v,8);assert.equal(wb.Sheets['商品装箱清单'].H6.v,1);for(const col of [5,7,12])assert.ok(!wb.Sheets['商品装箱清单']['!merges'].some(m=>m.s.r<=6&&m.e.r>=6&&m.s.c<=col&&m.e.c>=col),'装箱合计不能被合并覆盖');assert.equal(wb.Sheets['商品装箱清单'].L6.v,.085956);assert.equal(noticeWorkbook(X,view.notices[0]).Sheets['发货通知单'].G7.v,10);
 svc.setActor(f.users.sales);const tracked=await(await svc.GET(new Request('http://localhost/api/system?module=production-tracking'))).json();assert.ok(tracked.productionTracking[0].events.some(e=>e.label==='已按装箱清单建立海运批次'));assert.ok(!JSON.stringify(tracked).includes('purchasePrice'));
 }finally{f.sqlite.close();}
});
test('同一真实业务链：月度需求采购→工厂质检装箱→运输到仓上架→销售扣库→成本结算与销售修订',async()=>{
 const f=await setup();try{
  const post=async(actor,action,payload)=>{svc.setActor(actor);const response=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...payload})}));return {status:response.status,body:await response.json()};};
  const stock=()=>f.sqlite.prepare("SELECT qty FROM inventory_balances WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").get().qty;
  const initial=stock(),n=await f.issue();await changeDispatch(f.db,f.factory,await f.pack(n.id));
  await changeDispatch(f.db,f.users.supply,{action:'reviewPacking',noticeId:n.id,version:3,decision:'confirm',reason:'TEST-ONLY 实发十件核对'});
  const created=await post(f.users.supply,'createTransportBatch',{noticeId:n.id,noticeVersion:4,batchNo:'TEST-E2E',carrierName:'承运商'});assert.equal(created.status,200,JSON.stringify(created.body));
  const leg=()=>f.sqlite.prepare('SELECT * FROM transport_legs').get();
  for(let i=0;i<5;i++){
   const r=await post(i===0?f.users.supply:{id:'sea',role:'海运',name:'海运'},'advanceTransportLeg',{legId:leg().id,version:leg().version,evidenceRef:`TEST-E2E-${i}`,note:'隔离环境运输凭证',etd:today(),eta:today(),ata:today(),portName:'TEST-PORT'});assert.equal(r.status,200,JSON.stringify(r.body));
  }
  const item=f.sqlite.prepare('SELECT * FROM transport_leg_items').get();
  const received=await post(f.users.supply,'receiveTransportLeg',{legId:leg().id,receiptNo:'TEST-RCV-E2E',proofRef:'TEST-RECEIVED',items:[{id:item.id,receivedQty:10,quarantineQty:0}]});assert.equal(received.status,200,JSON.stringify(received.body));assert.equal(stock(),initial);
  for(const qty of [4,6]){const r=await post(f.users.indonesia,'confirmTransportShelf',{legItemId:item.id,shelvedQty:qty,listingRef:'TEST-LISTING',note:'隔离环境确认上架'});assert.equal(r.status,200,JSON.stringify(r.body));}
  assert.equal(leg().stage,'on_shelf');assert.equal(stock(),initial+10);
  assert.notEqual((await post(f.users.indonesia,'confirmTransportShelf',{legItemId:item.id,shelvedQty:1,listingRef:'TEST-LISTING',note:'重复上架必须拒绝'})).status,200);assert.equal(stock(),initial+10);
  const date=localDay(new Date(),'印尼'),sale={site:'印尼',channel:'TikTok',businessDate:date,sourceBatchRef:'TEST-E2E-SALES',importKey:'TEST-E2E-IMPORT',reportKind:'complete',fullDayConfirmed:true,rows:[{sku:'BAG-A',qty:2,amount:100,currency:'CNY'}]};
  const imported=await(await svc.salesImport(f.users.indonesia,sale)).json();assert.equal(stock(),initial+8);
  assert.equal(f.sqlite.prepare('SELECT report_kind FROM sales_imports WHERE id=?').get(imported.importId).report_kind,'partial','当天报表不能提前视为完整');
  await assert.rejects(svc.salesImport(f.users.indonesia,{...sale,importKey:crypto.randomUUID(),sourceBatchRef:'RENAMED'}),/重叠|重复/);assert.equal(stock(),initial+8);
  for(const u of [f.users.supply,f.users.finance])f.sqlite.prepare('INSERT INTO cost_access VALUES(?,?,?,?)').run(u.id,1,1,u.role==='财务'?1:0);
  const rows=[{...ticketRows({businessKey:'TEST-E2E-COST',businessDate:date,effectiveAt:date,warehouse:'印尼仓',legId:leg().id,seaAmount:20})[0],qty:10,unitCost:25.5}];
  const cost=await importRows(f,rows);await review(f,cost.ids[0]);
  const source=f.sqlite.prepare('SELECT id FROM sales_records WHERE import_id=?').get(imported.importId);
  const settlement=orderPayload({businessKey:'TEST-E2E-SETTLEMENT',businessDate:date,revenue:90,platform:{amount:10,state:'actual',source:'TEST-已扣佣金'},advertising:{amount:0,state:'zero',source:'TEST-确认零广告'},warehouse:{state:'actual',source:'TEST-履约账单',perOrder:3,perParcel:0,perItem:1,parcels:1},lines:[{ticketKey:'TEST-E2E-COST',lineKey:'A',salesRecordId:source.id,qty:2}]});
  await mutateCost(f.db,f.users.admin,settlement);
  const ledger=await readCostProfit(f.db,f.users.admin);assert.equal(ledger.orders[0].contribution,3000,'100收入 - 55到仓 - 10佣金 - 5履约 = 30 CNY');assert.equal(ledger.uncovered.length,0);assert.equal(stock(),initial+8,'财务结算不得二次扣库存');
  await svc.correctSalesImport(f.users.admin,{...sale,importId:imported.importId,reason:'TEST-平台核对实际销售三件',rows:[{sku:'BAG-A',qty:3,amount:150,currency:'CNY'}]});assert.equal(stock(),initial+7);
  assert.equal((await readCostProfit(f.db,f.users.admin)).orders[0].contribution,null,'源销售修订必须使旧利润待核实');
  assert.equal(f.sqlite.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{f.sqlite.close();}
});
test('发货通知必须质检通过、属于供应链负责人、遵守站点和累计数量',async()=>{
 const f=await setup();try{await assert.rejects(issueDispatchNotice(f.db,f.factory,{}),e=>e.status===403);await f.issue(6);await assert.rejects(f.issue(5,'NOTICE-2'),/超过可发/);await f.issue(4,'NOTICE-2');assert.equal((await dispatchAvailability(f.db,f.order().id))[0].available,0);
 }finally{f.sqlite.close();}const g=await setup({complete:false});try{await assert.rejects(g.issue(),/质检/);}finally{g.sqlite.close();}
});
test('并发通知不会重复占用；取消未发通知释放数量并保留记录',async()=>{
 const f=await setup();try{const result=await race(f,()=>f.issue(7,'N-A'),()=>f.issue(7,'N-B'));assert.equal(result.filter(r=>r.ok).length,1);const n=f.sqlite.prepare('SELECT * FROM factory_dispatch_notices').get();await changeDispatch(f.db,f.users.supply,{noticeId:n.id,version:n.version,action:'cancelNotice',reason:'计划发货时间调整'});assert.equal((await dispatchAvailability(f.db,f.order().id))[0].available,10);assert.equal(f.notice(n.id).status,'cancelled');}finally{f.sqlite.close();}
});
test('工厂装箱超量、箱号冲突、缺签字、未来日期、其他工厂越权全部阻止',async()=>{
 const f=await setup();try{const n=await f.issue(),p=await f.pack(n.id);for(const [patch,pattern] of [[{rows:[{...p.rows[0],pcsPerCarton:11}]},/超过通知/],[{rows:[{...p.rows[0],pcsPerCarton:5},{...p.rows[0],pcsPerCarton:5}]},/箱号范围重复/],[{proofIds:[]},/签字/],[{shippedDate:'2099-01-01'},/发货日期/]])await assert.rejects(changeDispatch(f.db,f.factory,{...p,...patch}),pattern);
 await assert.rejects(changeDispatch(f.db,{...f.factory,id:'other'},p),e=>e.status===403);await assert.rejects(changeDispatch(f.db,f.users.supply,p),e=>e.status===403);
 await changeDispatch(f.db,f.factory,p);await assert.rejects(changeDispatch(f.db,f.factory,p),/已更新/);await assert.rejects(changeDispatch(f.db,f.users.supply,{action:'cancelNotice',noticeId:n.id,version:3,reason:'不能删除已发货记录'}),/不可直接取消/);
 await changeDispatch(f.db,f.users.supply,{action:'reviewPacking',noticeId:n.id,version:3,decision:'return',reason:'请补正检验签字资料'});await assert.rejects(changeDispatch(f.db,f.users.supply,{action:'cancelNotice',noticeId:n.id,version:4,reason:'不能删除退回单据'}),/不可直接取消/);
 await changeDispatch(f.db,f.factory,{...p,version:4});assert.equal(f.notice(n.id).status,'packing_submitted');
 }finally{f.sqlite.close();}
});
test('新版订单不可绕开发货通知直接创建新旧海运接口',async()=>{
 const f=await setup();try{await assert.rejects(packingTransportContext(f.db,f.users.supply,{items:[{productionOrderItemId:f.item().id}]}),/先下发发货通知/);await assert.rejects(svc.createShipmentBatch(f.users.supply,{productionOrderId:f.order().id,batchNo:'BYPASS',items:[{id:f.item().id,shippedQty:10}]}),/新版采购单/);}finally{f.sqlite.close();}
});
test('附件严格绑定工厂及通知、验证文件格式，备份维护期间禁止新单据写入',async()=>{
 const f=await setup();try{const n=await f.issue();await f.approve(n.id);await assert.rejects(uploadFactoryFile(f.db,f.bucket,f.users.supply,{noticeId:n.id,file:new File(['%PDF-1'], 'f.pdf',{type:'application/pdf'})}),e=>e.status===403);await assert.rejects(uploadFactoryFile(f.db,f.bucket,f.factory,{noticeId:n.id,file:new File(['<script>'], 'f.pdf',{type:'application/pdf'})}),/内容与格式/);const p=await f.pack(n.id);await assert.rejects(readFactoryFile(f.db,{...f.factory,id:'other'},p.proofIds[0]),e=>e.status===403);assert.ok(await readFactoryFile(f.db,f.users.admin,p.proofIds[0]));
 f.sqlite.prepare("INSERT INTO system_maintenance(id,mode,token_hash,actor_id,expires_at,updated_at) VALUES('global','backup','','admin','2099-01-01','2026-01-01') ON CONFLICT(id) DO UPDATE SET mode='backup',expires_at='2099-01-01'").run();await assert.rejects(changeDispatch(f.db,f.factory,p),/备份/);
 }finally{f.sqlite.close();}
});
test('采购草稿不把空价当零；数量和工厂随原需求校验；变更后必须重新确认',async()=>{
 const f=await setup({complete:false});try{const s=await purchasePreparation(f.db,'2026-09'),d=s.draft.documents;
 assert.throws(()=>normalizePurchaseDocuments(s.groups,d.map(x=>({...x,items:x.items.map(i=>({...i,purchasePrice:null}))})),{strict:true}),/采购价/);
 assert.throws(()=>normalizePurchaseDocuments(s.groups,d.map(x=>({...x,termsReviewed:false})),{strict:true}),/逐单确认/);
 assert.throws(()=>normalizePurchaseDocuments(s.groups,d.map(x=>({...x,key:'other'})),{strict:true}),/分组/);
 }finally{f.sqlite.close();}
});

test('采购已批准内容不可改写；追加计划需重新填写并审批采购单；指派交接同步通知',async()=>{
 const {managePlan}=await import('../lib/plan-changes.mjs'),f=await setup();try{
 const po=f.sqlite.prepare('SELECT * FROM series_purchase_orders').get();assert.throws(()=>f.sqlite.prepare("UPDATE series_purchase_orders SET document_json='{}' WHERE id=?").run(po.id),/immutable/);
 const base=f.sqlite.prepare('SELECT * FROM approval_requests').get(),rows=[{sku:'BAG-A',name:'测试包',site:'印尼',channel:'TikTok',qty:15}],ctx={buildSeriesOrders:svc.buildSeriesOrders},input={approvalId:base.id,version:base.version,reason:'追加五件销售需求',rows};
 const prepared=await managePlan(f.db,f.users.supply,{...input,action:'planChangePrepare'},ctx);assert.equal(prepared.groups[0].items[0].total,5);
 await assert.rejects(managePlan(f.db,f.users.supply,{...input,action:'planChangeSubmit'},ctx),/采购单数量/);
 const original=JSON.parse(po.document_json),purchaseDocuments=prepared.groups.map(g=>({...original,...g,number:'ADDITIONAL-PO',items:g.items.map(i=>({...original.items[0],...i}))}));
 const c=await managePlan(f.db,f.users.supply,{...input,action:'planChangeSubmit',purchaseDocuments},ctx);await managePlan(f.db,f.users.admin,{action:'planChangeDecide',changeId:c.id,version:1,decision:'approve',supplyUserId:f.users.supply.id,reason:'确认追加采购价格和条款'},ctx);
 const added=f.sqlite.prepare('SELECT * FROM series_purchase_orders WHERE id<>?').get(po.id);assert.equal(added.workflow_version,1);assert.equal(added.total_qty,5);assert.equal(JSON.parse(added.document_json).totalAmount,127.5);
 const n=await f.issue(5);await managePlan(f.db,f.users.admin,{action:'purchaseReassign',purchaseOrderId:po.id,updatedAt:po.updated_at,supplyUserId:f.users.supply2.id,reason:'负责人交接未完通知'},ctx);assert.equal(f.notice(n.id).supply_user_id,f.users.supply2.id);assert.equal(f.notice(n.id).version,2);
 const reassigned=await readFactoryDocuments(f.db,f.users.supply2);
 assert.equal(reassigned.orders.find(order=>order.id===po.id).supplyName,f.users.supply2.name);
 assert.equal(reassigned.orders.find(order=>order.id===added.id).supplyName,f.users.supply.name);
 assert.equal(reassigned.notices.find(notice=>notice.id===n.id).supply_user_id,f.users.supply2.id);
 }finally{f.sqlite.close();}
});
test('模板Excel保持数字、公式、单元格边框与打印宽度；文本不会被当公式',async()=>{
 const {writeFactoryWorkbook}=await import('../lib/factory-document-export.mjs'),f=await setup();try{
 const d=JSON.parse(f.sqlite.prepare('SELECT document_json FROM series_purchase_orders').get().document_json);d.items[0].name='=HYPERLINK("https://example.test")';
 const bytes=writeFactoryWorkbook(X,purchaseWorkbook(X,d)),b=X.read(bytes,{type:'array',cellStyles:true});assert.equal(b.Sheets['采购订单'].C8.t,'s');assert.equal(b.Sheets['采购订单'].C8.f,undefined);assert.equal(b.Sheets['采购订单'].I8.f,'ROUND(F8*G8,2)');assert.equal(b.Sheets['采购订单'].I8.v,255);
 const zip=X.CFB.read(bytes,{type:'array'}),decode=new TextDecoder();assert.match(decode.decode(X.CFB.find(zip,'/xl/styles.xml').content),/wrapText="1"/);assert.match(decode.decode(X.CFB.find(zip,'/xl/worksheets/sheet1.xml').content),/fitToWidth="1"/);
 }finally{f.sqlite.close();}
});
test('旧订单也可以使用通知流程；两个渠道分别占用，直建海运不能挤占通知份额',async()=>{
 const f=await setup({modern:false});try{
 f.sqlite.prepare('UPDATE series_purchase_order_items SET allocations_json=?').run(JSON.stringify([{site:'印尼',channel:'TikTok',qty:5},{site:'印尼',channel:'Shopee',qty:5}]));await f.issue(5);
 svc.setActor(f.users.supply);const response=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'createTransportBatch',batchNo:'SCOPE-CONFLICT',carrierName:'承运商',items:[{productionOrderItemId:f.item().id,shippedQty:5,allocations:[{site:'印尼',channel:'TikTok',warehouseId:'WH',qty:5}]}]})}));assert.equal(response.status,409);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM transport_batches').get().n,0);
 const n=f.sqlite.prepare('SELECT * FROM factory_dispatch_notices').get(),p=await f.pack(n.id,5);await changeDispatch(f.db,f.factory,p);assert.equal(f.notice(n.id).status,'packing_submitted');
 }finally{f.sqlite.close();}
});

test('发货待办扣除待审、已批准通知，全覆盖后撤下，驳回恢复可通知数量',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());
 const {workspaceTasks}=await import('../lib/workspace-tasks.mjs');
 const due=async(actor=f.users.supply)=>(await workspaceTasks(f.db,actor)).filter(task=>task.entity===f.order().id&&task.title.includes('提交发货通知'));
 const one=await f.issue(6);
 const [task]=await due();
 assert.match(task.title,/剩余可通知 4 件/);
 assert.match(task.detail,/已备妥 10 件 · 通知占用 6 件 · 已发 0 件/);
 assert.deepEqual(await due(f.users.admin),[task]);
 assert.equal((await dispatchAvailability(f.db,f.order().id))[0].available,4);
 await f.approve(one.id);
 assert.match((await due())[0].title,/剩余可通知 4 件/);
 const two=await f.issue(4,'NOTICE-2');
 assert.deepEqual(await due(),[]);
 assert.ok((await workspaceTasks(f.db,f.users.admin)).some(t=>t.entity===two.id&&t.title==='审核发货通知'));
 await changeDispatch(f.db,f.users.admin,{action:'reviewNotice',noticeId:two.id,version:1,decision:'reject',reason:'更改站点需求'});
 assert.match((await due())[0].title,/剩余可通知 4 件/);
});
test('发货通知先提交再独立审核：待审不可见、不可上传、驳回释放预占，批准只下发一次',async()=>{
 const f=await setup();try{
  const n=await f.issue(6);assert.equal(f.notice(n.id).approval_status,'pending');
  assert.equal((await readFactoryDocuments(f.db,f.factory)).notices.length,0);
  assert.equal((await dispatchAvailability(f.db,f.order().id))[0].available,4);
  await assert.rejects(uploadFactoryFile(f.db,f.bucket,f.factory,{noticeId:n.id,file:new File(['%PDF-1.7\n'], 'proof.pdf',{type:'application/pdf'})}),/提交装箱/);
  await assert.rejects(changeDispatch(f.db,f.factory,{action:'submitPacking',noticeId:n.id,version:1}),e=>e.status===403);
  await assert.rejects(changeDispatch(f.db,f.users.supply,{action:'reviewNotice',noticeId:n.id,version:1,decision:'approve',reason:'尝试自己审核'}),e=>e.status===403);
  await changeDispatch(f.db,f.users.admin,{action:'reviewNotice',noticeId:n.id,version:1,decision:'reject',reason:'站点发货需求有变化'});
  assert.equal((await dispatchAvailability(f.db,f.order().id))[0].available,10);
  await assert.rejects(f.approve(n.id),/已审批/);
  const next=await f.issue(10,'NOTICE-REVISED');await f.approve(next.id);
  assert.equal((await readFactoryDocuments(f.db,f.factory)).notices.length,1);
  assert.equal(f.notice(next.id).approval_by,f.users.admin.id);
  await assert.rejects(f.approve(next.id),/已审批/);
  const demand=JSON.parse(f.notice(next.id).demand_json);assert.equal(demand.rows[0].forecastReady,false);assert.equal(demand.rows[0].dailyDemand,null);
  const {workspaceTasks}=await import('../lib/workspace-tasks.mjs');
  assert.ok((await workspaceTasks(f.db,f.factory)).some(t=>t.entity===next.id&&t.title.includes('装箱')));
 }finally{f.sqlite.close();}
});

test('审批与取消并发只有一个生效；管理员代提也不能自批',async()=>{
 const f=await setup();try{
  const n=await f.issue(6);
  const tasks=await (await import('../lib/workspace-tasks.mjs')).workspaceTasks(f.db,f.users.admin);
  assert.ok(tasks.some(t=>t.entity===n.id&&t.title==='审核发货通知'));
  const result=await race(f,()=>f.approve(n.id),()=>changeDispatch(f.db,f.users.supply,{noticeId:n.id,version:1,action:'cancelNotice',reason:'发货安排重新调整'}));
  assert.equal(result.filter(r=>r.ok).length,1);
  const m=await issueDispatchNotice(f.db,f.users.admin,{productionOrderId:f.order().id,noticeNo:'ADMIN-DRAFT',warehouseId:'WH',shippingDate:today(),receiver:'收货人',phone:'123456',address:'测试集运仓',demandBasis:'管理员代提待另一管理员审核',items:[{itemId:f.item().id,qty:4}]});
  const ownTasks=await (await import('../lib/workspace-tasks.mjs')).workspaceTasks(f.db,f.users.admin);
  assert.deepEqual(ownTasks.filter(t=>t.entity===m.id).map(t=>t.title),['发货通知待其他管理员审核']);
  await assert.rejects(f.approve(m.id),e=>e.status===403);
  assert.equal((await readFactoryDocuments(f.db,f.factory)).notices.length,0);
 }finally{f.sqlite.close();}
});

test('成本自动关联备货及采购审核快照，工厂仅接收批准采购价，综合成本不冒充采购价',async()=>{
 const f=systemFixture();try{
  seedMonthly(f);f.sqlite.prepare('DELETE FROM approval_requests').run();
  const put=(id,site,version,purchase,total)=>f.sqlite.prepare("INSERT INTO product_cost_versions(id,sku,site,version,purchase,total,currency,basis,effective_date,source_json,import_id,reason,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,'CNY','landed','2026-01-01','{}','TEST-ONLY','测试成本','admin-1','管理员','2026-01-01')").run(id,'BAG-A',site,version,purchase,total);
  put('test-cost-id','印尼',1,200000,371234);
  for(const scope of REQUIRED_MONTHLY_SCOPES)await svc.monthlySubmit({...f.users.indonesia,...scope},{month:'2026-09',...scope,...(scope.site==='印尼'&&scope.channel==='TikTok'?{items:[{sku:'BAG-A',qty:10,cost:{total:1,purchase:1}}]}:{zeroDemand:true,zeroReason:'本月无需备货'})});
  const saved=JSON.parse(f.sqlite.prepare("SELECT items_json FROM monthly_submissions WHERE site='印尼' AND channel='TikTok'").get().items_json);
  assert.equal(saved[0].cost.total,37.1234);assert.equal(saved[0].cost.costId,'test-cost-id');
  let prep=await purchasePreparation(f.db,'2026-09');assert.equal(prep.groups[0].items[0].costReference.purchaseReference,20);
  await preparePurchase(f);put('test-cost-id2','印尼',2,null,380000);
  await assert.rejects(svc.submitPlan(f.users.supply,{month:'2026-09'}),/重新核对/);
  prep=await purchasePreparation(f.db,'2026-09');assert.equal(prep.groups[0].items[0].costReference.purchaseReference,null);
  await preparePurchase(f);await svc.submitPlan(f.users.supply,{month:'2026-09'});
  const approval=f.sqlite.prepare('SELECT * FROM approval_requests').get();
  assert.equal(JSON.parse(approval.payload_json).purchaseDocuments[0].items[0].costReference.references[0].version,2);
  await svc.decideApproval(f.users.admin,{approvalId:approval.id,version:1,decision:'approve',comment:'核对采购明细与成本'});
  const factory={id:'factory-1',name:'工厂甲',role:'工厂'},view=await readFactoryDocuments(f.db,factory);
  assert.equal(view.orders[0].document.items[0].purchasePrice,25.5);
  assert.ok(!JSON.stringify(view).includes('costReference'));
  svc.setActor(factory);const system=await(await svc.GET(new Request('http://localhost/api/system?module=fulfillment'))).json();assert.ok(!JSON.stringify(system).includes('costReference'));
  await assert.rejects(svc.decideApproval(f.users.admin,{approvalId:approval.id,version:1,decision:'approve',comment:'重复批准不能再生成'}),/已处理/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM series_purchase_orders').get().n,1);
 }finally{f.sqlite.close();}
});

test('按实际需求跨站分配：待审预占调出份额，审批保留原采购分配，装箱运输及预测沿用新份额',async()=>{
 const f=await setup();try{
  const stamp=new Date().toISOString();f.sqlite.prepare('INSERT INTO warehouses(id,site,channel,code,name,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run('WH-MY','马来西亚','Shopee','WH-MY','马来仓',stamp,stamp);
  const payload={productionOrderId:f.order().id,noticeNo:'MOVE-MY',warehouseId:'WH-MY',shippingDate:today(),receiver:'收货人',phone:'123456',address:'测试马来仓',demandBasis:'马来站实际订单增加，由印尼未发份额调整六件',items:[{itemId:f.item().id,qty:6,reallocation:[{site:'印尼',channel:'TikTok',qty:6}]}]};
  const n=await issueDispatchNotice(f.db,f.users.supply,payload);
  assert.equal((await dispatchAvailability(f.db,f.order().id))[0].allocations.find(a=>a.site==='印尼').qty,4);
  await assert.rejects(f.issue(5,'STEAL'),/超过可发/);
  await assert.rejects(f.approve(n.id),/确认本单站点调整/);
  await changeDispatch(f.db,f.users.admin,{noticeId:n.id,version:1,action:'reviewNotice',decision:'approve',reason:'确认按当前实际需求调整',reallocationConfirmed:true});
  assert.deepEqual(JSON.parse(f.sqlite.prepare('SELECT allocations_json FROM series_purchase_order_items').get().allocations_json),[{site:'印尼',channel:'TikTok',qty:10}]);
  const distribution=JSON.parse(f.item().dispatch_allocations_json);assert.equal(distribution.reduce((s,a)=>s+a.qty,0),10);assert.equal(distribution.find(a=>a.site==='马来西亚').qty,6);
  const {loadForecast}=await import('../lib/forecast.ts');let forecast=await loadForecast(f.db,f.users.admin);
  assert.equal(forecast.suggestions.find(r=>r.site==='马来西亚'&&r.channel==='Shopee'&&r.sku==='BAG-A').productionInProgress,6);
  await changeDispatch(f.db,f.factory,await f.pack(n.id,6));
  await changeDispatch(f.db,f.users.supply,{noticeId:n.id,version:3,action:'reviewPacking',decision:'confirm',reason:'核对新目的地及实际装箱'});
  svc.setActor(f.users.supply);const response=await svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'createTransportBatch',noticeId:n.id,noticeVersion:4,batchNo:'TR-REALLOCATE',carrierName:'承运商'})}));
  assert.equal(response.status,200,JSON.stringify(await response.clone().json()));assert.equal(f.sqlite.prepare('SELECT site FROM transport_legs').get().site,'马来西亚');
  const free=(await dispatchAvailability(f.db,f.order().id))[0];assert.equal(free.available,4);assert.equal(free.allocations.find(a=>a.site==='印尼').qty,4);
  forecast=await loadForecast(f.db,f.users.admin);assert.equal(forecast.suggestions.find(r=>r.site==='印尼'&&r.channel==='TikTok'&&r.sku==='BAG-A').productionInProgress,4,'实发马来六件后不应再次按比例稀释印尼剩余四件');
  await assert.rejects(issueDispatchNotice(f.db,f.users.supply,{...payload,noticeNo:'MOVE-AGAIN',items:[{itemId:f.item().id,qty:1,reallocation:[{site:'马来西亚',channel:'Shopee',qty:1}]}]}),/已被其他|不足|无效/);
  assert.equal(f.sqlite.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{f.sqlite.close();}
});

test('通知按SKU保留签发时的标准箱规，兼容旧通知，实际装箱以工厂填报为准',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());
 const sku=f.item().sku,spec={cartonQty:12,cartonLengthCm:58,cartonWidthCm:35,cartonHeightCm:39,dimensions:'28×13×8',netWeightKg:.4,grossWeightKg:.5};
 f.sqlite.prepare('INSERT INTO product_profiles VALUES (?,?,?,?,?,?,?,?)').run(sku,1,JSON.stringify({...spec,notes:'private-test'}),'{}','[]','staff','staff',today());
 const {id}=await f.issue(5);await f.approve(id);
 const view=async(noticeId=id)=> (await readFactoryDocuments(f.db,f.factory)).notices.find(n=>n.id===noticeId);
 assert.deepEqual((await view()).items[0].packingReference,spec);
 f.sqlite.prepare('UPDATE product_profiles SET data_json=?,version=2 WHERE sku=?').run(JSON.stringify({...spec,cartonQty:8,notes:'private-test'}),sku);
 assert.deepEqual((await view()).items[0].packingReference,spec);
 assert.equal((await view()).items[0].profileVersion,1);
 f.sqlite.prepare("UPDATE sku_settings SET product_series='H001' WHERE sku=?").run(sku);
 const archive=await readStyleOperations(f.db,f.users.admin,{series:'H001'});
 assert.equal(archive.profiles.find(p=>p.sku===sku).version,2);
 assert.equal(archive.notices.find(n=>n.sku===sku).profileVersion,1);
 assert.equal(archive.production.length,1);
 const financialView=await readStyleOperations(f.db,f.users.finance,{series:'H001'});
 assert.deepEqual(financialView.notices,[]);assert.deepEqual(financialView.purchases,[]);
 assert.equal(financialView.production[0].planned,archive.production[0].planned);
 await changeDispatch(f.db,f.factory,await f.pack(id,3));
 assert.equal((await view()).packing.rows[0].pcsPerCarton,3);
 assert.equal((await view()).packing.rows[0].width,39);
 assert.ok(!JSON.stringify(await view()).includes('private-test'));
 // Seed a separate historical notice. The original issued document is immutable.
 const {items_json,...record}=f.notice(id);
 const legacyItems=JSON.parse(items_json);delete legacyItems[0].packingReference;
 const legacy={...record,id:'legacy-notice',notice_no:'LEGACY-NOTICE',packing_no:null,items_json:JSON.stringify(legacyItems)};
 const columns=Object.keys(legacy);
 f.sqlite.prepare('INSERT INTO factory_dispatch_notices('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')').run(...Object.values(legacy));
 const historical=await view(legacy.id);
 assert.deepEqual(historical.items[0].packingReference,{...spec,cartonQty:8});
 assert.equal(historical.packing.rows[0].pcsPerCarton,3);
});
