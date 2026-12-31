import {SITE_CURRENCIES} from './sales-data.mjs';
import {localDay,shiftDay} from './promotion-model.mjs';
export const targetSites=Object.keys(SITE_CURRENCIES),targetChannels=['TikTok','Shopee'];
export const round=n=>Math.round((n+Number.EPSILON)*100)/100;
export const scopeKey=r=>[r.site,r.channel,r.shopId||r.shop_id].filter(Boolean).join("|");
const reportKey=r=>r.segmentKey||scopeKey(r);
const scopeLabel=r=>[r.site,r.channel,r.shopId?(r.shopName||'店名待核实'):null].filter(Boolean).join(' · ');
export const targetFail=(message,status=400)=>{const e=new Error(message);e.status=status;throw e;};
export function targetAccess(a){
 if(!['管理员','财务','运营主管','运营'].includes(a.role)||a.role==='运营'&&(!targetSites.includes(a.site)||!targetChannels.includes(a.channel)))targetFail('当前账号无权查看月度任务与贡献',403);
}
export function targetMonth(value){if(typeof value!=='string'||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(value))targetFail('请选择有效月份');return value;}
export function monthWindow(month,site,now=new Date()){
 const from=month+'-01',end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
 const yesterday=shiftDay(localDay(now,site),-1),to=end<yesterday?end:yesterday;
 const days=[];for(let d=from;d<=to;d=shiftDay(d,1))days.push(d);
 return {from,to:to<from?null:to,end,days,expectedDays:days.length,monthDays:Number(end.slice(-2))};
}
const knownSum=(rs,k)=>{const values=rs.map(r=>r[k]).filter(v=>v!=null);return values.length?round(values.reduce((n,v)=>n+v,0)):null;};
export function summarizeTargets(rows){
 const stores=new Set(rows.map(scopeKey));
 const total={scopeCount:stores.size,assigned:rows.filter(r=>r.target).length,qty:knownSum(rows,'qty'),revenueCny:knownSum(rows,'revenueCny'),adCostCny:knownSum(rows,'adCostCny'),targetRevenue:rows.filter(r=>r.target).reduce((n,r)=>n+r.target.revenue_cny,0),targetQty:rows.filter(r=>r.target).reduce((n,r)=>n+r.target.quantity,0),budgetCny:rows.filter(r=>r.target).reduce((n,r)=>n+r.target.budget_cny,0)};
 // A historical target still contributes its budget once. It is not proof that
 // the receiving operator has accepted this month's assignment.
 total.ownerAssigned=new Set(rows.filter(r=>r.target&&!r.targetHandoverPending&&!r.readOnly).map(scopeKey)).size;
 total.pendingHandover=new Set(rows.filter(r=>r.targetHandoverPending).map(scopeKey)).size;
 for(const k of ['held','available','reserved','pending','quarantine','inventoryAnomalies','expectedDays','completeDays','adDays']){
  const list=['expectedDays','completeDays','adDays'].includes(k)?rows:[...new Map(rows.map(r=>[r.site+'|'+r.channel,r])).values()];
  total[k]=list.some(r=>r[k]===null)?null:list.reduce((n,r)=>n+r[k],0);
 }
 // Each pending Qianyi batch may affect several stores or handover segments.
 // Count it once in this view, while keeping the hold on every affected goal.
 total.reviewDays=new Set(rows.flatMap(r=>(r.reviews||[]).map(d=>[r.site,r.channel,d.date].join('|')))).size;
 total.revenueComplete=rows.length>0&&rows.every(r=>r.revenueComplete);total.costComplete=rows.length>0&&rows.every(r=>r.costComplete);total.qtyComplete=rows.length>0&&rows.every(r=>r.qtyComplete);
 total.targetRevenue=round(total.targetRevenue);total.budgetCny=round(total.budgetCny);
 // Compare like with like. A quantity-only goal does not contribute to revenue attainment.
 const revenueRows=rows.filter(r=>r.target?.revenue_cny>0),qtyRows=rows.filter(r=>r.target?.quantity>0);
 total.targetActual=knownSum(revenueRows,'revenueCny');
 total.targetActualQty=knownSum(qtyRows,'qty');
 total.untargetedRevenue=knownSum(rows.filter(r=>!r.target?.revenue_cny),'revenueCny');
 total.untargetedQty=knownSum(rows.filter(r=>!r.target?.quantity),'qty');
 total.targetSpend=knownSum(rows.filter(r=>r.target),'adCostCny');
 const comparable=(members,k)=>members.length>0&&members.every(r=>r[k]!=null&&!r.reviews?.length&&!r.targetHandoverPending);
 total.achievement=comparable(revenueRows,'revenueCny')?total.targetActual/total.targetRevenue:null;
 total.quantityAchievement=comparable(qtyRows,'qty')?total.targetActualQty/total.targetQty:null;
 total.revenueGap=total.achievement==null?null:Math.max(0,round(total.targetRevenue-total.targetActual));
 total.quantityGap=total.quantityAchievement==null?null:Math.max(0,total.targetQty-total.targetActualQty);
 total.budgetUse=total.budgetCny>0&&total.targetSpend!=null?total.targetSpend/total.budgetCny:null;
 total.overBudget=total.targetSpend==null?null:Math.max(0,round(total.targetSpend-total.budgetCny));
 total.sharedInventory=rows.some(r=>r.sharedInventory);
 total.roas=total.revenueComplete&&total.costComplete&&total.adCostCny>0?total.revenueCny/total.adCostCny:null;
 return total;
}

