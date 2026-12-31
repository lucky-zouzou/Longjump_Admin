// Read-only supporting reports. These deliberately do not call any inventory
// posting, takeover or reconciliation code.
// https://open.qianyierp.com/zh-CN/erp/report.html §§1.9–1.10
// https://open.qianyierp.com/zh-CN/erp/inventory.html §§1.6, 1.8–1.9, 1.11–1.12
// https://open.qianyierp.com/zh-CN/erp/asn.html §1.1 (existing QUERY_ASN_LIST)
export const stockReportServices=Object.freeze({
 QUERY_INVENTORY_DAILY_REPORT:'report',QUERY_INVENTORY_AGE:'report',
 QUERY_BATCH_INVENTORY_LIST:'inventory',QUERY_INVENTORY_TRANSFER_LIST:'inventory',
 QUERY_STORAGE_LOCATION_INVENTORY_LIST:'inventory',
 QUERY_SHOPEE_SBS_WHS_ID_LIST:'inventory',QUERY_SHOPEE_SBS_INVENTORY_LIST:'inventory',
});

function fail(message='千易库存报表返回字段异常，请核对授权及数据',code='INVALID_STOCK_REPORT'){
 throw Object.assign(new Error(message),{status:502,code});
}
const shape=x=>x&&typeof x==='object'&&!Array.isArray(x);
function id(x,required=false){
 if(x==null||x==='')return required?fail():null;
 if(typeof x!=='string'&&!Number.isSafeInteger(x))fail();
 const v=String(x).trim();
 if(v.length>256||/\p{Cc}/u.test(v))fail();
 return v||(required?fail():null);
}
function number(x){
 if(x==null||x==='')return null;
 if(typeof x!=='number'&&(typeof x!=='string'||!/^[-+]?\d+(?:\.\d+)?$/.test(x.trim())))fail();
 if(!Number.isFinite(+x)||Math.abs(+x)>Number.MAX_SAFE_INTEGER)fail();
 return +x;
}
const amounts=(r,fields)=>Object.fromEntries(Object.keys(fields).map(k=>[k,number(r[k])]));
function lines(rows,required=false){
 if(!Array.isArray(rows)||required&&!rows.length||!rows.every(shape))fail();
 return rows.filter(r=>!r.isDeleted||r.isDeleted==='0');
}
function unique(){
 const seen=new Set();
 return (...parts)=>{
  const key=JSON.stringify(parts);
  if(seen.has(key))fail('千易库存报表记录重复，请重新同步','DUPLICATE_STOCK_ROW');
  seen.add(key);
 };
}
// Single-warehouse IDs can be missing in older responses. Names must be exact
// and unique. If the response gives both identifiers, they must agree.
function directory({warehouses=[]}){
 const names=new Map(),ids=new Map();
 for(const w of warehouses){
  if(w.status!=='UNLOCK')continue;
  const warehouseName=id(w.name,true),warehouseId=id(w.id,true);
  if(names.has(warehouseName)||ids.has(warehouseId))fail('启用仓库名称或编号重复，请先核对仓库目录');
  const record={warehouseName,warehouseId};
  names.set(warehouseName,record);ids.set(warehouseId,record);
 }
 if(!names.size)fail('未获取到千易启用仓库，请先同步仓库目录','EMPTY_WAREHOUSES');
 return {names:[...names.keys()],resolve(name,code,strict=false){
  const label=id(name),key=id(code);
  if(!label&&!key)fail();
  const w=key?ids.get(key):names.get(label);
  if(w&&label&&w.warehouseName!==label||!w&&names.has(label)||!w&&strict)
   fail('千易库存报表返回的仓库不在查询范围或名称与编号不一致','UNEXPECTED_WAREHOUSE');
  return w;
 }};
}

