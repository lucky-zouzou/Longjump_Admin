import {personalSalesScope,attributedSales,shopDays} from './sales-shop-scope.mjs';
import {salesMoneySql} from './sales-money-quality.mjs';
import {offlineSalesSql,salesWindow} from './sales-window.mjs';
import {canReadDomain} from './permissions.mjs';
import {SITE_CURRENCIES} from './sales-data.mjs';
export class SalesReportError extends Error {constructor(status,message){super(message);this.status=status;}}
export const reportToday=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const dateValid=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export function reportFilters(actor,input={},today=reportToday(),financeLedger=false){
  if(!(financeLedger&&actor.role==='财务')&&!canReadDomain(actor.role,'sales'))throw new SalesReportError(403,'当前账号无权查看销售看板');
  const from=input.from||new Date(Date.parse(today)-29*86400000).toISOString().slice(0,10),to=input.to||today;
  if(!dateValid(from)||!dateValid(to)||from>to||to>today||(Date.parse(to)-Date.parse(from))/86400000>365)throw new SalesReportError(400,'请选择有效的起止日期，单次最多查询366天，结束日期不能晚于今天');
  let site=input.site||'',channel=input.channel||'';
  if(site&&!Object.hasOwn(SITE_CURRENCIES,site)||channel&&!['TikTok','Shopee','线下分销'].includes(channel))throw new SalesReportError(400,'站点或渠道无效');
  if(actor.role==='运营'){
    if(!actor.site||!actor.channel||site&&site!==actor.site||channel&&channel!==actor.channel)throw new SalesReportError(403,'只能查看当前账号负责站点和渠道');
    site=actor.site;channel=actor.channel;
  }
  if(input.range==='last7') {
   const windows=(site?[site]:Object.keys(SITE_CURRENCIES)).map(site=>({site,...salesWindow(site)}));
   return {site,channel,from:windows.map(w=>w.start).sort()[0],to:windows.map(w=>w.end).sort().at(-1),windows};
  }
  return {from,to,site,channel};
}
function metrics(row){
  const value={...row,revenue:row.revenue==null?null:Math.round(Number(row.revenue)*100)/100,adCost:row.adCost==null?null:Math.round(Number(row.adCost)*100)/100};
  value.roas=!Number(row.revenueMissing)&&!Number(row.costMissing)&&!Number(row.crossCurrencyCostDays)&&value.adCost>0?value.revenue/value.adCost:null;
  value.averagePrice=!Number(row.revenueMissing)&&row.qty>0?value.revenue/row.qty:null;
  return value;
}
export async function readSalesDashboard(db,actor,input={},today=reportToday(),financeLedger=false){
  const filters=reportFilters(actor,input,today,financeLedger),{from,to,site,channel}=filters;
  const args=[from,to],where=['r.reversed_at IS NULL','r.business_date BETWEEN ? AND ?'];
  // The literal bounds below are generated solely from the supported site list and server clock.
  const local=(s,d)=>filters.windows?' AND ('+filters.windows.map(w=>"("+s+"='"+w.site+"' AND "+d+" BETWEEN '"+w.start+"' AND '"+w.end+"')").join(' OR ')+')':'';
  if(filters.windows)where.push(local('r.site','r.business_date').slice(5));
  if(site){where.push('r.site=?');args.push(site);}if(channel){where.push('r.channel=?');args.push(channel);}
  // Factory accounts receive quantities only, including exports and derived metrics.
  if(actor.role==='工厂'){
    const source=`SELECT r.business_date date,r.site,r.channel,r.sku,r.qty FROM sales_records r WHERE ${where.join(' AND ')}`;
    const [skus,scopes,daily,coverage]=(await db.batch([
      db.prepare(`SELECT x.sku,COALESCE(s.name,'') name,SUM(x.qty) qty,COUNT(DISTINCT x.site) siteCount FROM (${source}) x LEFT JOIN sku_settings s ON s.sku=x.sku GROUP BY x.sku ORDER BY qty DESC,x.sku`).bind(...args),
      db.prepare(`SELECT site,channel,SUM(qty) qty FROM (${source}) GROUP BY site,channel ORDER BY qty DESC`).bind(...args),
      db.prepare(`SELECT date,SUM(qty) qty FROM (${source}) GROUP BY date ORDER BY date`).bind(...args),
      db.prepare(`SELECT business_date date,site,channel FROM sales_complete_imports WHERE 1 AND business_date BETWEEN ? AND ?${local('site','business_date')}${site?' AND site=?':''}${channel?' AND channel=?':''} GROUP BY business_date,site,channel`).bind(...args),
    ])).map(r=>r.results||[]);
    const expected=(site?1:Object.keys(SITE_CURRENCIES).length)*(channel==='线下分销'?0:channel?1:2),counts=new Map();
    for(const row of coverage)counts.set(row.date,(counts.get(row.date)||0)+1);
    const complete=new Set([...counts].filter(([date,n])=>expected>0&&n===(filters.windows?filters.windows.filter(w=>w.start<=date&&w.end>=date).length*(channel?1:2):expected)).map(([date])=>date));
    for(const date of complete)if(!daily.some(r=>r.date===date))daily.push({date,qty:0});
    const totalQty=skus.reduce((s,r)=>s+Number(r.qty),0);
    return {filters,financialVisible:false,totalQty,skuCount:skus.filter(r=>r.qty>0).length,currencies:[],roiRanking:[],skuRanking:skus.map((r,i)=>({...r,rank:i+1,share:totalQty>0?r.qty/totalQty:null})),scopes,daily:daily.map(r=>({...r,salesComplete:complete.has(r.date)})).sort((a,b)=>a.date.localeCompare(b.date)),generatedAt:new Date().toISOString()};
  }
  const personal=await personalSalesScope(db,actor,{from,to,day:today});
  const operating=!financeLedger&&input.fxMode!=='financial';
  const relation=personal?attributedSales(operating):(operating?'operating_sales_records':'sales_records');
  const money=salesMoneySql('r',!!personal);
  const shopLabel=personal||['管理员','财务','运营主管','供应链'].includes(actor.role)?'r.shop_name':'NULL';
  let source=`SELECT r.business_date date,r.site,r.channel,r.sku,r.qty,COALESCE(r.currency,'UNKNOWN') currency,${money.amount} revenue,r.ad_cost adCost,
    r.id recordId,r.source_ref LIKE 'QIANYI:%' erp,${operating?shopLabel+' shopName,r.amount_reason reason,r.recovered recovered':'NULL shopName,NULL reason,0 recovered'}
    FROM ${relation} r WHERE ${where.join(' AND ')}`;
  if(personal)args.unshift(personal.rows);
  // Wholesale quantities and revenue arise from shipment/return events, never again from order creation.
  if(['管理员','财务','运营主管','供应链'].includes(actor.role)&&(!site||site==='印尼')&&(!channel||channel==='线下分销')){
    source+=' UNION ALL SELECT *,NULL,0,NULL,NULL,0 FROM ('+offlineSalesSql+') WHERE 1=1'+local('site','date');
    args.push(from,to,from,to,from,to);
  }
  // A grouped import can have several payment lines. Keep counts in source rows.
  // Offline shipment/return events have no sales_record ID and count individually.
  const countRows=condition=>`(COUNT(DISTINCT CASE WHEN ${condition} THEN recordId END)+SUM(CASE WHEN recordId IS NULL AND ${condition} THEN 1 ELSE 0 END))`;
  const measures=`SUM(qty) qty,${countRows('qty<>0')} qtyRecords,SUM(revenue) revenue,SUM(adCost) adCost,${countRows('1')} records,
    ${countRows('revenue IS NULL')} revenueMissing,SUM(CASE WHEN revenue IS NULL THEN qty ELSE 0 END) missingQty,
    SUM(CASE WHEN revenue IS NOT NULL THEN qty ELSE 0 END) knownQty,${countRows('adCost IS NULL')} costMissing`;
  const query=(dimensions,extra='')=>db.prepare(`SELECT ${dimensions},${measures}${extra} FROM (${source}) GROUP BY ${dimensions}`).bind(...args);
  // Daily channel totals cover all sales currencies in the same day/site/channel.
  // Keep each total in its recorded currency; never add the replaced SKU costs.
  // SKU ROAS still uses only reported SKU costs; no estimated allocation is created.
  const spendArgs=[from,to,...(site?[site]:[]),...(channel?[channel]:[])];
  const aggregateSource=`WITH raw AS (${source}), grouped AS (
    SELECT date,site,channel,currency,${measures} FROM raw GROUP BY date,site,channel,currency
  ), spend AS (SELECT business_date date,site,channel,currency,amount FROM sales_ad_spend WHERE ${personal?'0 AND ':''}deleted_at IS NULL AND business_date BETWEEN ? AND ?${local('site','business_date')}${site?' AND site=?':''}${channel?' AND channel=?':''}), cost_scopes AS (
    SELECT date,site,channel,MAX(hasSpend) hasSpend,COUNT(DISTINCT currency) currencies FROM (
      SELECT date,site,channel,currency,0 hasSpend FROM grouped
      UNION ALL SELECT date,site,channel,currency,1 FROM spend
    ) GROUP BY date,site,channel
  )
  SELECT g.date,g.site,g.channel,g.currency,g.qty,g.qtyRecords,g.revenue,g.records,g.revenueMissing,g.missingQty,g.knownQty,
    CASE WHEN c.hasSpend=1 THEN COALESCE(a.amount,0) ELSE g.adCost END adCost,
    CASE WHEN c.hasSpend=1 THEN 0 ELSE g.costMissing END costMissing,
    CASE WHEN a.amount IS NOT NULL THEN 1 ELSE 0 END channelCostDays,
    CASE WHEN c.hasSpend=1 AND c.currencies>1 THEN 1 ELSE 0 END crossCurrencyCostDays
  FROM grouped g LEFT JOIN spend a ON a.date=g.date AND a.site=g.site AND a.channel=g.channel AND a.currency=g.currency
  JOIN cost_scopes c ON c.date=g.date AND c.site=g.site AND c.channel=g.channel
  UNION ALL SELECT a.date,a.site,a.channel,a.currency,0,0,
    CASE WHEN EXISTS(SELECT 1 FROM grouped g WHERE g.date=a.date AND g.site=a.site AND g.channel=a.channel) OR EXISTS(SELECT 1 FROM sales_imports i WHERE i.site=a.site AND i.channel=a.channel AND i.business_date=a.date AND i.reversed_at IS NULL AND i.report_kind IN ('complete','zero')) THEN 0 ELSE NULL END,0,
    CASE WHEN EXISTS(SELECT 1 FROM grouped g WHERE g.date=a.date AND g.site=a.site AND g.channel=a.channel) OR EXISTS(SELECT 1 FROM sales_imports i WHERE i.site=a.site AND i.channel=a.channel AND i.business_date=a.date AND i.reversed_at IS NULL AND i.report_kind IN ('complete','zero')) THEN 0 ELSE 1 END,
    0,0,a.amount,0,1,CASE WHEN c.currencies>1 THEN 1 ELSE 0 END FROM spend a
  JOIN cost_scopes c ON c.date=a.date AND c.site=a.site AND c.channel=a.channel
  WHERE NOT EXISTS(SELECT 1 FROM grouped g WHERE a.date=g.date AND a.site=g.site AND a.channel=g.channel AND a.currency=g.currency)`;
  // The four summaries differ only in grouping. Materialize the small, unrounded
  // daily result once per request. SQLite SUM keeps NULL and monetary precision
  // intact. Do not sum the display values returned by metrics().
  const totals=`SUM(qty) qty,SUM(qtyRecords) qtyRecords,SUM(revenue) revenue,SUM(adCost) adCost,SUM(records) records,SUM(revenueMissing) revenueMissing,SUM(missingQty) missingQty,SUM(knownQty) knownQty,SUM(costMissing) costMissing,SUM(channelCostDays) channelCostDays,SUM(crossCurrencyCostDays) crossCurrencyCostDays`;
  const summaries=db.prepare(`SELECT * FROM (
    WITH facts AS MATERIALIZED (${aggregateSource})
    SELECT 'currencies' kind,NULL date,NULL site,NULL channel,currency,${totals} FROM facts GROUP BY currency
    UNION ALL SELECT 'scopes',NULL,site,channel,currency,${totals} FROM facts GROUP BY site,channel,currency
    UNION ALL SELECT 'daily',date,NULL,NULL,currency,${totals} FROM facts GROUP BY date,currency
    UNION ALL SELECT 'dayScopes',date,site,channel,currency,${totals} FROM facts GROUP BY date,site,channel,currency
  ) ORDER BY kind,date,site,channel,currency`).bind(...args,...spendArgs);
  // No LIMIT from the recent-import list: every non-reversed record in the selected period participates.
  const result=await db.batch([
    summaries,query('sku,currency'),
    db.prepare(`SELECT x.sku,COALESCE(s.name,'') name,SUM(x.qty) qty,COUNT(DISTINCT x.site) siteCount FROM (${source}) x LEFT JOIN sku_settings s ON s.sku=x.sku GROUP BY x.sku ORDER BY qty DESC,x.sku`).bind(...args),
    personal?db.prepare(`SELECT business_date date,site,channel FROM (${shopDays}) WHERE business_date BETWEEN ? AND ? AND site=? AND channel=?`).bind(personal.days,from,to,site,channel):db.prepare(`SELECT business_date date,site,channel FROM sales_complete_imports WHERE 1 AND business_date BETWEEN ? AND ?${local('site','business_date')}${site?' AND site=?':''}${channel?' AND channel=?':''} GROUP BY business_date,site,channel`).bind(from,to,...(site?[site]:[]),...(channel?[channel]:[])),
    db.prepare(`SELECT site,channel,currency,${countRows('1')} records,${countRows('qty>0 AND revenue=0')} zeroRevenue FROM (${source}) GROUP BY site,channel,currency`).bind(...args),
    db.prepare(`SELECT date,site,channel,currency,adCost,COUNT(*) records FROM (${source}) WHERE adCost>0 GROUP BY date,site,channel,currency,adCost HAVING COUNT(DISTINCT sku)>=3`).bind(...args),
    ...(operating?[db.prepare(`SELECT date,site,channel,currency,erp,shopName,reason,recovered,SUM(qty) qty,${countRows('1')} records,SUM(revenue) amount
     FROM (${source}) WHERE revenue IS NULL OR recovered=1 GROUP BY date,site,channel,currency,erp,shopName,reason,recovered
     ORDER BY date DESC,site,channel,shopName`).bind(...args)]:[]),
  ]);
  const [summaryRows,roi,skus,coverage,quality,repeatedCosts,amountTrace]=result.map(r=>r.results||[]);
  const currencies=[],scopes=[],daily=[],dayScopes=[];
  for(const {kind,date,site,channel,...values} of summaryRows){
    if(kind==='currencies')currencies.push(values);
    else if(kind==='scopes')scopes.push({site,channel,...values});
    else if(kind==='daily')daily.push({date,...values});
    else dayScopes.push({date,site,channel,...values});
  }
  const expectedScopes=(site?1:Object.keys(SITE_CURRENCIES).length)*(channel==='线下分销'?0:channel?1:2),coverageCount=new Map();
  for(const row of coverage)coverageCount.set(row.date,(coverageCount.get(row.date)||0)+1);
  const completeDates=new Set([...coverageCount].filter(([date,n])=>expectedScopes>0&&n===(filters.windows?filters.windows.filter(w=>w.start<=date&&w.end>=date).length*(channel?1:2):expectedScopes)).map(([date])=>date));
  const dailyRows=daily.map(r=>metrics({...r,salesComplete:completeDates.has(r.date)}));
  for(const date of completeDates)if(!dailyRows.some(r=>r.date===date))dailyRows.push(metrics({date,currency:site?SITE_CURRENCIES[site]:'UNKNOWN',qty:0,qtyRecords:0,records:0,revenue:null,adCost:null,revenueMissing:0,costMissing:0,salesComplete:true}));
  const currencyTotals=currencies.map(metrics).sort((a,b)=>a.currency.localeCompare(b.currency));
  const roiRows=roi.map(metrics).sort((a,b)=>(b.roas??-Infinity)-(a.roas??-Infinity)||(b.revenue??0)-(a.revenue??0)||a.sku.localeCompare(b.sku));
  const totalQty=skus.reduce((s,r)=>s+Number(r.qty),0);
  const rankings=skus.map((r,i)=>({...r,rank:i+1,share:totalQty>0?r.qty/totalQty:null}));
  return {filters,...(personal?{scopeNotice:personal.scopeNotice,noPersonalData:!dayScopes.length&&!coverage.length}:{}),amountTrace,dayScopes:dayScopes.map(metrics),totalQty,skuCount:skus.filter(r=>r.qty>0).length,currencies:currencyTotals,skuRanking:rankings,roiRanking:roiRows,scopes:scopes.map(metrics).sort((a,b)=>b.qty-a.qty),daily:dailyRows.sort((a,b)=>a.date.localeCompare(b.date)),quality:{foreign:quality.filter(r=>r.currency!==SITE_CURRENCIES[r.site]),zeroRevenue:quality.reduce((n,r)=>n+Number(r.zeroRevenue),0),repeatedCosts},generatedAt:new Date().toISOString()};
}
