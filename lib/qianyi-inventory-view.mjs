const rows=async(db,q,args=[])=>{const r=await db.prepare(q).bind(...args).all();if(r.success===false)throw Error('库存来源读取失败');return r.results||[];};
export async function inventoryAuthority(db,site=''){
 const setting=await db.prepare('SELECT stock_source,excluded_skus_json FROM qianyi_settings WHERE id=1').first();
 if(setting?.stock_source!=='qianyi')return {source:'local',physical:[],quotas:[]};
 const where=site?' WHERE site=?':'',args=site?[site]:[];
 const [physical,quotas]=await Promise.all([rows(db,'SELECT * FROM qianyi_physical_stock'+where,args),rows(db,'SELECT * FROM qianyi_quota_state'+where,args)]);
 const excluded=JSON.parse(setting.excluded_skus_json||'[]');return {source:'qianyi',physical:physical.filter(p=>!excluded.includes(p.sku)),quotas,excluded};
}
/** @returns {Array<Record<string, any>>} */
export function projectInventoryAuthority(balances,authority){
 if(authority.source!=='qianyi')return balances;
 const physical=new Map(authority.physical.map(p=>[JSON.stringify([p.site,p.sku]),p])),quotas=new Map(authority.quotas.map(q=>[JSON.stringify([q.site,q.sku,q.channel]),q]));
 return balances.filter(b=>!authority.excluded?.includes(b.sku)).map(b=>{
  const p=physical.get(JSON.stringify([b.site,b.sku])),q=quotas.get(JSON.stringify([b.site,b.sku,b.channel]));
  const known=p?.state==='current',quotaKnown=known&&q?.source_run===p.last_seen_run;
  const ledgerQty=b.ledgerQty??b.qty;
  return {...b,ledgerQty,stockSource:'qianyi',stockKnown:known,quotaKnown,sourceState:p?.state||'unread',sourceSeenAt:p?.last_seen_at||'',sourceCheckedAt:p?.checked_at||'',
   physicalTotal:known?p.total:null,physicalAvailable:known?p.available:null,physicalAllocated:known?p.allocated:null,physicalUnavailable:known?p.unavailable:null,
   historicalPhysicalTotal:!known&&p?.last_seen_at?p.total:null,historicalQuota:!quotaKnown?ledgerQty:null,
   // Operational consumers never use an old figure as current sellable stock.
   qty:quotaKnown?ledgerQty:0,quotaQty:quotaKnown?q.allocated_qty:null,pendingOutboundQty:quotaKnown?q.pending_outbound_qty:null,
   quotaIssue:q?.issue||'',quotaShortfall:quotaKnown?Math.max(0,b.reserved_qty-b.qty):null};
 });
}
/** @returns {Promise<Array<Record<string, any>>>} */
export async function currentInventory(db,balances){
 // Lightweight pages pass no inventory rows; avoid loading the entire ERP
 // mirror for a projection that cannot return any stock.
 if(!balances.length)return balances;
 // Both mirror tables have site-leading keys. Single-country catalogues and
 // transfers need no records from other sites. Keep mixed projections intact.
 const site=balances[0].site;
 return projectInventoryAuthority(balances,await inventoryAuthority(db,site&&balances.every(b=>b.site===site)?site:''));
}

// Use the same freshness window for planning, its summary and final approval.
export function freshQuotaTime(lastSeenAt,now=Date.now()){
 const age=now-Date.parse(lastSeenAt);
 return age>=-60000&&age<=36*3600000;
}
export function planningInventory(row,now){
 if(row.stockSource!=='qianyi'||!row.quotaKnown||freshQuotaTime(row.sourceSeenAt,now))return row;
 return {...row,quotaKnown:false,quotaStale:true,qty:null,quotaQty:null,historicalQuota:row.ledgerQty};
}
