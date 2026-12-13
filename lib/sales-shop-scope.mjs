import {qianyiShopDirectory} from './qianyi-shops.mjs';
import {currentInventory} from './qianyi-inventory-view.mjs';

// Once a workspace uses assignments it can never fall back to a whole country
// when the last shop is disabled or moved to someone else.
export async function salesShopScope(db,a,{directory=false}={}){
 if(a.role!=='运营'&&!directory)return null;
 const [shops,assigned]=await Promise.all([qianyiShopDirectory(db),db.prepare('SELECT shop_id,user_id FROM operator_shop_assignments').all()]);
 const owners=new Map(assigned.results.map(r=>[r.shop_id,r.user_id]));
 const personal=a.role==='运营';
 const visible=s=>!personal||s.site===a.site&&s.channel===a.channel;
 if(personal&&!shops.some(s=>s.directoryVersion||owners.get(s.id)===a.id||visible(s)&&owners.has(s.id)))return null;
 const selected=shops.filter(s=>visible(s)&&s.active&&owners.has(s.id)&&(!personal||owners.get(s.id)===a.id));
 return {ids:JSON.stringify(selected.map(s=>s.id)),count:selected.length,shops:selected.map(s=>({...s,ownerId:owners.get(s.id)}))};
}
export const shopFilter='shop_id IN (SELECT value FROM json_each(?))';
export const shopDays='SELECT business_date,site,channel FROM sales_shop_days WHERE '+shopFilter+' GROUP BY business_date,site,channel HAVING COUNT(DISTINCT shop_id)=?';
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
export const personalRecords=`(SELECT r.*,reported_amount*1.0/NULLIF(qty,0) unit_price,reported_amount amount FROM sales_shop_records r WHERE ${shopFilter})`;
export const personalImports=`(SELECT i.id,i.business_date,i.site,i.channel,i.file_name,i.created_at,i.source_batch_ref,i.import_key,i.reversed_at,i.reversal_reason,
 SUM(r.qty) total_qty,COUNT(*) row_count,CASE WHEN r.source_status='review' THEN 'partial' ELSE i.report_kind END report_kind
 FROM sales_imports i JOIN sales_shop_records r ON r.import_id=i.id WHERE r.${shopFilter} GROUP BY i.id)`;
