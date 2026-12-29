export const QIANYI_SITES=Object.freeze({ID:'印尼',MY:'马来西亚',TH:'泰国',PH:'菲律宾',VN:'越南'});
export const QIANYI_CHANNELS=Object.freeze({TIKTOK:'TikTok',SHOPEE:'Shopee'});
export const QIANYI_ZONES=Object.freeze({'印尼':'Asia/Jakarta','马来西亚':'Asia/Kuala_Lumpur','泰国':'Asia/Bangkok','菲律宾':'Asia/Manila','越南':'Asia/Ho_Chi_Minh'});
const pick=(x,keys)=>Object.fromEntries(keys.filter(k=>x[k]!==undefined).map(k=>[k,x[k]]));
const money=x=>typeof x==='number'&&Number.isFinite(x)?x:
 typeof x==='string'&&/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(x.trim())&&Number.isFinite(Number(x))?Number(x):null;
// Cache only the formatter for each supported zone. Dates are recomputed on every call.
const dateFormats=new Map();
export function qianyiDate(value,site='马来西亚'){
 const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
 const timeZone=Object.hasOwn(QIANYI_ZONES,site)?QIANYI_ZONES[site]:'Asia/Shanghai';
 if(!dateFormats.has(timeZone))dateFormats.set(timeZone,new Intl.DateTimeFormat('en-CA',{timeZone}));
 return dateFormats.get(timeZone).format(d);
}
export function qianyiShops(rows){return rows.filter(x=>QIANYI_SITES[x.siteCode]&&QIANYI_CHANNELS[x.platform]&&!x.isDeleted).map(x=>({id:String(x.shopId),name:String(x.name),site:QIANYI_SITES[x.siteCode],channel:QIANYI_CHANNELS[x.platform],currency:String(x.currency||''),active:x.status==='UNLOCK'?1:0,auth_status:String(x.authExpiredStatus||'UNKNOWN')}));}
export function sanitizeQianyiOrder(o){
 const r=pick(o,['orderNumber','onlineOrderNumber','salesRecordNumber','shopId','shop','siteCode','platform','currency','status','onlineStatus','shippingTime','updateTime','isDeleted','isOriginalOrder','parentOrderNumber','subOrderNumberList','totalAmount','freight','waitCollection']);
 r.tag=pick(o.tag||{},['sampleOrder','reShip','split','consolidated','allRefund','partRefund','allReturned','partReturned']);
 r.skuList=Array.isArray(o.skuList)?o.skuList.map(x=>({...pick(x,['orderSkuId','sku','quantity','payAmount','paymentPrice','shippingPrice','sourceCombinedSku']),tag:pick(x.tag||{},['isGift','hasRefund','allReturned']),hasSubSkus:!!x.subSkuList?.length})):[];
 return r;
}
export function sanitizeQianyiReturn(r){return {...pick(r,['shopId','returnNumber','returnSn','orderNumber','onlineOrderNumber','shop','status','type','returnStatus','refundStatus','currency','applyRefundAmount','orderRefundAmount','totalAmount','finishTime','createTime','updateTime','isDeleted']),returnSkuList:(r.returnSkuList||[]).map(s=>pick(s,['sku','quantity','receiveQuantity','refundAmount']))};}
export function sanitizeQianyiSettlement(r){
 // Keep monetary facts and source IDs; buyer, contact, UDF and free-text fields never enter our database.
 const out=pick(r,['id','transactionId','shopId','shopName','shopTimeZone','currency','ordersn','orderId','relatedOrderId','adjustmentId','returnsn','refundsn','skuId','publicId','payoutTime','payoutTimeFormatted','settlementTime','settlementTimeFormatted','updateTime','isDeleted']);
 for(const[k,v]of Object.entries(r))if(/(?:amount|price|fee|commission|tax|discount|refund|rebate|subsidy|compensation|deduction|adjustment|reimbursement|userPay|^vat$|^gst$|^wht$)/i.test(k)&&!/(?:id|name|type|formatted|time|reason)/i.test(k)&&money(v)!==null)out[k]=money(v);
 // Do not coerce a boolean or container to a payment amount.
 if(!['number','string'].includes(typeof r.buyerTotalAmount))delete out.buyerTotalAmount;
 return out;
}
export function qianyiDayGroups(orders,shops,date,excludedSkus=[]){
 const excluded=new Set(excludedSkus);
 const active=shops.filter(s=>s.active),byId=new Map(active.map(s=>[String(s.id),s])),byName=new Map();for(const s of active){if(byName.has(s.name))byName.set(s.name,null);else byName.set(s.name,s);}
 const groups=new Map();for(const s of active){const k=s.site+'|'+s.channel;if(!groups.has(k))groups.set(k,{date,site:s.site,channel:s.channel,shopIds:[],rows:[],issues:[],orderCount:0});groups.get(k).shopIds.push(s.id);if(s.auth_status!=='NORMAL')groups.get(k).issues.push(`店铺授权异常：${s.name}`);}
 const seen=new Set();
 for(const o of orders){
  const items=o.skuList?.filter(x=>!excluded.has(String(x.sku||'').trim()));
  if(o.skuList?.length&&!items.length)continue;
  const s=byId.get(String(o.shopId))||byName.get(o.shop);if(!s)throw Error('千易订单所属店铺无法唯一匹配');
  const g=groups.get(s.site+'|'+s.channel);
  if(o.isDeleted||o.tag?.sampleOrder||o.tag?.reShip)continue;
  if(!o.shippingTime){g.issues.push('部分订单缺实际发货时间');continue;}
  // Epoch timestamps are unambiguous. Reject naive strings rather than guessing a timezone.
  if(typeof o.shippingTime!=='number'&&!/(?:Z|[+-]\d\d:\d\d)$/.test(String(o.shippingTime))){g.issues.push('发货时间缺少时区，待核对');continue;}
  if(qianyiDate(o.shippingTime,s.site)!==date)continue;
  if(o.status!=='SHIPPED'){g.issues.push('发货日内存在非已发货状态的订单，待核对');continue;}
  if(!o.orderNumber||seen.has(s.id+'|'+o.orderNumber)){g.issues.push('订单编号缺失或重复');continue;}seen.add(s.id+'|'+o.orderNumber);g.orderCount++;
  if(!o.skuList?.length){g.issues.push('订单缺 SKU 明细');continue;}
  const ids=new Set();for(const item of items){
   if(item.tag?.isGift)continue;
   const qty=money(item.quantity),sku=String(item.sku||'').trim();
   if(!item.orderSkuId||ids.has(String(item.orderSkuId))||!sku||!Number.isSafeInteger(qty)||qty<=0||item.hasSubSkus){g.issues.push('SKU、数量或组合品明细需核对');continue;}ids.add(String(item.orderSkuId));
   if(!/^[A-Z]{3}$/.test(o.currency||'')){g.issues.push('订单币种缺失');continue;}
   // API payAmount is the LINE total including freight, never multiply it by quantity again.
   g.rows.push({sku,qty,amount:money(item.payAmount),currency:o.currency,shopId:s.id,orderNumber:o.orderNumber,lineId:String(item.orderSkuId)});
  }
 }
 for(const g of groups.values()){
  g.lines=g.rows.map(r=>({...r})).sort((a,b)=>JSON.stringify([a.shopId,a.orderNumber,a.lineId]).localeCompare(JSON.stringify([b.shopId,b.orderNumber,b.lineId])));
  const merged=new Map();for(const row of g.rows){const k=row.sku+'|'+row.currency;if(!merged.has(k))merged.set(k,{sku:row.sku,currency:row.currency,qty:0,amount:0});const r=merged.get(k);r.qty+=row.qty;r.amount=r.amount===null||row.amount===null?null:Math.round((r.amount+row.amount)*10000)/10000;}
  g.rows=[...merged.values()].sort((a,b)=>(a.sku+'|'+a.currency).localeCompare(b.sku+'|'+b.currency));g.shopIds.sort();g.issues=[...new Set(g.issues)];
 }return [...groups.values()];
}
