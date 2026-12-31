import {financeAccess} from './finance-ledger.mjs';
import {financeRows as rows,latestClosedFinanceMonth} from './finance-periods.mjs';
import {qianyiShopDirectory} from './qianyi-shops.mjs';
import {approvedOwner,ownershipCalendar} from './sales-ownership.mjs';
import {profitSource,profitFactColumns,validatedProfitFact} from './qprofit-sync.mjs';
import {assertProfitLink} from './qprofit-match.mjs';

const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const key=(...v)=>JSON.stringify(v);
const complete=new Set(['auto','manual','complete']);
const costBreakdown=new Set(['商品采购成本','采购货值成本','采购运费成本','头程成本','调拨费用','尾程费用','评测费用','包材费用','仓储费用','仓库操作费','广告费用','自定义费用','其他成本']);
const day=d=>/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const units=x=>Math.round(x*10000);
const safe=n=>Number.isSafeInteger(n)?n/10000:null;
const limit=50;
const hits=(row,q)=>!q||[row.erpNo,row.sku,row.shop,row.partnerNo,row.reference,...row.platformNos,...row.refs,...(row.skuItems||[]).map(x=>x.sku)].some(v=>v?.toLowerCase().includes(q));
const pageOf=(data,page)=>({rows:data.slice((page-1)*limit,page*limit),total:data.length,page,limit});

// Count the cost only on the completion day of the income order. Preserve both
// source documents, and never sum a parent amount with its component fields.
function project(record,shop,cutoff){
 const r=JSON.parse(record.source_json),peer=record.peer?JSON.parse(record.peer):null;
 const paired=record.status==='auto'||record.status==='manual';
 const cost=paired?peer?.cost:record.status==='complete'?r.cost:null;
 const details={...r.details};
 if(paired&&peer)for(const [k,v] of Object.entries(peer.details))if(costBreakdown.has(k))details[k]=v;
 return {...r,id:record.id,shop:shop.name,site:shop.site,channel:shop.channel,details,
  sku:r.sku||(paired&&peer?.sku)||'',partnerId:record.partner_id||'',partnerNo:peer?.erpNo||'',partnerDate:peer?.date||'',
  status:record.status,reason:record.reason,evidence:record.evidence,effectiveCost:cost??null,
  profit:r.income==null||cost==null?null:safe(units(r.income)-units(cost)),
  locked:r.date<=cutoff||Boolean(peer&&peer.date<=cutoff),salesLinked:false,tradeLinked:false,owner:''};
}

function summary(data,dimension){
 const groups=new Map();
 for(const r of data){
  if(r.status==='linked')continue;
  let label='',id='';
  if(dimension==='shop'){label=r.shop+' · '+r.shopId;id=r.shopId;}
  if(dimension==='owner'){label=r.owner||'负责人待核';id=r.ownerId||'';}
  if(dimension==='sku')label=r.sku||(r.skuItems?.length?'多 SKU · 待分摊':'未提供 SKU');
  if(dimension==='group')label=r.group||'未标注店铺组';
  const k=key(id||label,r.currency);
  const g=groups.get(k)||{label,currency:r.currency,count:0,income:0,cost:0,knownIncome:0,knownCost:0,matchedCount:0,matchedProfit:0,details:{},pending:0,auto:0,manual:0};
  if(r.income!=null){g.income+=units(r.income);g.knownIncome++;}
  if(r.effectiveCost!=null){g.cost+=units(r.effectiveCost);g.knownCost++;}
  if(!complete.has(r.status)||r.profit==null)g.pending++;
  else {g.matchedCount++;g.matchedProfit+=units(r.profit);}
  if(r.status==='auto')g.auto++;
  if(r.status==='manual')g.manual++;
  g.count++;
  for(const [field,n] of Object.entries(r.details)){
   if(n!=null)g.details[field]=(g.details[field]??0)+units(n);
  }
  groups.set(k,g);
 }
 return [...groups.values()].map(g=>{
  const cost=g.knownCost===g.count?safe(g.cost):null,income=g.knownIncome===g.count?safe(g.income):null;
  const profit=g.pending||cost==null||income==null?null:safe(g.income-g.cost);
  return {...g,income,cost,profit,matchedProfit:g.matchedCount?safe(g.matchedProfit):null,margin:profit!=null&&income>0?profit/income:null,
   details:Object.fromEntries(Object.entries(g.details).map(([k,n])=>[k,safe(n)]))};
 }).sort((a,b)=>a.currency.localeCompare(b.currency)||b.pending-a.pending||a.label.localeCompare(b.label,'zh-CN'));
}

