import {resolveQianyiRows} from '../lib/qianyi-matching.mjs';
import {salesMoneySql} from '../lib/sales-money-quality.mjs';
import {SALES_CURRENCIES} from '../lib/sales-data.mjs';

const key=(...parts)=>JSON.stringify(parts);
const reference=x=>typeof x==='string'&&x.trim()===x&&x.length<=100?x:'';
const refs=o=>[...new Set([reference(o.onlineOrderNumber),reference(o.salesRecordNumber)].filter(Boolean))];
const positive=x=>['number','string'].includes(typeof x)&&/^[0-9]+(?:\.[0-9]{1,4})?$/.test(String(x))&&Number(x)>0&&Number(x)<=1e12?Number(x):null;
const sameMoney=(a,b)=>a==null||b==null?a===b:Math.round(a*10000)===Math.round(b*10000);
const pending=reason=>({reason,amount:null});

// Only a single sale line can take a whole order payment. A net payout,
// catalogue price, currency relabel or pro-rata split is never a sale price.
function paymentFor(o,line,shop,lookup){
 if(!o||!SALES_CURRENCIES.includes(shop.currency)||String(o.shopId)!==shop.id)return pending('订单或店铺币种待核对');
 if(['CANCELLED','CANCELED','TO_RETURN','RETURNED','REFUNDED'].includes(o.onlineStatus)||
   ['partRefund','allRefund','allReturned','partReturned','sampleOrder','reShip'].some(k=>o.tag?.[k])||
   o.skuList.some(l=>l.tag?.hasRefund||l.tag?.allReturned||l.tag?.isGift))
  return pending('订单有取消、退换或赠品标记');
 const ids=refs(o);
 if(ids.some(id=>lookup.duplicate.get(shop.id,id,o.orderNumber)))return pending('同店交易编号对应多个订单');
 if([o.orderNumber,...ids].some(id=>lookup.returned.get(shop.id,id,shop.id,id)))
  return pending('存在关联退货，需复核成交金额');
 if(line.amount!=null&&line.currency===shop.currency&&line.amount>=0)
  return {amount:line.amount,reason:'千易原单行实付'};
 if(o.isDeleted||o.isOriginalOrder===false||o.status!=='SHIPPED'||o.skuList.length!==1||
   o.parentOrderNumber||o.subOrderNumberList?.length||o.tag?.consolidated||o.tag?.split||
   o.skuList[0].sourceCombinedSku||o.skuList[0].hasSubSkus)
  return pending('拆合单或多行商品，不能分摊整单金额');
 // A nonzero total alone is not proof of payment, e.g. COD shipments.
 const orderTotal=o.currency===shop.currency&&line.amount==null?positive(o.totalAmount):null;
 const collected=typeof o.waitCollection==='number'?o.waitCollection===0:
  typeof o.waitCollection==='string'&&/^0(?:\.0+)?$/.test(o.waitCollection);
 const matches=new Map();
 for(const id of ids)for(const t of lookup.transactions.all(shop.id,id,shop.id,id)){
  const d=JSON.parse(t.payload_json);
  // An order ID and a platform serial may coexist. A weak alternate key
  // must never override an explicitly different platform serial.
  if(d.ordersn&&d.ordersn!==id&&!ids.includes(d.ordersn))return pending('平台流水关联了不同订单编号');
  if(!d.isDeleted)matches.set(t.id,{t,d});
 }
 if(matches.size>1)return pending('同店有多笔平台交易，需复核');
 if(matches.size===1){
  const {t,d}=[...matches.values()][0];
  if(t.site!==shop.site||t.channel!==shop.channel||d.identityIssue||d.conflictingRecords||t.excluded||
    d.refundsn||d.returnsn||d.adjustmentId||d.currency!==shop.currency||
    ['refundAmount','buyerRefundAmount','orderRefundAmount'].some(k=>d[k]!=null&&Number(d[k])!==0))
   return pending('平台交易的币种、身份或退款状态待核对');
  const paid=positive(d.buyerTotalAmount);
  if(orderTotal&&d.buyerTotalAmount!=null&&!sameMoney(orderTotal,paid))return pending('原单金额与平台实付不一致');
  if(paid&&shop.channel==='Shopee'&&d.ordersn&&ids.includes(d.ordersn))
   return {amount:paid,settlementId:t.id,reason:d.ordersn===o.salesRecordNumber?'Shopee 销售记录号匹配买家实付':'Shopee 订单号匹配买家实付'};
 }
 if(orderTotal&&collected)return {amount:orderTotal,reason:'千易单行订单本币金额，待收为零'};
 if(orderTotal)return pending('原单缺少足额收款依据');
 return pending(matches.size?'缺少平台买家实付，未采用结算净额':
   !ids.length?'待补平台订单编号':line.currency==='USD'&&shop.currency!=='USD'?'美元占位，未匹配本币实付':'未匹配平台实付');
}

