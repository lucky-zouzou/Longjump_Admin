import {assertRefundDate,refundClaim,refundWarnings,duplicateRefund} from './wholesale-refund.mjs';
import { activeWholesaleIdentitySql, blankWholesalePhone } from './wholesale-customer-identity.mjs';
import {reserveOffsite,registerOffsite,transferShipment,receiveOffsite,attachOffsite} from './wholesale-offsite.mjs';
import {returnProofConflict,returnProofKey,returnProofLine,invalidProofLine,invalidProofRef} from './wholesale-return-proof.mjs';
import {outboundDirectoryD1} from './qianyi-warehouse-map.mjs';
import {shipmentReference} from './outbound-shipment.mjs';
import {guardWholesaleStock,addTransferLimits} from './wholesale-stock.mjs';
import {currentInventory} from './qianyi-inventory-view.mjs';
import {executionActor,isDispatchCoordinator} from './execution-access.mjs';
import {storeInsert,distributorCredential} from './distributor-accounts.mjs';
import {offlineSalesSql} from './sales-window.mjs';
import {financeMode} from "./finance-scope.mjs";
import {wholesalePricingQueue,canManagePrices,managePrice,managePriceRequest,readPriceRequests,readCatalog,latestPrices,publicPrice,pendingOrderPrices,stockForSku,priceSnapshot,CatalogError} from './wholesale-catalog.mjs';
import { customerReceiptSummary } from "./wholesale-receipts.mjs";
import { SALE_TYPES, consignmentSold } from "./wholesale-types.mjs";
import { manageWholesale, MANAGEMENT_ACTIONS } from "./wholesale-management.mjs";
import { assertWritable,guardStatement } from "./atomic.mjs";
import { hasPermission } from "./permissions.mjs";
import { mainImageIdForSkuSql } from "./product-images.mjs";
import { monthlyReconciliation, orderFinancials } from "./wholesale-finance.mjs";
import { uniqueBusinessNumber } from "./distribution-identifiers.mjs";
import { isModernOrder, wholesaleScope, normalizeSettlement, reviewedTerms, workflowRow, autoReleaseStatements, WORKFLOW_ACTIONS, handleWholesaleWorkflow, validateModernDispatch, currentReleaseGuard, releaseEligibility, attachWholesaleWorkflows } from "./wholesale-workflow.mjs";
import { resubmitWholesaleOrder } from "./wholesale-order-revision.mjs";
import { revisePendingWholesaleOrder } from "./wholesale-order-revision.mjs";