// Only index the order IDs needed for the requested page or rollup. An ERP order
// with several products cannot be split across SKUs without line-level amounts.
async function attachEvidence(db,data){
 if(!data.length)return;
 const [users,versions]=await Promise.all([
  rows(db,'SELECT id,name FROM users'),
  rows(db,'SELECT effective_date,payload_json FROM business_directory_versions ORDER BY effective_date DESC,revision DESC')]);
 const names=new Map(users.map(u=>[u.id,u.name])),calendar=ownershipCalendar(versions);
 for(let start=0;start<data.length;start+=750){
  const slice=data.slice(start,start+750);
  const ids=JSON.stringify(slice.map(r=>[r.shopId,r.erpNo,...r.platformNos]));
  const evidence=await rows(db,`WITH input AS (
    SELECT key i,value->>0 shop,value->>1 erp,value source FROM json_each(?)
   ), refs AS (
    SELECT i,shop,erp AS number FROM input
    UNION SELECT i,shop,j.value FROM input CROSS JOIN json_each(input.source) j WHERE j.key>=2
    UNION SELECT i,shop,o.reference FROM input JOIN qianyi_order_refs o ON o.shop_id=shop AND o.order_id=erp
   )
   SELECT x.i,${profitFactColumns}
   FROM refs x JOIN erp_latest_facts f ON f.order_id=x.number AND f.shop_id=x.shop
   JOIN qianyi_runs r ON r.id=f.run_id
   WHERE f.kind IN ('sale','settlement') AND trim(x.number)<>'' AND trim(x.number,'0')<>''
   AND coalesce((SELECT disposition FROM erp_source_decisions z WHERE z.fact_id=f.id ORDER BY revision DESC LIMIT 1),'')<>'not_financial'`,[ids]);
  const index=new Map();
  for(const f of evidence){
   const r=slice[f.i];
   const fact=validatedProfitFact(f,r);
   if(!fact)continue;
   if(f.kind==='settlement'){r.tradeLinked=true;continue;}
   if(f.order_id!==r.erpNo)continue;
   const item=index.get(f.i)||{skus:new Set(),owners:new Set()};
   item.skus.add(fact.sku||'');item.owners.add(fact.ownerId||'');index.set(f.i,item);
  }
  for(const [i,r] of slice.entries()){
   const item=index.get(i);
   if(item){
    r.salesLinked=r.skuItems?.length?r.skuItems.every(x=>item.skus.has(x.sku)):!r.sku||item.skus.has(r.sku);
    if(!r.sku&&!r.skuItems?.length&&item.skus.size===1)r.sku=[...item.skus][0];
   }
   const roster=calendar(r.date)?.shops.get(r.shopId);
   const owner=item?(item.owners.size===1?[...item.owners][0]:''):approvedOwner(r,roster);
   r.ownerId=owner||'';
   r.owner=owner?names.get(owner)||'历史负责人':'负责人待核';
  }
 }
}

