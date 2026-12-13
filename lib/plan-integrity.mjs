import {guardStatement,ConflictError} from './atomic.mjs';
import {inventoryAuthority,projectInventoryAuthority} from './qianyi-inventory-view.mjs';
const key=r=>JSON.stringify([r.sku,r.site,r.channel]);
const pair=r=>JSON.stringify([r.site,r.sku]);
export function inspectPlanInventory(items,balances,authority={source:'local'}){
 const scopes=new Map();for(const item of items||[])for(const a of item.allocations||[])scopes.set(key({...a,sku:item.sku}),{sku:item.sku,site:a.site,channel:a.channel});
 const indexed=new Map(balances.map(r=>[key(r),r]));
 const physical=new Map((authority.physical||[]).map(r=>[pair(r),r]));
 const quotas=new Map((authority.quotas||[]).map(r=>[key(r),r]));
 const snapshot=[...scopes].sort(([a],[b])=>a.localeCompare(b)).map(([k,s])=>{
  const r=indexed.get(k);
  const base={...s,exists:Boolean(r),qty:Number(r?.qty||0),reserved_qty:Number(r?.reserved_qty||0),pending_shelf_qty:Number(r?.pending_shelf_qty||0),quarantine_qty:Number(r?.quarantine_qty||0)};
  if(authority.source!=='qianyi')return base;
  const p=physical.get(pair(s)),q=quotas.get(k),age=Date.now()-Date.parse(p?.last_seen_at);
  const current=r?.quotaKnown===true&&age>=-60000&&age<=36*3600000;
  return {...base,source:'qianyi',state:p?.state||'unread',seenAt:p?.last_seen_at||'',checkedAt:p?.checked_at||'',
    checkedRun:p?.checked_run||'',quotaRun:q?.source_run||'',qty:current?r.qty:null,
    historicalQuota:current?null:r?.ledgerQty??null};
 });
 const issues=snapshot.flatMap(r=>{
  const reasons=[];
  if(r.reserved_qty<0)reasons.push('预留数量为负');
  if(r.pending_shelf_qty<0)reasons.push('待上架数量为负');
  if(r.quarantine_qty<0)reasons.push('隔离数量为负');
  if(r.source!=='qianyi'&&r.reserved_qty>0&&r.qty<r.reserved_qty)reasons.push('账面库存不足以覆盖预留');
  const blocking=reasons.length>0;
  if(r.qty===null)reasons.push((r.state==='missing'?'千易本次未返回':r.state==='unread'?'千易尚未同步':'渠道份额未同步或已过期')+'，请核对同步状态，历史值不参与审批计算');
  else if(r.source==='qianyi'&&r.qty<r.reserved_qty)reasons.push('渠道份额不足以覆盖预留，请单独调拨份额');
  else if(r.qty<0)reasons.push('账面负库存：需核对销售扣库与入库记录');
  return reasons.length?[{...r,level:blocking?'blocking':'warning',reason:reasons.join('；')}]:[];
 });
 return {snapshot,issues,blocking:issues.filter(r=>r.level==='blocking').length,warnings:issues.filter(r=>r.level==='warning').length};
}
export async function checkPlanInventory(db,items){
 const authority=await inventoryAuthority(db);
 const {results}=await db.prepare('SELECT sku,site,channel,qty,reserved_qty,pending_shelf_qty,quarantine_qty FROM inventory_balances').all();
 return inspectPlanInventory(items,projectInventoryAuthority(results||[],authority),authority);
}
export function confirmPlanInventory(check,payload){
 if(check.blocking)throw new ConflictError(`库存结构异常共${check.blocking}项，请先处理：${check.issues.filter(r=>r.level==='blocking').map(r=>`${r.sku} / ${r.site} / ${r.channel}：${r.reason}`).join('；')}`);
 const external=check.snapshot.some(r=>r.source==='qianyi');
 if((payload.inventorySnapshot||external)&&JSON.stringify(payload.inventorySnapshot)!==JSON.stringify(check.snapshot))throw new ConflictError("库存已变化，请重新检查异常清单；本次操作未生效");
 if(check.warnings&&(payload.inventoryAcknowledged!==true||JSON.stringify(payload.inventorySnapshot)!==JSON.stringify(check.snapshot)))throw new ConflictError(external?'请核对千易库存及渠道份额预警后再确认':'负库存预警尚未确认或库存已变化，请重新检查异常清单并确认；本次操作未生效');
}
export function reviewedInventoryGuards(db,actor,check){
 return check.snapshot.map(r=>{
  const conditions=[r.exists?'EXISTS (SELECT 1 FROM inventory_balances WHERE sku=? AND site=? AND channel=? AND qty=? AND reserved_qty=? AND pending_shelf_qty=? AND quarantine_qty=?)':'NOT EXISTS (SELECT 1 FROM inventory_balances WHERE sku=? AND site=? AND channel=?)'];
  const args=[r.sku,r.site,r.channel];
  if(r.exists)args.push(r.qty??r.historicalQuota,r.reserved_qty,r.pending_shelf_qty,r.quarantine_qty);
  if(r.source==='qianyi'){
   conditions.push("EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')",
    "COALESCE((SELECT checked_run FROM qianyi_physical_stock WHERE site=? AND sku=?),'')=?",
    "COALESCE((SELECT state FROM qianyi_physical_stock WHERE site=? AND sku=?),'unread')=?",
    "COALESCE((SELECT source_run FROM qianyi_quota_state WHERE site=? AND sku=? AND channel=?),'')=?");
   args.push(r.site,r.sku,r.checkedRun,r.site,r.sku,r.state,r.site,r.sku,r.channel,r.quotaRun);
  }else conditions.push("NOT EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')");
  return guardStatement(db,actor,'planInventoryReview',conditions.join(' AND '),args);
 });
}
// Legacy change approvals retain strict protection until a reviewed snapshot is supplied.
export function planIntegrityGuards(db,actor,items){const statements=[];for(const item of items||[])for(const a of item.allocations||[]){statements.push(guardStatement(db,actor,'planDataGate',"(NOT EXISTS(SELECT 1 FROM qianyi_settings WHERE stock_source='qianyi') OR EXISTS(SELECT 1 FROM qianyi_physical_stock p JOIN qianyi_quota_state q ON q.site=p.site AND q.sku=p.sku AND q.source_run=p.last_seen_run WHERE p.sku=? AND p.site=? AND q.channel=? AND p.state='current' AND julianday('now')-julianday(p.last_seen_at)<=1.5)) AND NOT EXISTS (SELECT 1 FROM inventory_balances WHERE sku=? AND site=? AND channel=? AND (qty<0 OR qty<reserved_qty OR reserved_qty<0 OR pending_shelf_qty<0 OR quarantine_qty<0))",[item.sku,a.site,a.channel,item.sku,a.site,a.channel]));}return statements;}