export class WholesaleError extends Error {
  constructor(status, message) { super(message); this.status=status; }
}
const fail=(status,message)=>{throw new WholesaleError(status,message);};
const text=(value,max=240)=>String(value??"").trim().slice(0,max);
const json=(value,fallback=[])=>{try{return JSON.parse(value);}catch{return fallback;}};
const uid=(prefix)=>`${prefix}_${crypto.randomUUID()}`;
const stamp=()=>new Date().toISOString();
export const indonesiaDate=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
const positive=(value,label)=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<=0||n>1000000000000)fail(400,`${label}必须是有效的正整数`);return n;};
const date=(value)=>{const d=text(value,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||Number.isNaN(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d||d>indonesiaDate())fail(400,"业务日期无效或晚于印尼今天");return d;};
const stmt=(db,sql,args=[])=>db.prepare(sql).bind(...args);
const rows=async(db,sql,args=[]) => (await stmt(db,sql,args).all()).results??[];
const first=(db,sql,args=[])=>stmt(db,sql,args).first();
export const canWholesale=(actor)=>(isDispatchCoordinator(actor)||hasPermission(actor.role,"wholesale.read"))&&(actor.role!=="运营"||actor.site==="印尼");
function permission(actor,key){if(!canWholesale(actor)||!hasPermission(actor.role,key)&&!(isDispatchCoordinator(actor)&&["wholesale.ship","wholesale.read"].includes(key)))fail(403,"当前岗位或站点无权处理印尼线下批发业务");}
export function canReadWholesaleOrder(actor,order){return canWholesale(actor)&&(isDispatchCoordinator(actor)||["管理员","财务"].includes(actor.role)||(actor.role==="供应链"?(order.supply_user_id===actor.id||(isModernOrder(order)&&(order.status==="pending"||order.logistics_user_id===actor.id||order.warehouse_user_id===actor.id))):(order.service_user_id||order.sales_user_id)===actor.id));}
export function allocateAverage(qty,tiktok,shopee,sku=""){
  positive(qty,"出库数量");
  const a=Math.max(0,Math.floor(Number(tiktok)||0)),b=Math.max(0,Math.floor(Number(shopee)||0));
  if(a+b<qty)fail(409,sku?`SKU ${sku} 库存不足：申请${qty}件，印尼 TikTok 可用${a}件，Shopee 可用${b}件，缺少${qty-a-b}件。整单未批准，未新增库存预留。`:`库存不足：需要${qty}件，两个平台合计可用${a+b}件`);
  let x=Math.floor(qty/2)+(qty%2&&a>=b?1:0),y=qty-x;
  if(x>a){y+=x-a;x=a;}if(y>b){x+=y-b;y=b;}
  return [{channel:"TikTok",qty:x},{channel:"Shopee",qty:y}].filter(r=>r.qty>0);
}
export function settlement(order,entries,returns=[],consignmentSales=[]){
  const sum=kind=>entries.filter(r=>r.kind===kind).reduce((s,r)=>s+Number(r.amount),0);
  const returned=returns.reduce((s,r)=>s+Number(r.amount),0);
  const payable=["cancelled","rejected"].includes(order.status)?0:Math.max(0,order.sale_type==="consignment"?consignmentSales.reduce((s,r)=>s+Number(r.amount),0)-returns.reduce((s,r)=>s+(Number(r.amount)/Number(r.qty))*Number(r.consignment_sold_qty||0),0):Number(order.total_amount)-Number(order.cancelled_amount||0)-returned);
  const paid=sum("receipt")-sum("receipt_void")-sum("receipt_unallocate")-sum("refund")+sum("refund_void"),invoiced=sum("invoice")-sum("invoice_void");
  return {payable,paid,invoiced,returned,outstanding:Math.max(0,payable-paid),refundDue:Math.max(0,paid-payable),invoiceRemaining:Math.max(0,payable-invoiced),
    paymentStatus:paid>payable?"待退款":payable===0?"无待收款":paid<=0?"未回款":paid<payable?"部分回款":"已回款",
    invoiceStatus:invoiced>payable?"待冲销":!order.invoice_required&&invoiced===0?"不需开票":invoiced===0?"待开票":invoiced<payable?"部分开票":"已开票"};
}
const audit=(db,actor,action,id,detail)=>stmt(db,"INSERT INTO audit_logs (id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?)",[uid("audit"),action,"印尼线下批发",id,JSON.stringify(detail),actor.id,actor.name,stamp()]);
const movement=(db,actor,channel,sku,delta,type,ref,note)=>stmt(db,"INSERT INTO inventory_movements (id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) SELECT ?,'印尼',channel,sku,name,?,?,qty,'线下批发',?,?,?,? FROM inventory_balances WHERE site='印尼' AND channel=? AND sku=?",[uid("move"),type,delta,ref,note,actor.id,stamp(),channel,sku]);
const visibleScope=wholesaleScope;
async function orderFor(db,actor,id){const order=await first(db,"SELECT * FROM wholesale_orders WHERE id=?",[text(id,100)]);if(!order)fail(404,"订单不存在");if(!canReadWholesaleOrder(actor,order))fail(403,"该订单不在本人责任范围内");return order;}
// Recheck the winning write on a stale form or batch conflict. This also
// covers two identical retries both passing the initial operation lookup.
async function returnConflict(db,actor,payload,existing){
  const matches=existing??await rows(db,"SELECT order_item_id,proof_ref,proof_key,proof_line,qty FROM wholesale_returns WHERE order_id=? AND order_item_id=?",[payload.orderId,payload.itemId]);
  const conflict=returnProofConflict(matches,payload);
  if(!conflict)return;
  const op=await first(db,"SELECT actor_id,order_id,request_json FROM wholesale_operations WHERE id=?",[payload.operationId]);
  if(op&&op.actor_id===actor.id&&op.request_json===JSON.stringify(payload))return {ok:true,id:op.order_id,replayed:true};
  fail(409,conflict);
}
async function commit(db,actor,payload,id,statements,guard="1=1",args=[],auditDetail={}){
  const operationId=text(payload.operationId,100);
  const insertion=stmt(db,`INSERT INTO wholesale_operations (id,order_id,action,actor_id,request_json,guard,created_at) VALUES (?,?,?,?,?,CASE WHEN (${guard}) THEN 1 ELSE 0 END,?)`,[operationId,id,payload.action,actor.id,JSON.stringify(payload),...args,stamp()]);
  try{await db.batch([insertion,...statements,audit(db,actor,payload.action,id,{operationId,version:payload.version??null,...auditDetail})]);}
  catch(error){
    if(/inventory_baseline_date/.test(String(error)))fail(409,"已启用2026-09-30期初库存，请选择2026-10-01或之后的业务日期");
    const old=await first(db,"SELECT * FROM wholesale_operations WHERE id=?",[operationId]);
    if(old&&old.actor_id===actor.id&&old.request_json===JSON.stringify(payload))return {ok:true,id:old.order_id,replayed:true};
    if(payload.action==="orderReturn"){
      const replay=await returnConflict(db,actor,payload);
      if(replay)return replay;
    }
    if(/UNIQUE constraint failed: wholesale_refund_claims/.test(String(error)))fail(409,duplicateRefund);
    if(/guard_qianyi_source_missing/.test(String(error)))fail(409,"千易本次未返回当前库存，请先同步；历史值不能用于锁定份额或发货");
    if((payload.action==='priceFxBatch'||payload.action==='pricePublish')&&/CHECK|UNIQUE|guard_/.test(String(error)))fail(409,"汇率或报价已变化，请重新预览并核对");
    if(/CHECK|UNIQUE|closed finance|finance period|guard_|immutable/.test(String(error)))fail(409,"订单或库存已变化，或凭证编号重复；请刷新核对后重试，本次未重复扣库");
    throw error;
  }
  return {ok:true,id};
}
function orderGuard(order){return {sql:"EXISTS (SELECT 1 FROM wholesale_orders WHERE id=? AND version=? AND status=?)",args:[order.id,order.version,order.status]};}
const touch=(db,order)=>stmt(db,"UPDATE wholesale_orders SET version=version+1,updated_at=? WHERE id=?",[stamp(),order.id]);

// Both staff and distributor entry points create the same pending wholesale order.
export async function createWholesaleOrder(db,actor,payload,customer,distributor=null,replacement=null){
    const now=stamp();
    const saleType=text(payload.saleType,30);
    if(!Object.hasOwn(SALE_TYPES,saleType))fail(400,"请选择寄售、现金销售或特价清仓现金销售");
    if(payload.site&&payload.site!=="印尼")fail(400,"线下批发首期仅开放印尼");
    const websiteLeadId=text(payload.websiteLeadId,100);
    const websiteLead=websiteLeadId?await first(db,"SELECT * FROM website_leads WHERE id=?",[websiteLeadId]):null;
    if(websiteLeadId&&(!websiteLead||websiteLead.customer_id!==customer.id||websiteLead.owner_id!==customer.sales_user_id||websiteLead.country!=="印尼"||websiteLead.business_kind!=="wholesale"||websiteLead.status!=="converted"))fail(409,"询盘未完成印尼客户确认或归属已变化，请返回网站询盘核对");
    if(!Array.isArray(payload.items)||!payload.items.length)fail(400,"每单至少需要1个SKU");
    const catalogSkus=new Map((await rows(db,"SELECT sku,name FROM sku_settings")).map(r=>[r.sku,r])),skuCount=catalogSkus.size;
    if(payload.items.length>skuCount)fail(400,`每单SKU数量不能超过系统已建档的${skuCount}个SKU`);
    const priceRows=await latestPrices(db);
    const portalRevision=replacement&&await first(db,'SELECT 1 FROM distributor_orders WHERE order_id=?',[replacement.order.id]);
    const seen=new Set(),items=[];
    for(const input of payload.items){const raw=text(input.sku,100),sku=distributor?input.sku:catalogSkus.has(raw)?raw:raw.toUpperCase(),qty=positive(input.qty,"件数"),price=positive(input.unitPrice,"IDR成交单价");if(seen.has(sku))fail(400,"同一SKU请合并为一行");seen.add(sku);const setting=catalogSkus.get(sku);if(!setting)fail(400,`${sku}尚未建立SKU档案`);const amount=qty*price;if(!Number.isSafeInteger(amount)||amount>1000000000000)fail(400,"订单金额超出允许范围");items.push({id:uid("whitem"),sku,name:setting.name,qty,price,amount,color:text(input.productColor,80),size:text(input.productSize,80),priceRequestId:text(input.priceRequestId,100),priceVersion:input.priceVersion});}
    const mode=normalizeSettlement(payload),businessDate=date(payload.businessDate),terms=mode==="prepaid"?"prepaid":"credit",due=text(payload.dueDate,10);
    if(terms==="credit"&&due&&(!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||due<businessDate))fail(400,"赊销订单需填写有效且不早于订单日期的到期日");
    const id=uid("whorder"),no=await uniqueBusinessNumber(db,"wholesale_orders","order_no","ID"),total=items.reduce((s,r)=>s+r.amount,0);
    if(total>1000000000000)fail(400,"订单金额超出允许范围");
    const statements=[stmt(db,"INSERT INTO wholesale_orders (id,order_no,business_date,customer_id,customer_json,sales_user_id,creator_id,total_qty,total_amount,invoice_required,payment_terms,due_date,note,created_at,updated_at,sale_type,business_code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",[id,no,businessDate,customer.id,JSON.stringify(customer),customer.sales_user_id,actor.id,items.reduce((s,r)=>s+r.qty,0),total,payload.invoiceRequired?1:0,terms,terms==="credit"?due:null,text(payload.note,1000),now,now,saleType,text(payload.businessCode,40)])];
    for(const i of items)statements.push(stmt(db,"INSERT INTO wholesale_order_items (id,order_id,sku,name,qty,unit_price,amount,product_color,product_size) VALUES (?,?,?,?,?,?,?,?,?)",[i.id,id,i.sku,i.name,i.qty,i.price,i.amount,i.color,i.size]));
    statements.push(stmt(db,"UPDATE wholesale_orders SET pricing_policy_version=1,workflow_version=2 WHERE id=?",[id]));
    statements.push(stmt(db,"INSERT INTO wholesale_workflows(order_id,settlement_mode,contract_reference,original_order_id,created_at,updated_at) VALUES (?,?,?,?,?,?)",[id,mode,text(payload.contractReference,600),replacement?.order.id||null,now,now]));
    if(replacement){statements.push(stmt(db,"UPDATE wholesale_orders SET status='cancelled',decision_note=?,version=version+1,updated_at=? WHERE id=?",[`重新申请为 ${no}：${text(payload.reason,600)}`,now,replacement.order.id]),stmt(db,"UPDATE wholesale_workflows SET replacement_order_id=?,updated_at=? WHERE order_id=?",[id,now,replacement.order.id]),stmt(db,"INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES (?,'wholesale.order.revised','印尼线下批发',?,?,?,?,?)",[uid('audit'),replacement.order.id,JSON.stringify({originalOrderId:replacement.order.id,originalOrderNo:replacement.order.order_no,replacementOrderId:id,replacementOrderNo:no,reason:text(payload.reason,600)}),actor.id,actor.name,now]));}
    if(websiteLeadId)statements.push(stmt(db,"UPDATE wholesale_orders SET website_lead_id=? WHERE id=?",[websiteLeadId,id]));
    let priceGuard=websiteLeadId?" AND EXISTS(SELECT 1 FROM website_leads WHERE id=? AND version=? AND customer_id=? AND owner_id=? AND status='converted' AND country='印尼' AND business_kind='wholesale')":"",priceArgs=websiteLeadId?[websiteLeadId,websiteLead.version,customer.id,customer.sales_user_id]:[];
    for(const item of items){
      if(item.priceRequestId){
        const request=await first(db,"SELECT * FROM wholesale_price_requests WHERE id=?",[item.priceRequestId]);
        if(!request||request.status!=='approved'||request.used_order_id||request.customer_id!==customer.id||request.sku!==item.sku||(request.sales_user_id!==actor.id&&actor.role!=='管理员')||request.valid_until<indonesiaDate()||item.qty>request.qty||item.price!==request.approved_price)throw new CatalogError("特批价格与客户、SKU、数量或有效期不符，或已用于其他订单");
        priceGuard+=" AND EXISTS (SELECT 1 FROM wholesale_price_requests WHERE id=? AND version=? AND used_order_id IS NULL)";priceArgs.push(request.id,request.version);
        statements.push(stmt(db,"UPDATE wholesale_price_requests SET used_order_id=?,version=version+1 WHERE id=?",[id,request.id]),stmt(db,"UPDATE wholesale_order_items SET price_request_id=? WHERE id=?",[request.id,item.id]));
      }
      const price=priceRows.find(p=>p.sku===item.sku);
      if(!distributor&&!item.priceRequestId){
        const quote=publicPrice(price);
        // A staff proposal may wait for finance. Distributor orders and their
        // revisions must still have a real quote. Never revive an old price.
        if(portalRevision&&quote.status!=='published')throw new CatalogError(item.sku+' · 没有有效报价，请先核价或申请客户特批价');
        if(quote.status==='published'&&item.priceVersion!==undefined&&(item.priceVersion!==quote.version||item.price!==quote.standardPrice))
          throw new CatalogError("报价版本已变化，请刷新后核对",409);
      }
      if (distributor) {
        const quote=publicPrice(price);
        if (quote.status!=="published" || quote.version!==distributor.versions.get(item.sku) || quote.standardPrice!==item.price)
          fail(409,"Harga telah berubah. Muat ulang katalog sebelum memesan.");
      }
      statements.push(priceSnapshot(db,actor,id,item,"request",price,item.priceRequestId||"",Boolean(item.priceRequestId)));priceGuard+=" AND COALESCE((SELECT MAX(version) FROM wholesale_prices WHERE sku=?),0)=?";priceArgs.push(item.sku,price?.version||0);}
    if (distributor) {
      statements.push(stmt(db,"INSERT INTO distributor_orders(order_id,customer_id,request_id,fingerprint) VALUES (?,?,?,?)",
        [id,customer.id,distributor.requestId,distributor.fingerprint]));
      const credential=distributorCredential({...distributor,customer});priceGuard+=" AND "+credential.sql;priceArgs.push(...credential.args);
    }
    if(replacement){
      priceGuard+=" AND "+replacement.guard.sql;priceArgs.push(...replacement.guard.args);
      if(portalRevision)statements.push(stmt(db,'INSERT INTO distributor_orders(order_id,customer_id,request_id,fingerprint) VALUES (?,?,?,?)',[id,customer.id,uid('resubmission'),JSON.stringify({originalOrderId:replacement.order.id,replacementOrderId:id})]));
    }
    if(!distributor&&!portalRevision){
      const stockGuard=await guardWholesaleStock(db,items,customer.id);
      priceGuard+=" AND "+stockGuard.sql;priceArgs.push(...stockGuard.args);
    }
    return commit(db,actor,replacement?.requestPayload||payload,id,statements,"EXISTS (SELECT 1 FROM wholesale_customers WHERE id=? AND version=? AND active=1 AND sales_user_id=?)"+priceGuard,[customer.id,customer.version,customer.sales_user_id,...priceArgs]);
}

function guardQuoteVersions(guard,lines){
  // Check validity at commit as well, in case the review spans Jakarta midnight.
  let earliest='9999-12-31';
  for(const {review,quote,itemId,needsPricing} of lines){
    guard.sql+=" AND COALESCE((SELECT MAX(version) FROM wholesale_prices WHERE sku=?),0)=?";
    guard.args.push(review.sku,review.version);
    if(review.specialApproved){
      guard.sql+=` AND EXISTS(SELECT 1 FROM wholesale_order_items i JOIN wholesale_price_requests r
        ON r.id=i.price_request_id AND r.used_order_id=i.order_id WHERE i.id=?
        AND r.status='approved' AND r.valid_until>=date('now','+7 hours'))`;
      guard.args.push(itemId);
    }else if(!needsPricing&&quote.valid_until<earliest)earliest=quote.valid_until;
  }
  guard.sql+=" AND date('now','+7 hours')<=?";
  guard.args.push(earliest);
}

// An observation only. No allocation, payment, release or stock movement is
// created here. Final approval always re-reads the current stock and prices.
async function reviewAvailableStock(db,actor,payload,order,guard){
  permission(actor,'wholesale.review');
  if(actor.id===order.creator_id||actor.id===(order.service_user_id||order.sales_user_id))fail(403,'申请人或本单销售负责人不能审批自己的订单');
  if(!isModernOrder(order)||order.status!=='pending'||order.pricing_policy_version!==1)
    fail(409,'仅待审核的印尼批发订单可以预审库存');
  const today=indonesiaDate(),priced=await pendingOrderPrices(db,{sql:'o.id=?',args:[order.id]},today);
  const ready=priced.filter(line=>!line.needsPricing);
  if(ready.length===priced.length)fail(409,'请在财务核价期间预审已有报价的商品');
  if(!ready.length)fail(409,'本单尚无可预审库存的已核价商品');
  guardQuoteVersions(guard,priced);
  const stock=await currentInventory(db,await rows(db,`SELECT b.* FROM inventory_balances b
    JOIN wholesale_order_items i ON b.sku=i.sku AND i.order_id=?
    WHERE b.site='印尼' AND b.channel IN ('TikTok','Shopee')`,[order.id]));
  const lines=ready.map(({review:{sku},qty})=>{
    const {available}=stockForSku(stock,sku);
    return {sku,qty,available,status:available==null?'unknown':available<qty?'short':'available'};
  });
  // Keep the order version stable so open sales forms can still pick up the
  // next published quote. The guarded operation and audit record are atomic.
  return commit(db,actor,payload,order.id,[],guard.sql,guard.args,{lines});
}

async function latestStockReviews(db,scope){
  const reviews=await rows(db,`SELECT order_id,actor_name,created_at,detail_json FROM (
    SELECT a.entity_id order_id,a.actor_name,a.created_at,a.detail_json,
      ROW_NUMBER() OVER (PARTITION BY a.entity_id ORDER BY a.created_at DESC,a.rowid DESC) AS seq
    FROM wholesale_orders o JOIN audit_logs a ON a.entity_id=o.id AND a.entity_type='印尼线下批发'
    WHERE a.action='orderStockReview' AND o.status='pending' AND (${scope.sql})
  ) WHERE seq=1`,scope.args);
  return new Map(reviews.map(r=>[r.order_id,{reviewerName:r.actor_name,reviewedAt:r.created_at,lines:json(r.detail_json,{}).lines||[]}]));
}

export async function mutateWholesale(db,actor,payload){
  actor=await executionActor(db,actor);
  if(!canWholesale(actor))fail(403,"当前账号无权使用印尼线下批发");
  await assertWritable(db);
  if(!/^[a-zA-Z0-9_-]{16,100}$/.test(text(payload.operationId,110)))fail(400,"缺少有效操作编号，请刷新后重试");
  const previous=await first(db,"SELECT * FROM wholesale_operations WHERE id=?",[payload.operationId]);
  if(previous){if(previous.actor_id!==actor.id||previous.request_json!==JSON.stringify(payload))fail(409,"操作编号已用于其他请求");return {ok:true,id:previous.order_id,replayed:true};}
  if(["priceRequestCreate","priceRequestDecide"].includes(payload.action))return managePriceRequest(db,actor,payload,commit);
  if(["pricePublish","priceWithdraw","priceScope","priceFxBatch","priceFxRefresh"].includes(payload.action))return managePrice(db,actor,payload,commit);
  if(MANAGEMENT_ACTIONS.has(payload.action))return manageWholesale(db,actor,payload,commit);
  const action=payload.action,now=stamp();
  if(action==="customerCreate"){
    permission(actor,"wholesale.customer");
    const salesId=actor.role==="管理员"?text(payload.salesUserId,100):actor.id;
    const owner=await first(db,"SELECT * FROM users WHERE id=? AND active=1",[salesId]);
    if(!owner||!["销售","运营","管理员"].includes(owner.role)||(owner.role==="运营"&&owner.site!=="印尼"))fail(400,"请选择印尼销售负责人");
    const c={name:text(payload.name,120),contact:text(payload.contact,100),phone:text(payload.phone,60),city:text(payload.city,100),address:text(payload.address,600)};
    if(Object.values(c).some(v=>!v)||blankWholesalePhone(c.phone))fail(400,"请完整填写客户名称、联系人、电话、城市和收货地址");
    if(!text(payload.companyShortName,80))fail(400,"新客户请填写公司简称，系统不会从全称自动生成");
    const conflictSql=`SELECT id FROM wholesale_customers WHERE ${activeWholesaleIdentitySql}`;
    if(await first(db,conflictSql,[c.name,c.phone]))fail(409,"已有同名同电话客户，请管理员核对，避免重复建档");
    const id=uid("customer"),code=await uniqueBusinessNumber(db,"wholesale_customers","code","ID");
    return commit(db,actor,payload,id,[stmt(db,"INSERT INTO wholesale_customers (id,code,name,contact,phone,city,address,region,note,sales_user_id,created_at,updated_at,company_short_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",[id,code,c.name,c.contact,c.phone,c.city,c.address,text(payload.region,100),text(payload.note,600),salesId,now,now,text(payload.companyShortName,80)]),...(payload.distributor===true?[storeInsert(db,id,actor)]:[])],`NOT EXISTS (${conflictSql})`,[c.name,c.phone]);
  }
  if(action==="orderCreate"){
    permission(actor,"wholesale.create");
    const customer=await first(db,"SELECT * FROM wholesale_customers WHERE id=? AND active=1",[text(payload.customerId,100)]);
    if(!customer||(actor.role!=="管理员"&&customer.sales_user_id!==actor.id))fail(403,"请选择本人负责的有效客户");
    return createWholesaleOrder(db,actor,payload,customer);
  }
  const order=await orderFor(db,actor,payload.orderId);
  if(action==="orderReturn"){
    permission(actor,"wholesale.return");
    if(isModernOrder(order)&&actor.role!=="管理员"&&actor.id!==order.warehouse_user_id)fail(403,"仅本单仓库执行人可确认退货实收");
    if(typeof payload.itemId!=="string"||!payload.itemId)fail(400,"请选择原订单商品");
    if(typeof payload.proofRef!=="string"||payload.proofRef.trim().length>240||!returnProofKey(payload.proofRef))fail(400,invalidProofRef);
    if(!returnProofLine(payload.proofLine))fail(400,invalidProofLine);
    if(Number(payload.version)!==Number(order.version)){
      const replay=await returnConflict(db,actor,payload);
      if(replay)return replay;
    }
  }
  if(Number(payload.version)!==Number(order.version))fail(409,"订单已被其他人更新，请刷新后重试");
  const guard=orderGuard(order),statements=[];
  if(action==='orderStockReview')return reviewAvailableStock(db,actor,payload,order,guard);
  const items=await rows(db,"SELECT * FROM wholesale_order_items WHERE order_id=?",[order.id]);
  if(action==="orderResubmit")return resubmitWholesaleOrder(db,actor,payload,order);
  if(action==="orderRevise")return revisePendingWholesaleOrder(db,actor,payload,order,items,commit);
  const allocations=await rows(db,"SELECT a.*,i.sku FROM wholesale_allocations a JOIN wholesale_order_items i ON i.id=a.order_item_id WHERE i.order_id=? ORDER BY a.channel",[order.id]);
  const entries=await rows(db,"SELECT * FROM wholesale_finance_entries WHERE order_id=?",[order.id]);
  const returns=await rows(db,"SELECT * FROM wholesale_returns WHERE order_id=?",[order.id]);
  const consignmentSales=await rows(db,"SELECT * FROM wholesale_consignment_sales WHERE order_id=?",[order.id]);
  const money=settlement(order,entries,returns,consignmentSales);
  if(WORKFLOW_ACTIONS.has(action))return handleWholesaleWorkflow(db,actor,payload,order,money,allocations,commit);
  if(action==="orderApprove"||action==="orderReject"){
    permission(actor,isModernOrder(order)?"wholesale.review":"wholesale.approve");
    if(order.creator_id===actor.id||(order.service_user_id||order.sales_user_id)===actor.id)fail(403,"申请人或本单销售负责人不能审批自己的订单");
    if(order.status!=="pending")fail(409,"仅待审批订单可以处理");
    if(action==="orderReject"){
      if(text(payload.reason).length<4)fail(400,"请填写驳回原因");
      if(isModernOrder(order))statements.push(stmt(db,"UPDATE wholesale_workflows SET returned_reason=?,returned_at=?,updated_at=? WHERE order_id=?",[text(payload.reason,600),now,now,order.id]));
      statements.push(stmt(db,"UPDATE wholesale_orders SET status='rejected',decision_note=?,approved_by=?,version=version+1,updated_at=? WHERE id=?",[text(payload.reason,600),actor.id,now,order.id]));
    }else{
      if(payload.saleType!==undefined){
        if(order.sale_type!=="legacy"||!Object.hasOwn(SALE_TYPES,payload.saleType))fail(400,"仅历史待审批订单可补充业务类型");
        if(payload.saleType!=="consignment"&&order.payment_terms!=="prepaid")fail(400,"现金销售须先款后货，请撤回后重新提交");
        statements.push(stmt(db,"UPDATE wholesale_orders SET sale_type=?,payment_terms=? WHERE id=?",[payload.saleType,payload.saleType==="consignment"?"credit":"prepaid",order.id]));
      }
      const supply=await first(db,"SELECT * FROM users WHERE id=? AND role='供应链' AND active=1",[isModernOrder(order)&&actor.role==="供应链"?actor.id:text(payload.supplyUserId,100)]);
      if(!supply)fail(400,"请选择系统中已启用的供应链负责人");
      if(isModernOrder(order)){
        const w=await workflowRow(db,order.id),terms=reviewedTerms(payload,order,w,now);
        const logistics=await first(db,"SELECT id FROM users WHERE id=? AND active=1 AND (role='供应链' OR (role='海运' AND EXISTS(SELECT 1 FROM execution_grants eg WHERE eg.user_id=users.id AND eg.capability='dispatch')))",[text(payload.logisticsUserId,100)]);
        if(!logistics)fail(400,"请选择已启用的物流协调人");
        guard.sql+=" AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role='供应链') AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND (role='供应链' OR (role='海运' AND EXISTS(SELECT 1 FROM execution_grants eg WHERE eg.user_id=users.id AND eg.capability='dispatch'))))";guard.args.push(supply.id,logistics.id);
        statements.push(stmt(db,"UPDATE wholesale_orders SET logistics_user_id=?,due_date=? WHERE id=?",[logistics.id,terms.due,order.id]),stmt(db,"UPDATE wholesale_workflows SET contract_reference=?,reservation_expires_at=?,updated_at=? WHERE order_id=?",[terms.contract,terms.expiry,now,order.id]));
      }
      const held=await reserveOffsite(db,actor,order,items,payload,statements,now);
      if(items.some(i=>i.qty>(held.get(i.id)||0))&&payload.stockBasisConfirmed!==true)fail(400,"请先确认两个平台库存是可分别扣减的独立账面份额，未重复映射同一批实物");
      if((order.payment_terms==="credit"||["consignment","clearance_cash"].includes(payload.saleType||order.sale_type))&&text(payload.reason).length<4)fail(400,"寄售、赊销或清仓审批须填写价格及结算依据");
      if(order.pricing_policy_version===1){
        const today=indonesiaDate(),lines=await pendingOrderPrices(db,{sql:'o.id=?',args:[order.id]},today);
        const missing=lines.find(line=>line.needsPricing);
        if(missing)throw new CatalogError(missing.review.sku+' · 没有有效报价，请先核价或申请客户特批价');
        if(lines.some(line=>line.review.exception)&&(payload.priceExceptionConfirmed!==true||text(payload.reason).length<4))throw new CatalogError("报价待核实、已过期或低于最低价，请确认价格例外并填写审批依据");
        const byItem=new Map(lines.map(line=>[line.itemId,line]));
        const snapshots=await rows(db,"SELECT sku,price_version FROM wholesale_price_snapshots WHERE order_id=? AND phase='request'",[order.id]);
        guardQuoteVersions(guard,lines);
        for(const item of items){
          const line=byItem.get(item.id),reviewed=payload.priceVersions?.[item.sku]??snapshots.find(s=>s.sku===item.sku)?.price_version;
          if(!line||Number(reviewed)!==line.review.version)throw new CatalogError("报价版本已变化，请刷新后核对",409);
          statements.push(priceSnapshot(db,actor,order.id,item,"approval",line.quote,text(payload.reason,600),line.review.specialApproved));
        }
      }
      const warehouseLines=[];
      for(const item of items){
        const warehouseQty=item.qty-(held.get(item.id)||0);
        if(!warehouseQty)continue;
        warehouseLines.push({sku:item.sku,qty:warehouseQty});
        const stock=await rows(db,"SELECT channel,qty,reserved_qty FROM inventory_balances WHERE site='印尼' AND sku=? AND channel IN ('TikTok','Shopee')",[item.sku]);
        const available=ch=>{const s=stock.find(r=>r.channel===ch);return Number(s?.qty??0)-Number(s?.reserved_qty??0);};
        for(const a of allocateAverage(warehouseQty,available("TikTok"),available("Shopee"),item.sku)){
          guard.sql+=" AND EXISTS (SELECT 1 FROM inventory_balances WHERE site='印尼' AND channel=? AND sku=? AND qty-reserved_qty>=?)";guard.args.push(a.channel,item.sku,a.qty);
          statements.push(stmt(db,"INSERT INTO wholesale_allocations (id,order_item_id,channel,qty) VALUES (?,?,?,?)",[uid("whalloc"),item.id,a.channel,a.qty]),stmt(db,"UPDATE inventory_balances SET reserved_qty=reserved_qty+?,updated_at=? WHERE site='印尼' AND channel=? AND sku=?",[a.qty,now,a.channel,item.sku]),movement(db,actor,a.channel,item.sku,0,"线下审批锁库",order.id,`${order.order_no} 锁定${a.qty}件；双平台独立份额已确认`));
        }
      }
      const stockGuard=await guardWholesaleStock(db,warehouseLines);
      guard.sql+=" AND "+stockGuard.sql;guard.args.push(...stockGuard.args);
      statements.push(stmt(db,"UPDATE wholesale_orders SET status='approved',supply_user_id=?,approved_by=?,approved_at=?,decision_note=?,version=version+1,updated_at=? WHERE id=?",[supply.id,actor.id,now,text(payload.reason,600),now,order.id]));
    }
  }else if(action==="orderCloseRemainder"){
    permission(actor,"wholesale.approve");
    if(order.status!=="partial"||text(payload.reason).length<4)fail(400,"仅部分发货订单可关闭未发余量，并需填写原因");
    for(const a of allocations){const remaining=a.qty-a.shipped_qty-a.released_qty;if(remaining>0){guard.sql+=" AND EXISTS (SELECT 1 FROM inventory_balances WHERE site='印尼' AND channel=? AND sku=? AND reserved_qty>=?)";guard.args.push(a.channel,a.sku,remaining);statements.push(stmt(db,"UPDATE inventory_balances SET reserved_qty=reserved_qty-?,updated_at=? WHERE site='印尼' AND channel=? AND sku=?",[remaining,now,a.channel,a.sku]),stmt(db,"UPDATE wholesale_allocations SET released_qty=released_qty+? WHERE id=?",[remaining,a.id]),movement(db,actor,a.channel,a.sku,0,"线下余量取消",order.id,`取消未发${remaining}件；${text(payload.reason)}`));}}
    const cancelledAmount=items.reduce((sum,i)=>sum+(i.qty-i.shipped_qty)*i.unit_price,0);
    statements.push(stmt(db,"UPDATE wholesale_orders SET status='closed',cancelled_amount=?,decision_note=?,completed_at=?,version=version+1,updated_at=? WHERE id=?",[cancelledAmount,text(payload.reason,600),now,now,order.id]));
  }else if(action==="orderCancel"){
    if(!hasPermission(actor.role,"wholesale.create")&&!hasPermission(actor.role,"wholesale.approve"))fail(403,"无权取消该订单");
    if(items.some(i=>i.shipped_qty>0)||!["pending","approved","packing"].includes(order.status))fail(409,"已发货订单应办理退货，不能直接取消");
    if(order.status!=="pending"&&actor.role!=="管理员")fail(403,"审批后的订单由管理员取消并释放库存");
    if(text(payload.reason).length<4)fail(400,"请填写取消原因");
    for(const a of allocations){const remaining=a.qty-a.shipped_qty-a.released_qty;if(remaining>0){guard.sql+=" AND EXISTS (SELECT 1 FROM inventory_balances WHERE site='印尼' AND channel=? AND sku=? AND reserved_qty>=?)";guard.args.push(a.channel,a.sku,remaining);statements.push(stmt(db,"UPDATE inventory_balances SET reserved_qty=reserved_qty-?,updated_at=? WHERE site='印尼' AND channel=? AND sku=?",[remaining,now,a.channel,a.sku]),stmt(db,"UPDATE wholesale_allocations SET released_qty=released_qty+? WHERE id=?",[remaining,a.id]),movement(db,actor,a.channel,a.sku,0,"线下取消释放",order.id,`释放${remaining}件；${text(payload.reason)}`));}}
    statements.push(stmt(db,"UPDATE wholesale_orders SET status='cancelled',decision_note=?,version=version+1,updated_at=? WHERE id=?",[text(payload.reason,600),now,order.id]));
  }else if(action==="orderReassign"){
    permission(actor,"wholesale.approve");
    if(!["approved","packing","partial"].includes(order.status)||text(payload.reason).length<4)fail(400,"只能重新分配待履约订单，并需填写原因");
    const target=await first(db,"SELECT id FROM users WHERE id=? AND active=1 AND (role='供应链' OR (role='海运' AND EXISTS(SELECT 1 FROM execution_grants eg WHERE eg.user_id=users.id AND eg.capability='dispatch')))",[text(payload.supplyUserId,100)]);if(!target)fail(400,"供应链负责人无效");
    statements.push(stmt(db,"UPDATE wholesale_orders SET supply_user_id=?,decision_note=?,version=version+1,updated_at=? WHERE id=?",[target.id,text(payload.reason,600),now,order.id]));
  }else if(action==="customerReceiptConfirm"||action==="customerReceiptRevoke"){
    permission(actor,"wholesale.receive");
    if(isModernOrder(order)&&actor.role!=="管理员"&&actor.id!==(order.service_user_id||order.sales_user_id))fail(403,"新版线下订单由责任销售登记客户签收");
    if(action==="customerReceiptConfirm"){
      const shipment=await first(db,"SELECT * FROM wholesale_shipments WHERE id=? AND order_id=?",[text(payload.shipmentId,100),order.id]);
      if(!shipment)fail(400,"请选择本订单已实际发货的批次");
      const receivedDate=date(payload.businessDate),receiver=text(payload.receiver,100),proof=text(payload.proofRef,600);
      if(receivedDate<shipment.business_date)fail(400,"收货日期不能早于本批次出库日期");
      if(!receiver||proof.length<4||payload.receivedConfirmed!==true)fail(400,"请填写收货人、核对依据，并确认客户已收到本批次全部货物");
      if(await first(db,"SELECT id FROM wholesale_customer_receipts WHERE shipment_id=? AND revoked_at IS NULL",[shipment.id]))fail(409,"本批次已确认收货，请刷新查看；误确认请先撤销");
      statements.push(stmt(db,"INSERT INTO wholesale_customer_receipts (id,order_id,shipment_id,business_date,receiver,proof_ref,note,actor_id,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",[uid("whreceipt"),order.id,shipment.id,receivedDate,receiver,proof,text(payload.note,600),actor.id,actor.name,now]));
    }else{
      const receipt=await first(db,"SELECT * FROM wholesale_customer_receipts WHERE id=? AND order_id=? AND revoked_at IS NULL",[text(payload.receiptId,100),order.id]);
      if(!receipt)fail(409,"收货确认已撤销或不存在，请刷新核对");
      if(!["管理员","财务"].includes(actor.role)&&receipt.actor_id!==actor.id)fail(403,"仅原确认人、财务或管理员可撤销收货确认");
      const reason=text(payload.reason,600);if(reason.length<4)fail(400,"请填写至少4个字的撤销原因");
      statements.push(stmt(db,"UPDATE wholesale_customer_receipts SET revoked_at=?,revoked_by=?,revoked_by_name=?,revoke_reason=? WHERE id=?",[now,actor.id,actor.name,reason,receipt.id]));
    }
    statements.push(touch(db,order));
  }else if(action==="orderPack"||action==="orderShip"){
    permission(actor,"wholesale.ship");
    if(!isModernOrder(order)&&actor.role!=="管理员"&&actor.id!==order.supply_user_id)fail(403,"仅指定供应链负责人可发货");
    const dispatch=isModernOrder(order)?await validateModernDispatch(db,actor,payload,order,money):null;
    if(dispatch){const live=currentReleaseGuard(order.id,action==="orderShip"?text(payload.businessDate,10):"");guard.sql+=" AND "+live.sql+" AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND (role='供应链' OR (role='海运' AND EXISTS(SELECT 1 FROM execution_grants eg WHERE eg.user_id=users.id AND eg.capability='dispatch'))))";guard.args.push(...live.args,actor.id);}
    if(!["approved","packing","partial"].includes(order.status))fail(409,"订单尚未审批或已经结束");
    if(action==="orderPack"){
      if(order.status!=="approved"&&!(isModernOrder(order)&&order.status==="partial"))fail(409,"该订单已进入打包或发货阶段");
      if(dispatch)statements.push(stmt(db,"UPDATE wholesale_workflows SET packed_at=?,packed_by=?,pack_proof_json=?,updated_at=? WHERE order_id=?",[now,actor.id,JSON.stringify(dispatch.proofs),now,order.id]));
      statements.push(stmt(db,"UPDATE wholesale_orders SET status=?,version=version+1,updated_at=? WHERE id=?",[order.status==="partial"?"partial":"packing",now,order.id]));
    }else{
      if(order.payment_terms==="prepaid"&&money.outstanding>0)fail(409,"该单为先款后货，请财务确认回款后发货");
      if(payload.handoverConfirmed!==true)fail(400,"请确认货物已经实际交付承运人或客户");
      const transfer=payload.transfer===true;
      if(transfer&&(!dispatch||payload.erpBillNumber||payload.erpWarehouse||payload.erpWarehouseId))
        fail(400,"仓外直转不使用千易仓库或出库单号");
      const tracking=text(payload.trackingNo,160),carrier=text(payload.carrier,120),warehouse=transfer?"仓外直转":text(payload.warehouse,160),businessDate=date(payload.businessDate);
      if(!transfer&&warehouse==="仓外直转")fail(400,"请选择仓外直转批次或填写实际仓库");
      if(businessDate<order.business_date)fail(400,"发货日期不能早于订单日期");
      if(!carrier||!warehouse)fail(400,"请填写承运方式和实际发货仓库");
      const proofIds=dispatch?dispatch.proofs.map(f=>f.id):Array.isArray(payload.proofIds)?[...new Set(payload.proofIds.map(v=>text(v,100)))]:[];
      if(proofIds.length>10)fail(400,"每次发货最多选择10个凭证");
      const proofs=[];for(const id of proofIds){const f=await first(db,"SELECT id,name,content_type FROM wholesale_files WHERE id=? AND order_id=? AND purpose='shipment'",[id,order.id]);if(!f)fail(400,"出库凭证不存在或不属于此订单");proofs.push(f);}
      if(!tracking&&!proofs.length)fail(400,"发货必须提供物流单号，或上传出库照片／视频");
      if(!Array.isArray(payload.items)||!payload.items.length)fail(400,"请选择本次实际发货SKU及数量");
      const selected=[],seen=new Set();for(const row of payload.items){const item=items.find(i=>i.id===row.itemId);if(!item||seen.has(item.id))fail(400,"发货SKU无效或重复");seen.add(item.id);const qty=positive(row.qty,"本次发货件数");if(qty>item.qty-item.shipped_qty)fail(409,`${item.sku}发货超过剩余订单量`);selected.push({item,qty});}
      const erp=transfer?{warehouse:"",bill:""}:await shipmentReference(db,warehouse,payload,fail);
      const shipmentId=uid("whship"),shipmentNo=`${order.order_no}-S-${crypto.randomUUID().slice(0,6).toUpperCase()}`;
      statements.push(stmt(db,"INSERT INTO wholesale_shipments (id,order_id,shipment_no,business_date,tracking_no,carrier,warehouse,proof_json,note,actor_id,created_at,erp_bill_number,erp_warehouse) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",[shipmentId,order.id,shipmentNo,businessDate,tracking,carrier,warehouse,JSON.stringify(proofs),text(payload.note,600),actor.id,now,erp.bill,erp.warehouse]));
      for(const {item,qty} of selected){
        const part=transfer?await transferShipment(db,order,item,qty,shipmentId,businessDate,guard):null;
        const available=part?[]:allocations.filter(a=>a.order_item_id===item.id),source=part?.source||[];let left=part?0:qty;
        // Consume the saved reservation; never recalculate a new 50/50 split for partial shipments.
        for(const a of available){const n=Math.min(left,a.qty-a.shipped_qty-a.released_qty);if(n<=0)continue;source.push({channel:a.channel,qty:n});left-=n;
          guard.sql+=" AND EXISTS (SELECT 1 FROM inventory_balances WHERE site='印尼' AND channel=? AND sku=? AND qty>=reserved_qty AND reserved_qty>=?)";guard.args.push(a.channel,item.sku,n);
          statements.push(stmt(db,"UPDATE inventory_balances SET qty=qty-?,reserved_qty=reserved_qty-?,updated_at=? WHERE site='印尼' AND channel=? AND sku=?",[n,n,now,a.channel,item.sku]),stmt(db,"UPDATE wholesale_allocations SET shipped_qty=shipped_qty+? WHERE id=?",[n,a.id]),movement(db,actor,a.channel,item.sku,-n,"线下批发出库",shipmentId,`${order.order_no} / ${shipmentNo}；渠道为线下分销`));
        }if(left)fail(409,"订单预留库存不足，请核对分配记录");
        statements.push(stmt(db,"INSERT INTO wholesale_shipment_items (id,shipment_id,order_item_id,qty,amount,allocations_json) VALUES (?,?,?,?,?,?)",[uid("whsi"),shipmentId,item.id,qty,qty*item.unit_price,JSON.stringify(source)]),stmt(db,"UPDATE wholesale_order_items SET shipped_qty=shipped_qty+? WHERE id=?",[qty,item.id]));
        if(part)statements.push(...part.statements);
      }
      const complete=items.reduce((s,i)=>s+i.shipped_qty,0)+selected.reduce((s,r)=>s+r.qty,0)===order.total_qty;
      if(dispatch&&!complete)statements.push(stmt(db,"UPDATE wholesale_workflows SET packed_at=NULL,packed_by=NULL,pack_proof_json='[]',updated_at=? WHERE order_id=?",[now,order.id]));
      statements.push(stmt(db,"UPDATE wholesale_orders SET status=?,completed_at=?,version=version+1,updated_at=? WHERE id=?",[complete?"completed":"partial",complete?now:null,now,order.id]));
    }
  }else if(action==="consignmentSettle"){
    permission(actor,"wholesale.finance");
    if(order.sale_type!=="consignment"||!["partial","completed","closed"].includes(order.status))fail(400,"仅已出库的寄售订单可登记已售结算");
    const item=items.find(i=>i.id===payload.itemId),qty=positive(payload.qty,"本次已售数量"),businessDate=date(payload.businessDate),reference=text(payload.reference,160),note=text(payload.note,600);
    if(!item||!reference||note.length<4)fail(400,"请选择SKU，填写客户销售对账凭证及核对说明");
    if(!["sale","correction"].includes(payload.kind))fail(400,"请选择寄售已售确认或冲正");
    const latest=await first(db,"SELECT MAX(business_date) date FROM (SELECT business_date FROM wholesale_shipments WHERE order_id=? UNION ALL SELECT business_date FROM wholesale_returns WHERE order_id=? UNION ALL SELECT business_date FROM wholesale_consignment_sales WHERE order_id=?)",[order.id,order.id,order.id]);
    if(businessDate<(latest?.date||order.business_date))fail(400,"结算日期不能早于本单最近出库、退货或寄售结算日期");
    const sold=consignmentSold(consignmentSales,returns,item.id),correction=payload.kind==="correction";
    if(qty>(correction?sold:item.shipped_qty-item.returned_qty-sold))fail(409,"寄售数量超过可确认已售或可冲正数量，请刷新核对");
    const signed=correction?-qty:qty;
    statements.push(stmt(db,"INSERT INTO wholesale_consignment_sales (id,order_id,order_item_id,qty,amount,business_date,reference,note,actor_id,actor_name,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",[uid("whconsign"),order.id,item.id,signed,signed*item.unit_price,businessDate,reference,note,actor.id,actor.name,now]),touch(db,order));
  }else if(action==="financeAdd"){
    permission(actor,"wholesale.finance");
    const kind=text(payload.kind,30),amount=positive(payload.amount,"金额"),reference=text(payload.reference,160),businessDate=date(payload.businessDate);
    if(!["receipt","refund","invoice","invoice_void"].includes(kind)||!reference||text(payload.note).length<4)fail(400,"请选择结算类型，并填写唯一银行流水号／票号及核对说明");
    if(businessDate<order.business_date)fail(400,"结算日期不能早于订单日期");
    if(kind==="receipt"&&await first(db,"SELECT id FROM wholesale_bank_receipts WHERE reference=?",[reference]))fail(409,"该银行流水已登记，请在收款台账分配核销");
    if(kind==="receipt"&&(order.status==="pending"||["rejected","cancelled"].includes(order.status)||amount>money.outstanding))fail(409,"请先审批订单，收款金额不能超过待收金额");
    if(kind==="refund"&&amount>money.refundDue)fail(409,"退款不能超过取消或退货形成的待退款金额");
    if(kind==="refund")await assertRefundDate(db,order,true,amount,businessDate);
    if(kind==="invoice"&&(!order.invoice_required||amount>money.invoiceRemaining||["pending","rejected","cancelled"].includes(order.status)))fail(409,"该单未审批、不需开票或金额超过待开票金额");
    if(kind==="invoice_void"&&amount>money.invoiced)fail(409,"冲销金额不能超过现有有效开票金额");
    if(payload.proofIds!==undefined&&!Array.isArray(payload.proofIds))fail(400,"请选择有效的财务凭证");
    const proofIds=[...new Set(payload.proofIds||[])];
    if(proofIds.length>10)fail(400,"每条财务记录最多关联10份凭证");
    for(const id of proofIds){if(typeof id!=="string"||!await first(db,"SELECT id FROM wholesale_files WHERE id=? AND order_id=? AND purpose='finance' AND finance_entry_id IS NULL",[id,order.id]))fail(400,"财务凭证不存在、已关联或不属于此订单");}
    if(payload.distributorPaymentId){
      if(kind!=="receipt")fail(400,"分销转账凭证只能登记回款");
      statements.push(guardStatement(db,actor,"distributor.payment.confirm","EXISTS(SELECT 1 FROM distributor_payments p JOIN wholesale_files f ON f.id=p.file_id WHERE p.id=? AND p.version=? AND p.order_id=? AND p.status='submitted' AND f.finance_entry_id IS NULL AND p.file_id=?)",[payload.distributorPaymentId,payload.distributorPaymentVersion,order.id,proofIds[0]||'']));
      statements.push(stmt(db,"UPDATE distributor_payments SET version=version+1 WHERE id=?",[payload.distributorPaymentId]));
    }
    for(const fileId of proofIds){
      const payment=await first(db,"SELECT * FROM distributor_payments WHERE file_id=?",[fileId]);
      if(payment){if(kind!=="receipt"||payment.status!=="submitted")fail(409,"分销转账凭证已退回或不能用于本类财务登记");
        statements.push(guardStatement(db,actor,"distributor.payment.proof","EXISTS(SELECT 1 FROM distributor_payments WHERE id=? AND version=? AND status='submitted')",[payment.id,payment.version+(payload.distributorPaymentId===payment.id?1:0)]));}
    }
    const entryId=uid("whfin");
    if(kind==="refund")statements.push(await refundClaim(db,actor,payload.reference,order.customer_id,amount,businessDate,[{entryId,orderId:order.id,amount}],now));
    statements.push(stmt(db,"INSERT INTO wholesale_finance_entries (id,order_id,kind,amount,reference,business_date,note,actor_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)",[entryId,order.id,kind,amount,reference,businessDate,text(payload.note,600),actor.id,now]));
    for(const id of proofIds)statements.push(stmt(db,"UPDATE wholesale_files SET finance_entry_id=? WHERE id=? AND order_id=? AND purpose='finance'",[entryId,id,order.id]));
    statements.push(touch(db,order));
    if(kind==='receipt')statements.push(...await autoReleaseStatements(db,actor,order));
  }else if(action==="orderOffsiteReceive"){
    permission(actor,"wholesale.return");
    statements.push(...await receiveOffsite(db,actor,order,payload,positive(payload.qty,"退货件数"),date(payload.businessDate),guard,now),touch(db,order));
  }else if(action==="orderReturn"){
    const replay=await returnConflict(db,actor,payload,returns);
    if(replay)return replay;
    if(await first(db,"SELECT id FROM warehouse_return_receipts WHERE source_kind='wholesale' AND source_id=? LIMIT 1",[payload.itemId]))fail(409,"该商品已使用仓库实收流程，后续退货请在仓库台账登记，财务独立核定；不能再次从旧入口入库");
    const item=items.find(i=>i.id===payload.itemId),qty=positive(payload.qty,"退货件数"),reason=text(payload.reason,600),proof=text(payload.proofRef,240),businessDate=date(payload.businessDate);
    if(!item||qty>item.shipped_qty-item.returned_qty)fail(409,"退货数量超过实际已发且未退数量");
    const offsite=payload.offsite===true;
    if(offsite&&(!proof||reason.length<4))fail(400,"请填写仓外退货原因及交接凭证");
    if(!offsite&&(reason.length<4||!proof||payload.receivedConfirmed!==true))fail(400,"须确认仓库实际收回，填写退货原因及验收凭证");
    const latestShipment=await first(db,"SELECT MAX(s.business_date) last_date FROM wholesale_shipments s JOIN wholesale_shipment_items si ON si.shipment_id=s.id WHERE si.order_item_id=?",[item.id]);
    if(businessDate<(latestShipment?.last_date??order.business_date))fail(400,"退货登记日期不能早于该SKU最近发货日期");
    if(order.sale_type==="consignment"&&[...consignmentSales,...returns].some(r=>r.business_date>businessDate))fail(400,"业务日期不能早于本单最近寄售结算或退货日期");
    const soldReturn=order.sale_type==="consignment"?Number(payload.consignmentSoldQty):0;
    if(order.sale_type==="consignment"){const sold=consignmentSold(consignmentSales,returns,item.id),unsold=item.shipped_qty-item.returned_qty-sold;if(payload.consignmentSoldQty===undefined||payload.consignmentSoldQty===""||!Number.isSafeInteger(soldReturn)||soldReturn<0||soldReturn>Math.min(qty,sold)||qty-soldReturn>unsold)fail(400,"请核对退货中已确认售出数量，已售与未售数量不能超过客户处对应余量");}
    const id=uid("whreturn"),resellable=payload.resellable===true,source=[];let left=qty;
    const offsiteEntry=offsite?registerOffsite(db,actor,payload,id,now):null;
    for(const a of allocations.filter(a=>a.order_item_id===item.id)){const n=Math.min(left,a.shipped_qty-a.returned_qty);if(n<=0)continue;left-=n;source.push({channel:a.channel,qty:n});statements.push(stmt(db,"UPDATE wholesale_allocations SET returned_qty=returned_qty+? WHERE id=?",[n,a.id]));if(!offsite)statements.push(stmt(db,`UPDATE inventory_balances SET ${resellable?"qty=qty+CASE WHEN (SELECT stock_source FROM qianyi_settings WHERE id=1)='qianyi' THEN 0 ELSE ? END":"quarantine_qty=quarantine_qty+?"},updated_at=? WHERE site='印尼' AND channel=? AND sku=?`,[n,now,a.channel,item.sku]),movement(db,actor,a.channel,item.sku,resellable?n:0,resellable?"线下退货入库":"线下退货隔离",id,`${order.order_no} 实收${n}件；${proof}`));}
    if(left)fail(409,"原始扣库分配不足，退货未入库");
    statements.push(stmt(db,`INSERT INTO wholesale_returns
      (id,order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,proof_ref,reason,actor_id,created_at,consignment_sold_qty,proof_key,proof_line)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[id,order.id,item.id,qty,qty*item.unit_price,resellable?1:0,JSON.stringify(source),businessDate,proof,reason,actor.id,now,soldReturn,returnProofKey(proof),returnProofLine(payload.proofLine)]),
      stmt(db,"UPDATE wholesale_order_items SET returned_qty=returned_qty+? WHERE id=?",[qty,item.id]),touch(db,order));
    if(offsiteEntry)statements.push(offsiteEntry);
  }else fail(400,"未知的线下批发操作");
  return commit(db,actor,payload,order.id,statements,guard.sql,guard.args);
}

// Index the batch once so loading the workbench never scans every payment,
// return, item and receipt again for each individual order.
function groupOrderRows(records){
  const grouped=new Map();
  for(const row of records){
    if(!grouped.has(row.order_id))grouped.set(row.order_id,[]);
    grouped.get(row.order_id).push(row);
  }
  return grouped;
}

export async function wholesaleTasks(db,actor){
  if(!canWholesale(actor))return [];
  const mode=await financeMode(db,actor);
  if(mode==='scoped')return [];
  const financial=mode==='headquarters'&&hasPermission(actor.role,'wholesale.finance');
  const scope=visibleScope(actor),tasks=[],today=indonesiaDate();
  // An order can end before its money is settled. Only retrieve cancelled
  // orders with a financial trail, and only for people able to reconcile it.
  const activeScope=financial
    ? "(o.status NOT IN ('rejected','cancelled') OR EXISTS(SELECT 1 FROM wholesale_finance_entries e WHERE e.order_id=o.id))"
    : "o.status NOT IN ('rejected','cancelled')";
  const orders=await rows(db,`SELECT o.*,EXISTS(SELECT 1 FROM distributor_orders d WHERE d.order_id=o.id) distributor_order FROM wholesale_orders o WHERE ${scope.sql} AND ${activeScope} ORDER BY o.created_at`,scope.args);
  const modern=orders.some(isModernOrder);
  const scoped=(table,columns,includeLegacy=false)=>rows(db,`SELECT x.order_id,${columns} FROM ${table} x JOIN wholesale_orders o ON o.id=x.order_id WHERE ${scope.sql} ${includeLegacy?'':'AND o.workflow_version=2'}`,scope.args);
  const financeRows=(table,columns)=>(modern||(financial&&orders.length))?scoped(table,columns,financial):[];
  const [workflowList,releaseList,moneyList,returnList,soldList,quantityList,receiptCounts]=await Promise.all([
    modern?scoped('wholesale_workflows','x.customer_confirmed_at,x.settlement_mode,x.contract_reference,x.packed_at,x.reservation_expires_at'):[],
    modern?scoped('wholesale_release_instructions','x.instruction_no'):[],
    financeRows('wholesale_finance_entries','x.kind,x.amount'),
    financeRows('wholesale_returns','x.qty,x.amount,x.consignment_sold_qty'),
    financeRows('wholesale_consignment_sales','x.qty,x.amount'),
    modern?scoped('wholesale_order_items','x.shipped_qty,x.returned_qty'):[],
    modern?rows(db,`SELECT s.order_id,COUNT(*) pending FROM wholesale_shipments s JOIN wholesale_orders o ON o.id=s.order_id WHERE ${scope.sql} AND o.workflow_version=2 AND NOT EXISTS(SELECT 1 FROM wholesale_customer_receipts r WHERE r.shipment_id=s.id AND r.revoked_at IS NULL) GROUP BY s.order_id`,scope.args):[]
  ]);
  const workflows=new Map(workflowList.map(w=>[w.order_id,w])),released=new Set(releaseList.map(r=>r.order_id));
  const receipts=new Map(receiptCounts.map(r=>[r.order_id,Number(r.pending)]));
  const [payments,returns,confirmed,quantities]=[moneyList,returnList,soldList,quantityList].map(groupOrderRows);
  const reviewing=hasPermission(actor.role,'wholesale.review')&&orders.some(o=>isModernOrder(o)&&o.status==='pending');
  const orderPricing=groupOrderRows(reviewing?await pendingOrderPrices(db,scope,today):[]);
  const stockReviews=reviewing?await latestStockReviews(db,scope):new Map();
  for(const o of orders){
    const backs=returns.get(o.id)||[],sold=confirmed.get(o.id)||[];
    const current=settlement(o,payments.get(o.id)||[],backs,sold);
    if(financial&&(current.refundDue>0||current.invoiced>current.payable)){
      const detail=[o.order_no];
      if(current.refundDue>0)detail.push('待退款 IDR '+current.refundDue.toLocaleString('en-US'));
      if(current.invoiced>current.payable)detail.push('发票待冲销 IDR '+(current.invoiced-current.payable).toLocaleString('en-US'));
      tasks.push({level:'red',title:'核对订单退款与发票',detail:detail.join(' · '),tab:o.distributor_order?'distribution':'wholesale',entity:o.id,view:'orders'});
    }
    if(['cancelled','rejected'].includes(o.status))continue;
    if(isModernOrder(o)){
      const w=workflows.get(o.id),r=released.has(o.id),releaseReady=!releaseEligibility(o,w,current);
      let title='';
      if(o.status==='pending'&&reviewing&&actor.id!==o.creator_id&&actor.id!==(o.service_user_id||o.sales_user_id)){
        const lines=orderPricing.get(o.id)||[];
        if(!lines.some(line=>line.needsPricing))title='审核线下订单库存与价格';
        else{
          const reviewed=new Set(stockReviews.get(o.id)?.lines.map(line=>line.sku));
          if(lines.some(line=>!line.needsPricing&&!reviewed.has(line.review.sku)))title='预审已核价商品库存';
        }
      }
      else if(['approved','packing','partial'].includes(o.status)){
        if(!w?.customer_confirmed_at&&actor.id===(o.service_user_id||o.sales_user_id))title='联系客户确认订单与付款约定';
        else if(w?.customer_confirmed_at&&(!r||!releaseReady)&&(['财务','管理员'].includes(actor.role)||(actor.id===o.supply_user_id&&w.settlement_mode!=='prepaid')))title=r?'放货条件已变化，重新核对到账或结算依据':'核对到账或结算依据并生成放货指令';
        else if(r&&releaseReady&&!o.warehouse_user_id&&actor.id===o.logistics_user_id)title='按正式出库指令派仓';
        else if(r&&releaseReady&&o.warehouse_user_id===actor.id)title=w?.packed_at?'核对照片与运单后确认实际发货':'按派仓指令打包并上传照片';
        if(w?.reservation_expires_at<stamp()&&[o.supply_user_id,o.logistics_user_id].includes(actor.id))title='核对到期锁库及未付款订单';
      }
      if(o.due_date&&o.due_date<today&&!["pending","rejected","cancelled"].includes(o.status)&&(isDispatchCoordinator(actor)||["管理员","财务"].includes(actor.role)||actor.id===(o.service_user_id||o.sales_user_id))){
        const remaining=(quantities.get(o.id)||[]).reduce((n,i)=>n+i.shipped_qty-i.returned_qty,0)-consignmentSold(sold,backs);
        if(current.outstanding>0||w?.settlement_mode==='consignment'&&remaining>0)tasks.push({level:'red',title:w?.settlement_mode==='consignment'?'跟进寄卖到期对账与客户余货':'跟进本人客户账期逾期回款',detail:o.order_no,tab:o.distributor_order&&actor.role!=='供应链'?'distribution':'wholesale',entity:o.id,view:'orders'});
      }
      const responsible=actor.id===(o.service_user_id||o.sales_user_id),receiptPending=receipts.get(o.id)||0;
      if(responsible&&receiptPending)tasks.push({level:'amber',title:'确认线下订单客户签收',detail:`${o.order_no} · ${receiptPending} 批待确认；签收不代表回款`,tab:o.distributor_order?'distribution':'wholesale',entity:o.id,view:'orders'});
      if(responsible&&current.outstanding>0&&w?.customer_confirmed_at&&(!o.due_date||o.due_date>=today)&&['approved','packing','partial','completed','closed'].includes(o.status))tasks.push({level:'amber',title:w.settlement_mode==='prepaid'?'跟进客户付款及财务到账核销':'跟进客户约定回款',detail:`${o.order_no}${o.due_date?' · 约定 '+o.due_date:''}；以财务实际到账为准`,tab:o.distributor_order?'distribution':'wholesale',entity:o.id,view:'orders'});
      if(title)tasks.push({level:o.status==='pending'?'red':'amber',title,detail:o.order_no,tab:o.distributor_order&&actor.role!=='供应链'?'distribution':'wholesale',entity:o.id,view:'orders'});
      continue;
    }
    if(hasPermission(actor.role,"wholesale.approve")&&o.status==="pending"&&o.creator_id!==actor.id&&(o.service_user_id||o.sales_user_id)!==actor.id)tasks.push({level:"red",title:"审批线下出库",detail:o.order_no,tab:o.distributor_order&&actor.role!=="供应链"?"distribution":"wholesale",entity:o.id,view:"orders"});
    if(actor.id===o.supply_user_id&&["approved","packing","partial"].includes(o.status))tasks.push({level:"amber",title:"安排线下打包发货",detail:o.order_no,tab:o.distributor_order&&actor.role!=="供应链"?"distribution":"wholesale",entity:o.id,view:"orders"});
  }
  if(canManagePrices(actor)&&mode==='headquarters'){
    const queue=(await wholesalePricingQueue(db)).filter(r=>r.needsPricing);
    if(queue.length)tasks.push({level:'amber',title:'核对印尼批发报价',detail:queue.length+' 个 SKU',tab:'wholesale',view:'catalog',entity:'@pricing'});
  }
  const priceRequests=await readPriceRequests(db,actor);
  const pending=priceRequests.filter(r=>r.status==='pending'&&r.sales_user_id!==actor.id);
  if(actor.role==='管理员'&&pending.length)tasks.push({level:'red',title:'审批批发特价申请',detail:String(pending.length),tab:'wholesale',view:'catalog'});
  const approved=priceRequests.filter(r=>r.sales_user_id===actor.id&&r.status==='approved'&&!r.used_order_id&&r.valid_until>=today);
  if(approved.length)tasks.push({level:'amber',title:'特价已批准，可申请出库',detail:String(approved.length),tab:'wholesale',view:'catalog'});
  return tasks;
}

export async function wholesaleSalesSummary(db,actor,from,to,today=to){
  if(!['管理员','财务','供应链','运营主管'].includes(actor.role))return {todayQty:0,periodQty:0,topSkus:[]};
  const events=await rows(db,offlineSalesSql,[from,today,from,today,from,today]);
  const bySku=new Map();for(const e of events)if(e.date<=to)bySku.set(e.sku,(bySku.get(e.sku)??0)+e.qty);
  return {todayQty:events.filter(e=>e.date===today).reduce((s,e)=>s+e.qty,0),periodQty:[...bySku.values()].reduce((s,n)=>s+n,0),topSkus:[...bySku].map(([sku,qty])=>({site:'印尼',channel:'线下分销',sku,qty}))};
}

// Revalidate quotes without fetching the order, inventory and finance workspaces.
// Read the latest price before testing its status so a withdrawal cannot revive an older quote.
export async function readWholesaleQuote(db,actor){
  permission(actor,'wholesale.create');
  const date=indonesiaDate();
  const products=await rows(db,`SELECT s.sku,s.name,p.version,p.status,p.standard_price,p.valid_until,
    ${mainImageIdForSkuSql} AS photoId
    FROM sku_settings s JOIN wholesale_prices p ON p.sku=s.sku AND p.version=(
      SELECT MAX(v.version) FROM wholesale_prices v WHERE v.sku=s.sku
    ) WHERE p.status='published' AND p.valid_until>=? ORDER BY s.sku`,[date]);
  return {date,actorId:actor.id,products:products.map(row=>{
    const {version,standardPrice,validUntil}=publicPrice(row,date);
    return {sku:row.sku,name:row.name,version,standardPrice,validUntil,photoId:row.photoId};
  })};
}

export function applyPendingPricing(o,prices=[],snapshots=[],stockReview=null){
  o.priceSnapshots=snapshots;
  o.pricingReview=prices.map(line=>line.review);
  o.stockReview=stockReview;
  o.pendingPriceSkus=prices.filter(line=>line.needsPricing).map(line=>line.review.sku);
  const proposed=new Set(o.priceSnapshots.filter(p=>p.phase==='request'&&p.status==='pending_pricing').map(p=>p.item_id));
  o.priceResolvedSkus=prices.filter(line=>!line.needsPricing&&proposed.has(line.itemId)).map(line=>line.review.sku);
  // Keep the proposal on the order. It is not a debt or an invoice basis.
  if(o.status==='pending'&&(proposed.size||o.pendingPriceSkus.length)){
    const status=o.pendingPriceSkus.length?'待核价':'待审批';
    Object.assign(o,{payable:0,outstanding:0,invoiceRemaining:0,paymentStatus:status,invoiceStatus:o.invoice_required?status:o.invoiceStatus});
  }
}

export async function readWholesale(db,actor,month,businessScope=''){
  actor=await executionActor(db,actor);
  if(!canWholesale(actor))fail(403,"当前账号无权使用印尼线下批发");
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month>indonesiaDate().slice(0,7))fail(400,"请选择当前或过去的有效月份");
  const baseScope=visibleScope(actor),scope={...baseScope,sql:baseScope.sql+(businessScope==='distribution'?' AND EXISTS(SELECT 1 FROM distributor_orders d WHERE d.order_id=o.id)':'')},orderRows=await rows(db,`SELECT o.*,EXISTS(SELECT 1 FROM distributor_orders d WHERE d.order_id=o.id) distributor_order,u.name sales_name,v.name supply_name FROM wholesale_orders o LEFT JOIN users u ON u.id=o.sales_user_id LEFT JOIN users v ON v.id=o.supply_user_id WHERE ${scope.sql} ORDER BY o.created_at DESC`,scope.args);
  const scopedRows=(table,orderExpr="x.order_id")=>rows(db,`SELECT x.* FROM ${table} x JOIN wholesale_orders o ON o.id=${orderExpr} WHERE ${scope.sql}`,scope.args);
  const [items,allocations,shipments,shipmentItems,entries,returns,files,users,stockRaw]=await Promise.all([
    scopedRows("wholesale_order_items"),rows(db,`SELECT x.* FROM wholesale_allocations x JOIN wholesale_order_items i ON i.id=x.order_item_id JOIN wholesale_orders o ON o.id=i.order_id WHERE ${scope.sql}`,scope.args),scopedRows("wholesale_shipments"),rows(db,`SELECT x.* FROM wholesale_shipment_items x JOIN wholesale_shipments s ON s.id=x.shipment_id JOIN wholesale_orders o ON o.id=s.order_id WHERE ${scope.sql}`,scope.args),scopedRows("wholesale_finance_entries"),scopedRows("wholesale_returns"),rows(db,`SELECT x.* FROM wholesale_files x JOIN wholesale_orders o ON o.id=x.order_id WHERE ${scope.sql} AND (x.purpose='shipment' OR ?=1)`,[...scope.args,hasPermission(actor.role,"wholesale.finance")?1:0]),rows(db,"SELECT id,name,role,site,channel FROM users WHERE active=1 AND (role IN ('管理员','供应链','销售') OR (role='海运' AND EXISTS(SELECT 1 FROM execution_grants eg WHERE eg.user_id=users.id AND eg.capability='dispatch')) OR (role='运营' AND site='印尼')) ORDER BY role,name"),rows(db,"SELECT b.*,s.name product_name FROM inventory_balances b LEFT JOIN sku_settings s ON s.sku=b.sku WHERE b.site='印尼' AND b.channel IN ('TikTok','Shopee') ORDER BY b.sku,b.channel")]);
  const stock=await currentInventory(db,stockRaw);
  const customers=await rows(db,`SELECT c.*,owner.name AS owner_name,COALESCE(l.version,0) distributor_version,l.token_hash IS NOT NULL distributor_active FROM wholesale_customers c LEFT JOIN users owner ON owner.id=c.sales_user_id LEFT JOIN distributor_links l ON l.customer_id=c.id WHERE ${(isDispatchCoordinator(actor)||["管理员","财务"].includes(actor.role))?"1=1":actor.role==="供应链"?`EXISTS (SELECT 1 FROM wholesale_orders o WHERE o.customer_id=c.id AND ${baseScope.sql})`:"c.sales_user_id=?"} ORDER BY c.name`,(isDispatchCoordinator(actor)||["管理员","财务"].includes(actor.role))?[]:actor.role==="供应链"?baseScope.args:[actor.id]);
  const [consignmentSales,customerReceipts]=await Promise.all([scopedRows("wholesale_consignment_sales"),scopedRows("wholesale_customer_receipts")]);
  const orders=orderRows.map(o=>{const ownEntries=entries.filter(e=>e.order_id===o.id),ownReturns=returns.filter(r=>r.order_id===o.id);const ownConsignment=consignmentSales.filter(r=>r.order_id===o.id);const ownReceipts=customerReceipts.filter(r=>r.order_id===o.id).sort((a,b)=>b.created_at.localeCompare(a.created_at));return {...o,customerReceipts:ownReceipts,customerReceipt:customerReceiptSummary(shipments.filter(s=>s.order_id===o.id),ownReceipts),consignmentSales:ownConsignment,customer:json(o.customer_json,{}),items:items.filter(i=>i.order_id===o.id).map(i=>({...i,allocations:allocations.filter(a=>a.order_item_id===i.id)})),shipments:shipments.filter(s=>s.order_id===o.id).map(s=>({...s,proofs:json(s.proof_json),items:shipmentItems.filter(i=>i.shipment_id===s.id)})),entries:ownEntries,returns:ownReturns,financeFiles:files.filter(f=>f.order_id===o.id&&f.purpose==="finance").map(f=>({id:f.id,name:f.name,content_type:f.content_type,size:f.size,created_at:f.created_at,actor_name:f.actor_name,finance_entry_id:f.finance_entry_id})),files:files.filter(f=>f.order_id===o.id&&f.purpose==="shipment").map(f=>({id:f.id,name:f.name,content_type:f.content_type,size:f.size,created_at:f.created_at})),...settlement(o,ownEntries,ownReturns,ownConsignment)};});
  const [snapshots,livePricing,reviews]=await Promise.all([
    scopedRows('wholesale_price_snapshots'),pendingOrderPrices(db,scope),latestStockReviews(db,scope)
  ]);
  const snapshotsByOrder=groupOrderRows(snapshots),pricesByOrder=groupOrderRows(livePricing);
  for(const o of orders)applyPendingPricing(o,pricesByOrder.get(o.id),snapshotsByOrder.get(o.id),reviews.get(o.id));
  await attachWholesaleWorkflows(db,orders,actor);
  const offsiteLots=await attachOffsite(db,actor,orders,scope,businessScope==='distribution');
  // Aggregate every shipment and return in the requested month, independently of the order list filters.
  const contribution=new Map(),skuMap=new Map(),salesMap=new Map(),daily=new Map(),monthlyOrderIds=new Set();
  let salesAmount=0,quantity=0,transferQty=0,returnAmount=0,returnQty=0;
  const accumulate=(o,item,n,amount,businessDate)=>{
    const customer=contribution.get(o.customer_id)??{id:o.customer_id,name:o.customer.name,amount:0,qty:0,skus:new Set(),orders:new Set()};customer.amount+=amount;customer.qty+=n;customer.skus.add(item.sku);customer.orders.add(o.id);contribution.set(o.customer_id,customer);
    const sku=skuMap.get(item.sku)??{sku:item.sku,name:item.name,amount:0,qty:0,customers:new Set()};sku.amount+=amount;sku.qty+=n;sku.customers.add(o.customer_id);skuMap.set(item.sku,sku);
    const sales=salesMap.get(o.sales_user_id)??{id:o.sales_user_id,name:o.sales_name,amount:0,qty:0,customers:new Set(),skus:new Set()};sales.amount+=amount;sales.qty+=n;sales.customers.add(o.customer_id);sales.skus.add(item.sku);salesMap.set(o.sales_user_id,sales);
    daily.set(businessDate,(daily.get(businessDate)??0)+amount);
  };
  for(const o of orders){for(const s of o.shipments.filter(s=>s.business_date.startsWith(month))){monthlyOrderIds.add(o.id);for(const si of s.items){const item=o.items.find(i=>i.id===si.order_item_id);const amount=o.sale_type==="consignment"?0:si.amount;salesAmount+=amount;quantity+=si.qty;if(s.transfer)transferQty+=si.qty;accumulate(o,item,si.qty,amount,s.business_date);}}
    for(const r of o.returns.filter(r=>r.business_date.startsWith(month))){const amount=o.sale_type==="consignment"?(r.amount/r.qty)*r.consignment_sold_qty:r.amount;returnAmount+=amount;returnQty+=r.qty;accumulate(o,o.items.find(i=>i.id===r.order_item_id),-r.qty,-amount,r.business_date);}}
  for(const o of orders)for(const sale of o.consignmentSales.filter(r=>r.business_date.startsWith(month))){salesAmount+=sale.amount;monthlyOrderIds.add(o.id);accumulate(o,o.items.find(i=>i.id===sale.order_item_id),0,sale.amount,sale.business_date);}
  const net=salesAmount-returnAmount;
  const dashboard={month,salesAmount,returnAmount,netAmount:net,quantity,transferQty,warehouseQty:quantity-transferQty,returnQty,netQty:quantity-returnQty,orderCount:monthlyOrderIds.size,customerCount:contribution.size,skuCount:skuMap.size,
    cashReceived:entries.filter(e=>e.business_date.startsWith(month)).reduce((s,r)=>s+(r.kind==="receipt"?r.amount:["receipt_void","receipt_unallocate"].includes(r.kind)?-r.amount:0),0),cashRefunded:entries.filter(e=>e.business_date.startsWith(month)).reduce((s,r)=>s+(r.kind==="refund"?r.amount:r.kind==="refund_void"?-r.amount:0),0),
    currentOutstanding:orders.reduce((s,o)=>s+o.outstanding,0),currentRefundDue:orders.reduce((s,o)=>s+o.refundDue,0),
    customers:[...contribution.values()].map(c=>({...c,skuCount:c.skus.size,orderCount:c.orders.size,skus:undefined,orders:undefined,contribution:net>0?c.amount/net:null})).sort((a,b)=>b.amount-a.amount),
    skus:[...skuMap.values()].map(s=>({...s,customerCount:s.customers.size,customers:undefined})).sort((a,b)=>b.amount-a.amount),
    salespeople:[...salesMap.values()].map(s=>({...s,customerCount:s.customers.size,skuCount:s.skus.size,customers:undefined,skus:undefined})).sort((a,b)=>b.amount-a.amount),daily:[...daily].sort().map(([date,amount])=>({date,amount}))};
  const checks=await checkWholesale(db,actor,orders);
  const finance=monthlyReconciliation(orders,month,indonesiaDate());
  for(const order of orders)order.financial=orderFinancials(order);
  const bankReceipts=["管理员","财务"].includes(actor.role)?await rows(db,"SELECT b.*,c.name customer_name FROM wholesale_bank_receipts b JOIN wholesale_customers c ON c.id=b.customer_id ORDER BY b.business_date DESC,b.created_at DESC"):[];
  const bankEvents=["管理员","财务"].includes(actor.role)?await rows(db,"SELECT * FROM wholesale_bank_events"):[];
  const refundGroups=[];
  if(!businessScope&&["管理员","财务"].includes(actor.role)){
    const claims=await rows(db,"SELECT reference,customer_id,amount,business_date,parts_json FROM wholesale_refund_claims WHERE json_array_length(parts_json)>1 ORDER BY created_at DESC");
    const reversed=new Set([...entries,...bankEvents].map(e=>e.reverses_id).filter(Boolean));
    const grouped=new Set();
    for(const {parts_json,...claim} of claims){
      const parts=json(parts_json);
      for(const part of parts)if(part.entryId)grouped.add(part.entryId);
      if(!parts.some(part=>reversed.has(part.entryId||part.eventId)))refundGroups.push({...claim,parts});
    }
    for(const entry of entries)if(grouped.has(entry.id))entry.groupRefund=true;
    dashboard.cashReceived=entries.filter(e=>!e.bank_receipt_id&&e.business_date.startsWith(month)).reduce((s,e)=>s+(e.kind==='receipt'?e.amount:e.kind==='receipt_void'?-e.amount:0),0)+bankReceipts.filter(e=>e.business_date.startsWith(month)).reduce((s,e)=>s+e.amount,0)-bankEvents.filter(e=>e.kind==='receipt_void'&&e.business_date.startsWith(month)).reduce((s,e)=>s+e.amount,0);
    checks.issues.push(...refundWarnings(entries,bankEvents));
    dashboard.cashRefunded+=bankEvents.filter(e=>e.business_date.startsWith(month)).reduce((s,e)=>s+(e.kind==='refund'?e.amount:e.kind==='refund_void'?-e.amount:0),0);
  }
  const periods=await rows(db,"SELECT month,status,version,note,actor_id,updated_at FROM wholesale_finance_periods ORDER BY month DESC");
  const catalog=await readCatalog(db,actor,stock);
  catalog.requests=await readPriceRequests(db,actor);
  if(!businessScope&&(hasPermission(actor.role,'wholesale.create')||hasPermission(actor.role,'wholesale.review')))
    await addTransferLimits(db,catalog.products,customers);
  const revisionLogs=await rows(db,`SELECT a.detail_json,a.actor_name,a.created_at FROM audit_logs a
    WHERE a.action='wholesale.order.revised' AND EXISTS (
      SELECT 1 FROM wholesale_orders o WHERE o.id IN (a.entity_id,CASE WHEN json_valid(a.detail_json) THEN json_extract(a.detail_json,'$.replacementOrderId') END)
      AND (${scope.sql})) ORDER BY a.created_at`,scope.args);
  const revisionDetails=revisionLogs.map(r=>({...json(r.detail_json,{}),actorName:r.actor_name,createdAt:r.created_at}));
  for(const o of orders)o.revisions=revisionDetails.filter(r=>r.originalOrderId===o.id||r.replacementOrderId===o.id);
  const outboundDirectory=hasPermission(actor.role,"wholesale.ship")||isDispatchCoordinator(actor)?await outboundDirectoryD1(db):undefined;
  return {offsiteLots,outboundDirectory,catalog,actor,month,orders,customers,users,stock,bankReceipts,bankEvents,refundGroups,periods,skus:await rows(db,"SELECT sku,name FROM sku_settings ORDER BY sku"),dashboard,finance,checks};
}

async function checkWholesale(db,actor,orders){
  const issues=[];
  for(const o of orders){
    if(o.site!=="印尼")issues.push({order:o.order_no,type:"国家隔离异常"});
    if(o.total_qty!==o.items.reduce((s,i)=>s+i.qty,0)||o.total_amount!==o.items.reduce((s,i)=>s+i.qty*i.unit_price,0))issues.push({order:o.order_no,type:"订单明细合计不一致"});
    for(const i of o.items){if(["approved","packing","partial","completed"].includes(o.status)&&i.allocations.reduce((s,a)=>s+a.qty,0)+(o.transfers.find(t=>t.itemId===i.id)?.remaining||0)!==i.qty)issues.push({order:o.order_no,type:`${i.sku}库存分配不守恒`});
      const shipped=o.shipments.flatMap(s=>s.items).filter(si=>si.order_item_id===i.id).reduce((s,si)=>s+si.qty,0);if(shipped!==i.shipped_qty)issues.push({order:o.order_no,type:`${i.sku}发货明细与累计不一致`});}
    if(o.status==="completed"&&o.items.some(i=>i.shipped_qty!==i.qty))issues.push({order:o.order_no,type:"未足量发货却已完成"});
    if(o.due_date&&o.due_date<indonesiaDate()&&o.outstanding>0&&!["pending","rejected","cancelled"].includes(o.status))issues.push({order:o.order_no,type:"回款逾期"});
    if(o.workflow?.mode==="consignment"&&o.due_date&&o.due_date<indonesiaDate()&&o.items.some(i=>i.shipped_qty-i.returned_qty-consignmentSold(o.consignmentSales,o.returns,i.id)>0))issues.push({order:o.order_no,type:"寄卖到期，客户余货与结算待核对"});
    if(o.refundDue>0)issues.push({order:o.order_no,type:"存在待退款余额"});
  }
  // Global reconciliation is restricted to administrators; sales never receive other owners' records.
  if(actor.role==="管理员"){
    const stock=await rows(db,"SELECT b.*,COALESCE((SELECT SUM(a.qty-a.shipped_qty-a.released_qty) FROM wholesale_allocations a JOIN wholesale_order_items i ON i.id=a.order_item_id JOIN wholesale_orders o ON o.id=i.order_id WHERE o.site=b.site AND a.channel=b.channel AND i.sku=b.sku),0) wh_reserved FROM inventory_balances b WHERE b.site='印尼'");
    for(const s of stock){if(s.reserved_qty<s.wh_reserved)issues.push({order:s.sku,type:`${s.channel}预留余额少于线下订单锁定量`});if(s.qty<s.reserved_qty)issues.push({order:s.sku,type:`${s.channel}可售账面少于预留，请先处理销售或盘点差异`});}
    const bad=await rows(db,"SELECT s.shipment_no FROM wholesale_shipments s LEFT JOIN (SELECT shipment_id,SUM(qty) qty FROM wholesale_shipment_items GROUP BY shipment_id) i ON i.shipment_id=s.id LEFT JOIN (SELECT reference_id,-SUM(qty_delta) qty FROM inventory_movements WHERE movement_type='线下批发出库' GROUP BY reference_id) m ON m.reference_id=s.id LEFT JOIN (SELECT shipment_id,SUM(qty) qty FROM wholesale_transfer_shipments GROUP BY shipment_id) t ON t.shipment_id=s.id WHERE COALESCE(i.qty,0)<>COALESCE(m.qty,0)+COALESCE(t.qty,0)");for(const s of bad)issues.push({order:s.shipment_no,type:"发货数量与库存扣减流水不一致"});
  }
  return {checkedAt:stamp(),scope:actor.role==="管理员"?"全部印尼线下订单及库存流水":"本人可见订单",issues};
}
