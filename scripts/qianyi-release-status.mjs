// Observe the scheduler's first completed source read after activation.
// Do not trigger a second sales run or print amounts, identifiers or remote messages.
import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {sourceStatus} from '../server/qianyi-sources.mjs';
import {withReadSnapshot} from './sqlite-read-snapshot.mjs';

export function observe(sql,since){
 const enabled=sql.prepare('SELECT sync_enabled,actor_id FROM qianyi_settings WHERE id=1').get();
 if(!enabled?.sync_enabled||!enabled.actor_id)return {status:'disabled'};
 const run=sql.prepare("SELECT id,status,started_at,finished_at FROM qianyi_runs WHERE started_at>=? AND json_extract(summary_json,'$.sources') IS NOT NULL AND COALESCE(json_extract(summary_json,'$.sourceOnly'),0)=0 ORDER BY started_at DESC LIMIT 1").get(since);
 if(!run)return {status:'waiting'};
 const current=new Set(sql.prepare("SELECT scope FROM qianyi_snapshots WHERE kind='extraState' AND run_id=?").all(run.id).map(x=>x.scope));
 const sources=sourceStatus(sql).filter(x=>!x.lookup).map(({key,attempt,last})=>{
  if(!current.has(key))return {key,status:'unverified'};
  if(attempt?.status==='success'&&last?.run_id===run.id)
   return {key,status:'success',rows:last.count,issues:attempt.issues};
  if(attempt?.status==='failed')
   return {key,status:'failed',code:/^[A-Z0-9_.-]{1,56}$/.test(attempt.code||'')?attempt.code:'SOURCE_INVALID'};
  return {key,status:attempt?.status==='skipped'?'skipped':'unverified'};
 });
 return {status:'observed',runStatus:run.status,started:run.started_at,finished:run.finished_at,sources};
}

if(import.meta.main){
 if(!process.env.LOONGJUMP_RELEASE||process.env.LOONGJUMP_RELEASE!==process.argv[2])throw Error('Release changed');
 const since=new Date(process.argv[3]).toISOString();
 const sql=new DatabaseSync(resolve(process.env.LOONGJUMP_DATA_DIR||'./data','business.sqlite'),{readOnly:true,timeout:3000});
 try{
  const deadline=Date.now()+15*60_000;
  let result;
  do{
   result=await withReadSnapshot(sql,()=>observe(sql,since));
   if(result.status!=='waiting')break;
   await wait(15000);
  }while(Date.now()<deadline);
  console.log('QIANYI_SOURCES '+JSON.stringify(result));
 }finally{sql.close();}
}
