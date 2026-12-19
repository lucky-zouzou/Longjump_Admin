import {currentPriceSql,jakartaDay,syncWholesaleFx} from '../lib/wholesale-fx.mjs';
import {nextHour} from '../lib/wholesale-hourly-rate.mjs';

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
 let stopped=false,timer;
 function schedule(delay){
  timer=setTimeout(async()=>{
   const result=await run();
   if(stopped)return;
   const now=clock(),due=nextHour(now)+15000-now;
   schedule(Date.parse(result?.fx?.nextUpdateAt)>now?due:Math.min(intervalMs,due));
  },delay);
  timer.unref?.();
 }
 schedule(3000);
 return {run,stop:()=>{stopped=true;clearTimeout(timer);}};
}
