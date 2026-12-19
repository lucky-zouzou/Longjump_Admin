import {currentInventory,planningInventory} from './qianyi-inventory-view.mjs';
import {financeClock} from './finance-periods.mjs';

// The finance clock tracks balance and snapshot writes. Changing the ERP
// source or its exclusion list may happen without either of those writes.
export async function campaignClock(db){
 const [version,config]=await Promise.all([financeClock(db),
  db.prepare('SELECT stock_source,excluded_skus_json FROM qianyi_settings WHERE id=1').first()]);
 return JSON.stringify([version,config?.stock_source,config?.excluded_skus_json]);
}

// A campaign can only use the channel's current share. An old share must
// neither authorize a promotion nor attest a day of continuous availability.
export async function campaignBalances(db,balances,now){
 const visible=await currentInventory(db,balances);
 return visible.map(balance=>{
  const row=planningInventory(balance,+now);
  if(row.stockSource!=='qianyi')return row;
  const stockNote=row.quotaKnown?'':row.quotaStale?'千易同步超过时限或时间无效':
   row.sourceState==='missing'?'千易本次未返回':row.stockKnown?'渠道份额与千易批次不一致':'尚未取得千易库存';
  return {...row,qty:row.quotaKnown?row.qty:null,updated_at:row.sourceSeenAt||null,stockNote};
 });
}

// Recheck the authoritative snapshot in the same SQLite statement as the
// write. Bind the observation instant once, including for scheduled samples.
export const currentShareSql=`(
 NOT EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')
 OR (
  NOT EXISTS(SELECT 1 FROM qianyi_settings s,json_each(s.excluded_skus_json) x WHERE s.id=1 AND x.value=b.sku)
  AND EXISTS(SELECT 1 FROM qianyi_physical_stock p JOIN qianyi_quota_state q ON
    q.site=p.site AND q.sku=p.sku AND q.source_run=p.last_seen_run
    WHERE p.site=b.site AND p.sku=b.sku AND q.channel=b.channel AND p.state='current'
    AND julianday(p.last_seen_at) BETWEEN julianday(?)-1.5 AND julianday(?)+1.0/1440)
 )
)`;
export const campaignGuardSql=`EXISTS(SELECT 1 FROM inventory_balances b WHERE b.site=? AND b.channel=? AND b.sku=?
 AND b.reserved_qty>=0 AND b.qty-b.reserved_qty>=? AND ${currentShareSql})`;
export const campaignGuardArgs=(scope,sku,qty,at)=>[scope.site,scope.channel,sku,qty,at,at];

export async function campaignStock(db,r,now){
 const at=now.toISOString();
 return db.prepare(`SELECT b.qty,b.reserved_qty,b.updated_at,b.qty-b.reserved_qty available
  FROM inventory_balances b WHERE b.site=? AND b.channel=? AND b.sku=? AND b.reserved_qty>=0 AND ${currentShareSql}`)
  .bind(r.site,r.channel,r.sku,at,at).first();
}
