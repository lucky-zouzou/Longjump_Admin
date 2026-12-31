// QERP order.html §§1.8–1.9. Both endpoints return an unpaged result for
// explicit ERP numbers. Only §1.8 takes CSV, §1.9 takes a JSON array.
const source='QUERY_SKU_SOURCE_ORDER',pickup='QUERY_ORDER_PICK_UP_STATUS';
export const orderServices=Object.freeze({[source]:'salesOrder',[pickup]:'salesOrder'});

const text=x=>typeof x==='string'&&x.length<=255&&!/\p{Cc}/u.test(x)?x.trim():'';
const id=x=>Number.isSafeInteger(x)&&x>0?String(x):text(x);
const qty=x=>(typeof x==='number'||typeof x==='string')&&/^\d+(?:\.0+)?$/.test(String(x))&&
 Number.isSafeInteger(+x)&&+x>0?+x:null;
const fail=(message,code='INVALID_ORDER_DETAIL')=>{throw Object.assign(Error(message),{status:502,code});};

function batches(orders,shops){
 const directory=new Map(shops.filter(s=>s.active!==0).map(s=>[id(s.id),s]));
 const seen=new Set(),chunks=[];
 let chunk=new Map(),length=0;
 for(const order of orders){
  if(order.isDeleted&&order.isDeleted!=='0')continue;
  const orderNumber=text(order.orderNumber),shopId=id(order.shopId),shop=directory.get(shopId);
  if(!shopId||!shop||!text(shop.name)||(order.shop&&text(order.shop)!==shop.name))
   fail('千易原订单所属店铺不一致','UNEXPECTED_SHOP');
  if(!orderNumber||orderNumber!==order.orderNumber||orderNumber.includes(',')||orderNumber.length>50||seen.has(orderNumber))
   fail('千易原订单编号无效或重复','INVALID_ORDER_IDS');
  if(chunk.size>=50||length+orderNumber.length+1>2000){
   chunks.push(chunk);chunk=new Map();length=0;
  }
  length+=orderNumber.length+(chunk.size?1:0);
  seen.add(orderNumber);
  chunk.set(orderNumber,{order,base:{shopId,shop:shop.name,orderNumber,onlineOrderNumber:id(order.onlineOrderNumber)}});
 }
 if(chunk.size)chunks.push(chunk);
 return chunks;
}

async function loadOrders({c,orders,shops},service,project){
 const rows=[];
 for(const chunk of batches(orders,shops)){
  const numbers=[...chunk.keys()];
  const response=await c.query(service,{orderNumbers:service===source?numbers.join(','):numbers});
  if(!Array.isArray(response?.result)||response.hasMore===true||
   (response.total!=null&&String(response.total)!==String(response.result.length)))
   fail('千易订单查询结果不完整','INCOMPLETE_ORDER_DETAIL');
  const found=new Map();
  for(const record of response.result){
   // A response without an ERP number cannot be assigned by row position.
   // Unanswered requests receive an explicit issue; other orders remain usable.
   if(!text(record?.orderNumber))continue;
   const entry=chunk.get(record?.orderNumber);
   if(!entry||found.has(record.orderNumber))fail('千易返回范围外订单或重复订单','UNEXPECTED_ORDER');
   const {base}=entry;
   // The source order often carries only a shop name. The pickup response
   // normally has neither shop field, so the unique requested ID is essential.
   if((record.shopId!=null&&id(record.shopId)!==base.shopId)||
     (record.shop&&text(record.shop)!==base.shop)||
     (record.onlineOrderNumber&&base.onlineOrderNumber&&id(record.onlineOrderNumber)!==base.onlineOrderNumber))
    fail('千易返回的店铺或线上单号与订单不符','UNEXPECTED_SHOP');
   found.set(record.orderNumber,record);
  }
  for(const [number,entry] of chunk)rows.push(...project(entry,found.get(number)));
 }
 return rows;
}

function pickupRows({base},record){
 const isPicked=typeof record?.isPicked==='boolean'?record.isPicked:null;
 const status=text(record?.status);
 return [{...base,trackingNumber:text(record?.trackingNumber),status,isPicked,
  pickupStatus:isPicked===null?'待核实':isPicked?'已揽收':'未揽收',
  issue:!record?'未返回订单揽收记录':!status?'未返回订单状态':isPicked===null?'未返回明确揽收状态':''}];
}

// Operate on the exact scaled integers for the received decimal, not a
// rounded catalogue price. Preserve the three original currencies separately.
function charge(value,unit,quantity){
 const currency=/^[A-Z]{3}$/.test(text(unit))?text(unit):'';
 const match=['number','string'].includes(typeof value)&&/^(\d{1,16})(?:\.(\d{1,8}))?$/.exec(String(value));
 if(!match)return {price:null,currency,amount:null};
 const fraction=match[2]||'',scale=10**fraction.length;
 const n=Number(match[1]+fraction);
 if(!Number.isSafeInteger(n))return {price:null,currency,amount:null};
 const amount=currency&&quantity&&Number.isSafeInteger(n*quantity)?n*quantity/scale:null;
 return {price:n/scale,currency,amount};
}