// A shop has one monthly goal, even when the dispatch evidence belongs to
// several operators. Only use the segments already visible to this account.
function monthlyShopRows(rows,coverage){
 const byId=new Map();
 for(const row of rows){
  if(!row.shopId)continue;
  if(!byId.has(row.shopId))byId.set(row.shopId,[]);
  byId.get(row.shopId).push(row);
 }
 return [...byId.values()].map(members=>{
  const current=members.find(r=>!r.historical),assigned=members.find(r=>r.target);
  const first=current||assigned||members[0];
  const active=members.filter(r=>r.expectedDays>0);
  const keys=new Set(members.map(r=>r.key));
  const combined={...first,keys,target:assigned?.target||null,sharedInventory:true,
   targetHandoverPending:members.some(r=>r.targetHandoverPending),
   targetRowKey:current&&!current.readOnly&&current.ownerId?current.key:null,
   ownerNames:[...new Set(members.filter(r=>r.ownerId).map(r=>r.ownerName))]};
  if(members.length>1){
   const days=new Set(members.flatMap(r=>r.assignedDays||r.window.days));
   const covered=coverage.filter(d=>keys.has(reportKey(d))&&days.has(d.date));
   combined.expectedDays=days.size;
   combined.completeDays=new Set(covered.map(d=>d.date)).size;
   combined.reviews=members.flatMap(r=>r.reviews);
   for(const k of ['qty','revenueCny','adCostCny'])combined[k]=knownSum(members,k);
   for(const k of ['qtyComplete','revenueComplete','costComplete'])combined[k]=active.length>0&&active.every(r=>r[k]);
  }
  return combined;
 });
}

function hideSharedInventory(r){
 if(r.sharedInventory)for(const k of ['held','available','reserved','pending','quarantine','inventoryShare','inventoryAnomalies'])r[k]=null;
 return r;
}

