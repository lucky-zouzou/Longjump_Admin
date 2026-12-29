import {SITE_MONEY} from '../lib/sales-money-quality.mjs';

const review=reason=>({ok:false,reason});
const sourceKey=line=>JSON.stringify([line.shopId,line.orderNumber,line.lineId]);
const skuKey=(sku,currency)=>JSON.stringify([sku,currency]);
const inScope=(row,g)=>row.business_date===g.date&&row.site===g.site&&row.channel===g.channel;
const text=value=>typeof value==='string'&&value.trim()!=='';

// The daily feed aggregates at four decimal places. Never round a difference
// away, even if it would be invisible in a two-decimal display.
function units(amount){
 if(!Number.isFinite(amount)||amount<0)return null;
 const n=Math.round(amount*10000);
 return Number.isSafeInteger(n)&&n/10000===amount?n:null;
}
function add(totals,key,qty,money){
 const row=totals.get(key)||{qty:0,money:0};
 row.qty+=qty;row.money+=money;
 totals.set(key,row);
 return Number.isSafeInteger(row.qty)&&Number.isSafeInteger(row.money);
}

// Compare immutable evidence from the last accepted version. The latest
// observed revision may itself be the disputed one. Order within the feed
// does not matter, but moving a single order or changing its price does.
function compareAccepted(db,g,batch,report,lines){
 const accepted=db.prepare(`SELECT * FROM erp_sales_acceptances WHERE business_date=? AND site=? AND channel=?
  ORDER BY revision DESC LIMIT 1`).get(g.date,g.site,g.channel);
 if(!accepted){
  if(batch.import_id||report.import_key.startsWith('QIANYI:')||report.source_batch_ref?.startsWith('QIANYI:')||
    db.prepare('SELECT 1 FROM sales_records r JOIN erp_sale_links l ON l.sales_record_id=r.id WHERE r.import_id=? LIMIT 1').get(report.id))
   return '原日报缺少已确认的千易明细';
  return null;
 }
 if(accepted.import_id!==report.id||batch.import_id!==report.id||accepted.fingerprint!==batch.fingerprint)
  return '日报与上次确认的版本不一致';
 let ids;
 try{ids=JSON.parse(accepted.fact_ids_json);}catch{return '原日报的明细索引异常';}
 if(!Array.isArray(ids)||ids.length!==lines.size||!ids.every(text)||new Set(ids).size!==ids.length)
  return '千易原单明细数量变化或索引重复';
 const facts=db.prepare(`SELECT f.*,l.sales_record_id FROM json_each(?) j
  JOIN erp_facts f ON f.id=j.value LEFT JOIN erp_sale_links l ON l.fact_id=f.id`).all(accepted.fact_ids_json);
 const seen=new Set();
 for(const f of facts){
  const current=lines.get(f.source_key);
  if(f.kind!=='sale'||!inScope(f,g)||seen.has(f.source_key)||!current||f.sales_record_id!==current.target)
   return '原单、店铺归属或已关联的销售明细变化';
  seen.add(f.source_key);
  let old;
  try{old=JSON.parse(f.payload_json);}catch{return '原日报的千易明细异常';}
  const line=current.line;
  if(!old||sourceKey(old)!==f.source_key||f.shop_id!==line.shopId||f.order_id!==line.orderNumber||f.line_id!==line.lineId||
    old.sku!==line.sku||old.currency!==line.currency||old.qty!==line.qty||old.amount!==line.amount)
   return '店铺原单的 SKU、币种、数量或金额变化';
 }
 return seen.size===lines.size?null:'原日报缺少已确认的千易明细';
}

