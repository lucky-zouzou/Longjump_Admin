import {navigationForRole} from './permissions.mjs';

export const MODULE_FIELDS = {
  'closure-center':[],'warehouse-ledger':[],'operating-finance':[],'execution-finance':[],'factory-stock':[],'finance-sales':[],connections:[],'agent-pilot':[],'domestic-distribution':[],'marketing-samples':[],attendance:[],'finance-workbench':[],clearance:[],creators:[],'content-center':[],
  overview:['metrics','monthlyStatus','issues'],
  suggestions:['metrics','suggestions','submissions','skuSettings','supplyPolicies','forecastHistory','businessPartners','purchaseOrders','productionOrders','approvals','planChanges'],
  'new-products':['metrics','newProductProjects','skuSettings','users'],
  sales:['metrics','salesScopeStatus','skuSettings','adSpend','imports','salesTopSkus'],
  inventory:['inventory','countRequests','skuSettings'],
  receipt:['inboundDocuments','receipts','skuSettings','warehouses','batches','shipmentBatches','transportBatches'],
  monthly:['submissions','monthlyStatus','suggestions','skuSettings','supplyPolicies','currentMonth','approvals','users','planChanges','purchaseOrders','productionOrders'],
  approval:['approvals','submissions','monthlyStatus','skuSettings','inventory','users','purchaseOrders','productionOrders','planChanges'],
  fulfillment:['metrics','purchaseOrders','productionOrders','shipmentBatches','transportBatches','skuSettings','users','businessPartners','planChanges'],
  'production-tracking':[],
  batches:['metrics','batches','shipmentBatches','shipmentReceipts','transportBatches','transportReceipts','productionOrders','skuSettings','businessPartners','warehouses','users'],
  master:['businessPartners','warehouses','users'],
  audit:[],users:['users'],permissions:['users'],wholesale:[],distribution:[],reviews:[],'after-sales':[],'quality-incidents':[],promotions:[],'business-actions':[],'sales-targets':[],'cost-profit':[],
};
// These pages load their own authorized ledger. The shell needs only the actor
// before mounting them; dashboard and inventory pages still require their snapshot.
export function hasIndependentLedger(page){
  return Object.hasOwn(MODULE_FIELDS,page)&&MODULE_FIELDS[page].length===0;
}
export function moduleSnapshot(snapshot,module,trend='',includeFirstTrend=false){
  if(!module)return snapshot; // Legacy clients remain compatible; permissions still apply.
  const allowed=new Set(['actor','currentMonth','generatedAt','myTasks',...(MODULE_FIELDS[module]||[])]);
  const result=Object.fromEntries(Object.entries(snapshot).map(([key,value])=>[key,allowed.has(key)?value:Array.isArray(value)?[]:key==='metrics'?{}:undefined]));
  if(result.suggestions)result.suggestions=result.suggestions.map((row,index)=>{
    if(`${row.site}|${row.channel}|${row.sku}`===trend)return row;
    const {dailySeries,dailySales,adjustedDailySales,onlineDailySales,offlineDailySales,projection,demandSchedule,productionArrivalLots,simulation,...summary}=row;
    return includeFirstTrend&&index===0?{...summary,dailySeries,projection,demandSchedule}:summary;
  });
  if(module==='overview')result.issues=(result.issues||[]).slice(0,12);
  return {...result,module};
}

