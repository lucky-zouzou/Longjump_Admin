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
  if(attempt?.status==='success'&&last?.run_id===run.id){
   const out={key,status:'success',rows:last.count,issues:attempt.issues};
   if(key==='supplyTracking'&&attempt.issues){
    // Count categories only. Never log the issue text, carrier or order IDs.
    out.checks=sql.prepare("SELECT count(*) FILTER (WHERE json_extract(p.value,'$.occurrences')>1) AS repeated,"+
     "count(*) FILTER (WHERE json_extract(p.value,'$.trackingNumber') IS NULL) AS noTracking,"+
     "count(*) FILTER (WHERE json_extract(p.value,'$.orderNumber') IS NULL) AS noOrder,"+
     "count(*) FILTER (WHERE json_extract(p.value,'$.onlineOrderId') IS NULL) AS noOnline,"+
     "count(*) FILTER (WHERE json_extract(p.value,'$.status') IS NULL AND json_extract(p.value,'$.occurrences')=1) AS noStatus,"+
     "count(*) FILTER (WHERE instr(json_extract(p.value,'$.issue'),'不一致')>0) AS mismatch "+
     "FROM qianyi_snapshots s,json_each(s.payload_json) p WHERE s.kind='extra' AND s.scope=? AND s.run_id=?").get(key,run.id);
   }
   return out;
  }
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
  const deadline=Date.now()+19*60_000;
  let result;
  do{
   result=await withReadSnapshot(sql,()=>observe(sql,since));
   if(result.status!=='waiting')break;
   await wait(15000);
  }while(Date.now()<deadline);
  console.log('QIANYI_SOURCES '+JSON.stringify(result));
 }finally{sql.close();}
}
