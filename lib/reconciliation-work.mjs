import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {financeMode} from './finance-scope.mjs';
import {operatorWorkspaces} from './operator-workspace.mjs';
import {date,fail,text} from './cost-profit-model.mjs';
const rows=async(db,sql,args=[])=>(await db.prepare(sql).bind(...args).all()).results||[];
import {reconciliationToday} from './review-date.mjs';
export {reconciliationToday};
const today=reconciliationToday;
import {caseGroup} from './closure-queue.mjs';
import {warehouseReturnCheckRows} from './warehouse-ledger.mjs';
import {warehouseCaseLink} from './warehouse-worklist.mjs';
import {navigationForActor} from './permissions.mjs';
import {caseLabels} from './reconciliation-labels.mjs';
export {caseLabels};
const receiptPrefix='closure:warehouse-return:';
const receiptCache=Symbol('return inspectors');
const transportCache=Symbol('sea assignments');
const reminderRank=c=>c.state==='recheck'?2:c.state==='resolved'?1:0;
export async function eligibleCaseOwner(db,user,c,workspacesByUser=new Map()){
 if(!user?.active)return false;
 if(c.kind==='warehouse'){
  const scope=JSON.parse(c.scope_json);
  const receipt=c.case_key?.startsWith(receiptPrefix);
  if(receipt||scope.inspectorOnly){
   if(!['管理员','供应链'].includes(user.role))return false;
   let blocked=scope.blockedActorIds||[];
   if(receipt){
    // Older assignments omit the receiving actor. Read the current step once
    // per request, including any inspectors who have since joined the case.
    if(!workspacesByUser.has(receiptCache))workspacesByUser.set(receiptCache,
     warehouseReturnCheckRows(db).then(rs=>new Map(rs.map(r=>[receiptPrefix+r.id,r.blockedActorIds]))));
    blocked=(await workspacesByUser.get(receiptCache)).get(c.case_key)||blocked;
   }
   if(blocked.includes(user.id))return false;
  }
  if(scope.independentReviewer&&(scope.submitterId===user.id||!['管理员','财务'].includes(user.role)))return false;
  if(c.case_key==='closure:warehouse-snapshot'&&user.role!=='管理员')return false;
 }
 if(user.role==='管理员')return true;
 if(user.role==='财务')return await financeMode(db,user)==='headquarters';
 if(user.role==='供应链')return ['stock','warehouse','transport','historical-stock','historical-transport'].includes(c.kind);
 if(user.role==='海运'){
  if(c.kind==='treasury')return JSON.parse(c.scope_json).handler==='execution'&&!!await db.prepare("SELECT 1 FROM execution_grants WHERE user_id=? AND capability='withdrawals'").bind(user.id).first();
  if(c.kind==='transport'){
   const {legId}=JSON.parse(c.scope_json);
   if(legId){
    if(!workspacesByUser.has(transportCache))workspacesByUser.set(transportCache,new Map());
    const assigned=workspacesByUser.get(transportCache);
    if(!assigned.has(legId))assigned.set(legId,db.prepare("SELECT assigned_user_id FROM transport_legs WHERE id=? AND stage<>'voided'").bind(legId).first());
    return (await assigned.get(legId))?.assigned_user_id===user.id;
   }
  }
  return ['warehouse','transport','historical-transport'].includes(c.kind);
 }
 if(user.role==='运营'&&c.kind==='daily'){
  const scope=JSON.parse(c.scope_json);
  if(!workspacesByUser.has(user.id))workspacesByUser.set(user.id,operatorWorkspaces(db,user));
  const workspaces=await workspacesByUser.get(user.id);
  return workspaces.workspaces.some(w=>w.site===scope.site&&w.channel===scope.channel);
 }
 return false;
}
// Keep the prior assignee in the audit trail, but never count a revoked grant as coverage.
export async function caseCoverage(db,cases){
 const people=await rows(db,"SELECT id,name,role,active FROM users WHERE active=1 AND role IN ('管理员','财务','供应链','运营','海运') ORDER BY role,name");
 const users=[],byId=new Map(),cache=new Map(),workspaces=new Map(),invalid=new Set();
 for(const u of people)if(u.role!=='财务'||await financeMode(db,u)==='headquarters'){
  users.push({id:u.id,name:u.name,role:u.role});byId.set(u.id,u);
 }
 const covers=(owner,c)=>{
  const {handler,site,channel,legId,independentReviewer,submitterId,inspectorOnly,blockedActorIds}=JSON.parse(c.scope_json);
  const key=JSON.stringify([owner,c.kind,handler,site,channel,legId,independentReviewer,submitterId,inspectorOnly,blockedActorIds,c.case_key?.startsWith(receiptPrefix)?c.case_key:'',c.case_key==='closure:warehouse-snapshot']);
  if(!cache.has(key))cache.set(key,eligibleCaseOwner(db,byId.get(owner),c,workspaces));
  return cache.get(key);
 };
 for(const c of cases)if(c.owner_id&&!await covers(c.owner_id,c))invalid.add(c.case_key);
 async function candidates(kind,scope,case_key){
  const record={kind,case_key,scope_json:JSON.stringify(scope)};
  const ids=await Promise.all(users.map(async u=>await covers(u.id,record)?u.id:null));
  return ids.filter(Boolean);
 }
 return {users,invalid,candidates};
}

