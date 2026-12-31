import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {financeRows as rows,latestClosedFinanceMonth} from './finance-periods.mjs';
import {financeAccess} from './finance-ledger.mjs';
import {qianyiShopDirectory} from './qianyi-shops.mjs';
import {createProfitNormalizer,createProfitReturnNormalizer,PROFIT_ROW_LIMIT} from './qprofit-import.mjs';
import {assertProfitLink,matchProfitRows} from './qprofit-match.mjs';

const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const batchKey=/^[a-z0-9_-]{8,80}$/i;
const currentVersion=async db=>(await db.prepare('SELECT coalesce(max(version),0) AS v FROM qprofit_events').first()).v;
const scopeKey=r=>JSON.stringify([r.shopId,r.erpNo,r.kind]);
const sourceKey=r=>JSON.stringify([r.shopId,r.erpNo]);
const canonical=r=>({...r,platformNos:[...r.platformNos].sort(),refs:[...r.refs].sort(),
 details:Object.fromEntries(Object.entries(r.details).filter(([,v])=>v!=null).sort(([a],[b])=>a<b?-1:a>b?1:0))});
const now=()=>new Date().toISOString();
const lockDay=async db=>((await latestClosedFinanceMonth(db))||'')+'-32';
const authorized=`EXISTS(SELECT 1 FROM users u WHERE u.id=? AND u.active=1 AND u.role=?
 AND (u.role='管理员' OR (u.role='财务' AND NOT EXISTS(SELECT 1 FROM finance_access_modes m WHERE m.user_id=u.id AND m.mode='scoped'))))`;
const actorArgs=a=>[a.id,a.role];
const validStage='EXISTS(SELECT 1 FROM qprofit_uploads WHERE batch_id=? AND actor_id=? AND committed_at IS NULL AND chunks=?)';

async function stage(db,a,p,shops){
 const {batchId,index,total,returnSignals=[]}=p;
 if(!Number.isInteger(total)||total<1||total>100||!Number.isInteger(index)||index<0||index>=total||
    !Array.isArray(p.rows)||p.rows.length>500||!Array.isArray(returnSignals)||returnSignals.length>500||
    (!p.rows.length&&!returnSignals.length))fail('每块最多 500 行明细、500 条退货提示，最多 100 块');
 const normalize=createProfitNormalizer(shops);
 const source=JSON.stringify({records:p.rows.map(row=>canonical(normalize(row))),
  signals:returnSignals.map(createProfitReturnNormalizer(shops))});
 if(source.length>1800000)fail('单块数据过大，请精简无关列');
 const at=now(),statements=[];
 if(!index)statements.push(
  db.prepare('DELETE FROM qprofit_uploads WHERE committed_at IS NULL AND created_at<?').bind(new Date(Date.now()-86400000).toISOString()),
  db.prepare('INSERT OR IGNORE INTO qprofit_uploads(batch_id,actor_id,chunks,created_at) VALUES(?,?,?,?)').bind(batchId,a.id,total,at));
 // A retried upload part must be byte-identical. A preview cannot be changed underneath its reviewer.
 statements.push(guardStatement(db,a,'千易运营毛利分块预检',authorized+' AND '+validStage+
  ' AND NOT EXISTS(SELECT 1 FROM qprofit_stage WHERE batch_id=? AND part=? AND payload<>?)',
  [...actorArgs(a),batchId,a.id,total,batchId,index,source]),
  db.prepare('INSERT OR IGNORE INTO qprofit_stage VALUES(?,?,?)').bind(batchId,index,source));
 await atomicBatch(db,statements);
 return {ok:true};
}

