import {runFeishuReminders} from '../lib/feishu-reminders.mjs';
export function scheduleFeishuReminders(env,{intervalMs=60000,run=runFeishuReminders}={}){
 let running=false;
 const tick=async()=>{
  if(running)return;running=true;
  try{const s=await env.DB.prepare("SELECT enabled FROM feishu_reminder_settings WHERE id='global'").first();if(s?.enabled)return await run(env.DB,env.readFeishuCredentials());}
  catch{console.error('Feishu task reminders unavailable; review reminder settings and delivery history.');}
  finally{running=false;}
 };
 const initial=setTimeout(tick,30000),timer=setInterval(tick,intervalMs);initial.unref();timer.unref();
 return {run:tick,stop(){clearTimeout(initial);clearInterval(timer);}};
}
