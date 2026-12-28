import {getTransportFollowups,inboundIssueDetail} from './transport-followup.mjs';
import {financeMode} from './finance-scope.mjs';
import {financeClock,financeGuardSql} from './finance-periods.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {systemChecks} from './system-checks.mjs';
import {historicalExecutionChecks} from './historical-execution.mjs';
import {warehouseLedgerChecks} from './warehouse-ledger.mjs';
import {platformAppealSnapshot} from './platform-appeals.mjs';
import {closureQueue} from './closure-queue.mjs';
import {wholesalePricingQueue} from './wholesale-catalog.mjs';
import {assignCases,caseCoverage,caseAction,reconciliationToday} from './reconciliation-work.mjs';
import {operatingCaseChanges,operatingSourceChecks} from './operating-finance.mjs';
import {treasuryClosureChecks} from './treasury.mjs';
const rows=async(db,q,a=[])=>{const r=await db.prepare(q).bind(...a).all();if(r.success!==true)throw Error('闭环来源读取失败');return r.results||[];};
const one=(db,q,a=[])=>db.prepare(q).bind(...a).first();
const fail=(m,status=400)=>{throw Object.assign(Error(m),{status});};
const day=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
async function actorFor(db,a){const u=await one(db,'SELECT * FROM users WHERE id=?',[a.id]);if(!u?.active||u.role!==a.role||!['管理员','财务'].includes(u.role)||await financeMode(db,u)==='scoped')fail('仅管理员和总部财务可查看全站闭环',403);return u;}
const stamp=async db=>({finance:await financeClock(db),source:(await one(db,"SELECT version FROM closure_source_clock WHERE id='global'")).version,cases:(await one(db,"SELECT version FROM reconciliation_clock WHERE id='global'")).version,day:day(),shopDay:new Date(Date.now()+8*3600000).toISOString().slice(0,10)});
export async function collectClosureChecks(db,a){
 const [system,history,warehouse,appeals,prices,negative,sample,transport,treasury]=await Promise.all([
 systemChecks(db),historicalExecutionChecks(db,a),warehouseLedgerChecks(db,a),platformAppealSnapshot(db),wholesalePricingQueue(db,day()),
 rows(db,'SELECT * FROM inventory_balances WHERE qty<0 OR qty<reserved_qty'),
 rows(db,"SELECT s.id,s.order_id,s.shipment_no,s.business_date,k.kind FROM marketing_sample_shipments s CROSS JOIN (SELECT 'sample' kind UNION ALL SELECT 'freight') k WHERE NOT EXISTS(SELECT 1 FROM marketing_sample_costs c WHERE c.shipment_id=s.id AND c.kind=k.kind)"),
 getTransportFollowups(db,a),
 treasuryClosureChecks(db)]);
 const external=(await one(db,'SELECT stock_source FROM qianyi_settings WHERE id=1'))?.stock_source==='qianyi';
 const out=await operatingSourceChecks(db),add=(key,kind,scope,version,issue,page,extra='')=>out.push({key:'closure:'+key,kind,scope:{...scope,sourceUrl:'/?page='+page+extra},sourceVersion:String(version),issue});
 for(const c of [...history,...warehouse,...treasury])out.push({...c,key:'closure:'+c.key,scope:{...(typeof c.scope==='object'?c.scope:{reference:c.scope}),sourceUrl:c.sourceUrl||c.scope?.sourceUrl}});
 for(const c of system.issues)add('integrity:'+c.type+':'+c.detail,'integrity',{reference:c.detail},c.detail,c.type+' · '+c.detail,'audit');
 for(const b of negative)add('balance:'+JSON.stringify([b.site,b.channel,b.sku]),'stock',{site:b.site,channel:b.channel,sku:b.sku,blocking:!external},JSON.stringify([b.qty,b.reserved_qty,b.updated_at]),`${b.sku} · ${external?'渠道份额不足：当前份额':'账面'} ${b.qty}，预留 ${b.reserved_qty}${external?'；千易实物量请查看库存来源':''}`,'inventory');
 for(const s of sample)add('sample:'+s.id+':'+s.kind,'sample_cost',{orderId:s.order_id,site:'印尼',channel:'TikTok'},s.business_date,s.shipment_no+' · '+(s.kind==='sample'?'商品成本':'寄样运费')+'待登记','marketing-samples','&entity='+encodeURIComponent(s.order_id));
 for(const p of prices){
  const detail={expired:'报价已过期',withdrawn:'报价已撤回',unpriced:'尚未核价'}[p.status];
  if(detail)add('quote:'+p.sku,'quote',{sku:p.sku,site:'印尼',maintenance:!p.needsPricing,blocking:!!p.demand},
   [p.version,p.status,p.scopeVersion,!!p.demand].join(':'),p.sku+' · '+detail+(p.demand?' · 有待处理业务':''),'wholesale','&view=catalog&entity='+encodeURIComponent(p.sku));
 }
 for(const l of transport){
  const scope={legId:l.id,site:l.site,channel:l.channel},url='&entity='+encodeURIComponent(l.id);
  if(l.issue_count){
   add('inbound:'+l.id,'transport',scope,JSON.stringify([l.version,l.issue_at,l.issue_count,l.issue_message]),inboundIssueDetail(l),'batches',url);
   continue;
  }
  // Operations already receives the actionable shelf task. Normal partial
  // receipts waiting on the automatic check are not losses or overdue ETAs.
  if(l.awaitingAuto)continue;
  const threshold={booking:2,sea_freight:45,port_arrived:2,customs_clearance:5,last_mile_delivery:5,awaiting_receipt:2,shelf_pending:2}[l.stage];
  const age=Math.floor((Date.now()-Date.parse(l.updated_at))/86400000);
  if(l.eta&&l.eta<day()&&l.stage!=='shelf_pending')add('transport:'+l.id,'transport',scope,l.version,l.leg_no+' · ETA 已过，核对真实运输节点','batches',url);
  else if(threshold!=null&&age>threshold)add('stalled:'+l.id,'transport',scope,String(l.version)+':'+l.updated_at,l.leg_no+' · '+age+' 天未更新运输节点','batches',url);
 }
 for(const c of appeals.filter(c=>!['lost','recovered'].includes(c.status)))add('appeal:'+c.id,'appeal',{appealId:c.id,shopId:c.shop_id},c.version+':'+c.status,c.reference+' · '+({responsibility_changed:'原责任单已变更',source_changed:'退款来源已变更',receipt_changed:'到账凭据已变更',review_pending:'平台结果待独立核定',decision_pending:'等待平台结果',recovery_pending:'返款待到账关联'}[c.status]),'closure-center','&view=appeals');
 return out;
}
export async function readClosureCenter(db,identity,p={}){
 const a=await actorFor(db,identity),before=await stamp(db),checks=await collectClosureChecks(db,a),stored=await rows(db,"SELECT * FROM reconciliation_cases WHERE kind<>'supply' ORDER BY updated_at DESC,case_key");
 const pending=new Map(checks.map(c=>[c.key,c]));
 for(const [key,c] of await operatingCaseChanges(db,stored))pending.set(key,c);
 for(const c of stored)if(c.kind==='operating_finance'){
  const scope=JSON.parse(c.scope_json);
  scope.reference=[scope.shop||scope.shopId,scope.to].filter(Boolean).join(' · ');
  scope.sourceUrl='/?page=operating-finance&month='+encodeURIComponent(scope.month)+'&to='+encodeURIComponent(scope.to)+'&shopId='+encodeURIComponent(scope.shopId);
  c.scope_json=JSON.stringify(scope);
 }
 const {users,invalid,candidates}=await caseCoverage(db,stored.filter(c=>c.state!=='resolved'||pending.has(c.case_key)));
 const result=stored.filter(c=>!c.case_key.startsWith('closure:')||pending.has(c.case_key)||c.state!=='resolved').map(c=>{const live=pending.get(c.case_key);pending.delete(c.case_key);return {key:c.case_key,kind:c.kind,scope:c.case_key.startsWith('closure:')&&live?live.scope:JSON.parse(c.scope_json),sourceVersion:live?.sourceVersion||c.source_version,issue:live?.issue||c.issue,submitted:c.state==='recheck',state:live&&c.state==='resolved'?'recheck':c.state,needsTransfer:invalid.has(c.case_key),ownerId:invalid.has(c.case_key)?null:c.owner_id,reviewDate:c.review_date,evidence:c.evidence,version:c.version,sourceChanged:!!live&&live.sourceVersion!==c.source_version,awaitingRecheck:c.case_key.startsWith('closure:')&&!live};});
 for(const c of pending.values())result.push({...c,state:'unregistered',version:0,ownerId:null,reviewDate:null});
 const today=reconciliationToday(),queue=closureQueue(result,p,today);
 const items=await Promise.all(queue.items.map(async r=>({
  ...r,action:caseAction(a,r),
  eligibleOwnerIds:r.awaitingRecheck||r.sourceChanged?[]:await candidates(r.kind,r.scope,r.key)
 })));
 if(JSON.stringify(before)!==JSON.stringify(await stamp(db)))fail('核查期间来源变化，请刷新',409);
 return {version:JSON.stringify(before),reviewDateMin:today,...queue,items,users,checkedAt:new Date().toISOString()};
}