async function planImport(db,upload,shops,closed){
 const chunks=await rows(db,'SELECT part,payload FROM qprofit_stage WHERE batch_id=? ORDER BY part',[upload.batch_id]);
 if(chunks.length!==upload.chunks||chunks.some((c,i)=>c.part!==i))fail('文件分块不完整，请重新上传',409);
 const normalize=createProfitNormalizer(shops),fresh=new Map(),shopIds=new Set(),types=new Map();
 const controls=new Map(),signals=new Map(),signalKey=s=>JSON.stringify([s.shopId,s.erpNo]);
 const validateSignal=createProfitReturnNormalizer(shops);
 let from='',to='',total=0;
 const register=r=>{
  const key=sourceKey(r),normal=r.kind==='normal';
  if(types.has(key)&&types.get(key)!==normal)fail('ERP 单号 '+r.erpNo+' 同时标记为普通单与预先单业务，请核对原表',409);
  types.set(key,normal);
 };
 for(const chunk of chunks){
  const {records,signals:incoming}=JSON.parse(chunk.payload);
  for(const raw of incoming){
   const signal=validateSignal(raw),key=signalKey(signal),known=signals.get(key);
   if(known&&JSON.stringify(known.platformNos)!==JSON.stringify(signal.platformNos))fail('同一退货单的线上单号不一致',409);
   signals.set(key,signal);shopIds.add(signal.shopId);
  }
  for(const row of records){
   const r=normalize(row),key=scopeKey(r),source=JSON.stringify(r);register(r);
   // Give finance the original signed column totals before any deduplication or links.
   const control=controls.get(r.currency)||{currency:r.currency,count:0,income:0,signedCost:0,missingIncome:0,missingCost:0};
   control.count++;
   if(r.income===null)control.missingIncome++;else control.income+=Math.round(r.income*10000);
   if(r.cost===null)control.missingCost++;else control.signedCost-=Math.round(r.cost*10000);
   if(!Number.isSafeInteger(control.income)||!Number.isSafeInteger(control.signedCost))fail('原币合计超出精确核对范围，请分批核对');
   controls.set(r.currency,control);
   if(++total>PROFIT_ROW_LIMIT)fail('超出单批行数限制');
   if(fresh.has(key)&&fresh.get(key).source!==source)fail('同店同类型 ERP 单号 '+r.erpNo+' 对应多条不同明细，请按订单维度核对后导入',409);
   if(!from||r.date<from)from=r.date;
   if(to<r.date)to=r.date;
   shopIds.add(r.shopId);
   fresh.set(key,{...r,id:crypto.randomUUID(),source});
  }
 }
 if(!total||total+signals.size>PROFIT_ROW_LIMIT)fail('请导入有效的已完成订单，单批含退货提示不超过 50,000 条');
 // Keep return references separate from source evidence. A late return may reopen
 // an automatic pair without changing the original file or creating a sale.
 const priorSignals=await rows(db,`SELECT shop_id,erp_no,platform_nos FROM qprofit_return_signals
   WHERE shop_id IN (SELECT value FROM json_each(?))`,[JSON.stringify([...shopIds])]);
 const returns=[];
 for(const old of priorSignals){
  const signal={shopId:old.shop_id,erpNo:old.erp_no,platformNos:JSON.parse(old.platform_nos)};
  const key=signalKey(signal),incoming=signals.get(key);
  if(incoming&&JSON.stringify(incoming.platformNos)!==old.platform_nos)fail('退货单 '+old.erp_no+' 线上单号与历史记录不同',409);
  signals.delete(key);returns.push(signal);
 }
 const newSignals=[...signals.values()];
 const existing=await rows(db,`SELECT id,source_json,status,partner_id,reason,evidence FROM qprofit_records
   WHERE shop_id IN (SELECT value FROM json_each(?))`,[JSON.stringify([...shopIds])]);
 const prior=new Map(),locked=new Set(),links=[],combined=[];
 for(const record of existing){
  const r={...JSON.parse(record.source_json),id:record.id},key=scopeKey(r);
  if(types.has(sourceKey(r)))register(r);
  if(fresh.has(key)){
   if(fresh.get(key).source!==record.source_json)fail('ERP 单号 '+r.erpNo+' 已有不同版本，未覆盖原始凭据，请先核对两份导出',409);
   fresh.delete(key);
  }
  // A finance reversal stays on manual review, even on a later import.
  if(record.evidence&&!record.partner_id)r.manualOnly=true;
  if(r.date<=closed){
   locked.add(r.id);
   if(record.partner_id)locked.add(record.partner_id);
   else r.locked=true;
  }
  prior.set(r.id,record);combined.push(r);
 }
 for(const record of prior.values())if(record.status==='manual'||(record.status==='auto'&&locked.has(record.id)))
  links.push({matchId:record.id,advanceId:record.partner_id});
 for(const r of fresh.values()){
  if(r.date<=closed)fail('完成日期 '+r.date+' 已关账，整批未写入，请单独导入开放期间',409);
  combined.push(r);
 }
 const inserts=[],updates=[];
 const original=[...controls.values()].map(c=>({...c,income:c.missingIncome===c.count?null:c.income/10000,
  signedCost:c.missingCost===c.count?null:c.signedCost/10000}));
 const summary={original,newReturnSignals:newSignals.length,added:fresh.size,duplicates:total-fresh.size,auto:0,pending:0,conflicts:0,reopened:0,from,to};
 // Recompute both sides together. A new duplicate candidate can invalidate a prior automatic pair,
 // but never move a manual decision or change the locked side of a cross-month pair.
 if(fresh.size||newSignals.length)for(const r of matchProfitRows(combined,links,[...returns,...newSignals])){
  if(locked.has(r.id)||r.manualOnly)continue;
  const prev=prior.get(r.id);
  if(prev&&prev.status===r.status&&(prev.partner_id||'')===r.partnerId&&prev.reason===r.reason)continue;
  const state={id:r.id,status:r.status,partner:r.partnerId||null,reason:r.reason};
  if(prev)updates.push(state);
  else inserts.push({...state,source:r.source});
  if(r.status==='auto')summary.auto++;
  if(r.status==='conflict')summary.conflicts++;
  if(prev?.status==='auto'&&r.status!=='auto')summary.reopened++;
  if(['pending','conflict','unmatched'].includes(r.status))summary.pending++;
 }
 if(inserts.length!==fresh.size)fail('批次校验不一致，请重新预检',409);
 return {summary,inserts,updates,newSignals};
}

