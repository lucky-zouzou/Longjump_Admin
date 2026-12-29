import {qianyiDate,qianyiShops,qianyiDayGroups,sanitizeQianyiOrder} from '../lib/qianyi-model.mjs';
import {qianyiSkuMatcher} from '../lib/qianyi-matching.mjs';
import {persistDayEvidence,refreshCase} from './erp-evidence.mjs';
import {matchDaily} from './qianyi-daily-match.mjs';
import {qianyiError} from './qianyi-client.mjs';

const shift=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
const scope=({site,channel})=>site+'|'+channel;
const check=(ok,reason)=>{if(!ok)throw qianyiError(409,reason);};
const result=(b,linked,reason)=>({date:b.business_date,site:b.site,channel:b.channel,linked,reason});
const directory=(db,date)=>db.prepare('SELECT payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1').get(date)?.payload_json;
const snapshot=(db,date)=>db.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily' AND scope=?").get(date);

function candidates(db,s,at){
 const today=qianyiDate(at);
 return db.prepare(`SELECT b.* FROM qianyi_sales_batches b
  WHERE status='review' AND business_date>=? AND business_date>=? AND business_date<?
  AND NOT EXISTS (SELECT 1 FROM finance_period_events p WHERE p.month>=substr(b.business_date,1,7)
   AND p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month))
  AND NOT EXISTS (SELECT 1 FROM qianyi_daily_replacements r WHERE r.business_date=b.business_date
   AND r.site=b.site AND r.channel=b.channel AND r.status='pending')
  ORDER BY business_date,site,channel`).all(s.start_date,shift(today,-90),today)
  .filter(b=>b.business_date<qianyiDate(at,b.site));
}

// Rotate attempted days, including failed reads. Deploy restarts must not keep
// re-querying the same seven oldest dates while newer gaps wait indefinitely.
export function recheckQueue(db,s,at,automatic){
 if(!s.import_enabled||s.stock_source!=='qianyi'||!s.start_date||automatic&&!s.sync_enabled)return [];
 const byDay=new Map(),attempted=new Map();
 for(const b of candidates(db,s,at)){
  if(!byDay.has(b.business_date))byDay.set(b.business_date,[]);
  byDay.get(b.business_date).push(b);
 }
 if(!byDay.size)return [];
 for(const r of db.prepare(`SELECT started_at,json_extract(summary_json,'$.dailyRecheck.dates') dates FROM qianyi_runs
  WHERE status IN ('success','partial') AND json_extract(summary_json,'$.recheckOnly')=1 ORDER BY rowid DESC LIMIT 100`).all()){
  for(const day of JSON.parse(r.dates||'[]'))if(!attempted.has(day))attempted.set(day,Date.parse(r.started_at));
 }
 const last=day=>attempted.get(day)||0;
 return [...byDay.keys()].filter(day=>!automatic||Date.parse(at)-last(day)>=5*3600000)
  .sort((a,b)=>last(a)-last(b)).slice(0,7).map(date=>{
   const snap=snapshot(db,date);
   return {date,batches:byDay.get(date),directory:directory(db,date),runId:snap?.run_id};
  });
}

export function lastRecheck(db){
 const row=db.prepare(`SELECT json_extract(summary_json,'$.dailyRecheck') details FROM qianyi_runs
  WHERE status IN ('success','partial') AND json_extract(summary_json,'$.recheckOnly')=1 ORDER BY rowid DESC LIMIT 1`).get();
 return row?.details?JSON.parse(row.details):null;
}

function verifyScope(db,job,shops,previous,b,g){
 const ids=g?.shopIds;
 if(!ids?.length||g.issues.length)return g?.issues[0]||'未读到完整的店铺范围';
 const prior=previous.filter(x=>scope(x)===scope(b));
 if(prior.length>1||prior.length&&(!same(prior[0].shopIds,ids)||prior[0].date!==job.date))return '发货日店铺覆盖范围发生变化';
 const local=db.prepare('SELECT * FROM qianyi_shops WHERE site=? AND channel=? AND active=1 ORDER BY id').all(b.site,b.channel);
 const roster=job.directory&&JSON.parse(job.directory).filter(x=>x.operating);
 const expected=roster?roster.filter(x=>scope(x)===scope(b)).map(x=>x.id).sort():local.map(x=>x.id);
 if(!same(expected,ids)||ids.some(id=>!local.some(x=>x.id===id&&x.currency===shops.get(id)?.currency)))return '店铺目录或币种与发货日范围不一致';
 return '';
}