const movement={
 totalBefore:'期初',inboundQuantity:'入库',outboundQuantity:'出库',totalAfter:'期末',
 goodTotalAfter:'期末良品',defectiveTotalAfter:'期末不良品',shippingQuantityAfter:'期末在途',
 totalCostBefore:'期初成本',inboundCost:'入库成本',outboundCost:'出库成本',totalCostAfter:'期末成本',
 inboundCostDetailPurchaseFee:'入库采购费用',inboundCostDetailFirstLegFee:'入库头程费用',inboundCostDetailTransferFee:'入库调拨费用',
 outboundCostDetailPurchaseFee:'出库采购费用',outboundCostDetailFirstLegFee:'出库头程费用',outboundCostDetailTransferFee:'出库调拨费用',
 costDetailAfterPurchaseFee:'期末采购费用',costDetailAfterFirstLegFee:'期末头程费用',costDetailAfterTransferFee:'期末调拨费用',
 ireturn:'订单退货入库',ipurchase:'采购入库',ifirstLeg:'头程入库',oorder:'订单出库',opurchaseReturn:'采购退货出库',
 countExtra:'盘盈',countMissing:'盘亏',
};
async function daily(ctx){
 const scope=directory(ctx),rows=[],seen=new Set(),check=unique();
 // The API paginates distinct SKUs, not warehouse rows. A page of 200
 // products may contain many more than 200 rows. Do not drop other warehouses.
 const pageSize=200;
 for(let page=1;page<=500;page++){
  const data=await ctx.c.query('QUERY_INVENTORY_DAILY_REPORT',{
   warehouses:scope.names,dateFrom:ctx.from,dateTo:ctx.date,page,pageSize,
  });
  const batch=new Set();
  for(const r of lines(data?.result)){
   const w=scope.resolve(r.warehouseName,r.warehouseId,true),sku=id(r.sku,true);
   if(seen.has(sku))fail('千易进销存跨页出现相同 SKU，请重新同步','DUPLICATE_STOCK_PAGE');
   check(w.warehouseId,sku);
   batch.add(sku);
   rows.push({...w,sku,spu:id(r.spu),currency:id(r.currency),...amounts(r,movement)});
  }
  if(batch.size>pageSize||data.hasMore!==(batch.size===pageSize))
   fail('千易进销存分页标记与商品数不符，未覆盖上次结果','INCOMPLETE_STOCK_PAGE');
  if(!data.hasMore)return rows;
  for(const sku of batch)seen.add(sku);
 }
 fail('千易进销存超出单次查询范围','PAGE_LIMIT');
}
const ageSections={total:'合计',sectionOne:'0–30 天',sectionTwo:'30–60 天',sectionThree:'60–90 天',sectionFour:'90–180 天',sectionFive:'超过 180 天'};
const ageColumns=Object.fromEntries(Object.entries(ageSections).flatMap(([k,label])=>[[k,label+'数量'],[k+'Cost',label+'成本（本位币）']]));
async function age(ctx){
 const scope=directory(ctx),check=unique(),out=[];
 // QERP automatically restricts an unfiltered query to authorized warehouses.
 for(const r of lines(await ctx.c.list('QUERY_INVENTORY_AGE',{showEmpty:0}))){
  const w=scope.resolve(r.warehouseName,r.warehouseId);
  if(!w)continue;
  const sku=id(r.sku,true);
  check(w.warehouseId,sku);
  const row={...w,sku,spu:id(r.spu)};
  for(const k of Object.keys(ageSections)){
   const item=r[k];
   if(item!=null&&!shape(item))fail();
   row[k]=number(item?.total);
   row[k+'Cost']=number(item?.cost);
  }
  out.push({...row,goodTotal:number(r.total?.goodTotal),defectiveTotal:number(r.total?.defectiveTotal)});
 }
 return out;
}
const lotAmounts={total:'总量',available:'可用',allocated:'占用',inventoryAge:'库龄（天）',stockHoldingCost:'库存成本'};
async function batch(ctx){
 const scope=directory(ctx),check=unique(),out=[];
 const result=await ctx.c.list('QUERY_BATCH_INVENTORY_LIST',{receiveTimeFrom:ctx.from,receiveTimeTo:ctx.date,showEmpty:true});
 for(const r of lines(result)){
  const w=scope.resolve(r.warehouseName,r.warehouseId);
  if(!w)continue;
  const sku=id(r.sku,true),storageLocationCode=id(r.storageLocationCode,true),asnReceiveNumber=id(r.asnReceiveNumber,true);
  check(w.warehouseId,sku,storageLocationCode,asnReceiveNumber);
  out.push({...w,sku,storageLocationCode,asnReceiveNumber,businessNumber:id(r.businessNumber),customNumber:id(r.customNumber),
   stockInTime:id(r.stockInTime),currency:id(r.currency),...amounts(r,lotAmounts)});
 }
 return out;
}
function instant(value){
 if(value==null||value==='')return null;
 if(!/^\d{13}$/.test(id(value,true)))fail();
 return new Date(+value).toISOString();
}
async function transfer(ctx){
 const scope=directory(ctx),check=unique(),out=[];
 const result=await ctx.c.list('QUERY_INVENTORY_TRANSFER_LIST',{createTimeFrom:ctx.from+' 00:00:00',createTimeTo:ctx.date+' 23:59:59'});
 for(const r of lines(result)){
  const w=scope.resolve(r.warehouseName,r.warehouseId),dest=scope.resolve(r.destWarehouseName,r.destWarehouseId);
  if(!w||!dest)continue;
  const transferNumber=id(r.transferNumber,true),checkLine=unique();
  check(transferNumber);
  const doc={...w,transferNumber,destWarehouseName:dest.warehouseName,destWarehouseId:dest.warehouseId,
   status:id(r.status,true),type:id(r.type),customNumber:id(r.customNumber),trackNumber:id(r.trackNumber),
   createTime:instant(r.createTime),updateTime:instant(r.updateTime),preReceiveTime:instant(r.preReceiveTime)};
  for(const s of lines(r.skuVOList,true)){
   const lineId=id(s.id,true);
   checkLine(lineId);
   out.push({...doc,lineId,sku:id(s.sku,true),expectedQuantity:number(s.expectedQuantity),receiveQuantity:number(s.receiveQuantity)});
  }
 }
 return out;
}
const receiptAmounts={expectQuantity:'预计数量',receiveQuantity:'累计实收',goodNum:'良品',damageNum:'不良品',
 purchasePrice:'采购价',firstLegPrice:'头程费用',transferPrice:'调拨费用'};
