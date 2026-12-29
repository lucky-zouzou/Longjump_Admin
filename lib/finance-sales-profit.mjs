import {operatingFinanceSnapshot} from './operating-finance.mjs';
import {costKeys,fieldLabels,metrics,ratio,sumKnown} from './operating-finance-model.mjs';
import {erpShopSales} from './erp-sales-source.mjs';
import {shopSalesCheck} from './shop-finance-bridge.mjs';
import {matchSettlementSources} from './settlement-source.mjs';
import {latestDocuments} from './finance-ledger.mjs';

const fields=['revenue',...costKeys];
const key=r=>JSON.stringify([r.site,r.channel]);
const online=r=>r.channel==='TikTok'||r.channel==='Shopee';
const unique=items=>[...new Set(items)];
const amountSum=values=>{
 const total=sumKnown(values).value;
 return Number.isSafeInteger(total)?total:null;
};

// No month-to-date review exists for an arbitrary slice. Report pending
// shops from the effective directory without reading the full lot history.
function waiting(period,reason,blocked=false){
 const {month,from,to,evidence}=period,shops=new Map();
 for(const w of evidence?.costs?.windows||[]){
  if(w.date>to||w.to<from||!online(w))continue;
  const {shopId,shop,site,channel}=w;
  shops.set(shopId,{shopId,shop,site,channel,issues:[reason]});
 }
 const rows=[...shops.values()];
 return {month,rows,issues:blocked||!rows.length?[reason]:[],blocked:blocked||!rows.length};
}

function basisIssues(row){
 const b=row.closingBasis;
 if(!b)return ['缺少店铺核定依据'];
 const issues=[...(b.reasons||[])];
 if(!row.actualVersion&&!issues.length)issues.push('待财务核定店铺期间账');
 if(row.actualStale)issues.push('核定后来源已变化');
 if(row.independentReview===false)issues.push('经营预估与财务核定须由不同人员完成');
 if(row.missingDates?.length)issues.push('发货日报缺 '+row.missingDates.length+' 天');
 if(row.sources?.crossPeriod?.length)issues.push('平台结算账期跨出所选期间');
 const missing=fields.filter(k=>!Number.isSafeInteger(row.automatic?.actual?.[k]));
 if(missing.length)issues.push('待补'+missing.map(k=>fieldLabels[k]).join('、'));
 if(fields.some(k=>row.actual?.[k]!==row.automatic?.actual?.[k]))issues.push('手工核定与当前原单存在差额');
 if(!b.ready&&!issues.length)issues.push('店铺核定依据不完整');
 return unique(issues);
}

function checkStatements(shops,documents,shopDays,archive){
 const referenced=new Set(shops.flatMap(s=>s.sources?.settlements?.map(d=>d.id)||[]));
 const active=latestDocuments(documents.filter(d=>d.kind==='platform_settlement'))
  .filter(d=>d.status==='active'&&d.data.shopId&&referenced.has(d.id));
 const byId=new Map(active.map(d=>[d.id,d]));
 const bad=archive?archive.quality.settlementIssues:matchSettlementSources(active,shopDays)
  .filter(d=>d.differenceMinor!==0||d.missingDates.length);
 const mismatches=new Set(bad?.map(d=>d.reference));
 return row=>{
  const statements=row.sources?.settlements;
  if(!bad||!statements?.length||statements.some(s=>{
   const d=byId.get(s.id);
   return !d||d.business_key!==s.key||d.data.shopId!==row.id||key(d)!==key(row)
    ||d.data.from!==s.from||d.data.to!==s.to||d.currency!==s.currency||d.data.fees!==s.fees;
  }))return ['缺少对应的有效店铺结算单'];
  return statements.some(s=>mismatches.has(s.key))?['结算总额与店铺发货记录不一致或缺日']:[];
 };
}

function frozenIssues(row,accounting){
 const matching=accounting.shops.filter(s=>s.shopId===row.id);
 const entry=matching[0],m=metrics(row.actual);
 if(matching.length!==1||entry.site!==row.site||entry.channel!==row.channel||
  entry.sourceHash!==row.sourceHash||entry.actualVersion!==row.actualVersion||
  entry.revenueCnyMinor!==m.revenue||entry.costCnyMinor!==m.totalCost||entry.profitCnyMinor!==m.profit)
  return ['关账时未能核对该店铺的利润依据'];
 return [];
}

