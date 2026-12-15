import {qianyiShopDirectory} from './qianyi-shops.mjs';
import {currentInventory} from './qianyi-inventory-view.mjs';
import {approvedOwner,ownershipCalendar,shopOwnership} from './sales-ownership.mjs';

const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
export const shopFilter='shop_id IN (SELECT value FROM json_each(?))';

// Current workspace access and attribution are independent. A roster change
// revokes the old access immediately, but never grants access on its own.
export async function salesShopScope(db,a,{directory=false,day=today()}={}){
 if(a.role!=='运营'){
  if(!directory)return null;
  const [shops,assigned]=await Promise.all([qianyiShopDirectory(db,{day}),db.prepare('SELECT shop_id,user_id FROM operator_shop_assignments').all()]);
  const owners=new Map(assigned.results.map(r=>[r.shop_id,r.user_id]));
  const selected=shops.filter(s=>s.active&&owners.has(s.id)).map(s=>({...s,ownerId:owners.get(s.id)}));
  return {ids:JSON.stringify(selected.map(s=>s.id)),count:selected.length,shops:selected};
 }
 const [shops,versions,[clock]]=(await db.batch([
  db.prepare(`SELECT s.id,s.name,s.site,s.channel,s.active,a.user_id,a.updated_at assigned_at FROM qianyi_shops s
   LEFT JOIN operator_shop_assignments a ON a.shop_id=s.id
   WHERE (s.site=? AND s.channel=?) OR a.user_id=? ORDER BY s.name,s.id`).bind(a.site,a.channel,a.id),
  db.prepare('SELECT effective_date,revision,payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC').bind(day),
  db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'"),
 ])).map(r=>r.results);
 if(!versions.length&&!shops.some(s=>s.user_id))return null;
 const calendar=ownershipCalendar(versions),live=calendar(day);
 const selected=shops.filter(s=>s.site===a.site&&s.channel===a.channel&&s.active&&s.user_id===a.id&&
  (!live||approvedOwner(s,live.shops.get(s.id))===a.id))
  .map(s=>({...s,ownerId:s.user_id,directoryVersion:live?versions[0].revision:0,directoryDate:day}));
 const conflict=shops.some(s=>s.site===a.site&&s.channel===a.channel&&s.active&&live&&
  (approvedOwner(s,live.shops.get(s.id))===a.id)!==(s.user_id===a.id));
 const scopeNotice=(selected.length?`当前授权 ${selected.length} 家店铺，仅计实际发货日归属本人的销售。原单优先，缺失时按生效名单核对。`:'当前工作区暂无已授权的在营店铺。')+
  (conflict?' 交接中的店铺已暂时排除，请管理员同步店铺接管权限。':'');
 return {ids:JSON.stringify(selected.map(s=>s.id)),count:selected.length,shops:selected,calendar,versions,clock:clock.version,scopeNotice};
}

// Build one sparse authorization table per read. Only shop/day/owner groups
// cross the SQLite boundary, never raw orders or amounts. Use the entire first
// month to detect conflicts even when the user filters down to a single day.
export async function personalSalesScope(db,a,{from='',to='',day=today()}={}){
 const scope=await salesShopScope(db,a,{day});
 return scope?salesReadAccess(db,a,scope,from,to):null;
}
export async function salesReadAccess(db,a,scope,from='',to=''){
 const [sales,days]=scope.shops.length?(await db.batch(salesAccessQueries(a,scope.ids,from,to).map(([sql,args])=>db.prepare(sql).bind(...args)))).map(r=>r.results):[[],[]];
 return salesAccessDays(a,scope,sales,days,from,to);
}

export function salesAccessQueries(a,ids,from,to){
 const first=from?from.slice(0,7)+'-01':'0000-01-01',last=to?to.slice(0,7)+'-31':'9999-12-31';
 const bounds=[ids,a.site,a.channel,first,last];
 const where=shopFilter+' AND site=? AND channel=? AND business_date BETWEEN ? AND ?';
 return [
  [`SELECT DISTINCT shop_id shopId,business_date date,original_owner originalOwner FROM sales_shop_records WHERE ${where}`,bounds],
  [`SELECT DISTINCT shop_id shopId,business_date date FROM sales_shop_days WHERE ${where}`,bounds],
 ];
}
export function salesAccessDays(a,scope,sales,days,from='',to=''){
 const {shops,versions,calendar,clock}=scope;
 const observed=new Map(shops.map(s=>[s.id,[]]));
 for(const row of sales)observed.get(row.shopId).push(row);
 const dates=new Set([...sales,...days].map(d=>d.date).filter(d=>(!from||d>=from)&&(!to||d<=to)));
 const complete=new Map(shops.map(s=>[s.id,new Set()]));
 for(const row of days)complete.get(row.shopId).add(row.date);
 const allowed=[],covered=new Map();
 for(const shop of shops){
  const records=observed.get(shop.id);
  const {datedOwner}=shopOwnership(shop,calendar,versions,records);
  const owners=new Map();
  for(const r of records){
   if(!owners.has(r.date))owners.set(r.date,new Set());
   owners.get(r.date).add(r.originalOwner||datedOwner(r.date));
  }
  for(const date of dates){
   const inherited=datedOwner(date)===a.id;
   if(!(owners.has(date)?owners.get(date).has(a.id):inherited))continue;
   if(!covered.has(date))covered.set(date,true);
   if(!complete.get(shop.id).has(date))covered.set(date,false);
   allowed.push([date,shop.id,Number(inherited)]);
  }
 }
 const access={site:a.site,channel:a.channel,owner:a.id,clock};
 return {...scope,allowed,rows:JSON.stringify({...access,allowed}),days:JSON.stringify({...access,dates:[...covered].filter(([,ok])=>ok).map(([d])=>d)})};
}