function writes(db,a,version,action,object,detail){
 const at=now(),json=JSON.stringify(detail);
 return [
  guardStatement(db,a,action,authorized+' AND (SELECT coalesce(max(version),0) FROM qprofit_events)=?',[...actorArgs(a),version]),
  db.prepare('INSERT INTO qprofit_events VALUES(?,?,?,?,?)').bind(version+1,action,a.id,at,json),
  db.prepare('INSERT INTO audit_logs VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),action,'qianyi_profit',object,json,a.id,a.name,at)
 ];
}
function forGroups(values,fn){
 const result=[];
 for(let i=0;i<values.length;i+=300)result.push(fn(JSON.stringify(values.slice(i,i+300))));
 return result;
}

async function reviewBatch(db,a,p,shops){
 const id=p.batchId,upload=await db.prepare('SELECT * FROM qprofit_uploads WHERE batch_id=? AND actor_id=?').bind(id,a.id).first();
 if(!upload)fail('未找到本人上传的文件，请重新上传',404);
 const saved=JSON.parse(upload.preview_json||'null');
 if(upload.committed_at)return saved.summary;
 const version=await currentVersion(db),closed=await lockDay(db);
 if(p.action==='commit'&&(!saved||saved.version!==version||saved.closed!==closed))fail('匹配记录或关账月份已变化，请重新预检',409);
 const {summary,inserts,updates,newSignals}=await planImport(db,upload,shops,closed);
 const preview=JSON.stringify({version,closed,summary});
 const guard=guardStatement(db,a,'千易运营毛利预检确认',authorized+' AND '+validStage+
   ' AND (SELECT coalesce(max(version),0) FROM qprofit_events)=?',[...actorArgs(a),id,a.id,upload.chunks,version]);
 if(p.action==='preview'){
  await atomicBatch(db,[guard,db.prepare('UPDATE qprofit_uploads SET preview_json=? WHERE batch_id=?').bind(preview,id)]);
  return summary;
 }
 if(upload.preview_json!==preview)fail('导入结果已变化，请重新预检',409);
 const batch=[guard,...writes(db,a,version,'导入千易运营毛利',id,{batchId:id,...summary,rematched:updates.length})];
 // Clear only vacated automatic pairs first, keeping the one-use constraint valid for every statement.
 const vacated=updates.filter(x=>!x.partner).map(x=>x.id);
 if(vacated.length)batch.push(db.prepare("UPDATE qprofit_records SET status='pending',partner_id=NULL WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(vacated)));
 batch.push(...forGroups(newSignals,json=>db.prepare(`INSERT INTO qprofit_return_signals(shop_id,erp_no,platform_nos,batch_id)
  SELECT value->>'$.shopId',value->>'$.erpNo',value->>'$.platformNos',? FROM json_each(?)`).bind(id,json)),
  ...forGroups(inserts,json=>db.prepare(`INSERT INTO qprofit_records(id,shop_id,erp_no,kind,day,source_json,batch_id,status,partner_id,reason)
  SELECT value->>'$.id',value->>'$.source'->>'$.shopId',value->>'$.source'->>'$.erpNo',value->>'$.source'->>'$.kind',
  value->>'$.source'->>'$.date',value->>'$.source',?,value->>'$.status',value->>'$.partner',value->>'$.reason' FROM json_each(?)`).bind(id,json)),
  ...forGroups(updates,json=>db.prepare(`UPDATE qprofit_records AS r SET status=j.value->>'$.status',partner_id=j.value->>'$.partner',reason=j.value->>'$.reason'
    FROM json_each(?) AS j WHERE r.id=j.value->>'$.id'`).bind(json)),
  db.prepare('UPDATE qprofit_uploads SET committed_at=? WHERE batch_id=?').bind(now(),id),
  db.prepare('DELETE FROM qprofit_stage WHERE batch_id=?').bind(id));
 await atomicBatch(db,batch);
 return summary;
}

async function decide(db,a,p){
 const {matchId,advanceId}=p,reason=typeof p.reason==='string'?p.reason.trim():'';
 if(![matchId,advanceId].every(x=>typeof x==='string'&&batchKey.test(x))||matchId===advanceId)fail('请选择两张不同的原单');
 if(reason.length<4||reason.length>300)fail('请填写 4 至 300 字核对依据');
 const version=await currentVersion(db),closed=await lockDay(db);
 const pair=await rows(db,'SELECT * FROM qprofit_records WHERE id IN (?,?)',[matchId,advanceId]);
 const m=pair.find(r=>r.id===matchId),b=pair.find(r=>r.id===advanceId);
 if(m?.kind!=='match'||b?.kind!=='advance')fail('请选择匹配单和预先单',404);
 if(m.day<=closed||b.day<=closed)fail('关联涉及已关账月份，不能修改',409);
 const link=p.action==='link';
 if(link){
  if(m.partner_id||b.partner_id)fail('原单已使用，请刷新核对',409);
  assertProfitLink({...JSON.parse(m.source_json),id:m.id},{...JSON.parse(b.source_json),id:b.id});
 }else if(!['manual','auto'].includes(m.status)||m.partner_id!==b.id||b.partner_id!==m.id)fail('仅可撤销当前关联',409);
 const update=(id,status,partner,note)=>db.prepare('UPDATE qprofit_records SET status=?,partner_id=?,reason=?,evidence=? WHERE id=?')
  .bind(status,partner,note,reason,id);
 await atomicBatch(db,[...writes(db,a,version,link?'人工匹配千易成本':'撤销千易成本匹配',matchId,{matchId,advanceId,reason,previous:m.status}),
  update(m.id,link?'manual':'pending',link?b.id:null,link?'财务已核对并指定预先单':'已撤销关联，待重新核对'),
  update(b.id,link?'linked':'unmatched',link?m.id:null,link?'成本已归入对应匹配单':'已撤销关联，待重新核对')]);
 return {ok:true};
}

export async function mutateQprofit(db,a,p){
 await financeAccess(db,a);await assertWritable(db);
 if(['link','unlink'].includes(p?.action))return decide(db,a,p);
 if(!['stage','preview','commit'].includes(p?.action)||typeof p.batchId!=='string'||!batchKey.test(p.batchId))fail('导入操作或批次标识无效');
 const shops=await qianyiShopDirectory(db);
 return p.action==='stage'?stage(db,a,p,shops):reviewBatch(db,a,p,shops);
}