// Only hydrate the visible page. Source allocations are supporting documents,
// not replacements for the exported cost or separately bookable expenses.
async function attachSourceCosts(db,orders){
 if(!orders.length)return;
 const ids=new Set(orders.flatMap(r=>[r.erpNo,r.kind==='match'?r.partnerNo:''].filter(Boolean).map(no=>key(r.shopId,no))));
 const evidence=await rows(db,"SELECT scope,payload_json,fetched_at FROM qianyi_snapshots WHERE kind='extraCost' AND scope IN (SELECT value FROM json_each(?))",[JSON.stringify([...ids])]);
 const byId=new Map(evidence.map(x=>[x.scope,x]));
 for(const r of orders){
  for(const no of [r.erpNo,r.kind==='match'?r.partnerNo:'']){
   const record=no&&byId.get(key(r.shopId,no));
   if(!record)continue;
   const items=JSON.parse(record.payload_json);
   if(!items.length||items.some(x=>x.shopId!==r.shopId||x.orderNumber!==no))continue;
   const skus=new Set(r.skuItems?.length?r.skuItems.map(x=>x.sku):[r.sku].filter(Boolean));
   const different=items.some(x=>x.sku&&skus.size&&!skus.has(x.sku))||[...skus].some(s=>!items.some(x=>x.sku===s));
   (r.costSources??=[]).push({number:no,at:record.fetched_at,different,items});
  }
 }
}

async function candidates(db,q,shops,page,term,cutoff){
 const m=await db.prepare('SELECT * FROM qprofit_records WHERE id=?').bind(q.matchId).first();
 if(!m||m.kind!=='match'||!shops.has(m.shop_id))fail('未找到匹配单',404);
 if(m.partner_id||m.day<=cutoff)fail('原单已有关联或已关账',409);
 const match={...JSON.parse(m.source_json),id:m.id};
 const list=await rows(db,`SELECT * FROM qprofit_records WHERE shop_id=? AND kind='advance'
  AND partner_id IS NULL AND day>? ORDER BY day DESC,erp_no`,[m.shop_id,cutoff]);
 const available=[];
 for(const record of list){
  const b=project(record,shops.get(m.shop_id),cutoff);
  if(!hits(b,term))continue;
  try{assertProfitLink(match,b);}catch(e){if(e.status===400)continue;throw e;}
  available.push(b);
 }
 return pageOf(available,page);
}

export async function readQprofit(db,actor,q){
 await financeAccess(db,actor);
 const shops=await qianyiShopDirectory(db),byId=new Map(shops.map(s=>[s.id,s]));
 const cutoff=((await latestClosedFinanceMonth(db))||'')+'-32';
 const page=Number(q.page||1),term=String(q.search||'').trim().toLowerCase();
 if(!Number.isSafeInteger(page)||page<1||page>100000||term.length>200)fail('页码或搜索条件无效');
 if(q.matchId)return candidates(db,q,byId,page,term,cutoff);
 const {from,to,dimension='order'}=q;
 if(!day(from)||!day(to)||from>to||Date.parse(to)-Date.parse(from)>365*86400000)fail('请选择不超过 366 天的完成日期范围');
 if(!['order','shop','sku','owner','group'].includes(dimension))fail('不支持的统计维度');
 if(q.shopId&&!byId.has(q.shopId))fail('千易店铺不存在',404);
 const selected=shops.filter(s=>(!q.shopId||q.shopId===s.id)&&(!q.channel||q.channel===s.channel)&&(!q.site||q.site===s.site));
 const [list,source]=await Promise.all([
  rows(db,`SELECT r.*,b.source_json peer FROM qprofit_records r LEFT JOIN qprofit_records b ON b.id=r.partner_id AND b.partner_id=r.id
   WHERE r.day BETWEEN ? AND ? AND r.shop_id IN (SELECT value FROM json_each(?))
    AND (?='' OR r.status=?) ORDER BY r.day DESC,r.shop_id,r.erp_no,r.kind`,
   [from,to,JSON.stringify(selected.map(s=>s.id)),q.status||'',q.status||'']),
  profitSource(db,selected,from,to)
 ]);
 const projected=list.map(r=>project(r,byId.get(r.shop_id),cutoff));
 const allEvidence=dimension==='owner'||dimension==='sku'||Boolean(term);
 if(allEvidence)await attachEvidence(db,projected);
 const filtered=term?projected.filter(r=>hits(r,term)):projected;
 const result=pageOf(dimension==='order'?filtered:summary(filtered,dimension),page);
 if(dimension==='order'&&!allEvidence)await attachEvidence(db,result.rows);
 if(dimension==='order')await attachSourceCosts(db,result.rows);
 return {...result,shops,source,totals:summary(filtered,''),canImport:true};
}
