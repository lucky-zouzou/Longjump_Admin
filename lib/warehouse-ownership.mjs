// Ownership is a read projection over accepted quantities. It never posts stock.
// Factories can hold company/vendor lots separately. An ERP warehouse can only
// inherit one owner if it is explicitly confirmed to be an exclusive warehouse.
const scopeKey=(key,scope)=>JSON.stringify([key,scope]);
const scopeFor=s=>s.kind==='factory'?s.ownerKind:'exclusive';
const slotFor=s=>scopeKey(s.warehouseKey,scopeFor(s));
const warehouseSnapshot=w=>JSON.stringify({key:w.key,name:w.name,mode:w.mode,site:w.site,channel:w.channel});
export const historicalBatch=value=>!value?.trim()||/^(历史库存|期初库存|历史|未知|待补|不详|N\/?A|UNKNOWN|—|-)$/i.test(value.trim());

export function ownershipIndex(base,rules,approved,pending,returns){
 const slots=new Map(),ownerSeen=new Map();
 function add(w,scope,present){
  const id=scopeKey(w.key,scope);
  if(!slots.has(id))slots.set(id,{id,warehouse:w,warehouseKey:w.key,warehouseName:w.name,site:w.site,channel:w.channel,
   registry:warehouseSnapshot(w),present,scope,revision:0,active:null,pending:null,history:[],block:'',sourceCount:0,unresolved:0});
  return slots.get(id);
 }
 for(const w of base.warehouses){
  if(w.mode==='factory'){add(w,'company',true);add(w,'supplier',true);}
  if(w.mode==='qianyi')add(w,'exclusive',true);
 }
 // Newest revisions first. A declined proposal does not revoke a prior approval.
 for(const row of rules){
  const slot=add(JSON.parse(row.warehouse_json),row.owner_scope,false);
  slot.revision=Math.max(slot.revision,row.revision);
  slot.history.push(row);
  if(row.status==='approved'&&!slot.active)slot.active=row;
  if(row.status==='pending')slot.pending=row;
 }
 function observed(id,owner){
  if(!ownerSeen.has(id))ownerSeen.set(id,new Set());
  ownerSeen.get(id).add(owner);
 }
 for(const latest of [approved,pending])for(const m of latest.values()){
  const source=m.source||JSON.parse(m.source_json);
  for(const row of m.allocations||JSON.parse(m.allocations_json))observed(slotFor(source),row.ownerId);
 }
 for(const r of returns)if(r.mode==='qianyi'&&r.qty>r.written_off_qty)observed(scopeKey(r.warehouse_key,'exclusive'),r.owner_id);
 for(const s of base.sources){
  const slot=slots.get(slotFor(s));
  if(slot&&s.valid&&s.fresh&&s.total>0){
   slot.sourceCount++;
   if(!approved.has(s.key)&&!pending.has(s.key))slot.unresolved++;
  }
 }
 for(const slot of slots.values()){
  slot.observed=[...(ownerSeen.get(slot.id)||[])];
  if(!slot.present)slot.block='原仓库未返回或已停用';
  else if(slot.warehouse.mode==='qianyi'&&!base.snapshot?.fresh)slot.block='请先更新千易库存快照';
  else if(slot.observed.length>1)slot.block='同一范围有多个货权主体，按实际批次核对';
  slot.activeIssue=slot.active?.owner_id?ruleConflict(slot,slot.active):'';
  slot.pendingIssue=slot.pending?.owner_id?ruleConflict(slot,slot.pending):'';
  slot.status=slot.pending?'pending':slot.activeIssue?'conflict':slot.active?.owner_id?'active':slot.observed.length>1?'mixed':'unset';
 }
 return slots;
}

export function ruleConflict(slot,rule){
 if(slot.block)return slot.block;
 if(slot.registry!==rule.warehouse_json)return '仓库名称、国家或渠道已变化，请重核归属';
 if(slot.observed.some(id=>id!==rule.owner_id))return '与已登记货权或退货主体冲突，请核对仓库适用范围';
 return '';
}

export function sourceOwnership(s,state,slots){
 // A manual split always has precedence. Never reassign a stale/invalid source.
 if(state!=='unmapped')return {state,maintenance:false};
 const slot=slots.get(slotFor(s));
 const factoryLot=s.kind==='factory'&&s.batchDocumented&&!historicalBatch(s.reference);
 const detail={state,maintenance:true,originLot:factoryLot?s.reference:'',
  history:s.kind==='local'||s.kind==='factory'&&!factoryLot,ruleId:slot?.id};
 if(!slot?.active?.owner_id||slot.activeIssue)return detail;
 const active=slot.active;
 return {...detail,ownerId:active.owner_id,ownerName:active.owner_name,ruleRevision:active.revision,
  state:factoryLot?'automatic':'ownerOnly',maintenance:!factoryLot};
}