// Historical ERP cases often predate source links. Build the action for the
// viewer, without changing saved scope or giving them new navigation rights.
export function caseAction(actor,c){
 const {kind,key,scope:s}=c;
 const allowed=navigationForActor(actor);
 const link=(page,label,params={})=>allowed.includes(page)?{label,href:'/?'+new URLSearchParams({page,...params})}:null;
 if(kind==='stock'&&s.site&&s.sku){
  if(!s.channel&&allowed.includes('connections')&&key?.startsWith('['))return link('connections','核对千易来源',{view:'stock',search:s.site,entity:s.sku});
  return link('inventory','查看库存',{view:'source',entity:s.sku,search:s.site,status:s.channel||'all'})||
   link('warehouse-ledger','核对仓库',{search:s.sku});
 }
 if(kind==='daily'&&s.date&&s.site&&s.channel){
  const entity=['QIANYI',s.date,s.site,s.channel].join(':');
  if(actor.role==='运营'&&(actor.site!==s.site||actor.channel!==s.channel))return {label:'请先切换至 '+s.site+' · '+s.channel};
  return link('connections','核对日报',{view:'daily',entity})||link('sales','查看导入记录',{view:'imports',entity})||
   link('finance-sales','查看销售汇总',{month:s.date.slice(0,7)});
 }
 let path=s.sourceUrl;
 if(kind==='warehouse'&&!path?.includes('&entity='))path=warehouseCaseLink(key,c.sourceVersion)||path;
 if(typeof path==='string'&&path.startsWith('/?page=')){
  const page=new URLSearchParams(path.slice(2)).get('page');
  if(allowed.includes(page)||page==='execution-finance'&&actor.role==='海运'&&kind==='treasury'&&s.handler==='execution')return {href:path,label:'打开原单'};
  return {label:'请由有权限的同事核对原单'};
 }
 return link('cost-profit','核对财务来源',{view:'finance'});
}
const outstanding=`kind<>'supply' AND (state<>'resolved' OR (case_key LIKE 'closure:balance:%' AND EXISTS (
 SELECT 1 FROM inventory_balances b WHERE b.site=json_extract(scope_json,'$.site') AND b.channel=json_extract(scope_json,'$.channel')
 AND b.sku=json_extract(scope_json,'$.sku') AND (b.qty<0 OR b.qty<b.reserved_qty))))`;
