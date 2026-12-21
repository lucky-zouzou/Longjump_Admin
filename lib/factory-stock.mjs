import {financeMode} from './finance-scope.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {rows,parse,text,fail,dateValid,today} from './purchase-documents.mjs';
import {validateImportRows} from './tabular-import.mjs';
const id=p=>p+'_'+crypto.randomUUID(),stamp=()=>new Date().toISOString();
const roles=['管理员','供应链','工厂','财务','运营','运营主管'];
const integer=(v,label,min=0)=>{if(v===''||v==null||typeof v==='boolean'||!Number.isSafeInteger(Number(v))||Number(v)<min||Number(v)>1e9)fail(400,`${label}须为${min?'正':'非负'}整数`);return Number(v);};
const audit=(db,a,key,action,data,t)=>db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(id('audit'),action,'factory_stock',key,JSON.stringify(data),a.id,a.name,t);
const movement=(db,a,lot,qty,kind,ref,t)=>db.prepare('INSERT INTO factory_stock_movements VALUES(?,?,?,?,?,?,?)').bind(id('fsm'),lot,qty,kind,ref,a.id,t);
async function epoch(db,a){const financial=await db.prepare("SELECT version FROM finance_clock WHERE id='global'").first();const r=await db.prepare('SELECT version FROM factory_stock_epoch WHERE id=1').first();return [guardStatement(db,a,'factoryStockFinance',"EXISTS(SELECT 1 FROM finance_clock WHERE id='global' AND version=?)",[financial.version]),guardStatement(db,a,'factoryStock','EXISTS(SELECT 1 FROM factory_stock_epoch WHERE id=1 AND version=?)',[r.version]),db.prepare('UPDATE factory_stock_epoch SET version=version+1 WHERE id=1')];}
async function factoryFor(db,a,factoryId){const f=await db.prepare("SELECT * FROM business_partners WHERE id=? AND type='factory' AND active=1").bind(factoryId).first();if(!f||a.role==='工厂'&&f.assigned_user_id!==a.id)fail(403,'工厂不存在或不属于当前账号');return f;}
async function itemFor(db,a,itemId){const i=await db.prepare('SELECT i.*,o.factory_name,o.status production_status,o.qc_status,o.updated_at order_version,o.purchase_order_id,p.status purchase_status,p.assigned_supply_user_id,p.workflow_version,p.approval_id,p.order_ref,p.document_json,p.quantity_document_json FROM series_production_order_items i JOIN series_production_orders o ON o.id=i.production_order_id JOIN series_purchase_orders p ON p.id=o.purchase_order_id WHERE i.id=?').bind(itemId).first();if(!i)fail(404,'订单明细不存在');if(await db.prepare('SELECT id FROM historical_execution_closures WHERE order_id=?').bind(i.production_order_id).first())fail(409,'本单已线下历史结转，请从备货全链路核对历史占用');if(a.role==='供应链'&&i.assigned_supply_user_id!==a.id)fail(403,'请由本单供应链负责人分配');return i;}
export function stockProductionQty(i){return Math.max(0,Number(i.planned_qty)-Number(i.stock_qty||0));}
export function stockReadyQty(i,qc){return Math.min(Number(i.planned_qty),Number(i.stock_qty||0)+(qc==='passed'?Number(i.produced_qty):0));}
export async function previewFactoryStock(db,a,p){
 if(!['管理员','工厂','供应链'].includes(a.role))fail(403,'当前岗位不能导入工厂库存');
 const f=await factoryFor(db,a,p.factoryId);if(!['opening','receipt','count'].includes(p.mode))fail(400,'请选择首次建账、新增入库或盘点');
 let validated;try{validated=validateImportRows('factoryStock',p.rows);}catch(e){fail(400,e.message);}const errors=[...validated.errors],result=[],seen=new Set();
 for(const r of validated.rows){try{
  const s=await db.prepare('SELECT * FROM sku_settings WHERE sku=?').bind(r.sku).first();if(!s)fail(400,'SKU未匹配系统商品');
  if(s.factory_name&&s.factory_name!==f.name)fail(400,'SKU所属工厂与当前工厂不符');
  if(!dateValid(r.businessDate)||r.businessDate>today())fail(400,'盘点/入库日期无效或晚于今天');
  const owner=({工厂自有:'vendor',公司已采购:'company',待核实:'unknown',vendor:'vendor',company:'company',unknown:'unknown'})[r.owner];if(!owner)fail(400,'货权填写工厂自有、公司已采购或待核实');
  if(p.mode==='receipt'&&r.qty<1)fail(400,'新增入库数量须大于0');
  const k=r.sku+'|'+r.batchNo;if(seen.has(k))fail(400,'同一文件批次和SKU重复');seen.add(k);
  const old=await db.prepare('SELECT * FROM factory_stock_lots WHERE factory_id=? AND sku=? AND batch_no=?').bind(f.id,r.sku,r.batchNo).first();
  if(old?.origin_item_id)fail(400,'系统生产批次请从原生产单登记或核对，不能重复导入');
  if(p.mode==='opening'&&old)fail(400,'批次已建账，请使用盘点或新增入库');
  if(p.mode==='receipt'&&old)fail(400,'新增完工请使用新批次，避免未经质检混入原合格库存');
  if(p.mode==='count'&&!old)fail(400,'盘点批次不存在，请先建账');
  if(old&&old.owner!==owner)fail(400,'既有批次货权不可通过导入修改');
  if(old&&r.businessDate<old.counted_at)fail(400,'日期早于该批次最近库存核对日');
  if(p.mode==='count'&&r.qty<old.reserved_qty)fail(409,'实盘少于已锁定数量，请先核对订单并释放占用');
  if(!old&&await db.prepare('SELECT id FROM factory_stock_lots WHERE factory_id=? AND sku=? AND source_ref=?').bind(f.id,r.sku,r.sourceRef).first())fail(400,'同SKU来源单据已建账，请核对是否重复入库');
  if(await db.prepare("SELECT id FROM series_purchase_orders WHERE id=? OR order_ref=?").bind(r.sourceRef,r.sourceRef).first())fail(400,'该来源已有系统采购生产单，请关联原完工记录');
  const after=p.mode==='receipt'?Number(old?.qty||0)+r.qty:r.qty;
  result.push({...r,owner,lotId:old?.id||null,beforeQty:old?.qty||0,afterQty:after,delta:after-Number(old?.qty||0),lotVersion:old?.updated_at||null});
 }catch(e){errors.push({row:r._row,message:e.message});}}
 return {ok:!errors.length,errors,rows:result,factoryId:f.id,mode:p.mode};
}
async function validateAllocation(db,a,p){
 const i=await itemFor(db,a,p.itemId),lot=await db.prepare('SELECT l.*,f.name factory_name FROM factory_stock_lots l JOIN business_partners f ON f.id=l.factory_id WHERE l.id=? AND f.active=1').bind(p.lotId).first();
 const qty=integer(p.qty,'分配数量',1);
 if(await db.prepare("SELECT id FROM factory_dispatch_notices WHERE production_order_id=? AND status<>'cancelled' LIMIT 1").bind(i.production_order_id).first())fail(409,'订单已有发货通知，请先完成或取消后再调整供应来源');
 if(!i.approval_id||i.workflow_version!==1||i.purchase_status==='cancelled'||!['awaiting_factory','ready_from_stock'].includes(i.production_status))fail(409,'仅未开始生产的已批准订单可分配现货；已开工请先核对排产');
 if(!lot||lot.sku!==i.sku||lot.factory_name!==i.factory_name)fail(409,'现货批次、SKU或工厂不匹配');
 if(lot.owner==='unknown'||lot.quality!=='passed')fail(409,'货权或质检尚未确认');
 if(qty>lot.qty-lot.reserved_qty||qty>i.planned_qty-i.stock_qty-i.produced_qty)fail(409,'可用现货不足或超过本单未覆盖数量');
 if(p.lotVersion!==lot.updated_at)fail(409,'库存已变化，请刷新后核对');
 if(await db.prepare("SELECT id FROM purchase_quantity_changes WHERE purchase_order_id=? AND status='pending'").bind(i.purchase_order_id).first())fail(409,'采购数量正在变更，请先处理完成');
 if(lot.owner==='company'){
  const billed=await db.prepare("SELECT id FROM finance_documents WHERE kind='supplier_bill' AND json_extract(data_json,'$.purchaseOrderId')=? LIMIT 1").bind(i.purchase_order_id).first();
  if(billed)fail(409,'订单已有财务票据，请先由财务完成修订后再分配公司存货');
 }
 return {i,lot,qty};
}
export async function mutateFactoryStock(db,a,p){
 if(!roles.includes(a.role))fail(403,'无权访问工厂成品仓');if(a.role==='财务'&&await financeMode(db,a)==='scoped')fail(403,'工厂货权与批次成本由总部财务核对');await assertWritable(db);const t=stamp(),initialGuards=await epoch(db,a);
 if(p.action==='preview')return previewFactoryStock(db,a,p);
 if(p.action==='submitImport'){
  if(p.scopeConfirmed!==true)fail(400,'请确认仅导入未在系统生产订单中登记的独立现货');
  const v=await previewFactoryStock(db,a,p);if(!v.ok)return v;
  const reference=text(p.reference,120),reason=text(p.reason,1000);if(!reference||reason.length<4)fail(400,'请填写批次凭证编号与核对说明');
  const key=id('fsr'),data={...v,rows:p.rows,rowsResolved:v.rows,scopeConfirmed:true};
  await atomicBatch(db,[db.prepare('INSERT INTO factory_stock_requests(id,reference,kind,data_json,creator_id,reason,created_at) VALUES(?,?,?,?,?,?,?)').bind(key,reference,'import',JSON.stringify(data),a.id,reason,t),audit(db,a,key,'提交工厂库存导入',data,t)]);return {ok:true,id:key};
 }
 if(p.action==='allocate'||p.action==='release'){
  if(!['管理员','供应链'].includes(a.role))fail(403,'仅供应链可提出分配或释放申请');
  let data;
  if(p.action==='allocate'){const {i,lot,qty}=await validateAllocation(db,a,p);data={itemId:i.id,lotId:lot.id,lotVersion:lot.updated_at,qty,owner:lot.owner,orderRef:i.order_ref,sku:i.sku,factoryId:lot.factory_id};}
  else {const x=await db.prepare("SELECT * FROM factory_stock_allocations WHERE id=? AND kind='stock' AND status='active'").bind(p.allocationId).first();if(!x)fail(404,'现货分配不存在');const i=await itemFor(db,a,x.item_id);data={allocationId:x.id,orderRef:i.order_ref,sku:i.sku,qty:x.qty};}
  const reason=text(p.reason,1000);if(reason.length<4)fail(400,'请填写分配/释放原因');const key=id('fsr');
  await atomicBatch(db,[db.prepare('INSERT INTO factory_stock_requests(id,reference,kind,data_json,creator_id,reason,created_at) VALUES(?,?,?,?,?,?,?)').bind(key,key,p.action,JSON.stringify(data),a.id,reason,t),audit(db,a,key,'提交现货分配变更',data,t)]);return {ok:true,id:key};
 }
 if(p.action==='confirmOwnership'){
  if(!['管理员','财务'].includes(a.role))fail(403,'仅财务可核实存货货权');
  const lot=await db.prepare('SELECT * FROM factory_stock_lots WHERE id=?').bind(p.lotId).first();
  if(!lot||lot.updated_at!==p.version)fail(409,'批次已变化');
  if(lot.owner!=='unknown'||lot.reserved_qty||lot.origin_item_id)fail(409,'仅未分配的待核实批次可确认货权');
  if(!['vendor','company'].includes(p.owner)||text(p.evidence,1000).length<4)fail(400,'请选择货权并填写采购或工厂持有凭证依据');
  await atomicBatch(db,[...initialGuards,db.prepare('UPDATE factory_stock_lots SET owner=?,ownership_evidence=?,updated_at=? WHERE id=?').bind(p.owner,p.evidence,t,lot.id),audit(db,a,lot.id,'确认工厂库存货权',{from:lot.owner,to:p.owner,evidence:p.evidence},t)]);return {ok:true};
 }
 if(p.action==='valueLot'){
  if(!['管理员','财务'].includes(a.role))fail(403,'仅财务可核定批次成本');
  const lot=await db.prepare('SELECT * FROM factory_stock_lots WHERE id=?').bind(p.lotId).first();
  if(!lot||lot.updated_at!==p.version)fail(409,'批次已变化');
  const raw=String(p.unitCost??'');if(!/^\d+(\.\d{1,2})?$/.test(raw)||Number(raw)>1e8||!['CNY','USD','IDR','MYR','THB','VND','PHP'].includes(p.currency)||text(p.evidence,1000).length<4)fail(400,'请填写有效原币成本、币种和凭证依据');
  await atomicBatch(db,[...initialGuards,db.prepare('UPDATE factory_stock_lots SET unit_cost_minor=?,currency=?,cost_evidence=?,updated_at=? WHERE id=?').bind(Math.round(Number(raw)*100),p.currency,p.evidence,t,lot.id),audit(db,a,lot.id,'核定工厂批次成本',p,t)]);return {ok:true};
 }
 if(p.action==='inspect'){
  if(!['管理员','供应链'].includes(a.role))fail(403,'仅供应链或管理员可确认质检');const lot=await db.prepare('SELECT * FROM factory_stock_lots WHERE id=?').bind(p.lotId).first();
  if(!lot||lot.updated_at!==p.version)fail(409,'批次已变化');if(lot.origin_item_id)fail(409,'订单完工批次请从原生产单质检');
  if(lot.reserved_qty>0)fail(409,'批次已锁定，请先停止发货并申请释放后重新质检');
  if(!['passed','rejected'].includes(p.quality)||text(p.evidence,1000).length<4)fail(400,'请选择质检结果并填写依据');
  await atomicBatch(db,[...initialGuards,db.prepare('UPDATE factory_stock_lots SET quality=?,qc_evidence=?,updated_at=? WHERE id=?').bind(p.quality,p.evidence,t,lot.id),audit(db,a,lot.id,'工厂库存质检',p,t)]);return {ok:true};
 }
 if(p.action==='adoptProduction'){
  if(!['管理员','供应链'].includes(a.role))fail(403,'仅供应链可核对历史完工库存');const i=await itemFor(db,a,p.itemId);if(!['completed','completed_with_variance'].includes(i.production_status))fail(409,'该订单尚未完工');
  const statements=await productionStockStatements(db,a,i.production_order_id,t);if(!statements.length)fail(409,'该生产订单已经关联成品仓');await atomicBatch(db,[...statements,audit(db,a,i.production_order_id,'核对历史完工库存',{},t)]);return {ok:true};
 }
 if(p.action!=='review')fail(400,'不支持的操作');
 const request=await db.prepare("SELECT * FROM factory_stock_requests WHERE id=? AND status='pending'").bind(p.id).first();if(!request)fail(409,'申请已处理');if(request.creator_id===a.id)fail(403,'申请须由另一位授权人员复核');
 if(!['approve','reject'].includes(p.decision)||text(p.reason,1000).length<4)fail(400,'请选择处理结果并填写依据');
 const data=parse(request.data_json,{}),statements=initialGuards;
 const companyImport=request.kind==='import'&&data.rows.some(r=>['company','公司已采购'].includes(r.owner));
 if(request.kind==='import'?!((companyImport?['管理员','财务']:['管理员','供应链']).includes(a.role)):a.role!=='管理员')fail(403,companyImport?'公司货权须由财务或管理员复核':'当前岗位没有本申请审批权限');
 if(p.decision==='approve'){
  if(request.kind==='import'){
   const v=await previewFactoryStock(db,{...a,role:'供应链'},data);if(!v.ok)fail(409,v.errors.map(e=>`第${e.row}行：${e.message}`).join('；'));
   for(const r of v.rows){
    // Approval must match the counted baseline shown when the import was submitted.
    const baseline=data.rowsResolved?.find(x=>x.sku===r.sku&&x.batchNo===r.batchNo);
    if(baseline&&(baseline.beforeQty!==r.beforeQty||baseline.lotVersion!==r.lotVersion))fail(409,'库存基数已变化，请重新提交盘点');
    const lotId=r.lotId||id('fsl');
    if(r.lotId)statements.push(db.prepare('UPDATE factory_stock_lots SET qty=?,counted_at=?,evidence=?,updated_at=? WHERE id=?').bind(r.afterQty,r.businessDate,r.evidence,t,lotId));
    else statements.push(db.prepare('INSERT INTO factory_stock_lots(id,factory_id,sku,batch_no,owner,qty,carton_qty,source_ref,evidence,counted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(lotId,v.factoryId,r.sku,r.batchNo,r.owner,r.afterQty,r.cartonQty||null,r.sourceRef,r.evidence,r.businessDate,t,t));
    statements.push(movement(db,a,lotId,r.delta,data.mode,request.reference,t));
   }
  }else if(request.kind==='allocate'){
   const {i,lot,qty}=await validateAllocation(db,a,data);
   statements.push(guardStatement(db,a,'stockOrderVersion','EXISTS(SELECT 1 FROM series_production_orders WHERE id=? AND updated_at=?)',[i.production_order_id,i.order_version]),
    db.prepare('INSERT INTO factory_stock_allocations(id,lot_id,item_id,kind,qty,request_id,created_at) VALUES(?,?,?,\'stock\',?,?,?)').bind(id('fsa'),lot.id,i.id,qty,request.id,t),
    db.prepare('UPDATE factory_stock_lots SET reserved_qty=reserved_qty+?,updated_at=? WHERE id=?').bind(qty,t,lot.id),
    db.prepare('UPDATE series_production_order_items SET stock_qty=stock_qty+?,company_stock_qty=company_stock_qty+?,updated_at=? WHERE id=?').bind(qty,lot.owner==='company'?qty:0,t,i.id),
    db.prepare("UPDATE series_production_orders SET status=CASE WHEN NOT EXISTS(SELECT 1 FROM series_production_order_items WHERE production_order_id=? AND planned_qty>stock_qty) THEN 'ready_from_stock' ELSE 'awaiting_factory' END,updated_at=? WHERE id=?").bind(i.production_order_id,t,i.production_order_id));
  }else {
   const x=await db.prepare("SELECT a.*,l.owner,l.origin_item_id FROM factory_stock_allocations a JOIN factory_stock_lots l ON l.id=a.lot_id WHERE a.id=? AND a.status='active'").bind(data.allocationId).first();if(!x||x.shipped_qty)fail(409,'分配已出库或已释放');
   const i=await itemFor(db,a,x.item_id);if(!['awaiting_factory','ready_from_stock'].includes(i.production_status))fail(409,'工厂已开始生产，不能改变本单排产基数');
   if(await db.prepare("SELECT n.id FROM factory_dispatch_notices n,json_each(n.items_json) j WHERE n.status<>'cancelled' AND json_extract(j.value,'$.itemId')=?").bind(i.id).first())fail(409,'请先取消关联发货通知');
   if(await db.prepare("SELECT id FROM finance_documents WHERE kind='supplier_bill' AND json_extract(data_json,'$.purchaseOrderId')=? LIMIT 1").bind(i.purchase_order_id).first())fail(409,'已有采购票据，请先完成财务修订');
   statements.push(guardStatement(db,a,'stockReleaseOrderVersion','EXISTS(SELECT 1 FROM series_production_orders WHERE id=? AND updated_at=?)',[i.production_order_id,i.order_version]),db.prepare("UPDATE factory_stock_allocations SET status='released' WHERE id=?").bind(x.id),db.prepare('UPDATE factory_stock_lots SET reserved_qty=reserved_qty-?,updated_at=? WHERE id=?').bind(x.qty,t,x.lot_id),db.prepare('UPDATE series_production_order_items SET stock_qty=stock_qty-?,company_stock_qty=company_stock_qty-?,updated_at=? WHERE id=?').bind(x.qty,x.owner==='company'?x.qty:0,t,i.id),db.prepare("UPDATE series_production_orders SET status=CASE WHEN NOT EXISTS(SELECT 1 FROM series_production_order_items WHERE production_order_id=? AND planned_qty>stock_qty) THEN 'ready_from_stock' ELSE 'awaiting_factory' END,updated_at=? WHERE id=?").bind(i.production_order_id,t,i.production_order_id));
  }
 }
 statements.push(guardStatement(db,a,'stockRequestPending',"EXISTS(SELECT 1 FROM factory_stock_requests WHERE id=? AND status='pending')",[request.id]),db.prepare('UPDATE factory_stock_requests SET status=?,reviewer_id=?,review_reason=?,reviewed_at=? WHERE id=?').bind(p.decision==='approve'?'approved':'rejected',a.id,p.reason,t,request.id),audit(db,a,request.id,p.decision==='approve'?'批准工厂库存变更':'驳回工厂库存变更',{kind:request.kind,reason:p.reason,data},t));
 await atomicBatch(db,statements);return {ok:true};
}
// Called within the production completion transaction, not as a second stock import.
/** @param {any} db @param {any} a @param {string} orderId @param {string} t @param {Map<string,number>|null} completedItems @param {{quality:string,evidence:string}|null} qc */
export async function productionStockStatements(db,a,orderId,t,completedItems=null,qc=null){
 const initialGuards=await epoch(db,a);
 const order=await db.prepare('SELECT * FROM series_production_orders WHERE id=?').bind(orderId).first();
 const factory=await db.prepare("SELECT * FROM business_partners WHERE name=? AND type='factory' AND active=1").bind(order.factory_name).first();if(!factory)return [];
 const items=await rows(db,'SELECT * FROM series_production_order_items WHERE production_order_id=?',[orderId]),statements=[];
 for(const i of items){
  const old=await db.prepare('SELECT * FROM factory_stock_lots WHERE origin_item_id=?').bind(i.id).first();
  if(old){
   if(completedItems){const delta=completedItems.get(i.id)-i.produced_qty;const allocated=await db.prepare("SELECT COALESCE(SUM(qty),0) qty FROM factory_stock_allocations WHERE lot_id=? AND status='active'").bind(old.id).first();const reserve=Math.max(0,Math.min(completedItems.get(i.id),stockProductionQty(i))-allocated.qty);
    if(delta<0||reserve>old.qty-old.reserved_qty+delta)fail(409,'完工修订与工厂库存不一致');
    statements.push(db.prepare("UPDATE factory_stock_lots SET qty=qty+?,reserved_qty=reserved_qty+?,quality='pending',updated_at=? WHERE id=?").bind(delta,reserve,t,old.id));
    if(delta)statements.push(movement(db,a,old.id,delta,'production',orderId,t));
    if(reserve)statements.push(db.prepare("INSERT INTO factory_stock_allocations(id,lot_id,item_id,kind,qty,created_at) VALUES(?,?,?,'production',?,?)").bind(id('fsa'),old.id,i.id,reserve,t));
   }
   if(qc)statements.push(db.prepare('UPDATE factory_stock_lots SET quality=?,qc_evidence=?,updated_at=? WHERE id=?').bind(qc.quality,qc.evidence,t,old.id));continue;}
  const produced=completedItems?.get(i.id)??i.produced_qty;if(produced<=0)continue;
  const shipped=await db.prepare('SELECT COALESCE(SUM(qty),0) qty FROM (SELECT shipped_qty qty FROM transport_batch_items WHERE production_order_item_id=? UNION ALL SELECT shipped_qty FROM shipment_batch_items WHERE production_order_item_id=?)').bind(i.id,i.id).first();
  const notices=await rows(db,"SELECT n.packing_json FROM factory_dispatch_notices n WHERE n.production_order_id=? AND n.transport_batch_id IS NULL AND json_extract(n.packing_json,'$.submittedAt') IS NOT NULL",[orderId]);
  const packing=notices.reduce((s,n)=>s+(parse(n.packing_json,{}).rows||[]).filter(r=>r.itemId===i.id).reduce((v,r)=>v+Number(r.qty),0),0);
  // Imported stock is dispatched first; legacy completed production has no stock coverage.
  const consumed=Math.max(0,shipped.qty+packing-Number(i.stock_qty||0)),qty=Math.max(0,produced-consumed);if(!qty)continue;
  const reserved=Math.max(0,Math.min(qty,stockProductionQty(i)-consumed)),lotId=id('fsl');
  statements.push(db.prepare('INSERT INTO factory_stock_lots(id,factory_id,sku,batch_no,owner,quality,qty,reserved_qty,origin_item_id,source_ref,evidence,qc_evidence,counted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(lotId,factory.id,i.sku,'MO-'+i.id,'vendor',qc?.quality||(order.qc_status==='passed'?'passed':'pending'),qty,reserved,i.id,order.purchase_order_id,'关联原订单完工记录',qc?.evidence||order.qc_evidence||'',today(),t,t),movement(db,a,lotId,qty,'production',orderId,t));
  if(reserved)statements.push(db.prepare("INSERT INTO factory_stock_allocations(id,lot_id,item_id,kind,qty,created_at) VALUES(?,?,?,'production',?,?)").bind(id('fsa'),lotId,i.id,reserved,t));
 }
 return statements.length?[...initialGuards,...statements]:[];
}
// A quantity amendment can claim the original order's completed surplus only while it is still free.
export async function stockQuantityAmendmentStatements(db,a,items,t){
 const guards=await epoch(db,a),statements=[];
 for(const i of items){
  const lot=await db.prepare('SELECT * FROM factory_stock_lots WHERE origin_item_id=?').bind(i.itemId).first();if(!lot)continue;
  const item=await db.prepare('SELECT * FROM series_production_order_items WHERE id=?').bind(i.itemId).first();
  const reserved=await db.prepare("SELECT COALESCE(SUM(qty),0) qty FROM factory_stock_allocations WHERE item_id=? AND lot_id=? AND kind='production' AND status='active'").bind(i.itemId,lot.id).first();
  const extra=Math.max(0,Math.min(i.total-Number(item.stock_qty||0),item.produced_qty)-reserved.qty);
  if(extra>lot.qty-lot.reserved_qty)fail(409,'原单多产成品已分配其他订单，请先核对并释放占用');
  if(extra)statements.push(db.prepare('UPDATE factory_stock_lots SET reserved_qty=reserved_qty+?,updated_at=? WHERE id=?').bind(extra,t,lot.id),db.prepare("INSERT INTO factory_stock_allocations(id,lot_id,item_id,kind,qty,created_at) VALUES(?,?,?,'production',?,?)").bind(id('fsa'),lot.id,i.itemId,extra,t));
 }
 return statements.length?[...guards,...statements]:[];
}
// Physical departure is recorded once at the factory's signed packing submission.
export async function stockDepartureStatements(db,a,notice,packing,t){
 const initialGuards=await epoch(db,a);
 const existing=await rows(db,'SELECT d.*,x.item_id FROM factory_stock_dispatches d JOIN factory_stock_allocations x ON x.id=d.allocation_id WHERE d.notice_id=?',[notice.id]);
 const totals=new Map();for(const r of packing.rows)totals.set(r.itemId,(totals.get(r.itemId)||0)+Number(r.qty));
 if(existing.length){for(const [itemId,qty] of totals)if(existing.filter(x=>x.item_id===itemId).reduce((s,x)=>s+x.qty,0)!==qty)fail(409,'已经实际出库，装箱补正不能直接改数量，请先核对出库差异');return [];}
 return departureStatements(db,a,notice.id,totals,t,initialGuards,false);
}
// An offline approval has its own immutable proof and no factory notice to impersonate.
export async function offlineDepartureStatements(db,a,requestId,items,t){
 const totals=new Map(items.map(i=>[i.productionOrderItemId,i.shippedQty]));
 return departureStatements(db,a,requestId,totals,t,await epoch(db,a),true);
}
async function departureStatements(db,a,reference,totals,t,initialGuards,offline){
 const statements=[];
 const dispatchSql=offline?'INSERT INTO offline_stock_dispatches(request_id,allocation_id,qty,created_at) VALUES(?,?,?,?)':'INSERT INTO factory_stock_dispatches(notice_id,allocation_id,qty,created_at) VALUES(?,?,?,?)';
 for(const [itemId,qty] of totals){
  const allocations=await rows(db,"SELECT a.*,l.qty balance,l.reserved_qty,l.quality FROM factory_stock_allocations a JOIN factory_stock_lots l ON l.id=a.lot_id WHERE a.item_id=? AND a.status='active' ORDER BY CASE a.kind WHEN 'stock' THEN 0 ELSE 1 END,a.created_at,a.id",[itemId]);
  if(!allocations.length)continue;let left=qty;
  for(const x of allocations){const take=Math.min(left,x.qty-x.shipped_qty);if(!take)continue;if(x.quality!=='passed'||take>x.balance||take>x.reserved_qty)fail(409,'工厂成品数量或质检状态已变化');
   statements.push(db.prepare('UPDATE factory_stock_lots SET qty=qty-?,reserved_qty=reserved_qty-?,updated_at=? WHERE id=?').bind(take,take,t,x.lot_id),db.prepare('UPDATE factory_stock_allocations SET shipped_qty=shipped_qty+? WHERE id=?').bind(take,x.id),db.prepare(dispatchSql).bind(reference,x.id,take,t),movement(db,a,x.lot_id,-take,'departure',reference,t));left-=take;
  }
  if(left)fail(409,'工厂成品台账不足，请先核对原订单完工记录');
 }
 return statements.length?[...initialGuards,...statements]:[];
}
export async function readFactoryStock(db,a){
 if(!roles.includes(a.role))fail(403,'无权查看工厂成品仓');if(a.role==='财务'&&await financeMode(db,a)==='scoped')fail(403,'工厂成品中央账册仅供总部财务');
 const factories=await rows(db,"SELECT id,name,assigned_user_id FROM business_partners WHERE type='factory' AND active=1"),visible=factories.filter(f=>a.role!=='工厂'||f.assigned_user_id===a.id),ids=new Set(visible.map(f=>f.id));
 const allLots=await rows(db,'SELECT * FROM factory_stock_lots ORDER BY updated_at DESC'),allAllocations=await rows(db,"SELECT a.*,i.sku,i.production_order_id,p.order_ref,l.owner,(SELECT c.closed_at FROM historical_execution_closures c WHERE c.order_id=o.id) historicalClosedAt,o.month FROM factory_stock_allocations a JOIN series_production_order_items i ON i.id=a.item_id JOIN series_production_orders o ON o.id=i.production_order_id JOIN series_purchase_orders p ON p.id=o.purchase_order_id JOIN factory_stock_lots l ON l.id=a.lot_id ORDER BY a.created_at DESC");
 const raw=await rows(db,"SELECT i.*,o.status,o.qc_status,o.factory_name,o.promised_completion_date,p.order_ref,p.assigned_supply_user_id,pi.allocations_json FROM series_production_order_items i JOIN series_production_orders o ON o.id=i.production_order_id JOIN series_purchase_orders p ON p.id=o.purchase_order_id JOIN series_purchase_order_items pi ON pi.id=i.purchase_order_item_id WHERE o.status<>'cancelled' AND NOT EXISTS(SELECT 1 FROM historical_execution_closures c WHERE c.order_id=o.id) ORDER BY o.updated_at DESC");
 const operational=['运营','运营主管'].includes(a.role),cost=['管理员','财务'].includes(a.role);
 const orders=raw.filter(i=>a.role==='工厂'?visible.some(f=>f.name===i.factory_name):a.role==='供应链'?i.assigned_supply_user_id===a.id:a.role==='运营'?parse(i.allocations_json).some(s=>s.site===a.site&&s.channel===a.channel):true).map(i=>{const scope=a.role==='运营'?parse(i.dispatch_allocations_json||i.allocations_json).filter(s=>s.site===a.site&&s.channel===a.channel).reduce((n,s)=>n+s.qty,0):i.planned_qty,share=i.planned_qty?scope/i.planned_qty:0;return {...i,...(a.role==='运营'?{planned_qty:scope,produced_qty:Math.floor(i.produced_qty*share),stock_qty:Math.floor(i.stock_qty*share),company_stock_qty:undefined,allocations_json:undefined,dispatch_allocations_json:undefined}:{}),newProductionQty:Math.max(0,Math.ceil(stockProductionQty(i)*share)),newPurchaseQty:cost?i.planned_qty-i.company_stock_qty:undefined,adopted:allLots.some(l=>l.origin_item_id===i.id)};});
 const lots=allLots.filter(l=>ids.has(l.factory_id)).map(l=>({...l,unit_cost_minor:cost?l.unit_cost_minor:undefined,currency:cost?l.currency:undefined,cost_evidence:cost?l.cost_evidence:undefined,freeQty:l.quality==='passed'&&l.owner!=='unknown'?l.qty-l.reserved_qty:0}));
 const requests=operational?[]:(await rows(db,'SELECT r.*,u.name creator_name FROM factory_stock_requests r JOIN users u ON u.id=r.creator_id ORDER BY r.created_at DESC')).map(r=>({...r,data:parse(r.data_json,{}),data_json:undefined})).filter(r=>a.role!=='工厂'||r.creator_id===a.id);
 const known=new Set(lots.map(l=>l.id));const allocations=operational?[]:allAllocations.filter(x=>known.has(x.lot_id));
 return {actor:{id:a.id,role:a.role},factories:operational?[]:visible,lots:operational?[]:lots,orders,requests,allocations,movements:operational?[]:(await rows(db,'SELECT * FROM factory_stock_movements ORDER BY created_at DESC LIMIT 300')).filter(m=>known.has(m.lot_id)),summary:operational?null:{onHand:lots.reduce((s,l)=>s+l.qty,0),free:lots.reduce((s,l)=>s+l.freeQty,0),reserved:lots.reduce((s,l)=>s+l.reserved_qty,0),pending:lots.filter(l=>l.quality!=='passed'||l.owner==='unknown').reduce((s,l)=>s+l.qty,0)}};
}

export async function factoryStockFinance(db){
 const lots=await rows(db,"SELECT l.*,f.name factory_name FROM factory_stock_lots l JOIN business_partners f ON f.id=l.factory_id WHERE l.qty>0");
 const amounts={};for(const l of lots.filter(l=>l.owner==='company'&&l.unit_cost_minor!=null&&l.currency))amounts[l.currency]=(amounts[l.currency]||0)+l.qty*l.unit_cost_minor/100;
 return {asOf:stamp(),companyQty:lots.filter(l=>l.owner==='company').reduce((s,l)=>s+l.qty,0),vendorQty:lots.filter(l=>l.owner==='vendor').reduce((s,l)=>s+l.qty,0),unknownQty:lots.filter(l=>l.owner==='unknown').reduce((s,l)=>s+l.qty,0),pendingValue:lots.filter(l=>l.owner==='company'&&(l.unit_cost_minor==null||!l.currency)).length,amounts,lots};
}

export async function factoryStockTasks(db,a){
 if(!['管理员','供应链','财务','工厂'].includes(a.role))return [];
 const pending=await rows(db,"SELECT * FROM factory_stock_requests WHERE status='pending' ORDER BY created_at"),tasks=[];
 for(const r of pending){const d=parse(r.data_json,{}),company=r.kind==='import'&&d.rows.some(x=>['company','公司已采购'].includes(x.owner));
  const reviewer=r.creator_id!==a.id&&(r.kind==='import'?(company?['管理员','财务']:['管理员','供应链']).includes(a.role):a.role==='管理员');
  if(!reviewer&&r.creator_id!==a.id)continue;
  tasks.push({tab:'factory-stock',entity:r.id,taskKey:'factory-stock:'+r.id,title:reviewer?(r.kind==='import'?'复核工厂库存导入':'审批现货供应调整'):'跟进工厂库存审核',detail:r.kind==='import'?r.reference:[d.orderRef,d.sku,`${d.qty} 件`].filter(Boolean).join(' · '),level:'amber'});
 }
 return tasks;
}
