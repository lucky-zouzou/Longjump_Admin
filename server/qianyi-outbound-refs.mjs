import {createHash,randomUUID} from 'node:crypto';
import {outboundDirectory,resolveOutboundWarehouse,warehouseKey} from '../lib/qianyi-warehouse-map.mjs';
import {qianyiError} from './qianyi-client.mjs';
import {qianyiDate} from '../lib/qianyi-model.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clean=(value,label)=>{
 if(typeof value!=='string'||!value.trim()||value.length>160||/\p{Cc}/u.test(value))throw qianyiError(400,'请填写有效的'+label+'（最多 160 字）');
 return value.trim();
};
export function adminDirectory(db){
 const directory=outboundDirectory(db);
 const revisions=db.prepare('SELECT revision FROM qianyi_warehouse_aliases ORDER BY alias_key').all();
 return {...directory,token:hash([directory,revisions])};
}
function checkDirectory(db,input){
 const directory=adminDirectory(db);
 if(!directory.enabled||directory.token!==input.token)throw qianyiError(409,'仓库目录已变化，请刷新后重选');
 return directory;
}
function selected(directory,id){
 const warehouse=directory.warehouses.find(w=>w.id===id);
 if(!warehouse)throw qianyiError(400,'请选择已核定的千易印尼仓库');
 return warehouse;
}
const lastRun=db=>db.prepare("SELECT run_id FROM qianyi_snapshots WHERE kind='inventory' AND scope='all'").get()?.run_id||'';

export function saveWarehouseAlias(db,input,user,at){
 const directory=checkDirectory(db,input);
 const alias=clean(input.alias,'本地仓库名称'),key=warehouseKey(alias);
 const old=directory.aliases.find(m=>warehouseKey(m.alias)===key);
 if(input.warehouseId===''){
  if(!old)throw qianyiError(409,'仓库映射已变化，请刷新');
  db.prepare('DELETE FROM qianyi_warehouse_aliases WHERE alias_key=?').run(key);
  return {before:old,after:null};
 }
 const w=selected(directory,input.warehouseId);
 if(old||directory.warehouses.some(x=>warehouseKey(x.name)===key))throw qianyiError(409,'该仓名已有对应仓库，请先核对原映射');
 db.prepare('INSERT INTO qianyi_warehouse_aliases (alias_key,alias,warehouse_id,warehouse_name,revision,previous_run,actor_id,updated_at) VALUES(?,?,?,?,?,?,?,?)')
  .run(key,alias,w.id,w.name,randomUUID(),lastRun(db),user.id,at);
 return {before:null,after:{alias,warehouseId:w.id,warehouse:w.name}};
}

// A reference is an instruction to look up a document, never an acknowledgement.
// Freeze the selected warehouse for verified documents even if its alias is retired.
export function hydrateOutbound(db,shipments){
 const directory=outboundDirectory(db);
 const aliases=new Map(db.prepare('SELECT * FROM qianyi_warehouse_aliases').all().map(a=>[a.alias_key,a]));
 const refs=new Map(db.prepare('SELECT * FROM qianyi_outbound_refs').all().map(r=>[r.shipment_key,r]));
 const locked=new Set(db.prepare('SELECT shipment_key FROM qianyi_outbound_matches UNION SELECT shipment_key FROM qianyi_outbound_reviews').all().map(r=>r.shipment_key));
 return shipments.map(s=>{
  const ref=refs.get(s.key);
  const frozen=locked.has(s.key);
  const via=ref||frozen?null:aliases.get(warehouseKey(s.warehouse));
  const warehouse=ref?directory.warehouses.find(w=>w.id===ref.warehouse_id&&w.name===ref.warehouse_name):
   resolveOutboundWarehouse(frozen?{...directory,aliases:[]}:directory,s.warehouse);
  const alias=via&&warehouse?.id===via.warehouse_id&&via.warehouse_name===warehouse.name?via:null;
  const bill=ref?.bill_number||s.bill,logDate=ref?.log_date||'';
  const revision=ref?.revision||alias?.revision;
  return {...s,bill,logDate,warehouse:warehouse?.name||ref?.warehouse_name||s.warehouse,warehouseId:warehouse?.id||'',
   erpBillNumber:ref?.origin==='manual'?bill:s.erpBillNumber,
   originalHash:s.hash,hash:revision?hash([s.hash,revision]):s.hash,
   staleRef:!!ref&&ref.original_hash!==s.hash,canLink:!frozen,alias,
   previousRun:ref?.previous_run||alias?.previous_run||''};
 });
}
export function pinOutboundAlias(db,s){
 if(!s?.alias)return;
 const a=s.alias;
 db.prepare(`INSERT INTO qianyi_outbound_refs
  (shipment_key,original_hash,warehouse_id,warehouse_name,bill_number,previous_run,origin,revision,actor_id,updated_at)
  VALUES(?,?,?,?,?,?,'alias',?,?,?) ON CONFLICT(shipment_key) DO NOTHING`)
  .run(s.key,s.originalHash,s.warehouseId,s.warehouse,s.bill,a.previous_run,a.revision,a.actor_id,a.updated_at);
}
export function saveOutboundRef(db,input,user,at,shipments){
 const directory=checkDirectory(db,input),w=selected(directory,input.warehouseId);
 const s=shipments.find(r=>r.key===input.shipmentKey);
 if(!s||s.hash!==input.localHash||!s.canLink)throw qianyiError(409,'发货单已变化或已核对，请刷新后查看');
 const bill=clean(input.bill,'千易出库单号'),date=input.logDate??'';
 if(typeof date!=='string'||date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
   new Date(date).toISOString().slice(0,10)!==date||date<s.date||date>qianyiDate(new Date(at),'印尼')))
  throw qianyiError(400,'流水日期须在实际发货日至印尼当地今天之间');
 if(shipments.some(r=>r.key!==s.key&&r.warehouseId===w.id&&r.bill===bill)||
    db.prepare(`SELECT 1 FROM qianyi_outbound_claims c JOIN qianyi_inventory_logs l ON l.source_key=c.source_key
      WHERE l.warehouse_id=? AND l.bill_number=? AND c.shipment_key<>? LIMIT 1`).get(w.id,bill,s.key))
  throw qianyiError(409,'同仓同号出库单已被其他发货单使用，请核对原单');
 db.prepare(`INSERT INTO qianyi_outbound_refs
  (shipment_key,original_hash,warehouse_id,warehouse_name,bill_number,log_date,previous_run,origin,revision,actor_id,updated_at)
  VALUES(?,?,?,?,?,?,?,'manual',?,?,?)
  ON CONFLICT(shipment_key) DO UPDATE SET original_hash=excluded.original_hash,warehouse_id=excluded.warehouse_id,
   warehouse_name=excluded.warehouse_name,bill_number=excluded.bill_number,log_date=excluded.log_date,previous_run=excluded.previous_run,
   origin='manual',revision=excluded.revision,actor_id=excluded.actor_id,updated_at=excluded.updated_at`)
  .run(s.key,s.originalHash,w.id,w.name,bill,date,lastRun(db),randomUUID(),user.id,at);
 return {shipmentKey:s.key,shipmentNo:s.shipmentNo,before:{warehouse:s.warehouse,bill:s.bill,logDate:s.logDate},after:{warehouse:w.name,warehouseId:w.id,bill,logDate:date}};
}
