// May also run via stdin inside the live app. No migrations, writes or pricing
// operations. A successful network probe does not imply a published rate.
import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const fromApp=name=>import(pathToFileURL(resolve('lib',name)));
const {currentWholesaleFx,currentPriceSql,jakartaDay}=await fromApp('wholesale-fx.mjs');
const {hourlyRate,loadHourlyRate}=await fromApp('wholesale-hourly-rate.mjs');
const {readPayload}=await fromApp('sales-fx.mjs');

const sql=new DatabaseSync(resolve(process.env.LOONGJUMP_DATA_DIR||'./data','business.sqlite'),{readOnly:true});
const db={prepare:q=>({bind:(...args)=>({first:()=>sql.prepare(q).get(...args)}),first:()=>sql.prepare(q).get()})};
const now=Date.now();
try{
 const counts=sql.prepare(`SELECT COUNT(*) published,COUNT(f.price_id) automatic,
  COUNT(CASE WHEN p.standard_price%100<>0 OR p.minimum_price%100<>0 THEN 1 END) unrounded`+currentPriceSql+
  " LEFT JOIN wholesale_price_fx f ON f.price_id=p.id WHERE p.status='published' AND p.valid_until>=?").get(jakartaDay(now));
 const state={release:process.env.LOONGJUMP_RELEASE,checkedAt:new Date(now).toISOString(),...counts};
 const fx=await currentWholesaleFx(db,now);
 state.publishedAt=fx?.effectiveAt??null;
 state.appliedAt=fx?.appliedAt??null;
 state.source=fx?.provider??null;
 state.nextUpdateAt=fx?.nextUpdateAt??null;
 if(!fx&&counts.published){
  state.previousAt=sql.prepare('SELECT MAX(effective_at) last FROM wholesale_fx_rates').get().last;
  state.maintenance=!!sql.prepare("SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>?").get(state.checkedAt);
  const candidate=await loadHourlyRate(db,now,async(url,options)=>{
   state.probe='network';
   let r;
   try{r=await fetch(url,options);}catch(e){
    const code=e?.cause?.code;
    if(['EAI_AGAIN','ENOTFOUND','ETIMEDOUT','ECONNRESET','UND_ERR_CONNECT_TIMEOUT','CERT_HAS_EXPIRED'].includes(code))state.probe=code;
    else if(e.name==='TimeoutError')state.probe='timeout';
    throw e;
   }
   state.http=r.status;
   if(r.ok){
    state.probe='payload';
    const body=await readPayload(r);
    if(typeof body?.updated_at==='string'&&Number.isFinite(Date.parse(body.updated_at)))state.observedAt=new Date(body.updated_at).toISOString();
    hourlyRate(body,now);
    state.probe='reference-or-lock';
    return Response.json(body);
   }
   state.probe='http';
   return r;
  });
  if(candidate)state.probe='valid-but-not-applied';
 }
 console.log(JSON.stringify({hourlyWholesaleStatus:state}));
 if(counts.published&&!fx)process.exitCode=1;
}finally{sql.close();}