export async function reconciliationTasks(db,a){
 if(!['管理员','财务','供应链','运营','海运'].includes(a.role)||await financeMode(db,a)==='scoped')return [];
 const cases=await rows(db,`SELECT * FROM reconciliation_cases WHERE owner_id=? AND ${outstanding} ORDER BY review_date,case_key`,[a.id]);
 const user=await db.prepare('SELECT * FROM users WHERE id=?').bind(a.id).first(),out=[];
 if(!user?.active||user.role!==a.role)return [];
 if(a.role==='管理员'||a.role==='财务'){
  const assigned=await rows(db,`SELECT owner_id,scope_json,kind,case_key,state FROM reconciliation_cases WHERE owner_id IS NOT NULL AND ${outstanding}`);
  const {invalid}=await caseCoverage(db,assigned);
  const ready=assigned.filter(c=>c.state==='recheck'&&!invalid.has(c.case_key));
  if(ready.length)out.push({tab:'closure-center',entity:'submitted',title:'经办人已提交复查',detail:ready.length+' 项待核对处理依据和原单',level:'amber',reminderOwnerId:a.id});
  if(invalid.size)out.push({tab:'closure-center',entity:'handoff',title:'差异待转派',detail:invalid.size+' 项原负责人已停用或权限变更',level:'red',reminderOwnerId:a.id});
 }
 const workspaces=new Map(),grouped=new Map();
 for(const c of cases)if(await eligibleCaseOwner(db,user,c,workspaces)){
  const scope=JSON.parse(c.scope_json);
  const id=caseGroup(c.kind,scope,c.case_key);
  if(!grouped.has(id))grouped.set(id,[]);
  grouped.get(id).push(c);
 }
 for(const list of grouped.values()){
  list.sort((a,b)=>reminderRank(a)-reminderRank(b));
  const c=list[0],s=JSON.parse(c.scope_json);
  const waiting=c.state==='recheck',recurring=c.state==='resolved';
  const context=[s.date,s.site,s.channel,s.sku].filter(v=>v&&!c.issue.includes(v)).join(' · ');
  const title=recurring?'库存差异再次出现':(caseLabels[c.kind]||'差异复查')+(waiting?' · 已提交复查':'');
  const issue=recurring?'请核对库存并由闭环工作台复查':c.issue;
  const urgent=list.some(r=>r.state!=='recheck'&&(r.state==='resolved'||!r.review_date||r.review_date<=today()));
  const identity=list.length>1?[s.site,s.sku].filter(Boolean).join(' · '):context;
  out.push({tab:recurring?'inventory':'overview',entity:recurring?s.sku:c.case_key,reconciliationKey:c.case_key,
    title:title+(list.length>1?' · '+list.length+' 条关联记录':''),
    detail:[identity,issue,c.review_date?c.review_date+' 复查':'待补复查日期'].filter(Boolean).join(' · '),
    level:urgent?'red':'amber',reminderOwnerId:a.id});
 }
 return out;
}
export async function readAssignedCase(db,a,key){
 const c=await db.prepare("SELECT * FROM reconciliation_cases WHERE case_key=? AND kind<>'supply' AND owner_id=?").bind(key,a.id).first();
 const user=await db.prepare('SELECT * FROM users WHERE id=?').bind(a.id).first();
 if(!c||user?.role!==a.role||!await eligibleCaseOwner(db,user,c))fail('此任务不在本人授权范围',403);
 const recurring=c.state==='resolved'&&await db.prepare(`SELECT 1 FROM reconciliation_cases WHERE case_key=? AND ${outstanding}`).bind(key).first();
 // Resolve links only among this viewer's still-authorized assignments.
 const scope=JSON.parse(c.scope_json),related=[];
 const bySku=c.kind==='stock'&&scope.sku&&scope.site,byLeg=c.kind==='transport'&&scope.legId;
 if(bySku||byLeg){
  const fields=bySku?"json_extract(scope_json,'$.site')=? AND json_extract(scope_json,'$.sku')=?":"json_extract(scope_json,'$.legId')=?";
  const siblings=await rows(db,`SELECT * FROM reconciliation_cases WHERE owner_id=? AND kind=? AND ${fields} AND ${outstanding} ORDER BY review_date,case_key`,[a.id,c.kind,...(bySku?[scope.site,scope.sku]:[scope.legId])]);
  for(const item of siblings)if(item.case_key!==key&&await eligibleCaseOwner(db,user,item)){
   const s=JSON.parse(item.scope_json);
   related.push({key:item.case_key,label:s.channel||'同组来源',issue:item.issue});
  }
 }
 const action=caseAction(a,{key:c.case_key,kind:c.kind,scope:JSON.parse(c.scope_json),sourceVersion:c.source_version});
 return {action,related,reviewDateMin:today(),key:c.case_key,kind:c.kind,recurring:!!recurring,issue:recurring?'库存差异再次出现，请核对来源后联系闭环工作台复查':c.issue,state:c.state,version:c.version,reviewDate:c.review_date,evidence:c.evidence,scope:JSON.parse(c.scope_json),events:(await rows(db,'SELECT data_json,created_at FROM reconciliation_events WHERE case_key=? ORDER BY version DESC LIMIT 20',[key])).map(e=>({at:e.created_at,detail:JSON.parse(e.data_json)}))};
}
function transportOwnerGuard(db,actor,owner,cases){
 if(owner.role!=='海运')return [];
 const ids=cases.filter(c=>c.kind==='transport').map(c=>(c.scope||JSON.parse(c.scope_json)).legId).filter(Boolean);
 if(!ids.length)return [];
 return [guardStatement(db,actor,'reconciliation.transport.owner',`NOT EXISTS(
   SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(
    SELECT 1 FROM transport_legs WHERE id=j.value AND assigned_user_id=? AND stage<>'voided'))`,[JSON.stringify(ids),owner.id])];
}
export async function updateAssignedCase(db,a,p){
 await assertWritable(db);const clock=await db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").first(),c=await readAssignedCase(db,a,p.key);
 if(c.state==='resolved'||c.version!==Number(p.version))fail('任务已更新，请刷新',409);
 if(!['working','waiting_source','recheck'].includes(p.state))fail('请提交处理依据，完成状态由源数据复核决定');
 const evidence=text(p.evidence,'处理依据与下一步',1000),review=date(p.reviewDate);if(review<today())fail('复查日期不能早于今天');
 const now=new Date().toISOString();
 await atomicBatch(db,[...transportOwnerGuard(db,a,a,[c]),guardStatement(db,a,'reconciliation.followup',"EXISTS(SELECT 1 FROM reconciliation_cases WHERE case_key=? AND version=? AND owner_id=? AND state<>'resolved') AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?) AND (SELECT version FROM operator_workspace_clock WHERE id='global')=? AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters') AND (?<>'海运' OR ?<>'treasury' OR EXISTS(SELECT 1 FROM execution_grants WHERE user_id=? AND capability='withdrawals'))",[p.key,c.version,a.id,a.id,a.role,clock.version,a.role,a.id,a.role,c.kind,a.id]),
  db.prepare('UPDATE reconciliation_cases SET state=?,review_date=?,evidence=?,version=version+1,updated_at=? WHERE case_key=?').bind(p.state,review,evidence,now,p.key),
  db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),p.key,c.version+1,JSON.stringify({previousState:c.state,state:p.state,reviewDate:review,evidence,ownerId:a.id}),a.id,now)]);
 return {ok:true};
}
export async function assignCases(db,a,p,{drafts=new Map(),guards:sourceGuards=[]}={}){
 await assertWritable(db);
 const actor=await db.prepare('SELECT * FROM users WHERE id=?').bind(a.id).first();
 if(!actor?.active||actor.role!==a.role||!['管理员','财务'].includes(a.role)||await financeMode(db,a)==='scoped')fail('仅总部财务或管理员可分配差异',403);
 const state=p.state||'working';if(!['working','waiting_source','recheck'].includes(state))fail('不能手工关闭差异');
 if(!Array.isArray(p.items)||!p.items.length||p.items.length>100||p.items.some(i=>!i||typeof i.key!=='string')||new Set(p.items.map(i=>i.key)).size!==p.items.length)fail('每次选择1至100条不同差异');
 const clock=await db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").first();
 const owner=await db.prepare('SELECT * FROM users WHERE id=?').bind(p.ownerId).first(),review=date(p.reviewDate),evidence=text(p.evidence,'处理依据与下一步',1000);
 if(review<today())fail('复查日期不能早于今天');
 const workspaces=new Map();
 const cases=await Promise.all(p.items.map(i=>drafts.get(i.key)||db.prepare("SELECT * FROM reconciliation_cases WHERE case_key=? AND kind<>'supply'").bind(i.key).first()));
 for(let i=0;i<cases.length;i++){const c=cases[i];if(!c||c.state==='resolved'||c.version!==Number(p.items[i].version))fail('所选差异已更新，本次未分配，请刷新',409);if(!await eligibleCaseOwner(db,owner,c,workspaces))fail('负责人岗位或工作区不覆盖全部所选差异');}
 const now=new Date().toISOString();
 const treasuryGuard=owner.role==='海运'&&cases.some(c=>c.kind==='treasury')?[guardStatement(db,a,'reconciliation.treasury.grant',"EXISTS(SELECT 1 FROM execution_grants WHERE user_id=? AND capability='withdrawals')",[owner.id])]:[];
 const guards=[...sourceGuards,...treasuryGuard,...transportOwnerGuard(db,a,owner,cases),guardStatement(db,a,'reconciliation.assign',"EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND (SELECT version FROM operator_workspace_clock WHERE id='global')=? AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters') AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters')",[a.id,a.role,owner.id,owner.role,clock.version,a.role,a.id,owner.role,owner.id]),...cases.filter(c=>c.version).map(c=>guardStatement(db,a,'reconciliation.assign.item',"EXISTS(SELECT 1 FROM reconciliation_cases WHERE case_key=? AND version=? AND state<>'resolved')",[c.case_key,c.version]))];
 await atomicBatch(db,[...guards,...cases.flatMap(c=>[
  !c.version?db.prepare('INSERT INTO reconciliation_cases(case_key,kind,scope_json,source_version,issue,owner_id,review_date,evidence,state,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)').bind(c.case_key,c.kind,c.scope_json,c.source_version,c.issue,owner.id,review,evidence,state,now,now):
  db.prepare('UPDATE reconciliation_cases SET owner_id=?,review_date=?,evidence=?,state=?,version=version+1,updated_at=? WHERE case_key=?').bind(owner.id,review,evidence,state,now,c.case_key),
  db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),c.case_key,c.version+1,JSON.stringify({previousState:c.state,state,ownerId:owner.id,reviewDate:review,evidence,...(!c.version?{sourceRecheck:true,issue:c.issue,sourceVersion:c.source_version}:{})}),a.id,now)])]);
 return {ok:true,count:cases.length};
}
