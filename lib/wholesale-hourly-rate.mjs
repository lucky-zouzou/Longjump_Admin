import {assertWritable} from './atomic.mjs';
import {FX_PROVIDER,readPayload} from './sales-fx.mjs';
import {financialRateIssue} from './finance-rate-validation.mjs';

export const HOURLY_PROVIDER='ExchangeRate.fun';
const endpoint='https://api.exchangerate.fun/latest?base=CNY';
const HOUR=3600000;
const inflight=new WeakMap(),retryAt=new WeakMap();
export const hourStart=now=>Math.floor(now/HOUR)*HOUR;
export const nextHour=now=>hourStart(now)+HOUR;

// The source timestamp is a Unix second, not the time the server received it.
// Date-only responses, stale publications and inverted quotations fail closed.
export function hourlyRate(data,now){
 const effective=data?.timestamp*1000,rate=data?.rates?.IDR;
 if(data?.base!=='CNY'||!Number.isSafeInteger(data.timestamp)||!Number.isSafeInteger(effective)||
    effective>now||effective<hourStart(now)||!Number.isFinite(rate)||rate<=0||
    (data.rates.CNY!==undefined&&data.rates.CNY!==1)||financialRateIssue('IDR',1/rate)||
    !/^\d{1,6}(?:\.\d{1,16})?$/.test(String(rate)))throw Error('Invalid or outdated hourly CNY/IDR rate');
 return {rate:String(rate),provider:HOURLY_PROVIDER,effectiveAt:new Date(effective).toISOString()};
}

async function checkReference(db,source,now){
 // A recent independent daily observation is only a safety check. It cannot
 // substitute for an hourly quote and never enters the wholesale price formula.
 const ref=await db.prepare(`SELECT rates_json FROM sales_fx_snapshots
  WHERE provider=? AND effective_at BETWEEN ? AND ? ORDER BY effective_at DESC LIMIT 1`)
  .bind(FX_PROVIDER,new Date(now-36*HOUR).toISOString(),new Date(now).toISOString()).first();
 if(!ref)return;
 const daily=JSON.parse(ref.rates_json)?.IDR;
 if(!Number.isFinite(daily)||daily<=0||Math.abs(Number(source.rate)-daily)>daily*0.05)
  throw Error('Hourly rate inconsistent with recent daily reference');
}

export async function loadHourlyRate(db,now,fetcher=fetch){
 if(now<(retryAt.get(db)||0))return null;
 const pending=inflight.get(db);
 if(pending?.hour===hourStart(now))return pending.task;
 const task=(async()=>{
  try{
   const response=await fetcher(endpoint,{signal:AbortSignal.timeout(9000),redirect:'error',headers:{Accept:'application/json'}});
   if(!response.ok)throw Error('Hourly FX service unavailable');
   const source=hourlyRate(await readPayload(response),now);
   await checkReference(db,source,now);
   await assertWritable(db);
   retryAt.delete(db);
   return source;
  }catch{
   retryAt.set(db,Math.min(nextHour(now),now+60000));
   return null;
  }
 })();
 inflight.set(db,{hour:hourStart(now),task});
 try{return await task;}finally{if(inflight.get(db)?.task===task)inflight.delete(db);}
}
