import {stockReadyQty,stockDepartureStatements} from './factory-stock.mjs';
import {factoryPurchaseDocument} from './replenishment-costs.mjs';
import {dispatchDemand,deliveryStep} from './dispatch-demand.mjs';
import {atomicBatch,guardStatement,assertWritable} from './atomic.mjs';
import {rows,parse,text,fail,dateValid,today} from './purchase-documents.mjs';
const id=p=>p+'_'+crypto.randomUUID();
const audit=(db,a,action,n,detail,stamp)=>db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(id('audit'),action,'factory_document',n,JSON.stringify(detail),a.id,a.name,stamp);
const allowed=a=>['管理员','供应链','工厂'].includes(a.role);
export function canReadNotice(a,n){return a.role==='管理员'||a.role==='供应链'||a.role==='工厂'&&n.factory_user_id===a.id&&n.approval_status==='approved';}
const supply=(a,n)=>{if(a.role!=='管理员'&&(a.role!=='供应链'||n&&n.supply_user_id!==a.id))fail(403,'请由该单供应链负责人处理');};
const factory=(a,n)=>{if(a.role!=='工厂'||a.id!==n.factory_user_id)fail(403,'仅对应工厂账号可提交发货装箱清单');};
const positive=(v,label,max=1e9)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<1||n>max)fail(400,`${label}须为有效正整数`);return n;};
function validateNoticeAllocation(source,destination,qty,raw=[],exact=false){
 if(qty>source.available)fail(409,`${source.sku}超过可发数量`);
 if(!Array.isArray(raw)||raw.length>10)fail(400,'站点调拨来源无效');
 const seen=new Set(),moves=raw.map(r=>{
  const site=text(r.site,20),channel=text(r.channel,20),key=site+'|'+channel,amount=positive(r.qty,'站点调整数量');
  const free=source.allocations.find(a=>a.site===site&&a.channel===channel);
  if(seen.has(key)||site===destination.site&&channel===destination.channel||!free||amount>free.qty)fail(409,`${source.sku}调出份额不足、重复或已被其他通知占用`);
  seen.add(key);return {site,channel,qty:amount};
 });
 const total=moves.reduce((s,a)=>s+a.qty,0),own=source.allocations.find(a=>a.site===destination.site&&a.channel===destination.channel)?.qty||0;
 if(total>qty||qty-total>own||exact&&total!==Math.max(0,qty-own))fail(409,`${source.sku}超过该站点渠道剩余需求，请填写超出部分的调出站点及数量`);
 return moves;
}
function eventStatement(db,actor,order,stage,stamp){
 const events=parse(order.evidence_json);events.push({stage,at:stamp,by:actor.name});
 return [guardStatement(db,actor,stage,'EXISTS(SELECT 1 FROM series_production_orders WHERE id=? AND updated_at=?)',[order.id,order.updated_at]),db.prepare('UPDATE series_production_orders SET evidence_json=?,updated_at=? WHERE id=?').bind(JSON.stringify(events),stamp,order.id)];
}
const packingFields = ['cartonQty', 'cartonLengthCm', 'cartonWidthCm', 'cartonHeightCm', 'dimensions', 'netWeightKg', 'grossWeightKg'];
function packingReference(json) {
 const profile = parse(json, {});
 return Object.fromEntries(packingFields.filter(key => profile[key] != null && profile[key] !== '').map(key => [key, profile[key]]));
}
export async function dispatchAvailability(db,orderId,excludeNoticeId=null){
 // Read the approved document once per production order, never from a pending
 // quantity-change request or from caller-provided packing references.
 const purchase=await db.prepare('SELECT COALESCE(p.quantity_document_json,p.document_json) document_json FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id WHERE o.id=?').bind(orderId).first();
 const purchaseItems=new Map((parse(purchase?.document_json,{}).items||[]).map(i=>[i.sku,i]));
 const list=await rows(db,'SELECT i.*,o.qc_status,p.allocations_json,profile.data_json profile_json,profile.version profile_version FROM series_production_order_items i JOIN series_production_orders o ON o.id=i.production_order_id JOIN series_purchase_order_items p ON p.id=i.purchase_order_item_id LEFT JOIN product_profiles profile ON profile.sku=i.sku WHERE i.production_order_id=?',[orderId]);
 const active=await rows(db,"SELECT * FROM factory_dispatch_notices WHERE production_order_id=? AND status IN ('issued','packing_submitted','confirmed') AND id<>?",[orderId,excludeNoticeId||'']);
 const shipped=await rows(db,'SELECT production_order_item_id itemId,shipped_qty qty,allocations_json FROM shipment_batch_items WHERE production_order_item_id IN (SELECT id FROM series_production_order_items WHERE production_order_id=?)',[orderId]);
 const transported=await rows(db,'SELECT bi.production_order_item_id itemId,l.site,l.channel,li.qty FROM transport_leg_items li JOIN transport_batch_items bi ON bi.id=li.batch_item_id JOIN transport_legs l ON l.id=li.leg_id WHERE bi.production_order_id=?',[orderId]);
 return list.map(i=>{
  const planned=parse(i.dispatch_allocations_json||i.allocations_json),scopes=planned.map(a=>({...a}));let used=0;
  const debit=(site,channel,qty)=>{used+=qty;const s=scopes.find(a=>a.site===site&&a.channel===channel);if(s)s.qty-=qty;};
  for(const n of active)for(const line of parse(n.items_json))if(line.itemId===i.id){const moves=n.approval_status==='pending'?line.reallocation||[]:[];debit(n.site,n.channel,Number(line.qty)-moves.reduce((s,a)=>s+a.qty,0));for(const a of moves)debit(a.site,a.channel,a.qty);}
  for(const s of shipped)if(s.itemId===i.id)for(const a of parse(s.allocations_json))debit(a.site,a.channel,Number(a.qty));
  for(const s of transported)if(s.itemId===i.id)debit(s.site,s.channel,Number(s.qty));
  const reference=packingReference(i.profile_json),cartonQty=purchaseItems.get(i.sku)?.cartonQty;
  if(cartonQty!=null&&cartonQty!==''&&typeof cartonQty!=='boolean'&&Number.isSafeInteger(Number(cartonQty))&&Number(cartonQty)>0){reference.cartonQty=Number(cartonQty);reference.cartonQtySource='purchase_order';}
  return {stockQty:i.stock_qty,companyStockQty:i.company_stock_qty,newProductionQty:Math.max(0,i.planned_qty-i.stock_qty),itemId:i.id,sku:i.sku,name:i.name,profileVersion:i.profile_version,packingReference:reference,plannedAllocations:planned,available:Math.max(0,stockReadyQty(i,i.qc_status)-used),allocations:scopes.map(a=>({...a,qty:Math.max(0,a.qty)}))};
 });
}
export async function readFactoryDocuments(db,actor){
 if(!allowed(actor))fail(403,'当前岗位不能查看工厂单据');
 const orders=await rows(db,`SELECT p.*,o.id productionId,o.assigned_user_id,o.qc_status,o.status productionStatus,
   o.promised_completion_date,c.closed_at historicalClosedAt,
   NULLIF(trim(s.name),'') supplyName,NULLIF(trim(f.name),'') factoryOperatorName
   FROM series_purchase_orders p JOIN series_production_orders o ON o.purchase_order_id=p.id
   LEFT JOIN historical_execution_closures c ON c.order_id=o.id
   LEFT JOIN users s ON s.id=p.assigned_supply_user_id AND s.role='供应链' AND s.active=1
   LEFT JOIN users f ON f.id=o.assigned_user_id AND f.role='工厂' AND f.active=1
   ${actor.role==='工厂'?'WHERE o.assigned_user_id=?':''} ORDER BY p.updated_at DESC`,actor.role==='工厂'?[actor.id]:[]);
 const notices=await rows(db,`SELECT n.*,(SELECT closed_at FROM historical_execution_closures WHERE order_id=n.production_order_id) historicalClosedAt,p.factory_name,p.series_name,p.order_ref,old.notice_no correction_notice_no,
   (SELECT child.id FROM factory_dispatch_notices child WHERE child.correction_of_id=n.id) correction_replacement_id,
   EXISTS(SELECT 1 FROM transport_legs l WHERE l.batch_id=n.transport_batch_id)
     AND NOT EXISTS(SELECT 1 FROM transport_legs l WHERE l.batch_id=n.transport_batch_id AND l.stage NOT IN ('on_shelf','voided')) transport_closed,
   EXISTS(SELECT 1 FROM transport_legs l WHERE l.batch_id=n.transport_batch_id AND l.stage='voided') transport_voided
   FROM factory_dispatch_notices n JOIN series_purchase_orders p ON p.id=n.purchase_order_id LEFT JOIN factory_dispatch_notices old ON old.id=n.correction_of_id ${actor.role==='工厂'?"WHERE n.factory_user_id=? AND n.approval_status='approved'":''} ORDER BY n.created_at DESC`,actor.role==='工厂'?[actor.id]:[]);
 const offline=await rows(db,`SELECT bi.production_order_id,
   MIN(l.stage IN ('on_shelf','voided')) transport_closed,MAX(l.stage='voided') transport_voided
   FROM offline_transport_requests r JOIN transport_batch_items bi ON bi.batch_id=r.batch_id
   JOIN transport_leg_items li ON li.batch_item_id=bi.id JOIN transport_legs l ON l.id=li.leg_id
   WHERE r.status='approved' GROUP BY bi.production_order_id`);
 const documents=[];
 for(const o of orders){
  const available=await dispatchAvailability(db,o.productionId),document=parse(o.quantity_document_json||o.document_json,{});
  for(const item of document.items||[]){const s=available.find(x=>x.sku===item.sku);if(s){item.stockQty=s.stockQty;item.companyStockQty=s.companyStockQty;item.newProductionQty=s.newProductionQty;item.newPurchaseQty=item.total-(s.companyStockQty||0);}}
  documents.push({id:o.id,historicalClosedAt:o.historicalClosedAt,productionId:o.productionId,seriesName:o.series_name,factoryName:o.factory_name,orderRef:o.order_ref,month:o.month,status:o.status,productionStatus:o.productionStatus,qcStatus:o.qc_status,workflowVersion:o.workflow_version,supplyUserId:o.assigned_supply_user_id,
   supplyName:actor.role==='工厂'?null:o.supplyName,factoryOperatorName:actor.role==='工厂'?null:o.factoryOperatorName,
   document:actor.role==='工厂'?factoryPurchaseDocument(document):document,available:o.historicalClosedAt?available.map(i=>({...i,available:0})):available,next:o.historicalClosedAt?{attention:false,label:'线下历史结转'}:deliveryStep(o,available,notices.filter(n=>n.production_order_id===o.productionId),today(),offline.filter(r=>r.production_order_id===o.productionId))});
 }
 const noticeItems = notices.map(n => parse(n.items_json));
 const legacySkus = [...new Set(noticeItems.flat().filter(i => !i.packingReference).map(i => i.sku))];
 const legacyProfiles = legacySkus.length ? await rows(db,'SELECT sku,data_json FROM product_profiles WHERE sku IN (SELECT value FROM json_each(?))',[JSON.stringify(legacySkus)]) : [];
 const legacyReferences = new Map(legacyProfiles.map(p => [p.sku,packingReference(p.data_json)]));
 const result=[];
 for(const [index,n] of notices.entries()){
  const files=await rows(db,'SELECT id,name,content_type,size,actor_name,created_at FROM factory_document_files WHERE notice_id=? ORDER BY created_at',[n.id]);
  const history=await rows(db,"SELECT action,actor_name,created_at,detail_json FROM audit_logs WHERE entity_type='factory_document' AND entity_id=? ORDER BY created_at",[n.id]);
  result.push({...Object.fromEntries(Object.entries(n).filter(([k])=>!k.endsWith('_json'))),demand:actor.role==='工厂'?undefined:parse(n.demand_json,{}),allocationReview:actor.role==='工厂'?undefined:parse(n.allocation_review_json,[]),items:noticeItems[index].map(i=>{
   const {reallocation,...item}=i;
   return {...item,packingReference:item.packingReference??legacyReferences.get(i.sku)??{},...(actor.role==='工厂'?{}:{reallocation})};
  }),packing:parse(n.packing_json,{}),files,history:history.map(h=>({action:h.action,actor:h.actor_name,at:h.created_at,reason:parse(h.detail_json,{}).reason||''}))});
 }
 return {orders:documents,notices:result,warehouses:actor.role==='工厂'?[]:await rows(db,'SELECT id,site,channel,name FROM warehouses WHERE active=1'),carriers:actor.role==='工厂'?[]:await rows(db,"SELECT name FROM business_partners WHERE type='carrier' AND active=1 AND assigned_user_id IS NOT NULL")};
}
async function validateCorrectionSource(db,n){
 const issued=n.status==='issued'&&n.approval_status==='approved'&&n.approval_at;
 const retry=n.status==='cancelled'&&n.correction_of_id&&n.correction_approval_at;
 if((!issued&&!retry)||parse(n.packing_json,{}).submittedAt||n.transport_batch_id)fail(409,'仅已批准或已取消待重送、且从未提交装箱的通知可补正重开');
 if(await db.prepare('SELECT id FROM factory_dispatch_notices WHERE correction_of_id=?').bind(n.id).first())fail(409,'该通知已被新通知替代，请从最新补正通知重新送审');
 let ancestor=n;const seen=new Set([n.id]);
 while(ancestor.correction_of_id){
  if(seen.has(ancestor.correction_of_id)||seen.size>1000)fail(409,'补正通知关联异常，请核对原审批记录');
  const prior=await db.prepare('SELECT * FROM factory_dispatch_notices WHERE id=?').bind(ancestor.correction_of_id).first();
  if(!prior||prior.status!=='cancelled'||parse(prior.packing_json,{}).submittedAt||prior.transport_batch_id||['production_order_id','purchase_order_id','factory_user_id','warehouse_id','site','channel'].some(k=>prior[k]!==ancestor[k])||ancestor.correction_approval_at!==(prior.correction_approval_at||prior.approval_at))fail(409,'补正通知关联异常，请核对原审批记录');
  seen.add(prior.id);ancestor=prior;
 }
 if(ancestor.approval_status!=='approved'||!Number.isFinite(Date.parse(ancestor.approval_at))||(n.correction_of_id&&n.correction_approval_at!==ancestor.approval_at))fail(409,'补正通知缺少可核实的原批准日期');
}
export async function readNoticeCorrection(db,actor,noticeId){
 supply(actor);
 const n=await db.prepare('SELECT * FROM factory_dispatch_notices WHERE id=?').bind(text(noticeId,120)).first();
 if(!n)fail(404,'发货通知不存在');supply(actor,n);await validateCorrectionSource(db,n);
 return {noticeId:n.id,version:n.version,available:await dispatchAvailability(db,n.production_order_id,n.id)};
}
export async function issueDispatchNotice(db,actor,p,correction=null){
 const prepared=await prepareDispatchNotice(db,actor,p,correction);
 await atomicBatch(db,prepared.statements);
 return {ok:true,id:prepared.id};
}
// Both manual entry and file imports use the same validations and approval flow.
// Batch context reserves quantities in memory; only the caller commits all statements.
export async function prepareDispatchNotice(db,actor,p,correction=null,batchContext=null){
 supply(actor);await assertWritable(db);
 const order=await db.prepare('SELECT o.*,p.assigned_supply_user_id,p.updated_at purchaseUpdatedAt,COALESCE(p.quantity_document_json,p.document_json) document_json FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id WHERE o.id=?').bind(text(p.productionOrderId,120)).first();
 if(!order)fail(409,'生产单不存在');if(order.qc_status!=='passed'&&!await db.prepare('SELECT id FROM series_production_order_items WHERE production_order_id=? AND stock_qty>0').bind(order.id).first())fail(409,'生产单尚未质检通过');if(!await db.prepare("SELECT id FROM users WHERE id=? AND role='工厂' AND active=1").bind(order.assigned_user_id).first())fail(409,'工厂账号未启用，请先核对负责人');supply(actor,{supply_user_id:order.assigned_supply_user_id});
 const warehouse=await db.prepare('SELECT * FROM warehouses WHERE id=? AND active=1').bind(text(p.warehouseId,120)).first();if(!warehouse)fail(400,'请选择启用中的目的仓');
 const noticeNo=text(p.noticeNo,100),shippingDate=text(p.shippingDate,10),receiver=text(p.receiver,120),phone=text(p.phone,80),address=text(p.address,600),instructions=text(p.instructions,2000);
 if(!noticeNo||!dateValid(shippingDate)||(!correction&&shippingDate<today())||!receiver||!phone||!address)fail(400,'请填写通知单号、计划发货日、收件人、电话及收货地址');
 if(await db.prepare('SELECT id FROM factory_dispatch_notices WHERE notice_no=?').bind(noticeNo).first())fail(409,'发货通知单号已存在');
 if(!Array.isArray(p.items)||!p.items.length||p.items.length>1000)fail(400,'请选择发货SKU');
 const availability=await dispatchAvailability(db,order.id,correction?.id),seen=new Set(),document=parse(order.document_json,{});
 for(const prior of batchContext?.reservations.get(order.id)||[])for(const line of prior.items){
  const source=availability.find(i=>i.itemId===line.itemId);if(!source)fail(409,'订单明细已变化，请重新匹配');
  source.available-=line.qty;
  const debit=(site,channel,qty)=>{const allocation=source.allocations.find(a=>a.site===site&&a.channel===channel);if(allocation)allocation.qty-=qty;};
  debit(prior.site,prior.channel,line.qty-line.reallocation.reduce((s,a)=>s+a.qty,0));
  for(const move of line.reallocation)debit(move.site,move.channel,move.qty);
 }
 const items=p.items.map(raw=>{
  const source=availability.find(i=>i.itemId===raw.itemId);if(!source||seen.has(source.itemId))fail(400,'发货SKU无效或重复');seen.add(source.itemId);
  const qty=positive(raw.qty,'发货数量'),allocation=source.allocations.find(a=>a.site===warehouse.site&&a.channel===warehouse.channel);
  const reallocation=validateNoticeAllocation(source,warehouse,qty,raw.reallocation,true);
  const detail=document.items?.find(i=>i.sku===source.sku)||{};
  return {itemId:source.itemId,sku:source.sku,name:source.name,qty,reallocation,profileVersion:source.profileVersion,packingReference:source.packingReference,color:text(raw.color||detail.color,100),specification:text(raw.specification||detail.specification,100),cartonSpec:text(raw.cartonSpec,100),cartons:raw.cartons===''||raw.cartons==null?null:positive(raw.cartons,'计划箱数',1000000),qrCode:text(raw.qrCode,200),remark:text(raw.remark)};
 });
 const demandBasis=text(p.demandBasis,1500);if(demandBasis.length<4)fail(400,'请说明本次发货数量依据；缺报时需核对实际订单和库存');
 const demand={basis:demandBasis,rows:await dispatchDemand(db,warehouse.site,warehouse.channel,items.map(i=>i.sku))};
 const noticeId=id('dispatch'),stamp=new Date().toISOString();
 const allNoticeVersion=JSON.stringify(await rows(db,'SELECT id,version FROM factory_dispatch_notices WHERE production_order_id=? ORDER BY id',[order.id]));
 const guardSql="COALESCE((SELECT json_group_array(json_object('id',id,'version',version)) FROM (SELECT id,version FROM factory_dispatch_notices WHERE production_order_id=? ORDER BY id)),'[]')=?";
 const firstInBatch=!batchContext?.reservations.has(order.id);
 const statements=[...(firstInBatch?[guardStatement(db,actor,'issueDispatchNotice',guardSql,[order.id,allNoticeVersion]),guardStatement(db,actor,'dispatchPurchaseOwner','EXISTS(SELECT 1 FROM series_purchase_orders WHERE id=? AND assigned_supply_user_id IS ? AND updated_at=?)',[order.purchase_order_id,order.assigned_supply_user_id,order.purchaseUpdatedAt])]:[]),
  guardStatement(db,actor,'dispatchDestination',"EXISTS(SELECT 1 FROM warehouses WHERE id=? AND active=1 AND site=? AND channel=? AND name=?) AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role='工厂')",[warehouse.id,warehouse.site,warehouse.channel,warehouse.name,order.assigned_user_id]),
  ...(correction?[guardStatement(db,actor,'correctDispatchNotice',"EXISTS(SELECT 1 FROM factory_dispatch_notices WHERE id=? AND version=? AND status=? AND approval_status=? AND json_extract(packing_json,'$.submittedAt') IS NULL AND transport_batch_id IS NULL) AND NOT EXISTS(SELECT 1 FROM factory_dispatch_notices WHERE correction_of_id=?)",[correction.id,correction.version,correction.status,correction.approval_status,correction.id]),db.prepare("UPDATE factory_dispatch_notices SET status='cancelled',version=version+1,updated_at=? WHERE id=?").bind(stamp,correction.id),audit(db,actor,'补正重开发货通知',correction.id,{reason:p.demandBasis,replacementNoticeId:noticeId,replacementNoticeNo:noticeNo,originalApprovalAt:correction.correction_approval_at||correction.approval_at,before:parse(correction.items_json),after:items},stamp)]:[]),
  ...(firstInBatch?eventStatement(db,actor,order,'dispatch_submitted',stamp):[]),
  db.prepare("INSERT INTO factory_dispatch_notices(id,notice_no,production_order_id,purchase_order_id,factory_user_id,supply_user_id,site,channel,warehouse_id,warehouse_name,shipping_date,receiver,receiver_phone,receiver_address,instructions,items_json,created_by,created_at,updated_at,approval_status,demand_json,correction_of_id,correction_approval_at,correction_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?)").bind(noticeId,noticeNo,order.id,order.purchase_order_id,order.assigned_user_id,order.assigned_supply_user_id,warehouse.site,warehouse.channel,warehouse.id,warehouse.name,shippingDate,receiver,phone,address,instructions,JSON.stringify(items),actor.id,stamp,stamp,JSON.stringify(demand),correction?.id||null,correction?(correction.correction_approval_at||correction.approval_at):null,correction?demandBasis:''),
  audit(db,actor,'提交发货通知待管理员审批',noticeId,{noticeNo,items,site:warehouse.site,channel:warehouse.channel,...(correction?{reason:demandBasis,originalNoticeId:correction.id,originalNoticeNo:correction.notice_no,originalApprovalAt:correction.correction_approval_at||correction.approval_at}:{})},stamp)];
 if(batchContext)batchContext.reservations.set(order.id,[...(batchContext.reservations.get(order.id)||[]),{site:warehouse.site,channel:warehouse.channel,items}]);
 return {id:noticeId,statements,signature:{orderId:order.id,orderUpdatedAt:order.updated_at,purchaseUpdatedAt:order.purchaseUpdatedAt,allNoticeVersion,warehouseId:warehouse.id,warehouseName:warehouse.name,site:warehouse.site,channel:warehouse.channel,factoryUserId:order.assigned_user_id,supplyUserId:order.assigned_supply_user_id,items,availability}};
}
export function normalizePacking(notice,p){
 const number=text(p.number,100),shippedDate=text(p.shippedDate,10),shipper=text(p.shipper,120),inspector=text(p.inspector,120),trackingNo=text(p.trackingNo,160),reason=text(p.reason,1000);
 const issuedDate=new Date(Date.parse(notice.correction_approval_at||notice.approval_at||notice.created_at)+8*3600000).toISOString().slice(0,10);
 if(!number||!dateValid(shippedDate)||shippedDate>today()||shippedDate<issuedDate||!shipper||!inspector||!trackingNo||p.shippedConfirmed!==true)fail(400,'请填写实际发货日期、装箱单号、物流凭证、发货及检验责任人，并确认已实际发货');
 if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>2000)fail(400,'请填写装箱明细');
 const requested=parse(notice.items_json),totalByItem=new Map(),usedBoxes=new Set();
 const lines=p.rows.map(r=>{
  const source=requested.find(i=>i.itemId===r.itemId);if(!source)fail(400,'装箱SKU不属于发货通知');
  const pcs=positive(r.pcsPerCarton,'单箱数量'),cartons=positive(r.cartons,'箱数',100000),start=positive(r.cartonStart,'起始箱号',1000000),qty=pcs*cartons;
  const dimensions=['length','width','height'].map(k=>{const v=Number(r[k]);if(!Number.isFinite(v)||v<0.01||v>1000)fail(400,'箱长宽高须为0—1000厘米之间的有效数字');return Math.round(v*100)/100;});
  for(let box=start;box<start+cartons;box++){if(usedBoxes.has(box))fail(400,'箱号范围重复，请分开登记每种SKU和尾箱');usedBoxes.add(box);}
  const total=(totalByItem.get(source.itemId)||0)+qty;if(total>source.qty)fail(409,`${source.sku}累计装箱数量超过通知单`);totalByItem.set(source.itemId,total);
  return {itemId:source.itemId,sku:source.sku,name:source.name,color:source.color,specification:source.specification,pcsPerCarton:pcs,cartons,qty,cartonStart:start,cartonEnd:start+cartons-1,length:dimensions[0],width:dimensions[1],height:dimensions[2],volumePerCarton:Math.round(dimensions.reduce((a,b)=>a*b,1))/1e6,remark:text(r.remark)};
 });
 const qty=lines.reduce((s,r)=>s+r.qty,0),requestedQty=requested.reduce((s,r)=>s+r.qty,0);
 if(qty<requestedQty&&reason.length<4)fail(400,'实际发货少于通知数量，请说明短发原因');
 const proofIds=[...new Set(Array.isArray(p.proofIds)?p.proofIds:[])];if(!proofIds.length||proofIds.length>10)fail(400,'请关联至少1份签字扫描件，最多10份');
 return {number,shippedDate,shipper,inspector,trackingNo,reason,rows:lines,proofIds,totalQty:qty,totalCartons:lines.reduce((s,r)=>s+r.cartons,0),totalVolume:Math.round(lines.reduce((s,r)=>s+r.volumePerCarton*r.cartons,0)*1e6)/1e6};
}
export async function changeDispatch(db,actor,p){
 await assertWritable(db);const n=await db.prepare('SELECT * FROM factory_dispatch_notices WHERE id=?').bind(text(p.noticeId,120)).first();
 if(!n||!canReadNotice(actor,n))fail(403,'无权处理该发货通知');if(Number(p.version)!==n.version)fail(409,'单据已更新，请刷新核对');
 if(p.action==='correctNotice'){
  supply(actor,n);
  await validateCorrectionSource(db,n);
  const reason=text(p.reason,1500),original=parse(n.items_json);
  if(reason.length<4)fail(400,'请填写至少4字的补正原因');
  if(!Array.isArray(p.items)||p.items.length!==original.length||new Set(p.items.map(i=>i.itemId)).size!==original.length||p.items.some(i=>!original.some(o=>o.itemId===i.itemId)))fail(400,'补正仅可调整原通知SKU数量，请逐项核对');
  const items=original.map(i=>({...i,qty:positive(p.items.find(r=>r.itemId===i.itemId).qty,'补正数量'),reallocation:[]}));
  if(n.status!=='cancelled'&&items.every((i,index)=>i.qty===original[index].qty))fail(400,'通知数量没有变化，无需补正重开');
  return issueDispatchNotice(db,actor,{productionOrderId:n.production_order_id,noticeNo:text(p.noticeNo,100),warehouseId:n.warehouse_id,shippingDate:n.shipping_date,receiver:n.receiver,phone:n.receiver_phone,address:n.receiver_address,instructions:n.instructions,demandBasis:reason,items},n);
 }
 const order=await db.prepare('SELECT * FROM series_production_orders WHERE id=?').bind(n.production_order_id).first();
 const allocationStatements=[],allocationReview=[];
 let status=n.status,packing=parse(n.packing_json,{}),packingNo=n.packing_no,event='',action='',reason=text(p.reason,1000);const stamp=new Date().toISOString();
 if(p.action==='submitPacking'){
  factory(actor,n);if(n.approval_status!=='approved'||n.status!=='issued')fail(409,'仅待工厂发货的通知可以提交装箱清单');
  packing=normalizePacking(n,p);packingNo=packing.number;
  if(await db.prepare('SELECT id FROM factory_dispatch_notices WHERE packing_no=? AND id<>?').bind(packingNo,n.id).first())fail(409,'装箱单号已使用');
  if(await db.prepare("SELECT 1 FROM offline_transport_requests WHERE packing_no=? AND status IN ('pending','approved')").bind(packingNo.normalize('NFKC').toUpperCase()).first())fail(409,'该装箱单已提交线下发货补录，请供应链在海运批次查看补录记录，不能重复出库');
  const files=await rows(db,'SELECT id,content_type FROM factory_document_files WHERE notice_id=?',[n.id]);
  if(packing.proofIds.some(id=>!files.some(f=>f.id===id)))fail(400,'签字附件不属于本通知单');
  if(!files.some(f=>packing.proofIds.includes(f.id)&&['application/pdf','image/jpeg','image/png','image/webp'].includes(f.content_type)))fail(400,'请上传并关联签字图片或PDF');
  packing.submittedBy=actor.name;packing.submittedAt=stamp;status='packing_submitted';action='工厂提交发货装箱清单';event='packing_submitted';
 }else if(p.action==='reviewNotice'){
  if(actor.role!=='管理员'||actor.id===n.created_by)fail(403,'发货通知须由非申请人的管理员审批');
  if(n.approval_status!=='pending'||n.status!=='issued')fail(409,'发货通知已审批或取消，请刷新');
  if(!['approve','reject'].includes(p.decision)||reason.length<4)fail(400,'请选择审核结果并填写至少4字审核意见');
  if(p.decision==='approve'){
   // Each line is checked against qualified production plus approved ready stock below.
   if(n.shipping_date<today()&&!n.correction_of_id)fail(409,'计划发货日已过期，请驳回后重新提交');
   if(!await db.prepare("SELECT id FROM warehouses WHERE id=? AND active=1").bind(n.warehouse_id).first())fail(409,'目的仓已停用');
   if(!await db.prepare("SELECT id FROM users WHERE id=? AND active=1 AND role='工厂'").bind(n.factory_user_id).first())fail(409,'工厂账号已停用');
   if(parse(n.items_json).some(i=>i.reallocation?.length)&&p.reallocationConfirmed!==true)fail(400,'请确认本单站点调整来源与数量');
   const available=await dispatchAvailability(db,order.id,n.id);
   for(const line of parse(n.items_json)){
    const source=available.find(i=>i.itemId===line.itemId);if(!source)fail(409,'生产明细已变化');
    const moves=validateNoticeAllocation(source,n,line.qty,line.reallocation);
    if(moves.length){
     const next=source.plannedAllocations.map(a=>({...a}));let dest=next.find(a=>a.site===n.site&&a.channel===n.channel);if(!dest){dest={site:n.site,channel:n.channel,qty:0};next.push(dest);}
     for(const move of moves){next.find(a=>a.site===move.site&&a.channel===move.channel).qty-=move.qty;dest.qty+=move.qty;}
     allocationReview.push({itemId:source.itemId,sku:source.sku,before:source.plannedAllocations,after:next});
     allocationStatements.push(db.prepare('UPDATE series_production_order_items SET dispatch_allocations_json=?,updated_at=? WHERE id=?').bind(JSON.stringify(next),stamp,source.itemId));
    }
   }
   action='管理员批准并下发工厂发货通知';event='dispatch_issued';
  }else{status='cancelled';action='管理员驳回发货通知';event='dispatch_rejected';}
 }else{
  supply(actor,n);if(reason.length<4)fail(400,'请填写至少4字的处理意见');
  if(p.action==='cancelNotice'){if(n.status!=='issued'||packing.submittedAt)fail(409,'已提交发货的通知不可直接取消');status='cancelled';action='取消发货通知';event='dispatch_cancelled';}
  else if(p.action==='reviewPacking'){
   if(n.approval_status!=='approved'||n.status!=='packing_submitted'||!['confirm','return'].includes(p.decision))fail(409,'请选择待复核装箱清单的处理结果');
   if(p.decision==='confirm'){status='confirmed';packing.reviewedBy=actor.name;packing.reviewedAt=stamp;packing.reviewNote=reason;action='复核装箱清单通过';event='packing_confirmed';}
   else{status='issued';packing={...packing,returnReason:reason};action='退回装箱清单补正';event='packing_returned';}
  }else fail(400,'不支持的单据操作');
 }
 await atomicBatch(db,[guardStatement(db,actor,p.action,'EXISTS(SELECT 1 FROM factory_dispatch_notices WHERE id=? AND version=? AND status=?)',[n.id,n.version,n.status]),...eventStatement(db,actor,order,event,stamp),
 ...allocationStatements,
 ...(p.action==='submitPacking'?await stockDepartureStatements(db,actor,n,packing,stamp):[]),
 ...(p.action==='reviewNotice'&&p.decision==='approve'?[guardStatement(db,actor,'dispatchRecipients',"EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role='工厂') AND EXISTS(SELECT 1 FROM warehouses WHERE id=? AND active=1)",[n.factory_user_id,n.warehouse_id])]:[]),
 ...(p.action==='reviewNotice'?[db.prepare('UPDATE factory_dispatch_notices SET approval_status=?,approval_by=?,approval_at=?,approval_reason=?,status=?,allocation_review_json=? WHERE id=?').bind(p.decision==='approve'?'approved':'rejected',actor.id,stamp,reason,status,JSON.stringify(allocationReview),n.id)]:[]),
 db.prepare('UPDATE factory_dispatch_notices SET status=?,packing_json=?,packing_no=?,version=version+1,updated_at=? WHERE id=?').bind(status,JSON.stringify(packing),packingNo,stamp,n.id),audit(db,actor,action,n.id,{reason,allocationReview,packing:packing.submittedAt?packing:undefined},stamp)]);
 return {ok:true,status};
}
export async function packingTransportContext(db,actor,p){
 if(!p.noticeId){
  for(const item of Array.isArray(p.items)?p.items:[]){const row=await db.prepare('SELECT p.workflow_version FROM series_production_order_items i JOIN series_production_orders o ON o.id=i.production_order_id JOIN series_purchase_orders p ON p.id=o.purchase_order_id WHERE i.id=?').bind(text(item.productionOrderItemId||item.id,120)).first();if(row?.workflow_version===1)fail(409,'新版采购订单请先下发发货通知、由工厂提交装箱清单，复核后从单据创建海运批次');}
  return null;
 }
 const n=await db.prepare('SELECT * FROM factory_dispatch_notices WHERE id=?').bind(text(p.noticeId,120)).first();if(!n)fail(404,'发货通知不存在');supply(actor,n);
 if(n.approval_status!=='approved'||n.status!=='confirmed'||Number(p.noticeVersion)!==n.version||n.transport_batch_id)fail(409,'装箱清单尚未复核、已转海运或版本已更新');
 const packing=parse(n.packing_json,{}),totals=new Map();for(const r of packing.rows||[])totals.set(r.itemId,(totals.get(r.itemId)||0)+r.qty);
 if(!totals.size)fail(409,'没有有效的装箱数据');
 const order=await db.prepare('SELECT * FROM series_production_orders WHERE id=?').bind(n.production_order_id).first();
 return {orderId:order.id,items:[...totals].map(([itemId,qty])=>({productionOrderItemId:itemId,shippedQty:qty,allocations:[{site:n.site,channel:n.channel,warehouseId:n.warehouse_id,qty}]})),statements:(batchId,stamp,recordEvent=true)=>[
 guardStatement(db,actor,'packingToTransport',"EXISTS(SELECT 1 FROM factory_dispatch_notices WHERE id=? AND version=? AND status='confirmed' AND transport_batch_id IS NULL)",[n.id,n.version]),
 db.prepare("UPDATE factory_dispatch_notices SET status='linked',transport_batch_id=?,version=version+1,updated_at=? WHERE id=?").bind(batchId,stamp,n.id),
 ...(recordEvent?eventStatement(db,actor,order,'transport_linked',stamp):[]),audit(db,actor,'装箱清单转海运批次',n.id,{batchId,packingNo:n.packing_no},stamp)]};
}

