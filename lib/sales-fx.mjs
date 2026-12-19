import {SALES_CURRENCIES,SITE_CURRENCIES} from './sales-data.mjs';
import {assertWritable} from './atomic.mjs';

export const FX_PROVIDER='ExchangeRate-API';
export const FX_SOURCE='https://www.exchangerate-api.com';
const ENDPOINT='https://open.er-api.com/v6/latest/CNY';
const DAY=86400000,MAX_AGE=7*DAY;
const requests=new WeakMap(),retryAfter=new WeakMap();
let readApiKey=()=>'';
// The application supplies a server-only secret reader; no key is returned to clients.
export function configureSalesFxKeyReader(reader){readApiKey=reader;}
function connection(apiKey){
 const key=String(apiKey??'').trim();
 if(key&&!/^[A-Za-z0-9_-]{16,128}$/.test(key))throw Error('汇率密钥配置无效');
 return {access:key?'standard':'open',identity:key||'open',endpoint:key?`https://v6.exchangerate-api.com/v6/${key}/latest/CNY`:ENDPOINT};
}
function accessOf(row){return row?.id?.startsWith(`${FX_PROVIDER}:standard:`)?'standard':'open';}
async function snapshot(db,access){
 return db.prepare('SELECT * FROM sales_fx_snapshots WHERE '+(access==='standard'?'id LIKE ?':'id NOT LIKE ?')+' ORDER BY effective_at DESC LIMIT 1').bind(`${FX_PROVIDER}:standard:%`).first();
}
const round=n=>Math.round((n+Number.EPSILON)*100)/100;
export async function readPayload(response){
 if(Number(response.headers.get('content-length'))>65536)throw Error('汇率响应过大');
 const reader=response.body?.getReader();if(!reader)throw Error('缺少汇率响应');
 let bytes=0,text='';const decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>65536)throw Error('汇率响应过大');text+=decoder.decode(value,{stream:true});}return JSON.parse(text+decoder.decode());}finally{await reader.cancel();}
}

export function validateFxPayload(data,now=Date.now(),access='open'){
 const effective=Number(data?.time_last_update_unix)*1000,next=Number(data?.time_next_update_unix)*1000;
 if(data?.result!=='success'||data.base_code!=='CNY'||!Number.isFinite(effective)||effective>now+300000||now-effective>MAX_AGE||!Number.isFinite(next)||next<=effective||next-effective>3*DAY)throw Error('汇率响应或日期无效');
 const rates={},sourceRates=access==='standard'?data.conversion_rates:data.rates;
 for(const currency of SALES_CURRENCIES){const rate=sourceRates?.[currency];if(typeof rate!=='number'||!Number.isFinite(rate)||rate<=0||rate>1e9)throw Error('缺少有效汇率');rates[currency]=rate;}
 if(rates.CNY!==1)throw Error('汇率基准错误');
 return {id:`${FX_PROVIDER}:${access==='standard'?'standard:':''}${effective}`,provider:FX_PROVIDER,effective_at:new Date(effective).toISOString(),fetched_at:new Date(now).toISOString(),next_update_at:new Date(next).toISOString(),rates};
}
function expose(row,now,refreshFailed=false){
 if(!row)return {status:'unavailable',provider:FX_PROVIDER,source:FX_SOURCE,rates:{CNY:1},effectiveAt:null,fetchedAt:null,refreshFailed};
 try{
  const rates=row.rates||JSON.parse(row.rates_json),age=now-Date.parse(row.effective_at);
  if(age>MAX_AGE||age< -300000||!Number.isFinite(age)||SALES_CURRENCIES.some(c=>!Number.isFinite(rates[c])||rates[c]<=0)||rates.CNY!==1)throw Error('缓存不可用');
  return {status:age>36*3600000?'stale':'fresh',provider:row.provider,source:FX_SOURCE,access:accessOf(row),effectiveAt:row.effective_at,fetchedAt:row.fetched_at,nextUpdateAt:row.next_update_at,rates,refreshFailed};
 }catch{return expose(null,now,true);}
}
// Briefings must not wait for an external provider or write a snapshot.
export async function cachedSalesFx(db,now=Date.now()){
 const latest=await db.prepare('SELECT * FROM sales_fx_snapshots ORDER BY effective_at DESC LIMIT 1').first();
 try{return expose(await snapshot(db,connection(readApiKey()).access)||latest,now);}catch{return expose(latest,now,true);}
}