async function asn(ctx){
 const scope=directory(ctx),check=unique(),out=[];
 const result=await ctx.c.list('QUERY_ASN_LIST',{timeType:'STOCK_IN_TIME',timeFrom:ctx.from,timeEnd:ctx.date});
 // ASN quantities are cumulative per SKU. Never add receipt-batch quantities
 // to them or post these rows to the inventory ledger.
 for(const r of lines(result)){
  const w=scope.resolve(r.warehouseName,r.warehouseId);
  if(!w)continue;
  const asnNumber=id(r.asnNumber,true);
  check(w.warehouseId,asnNumber);
  const doc={...w,asnNumber,businessNumber:id(r.businessNumber),customNumber:id(r.customNumber),trackNumber:id(r.trackNumber),
   containerNumber:id(r.containerNumber),stockInTime:id(r.stockInTime),finishTime:id(r.finishTime),type:id(r.type),status:id(r.status,true),
   purchasePriceCurrency:id(r.purchasePriceCurrency),firstLegPriceCurrency:id(r.firstLegPriceCurrency),transferPriceCurrency:id(r.transferPriceCurrency)};
  for(const s of lines(r.asnSkuVOList,true))out.push({...doc,sku:id(s.sku,true),...amounts(s,receiptAmounts)});
 }
 return out;
}
async function location(ctx){
 const scope=directory(ctx),check=unique(),out=[];
 const sku=typeof ctx.text==='string'&&ctx.text.trim();
 if(!sku||sku.length>160||/\p{Cc}/u.test(sku))
  throw Object.assign(new Error('请输入完整 SKU'),{status:400,code:'SKU_REQUIRED'});
 for(let i=0;i<scope.names.length;i+=50){
  const warehouses=scope.names.slice(i,i+50);
  const result=await ctx.c.list('QUERY_STORAGE_LOCATION_INVENTORY_LIST',{warehouses,skuList:[sku],showEmpty:false});
  for(const r of lines(result)){
   const w=scope.resolve(r.warehouse,r.warehouseId,true);
   if(!warehouses.includes(w.warehouseName)||id(r.sku,true)!==sku)fail('库位结果不在查询范围内');
   // QERP's response example uses locationCode, its table uses storageLocationCode.
   const storageLocationCode=id(r.storageLocationCode??r.locationCode,true);
   check(w.warehouseId,sku,storageLocationCode);
   out.push({...w,sku,storageLocationCode,warehouseCode:id(r.warehouseCode),total:number(r.total),available:number(r.available)});
  }
 }
 return out;
}
async function sbsWarehouses({c}){
 const data=await c.query('QUERY_SHOPEE_SBS_WHS_ID_LIST',{});
 if(!Array.isArray(data?.result)||data.hasMore===true)fail();
 const check=unique();
 return data.result.map(v=>{
  const whsId=id(v,true);
  check(whsId);
  return {whsId};
 });
}
const sbsMetrics={sellableQty:'可售',reservedQty:'保留',unsellableQty:'不可售',inTransitPendingPutawayQty:'在途',
 excessStock:'过剩',coverageDays:'预计可售天数',inWhsCoverageDays:'在仓可售天数',sellingSpeed:'日均销量',
 last7Sold:'近 7 天销量',last15Sold:'近 15 天销量',last30Sold:'近 30 天销量',last60Sold:'近 60 天销量',last90Sold:'近 90 天销量',
 stockLevel:'库存水平',qtyOfStockAgeOne:'0–30 天',qtyOfStockAgeTwo:'31–60 天',qtyOfStockAgeThree:'61–90 天',
 qtyOfStockAgeFour:'91–120 天',qtyOfStockAgeFive:'121–180 天',qtyOfStockAgeSix:'超过 180 天'};
