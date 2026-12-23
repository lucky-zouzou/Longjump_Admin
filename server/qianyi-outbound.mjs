import {createHash} from 'node:crypto';
import {qianyiSkuMatcher} from '../lib/qianyi-matching.mjs';
import {qianyiDate} from '../lib/qianyi-model.mjs';
import {historicalScope} from './qianyi-log-history.mjs';
import {hydrateOutbound,pinOutboundAlias} from './qianyi-outbound-refs.mjs';
import {qianyiError} from './qianyi-client.mjs';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const countries={ID:'印尼',MY:'马来西亚',TH:'泰国',VN:'越南',PH:'菲律宾'};
const sum=rows=>{const m=new Map();for(const r of rows)m.set(r.sku,(m.get(r.sku)||0)+r.qty);return [...m].sort((a,b)=>a[0].localeCompare(b[0]));};
// Only stable business identifiers and inventory facts are retained; no buyer,
// operator, price or arbitrary remarks are imported for inventory matching.
export function persistInventoryLogs(db,raw,warehouse,runId,at,range){
 const seen=new Map(),match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all());
 const upsert=db.prepare('INSERT INTO qianyi_inventory_logs VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET warehouse_name=excluded.warehouse_name,site=excluded.site,sku=excluded.sku,bill_number=excluded.bill_number,qty_delta=excluded.qty_delta,operated_at=excluded.operated_at,source_hash=excluded.source_hash,payload_json=excluded.payload_json,run_id=excluded.run_id,fetched_at=CASE WHEN qianyi_inventory_logs.source_hash<>excluded.source_hash THEN excluded.fetched_at ELSE qianyi_inventory_logs.fetched_at END');
 for(const r of raw){
  if(r.warehouseName!==warehouse.name||r.warehouseId!=null&&String(r.warehouseId)!==String(warehouse.id))throw qianyiError(409,'出入库日志仓库不一致');
  if(r.uniqueId==null||!String(r.uniqueId).trim()||(typeof r.uniqueId==='number'&&!Number.isSafeInteger(r.uniqueId))||!Number.isSafeInteger(r.inventoryDiff)||!Number.isSafeInteger(r.inventoryBefore)||!Number.isSafeInteger(r.inventoryAfter)||r.inventoryAfter-r.inventoryBefore!==r.inventoryDiff)throw qianyiError(409,'出入库日志数量或唯一编号无效');
  const sourceKey=JSON.stringify([String(warehouse.id),String(r.uniqueId)]);
  // Keep unmatched items in the document manifest. Dropping them would let a
  // partially matched multi-SKU outbound incorrectly release its local quota.
  const rawSku=String(r.sku||'').trim();if(!rawSku)throw qianyiError(409,'出入库日志 SKU 缺失');
  const sku=match(rawSku).sku||'UNMATCHED:'+rawSku;
  const payload={id:String(r.uniqueId),warehouseId:String(warehouse.id),warehouse:warehouse.name,site:countries[warehouse.country],sku,bill:String(r.billNumber||'').trim(),delta:r.inventoryDiff,before:r.inventoryBefore,after:r.inventoryAfter,at:String(r.operateTime||''),deleted:!!r.isDeleted,bizType:String(r.bizType||'')};
  // Keep explicit adjustments and non-dispatch rows in the manifest as blockers.
  // Preserve the hashes of pre-existing ODO records.
  if(r.billType&&r.billType!=='ODO')payload.nonOutbound=true;
  if(['I_PURCHASE','I_FIRST_LEG','I_FIRST_LEG_WITHDRAW_SHIPPED','A_FIRST_LEG_WITHDRAW_SHIPPED'].includes(payload.bizType)){
   if(r.billType)payload.billType=String(r.billType);
   if(r.operateType)payload.operateType=String(r.operateType);
   if(typeof r.batchNumber==='string'&&r.batchNumber.trim())payload.batchNumber=r.batchNumber.trim();
  }
  if(!payload.site||!payload.at)throw qianyiError(409,'出入库日志国家或时间缺失');
  const hash=digest(payload);if(seen.has(sourceKey)&&seen.get(sourceKey)!==hash)throw qianyiError(409,'出入库日志唯一编号重复冲突');seen.set(sourceKey,hash);
  upsert.run(sourceKey,String(warehouse.id),warehouse.name,payload.site,sku,payload.bill,payload.deleted?0:r.inventoryDiff,payload.at,hash,JSON.stringify(payload),runId,at);
 }
 // A fully-read window also invalidates vanished/deleted log rows; an API error
 // must never call this function with a partial result.
 if(range)for(const old of db.prepare('SELECT source_key,qty_delta,bill_number,payload_json FROM qianyi_inventory_logs WHERE warehouse_id=? AND substr(operated_at,1,10)>=? AND substr(operated_at,1,10)<?').all(String(warehouse.id),range.from,range.to)){
  // A historical lookup covers only explicitly requested bills on that day.
  if(range.bills&&!range.bills.includes(old.bill_number))continue;
  if(seen.has(old.source_key)||old.qty_delta===0)continue;
  const payload={...JSON.parse(old.payload_json),deleted:true};
  db.prepare('UPDATE qianyi_inventory_logs SET qty_delta=0,source_hash=?,payload_json=?,run_id=?,fetched_at=? WHERE source_key=?').run(digest(payload),JSON.stringify(payload),runId,at,old.source_key);
 }
 return seen.size;
}
const bucket=(rows,key)=>{const m=new Map();for(const row of rows){const k=key(row);if(!m.has(k))m.set(k,[]);m.get(k).push(row);}return m;};
const documentKey=s=>JSON.stringify([s.site,s.warehouse,s.bill]);
export function localOutbound(db){
 const moves=db.prepare("SELECT rowid cursor,* FROM inventory_movements WHERE qty_delta<0 AND reference_type IN ('营销寄样','线下批发') ORDER BY rowid").all();
 const byMoves=bucket(moves,m=>m.reference_type+':'+m.reference_id),byItems=bucket(db.prepare('SELECT si.shipment_id,i.sku,si.qty FROM wholesale_shipment_items si JOIN wholesale_order_items i ON i.id=si.order_item_id').all(),r=>r.shipment_id);
 const samples=db.prepare('SELECT * FROM marketing_sample_shipments').all().map(s=>({...s,kind:'sample',localWarehouse:s.warehouse_name,warehouse:s.erp_warehouse||s.warehouse_name,items:JSON.parse(s.items_json)}));
 const wholesale=db.prepare('SELECT * FROM wholesale_shipments s WHERE NOT EXISTS (SELECT 1 FROM wholesale_transfer_shipments t WHERE t.shipment_id=s.id)').all().map(s=>({...s,kind:'wholesale',localWarehouse:s.warehouse,warehouse:s.erp_warehouse||s.warehouse,items:byItems.get(s.id)||[]}));
 return hydrateOutbound(db,[...samples,...wholesale].map(s=>{
  const movements=byMoves.get((s.kind==='sample'?'营销寄样':'线下批发')+':'+s.id)||[],items=sum(s.items),bill=s.erp_bill_number||s.shipment_no;
  return {key:s.kind+':'+s.id,kind:s.kind,id:s.id,shipmentNo:s.shipment_no,site:'印尼',localWarehouse:s.localWarehouse,erpBillNumber:s.erp_bill_number,warehouse:s.warehouse,bill,date:s.business_date,items,movements,
   hash:digest([s.id,bill,s.warehouse,s.business_date,items,movements.map(m=>[m.id,m.site,m.channel,m.sku,m.qty_delta])])};
 }));
}
export function outboundMatches(db,{runId,readCursor,startedAt,at,persist=false,current}){
 const shipments=localOutbound(db),matchedIds=new Set(),changedIds=new Set(),results=[];
 // The logs may contain months of unrelated platform sales. Read only local bill numbers.
 const logs=db.prepare(`SELECT source_key,warehouse_id,warehouse_name,site,sku,bill_number,qty_delta,operated_at,
   source_hash,run_id,fetched_at,payload_json FROM qianyi_inventory_logs
   WHERE site='印尼' AND bill_number IN (SELECT value FROM json_each(?))`).all(JSON.stringify(shipments.map(s=>s.bill)));
 const today=qianyiDate(new Date(at),'印尼');
 const logStart=db.prepare("SELECT from_date FROM qianyi_snapshots WHERE kind='inventoryLogs' AND scope='status' AND run_id=?").get(runId)?.from_date;
 const scanned=db.prepare("SELECT run_id FROM qianyi_snapshots WHERE kind='inventoryLogScan' AND scope=?");
 const byDocuments=bucket(shipments,documentKey),byLogs=bucket(logs,l=>documentKey({site:l.site,warehouse:l.warehouse_name,bill:l.bill_number})),claims=new Map(db.prepare('SELECT * FROM qianyi_outbound_claims').all().map(c=>[c.source_key,c.shipment_key]));
 const reviews=new Map(db.prepare('SELECT * FROM qianyi_outbound_reviews').all().map(r=>[JSON.stringify([r.shipment_key,r.site,r.sku]),r]));
 const existing=new Map(db.prepare('SELECT * FROM qianyi_outbound_matches').all().map(m=>[m.shipment_key,m]));
 for(const s of shipments){
  const candidates=byLogs.get(documentKey(s))||[];
  const keys=candidates.map(l=>l.source_key).sort(),fingerprint=digest(candidates.map(l=>[l.source_key,l.source_hash]).sort((a,b)=>a[0].localeCompare(b[0])));
  const prior=existing.get(s.key);
  const owns=prior&&prior.state==='matched'&&prior.local_hash===s.hash&&prior.source_hash===fingerprint&&candidates.length&&candidates.every(l=>claims.get(l.source_key)===s.key);
  const ambiguous=!owns&&(byDocuments.get(documentKey(s))||[]).length>1;
  const lookupDay=s.logDate||s.date,historical=logStart&&lookupDay<logStart;
  const scan=historical&&!prior?scanned.get(historicalScope({shipmentKey:s.key,localHash:s.hash,bill:s.bill},s.warehouseId,lookupDay)):null;
  const checked=!historical||!!prior||scan?.run_id===runId;
  const moved=sum(s.movements.map(m=>({sku:m.sku,qty:-m.qty_delta})));
  const quantities=sum(candidates.map(l=>({sku:l.sku,qty:-l.qty_delta})));
  // Preserve all document checks. A reason explains the first blocker without
  // suggesting an unrelated bill based on a quantity, SKU, or nearby date.
  const issue=s.staleRef?'本地发货明细已变化，请重新核对千易单号'
   :!s.warehouseId?'请确认仓库名称映射或为本单选择千易仓库'
   :s.previousRun===runId?'已保存，等待本次流水与库存核对'
   :ambiguous?'同仓同单号重复，请核实发货单号'
   :!s.movements.length||JSON.stringify(moved)!==JSON.stringify(s.items)?'本地出库明细与发货单不一致'
   :!prior&&s.items.some(([sku])=>!current?.(s.warehouseId,s.site,sku))?'千易实物缺行，等库存与流水同时返回后核对'
   :s.movements.some(m=>m.cursor>readCursor)?'发货晚于本次库存读取，请刷新库存'
   :!checked?(scan&&!candidates.length?'上次回查未找到同号流水，请核对单号或实际出库日':'等待回查对应日期的历史流水')
   :!candidates.length?(s.erpBillNumber?'未找到同仓同号流水，请核对千易单号及出库日':'本地单号未命中，请补充千易出库单号')
   :candidates.some(l=>l.warehouse_id!==s.warehouseId)?'千易仓库编号已变化，请核对仓库'
   :!prior&&candidates.some(l=>l.run_id!==runId)?'本次未返回对应流水，暂不采用旧流水'
   :candidates.some(l=>l.fetched_at>startedAt)?'流水晚于库存读取，请刷新库存'
   :candidates.some(l=>{
    const row=JSON.parse(l.payload_json);
    return l.qty_delta>=0||row.nonOutbound||row.bizType&&!['O_ORDER','O_MANUAL'].includes(row.bizType);
   })?'有撤回或非出库流水，请核对原单'
   :candidates.some(l=>l.operated_at.slice(0,10)<s.date||l.operated_at.slice(0,10)>today||(s.logDate||historical&&!prior)&&l.operated_at.slice(0,10)!==lookupDay)?'流水日期与发货时间不符'
   :candidates.some(l=>claims.has(l.source_key)&&claims.get(l.source_key)!==s.key)?'该流水已关联其他发货单'
   :JSON.stringify(quantities)!==JSON.stringify(s.items)?'流水与发货单的 SKU 或数量不一致':'';
  const eligible=!issue;
  // An existing link is never silently re-approved against a changed source.
  const changed=prior&&(!s.warehouseId||s.staleRef||ambiguous||prior.local_hash!==s.hash||prior.source_hash!==fingerprint||prior.state==='changed');
  const acknowledged=m=>{const review=reviews.get(JSON.stringify([s.key,m.site,m.sku]));return review?.local_hash===s.hash&&review?.source_hash===fingerprint;};
  const reviewed=s.movements.filter(acknowledged);
  for(const m of reviewed)matchedIds.add(m.id);
  if(!eligible)for(const m of s.movements){
   if(reviews.has(JSON.stringify([s.key,m.site,m.sku]))&&!acknowledged(m))changedIds.add(m.id);
  }
  if(changed){if(persist)db.prepare("UPDATE qianyi_outbound_matches SET state='changed' WHERE shipment_key=?").run(s.key);for(const m of s.movements)if(!acknowledged(m))changedIds.add(m.id);}
  else if(eligible){
   if(persist)pinOutboundAlias(db,s);
   if(persist)db.prepare("INSERT INTO qianyi_outbound_matches VALUES(?,?,?,?,?, 'matched',?,?) ON CONFLICT(shipment_key) DO NOTHING").run(s.key,s.hash,fingerprint,JSON.stringify(keys),JSON.stringify(s.movements.map(m=>m.id)),at,runId);
   if(persist)for(const l of candidates)db.prepare('INSERT OR IGNORE INTO qianyi_outbound_claims VALUES(?,?)').run(l.source_key,s.key);
   for(const m of s.movements)matchedIds.add(m.id);
  }
  const status=eligible&&!changed?'matched':reviewed.length?(reviewed.length===s.movements.length?'confirmed':'partial'):changed?'changed':ambiguous?'ambiguous':'unmatched';
  const reason=({matched:'已自动关联',confirmed:'已人工核对',partial:'部分 SKU 已核，请核对剩余明细',changed:'源单已变化，请核对最新凭据'})[status]||issue;
  results.push({shipmentKey:s.key,localHash:s.hash,sourceHash:fingerprint,shipmentNo:s.shipmentNo,
   kind:s.kind,bill:s.bill,warehouse:s.warehouse,date:s.date,site:s.site,skus:s.items.map(([sku])=>sku),
   localWarehouse:s.localWarehouse,warehouseId:s.warehouseId,erpBillNumber:s.erpBillNumber,logDate:s.logDate,canLink:s.canLink&&status!=='matched',
   reason,status,movementIds:s.movements.map(m=>m.id)});

 }
 return {matchedIds,changedIds,rows:results};
}