// Read-only. The caller owns the transaction, fresh read and period checks.
export function matchDaily({db,g,batch,match}){
 if(batch?.status!=='review'||!inScope(batch,g)||!Array.isArray(g.issues)||g.issues.length||
   !Array.isArray(g.lines)||!Array.isArray(g.rows)||!Array.isArray(g.shopIds)||!g.shopIds.length||new Set(g.shopIds).size!==g.shopIds.length)
  return review('千易日报范围或明细不完整');
 const reports=db.prepare(`SELECT * FROM sales_imports WHERE business_date=? AND site=? AND channel=?
  AND reversed_at IS NULL AND report_kind<>'cost' LIMIT 2`).all(g.date,g.site,g.channel);
 if(reports.length!==1)return review('当日有效销售日报缺失或重复');
 const [report]=reports;
 if(report.report_kind!==(g.lines.length?'complete':'zero')||(batch.import_id&&batch.import_id!==report.id))
  return review('需唯一完整日报或已确认的零销售日报');
 const records=db.prepare('SELECT * FROM sales_records WHERE import_id=?').all(report.id);
 const sales=new Map();
 for(const row of records){
  const key=skuKey(row.sku,row.currency);
  if(row.reversed_at!==null||!inScope(row,g)||sales.has(key)||units(row.reported_amount)===null||
    row.amount!==row.reported_amount||match(row.sku).sku!==row.sku)
   return review('日报明细存在冲销、重复、金额缺失或 SKU 异常');
  sales.set(key,row);
 }
 const shops=new Map(db.prepare("SELECT id,currency FROM qianyi_shops WHERE site=? AND channel=? AND active=1 AND auth_status='NORMAL'").all(g.site,g.channel)
  .map(s=>[s.id,s.currency||SITE_MONEY[g.site]]));
 if(g.shopIds.some(id=>!text(id)||!shops.has(id)))return review('千易店铺或授权范围需核对');
 const included=new Set(g.shopIds),lines=new Map(),raw=new Map(),canonical=new Map(),targets=[];
 let totalQty=0;
 for(const line of g.lines){
  const source=sourceKey(line),sku=match(line.sku).sku,money=units(line.amount);
  if(!included.has(line.shopId)||![line.shopId,line.orderNumber,line.lineId].every(text)||lines.has(source))
   return review('千易店铺或订单明细编号缺失、重复');
  if(!sku||!Number.isSafeInteger(line.qty)||line.qty<=0||money===null||!/^[A-Z]{3}$/.test(line.currency)||shops.get(line.shopId)!==line.currency)
   return review('千易 SKU、数量、原币金额或店铺币种需核对');
  const key=skuKey(sku,line.currency),target=sales.get(key)?.id;
  if(!target)return review(`日报缺少对应的 SKU 或币种 · ${sku} ${line.currency}`);
  totalQty+=line.qty;
  if(!add(raw,skuKey(line.sku,line.currency),line.qty,money)||!add(canonical,key,line.qty,money)||!Number.isSafeInteger(totalQty))
   return review('数量或金额超出精确比对范围');
  lines.set(source,{line,target});targets.push(target);
 }
 for(const row of g.rows){
  const key=skuKey(row.sku,row.currency),sum=raw.get(key);
  if(!sum||sum.qty!==row.qty||sum.money!==units(row.amount))return review('千易汇总与订单明细不一致');
  raw.delete(key);
 }
 if(raw.size||sales.size!==canonical.size||report.total_qty!==totalQty||report.row_count!==sales.size)
  return review(`日报 ${report.row_count} 行 ${report.total_qty} 件，千易 ${canonical.size} 行 ${totalQty} 件，请检查明细`);
 for(const [key,sum] of canonical){
  const row=sales.get(key);
  if(row.qty!==sum.qty||units(row.reported_amount)!==sum.money)
   return review(`${row.sku} · 日报 ${row.qty} 件 ${row.reported_amount} ${row.currency}，千易 ${sum.qty} 件 ${sum.money/10000} ${row.currency}`);
 }
 const reason=compareAccepted(db,g,batch,report,lines);
 if(reason)return review(reason);
 // A line may already have been posted on another date or under another
 // site. Keep the fresh keys first so SQLite probes the compound index
 // rather than joining every historic sale to every line in today's feed.
 const linked=db.prepare(`SELECT f.source_key,r.id FROM json_each(?) j
  CROSS JOIN erp_facts f ON f.kind='sale' AND f.source_key=j.value
  JOIN erp_sale_links l ON l.fact_id=f.id JOIN sales_records r ON r.id=l.sales_record_id
  JOIN sales_imports i ON i.id=r.import_id WHERE r.reversed_at IS NULL AND i.reversed_at IS NULL`).all(JSON.stringify([...lines.keys()]));
 if(linked.some(row=>lines.get(row.source_key).target!==row.id))return review('千易原单已关联其他有效销售记录');
 return {ok:true,report,targets};
}
