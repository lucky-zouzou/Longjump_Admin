import {qianyiMoneyQuality} from './sales-money-quality.mjs';
import {financeRows as rows} from './finance-periods.mjs';
// A shop amount is usable only when the entire scope/day is accepted, linked and current.
// Aggregates from historical manual reports never imply a shop split.
export async function erpShopSales(db,from,to){
 const [facts,batches,daily,acceptances]=await Promise.all([
  rows(db,`SELECT f.*,s.id sale_id,s.import_id,s.sku local_sku,sh.currency shop_currency FROM erp_latest_facts f
   JOIN erp_sale_links l ON l.fact_id=f.id JOIN sales_records s ON s.id=l.sales_record_id
   JOIN sales_imports i ON i.id=s.import_id LEFT JOIN qianyi_shops sh ON sh.id=f.shop_id
   WHERE f.kind='sale' AND f.business_date BETWEEN ? AND ? AND s.reversed_at IS NULL AND i.reversed_at IS NULL`,[from,to]),
  rows(db,"SELECT * FROM qianyi_sales_batches WHERE status='imported' AND business_date BETWEEN ? AND ?",[from,to]),
  rows(db,"SELECT scope,(SELECT json_group_array(json_object('date',json_extract(j.value,'$.date'),'site',json_extract(j.value,'$.site'),'channel',json_extract(j.value,'$.channel'),'shopIds',json_extract(j.value,'$.shopIds'),'lineCount',json_array_length(j.value,'$.lines'))) FROM json_each(payload_json) j) payload_json FROM qianyi_snapshots WHERE kind='daily' AND scope BETWEEN ? AND ?",[from,to]),rows(db,`SELECT a.* FROM erp_sales_acceptances a WHERE business_date BETWEEN ? AND ? AND revision=(SELECT MAX(x.revision) FROM erp_sales_acceptances x WHERE x.business_date=a.business_date AND x.site=a.site AND x.channel=a.channel)`,[from,to])]);
 const groups=new Map(daily.flatMap(d=>JSON.parse(d.payload_json).map(g=>[JSON.stringify([g.date,g.site,g.channel]),g]))),result=[];
 for(const b of batches){
  const g=groups.get(JSON.stringify([b.business_date,b.site,b.channel]));if(!g||g.lineCount==null)continue;
  const accepted=acceptances.find(a=>a.business_date===b.business_date&&a.site===b.site&&a.channel===b.channel&&a.import_id===b.import_id&&a.fingerprint===b.fingerprint);if(!accepted)continue;const acceptedIds=new Set(JSON.parse(accepted.fact_ids_json));
  const fs=facts.filter(f=>acceptedIds.has(f.id)&&f.import_id===b.import_id&&f.site===b.site&&f.channel===b.channel&&f.business_date===b.business_date);
  // Missing any source line means no inferred zero or partial total.
  if(fs.length!==g.lineCount||fs.length!==acceptedIds.size)continue;
  for(const shopId of g.shopIds){const source=fs.filter(f=>f.shop_id===shopId);result.push({shopId,date:b.business_date,site:b.site,channel:b.channel,importId:b.import_id,
   lines:source.map(f=>{const raw=JSON.parse(f.payload_json);return {...raw,...qianyiMoneyQuality({...raw,site:f.site,expectedCurrency:f.shop_currency||undefined}),id:f.id,salesRecordId:f.sale_id,sku:f.local_sku,orderId:f.order_id,lineId:f.line_id};})});}
 }
 return result;
}
