import {currentPriceSql,jakartaDay,syncWholesaleFx} from '../lib/wholesale-fx.mjs';

// Jakarta midnight need not coincide with the provider's publication time.
// Check on startup and retry until a same-day rate is available.
export function startWholesaleFxMonitor(env,{intervalMs=5*60000,fetcher,clock=Date.now,
 onError=()=>console.error('Wholesale FX unavailable. Previous prices retained.')}={}){
 let running=false;
 const run=async()=>{
  if(running)return;
  running=true;
  try{
   const db=env.DB,now=clock(),day=jakartaDay(now);
   if(!await db.prepare("SELECT 1"+currentPriceSql+" WHERE p.status='published' AND p.valid_until>=? LIMIT 1").bind(day).first())return;
   const apiKey=typeof env.readExchangeRateKey==='function'?env.readExchangeRateKey():env.EXCHANGERATE_API_KEY||'';
   return await syncWholesaleFx(db,{now,apiKey,fetcher});
  }catch{onError();}finally{running=false;}
 };
 const initial=setTimeout(run,3000),timer=setInterval(run,intervalMs);
 initial.unref?.();timer.unref?.();
 return {run,stop:()=>{clearTimeout(initial);clearInterval(timer);}};
}
