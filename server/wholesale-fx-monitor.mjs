import {currentPriceSql,jakartaDay,syncWholesaleFx} from '../lib/wholesale-fx.mjs';
import {hourStart,nextHour} from '../lib/wholesale-hourly-rate.mjs';

// One early retry after startup or a delayed publication. Keep the regular
// backoff for a prolonged outage and never postpone the next hourly tick.
export function nextQuoteDelay(result,now,intervalMs,alreadyRetried){
 const due=nextHour(now)+15000-now;
 if(Date.parse(result?.fx?.nextUpdateAt)>now)return due;
 return Math.min(intervalMs,due,result&&!alreadyRetried?60000:Infinity);
}

// Allow the provider a few seconds after each hour to publish. Retry missing
// observations without replacing a published price with a stale rate.
export function startWholesaleFxMonitor(env,{intervalMs=5*60000,fetcher,clock=Date.now,
 onError=()=>console.error('Wholesale FX unavailable. Previous prices retained.')}={}){
 let running=false;
 const run=async()=>{
  if(running)return;
  running=true;
  try{
   const db=env.DB,now=clock(),day=jakartaDay(now);
   if(!await db.prepare("SELECT 1"+currentPriceSql+" WHERE p.status='published' AND p.valid_until>=? LIMIT 1").bind(day).first())return;
   return await syncWholesaleFx(db,{clock,fetcher});
  }catch{onError();}finally{running=false;}
 };
 let stopped=false,timer,retriedHour;
 function schedule(delay){
  timer=setTimeout(async()=>{
   const result=await run();
   if(stopped)return;
   const now=clock(),hour=hourStart(now);
   schedule(nextQuoteDelay(result,now,intervalMs,retriedHour===hour));
   if(result&&!result.fx)retriedHour=hour;
  },delay);
  timer.unref?.();
 }
 schedule(3000);
 return {run,stop:()=>{stopped=true;clearTimeout(timer);}};
}
