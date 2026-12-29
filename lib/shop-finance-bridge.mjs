import {metrics,costKeys} from './operating-finance-model.mjs';

const scopeKey=r=>JSON.stringify([r.site,r.channel]);
const saleSignature=s=>JSON.stringify([s.id,s.qty,s.reported_amount,s.currency,s.reversed_at,s.business_date,...(s.stockChannels?[s.stockChannels]:[])]);
const group=(rows,key)=>{const out=new Map();for(const row of rows){const k=key(row);if(!out.has(k))out.set(k,[]);out.get(k).push(row);}return out;};

// Landed goods cost and store overhead are separate evidence chains. A missing
// SKU advertising allocation must not invalidate an independently reviewed lot.
export function reviewedLandedEvidence(context){
 const sales=new Map(context.sales.map(s=>[s.id,s])),lots=new Map(context.state.lots.map(l=>[l.ticket.business_key+'|'+l.lineKey,l]));
 const evidence=new Map(),invalid=new Set();
 for(const order of context.state.orders)for(const e of order.evidence){
  const sale=sales.get(e.salesRecordId),lot=lots.get(e.ticketKey+'|'+e.lineKey);
  const valid=sale&&!sale.reversed_at&&order.data.salesBasis?.[sale.id]===saleSignature(sale)&&lot&&lot.ticket.id===e.costRecordId&&lot.ticket.reviewed_at&&!lot.estimated&&!lot.missing.length&&lot.used<=lot.qty&&Number.isSafeInteger(e.qty)&&e.qty>0&&Object.values(e.costs).every(n=>Number.isSafeInteger(n)&&n>=0);
  if(!valid){invalid.add(e.salesRecordId);continue;}
  if(!evidence.has(sale.id))evidence.set(sale.id,[]);evidence.get(sale.id).push(e);
 }
 for(const [id,es] of evidence){const sale=sales.get(id);if(invalid.has(id)||context.state.usedSales.get(id)!==sale.qty||es.reduce((n,e)=>n+e.qty,0)!==sale.qty)evidence.delete(id);}
 return evidence;
}

export function shopClosingBasis(row){
 const required=['revenue',...costKeys],source=row.automatic.actual;
 const missing=required.filter(k=>!Number.isSafeInteger(source[k]));
 const manualDifferences=required.filter(k=>Number.isSafeInteger(source[k])&&row.actual[k]!==source[k]);
 const reasons=[];
 if(!row.expectedDays)reasons.push('店铺经营范围待核定');
 if(row.missingDates.length)reasons.push('店铺销售来源缺日');
 if(missing.length)reasons.push('实际来源未齐全');
 if(row.independentReview===false)reasons.push('经营预估与财务核定须由不同人员完成');
 if(!row.actualVersion)reasons.push('待财务核定店铺期间账');
 if(row.actualStale)reasons.push('核定后来源已变化');
 if(manualDifferences.length)reasons.push('手工核定与当前原单存在差额');
 return {ready:!reasons.length,reasons,missing,manualDifferences,revision:row.actualVersion,sourceHash:row.sourceHash};
}

// Validate each shared sale against ALL shop lines in its site and channel.
// A store's share alone cannot prove that the shipment was counted once.
export function shopSalesCheck(sourceSales,shopDays){
 const salesByScope=group(sourceSales,scopeKey),facts=shopDays.flatMap(d=>d.lines.map(l=>({...l,shopId:d.shopId,site:d.site,channel:d.channel,date:d.date}))),bySale=group(facts,l=>l.salesRecordId);
 return shops=>{
  const scope=scopeKey(shops[0]),reasons=[],ss=salesByScope.get(scope)||[],saleIds=new Set(ss.map(s=>s.id)),shopIds=new Set(shops.map(s=>s.id));
  for(const sale of ss){const fs=bySale.get(sale.id)||[];
   if(!Number.isFinite(sale.reported_amount)||!fs.length||new Set(fs.map(f=>f.id)).size!==fs.length||fs.reduce((n,f)=>n+f.qty,0)!==sale.qty||fs.some(f=>!shopIds.has(f.shopId)||scopeKey(f)!==scope||f.date!==sale.business_date||f.sku!==sale.sku||f.currency!==sale.currency||!Number.isSafeInteger(f.qty)||f.qty<=0||!Number.isFinite(f.amount))||fs.reduce((n,f)=>n+Math.round(f.amount*100),0)!==Math.round(sale.reported_amount*100)){reasons.push('销售与店铺来源未完整且唯一对应');break;}
  }
  if(facts.some(f=>scopeKey(f)===scope&&!saleIds.has(f.salesRecordId)))reasons.push('存在未对应有效销售的店铺来源');
  return reasons;
 };
}