export function buildTargetReport({month,scopes,raw,spend,coverage,inventory,targets,users,fx,now=new Date(),windows,reviews=[]}){
 const targetMap=new Map(targets.map(r=>[reportKey(r),r]));
 const rows=scopes.map(scope=>{
  const key=reportKey(scope),window=windows?.[scope.site]||monthWindow(month,scope.site,now);
  const days=scope.assignedDays||window.days,within=r=>reportKey(r)===key&&days.includes(r.date);
  const records=raw.filter(within),costs=spend.filter(within),complete=new Set(coverage.filter(within).map(r=>r.date));
  const cny=(value,currency)=>value==null||!fx.rates[currency]?null:value/fx.rates[currency];
  const original=new Map(),getOriginal=c=>{if(!original.has(c))original.set(c,{currency:c,qty:0,revenue:null,adCost:null,revenueMissing:0,costMissing:0});return original.get(c);};
  let qty=0,revenue=0,adCost=0,revenueValues=0,costValues=0,revenueMissing=0,costMissing=0,adDays=0,unconverted=0,repeatedDays=0;
  for(const date of days){
   const sales=records.filter(r=>r.date===date),ads=costs.filter(r=>r.date===date),currencies=new Set([...sales.map(r=>r.currency),...ads.map(r=>r.currency)]);
   let costOk=currencies.size>0,repeat=false;
   if(!sales.length){if(complete.has(date))revenueValues++;else revenueMissing++;}
   if(!currencies.size){costMissing++;costOk=false;}
   for(const currency of currencies){
    const s=sales.find(r=>r.currency===currency),ad=ads.find(r=>r.currency===currency),o=getOriginal(currency);
    // Shop totals cover the whole day/channel, even when billed in another currency.
    // Zero here is only this currency's contribution; the total is counted in its own currency.
    const rv=s?.revenue??null,cv=ads.length?(ad?.amount??0):(s?.adCost??null);
    if(s){qty+=s.qty;o.qty+=s.qty;}
    if(rv!=null){o.revenue=(o.revenue??0)+rv;const v=cny(rv,currency);if(v==null)unconverted++;else{revenue+=v;revenueValues++;}}
    const rm=Number(s?.revenueMissing||0);revenueMissing+=rm;o.revenueMissing+=rm;
    if(cv!=null){o.adCost=(o.adCost??0)+cv;const v=cny(cv,currency);if(v==null){unconverted++;costOk=false;}else{adCost+=v;costValues++;}}
    const repeated=!ads.length&&Boolean(s?.repeated);if(repeated){repeat=true;costOk=false;}
    const missing=ads.length?0:s?Number(s.costMissing):cv==null?1:0;
    if(missing||cv==null){costOk=false;costMissing+=Math.max(1,missing);o.costMissing+=Math.max(1,missing);}
   }
   if(costOk)adDays++;if(repeat)repeatedDays++;
  }
  // Match the existing CNY sales dashboard: round each scope/currency subtotal,
  // then sum. Never round every sale or mix unconverted original currencies.
  revenue=[...original.values()].reduce((sum,o)=>sum+(o.revenue!=null&&fx.rates[o.currency]?round(o.revenue/fx.rates[o.currency]):0),0);
  adCost=[...original.values()].reduce((sum,o)=>sum+(o.adCost!=null&&fx.rates[o.currency]?round(o.adCost/fx.rates[o.currency]):0),0);
  const stock=inventory.find(r=>r.site===scope.site&&r.channel===scope.channel)||{},target=targetMap.get(key)||null;
  const ownerId=scope.shopId?scope.ownerId:target?.owner_id;
  const owner=users.find(u=>u.id===ownerId&&u.site===scope.site&&u.channel===scope.channel);
  const pending=reviews.filter(within);
  const qtyComplete=!pending.length&&days.length>0&&complete.size===days.length;
  const row={...scope,key,window,target,reviews:pending,sourceConsistent:!pending.length,ownerId,
   ownerName:scope.ownerName||target?.owner_name||owner?.name||'待分配',
   ownerValid:!!(owner?.active&&owner.role==='运营'&&!scope.readOnly&&(!target||target.owner_id===ownerId)),
   qty:records.length||complete.size?qty:null,revenueCny:revenueValues?round(revenue):null,adCostCny:costValues?round(adCost):null,
   qtyComplete,revenueComplete:qtyComplete&&!revenueMissing&&!unconverted,costComplete:days.length>0&&adDays===days.length&&!unconverted&&!repeatedDays,
   completeDays:complete.size,expectedDays:days.length,adDays,revenueMissing,costMissing,unconverted,repeatedDays,
   original:[...original.values()].map(o=>({...o,revenue:o.revenue==null?null:round(o.revenue),adCost:o.adCost==null?null:round(o.adCost)})),
   inventoryHistory:stock.history||[],held:stock.missing?null:Number(stock.held||0),available:stock.missing?null:Number(stock.available||0),reserved:Number(stock.reserved||0),pending:Number(stock.pending||0),quarantine:Number(stock.quarantine||0),inventoryAnomalies:Number(stock.anomalies||0),
  };
  row.achievement=target?.revenue_cny>0&&row.revenueCny!=null?row.revenueCny/target.revenue_cny:null;
  row.quantityAchievement=target?.quantity>0&&row.qty!=null?row.qty/target.quantity:null;
  if(pending.length||scope.targetHandoverPending){row.achievement=null;row.quantityAchievement=null;}
  row.budgetUse=target?.budget_cny>0&&row.adCostCny!=null?row.adCostCny/target.budget_cny:null;
  row.overBudget=target&&row.adCostCny!=null?Math.max(0,round(row.adCostCny-target.budget_cny)):null;
  row.roas=row.revenueComplete&&row.costComplete&&row.adCostCny>0?row.revenueCny/row.adCostCny:null;
  return row;
 });
 const shops=monthlyShopRows(rows,coverage),totalsBy=shops.length?shops:rows;
 const total=summarizeTargets(totalsBy),share=r=>({...r,revenueShare:total.revenueCny>0&&r.revenueCny!=null?r.revenueCny/total.revenueCny:null,quantityShare:total.qty>0&&r.qty!=null?r.qty/total.qty:null,inventoryShare:total.held>0&&r.held!=null?r.held/total.held:null});
 const group=(key,source=totalsBy)=>[...new Set(rows.map(key))].map(name=>{
  const members=rows.filter(r=>key(r)===name);
  return share({name,scopes:members.map(r=>r.key),scopeLabels:[...new Set(members.map(scopeLabel))],...summarizeTargets(source.filter(r=>key(r)===name))});
 });
 const people=group(r=>r.ownerId||'unassigned',rows).map(p=>{
  const person={...p,id:p.name,name:p.name==='unassigned'?(p.sharedInventory?'归属待核实':'未分配任务'):rows.find(r=>r.ownerId===p.name)?.ownerName};
  return hideSharedInventory(person);
 });
 const stores=shops.map(s=>{
  const {shopId,site,channel,ownerId,ownerName,ownerNames,targetRowKey,issue,readOnly}=s;
  const summary=summarizeTargets([s]);
  if(!summary.assigned)summary.targetRevenue=summary.targetQty=summary.budgetCny=null;
  return hideSharedInventory(share({id:shopId,name:s.shopName||'店名待核实',shopId,site,channel,
   ownerId,ownerName,ownerNames,targetRowKey,issue,readOnly,scopes:[...s.keys],scopeLabels:[scopeLabel(s)],...summary}));
 });
 return {month,rows:rows.map(share),total,groups:group(r=>r.channel),sites:group(r=>r.site),people,stores,fx,generatedAt:now.toISOString(),inventoryAt:now.toISOString()};
}