// Revalidate access in the consuming statement in case the roster or a shop
// changed after the initial read. The JSON is generated server-side only.
const guard=`SELECT p FROM (SELECT ? p) WHERE json_extract(p,'$.clock')=(SELECT version FROM operator_workspace_clock WHERE id='global')
 AND EXISTS(SELECT 1 FROM users WHERE id=json_extract(p,'$.owner') AND role='运营' AND active=1)`;
export const shopDays=`SELECT d.value business_date,json_extract(p,'$.site') site,json_extract(p,'$.channel') channel FROM (${guard}) JOIN json_each(p,'$.dates') d`;
export function attributedSales(operating=false){
 return `(WITH allowed_sales AS MATERIALIZED (
  SELECT json_extract(p,'$.site') site,json_extract(p,'$.channel') channel,json_extract(p,'$.owner') owner,
   json_extract(d.value,'$[0]') business_date,json_extract(d.value,'$[1]') shop_id,json_extract(d.value,'$[2]') inherited
  FROM (${guard}) JOIN json_each(p,'$.allowed') d
 ) SELECT r.* FROM ${operating?'operating_shop_records':'sales_shop_records'} r
 JOIN allowed_sales x USING(shop_id,business_date,site,channel)
 WHERE r.original_owner=x.owner OR (NULLIF(r.original_owner,'') IS NULL AND x.inherited=1))`;
}
export async function summarizeInventory(db,balances,bySku=false){
 const rows=await currentInventory(db,balances),groups=new Map();
 for(const b of rows){
  const key=bySku?b.sku:b.site+'|'+b.channel;
  const r=groups.get(key)||{...(bySku?{sku:b.sku,name:b.name}:{site:b.site,channel:b.channel}),qty:0,held:0,available:0,indonesia:0,reserved:0,pending:0,quarantine:0,anomalies:0,missing:0,history:[],updated_at:''};
  const indonesia=b.site==='印尼'&&['TikTok','Shopee'].includes(b.channel);
  r.reserved+=Math.max(0,b.reserved_qty);r.pending+=Math.max(0,b.pending_shelf_qty);r.quarantine+=Math.max(0,b.quarantine_qty);
  if((b.sourceSeenAt||b.updated_at)>r.updated_at)r.updated_at=b.sourceSeenAt||b.updated_at;
  if(b.stockSource==='qianyi'&&!b.quotaKnown){
   r.missing++;r.qty=r.held=r.available=null;if(indonesia)r.indonesia=null;
   r.history.push({site:b.site,channel:b.channel,sku:b.sku,qty:b.historicalQuota,seenAt:b.sourceSeenAt,checkedAt:b.sourceCheckedAt,reason:b.stockKnown?'渠道份额待核对':'本次未返回'});
  }else{
   const available=Math.max(0,b.qty-Math.max(0,b.reserved_qty));
   if(r.qty!=null){r.qty+=b.qty;r.held+=Math.max(0,b.qty)+Math.max(0,b.pending_shelf_qty)+Math.max(0,b.quarantine_qty);r.available+=available;}
   if(indonesia&&r.indonesia!=null)r.indonesia+=available;
   if(b.qty<0||b.reserved_qty<0||b.reserved_qty>b.qty||b.pending_shelf_qty<0||b.quarantine_qty<0)r.anomalies++;
  }
  groups.set(key,r);
 }
 return [...groups.values()];
}
// Shared by overview, paginated history and CSV. Never return the team's original import totals.
export const personalRecords=`(SELECT r.*,reported_amount*1.0/NULLIF(qty,0) unit_price,reported_amount amount FROM ${attributedSales()} r)`;
export const personalImports=`(SELECT i.id,i.business_date,i.site,i.channel,i.file_name,i.created_at,i.source_batch_ref,i.import_key,i.reversed_at,i.reversal_reason,
 SUM(r.qty) total_qty,COUNT(*) row_count,CASE WHEN r.source_status='review' THEN 'partial' ELSE i.report_kind END report_kind
 FROM sales_imports i JOIN ${attributedSales()} r ON r.import_id=i.id GROUP BY i.id)`;
