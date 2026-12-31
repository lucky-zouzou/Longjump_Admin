import {ownershipCalendar,shopOwnership} from './sales-ownership.mjs';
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
 const activeAt=ownershipCalendar(versions);
 const today=new Date(now.getTime()+8*3600000).toISOString().slice(0,10),live=activeAt(today);
 const byId=new Map(users.map(u=>[u.id,u])),shopGoals=new Map(targets.map(t=>[t.shop_id,t]));
 const facts=byShop(sales),coverage=byShop(days),reviews=byShop(issues);
 const result={scopes:[],raw:[],coverage:[],reviews:[],targets:[],spend:[]},sources=new Map();
 for(const shop of shops){
  const {id,site,channel}=shop,approved=live?.shops.get(id),user=shop.user_id;
  const current=!!shop.active&&(!live||approved?.operating);
  const owner=current?(approved?approved.ownerId:user)||null:null;
  const accessMismatch=!!owner&&(owner!==user||!!approved&&(approved.site!==site||approved.channel!==channel||approved.ownerId!==owner));
  if(personal&&(!current||accessMismatch||owner!==actor.id||site!==actor.site||channel!==actor.channel))continue;
  const saved=shopGoals.get(id),window=monthWindow(month,site,now);
  const scopeMismatch=!!saved&&(saved.site!=null&&saved.site!==site||saved.channel!=null&&saved.channel!==channel);
  const goal=scopeMismatch?null:saved;
  const same=r=>r.site===site&&r.channel===channel&&window.days.includes(r.date);
  const records=(facts.get(id)||[]).filter(same),complete=new Set((coverage.get(id)||[]).filter(same).map(r=>r.date));
  const pending=(reviews.get(id)||[]).filter(same),segments=new Map();
  const {datedOwner,rosterAt}=shopOwnership(shop,activeAt,versions,(facts.get(id)||[]).filter(r=>r.site===site&&r.channel===channel));
  const monthOwner=window.end<today?datedOwner(window.end):owner;
  const editable=current&&owner&&owner===monthOwner;
  const conflict=!!(editable&&goal&&goal.owner_id!==owner);
  const get=who=>{
   const key=segment(shop,who);
   if(!segments.has(key)){
    const unassigned=current&&!owner&&!who&&window.end>=today;
    const historical=!unassigned&&(!editable||who!==owner);
    const person=byId.get(who);
    const issue=scopeMismatch?'店铺目标的站点或平台已变化，请核对':unassigned?'请先分配店铺负责人':!who?'销售缺少归属凭据':historical?'历史归属':accessMismatch?'请先同步店铺接管权限':
     !person?.active?'负责人已停用':conflict?'店铺已交接，原月度目标待核对':'';
    const scope={site,channel,shopId:id,shopName:shop.name,ownerId:who,
     ownerName:person?.name||(goal?.owner_id===who?goal.owner_name:who?'历史负责人':'待核对归属'),
     segmentKey:key,assignedDays:[],sharedInventory:true,historical,issue,
     readOnly:historical||accessMismatch||scopeMismatch||!person?.active,assignmentConflict:!!(conflict&&!historical),
     targetHandoverPending:!!(conflict&&(who===owner||who===goal.owner_id)),
     ...(admin&&conflict&&!historical?{previousTarget:goal}:{})};
    segments.set(key,{scope,rows:new Map(),sources:[]});
   }
   return segments.get(key);
  };
  if(current&&(monthOwner||window.end>=today))get(monthOwner);
  if(goal)get(goal.owner_id);
  const dates=new Map();
  for(const r of records){
   const who=r.originalOwner||datedOwner(r.date)||null;
   if(!who&&!owner&&!goal&&!user&&!admin){
    // The unassigned sales are outside this role's view; don't mislabel
    // the now-empty scope as an accepted day of zero sales.
    complete.delete(r.date);
    continue;
   }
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
   const roster=rosterAt(date);
   const operating=roster?.operating&&roster.site===site&&roster.channel===channel;
   // An operating shop can still be awaiting its first owner. Keep its missing
   // days visible and only record zero when the shop itself has a complete day.
   const expected=operating||current&&!activeAt(date)&&(who||!owner&&window.end>=today);
   if(!parts.size&&(expected||complete.has(date)||pending.some(r=>r.date===date)&&(who||current)))parts.add(get(who));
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

// Compare accepted source amounts before FX and monthly rounding. Opposite
// daily discrepancies can cancel in a monthly net. A missing side is not zero.
export function shopDifferences(team,teamFacts,shopFacts){
 const scopes=new Map(team.rows.map(r=>[[r.site,r.channel].join('|'),r])),groups=new Map();
 function add(side,facts){
  for(const fact of facts){
   const {date,site,channel}=fact,scope=scopes.get([site,channel].join('|'));
   if(!scope?.window.to||date<scope.window.from||date>scope.window.to)continue;
   const currency=fact.currency||'UNKNOWN',key=[date,site,channel,currency].join('|');
   if(!groups.has(key))groups.set(key,{date,site,channel,currency,review:scope.reviews.some(d=>d.date===date)});
   const g=groups.get(key),v=g[side]??={qty:0,amount:0};
   v.qty+=fact.qty;
   if(fact.revenue==null||fact.revenueMissing)v.amount=null;
   else if(v.amount!=null)v.amount+=fact.revenue;
  }
 }
 add('team',teamFacts);
 add('shops',shopFacts);
 const out=[];
 for(const g of groups.values()){
  const t=g.team,s=g.shops;
  const teamQty=t?.qty??null,shopQty=s?.qty??null;
  const teamAmount=t?.amount==null?null:round(t.amount),shopAmount=s?.amount==null?null:round(s.amount);
  if(teamQty===shopQty&&teamAmount===shopAmount)continue;
  const issue=!s?'仅团队有记录':!t?'仅店铺有记录':teamQty!==shopQty?'数量不一致':
   teamAmount==null||shopAmount==null?'一方金额不全':'原币金额不一致';
  out.push({date:g.date,site:g.site,channel:g.channel,currency:g.currency,review:g.review,issue,teamQty,shopQty,teamAmount,shopAmount});
 }
 return out.sort((a,b)=>b.date.localeCompare(a.date)||a.site.localeCompare(b.site)||a.channel.localeCompare(b.channel)||a.currency.localeCompare(b.currency));
}