function prepare(db){
 return {
  duplicate:db.prepare('SELECT 1 FROM qianyi_order_refs WHERE shop_id=? AND reference=? AND order_id<>? LIMIT 1'),
  // Two indexed lookups avoid scanning the entire transaction history per missing payment.
  returned:db.prepare(`SELECT 1 FROM erp_latest_facts WHERE kind='return' AND shop_id=? AND order_id=? AND COALESCE(json_extract(payload_json,'$.isDeleted'),0)=0
    UNION ALL SELECT 1 FROM erp_latest_facts WHERE kind='return' AND shop_id=? AND json_extract(payload_json,'$.onlineOrderNumber')=? AND COALESCE(json_extract(payload_json,'$.isDeleted'),0)=0 LIMIT 1`),
  transactions:db.prepare(`SELECT f.*,COALESCE((SELECT disposition FROM erp_source_decisions WHERE fact_id=f.id ORDER BY revision DESC LIMIT 1),'')='not_financial' excluded
    FROM (SELECT * FROM erp_latest_facts WHERE kind='settlement' AND shop_id=? AND order_id=?
     UNION ALL SELECT * FROM erp_latest_facts WHERE kind='settlement' AND shop_id=? AND json_extract(payload_json,'$.ordersn')=?) f`),
  day:db.prepare(`SELECT i.*,b.status,b.fingerprint FROM sales_imports i JOIN qianyi_sales_batches b ON b.import_id=i.id
    AND b.business_date=i.business_date AND b.site=i.site AND b.channel=i.channel
    WHERE i.business_date=? AND i.site=? AND i.channel=? AND i.reversed_at IS NULL AND i.report_kind='complete'
    AND i.import_key LIKE 'QIANYI:%' AND NOT EXISTS(SELECT 1 FROM sales_imports j WHERE j.business_date=i.business_date AND j.site=i.site AND j.channel=i.channel AND j.reversed_at IS NULL AND j.report_kind<>'cost' AND j.id<>i.id)`),
  locked:db.prepare(`SELECT 1 FROM finance_period_events p WHERE month>=? AND status='closed' AND revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month)`),
  records:db.prepare(`SELECT r.*,(${salesMoneySql().amount}) IS NULL missing FROM sales_records r WHERE import_id=? AND reversed_at IS NULL`),
  accepted:db.prepare(`SELECT * FROM erp_sales_acceptances WHERE business_date=? AND site=? AND channel=? ORDER BY revision DESC LIMIT 1`),
  facts:db.prepare(`SELECT f.id,f.shop_id,f.order_id,f.line_id,f.payload_json,r.id record_id FROM json_each(?) j CROSS JOIN erp_latest_facts f ON f.id=j.value AND f.kind='sale'
   JOIN erp_sale_links l ON l.fact_id=f.id JOIN sales_records r ON r.id=l.sales_record_id WHERE r.import_id=?`),
  clear:db.prepare('DELETE FROM qianyi_amount_lines WHERE record_id IN (SELECT id FROM sales_records WHERE import_id=?)'),
  insert:db.prepare(`INSERT INTO qianyi_amount_lines(record_id,fact_id,shop_id,order_id,line_id,qty,original_qty,original_currency,original_amount,currency,amount,reason,settlement_id,run_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
 };
}

// Rebuild just the evidence for the same effective report. Legacy days
// without accepted lines must match the full SKU/currency/qty/amount matrix.
// No ad costs, shop ownership, finance documents or inventory are written.
function traceGroup(q,orders,shops,g,match,runId){
 const args=[g.date,g.site,g.channel],batch=q.day.get(...args);
 if(!batch||q.locked.get(g.date.slice(0,7)))return;
 q.clear.run(batch.id);
 if(batch.status!=='imported'||g.issues.length||!g.lines?.length)return;
 const records=q.records.all(batch.id);
 if(!records.some(r=>r.missing&&r.qty>0))return;
 const mapped=resolveQianyiRows(g.lines,match);
 const ledger=new Map(records.map(r=>[key(r.sku,r.currency),r]));
 if(mapped.unresolved.length||ledger.size!==records.length||mapped.rows.length!==records.length||
    mapped.rows.some(row=>{const r=ledger.get(key(row.sku,row.currency));return !r||row.qty!==r.qty||!sameMoney(row.amount,r.reported_amount);}))return;
 const acceptance=q.accepted.get(...args);
 if(acceptance&&(acceptance.import_id!==batch.id||acceptance.fingerprint!==batch.fingerprint))return;
 const facts=acceptance?q.facts.all(acceptance.fact_ids_json,batch.id):[];
 const byKey=new Map(facts.map(f=>[key(f.shop_id,f.order_id,f.line_id),f]));
 if(acceptance&&(byKey.size!==g.lines.length||facts.length!==g.lines.length||JSON.parse(acceptance.fact_ids_json).length!==facts.length))return;
 const projections=[],seen=new Set();
 for(const line of g.lines){
  const k=key(line.shopId,line.orderNumber,line.lineId),fact=byKey.get(k);
  const r=ledger.get(key(match(line.sku).sku,line.currency)),shop=shops.get(line.shopId);
  if(seen.has(k)||!shop||shop.site!==g.site||shop.channel!==g.channel||!shop.active||shop.auth_status!=='NORMAL')return;
  seen.add(k);
  if(acceptance){
   if(!fact||fact.record_id!==r.id)return;
   const old=JSON.parse(fact.payload_json);
   if(old.qty!==line.qty||old.sku!==line.sku||old.currency!==line.currency||!sameMoney(old.amount,line.amount))return;
  }
  if(!r.missing||r.ad_cost!=null||!r.source_ref?.startsWith('QIANYI:'))continue;
  const o=orders.get(key(shop.id,line.orderNumber));
  const result=paymentFor(o,line,shop,q);
  projections.push([r.id,fact?.id??null,shop.id,line.orderNumber,line.lineId,line.qty,r.qty,r.currency,r.reported_amount,
    shop.currency,result.amount,result.reason,result.settlementId??null,runId]);
 }
 for(const row of projections)q.insert.run(...row);
 return {qty:projections.reduce((sum,r)=>sum+r[5],0),recovered:projections.reduce((sum,r)=>sum+(r[10]!=null?r[5]:0),0)};
}

export function traceSalesAmounts(db,{windows,shops,match,runId,fromDay}){
 const q=prepare(db),byShop=new Map(shops.map(s=>[s.id,s]));
 const insertRef=db.prepare('INSERT OR IGNORE INTO qianyi_order_refs VALUES(?,?,?)');
 const result={qty:0,recovered:0};
 for(const {orders} of windows)for(const o of orders){
  if(!o.orderNumber||!byShop.has(String(o.shopId)))continue;
  for(const id of refs(o))insertRef.run(String(o.shopId),id,o.orderNumber);
 }
 for(const {orders,groups,importIds=[]} of windows){
  // A successful historical reread may contain no trustworthy lines.
  // Invalidate only the imports selected for that scan, even on an empty day.
  for(const id of importIds)q.clear.run(id);
  const index=new Map(orders.map(o=>[key(String(o.shopId),o.orderNumber),o]));
  for(const g of groups){
   if(g.date<fromDay)continue;
   const stats=traceGroup(q,index,byShop,g,match,runId);
   if(stats){result.qty+=stats.qty;result.recovered+=stats.recovered;}
  }
 }
 return result;
}