export const NAV_GROUPS=[
  {label:'我的工作',keys:['overview','agent-pilot','business-actions','reviews','attendance']},
  {label:'经营罗盘',keys:['sales','sales-targets']},
  {label:'订单与客户',keys:['domestic-distribution','wholesale','distribution']},
  {label:'营销与达人',keys:['creators','marketing-samples','content-center']},
  {label:'采购与生产',keys:['suggestions','monthly','approval','fulfillment','production-tracking','new-products']},
  {label:'库存与物流',keys:['inventory','warehouse-ledger','factory-stock','batches','quality-incidents','after-sales','promotions','clearance','receipt']},
  {label:'财务中心',keys:['closure-center','operating-finance','finance-sales','finance-workbench','cost-profit','execution-finance']},
  {label:'系统管理',keys:['master','users','connections','audit','permissions']},
];
export function mobileModules(role){
  const main={员工:['attendance','finance-workbench'],拍摄剪辑:['content-center'],达人BD:['creators'],管理员:['overview','approval','wholesale','inventory'],财务:['finance-sales','finance-workbench','wholesale','overview'],销售:['wholesale','quality-incidents','production-tracking'],运营:['sales','overview','quality-incidents','reviews'],供应链:['overview','fulfillment','batches','inventory'],工厂:['fulfillment','production-tracking','sales','quality-incidents'],海运:['batches','production-tracking','overview']}[role]||['overview','new-products','reviews'];
  return main.filter(key=>navigationForRole(role).includes(key)).slice(0,4);
}
export function readWorkspaceRoute(search=''){
  const q=new URLSearchParams(search);
  return {page:q.get('page')||'home',entity:q.get('entity')||'',view:q.get('view')||'',month:q.get('month')||'',search:q.get('search')||'',status:q.get('status')||'all'};
}
export function workspaceUrl(route){
  const q=new URLSearchParams();
  for(const key of ['page','entity','view','month','search','status'])if(route[key]&&!(key==='status'&&route[key]==='all'))q.set(key,String(route[key]));
  return '/?'+q.toString();
}
export const draftKey=(actor,key)=>`lj-draft:v1:${encodeURIComponent(actor)}:${key}`;
export function readDraft(storage,actor,key,now=Date.now()){
  try{const item=JSON.parse(storage.getItem(draftKey(actor,key))||'null');if(item&&item.actor===actor&&item.version===1&&Number.isFinite(item.savedAt)&&now>=item.savedAt&&now-item.savedAt<7*86400000)return item.value;}catch{}return null;
}
export function writeDraft(storage,actor,key,value,now=Date.now()){
  storage.setItem(draftKey(actor,key),JSON.stringify({actor,version:1,savedAt:now,value}));
}

export function validOrderDraft(value){
  if(!value||typeof value!=='object'||!value.form||!Array.isArray(value.items)||!value.items.length)return false;
  const form=value.form;
  return (form.websiteLeadId===undefined||typeof form.websiteLeadId==='string'&&form.websiteLeadId.length<=100)&&(form.websiteInquiryId===undefined||typeof form.websiteInquiryId==='string'&&form.websiteInquiryId.length<=80)&&['customerId','businessDate','paymentTerms','saleType','businessCode','dueDate','note'].every(k=>typeof form[k]==='string')&&typeof form.invoiceRequired==='boolean'&&value.items.every(row=>row&&['sku','qty','unitPrice','productColor','productSize'].every(k=>typeof row[k]==='string'));
}

// A route can arrive before both the lazy component and its API result.
// Stop looking on navigation or user interaction so a late response never
// takes focus back while someone is already editing another document.
export function focusWorkspaceEntity(root,entity,host=window){
 if(!root||!entity)return;
 const selector='[data-entity-id="'+host.CSS.escape(entity)+'"]';
 let observer,timeout,stopped=false;
 const events=['pointerdown','keydown','wheel','touchstart'];
 const stop=()=>{
  stopped=true;observer?.disconnect();host.clearTimeout(timeout);
  for(const event of events)host.removeEventListener(event,stop,true);
 };
 const locate=()=>{
  if(stopped)return;
  const target=root.querySelector(selector);
  if(!target)return;
  stop();
  for(let node=target;node&&node!==root;node=node.parentElement){
   if(node.tagName==='DETAILS')node.open=true;
  }
  target.scrollIntoView({block:'center',behavior:host.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  target.focus({preventScroll:true});
 };
 locate();
 if(!stopped){
  observer=new host.MutationObserver(locate);
  observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['data-entity-id']});
  timeout=host.setTimeout(stop,15000);
  for(const event of events)host.addEventListener(event,stop,{capture:true,passive:true});
 }
 return stop;
}
