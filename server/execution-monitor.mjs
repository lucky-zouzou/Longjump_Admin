import {loadSalesFx} from '../lib/sales-fx.mjs';
// Provider snapshots are immutable. Alerts are derived from these facts by workspaceTasks.
export function scheduleExecutionMonitor(env,{intervalMs=3600000}={}){
 if(process.env.EXECUTION_FX_MONITOR_DISABLED==='1')return {run:async()=>{},stop(){}};
 let running=false;
 const run=async()=>{if(running)return;running=true;try{const enabled=await env.DB.prepare("SELECT user_id FROM execution_grants WHERE capability='withdrawals' LIMIT 1").first();if(enabled)await loadSalesFx(env.DB,{apiKey:typeof env.readExchangeRateKey==='function'?env.readExchangeRateKey():env.EXCHANGERATE_API_KEY||''});}catch{console.error('Execution FX monitor unavailable; previous quotations retained');}finally{running=false;}};
 const timer=setInterval(run,intervalMs);timer.unref?.();const initial=setTimeout(run,15000);initial.unref?.();return {run,stop(){clearInterval(timer);clearTimeout(initial);}};
}
