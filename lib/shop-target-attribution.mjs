import {monthWindow,round} from './sales-target-model.mjs';

const segment=(shop,owner)=>JSON.stringify([shop.site,shop.channel,shop.id,owner]);
const byShop=rows=>{
 const map=new Map();
 for(const r of rows){
  if(!map.has(r.shopId))map.set(r.shopId,[]);
  map.get(r.shopId).push(r);
 }
 return map;
};

// The accepted sale freezes attribution. A dated operating roster may fill a missing
// owner, never reassign a sale or grant access to the shop. Goals are independent.
export function shopAttribution({month,now,actor,shops,versions,users,sales,days,issues,targets}){
 const personal=actor.role==='运营',admin=actor.role==='管理员';
 const calendar=versions.map(v=>({date:v.effective_date,shops:new Map(JSON.parse(v.payload_json).map(s=>[s.id,s]))}));
 const activeAt=date=>calendar.find(v=>v.date<=date);
 const today=new Date(now.getTime()+8*3600000).toISOString().slice(0,10),live=activeAt(today);
 const byId=new Map(users.map(u=>[u.id,u])),shopGoals=new Map(targets.map(t=>[t.shop_id,t]));
 const facts=byShop(sales),coverage=byShop(days),reviews=byShop(issues);
 const result={scopes:[],raw:[],coverage:[],reviews:[],targets:[],spend:[]},sources=new Map();
 for(const shop of shops){
  const {id,site,channel}=shop,approved=live?.shops.get(id),user=shop.user_id;
  const current=!!shop.active&&(!live||approved?.operating);
  const owner=current?(approved?.ownerId||user):null;
  const accessMismatch=!!owner&&(owner!==user||!!approved&&(approved.site!==site||approved.channel!==channel||approved.ownerId!==owner));
  if(personal&&(!current||accessMismatch||owner!==actor.id||site!==actor.site||channel!==actor.channel))continue;
  const goal=shopGoals.get(id),window=monthWindow(month,site,now);
  const same=r=>r.site===site&&r.channel===channel&&window.days.includes(r.date);
  const records=(facts.get(id)||[]).filter(same),complete=new Set((coverage.get(id)||[]).filter(same).map(r=>r.date));
  const pending=(reviews.get(id)||[]).filter(same),segments=new Map();
  const rosterAt=date=>activeAt(date)?.shops.get(id);
  const firstRoster=calendar.length?activeAt(calendar.at(-1).date)?.shops.get(id):null;
  // A first-time setup can attach earlier reports from the same month. Do not
  // project a new assignment backwards over another owner or a previous month.
  const firstDate=calendar.at(-1)?.date||shop.assigned_at?.slice(0,10);
  const initialOwner=firstRoster?.operating?firstRoster.ownerId:!calendar.length?user:null;
  const fallback=initialOwner&&firstDate?.slice(0,7)<=month?initialOwner:null;
  const changed=records.some(r=>r.originalOwner&&r.originalOwner!==fallback);
  const datedOwner=date=>{
   const entry=rosterAt(date);
   if(entry)return entry.operating&&entry.site===site&&entry.channel===channel?entry.ownerId:null;
   return activeAt(date)||changed&&date<firstDate?null:fallback;
  };
  const monthOwner=window.end<today?datedOwner(window.end):owner;
  const editable=current&&owner&&owner===monthOwner;
  const conflict=!!(editable&&goal&&goal.owner_id!==owner);
  const get=who=>{
   const key=segment(shop,who);
   if(!segments.has(key)){
    const historical=!editable||who!==owner;
    const person=byId.get(who);
    const issue=!who?'销售缺少归属凭据':historical?'历史归属':accessMismatch?'请先同步店铺接管权限':
     !person?.active?'负责人已停用':conflict?'店铺已交接，原月度目标待核对':'';
    const scope={site,channel,shopId:id,shopName:shop.name,ownerId:who,
     ownerName:person?.name||(goal?.owner_id===who?goal.owner_name:who?'历史负责人':'待核对归属'),
     segmentKey:key,assignedDays:[],sharedInventory:true,historical,issue,
     readOnly:historical||accessMismatch||!person?.active,assignmentConflict:!!(conflict&&!historical),
     ...(admin&&conflict&&!historical?{previousTarget:goal}:{})};
    segments.set(key,{scope,rows:new Map(),sources:[]});
   }
   return segments.get(key);
  };
  if(current&&monthOwner)get(monthOwner);
  if(goal)get(goal.owner_id);
  const dates=new Map();
  for(const r of records){
   const who=r.originalOwner||datedOwner(r.date)||null;
   if(!who&&!owner&&!goal&&!user)continue;
   const part=get(who);
   if(!dates.has(r.date))dates.set(r.date,new Set());
   dates.get(r.date).add(part);
   part.sources.push({date:r.date,owner:r.originalOwner||null,basis:r.originalOwner?'发货记录':!who?'归属待核实':rosterAt(r.date)?'当日店铺名单':'初始店铺归属'});
   const k=r.date+'|'+r.currency,merged=part.rows.get(k);
   if(!merged)part.rows.set(k,{...r,segmentKey:part.scope.segmentKey});
   else{
    merged.qty+=r.qty;merged.costMissing+=r.costMissing;merged.revenueMissing+=r.revenueMissing;
    if(r.revenue!=null)merged.revenue=(merged.revenue??0)+r.revenue;
   }
  }
  for(const date of window.days){
   const parts=dates.get(date)||new Set(),who=datedOwner(date);
   if(!parts.size&&who&&(current||complete.has(date)||pending.some(r=>r.date===date)))parts.add(get(who));
   for(const part of parts){
    const {segmentKey,ownerId}=part.scope;
    if(personal&&ownerId!==actor.id)continue;
    part.scope.assignedDays.push(date);
    if(complete.has(date))result.coverage.push({date,segmentKey});
    for(const i of pending.filter(r=>r.date===date)){
     const previous=[...part.rows.values()].filter(r=>r.date===date);
     result.reviews.push({date,segmentKey,previousQty:i.previousQty==null?null:previous.reduce((n,r)=>n+r.qty,0),
      pendingQty:parts.size===1&&who===ownerId?i.pendingQty:null});
    }
   }
  }
  for(const {scope,rows,sources:lines} of segments.values()){
   if(personal&&scope.ownerId!==actor.id)continue;
   if(goal&&scope.ownerId===goal.owner_id)result.targets.push({...goal,segmentKey:scope.segmentKey});
   result.scopes.push(scope);
   result.raw.push(...rows.values());
   if(lines.length)sources.set(scope.segmentKey,{id,site,channel,lines});
  }
 }
 return {result,sources};
}

export function reconcileShopReport(team,shops){
 const diff=(a,b)=>a==null||b==null?null:Math.round((a-b)*100)/100;
 const allocated=shops.rows.filter(r=>r.target);
 for(const r of team.rows){
  const members=allocated.filter(s=>r.site===s.site&&r.channel===s.channel);
  r.shopAllocation={revenue:round(members.reduce((n,s)=>n+s.target.revenue_cny,0)),
   budget:round(members.reduce((n,s)=>n+s.target.budget_cny,0)),
   quantity:members.reduce((n,s)=>n+s.target.quantity,0)};
 }
 return {revenueDelta:diff(team.total.revenueCny,shops.total.revenueCny),qtyDelta:diff(team.total.qty,shops.total.qty)};
}