// A whole site/platform period changes accounting basis only when every store
// and every accepted sales record is covered. Never infer a historical shop
// split, distribute store overhead to SKUs, or count both ledgers' profit.
export function mergeShopPeriodProfit(legacy,{report,shopDays,sales,orders,from,to,ads=[],rates={},usedSales=new Map()}){
 const accounting={version:1,from,to,scopes:[],shops:[],pending:[],advertisingComparisons:[]};
 if(!report||report.from!==from||report.to!==to)return {...legacy,shopAccounting:accounting};
 const sourceSales=sales.filter(s=>!s.reversed_at&&s.qty>0&&s.business_date>=from&&s.business_date<=to),checkSales=shopSalesCheck(sourceSales,shopDays);
 const reportRows=report.rows.filter(r=>r.expectedDays||r.knownQty),byScope=group(reportRows,scopeKey);
 const accepted=new Set(),orderScopes=new Map(orders.map(o=>[o.id,scopeKey(o)]));
 for(const [scope,shops] of byScope){
  const reasons=[];
  if(shops.some(s=>!s.closingBasis?.ready))reasons.push('该范围仍有店铺未完成来源核定');
  reasons.push(...checkSales(shops));
  if(legacy.profitSummary.lines.some(l=>scopeKey(l)===scope&&!l.saleIds.length))reasons.push('存在未关联销售的旧核算记录');
  if(reasons.length){accounting.pending.push({scope:JSON.parse(scope),reasons:[...new Set(reasons)]});continue;}
  accepted.add(scope);accounting.scopes.push(JSON.parse(scope));
  for(const shop of shops){const m=metrics(shop.actual);accounting.shops.push({shopId:shop.id,shop:shop.name,site:shop.site,channel:shop.channel,currency:'CNY',from,to,sourceHash:shop.sourceHash,actualVersion:shop.actualVersion,profitCnyMinor:m.profit,revenueCnyMinor:shop.actual.revenue,costCnyMinor:m.totalCost,sources:shop.sources});}
  const reported=ads.filter(a=>scopeKey(a)===scope),currencies=[...new Set(reported.map(a=>a.currency))];
  accounting.advertisingComparisons.push({scope:JSON.parse(scope),sourceIds:reported.map(a=>a.id),reported:currencies.map(currency=>({currency,amountMinor:reported.filter(a=>a.currency===currency).reduce((n,a)=>n+Math.round(a.amount*100),0)})),reviewedCnyMinor:shops.reduce((n,s)=>n+s.actual.ads,0),reportedCnyMinor:reported.every(a=>rates[a.currency])?reported.reduce((n,a)=>n+Math.round(Math.round(a.amount*100)*rates[a.currency].rate),0):null,method:'店铺期间已复核实际消耗作为财务口径；原运营填报保留作差异复盘，不另分摊成 SKU 实际投入'});
 }
 if(!accepted.size)return {...legacy,shopAccounting:accounting};
 const covered=l=>accepted.has(scopeKey(l)),issues=legacy.profitSummary.issues.filter(i=>!accepted.has(i.order?orderScopes.get(i.order):scopeKey(i)));
 const lines=legacy.profitSummary.lines.map(l=>covered(l)?{...l,basis:'店铺期间核算',confirmed:null,estimated:0,reason:'店铺共用费用未归因到 SKU；利润保留在店铺期间账',nonBlocking:true,shopAccounting:true}:l);
 for(const shop of accounting.shops)lines.push({site:shop.site,channel:shop.channel,date:to,sku:'',saleIds:[],batchIds:[],shopId:shop.shopId,shop:shop.shop,sourceHash:shop.sourceHash,actualVersion:shop.actualVersion,from,to,basis:'店铺期间核算',confirmed:shop.profitCnyMinor,estimated:0,reason:'',shopAccounting:true});
 const pendingSalesAmounts={};
 for(const line of lines.filter(l=>l.reason&&!l.nonBlocking))for(const sale of sourceSales.filter(s=>line.saleIds.includes(s.id))){const amount=pendingSalesAmounts[sale.currency]??={knownAmount:0,missingAmountRows:0};if(sale.reported_amount==null)amount.missingAmountRows++;else amount.knownAmount+=sale.reported_amount;}
 return {...legacy,profitSummary:{...legacy.profitSummary,confirmed:lines.reduce((n,l)=>n+(l.confirmed??0),0),estimated:lines.reduce((n,l)=>n+(l.estimated??0),0),pending:issues.length,pendingSalesAmounts,lines,issues},adGaps:legacy.adGaps.filter(g=>!accepted.has(JSON.stringify(g.scope.slice(0,2)))),uncoveredSales:sourceSales.filter(s=>!accepted.has(scopeKey(s))&&s.qty>(usedSales.get(s.id)||0)).length,shopAccounting:accounting};
}