// Resolve new cases from trusted current sources. Registration, assignment and
// the first event commit together, including when a selection mixes old and new.
async function assignSelection(db,a,p){
 if(!Array.isArray(p.items)||!p.items.length||p.items.length>100||p.items.some(i=>!i||typeof i.key!=='string'))fail('请先选择跟进事项');
 const hasNew=p.items.some(i=>i.version===0);
 if(!p.version&&!hasNew&&!p.items.some(i=>i.key.startsWith('closure:shop-gap:')))return assignCases(db,a,p);
 const before=await stamp(db);
 if(p.version!==JSON.stringify(before))fail('来源已更新，请刷新后重新选择',409);
 const drafts=new Map(),guards=[];
 if(p.items.some(i=>i.key.startsWith('closure:'))||hasNew){
  const live=new Map((await collectClosureChecks(db,a)).map(c=>[c.key,c]));
  const saved=new Map((await rows(db,"SELECT case_key,source_version FROM reconciliation_cases WHERE case_key LIKE 'closure:%'")).map(c=>[c.case_key,c.source_version]));
  for(const {key,version} of p.items){
   if(!key.startsWith('closure:')&&version!==0)continue;
   const c=live.get(key);
   if(!c||(version===0?saved.has(key):saved.get(key)!==c.sourceVersion))fail('所选事项来源已变化，请先复查',409);
   if(version===0)drafts.set(key,{case_key:key,scope_json:JSON.stringify(c.scope),kind:c.kind,source_version:c.sourceVersion,issue:c.issue,state:'unregistered',version:0});
  }
 }
 if(JSON.stringify(before)!==JSON.stringify(await stamp(db)))fail('分配期间来源变化，请刷新',409);
 const fg=financeGuardSql(before.finance);
 guards.push(guardStatement(db,a,'closure.assign',fg.sql+" AND (SELECT version FROM closure_source_clock WHERE id='global')=? AND (SELECT version FROM reconciliation_clock WHERE id='global')=?",[...fg.args,before.source,before.cases]));
 return assignCases(db,a,p,{drafts,guards});
}

