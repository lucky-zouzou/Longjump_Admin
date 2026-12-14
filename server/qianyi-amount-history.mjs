import {qianyiDate,qianyiDayGroups,sanitizeQianyiOrder} from '../lib/qianyi-model.mjs';
import {salesMoneySql} from '../lib/sales-money-quality.mjs';

const shift=(date,delta)=>new Date(Date.parse(date+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
const scopeKey=({site,channel})=>JSON.stringify([site,channel]);

// Scan gaps in an existing effective import only. Never replay an import, touch
// the inventory ledger or replace the snapshot used for financial acceptance.
const candidates=`SELECT b.business_date date,b.site,b.channel,b.import_id
 FROM qianyi_sales_batches b
 JOIN sales_imports i ON i.id=b.import_id AND i.business_date=b.business_date AND i.site=b.site AND i.channel=b.channel
 LEFT JOIN qianyi_snapshots scan ON scan.kind='amount_scan' AND scan.scope=b.business_date
 WHERE b.status IN ('imported','review') AND i.report_kind='complete' AND i.reversed_at IS NULL AND i.import_key LIKE 'QIANYI:%'
 AND b.business_date>=? AND b.business_date<?
 AND (scan.fetched_at IS NULL OR julianday(scan.fetched_at)<=julianday(?)-1)
 AND NOT EXISTS(SELECT 1 FROM finance_period_events p WHERE p.status='closed' AND p.month>=substr(b.business_date,1,7)
     AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month))
 AND EXISTS(SELECT 1 FROM sales_records r WHERE r.site=b.site AND r.channel=b.channel AND r.business_date=b.business_date
     AND r.import_id=b.import_id AND r.qty>0 AND r.reversed_at IS NULL AND r.source_ref LIKE 'QIANYI:%'
     AND (r.reported_amount IS NULL OR ${salesMoneySql().suspect}))
 ORDER BY scan.fetched_at,b.business_date,b.site,b.channel`;

function selectDay(db,shops,settings,fromDay,now){
 if(!settings.import_enabled||!settings.start_date)return null;
 if(settings.version!=null&&db.prepare('SELECT version FROM qianyi_settings WHERE id=1').get()?.version!==settings.version)return null;
 if(db.prepare("SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>?").get(now.toISOString()))return null;
 if(settings.actor_id&&!db.prepare("SELECT 1 FROM users WHERE id=? AND active=1 AND role='管理员'").get(settings.actor_id))return null;
 const today=qianyiDate(now),first=[shift(today,-90),settings.start_date].sort().at(-1);
 const rows=db.prepare(candidates).all(first,fromDay<today?fromDay:today,now.toISOString());
 const directory=db.prepare('SELECT payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1');
 function effective(day){
  const version=directory.get(day);
  if(!version)return ()=>true;
  const approved=new Map(JSON.parse(version.payload_json).filter(s=>s.operating).map(s=>[s.id,s]));
  return shop=>{
   const row=approved.get(shop.id);
   return row&&(!row.site||row.site===shop.site)&&(!row.channel||row.channel===shop.channel);
  };
 }
 const current=effective(today);
 const active=shops.filter(s=>s.active===1&&s.auth_status==='NORMAL'&&current(s)&&Number.isSafeInteger(Number(s.id))&&String(Number(s.id))===s.id);
 // Null scan times sort first, then oldest scan first, breaking ties by
 // oldest shipment date. Ineligible workspaces must not block other dates.
 for(let i=0;i<rows.length;){
  const {date}=rows[i],scopes=new Map();
  while(i<rows.length&&rows[i].date===date){
   const row=rows[i++],local=qianyiDate(now,row.site);
   if(row.import_id?.trim()&&date<local&&date>=shift(local,-90))scopes.set(scopeKey(row),row.import_id);
  }
  const approved=effective(date);
  const selected=active.filter(s=>scopes.has(scopeKey(s))&&approved(s));
  if(selected.length)return {date,selected,importIds:[...new Set(selected.map(s=>scopes.get(scopeKey(s))))]};
 }
 return null;
}

export async function amountHistory({db,c,shops,settings,fromDay,today,match}){
 const now=today instanceof Date?today:new Date(today);
 const plan=selectDay(db,shops,settings,fromDay,now);
 if(!plan)return null;
 const {date,selected,importIds}=plan;
 const raw=await c.orders({shopIdList:selected.map(s=>Number(s.id)),shippingTimeFrom:shift(date,-1)+' 00:00:00',shippingTimeTo:shift(date,1)+' 23:59:59',orderTag:0});
 // A slow request can straddle a roster change, closure or cancellation.
 if(JSON.stringify(selectDay(db,shops,settings,fromDay,now))!==JSON.stringify(plan))return null;
 const byId=new Map(selected.map(s=>[s.id,s]));
 const orders=raw.map(sanitizeQianyiOrder);
 if(orders.some(o=>!byId.has(String(o.shopId))))return {date,importIds,orders:[],groups:[]};
 const groups=qianyiDayGroups(orders,selected,date,JSON.parse(settings.excluded_skus_json||'[]'))
  .filter(g=>!g.issues.length&&g.lines.length&&g.lines.every(l=>match(l.sku).sku));
 const keys=new Set(groups.flatMap(g=>g.lines.map(l=>JSON.stringify([l.shopId,l.orderNumber]))));
 return {date,importIds,groups,orders:orders.filter(o=>{
  const shop=byId.get(String(o.shopId));
  return !o.isDeleted&&!o.tag?.sampleOrder&&!o.tag?.reShip&&o.status==='SHIPPED'&&
   qianyiDate(o.shippingTime,shop.site)===date&&keys.has(JSON.stringify([shop.id,o.orderNumber]));
 })};
}