// Only server-resolved references from the validated import may enter here.
// Link each notice, but update each production order's evidence/version just once.
export async function mergedPackingTransportContext(db,actor,references){
 const contexts=[],seen=new Set(),items=new Map();
 for(const ref of references){
  if(!ref.noticeId||seen.has(ref.noticeId))fail(409,'装箱清单缺失或重复，请重新匹配');
  seen.add(ref.noticeId);
  const context=await packingTransportContext(db,actor,ref);
  contexts.push(context);
  for(const part of context.items){
   const item=items.get(part.productionOrderItemId)||{productionOrderItemId:part.productionOrderItemId,shippedQty:0,allocations:[]};
   item.shippedQty+=part.shippedQty;
   for(const destination of part.allocations){
    const current=item.allocations.find(d=>d.warehouseId===destination.warehouseId&&d.site===destination.site&&d.channel===destination.channel);
    if(current)current.qty+=destination.qty;
    else item.allocations.push({...destination});
   }
   items.set(part.productionOrderItemId,item);
  }
 }
 return {items:[...items.values()],statements(batchId,stamp){
  const orders=new Set();
  return contexts.flatMap(context=>{
   const first=!orders.has(context.orderId);
   orders.add(context.orderId);
   return context.statements(batchId,stamp,first);
  });
 }};
}