function sourceRows(base,line){
 const parts=line.sourceOrderList;
 if(!Array.isArray(parts)||!parts.length)return [{...base,issue:'未返回原始业务单'}];
 const seen=new Set();
 let total=0;
 const rows=[];
 for(const part of parts){
  const type=text(part?.type),businessNumber=id(part?.businessNumber),quantity=qty(part?.quantity);
  const key=JSON.stringify([type,businessNumber]);
  if(!type||!businessNumber||seen.has(key)||!quantity)
   return [{...base,issue:'业务单号、类型或占用数量缺失，或同一业务单重复'}];
  seen.add(key);total+=quantity;
  const row={...base,type,businessNumber,quantity,issue:''};
  for(const k of ['purchase','firstLeg','transfer']){
   const value=part[k+'Price'],unit=part[k+'PriceUnit'];
   const {price,currency,amount}=charge(value,unit,quantity);
   row[k+'Price']=price;row[k+'PriceUnit']=currency;row[k+'Amount']=amount;
   if(amount==null&&(k==='purchase'||value!=null||unit))row.issue='来源单价或币种待核对';
  }
  rows.push(row);
 }
 if(total!==base.lineQty)return [{...base,issue:'原始业务单占用数量与订单明细不符'}];
 return rows;
}

function costRows({base,order},record){
 if(!record)return [{...base,issue:'未返回订单成本来源'}];
 if(!record.shop&&!record.shopId)return [{...base,issue:'成本来源未返回店铺，无法核对归属'}];
 const info={...base,onlineOrderNumber:base.onlineOrderNumber||id(record.onlineOrderNumber),
  warehouseId:id(record.warehouseId),warehouse:text(record.warehouse)};
 if(!Array.isArray(record.skuList)||!record.skuList.length||!order.skuList?.length)
  return [{...info,issue:'订单缺少商品行，无法核对成本'}];
 // The sales read requests excludeCombineSkuList. Here the same children
 // are nested, so index the leaves only and never charge the parent too.
 const leaves=new Map();
 for(const item of record.skuList){
  const children=Array.isArray(item?.subSkuList)&&item.subSkuList.length;
  for(const line of children?item.subSkuList:[item]){
   const lineId=id(line?.orderSkuId);
   if(!lineId||leaves.has(lineId)||line.subSkuList?.length)
    return [{...info,issue:'成本来源商品行重复、缺编号或存在多层组合品'}];
   leaves.set(lineId,{line,parent:children?text(item.sku):''});
  }
 }
 const rows=[];
 for(const original of order.skuList){
  const orderSkuId=id(original.orderSkuId),sku=text(original.sku),lineQty=qty(original.quantity);
  const {line,parent}=leaves.get(orderSkuId)||{};
  if(!line||!sku||!lineQty||sku!==text(line.sku)||lineQty!==qty(line.quantity)||
     (original.sourceCombinedSku&&text(original.sourceCombinedSku)!==parent))
   return [{...info,issue:'订单与成本来源的商品行、SKU、组合品或数量不一致'}];
  leaves.delete(orderSkuId);
  const fields={...info,orderSkuId,sku,lineQty,sourceCombinedSku:parent};
  rows.push(...sourceRows(fields,line));
 }
 return leaves.size?[{...info,issue:'成本来源含多余商品行'}]:rows;
}

const identity={orderNumber:'ERP 单号',shop:'店铺',onlineOrderNumber:'线上单号',shopId:'店铺 ID'};
export const orderFeeds=[
 {key:'orderCost',label:'订单原始业务成本',load:ctx=>loadOrders(ctx,source,costRows),
  columns:{orderNumber:'ERP 单号',sku:'SKU',businessNumber:'原始业务单号',quantity:'占用数量',purchaseAmount:'采购金额',purchasePriceUnit:'采购币种',
   shop:'店铺',onlineOrderNumber:'线上单号',shopId:'店铺 ID',orderSkuId:'商品行 ID',sourceCombinedSku:'所属组合品',lineQty:'订单行数量',type:'来源类型',
   purchasePrice:'采购单价',
   firstLegPrice:'头程单价',firstLegPriceUnit:'头程币种',firstLegAmount:'头程金额',
   transferPrice:'调拨单价',transferPriceUnit:'调拨币种',transferAmount:'调拨金额',
   warehouseId:'仓库 ID',warehouse:'仓库',issue:'待核原因'}},
 {key:'orderPickup',label:'订单揽收状态',load:ctx=>loadOrders(ctx,pickup,pickupRows),
  columns:{...identity,trackingNumber:'运单号',status:'订单状态',pickupStatus:'揽收状态',issue:'待核原因'}},
];