async function sbs(ctx){
 const shops=new Map(),check=unique();
 for(const shop of ctx.shops||[]){
  if(shop.channel!=='Shopee'||!shop.active||shop.auth_status&&shop.auth_status!=='NORMAL')continue;
  const name=id(shop.name,true);
  if(shops.has(name))fail('Shopee 店铺重名，无法按名称确认 SBS 库存归属');
  shops.set(name,id(shop.id,true));
 }
 if(!shops.size)return [];
 // Shopee's whsId is not an ERP warehouseId. Never rely on a previous
 // snapshot's IDs or send empty filters (they mean "all" at QERP).
 const allowed=new Set((await sbsWarehouses(ctx)).map(r=>r.whsId));
 if(!allowed.size)return [];
 const records=await ctx.c.list('QUERY_SHOPEE_SBS_INVENTORY_LIST',{shopNames:[...shops.keys()],whsIds:[...allowed]});
 return lines(records).map(r=>{
  const shopName=id(r.shopName,true),whsId=id(r.whsId,true),warehouseItemId=id(r.warehouseItemId,true);
  if(!shops.has(shopName)||!allowed.has(whsId))fail('SBS 库存返回未授权的店铺或仓库','UNEXPECTED_SBS_SCOPE');
  check(shopName,whsId,warehouseItemId);
  // Multiple store listings can point to a single physical item. Keep one
  // quantity per item and show its listing identifiers together.
  const shopSkus=lines(r.shopSkuList??[]).map(s=>id(s.shopItemId,true)+' / '+id(s.shopSkuId,true)).join('、')||null;
  return {whsId,shopName,shopId:shops.get(shopName),warehouseItemId,shopSkus,
   sku:r.matchStatus==='NORMAL'?id(r.systemSku?.sysSkuSku):null,matchStatus:id(r.matchStatus),...amounts(r,sbsMetrics)};
 });
}

const base={warehouseName:'仓库',sku:'SKU',warehouseId:'仓库 ID'};
export const stockReportFeeds=[
 {key:'stockDaily',label:'进销存',load:daily,columns:{...base,spu:'SPU',currency:'账号币种',...movement}},
 {key:'stockAge',label:'库存库龄',load:age,columns:{...base,spu:'SPU',...ageColumns,goodTotal:'良品',defectiveTotal:'不良品'}},
 {key:'stockBatch',label:'近期入库批次库存',load:batch,columns:{...base,asnReceiveNumber:'入库批次',storageLocationCode:'库位',
  ...lotAmounts,currency:'币种',stockInTime:'入库时间',businessNumber:'业务单号',customNumber:'参考号'}},
 {key:'stockTransfer',label:'调拨单（按创建日）',load:transfer,columns:{
  transferNumber:'调拨单号',sku:'SKU',warehouseName:'出货仓',destWarehouseName:'目的仓',status:'状态',type:'调拨类型',
  expectedQuantity:'预计到货',receiveQuantity:'实际到货',customNumber:'参考号',trackNumber:'跟踪号',createTime:'创建时间（UTC）',
  updateTime:'更新时间（UTC）',preReceiveTime:'预计到货时间（UTC）',warehouseId:'出货仓 ID',destWarehouseId:'目的仓 ID',lineId:'明细 ID',
 }},
 {key:'stockAsn',label:'入库单（按最近入库日）',load:asn,columns:{
  asnNumber:'入库单号',...base,status:'状态',type:'类型',stockInTime:'最近入库时间',...receiptAmounts,
  purchasePriceCurrency:'采购价币种',firstLegPriceCurrency:'头程费用币种',transferPriceCurrency:'调拨费用币种',
  businessNumber:'业务单号',customNumber:'参考号',trackNumber:'跟踪号',containerNumber:'货柜号',finishTime:'完成时间',
 }},
 {key:'stockLocation',label:'库位库存',lookup:true,placeholder:'输入完整 SKU',load:location,columns:{
  ...base,storageLocationCode:'库位编码',total:'库存总量',available:'可用',warehouseCode:'仓库编码',
 }},
 {key:'stockSbsWarehouses',label:'Shopee SBS 仓库',load:sbsWarehouses,columns:{whsId:'SBS 仓库编码'}},
 {key:'stockSbs',label:'Shopee SBS 库存',load:sbs,columns:{
  whsId:'SBS 仓库编码',shopName:'店铺',sku:'系统 SKU',matchStatus:'匹配状态',warehouseItemId:'仓库商品 ID',
  ...sbsMetrics,shopSkus:'店铺商品 / SKU ID',shopId:'店铺 ID',
 }},
];