// Save only references to the original sale. A new fact revision must never
// detach a monetary trace or replace a source already relied on by finance.
function associate(ctx,g,b,comparison,at){
 const {db,runId,u,acceptSales,audit}=ctx,{report,targets}=comparison;
 db.exec('SAVEPOINT daily_link');
 persistDayEvidence(db,g,runId,at);
 const refs=JSON.stringify(g.lines.map(l=>l.factId));
 const traced=db.prepare(`SELECT 1 FROM qianyi_amount_lines a JOIN sales_records r ON r.id=a.record_id
  WHERE r.import_id=? AND (a.fact_id IS NULL OR a.fact_id NOT IN (SELECT value FROM json_each(?))) LIMIT 1`).get(report.id,refs);
 const finance=db.prepare(`SELECT 1 FROM json_each(?) j JOIN erp_facts n ON n.id=j.value
  JOIN erp_facts f ON f.kind='sale' AND f.source_key=n.source_key AND f.id<>n.id
  JOIN erp_finance_links l ON l.fact_id=f.id LIMIT 1`).get(refs);
 if(traced||finance){
  db.exec('ROLLBACK TO daily_link; RELEASE daily_link');
  return '原明细已有金额补证或财务关联，请财务核对来源版本';
 }
 const link=db.prepare('INSERT OR IGNORE INTO erp_sale_links VALUES(?,?,?)');
 g.lines.forEach((l,i)=>link.run(l.factId,targets[i],at));
 const fingerprint=g.sourceFingerprint;
 db.prepare("UPDATE qianyi_sales_batches SET status='imported',issue='',import_id=?,fingerprint=?,updated_at=? WHERE business_date=? AND site=? AND channel=?")
  .run(report.id,fingerprint,at,g.date,g.site,g.channel);
 acceptSales(u,g,report.id,fingerprint,'系统重读发货日，逐项核对一致，仅关联已有日报，未重复计销或扣库存');
 audit(u,'千易日报无差异自动关联',{runId,date:g.date,site:g.site,channel:g.channel,importId:report.id,previous:b.fingerprint,fingerprint});
 db.exec('RELEASE daily_link');
 return '';
}

function saveDay(ctx,job,shops,orders){
 const {db,iso,s,runId,groupHash,save,validate}=ctx,{date,batches}=job;
 const at=iso();
 db.exec('BEGIN IMMEDIATE');
 try{
  validate();
  const snap=snapshot(db,date);
  check(job.runId===snap?.run_id&&job.directory===directory(db,date)&&
   same(batches,candidates(db,s,at).filter(b=>b.business_date===date)),'日报、审核状态或店铺目录已变化，请重新核对');
  const previous=snap?JSON.parse(snap.payload_json):[];
  const roster=job.directory&&new Set(JSON.parse(job.directory).filter(x=>x.operating).map(x=>x.id));
  const selected=[...shops.values()].filter(x=>!roster||roster.has(x.id));
  const groups=qianyiDayGroups(orders.filter(x=>!roster||roster.has(String(x.shopId))),selected,date,JSON.parse(s.excluded_skus_json));
  const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all());
  const fresh=new Map(),details=[];
  for(const b of batches){
   const g=groups.find(x=>scope(x)===scope(b));
   const blocked=verifyScope(db,job,shops,previous,b,g);
   if(blocked){details.push(result(b,false,blocked));continue;}
   g.sourceFingerprint=groupHash(g);
   fresh.set(scope(g),g);
   const comparison=matchDaily({db,g,batch:b,match});
   const issue=comparison.ok?associate(ctx,structuredClone(g),b,comparison,at):comparison.reason;
   if(issue)db.prepare("UPDATE qianyi_sales_batches SET issue=?,updated_at=? WHERE business_date=? AND site=? AND channel=?")
    .run(issue,at,date,b.site,b.channel);
   refreshCase(db,{key:JSON.stringify(['daily',date,b.site,b.channel]),kind:'daily',scope:{date,site:b.site,channel:b.channel},
    sourceVersion:g.sourceFingerprint,issue,at});
   details.push(result(b,!issue,issue||'逐项一致，已关联原日报'));
  }
  if(fresh.size){
   // Keep unrelated groups (including accepted zero days) and their original freshness.
   const retained=previous.filter(g=>!fresh.has(scope(g))).map(g=>({...g,fetchedAt:g.fetchedAt||snap.fetched_at,readRunId:g.readRunId||snap.run_id}));
   save('daily',date,date,date,[...retained,...fresh.values()],runId);
  }
  db.exec('COMMIT');
  return details;
 }catch(e){db.exec('ROLLBACK');throw e;}
}

export async function runDailyRecheck(ctx){
 const {c,queue,iso}=ctx,details=[];
 let errors=0;
 const failed=(jobs,e)=>{
  for(const job of jobs)for(const b of job.batches){
   errors++;
   details.push(result(b,false,e.status?e.message:'读取或核对失败，保留原记录，稍后重试'));
  }
 };
 let shops;
 try{
  const active=qianyiShops(await c.list('QUERY_SHOP_LIST')).filter(x=>x.active);
  shops=new Map(active.map(x=>[x.id,x]));
  check(active.length&&active.length===shops.size&&active.every(x=>Number.isSafeInteger(+x.id)&&+x.id>0),'千易店铺目录缺失或重复');
 }catch(e){failed(queue,e);shops=null;}
 // Combine nearby dates in one bounded provider call, as for the normal weekly sync.
 const pending=shops?[...queue].sort((a,b)=>a.date.localeCompare(b.date)):[];
 while(pending.length){
  const jobs=[pending.shift()];
  while(pending.length&&pending[0].date<=shift(jobs[0].date,6))jobs.push(pending.shift());
  let orders;
  try{
   orders=(await c.orders({shopIdList:[...shops.keys()].map(Number),shippingTimeFrom:shift(jobs[0].date,-1)+' 00:00:00',
    shippingTimeTo:shift(jobs.at(-1).date,1)+' 23:59:59',orderTag:0})).map(sanitizeQianyiOrder);
   check(orders.every(o=>shops.has(String(o.shopId))),'源订单店铺无法匹配，请核对店铺目录');
  }catch(e){failed(jobs,e);continue;}
  for(const job of jobs){
   try{details.push(...saveDay(ctx,job,shops,orders));}catch(e){failed([job],e);}
  }
 }
 const checked=details.length,linked=details.filter(d=>d.linked).length;
 return {at:iso(),dates:queue.map(j=>j.date),checked,linked,remaining:checked-linked,errors,details};
}