// Only the finance dashboard calls this, after verifying headquarters access.
// Closed months use both the frozen operating values and the matched period ledger.
export async function readProfitPeriod(db,period,getContext){
 const {month,from,to,closed,archive,evidence,sampleCosts}=period;
 if(from!==month+'-01')return waiting(period,'店铺核算从月初起算，请将开始日期选为当月 1 日',true);
 let report,accounting,checkSales,shopDays;
 if(closed){
  report=archive?.operatingFinance;
  accounting=archive?.quality?.shopAccounting;
  if(!report||!Array.isArray(accounting?.shops))return waiting(period,'关账快照未留存完整店铺核算依据',true);
  if(report.from!==from||report.to!==to||accounting.from!==from||accounting.to!==to)
   return waiting(period,'已关账月份请选完整账期，利润不按天分摊',true);
 }else{
  const review=await db.prepare("SELECT 1 FROM operating_finance_versions WHERE month=? AND through_date=? AND basis='actual' LIMIT 1").bind(month,to).first();
  if(!review)return waiting(period,'截至 '+to+' 的店铺期间账待财务核定');
  const [context,acceptedDays]=await Promise.all([getContext(),erpShopSales(db,from,to)]);
  shopDays=acceptedDays;
  report=await operatingFinanceSnapshot(db,{month,from,to,acceptedDays},context,sampleCosts);
  const sales=context.sales.filter(s=>online(s)&&!s.reversed_at&&s.qty>0&&s.business_date>=from&&s.business_date<=to);
  checkSales=shopSalesCheck(sales,acceptedDays);
 }
 const shops=report.rows.filter(r=>online(r)&&(r.expectedDays||r.knownQty||r.actualVersion));
 const docs=closed?archive.financeSalesRangeSource?.documents:await period.documents;
 const statementIssues=checkStatements(shops,docs||[],shopDays,archive);
 const byScope=new Map(),checks=new Map();
 for(const r of shops){
  const scope=key(r);
  if(!byScope.has(scope))byScope.set(scope,[]);
  byScope.get(scope).push(r);
 }
 if(checkSales)for(const [scope,items] of byScope)checks.set(scope,checkSales(items));
 const rows=shops.map(r=>{
  const issues=basisIssues(r);
  if(!issues.length)issues.push(...statementIssues(r));
  if(closed&&!issues.length)issues.push(...frozenIssues(r,accounting));
  if(!closed)issues.push(...checks.get(key(r)));
  return {shopId:r.id,shop:r.name,site:r.site,channel:r.channel,values:r.automatic?.actual,issues};
 });
 const issues=[];
 for(const r of evidence?.online||[]){
  if(r.date<=to&&r.qty>0&&online(r)&&!byScope.has(key(r)))issues.push(r.site+' '+r.channel+' 有销售未对应到店铺');
 }
 if(!rows.length)issues.push('所选期间缺少店铺经营范围');
 return {month,rows,issues:unique(issues),blocked:!rows.length};
}

// Keep pending stores visible. A shop may change name or start operating in
// a later month. Never group by display name or rank only its profitable months.
export function assembleSalesProfit(parts,from,to){
 const byId=new Map(),issues=[];
 const reason=(part,text)=>parts.length>1?part.month+' '+text:text;
 for(const p of parts){
  issues.push(...p.issues.map(text=>reason(p,text)));
  for(const row of p.rows){
   if(!byId.has(row.shopId))byId.set(row.shopId,[]);
   byId.get(row.shopId).push({...row,month:p.month,issues:row.issues.map(text=>reason(p,text))});
  }
 }
 if(!to)issues.push('所选期间还没有已结束的完整日');
 const blocked=parts.some(p=>p.blocked);
 const rows=[];
 for(const [shopId,group] of byId){
  const {shop,site,channel}=group.at(-1),gaps=group.flatMap(r=>r.issues);
  if(blocked)gaps.push('所选账期未完整覆盖');
  if(new Set(group.map(key)).size!==1)gaps.push('店铺站点或平台发生变化');
  if(new Set(group.map(r=>r.month)).size!==group.length)gaps.push('同一店铺存在重复期间账');
  const values=Object.fromEntries(fields.map(k=>[k,amountSum(group.map(r=>r.values?.[k]))]));
  const m=metrics(values);
  if((!Number.isSafeInteger(m.totalCost)||!Number.isSafeInteger(m.profit))&&!gaps.length)gaps.push('收入或成本未核齐');
  const valid=!gaps.length;
  rows.push({shopId,shop,site,channel,rank:null,issues:unique(gaps),
   costs:Object.fromEntries(costKeys.map(k=>[k,values[k]])),
   revenueCnyMinor:values.revenue,costCnyMinor:m.totalCost,profitCnyMinor:valid?m.profit:null,profitRate:valid?m.profitRate:null});
 }
 rows.sort((a,b)=>Number(!!a.issues.length)-Number(!!b.issues.length)||
  (b.profitCnyMinor??0)-(a.profitCnyMinor??0)||a.shopId.localeCompare(b.shopId));
 const ranked=rows.filter(r=>!r.issues.length);
 ranked.forEach((r,i)=>{r.rank=i&&r.profitCnyMinor===ranked[i-1].profitCnyMinor?ranked[i-1].rank:i+1;});
 const total=field=>amountSum(ranked.map(r=>r[field]));
 const revenueCnyMinor=total('revenueCnyMinor'),costCnyMinor=total('costCnyMinor'),profitCnyMinor=total('profitCnyMinor');
 if(ranked.length&&[revenueCnyMinor,costCnyMinor,profitCnyMinor].includes(null))issues.push('合计金额超出核算范围');
 return {from,to,rows,rankedCount:ranked.length,complete:!!ranked.length&&ranked.length===rows.length&&!issues.length,
  revenueCnyMinor,costCnyMinor,profitCnyMinor,profitRate:ratio(profitCnyMinor,revenueCnyMinor),issues};
}
