// https://open.qianyierp.com/zh-CN/erp/purchase.html §§1.1, 1.3
// https://open.qianyierp.com/zh-CN/erp/logistics.html §§1.1, 1.3, 1.4
// The two LRG identifiers are spelled this way by QERP. No write or push services.
export const supplyServices=Object.freeze({
 QUERY_PURCHASE_ORDER_LIST:'purchase',
 QUERY_PURCHASE_PLAN_LIST:'purchase',
 QUERY_FIRST_LEG_ORDER_LIST:'firstLeg',
 QUERY_FIRST_LRG_TRACKING_PACKAGE:'firstLeg',
 QUERY_FIRST_LRG_LOGISTICS:'firstLeg',
});

function invalid(message='千易供应单据字段异常，本次未覆盖上次完整数据'){
 throw Object.assign(new Error(message),{status:502,code:'INVALID_SUPPLY'});
}
function token(value,required=false){
 if(value==null||value==='')return required?invalid():null;
 if(typeof value!=='string'&&!Number.isSafeInteger(value))invalid();
 const text=String(value).trim();
 if(text.length>256||/\p{Cc}/u.test(text))invalid();
 return text||(required?invalid():null);
}
function amount(value,whole=false){
 if(value==null||value==='')return null;
 if(typeof value!=='number'&&(typeof value!=='string'||!/^[-+]?\d+(?:\.\d+)?$/.test(value.trim())))invalid();
 const n=Number(value);
 if(!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER||whole&&(!Number.isSafeInteger(n)||n<0))invalid();
 return n;
}
const qty=n=>amount(n,true);
function active(row){
 if(!row||typeof row!=='object'||Array.isArray(row))invalid();
 if(row.isDeleted===1||row.isDeleted==='1'||row.isDeleted===true)return false;
 if(row.isDeleted==null||[0,'0',false].includes(row.isDeleted))return true;
 invalid();
}
function validateRows(rows,identity){
 if(!Array.isArray(rows))invalid();
 const seen=new Set();
 return rows.filter(row=>{
  if(!active(row))return false;
  const key=identity(row);
  if(seen.has(key))invalid('千易供应单据标识重复，可能存在翻页变动，请重试');
  seen.add(key);
  return true;
 });
}
// Preserve each source line. A document can contain the same SKU from multiple
// inbound lots. Never use a SKU as the identity of a document or a receipt.
function lines(documents,id,fields){
 return validateRows(documents,r=>token(r[id],true)).flatMap(r=>{
  if(!Array.isArray(r.skuList)||!r.skuList.length)invalid();
  return r.skuList.filter(active).map((s,i)=>({
   [id]:token(r[id],true),sku:token(s.sku,true),status:token(r.status,true),
   asnNumber:token(r.asnNumber),customNumber:token(r.customNumber),
   warehouseName:token(r.warehouseName),warehouseId:token(r.warehouseId),
   preReceiveTime:token(r.preReceiveTime),updateTime:token(r.updateTime),...fields(r,s,i),
  }));
 });
}
const dateRange=({from,date})=>({updateTimeFrom:from,updateTimeTo:date});
const timestampRange=({from,date})=>({updateTimeFrom:from+' 00:00:00',updateTimeTo:date+' 23:59:59'});
async function purchase(ctx){
 const docs=await ctx.c.list('QUERY_PURCHASE_ORDER_LIST',dateRange(ctx));
 return lines(docs,'purchaseNumber',(r,s,i)=>({
  purchaseQuantity:qty(s.purchaseQuantity),purchasePrice:amount(s.purchasePrice),
  purchasePriceUnit:token(r.purchasePriceUnit),taxRate:amount(s.taxRate),
  // Freight belongs to the entire purchase, not to each SKU.
  shippingCost:i===0?amount(r.shippingCost):null,transferWarehouseName:token(r.transferWarehouseName),
  transferWarehouseId:token(r.transferWarehouseId),purchaseType:token(r.purchaseType),settlementType:token(r.settlementType),
 }));
}
async function purchasePlan(ctx){
 const docs=await ctx.c.list('QUERY_PURCHASE_PLAN_LIST',timestampRange(ctx));
 return validateRows(docs,r=>token(r.planNumber,true)).flatMap(r=>{
  const numbers=r.purchaseNumberList??[];
  if(!Array.isArray(numbers)||!Array.isArray(r.purchasePlanSkuList)||!r.purchasePlanSkuList.length)invalid();
  const purchaseNumbers=numbers.map(n=>token(n,true)).join('、')||null;
  return r.purchasePlanSkuList.filter(active).map(s=>({
   planNumber:token(r.planNumber,true),sku:token(s.sku,true),status:token(r.status,true),
   planQuantity:qty(s.planQuantity),actualQuantity:qty(s.actualQuantity),
   purchaseNumbers,warehouseName:token(s.warehouseName),warehouseId:token(s.warehouseId),
   planDate:token(s.planDate),displayStatus:token(s.displayStatus),updateTime:token(r.updateTime),
  }));
 });
}
async function firstLeg(ctx){
 const docs=await ctx.c.list('QUERY_FIRST_LEG_ORDER_LIST',dateRange(ctx));
 return lines(docs,'firstLegNumber',(r,s)=>({
  originAsnNumber:token(s.originAsnNumber),destWarehouseName:token(r.destWarehouseName),
  destWarehouseId:token(s.destWarehouseId??r.destWarehouseId),warehouseId:token(s.warehouseId??r.warehouseId),
  expectedQuantity:qty(s.expectedQuantity),receiveQuantity:qty(s.receiveQuantity),
  trackNumber:token(r.trackNumber),carrierName:token(r.carrierName),logisticsName:token(r.logisticsName),
  shippingTime:token(r.shippingTime),preShipTime:token(r.preShipTime),
  // No documented cost currency in this response. Display original values
  // only. Neither amount is an additional charge on top of the other.
  skuCustomCost:amount(s.skuCustomCost),singleCustomCost:amount(s.singleCustomCost),purchasePrice:amount(s.purchasePrice),
 }));
}
async function tracking(ctx){
 // Fetch by update date, including changes on orders shipped before this week.
 // No event text, delivery address or recipient data is requested or retained.
 const rows=await ctx.c.list('QUERY_FIRST_LRG_TRACKING_PACKAGE',{...timestampRange(ctx),returnDetails:false});
 const orders=new Map();
 for(const order of ctx.orders||[]){
  if(!active(order)||!order.orderNumber)continue;
  orders.set(order.orderNumber,orders.has(order.orderNumber)?null:order);
 }
 // The carrier feed is a status lookup, never a quantity or settlement feed.
 // Retain each incomplete row as an unlinked issue. Don't let one missing
 // package number invalidate the unrelated orders in a fully read page set.
 if(!Array.isArray(rows))invalid();
 const packets=new Map(),result=[];
 const field=value=>{
  try{return token(value);}catch(e){if(e.code==='INVALID_SUPPLY')return null;throw e;}
 };
 for(const [index,r] of rows.entries()){
  if(!active(r))continue;
  const orderNumber=field(r.orderNumber),trackingNumber=field(r.trackingNumber);
  const onlineOrderId=field(r.onlineOrderId),status=field(r.status),carrier=field(r.carrier);
  const order=orders.get(orderNumber);
  const issues=[];
  if(!orderNumber)issues.push('系统单号缺失或格式异常');
  if(!trackingNumber)issues.push('物流跟踪号缺失或格式异常');
  if(!status)issues.push('物流状态缺失或格式异常');
  if(!onlineOrderId)issues.push('线上订单号缺失或格式异常');
  if(!carrier&&r.carrier!=null&&r.carrier!=='')issues.push('承运商格式异常');
  if(order===null)issues.push('系统单号对应多笔订单');
  if(order?.onlineOrderNumber&&onlineOrderId&&order.onlineOrderNumber!==onlineOrderId)issues.push('线上订单号不一致');
  const linked=order&&!issues.length;
  const row={orderNumber,onlineOrderId,trackingNumber,carrier,status,
   shopId:linked?field(order.shopId):null,shop:linked?field(order.shop):null,
   sourceRow:index+1,occurrences:1,issue:issues.length?'待核 · '+issues.join('、'):null};
  if(orderNumber&&trackingNumber){
   const id=JSON.stringify([orderNumber,trackingNumber,onlineOrderId]);
   const other=packets.get(id);
   if(other){
    // No timestamp identifies a winner. Keep one unlinked exception, with
    // the original occurrence count, and never infer a delivered status.
    other.occurrences++;
    other.shopId=other.shop=other.status=null;
    if(other.carrier!==carrier)other.carrier=null;
    other.issue='同一订单和运单重复，物流状态待核';
    continue;
   }
   packets.set(id,row);
  }
  result.push(row);
 }
 // A wholly unrecognizable response must not replace a valid prior snapshot.
 if(result.length&&!result.some(r=>r.orderNumber&&r.trackingNumber&&r.status))
  throw Object.assign(new Error('未返回可核对的物流记录'),{status:502,code:'NO_VALID_TRACKING'});
 return result;
}
async function warehouseLogistics({c,text,warehouses=[]}){
 // Unlike the other APIs this takes exactly one warehouse and is not paginated.
 if(typeof text!=='string'||!text.trim()||text.length>160||/\p{Cc}/u.test(text))
  throw Object.assign(new Error('请输入完整的千易仓库名称'),{status:400,code:'WAREHOUSE_REQUIRED'});
 const warehouseName=text.trim();
 if(warehouses.filter(w=>w.status==='UNLOCK'&&w.name===warehouseName).length!==1)
  throw Object.assign(new Error('未唯一匹配启用仓库，请核对千易仓库名称并刷新仓库目录'),{status:400,code:'WAREHOUSE_REQUIRED'});
 const data=await c.query('QUERY_FIRST_LRG_LOGISTICS',{warehouseName});
 const rows=Array.isArray(data)?data:data?.result;
 return validateRows(rows,r=>token(r.id,true)).map(r=>({warehouseName,id:token(r.id,true),logisticsName:token(r.logisticsName,true)}));
}
const baseColumns={status:'状态',asnNumber:'入库单号',customNumber:'参考号',preReceiveTime:'预计到货',updateTime:'更新时间'};
export const supplyFeeds=[
 {key:'supplyPurchase',label:'采购单',load:purchase,columns:{
  purchaseNumber:'采购单号',sku:'SKU',purchaseQuantity:'采购数量',warehouseName:'采购仓',...baseColumns,
  purchasePrice:'采购单价',purchasePriceUnit:'采购币种',taxRate:'税率',shippingCost:'整单运费（仅首行）',
  transferWarehouseName:'中转仓',purchaseType:'采购类型',settlementType:'结算方式',warehouseId:'采购仓 ID',transferWarehouseId:'中转仓 ID',
 }},
 {key:'supplyPurchasePlan',label:'采购计划',load:purchasePlan,columns:{
  planNumber:'采购计划单号',sku:'SKU',planQuantity:'计划采购量',actualQuantity:'实际采购量',status:'计划状态',
  purchaseNumbers:'计划关联采购单',displayStatus:'采购单状态',warehouseName:'采购仓',warehouseId:'采购仓 ID',planDate:'计划交期',updateTime:'更新时间',
 }},
 {key:'supplyFirstLeg',label:'头程单',load:firstLeg,columns:{
  firstLegNumber:'头程单号',sku:'SKU',expectedQuantity:'预计数量',receiveQuantity:'实收数量',destWarehouseName:'目的仓',
  trackNumber:'跟踪号',...baseColumns,originAsnNumber:'原始入库单号',warehouseName:'出货仓',
  carrierName:'服务商',logisticsName:'物流方式',preShipTime:'预计发货',shippingTime:'实际出运',
  skuCustomCost:'整行头程费（原币待核）',singleCustomCost:'单件头程费（原币待核）',purchasePrice:'采购价（原币待核）',
  warehouseId:'出货仓 ID',destWarehouseId:'目的仓 ID',
 }},
 {key:'supplyTracking',label:'物流状态',load:tracking,columns:{
  orderNumber:'系统单号',onlineOrderId:'线上订单号',trackingNumber:'物流跟踪号',status:'状态',carrier:'承运商',shop:'店铺',shopId:'店铺 ID',
  issue:'待核原因',sourceRow:'本次返回顺序',occurrences:'来源条数',
 }},
 {key:'supplyWarehouseLogistics',label:'仓库物流方式',lookup:true,placeholder:'输入完整仓库名',load:warehouseLogistics,columns:{
  warehouseName:'千易仓库名称',logisticsName:'物流方式',id:'物流 ID',
 }},
];
