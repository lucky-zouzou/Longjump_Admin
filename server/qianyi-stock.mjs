import {createHash,randomUUID} from 'node:crypto';
import {classifyQianyiStock,qianyiSkuMatcher} from '../lib/qianyi-matching.mjs';
import {qianyiDate} from '../lib/qianyi-model.mjs';
import {adminDirectory,pinOutboundAlias} from './qianyi-outbound-refs.mjs';
import {localOutbound,outboundMatches} from './qianyi-outbound.mjs';
import {qianyiError} from './qianyi-client.mjs';
export const qianyiCountries={ID:'印尼',MY:'马来西亚',TH:'泰国',VN:'越南',PH:'菲律宾'};
const channels=['TikTok','Shopee'];
const key=(site,sku)=>JSON.stringify([site,sku]);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const quantities=['total','available','allocated','unavailable'];
// Keep an approved allocation for an unchanged ID and country, but always
// propose the live directory labels. A move across countries needs a new choice.
export function warehouseRuleReview(warehouses,rules){
 const prior=new Map(rules.map(r=>[String(r.id),r])),sites=new Set(),changes=[];
 const next=warehouses.map(w=>{
  const id=String(w.id),site=qianyiCountries[w.country]||'',old=prior.get(id);
  prior.delete(id);
  if(!old||old.site!==site||old.name!==w.name){
   const label=(country,name)=>(country||'国家待核对')+' · '+name;
   changes.push((old?label(old.site,old.name)+' → ':'新增 ')+label(site,w.name));
   if(old)sites.add(old.site);
   if(site)sites.add(site);
  }
  return {id,name:w.name,site,allocation:old&&old.site!==site?'':old?.allocation||'shared'};
 });
 for(const old of prior.values()){
  sites.add(old.site);
  changes.push('不在本次启用清单内 · '+old.site+' · '+old.name);
 }
 return {rules:next,changes,sites:[...sites]};
}
export function validateWarehouseRules(warehouses,rules){
 if(!warehouses.length||!Array.isArray(rules)||rules.length!==warehouses.length)throw qianyiError(409,'请逐一核对当前全部仓库归属');
 const ids=new Set();
 return warehouses.map(w=>{
  const r=rules.find(r=>String(r.id)===String(w.id));
  if(!r||!String(w.id??'').trim()||!String(w.name??'').trim()||!qianyiCountries[w.country]||ids.has(String(w.id))||r.name!==w.name||r.site!==qianyiCountries[w.country]||!['shared','TikTok','Shopee'].includes(r.allocation))throw qianyiError(409,'仓库清单或国家归属变化，请重新核对');
  ids.add(String(w.id));return {id:String(w.id),name:w.name,site:r.site,allocation:r.allocation};
 });
}
// An explicit zero is evidence; a missing row/warehouse is not a zero balance.
export function aggregateQianyiStock(warehouses,inventory,rules,catalog){
 const verified=validateWarehouseRules(warehouses,rules),byId=new Map(verified.map(r=>[r.id,r])),match=qianyiSkuMatcher(catalog),pools=new Map(),unmatched=[],seen=new Set();
 for(const r of inventory){
  const w=byId.get(String(r.warehouseId));
  if(!w||w.name!==r.warehouse)throw qianyiError(409,'库存返回仓库与核准清单不一致');
  const m=classifyQianyiStock(r,match);
  if(m.status==='invalid'||m.status==='imbalance')throw qianyiError(409,'千易库存数量结构异常，本次未覆盖');
  if(m.status==='empty')continue;
  if(!m.sku){unmatched.push({warehouse:w.name,site:w.site,sourceSku:r.sku,total:r.total,available:r.available});continue;}
  const identity=key(w.id,m.sku);
  if(seen.has(identity))throw qianyiError(409,'同仓 SKU 出现重复或多个源编码，请核对后同步');seen.add(identity);
  const k=key(w.site,m.sku);if(!pools.has(k))pools.set(k,{site:w.site,sku:m.sku,total:0,available:0,allocated:0,unavailable:0,shared:0,TikTok:0,Shopee:0});
  const p=pools.get(k);for(const field of quantities)p[field]+=r[field];p[w.allocation]+=r.available;
  if(quantities.some(k=>!Number.isSafeInteger(p[k])))throw qianyiError(409,'库存数量超出安全范围');
 }
 return {pools:[...pools.values()],unmatched};
}
export function createQianyiStock({db,now=()=>new Date()}){
 const all=(sql,...args)=>db.prepare(sql).all(...args),one=(sql,...args)=>db.prepare(sql).get(...args);
 const cursor=()=>one('SELECT COALESCE(MAX(rowid),0) n FROM inventory_movements').n;
 function source({allowStale=false}={}){
  const snapshot=one("SELECT * FROM qianyi_snapshots WHERE kind='inventory' AND scope='all'"),warehouses=one("SELECT * FROM qianyi_snapshots WHERE kind='warehouses' AND scope='all'");
  if(!snapshot||!warehouses||snapshot.run_id!==warehouses.run_id)throw qianyiError(409,'请先完整读取仓库和库存');
  if(!allowStale&&now().getTime()-Date.parse(snapshot.fetched_at)>3600000)throw qianyiError(409,'库存快照已超过1小时，请重新读取');
  const read=one('SELECT movement_cursor,started_at FROM qianyi_stock_reads WHERE run_id=?',snapshot.run_id);
  if(!read)throw qianyiError(409,'请重新读取库存以核对本地出入库时序');
  return {snapshot,readCursor:read.movement_cursor,startedAt:read.started_at,warehouses:JSON.parse(warehouses.payload_json),inventory:JSON.parse(snapshot.payload_json)};
 }
 function preview({readCursor,rules,allowStale=false,persistMatches=false}={}){
  const s=source({allowStale}),setting=one('SELECT * FROM qianyi_settings WHERE id=1'),catalog=all('SELECT sku,name FROM sku_settings');
  readCursor??=s.readCursor;
  rules=rules||JSON.parse(setting.warehouse_rules_json);
  const excluded=new Set(JSON.parse(setting.excluded_skus_json)),included=s.inventory.filter(r=>!excluded.has(r.sku));
  const grouped=aggregateQianyiStock(s.warehouses,included,rules,catalog),old=all('SELECT * FROM qianyi_stock_pools'),map=new Map(old.map(p=>[key(p.site,p.sku),p]));
  const canonical=qianyiSkuMatcher(catalog),seen=new Set(included.map(r=>key(String(r.warehouseId),canonical(r.sku).sku))),incomplete=new Set();
  // Only the verified roster contributes to this run. Preserve retired IDs
  // in history so that a reactivated warehouse must supply the SKU again.
  const active=new Map(rules.map(r=>[String(r.id),r.site]));
  for(const r of all('SELECT warehouse_id,sku FROM qianyi_warehouse_stock_seen')){
   const site=active.get(r.warehouse_id);
   if(site&&!seen.has(key(r.warehouse_id,r.sku))&&!excluded.has(r.sku))incomplete.add(key(site,r.sku));
  }
  const matching=outboundMatches(db,{runId:s.snapshot.run_id,readCursor,startedAt:s.startedAt,at:now().toISOString(),persist:persistMatches,
   current:(warehouseId,site,sku)=>seen.has(key(warehouseId,sku))&&!incomplete.has(key(site,sku))});
  const balances=all("SELECT * FROM inventory_balances WHERE channel IN ('TikTok','Shopee')"),byBalance=new Map(balances.map(b=>[key(b.site,b.sku)+b.channel,b]));
  // Count proof once per item, subtracting units already shelved or disposed.
  // A later manual receipt on the same SKU must not borrow an older link.
  const linkedPending=new Map(all(`WITH linked AS (
    SELECT ri.leg_item_id,SUM(ri.received_qty) qty FROM transport_receipt_items ri
    JOIN transport_receipts receipt ON receipt.id=ri.receipt_id
    WHERE EXISTS(SELECT 1 FROM transport_inbound_links a
      WHERE a.leg_id=receipt.leg_id AND a.leg_item_id=ri.leg_item_id AND a.receipt_id=ri.receipt_id
      GROUP BY a.source HAVING SUM(a.qty)=ri.received_qty)
    GROUP BY ri.leg_item_id
   ) SELECT l.site,l.channel,i.sku,
     SUM(MAX(0,MIN(i.pending_shelf_qty,x.qty-(i.received_qty-i.pending_shelf_qty)))) AS qty
   FROM linked x JOIN transport_leg_items i ON x.leg_item_id=i.id JOIN transport_legs l ON l.id=i.leg_id
   WHERE l.stage<>'voided' AND i.pending_shelf_qty>0 GROUP BY l.site,l.channel,i.sku`)
   .map(r=>[key(r.site,r.sku)+r.channel,r.qty]));
  const moves=all('SELECT rowid cursor,* FROM inventory_movements ORDER BY rowid'),recent=new Date(now().getTime()-7*86400000).toISOString();
  const byShipment=new Map(matching.rows.flatMap(s=>s.movementIds.map(id=>[id,s])));
  const singles=new Map(all("SELECT * FROM qianyi_outbound_reviews WHERE shipment_key LIKE 'movement:%'").map(r=>[r.shipment_key.slice(9),r]));
  for(const m of moves)if(singles.has(m.id)&&!byShipment.has(m.id)){
   const v=singles.get(m.id);
   if(v.site===m.site&&v.sku===m.sku&&v.local_hash===hash(m))matching.matchedIds.add(m.id);
   else matching.changedIds.add(m.id);
  }
  const byMoves=new Map();for(const m of moves){const k=key(m.site,m.sku);if(!byMoves.has(k))byMoves.set(k,[]);byMoves.get(k).push(m);}
  const periodStatus=new Map(all('SELECT month,status FROM finance_period_events ORDER BY revision').map(r=>[r.month,r.status]));
  // All pools in this preview use one instant, with each country's own month boundary.
  const asOf=now(),closedSites=new Set();
  for(const site of new Set(rules.map(r=>r.site))){
   if(periodStatus.get(qianyiDate(asOf,site).slice(0,7))==='closed')closedSites.add(site);
  }
  const pools=grouped.pools.filter(p=>!incomplete.has(key(p.site,p.sku))).map(p=>{
   const previous=map.get(key(p.site,p.sku)),local=channels.map(ch=>byBalance.get(key(p.site,p.sku)+ch)||{qty:0,reserved_qty:0,pending_shelf_qty:0,quarantine_qty:0}),relevant=(byMoves.get(key(p.site,p.sku))||[]).filter(m=>channels.includes(m.channel)),issues=[];
   if(closedSites.has(p.site))issues.push('当前月份已关账，库存待财务复核');
   const transfers=relevant.filter(m=>m.reference_type==='渠道库存调拨');
   const offset=transfers.filter(m=>m.channel==='TikTok').reduce((n,m)=>n+m.qty_delta,0);
   if(transfers.reduce((n,m)=>n+m.qty_delta,0)!==0)issues.push('渠道调拨记录不平衡');
   const requestedTk=p.TikTok+Math.ceil(p.shared/2)+offset;
   const tk=Math.max(0,Math.min(p.available,requestedTk)),sh=p.available-tk;
   if(requestedTk<0||requestedTk>p.available)issues.push('手动调拨份额超出当前可用量，请核对分配');
   const minimum=previous?.movement_cursor??relevant.filter(m=>m.created_at<recent).reduce((n,m)=>Math.max(n,m.cursor),0);
   const pending=relevant.filter(m=>m.qty_delta!==0&&(m.cursor>minimum&&(previous||m.created_at>=recent)||matching.changedIds.has(m.id))&&!matching.matchedIds.has(m.id)&&!['千易实物库存','渠道库存调拨','销售导入','千易销售同步','销售冲销'].includes(m.reference_type));
   // A remote request is not an atomic warehouse snapshot. Local movements that
   // occurred during the request always require reconciliation, including a review.
   const raced=relevant.filter(m=>m.cursor>readCursor&&m.qty_delta!==0&&!['渠道库存调拨','千易实物库存'].includes(m.reference_type));
   if(pending.length||raced.length)issues.push('出入库单据待关联；千易实物数已独立更新');
   if(local.some((b,i)=>b.pending_shelf_qty!==(linkedPending.get(key(p.site,p.sku)+channels[i])||0)||b.quarantine_qty))issues.push('本地待上架或隔离流程待关联；不叠加到千易实物数');
   const pendingQty=channels.map(ch=>pending.filter(m=>m.channel===ch&&m.qty_delta<0).reduce((n,m)=>n-m.qty_delta,0));
   if(local.some((b,i)=>b.reserved_qty<0||b.reserved_qty>Math.max(0,[tk,sh][i]-pendingQty[i])))issues.push('渠道份额不足以覆盖已锁订单；实物数仍取千易');
   const result={...p,quotaBlocked:closedSites.has(p.site),tiktokQty:tk,shopeeQty:sh,pendingQty,quotaQty:[Math.max(0,tk-pendingQty[0]),Math.max(0,sh-pendingQty[1])],matchedCount:new Set(relevant.map(m=>byShipment.get(m.id)).filter(s=>s?.status==='matched')).size,local:local.map((b,i)=>({channel:channels[i],qty:b.qty,reserved:b.reserved_qty})),raced:raced.length>0,pending:pending.map(m=>({id:m.id,channel:m.channel,shipmentNo:byShipment.get(m.id)?.shipmentNo,bill:byShipment.get(m.id)?.bill,warehouse:byShipment.get(m.id)?.warehouse,type:m.movement_type,reference:m.reference_id,qty:m.qty_delta,at:m.created_at})),issue:issues.join('；'),status:issues.length?'review':'ready',cursor:readCursor,baselineCursor:minimum};
   return result;
  });
  const keys=new Set(pools.map(p=>key(p.site,p.sku)));
  const observations=new Map(all('SELECT site,sku,total,last_seen_at FROM qianyi_physical_stock').map(p=>[key(p.site,p.sku),p]));
  const missing=new Map(old.map(p=>[key(p.site,p.sku),p]));
  for(const b of balances)if(!missing.has(key(b.site,b.sku))&&rules.some(r=>r.site===b.site))missing.set(key(b.site,b.sku),{site:b.site,sku:b.sku,total:0,available:0,allocated:0,unavailable:0,tiktok_qty:0,shopee_qty:0,movement_cursor:0});
  for(const p of missing.values())if(!keys.has(key(p.site,p.sku))&&!excluded.has(p.sku)){
   const last=observations.get(key(p.site,p.sku));
   pools.push({...p,history:last?.last_seen_at?{at:last.last_seen_at,total:last.total}:null,tiktokQty:p.tiktok_qty,shopeeQty:p.shopee_qty,status:'review',issue:'本次未返回；旧余额仅供历史查询，不能作为当前库存',local:[],pending:[],cursor:p.movement_cursor,missing:true});
  }
  return {stale:now().getTime()-Date.parse(s.snapshot.fetched_at)>3600000,runId:s.snapshot.run_id,fetchedAt:s.snapshot.fetched_at,readCursor,pools,outbound:matching.rows,unmatched:grouped.unmatched,excludedSkus:[...excluded],token:hash({run:s.snapshot.run_id,readCursor,version:setting.version,pools,rules,documents:matching.rows.map(r=>[r.shipmentKey,r.localHash,r.sourceHash])})};
 }
 function apply(actor,{readCursor,only,token,evidence}={}){
  // A sync owns a wider transaction (inventory, warehouse list, logs and
  // reconciliation). Manual confirmation still starts its own write lock.
  const nested=db.isTransaction;
  if(!nested)db.exec('BEGIN IMMEDIATE');
  try{
   let p=preview({readCursor,persistMatches:!only});
   readCursor=p.readCursor;
   if(token){if(p.token!==token)throw qianyiError(409,'库存或单据已变化，请刷新后核对');}
   if(only&&(!evidence||evidence.trim().length<5))throw qianyiError(400,'请填写千易对应出入库单号及核对说明');
   if(only&&!p.pools.some(r=>r.site===only.site&&r.sku===only.sku))throw qianyiError(404,'库存核对项不存在');
   const at=now().toISOString(),changes=[];
   if(only){
    const pool=p.pools.find(r=>r.site===only.site&&r.sku===only.sku);
    if(pool.missing||pool.quotaBlocked||pool.raced)throw qianyiError(409,pool.issue);
    const docs=new Map(p.outbound.flatMap(s=>s.movementIds.map(id=>[id,s])));
    const choices=new Set(pool.pending.map(m=>docs.get(m.id)?.shipmentKey||'movement:'+m.id));
    const movement=only.movementId?pool.pending.find(m=>m.id===only.movementId):choices.size===1?pool.pending[0]:null;
    if(!movement||!token)throw qianyiError(409,'请刷新并选择一笔待核对的出入库单据');
    const match=docs.get(movement.id);
    if(match)pinOutboundAlias(db,localOutbound(db).find(s=>s.key===match.shipmentKey));
    const confirmationId=randomUUID();
    db.prepare('INSERT INTO qianyi_stock_confirmations VALUES(?,?,?,?,?,?,?,?)').run(confirmationId,only.site,only.sku,p.runId,readCursor,evidence.trim().slice(0,1000),actor.id,at);
    db.prepare('INSERT INTO qianyi_outbound_reviews VALUES(?,?,?,?,?,?) ON CONFLICT(shipment_key,site,sku) DO UPDATE SET local_hash=excluded.local_hash,source_hash=excluded.source_hash,confirmation_id=excluded.confirmation_id')
      .run(match?.shipmentKey||'movement:'+movement.id,only.site,only.sku,match?.localHash||hash(one('SELECT rowid cursor,* FROM inventory_movements WHERE id=?',movement.id)),match?.sourceHash||'manual',confirmationId);
    p=preview({readCursor});
   }
   const src=source(),canonical=qianyiSkuMatcher(all('SELECT sku FROM sku_settings'));
   const rulesById=new Map(JSON.parse(one('SELECT warehouse_rules_json FROM qianyi_settings WHERE id=1').warehouse_rules_json).map(w=>[String(w.id),w]));
   const markSeen=db.prepare('INSERT INTO qianyi_warehouse_stock_seen VALUES(?,?,?,?) ON CONFLICT(warehouse_id,sku) DO UPDATE SET site=excluded.site,last_seen_run=excluded.last_seen_run');
   for(const raw of src.inventory){
    const sku=canonical(raw.sku).sku,rule=rulesById.get(String(raw.warehouseId));
    if(sku&&rule)markSeen.run(String(raw.warehouseId),rule.site,sku,p.runId);
   }

   for(const r of p.pools){
    if(only&&(r.site!==only.site||r.sku!==only.sku))continue;
    const previous=one('SELECT * FROM qianyi_stock_pools WHERE site=? AND sku=?',r.site,r.sku);

    // Physical observations and bounded quotas advance even when workflow evidence is pending.
    if(!r.missing){
     db.prepare("INSERT INTO qianyi_physical_stock VALUES(?,?,?,?,?,?,?,?,?,?,'current') ON CONFLICT(site,sku) DO UPDATE SET total=excluded.total,available=excluded.available,allocated=excluded.allocated,unavailable=excluded.unavailable,last_seen_at=excluded.last_seen_at,last_seen_run=excluded.last_seen_run,checked_at=excluded.checked_at,checked_run=excluded.checked_run,state='current'").run(r.site,r.sku,r.total,r.available,r.allocated,r.unavailable,p.fetchedAt,p.runId,p.fetchedAt,p.runId);
     const name=one('SELECT name FROM sku_settings WHERE sku=?',r.sku)?.name||'';
     for(const [i,channel]of (r.quotaBlocked?[]:channels.entries())){
      const before=r.local[i].qty,after=r.quotaQty[i];
      db.prepare('INSERT INTO qianyi_quota_state VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(site,sku,channel) DO UPDATE SET allocated_qty=excluded.allocated_qty,pending_outbound_qty=excluded.pending_outbound_qty,issue=excluded.issue,source_run=excluded.source_run,updated_at=excluded.updated_at').run(r.site,r.sku,channel,[r.tiktokQty,r.shopeeQty][i],r.pendingQty[i],r.issue,p.runId,at);
      db.prepare('INSERT INTO inventory_balances(site,channel,sku,name,qty,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(site,channel,sku) DO UPDATE SET qty=excluded.qty,updated_at=excluded.updated_at').run(r.site,channel,r.sku,name,after,at);
      if(before!==after)db.prepare('INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),r.site,channel,r.sku,name,'千易库存对齐',after-before,after,'千易实物库存',p.runId,'渠道份额更新；待关联出库独立占用，千易实物数不变',actor.id,at);
     }
     changes.push({site:r.site,sku:r.sku,from:r.local.map(b=>b.qty),to:r.quotaQty});
    }else{
     const prior=one('SELECT * FROM qianyi_physical_stock WHERE site=? AND sku=?',r.site,r.sku);
     db.prepare("INSERT INTO qianyi_physical_stock VALUES(?,?,?,?,?,?,?,?,?,?,'missing') ON CONFLICT(site,sku) DO UPDATE SET checked_at=excluded.checked_at,checked_run=excluded.checked_run,state='missing'").run(r.site,r.sku,prior?.total??r.total,prior?.available??r.available,prior?.allocated??r.allocated,prior?.unavailable??r.unavailable,prior?.last_seen_at||previous?.applied_at||'',prior?.last_seen_run||previous?.snapshot_run_id||'',p.fetchedAt,p.runId);
    }
    db.prepare('INSERT INTO qianyi_stock_pools VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(site,sku) DO UPDATE SET total=excluded.total,available=excluded.available,allocated=excluded.allocated,unavailable=excluded.unavailable,tiktok_qty=excluded.tiktok_qty,shopee_qty=excluded.shopee_qty,movement_cursor=excluded.movement_cursor,snapshot_run_id=excluded.snapshot_run_id,applied_at=excluded.applied_at,external_allocated=excluded.external_allocated,external_unavailable=excluded.external_unavailable,status=excluded.status,issue=excluded.issue').run(r.site,r.sku,r.total,r.available,r.allocated,r.unavailable,r.tiktokQty,r.shopeeQty,r.status==='ready'?readCursor:previous?.movement_cursor??r.baselineCursor??0,p.runId,!r.missing?at:previous?.applied_at||'',!r.missing?r.allocated:previous?.external_allocated||0,!r.missing?r.unavailable:previous?.external_unavailable||0,r.status,r.issue);
   }
   db.prepare('INSERT INTO audit_logs VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),'千易库存份额对齐','qianyi_connector',p.runId,JSON.stringify({changes,review:p.pools.filter(p=>p.status==='review').length,unmatched:p.unmatched.length,confirmation:only||null}),actor.id,actor.name,at);
   if(!nested)db.exec('COMMIT');return p;
  }catch(e){if(!nested)db.exec('ROLLBACK');throw e;}
 }
 function status(){
  const setting=one('SELECT * FROM qianyi_settings WHERE id=1'),warehouses=JSON.parse(one("SELECT payload_json FROM qianyi_snapshots WHERE kind='warehouses' AND scope='all'")?.payload_json||'[]').map(w=>({...w,site:qianyiCountries[w.country]||''}));
  const pools=all('SELECT * FROM qianyi_stock_pools ORDER BY status DESC,site,sku');
  let plan=null,error='';if(setting.stock_source==='qianyi')try{plan=preview({allowStale:true});}catch(e){error=e.status?e.message:'库存核对暂不可用';}
  const rules=JSON.parse(setting.warehouse_rules_json);
  return {source:setting.stock_source,directory:adminDirectory(db),warehouses,rules,warehouseReview:warehouseRuleReview(warehouses,rules),pools,plan,error};
 }
 return {cursor,preview,apply,status,source};
}