// Only the provider key and currency code leave the server, never business data.
export async function loadSalesFx(db,{fetcher=fetch,now=Date.now(),apiKey,refresh=false}={}){
 const latest=await db.prepare('SELECT * FROM sales_fx_snapshots ORDER BY effective_at DESC LIMIT 1').first();
 let config;try{config=connection(apiKey===undefined?readApiKey():apiKey);}catch{return expose(latest,now,true);}
 const selected=await snapshot(db,config.access),cached=selected||latest;
 const usable=expose(cached,now);
 // A manager can re-query latest before the scheduled publication. Coalesce
 // clicks across users and respect the open endpoint's hourly request budget.
 const recheck=refresh&&(!selected||now-Date.parse(selected.fetched_at)>=(config.access==='standard'?60000:3600000));
 if(!recheck&&selected&&usable.status!=='unavailable'&&now<Date.parse(selected.next_update_at)&&now-Date.parse(selected.fetched_at)<DAY)return usable;
 const pending=requests.get(db);if(pending?.identity===config.identity)return pending.task;
 const retry=retryAfter.get(db);if(retry?.identity===config.identity&&now<retry.until&&(retry.failed||!recheck))return expose(cached,now,retry.failed);
 const task=(async()=>{try{
  await assertWritable(db);
  const response=await fetcher(config.endpoint,{signal:AbortSignal.timeout(5000),redirect:'error',headers:{Accept:'application/json'}});
  if(!response.ok)throw Error('汇率服务暂不可用');
  const row=validateFxPayload(await readPayload(response),now,config.access);
  if(selected&&Date.parse(row.effective_at)<Date.parse(selected.effective_at))throw Error('汇率日期倒退');
  await assertWritable(db);
  await db.prepare('INSERT INTO sales_fx_snapshots(id,provider,effective_at,fetched_at,next_update_at,rates_json) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET fetched_at=excluded.fetched_at,next_update_at=excluded.next_update_at').bind(row.id,row.provider,row.effective_at,row.fetched_at,row.next_update_at,JSON.stringify(row.rates)).run();
  const next=Date.parse(row.next_update_at);
  retryAfter.set(db,{identity:config.identity,until:next>now?Math.min(next,now+3600000):now+3600000,failed:false});
  // Keep an already-published provider timestamp immutable, including retries.
  return expose(await db.prepare('SELECT * FROM sales_fx_snapshots WHERE id=?').bind(row.id).first(),now);
 }catch{retryAfter.set(db,{identity:config.identity,until:now+3600000,failed:true});return expose(cached,now,true);}})();
 requests.set(db,{identity:config.identity,task});try{return await task;}finally{if(requests.get(db)?.task===task)requests.delete(db);}
}


// Match the denominator to exactly the rows priced in CNY. Net returns
// remain signed. Never infer a per-item split from a partial aggregate.
function priceCoverage(rows,qty,revenueCny) {
 let knownQty=0;
 for(const r of rows){
  if(r.revenueCny==null)continue;
  if(r.knownQty==null&&r.revenueMissing&&r.missingQty==null)
   return {knownQty:null,missingQty:null,amountCoverage:null,knownAveragePrice:null};
  knownQty+=Number(r.knownQty??(r.qty-(r.missingQty||0)));
 }
 const missingQty=qty-knownQty;
 return {knownQty,missingQty,amountCoverage:qty>0&&knownQty>=0&&knownQty<=qty?knownQty/qty:null,
  knownAveragePrice:revenueCny!=null&&knownQty>0&&qty>0?revenueCny/knownQty:null};
}