export async function mutateClosureCenter(db,identity,p){
 const a=await actorFor(db,identity);if(p.action==='assign')return assignSelection(db,a,p);
 if(p.action!=='refresh')fail('不支持的闭环操作');await assertWritable(db);const before=await stamp(db);if(p.version!==JSON.stringify(before))fail('核查来源已变化，请刷新后重试',409);
 if(!Array.isArray(p.keys)||!p.keys.length||p.keys.length>100||p.keys.some(k=>typeof k!=='string'||!k.startsWith('closure:'))||new Set(p.keys).size!==p.keys.length)fail('每次复查1至100项来源');
 const selected=new Set(p.keys),allChecks=await collectClosureChecks(db,a),allStored=await rows(db,"SELECT * FROM reconciliation_cases WHERE case_key LIKE 'closure:%'"),checks=allChecks.filter(c=>selected.has(c.key)),stored=allStored.filter(c=>selected.has(c.case_key));if(p.keys.some(k=>!checks.some(c=>c.key===k)&&!stored.some(c=>c.case_key===k)))fail('所选来源已变化，请刷新',409);
 if(JSON.stringify(before)!==JSON.stringify(await stamp(db)))fail('核查期间来源变化，请刷新',409);
 const fg=financeGuardSql(before.finance),now=new Date().toISOString(),st=[guardStatement(db,a,'closure.recheck',fg.sql+" AND (SELECT version FROM closure_source_clock WHERE id='global')=? AND (SELECT version FROM reconciliation_clock WHERE id='global')=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters')",[...fg.args,before.source,before.cases,a.id,a.role,a.role,a.id])];
 const next=new Map(checks.map(c=>[c.key,c]));let changed=0,resolved=0;
 for(const old of stored){const c=next.get(old.case_key);next.delete(old.case_key);const issue=c?.issue||'',version=c?.sourceVersion||'resolved:'+before.day,scope=c?.scope||JSON.parse(old.scope_json);if(old.issue===issue&&old.source_version===version&&old.state!=='recheck'||!c&&old.state==='resolved')continue;
 const state=!issue?'resolved':old.state==='recheck'?'working':old.source_version!==version||old.state==='resolved'?'open':old.state;
 if(state==='resolved')resolved++;
 const handoff=old.kind==='treasury'&&!!c&&JSON.parse(old.scope_json).handler!==scope.handler,ownerId=handoff?null:old.owner_id;
 st.push(db.prepare('UPDATE reconciliation_cases SET scope_json=?,source_version=?,issue=?,state=?,owner_id=?,version=version+1,updated_at=? WHERE case_key=?').bind(JSON.stringify(scope),version,issue,state,ownerId,now,old.case_key),db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),old.case_key,old.version+1,JSON.stringify({sourceRecheck:true,previousState:old.state,state,issue,sourceVersion:version,...(handoff?{previousOwnerId:old.owner_id,ownerId,handler:scope.handler}:{})}),a.id,now));changed++;}
 for(const c of next.values()){st.push(db.prepare("INSERT INTO reconciliation_cases(case_key,kind,scope_json,source_version,issue,state,evidence,version,created_at,updated_at) VALUES(?,?,?,?,?,'open','',1,?,?)").bind(c.key,c.kind,JSON.stringify(c.scope),c.sourceVersion,c.issue,now,now));changed++;}
 await atomicBatch(db,st);return {ok:true,changed,resolved,remaining:checks.length};
}
