import {evidenceHash} from './erp-evidence.mjs';

const DAY=86_400_000;
const WINDOW_LIMIT=4, PAGE_LIMIT=20;
const validDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const nextDay=day=>new Date(Date.parse(day)+DAY).toISOString().slice(0,10);

export const historicalScope=(s,id,from)=>evidenceHash([s.shipmentKey,s.localHash,id,s.bill,from]);

// Windows are disjoint by day. A reused key would let an older negative
// movement overwrite a more recent withdrawal or correction.
export function verifyLogWindows({history,logs}){
 if(!history.length)return true;
 const sourceKey=(w,row)=>JSON.stringify([String(w.id),String(row.uniqueId)]);
 const keys=new Set();
 for(const {w,rows} of history){
  const group=new Set(rows.map(row=>sourceKey(w,row)));
  for(const id of group){
   if(keys.has(id))return false;
   keys.add(id);
  }
 }
 return !logs.some(({w,rows})=>rows.some(r=>keys.has(sourceKey(w,r))));
}

function historyWindows({db,shipments,warehouses,fromDay,today,shipmentKey}){
 const now=new Date(today).getTime();
 if(!shipments.length||!validDay(fromDay)||!Number.isFinite(now))return [];
 const scans=db.prepare("SELECT fetched_at FROM qianyi_snapshots WHERE kind='inventoryLogScan' AND scope=?");
 const prior=db.prepare("SELECT 1 FROM qianyi_inventory_logs WHERE site='印尼' AND warehouse_id=? AND bill_number=? LIMIT 1");
 const windows=new Map();
 for(const s of shipments){
  const from=s.logDate||s.date,bill=String(s.bill||'').trim();
  if(s.site!=='印尼'||!s.shipmentKey||!s.localHash||!bill||!validDay(s.date)||!validDay(from)||from<s.date||from>=fromDay)continue;
  // The API takes the warehouse name. Require a unique, approved name and
  // its matching ID, even if the local dispatch used a numeric shorthand.
  const sameName=warehouses.filter(w=>w.name===s.warehouse),w=sameName[0];
  if(sameName.length!==1||!w.name||w.country!=='ID'||w.status!=='UNLOCK'||!String(w.id??'')||String(w.id)!==String(s.warehouseId))continue;
  if(warehouses.filter(x=>String(x.id)===String(w.id)).length!==1)continue;
  const id=String(w.id),key=JSON.stringify([id,from]);
  const scope=historicalScope({...s,bill},id,from),selected=s.shipmentKey===shipmentKey;
  const last=Date.parse(scans.get(scope)?.fetched_at);
  // An old bill already in the ledger needs fresh evidence in the same
  // run as physical stock. Only cache empty scans, never authorize a match.
  if(!selected&&last>now-7*DAY&&!prior.get(id,bill))continue;
  if(!windows.has(key))windows.set(key,{w,from,to:nextDay(from),scopes:new Set(),bills:new Set(),selected:false});
  const group=windows.get(key);
  group.scopes.add(scope);
  group.bills.add(bill);
  group.selected ||= selected;
 }
 // Rotate the starting window each scheduled six-hour cycle. Failed reads
 // have no scan marker and must not monopolize the budget on every retry.
 const queue=[...windows.values()].sort((a,b)=>a.from.localeCompare(b.from)||String(a.w.id).localeCompare(String(b.w.id)));
 const start=queue.length?Math.floor(now/(6*3_600_000))%queue.length:0;
 return [...queue.slice(start),...queue.slice(0,start)].sort((a,b)=>Number(b.selected)-Number(a.selected)).slice(0,WINDOW_LIMIT);
}

// Read before the physical inventory request. The caller persists the exact
// bills and scan markers together only after that request succeeds. These
// groups do not cover unrelated bills, so must never invalidate a whole day.
export async function readOutboundHistory(options){
 const groups=[];
 let failed=0;
 for(const {w,from,to,scopes,bills} of historyWindows(options)){
  const begin=from+' 00:00:00',end=to+' 00:00:00';
  try{
   const raw=await options.c.list('QUERY_INVENTORY_LOG_LIST',{
    warehouseName:w.name,inventoryType:'AVAILABLE',
    operateTimeFrom:begin,operateTimeTo:end,createTimeFrom:begin,createTimeTo:end,
   },PAGE_LIMIT);
   // Keep reversals, tombstones and unfamiliar SKUs in the same manifest.
   // Any of them may prevent release of the shipment's quota.
   const rows=raw.filter(r=>bills.has(String(r.billNumber||'').trim()));
   if(rows.some(r=>r.warehouseName!==w.name||r.warehouseId!=null&&String(r.warehouseId)!==String(w.id)||String(r.operateTime||'').slice(0,10)!==from)){
    failed++;
    continue;
   }
   groups.push({w,rows,from,to,scopes:[...scopes],bills:[...bills]});
  }catch{
   failed++;
  }
 }
 return {groups,failed};
}