function amountBreakdown(report,fx){
 const amountIssues=[],recoveries=[];
 const hasRate=currency=>currency==='CNY'||Number(fx.rates[currency])>0;
 for(const trace of report.amountTrace||[]){
  const {date,site,channel,currency,shopName,qty,records,amount,erp,recovered}=trace;
  const source=erp?'千易订单':channel==='线下分销'?'线下分销':'销售日报';
  const entry={date,site,channel,currency,shopName,qty,records,source};
  if(recovered){
   recoveries.push({...entry,amount,reason:trace.reason});
  }else{
   const reason=trace.reason||(erp&&currency==='USD'?'美元金额待核，需对照千易原单':'未填销售额');
   amountIssues.push({...entry,reason});
  }
 }
 for(const r of report.dayScopes||report.scopes){
  const {date,site,channel,currency,records}=r;
  const entry={date:date||'',site,channel,currency,records:records??null};
  if(!records&&r.revenueMissing&&r.qty===0){
   amountIssues.push({...entry,qty:0,source:'广告费',reason:'只有投放记录，缺销售日报'});
  }else if(!report.amountTrace&&r.revenueMissing){
   amountIssues.push({...entry,qty:r.missingQty??(r.revenue==null?r.qty:null),records:r.revenueMissing,source:'销售日报',reason:'未填销售额'});
  }
  if(!hasRate(currency)&&r.revenue!=null&&(!Number.isFinite(records)||records>0)){
   amountIssues.push({...entry,qty:r.knownQty??(r.revenueMissing?null:r.qty),source:'人民币折算',
    records:records==null?null:Math.max(0,records-(r.revenueMissing||0)),
    reason:currency==='UNKNOWN'?'原币未标明，无法折算':'缺少可用参考汇率'});
  }
 }
 return {amountIssues:amountIssues.sort((a,b)=>b.date.localeCompare(a.date)),recoveries};
}

export function convertSalesSummary(report,fx){
 const scopes=report.scopes.map(row=>{
  const rate=row.currency==='CNY'?1:fx.rates[row.currency]>0?fx.rates[row.currency]:null;
  return {...row,cnyRate:rate?1/rate:null,revenueCny:row.revenue==null||!rate?null:round(row.revenue/rate),adCostCny:row.adCost==null||!rate?null:round(row.adCost/rate)};
 });
 const sum=(rows,key)=>{const values=rows.filter(r=>r[key]!=null);return values.length?round(values.reduce((n,r)=>n+r[key],0)):null;};
 const summarize=rows=>{
  const qty=rows.reduce((n,r)=>n+Number(r.qty||0),0),revenueMissing=rows.reduce((n,r)=>n+Number(r.revenueMissing||0),0),costMissing=rows.reduce((n,r)=>n+Number(r.costMissing||0),0);
  const revenueCny=sum(rows,'revenueCny'),adCostCny=sum(rows,'adCostCny'),unconverted=rows.filter(r=>!r.cnyRate).length;
  const revenueComplete=rows.length>0&&!revenueMissing&&!unconverted&&rows.every(r=>r.revenueCny!=null),costComplete=rows.length>0&&!costMissing&&!unconverted&&rows.every(r=>r.adCostCny!=null);
  const coverage=fx.status==='financial'?{}:priceCoverage(rows,qty,revenueCny);
  return {...coverage,qty,revenueCny,adCostCny,revenueMissing,costMissing,unconverted,revenueComplete,costComplete,roas:revenueComplete&&costComplete&&adCostCny>0?revenueCny/adCostCny:null,averagePrice:revenueComplete&&qty>0?revenueCny/qty:null};
 };
 const sites=Object.keys(SITE_CURRENCIES).filter(site=>!report.filters.site||report.filters.site===site).map(site=>({site,...summarize(scopes.filter(r=>r.site===site)),rows:scopes.filter(r=>r.site===site)}));
 const total=summarize(scopes),trace=fx.status==='financial'?null:amountBreakdown(report,fx);
 if(trace)total.recoveredQty=trace.recoveries.reduce((n,r)=>n+r.qty,0);
 return {fx,scopes,sites,total,...trace,method:'按当前筛选的站点、渠道、原币汇总后，用同一批最新参考汇率折算；逐项保留两位小数再合计。历史期间也使用此参考汇率，不代表交易日汇率或财务结算金额。'};
}
