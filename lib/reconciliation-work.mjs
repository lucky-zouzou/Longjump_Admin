import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {financeMode} from './finance-scope.mjs';
import {operatorWorkspaces} from './operator-workspace.mjs';
import {date,fail,text} from './cost-profit-model.mjs';
const rows=async(db,sql,args=[])=>(await db.prepare(sql).bind(...args).all()).results||[];
export const reconciliationToday=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const today=reconciliationToday;
import {caseLabels} from './reconciliation-labels.mjs';
export {caseLabels};
export async function eligibleCaseOwner(db,user,c){
 if(!user?.active)return false;
 if(user.role==='管理员')return true;
 if(user.role==='财务')return await financeMode(db,user)==='headquarters';
 if(user.role==='供应链')return ['stock','warehouse','transport','historical-stock','historical-transport'].includes(c.kind);
 if(user.role==='海运'){
  if(c.kind==='treasury')return JSON.parse(c.scope_json).handler==='execution'&&!!await db.prepare("SELECT 1 FROM execution_grants WHERE user_id=? AND capability='withdrawals'").bind(user.id).first();
  return ['warehouse','transport','historical-transport'].includes(c.kind);
 }
 if(user.role==='运营'&&c.kind==='daily'){
  const scope=JSON.parse(c.scope_json),workspaces=await operatorWorkspaces(db,user);
  return workspaces.workspaces.some(w=>w.site===scope.site&&w.channel===scope.channel);
 }
 return false;
}
// Keep the prior assignee in the audit trail, but never count a revoked grant as coverage.
export async function caseCoverage(db,cases){
 const people=await rows(db,"SELECT id,name,role,active FROM users WHERE active=1 AND role IN ('管理员','财务','供应链','运营','海运') ORDER BY role,name");
 const users=[],byId=new Map(),cache=new Map(),invalid=new Set();
 for(const u of people)if(u.role!=='财务'||await financeMode(db,u)==='headquarters'){
  users.push({id:u.id,name:u.name,role:u.role});byId.set(u.id,u);
 }
 for(const c of cases)if(c.owner_id){
  const s=JSON.parse(c.scope_json),k=JSON.stringify([c.owner_id,c.kind,s.handler,s.site,s.channel]);
  if(!cache.has(k))cache.set(k,await eligibleCaseOwner(db,byId.get(c.owner_id),c));
  if(!cache.get(k))invalid.add(c.case_key);
 }
 return {users,invalid};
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
  const assigned=await rows(db,`SELECT owner_id,scope_json,kind,case_key FROM reconciliation_cases WHERE owner_id IS NOT NULL AND ${outstanding}`);
  const {invalid}=await caseCoverage(db,assigned);
  if(invalid.size)out.push({tab:'closure-center',entity:'handoff',title:'差异待转派',detail:invalid.size+' 项原负责人已停用或权限变更',level:'red',reminderOwnerId:a.id});
 }
 for(const c of cases)if(await eligibleCaseOwner(db,user,c)){
  if(c.state==='resolved'){
   const scope=JSON.parse(c.scope_json);
   out.push({tab:'inventory',entity:scope.sku,reconciliationKey:c.case_key,title:'库存差异再次出现',detail:scope.sku+' · 请核对库存并由闭环工作台复查',level:'red',reminderOwnerId:a.id});
   continue;
  }
  out.push({tab:'overview',entity:c.case_key,reconciliationKey:c.case_key,title:caseLabels[c.kind]||'差异复查',detail:c.issue+' · '+(c.review_date?c.review_date+' 复查':'待补复查日期'),level:!c.review_date||c.review_date<=today()?'red':'amber',reminderOwnerId:a.id});
 }
 return out;
}
export async function readAssignedCase(db,a,key){
 const c=await db.prepare("SELECT * FROM reconciliation_cases WHERE case_key=? AND kind<>'supply' AND owner_id=?").bind(key,a.id).first();
 const user=await db.prepare('SELECT * FROM users WHERE id=?').bind(a.id).first();
 if(!c||user?.role!==a.role||!await eligibleCaseOwner(db,user,c))fail('此任务不在本人授权范围',403);
 const recurring=c.state==='resolved'&&await db.prepare(`SELECT 1 FROM reconciliation_cases WHERE case_key=? AND ${outstanding}`).bind(key).first();
 return {key:c.case_key,kind:c.kind,recurring:!!recurring,issue:recurring?'库存差异再次出现，请核对来源后联系闭环工作台复查':c.issue,state:c.state,version:c.version,reviewDate:c.review_date,evidence:c.evidence,scope:JSON.parse(c.scope_json),events:(await rows(db,'SELECT data_json,created_at FROM reconciliation_events WHERE case_key=? ORDER BY version DESC LIMIT 20',[key])).map(e=>({at:e.created_at,detail:JSON.parse(e.data_json)}))};
}
export async function updateAssignedCase(db,a,p){
 await assertWritable(db);const clock=await db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").first(),c=await readAssignedCase(db,a,p.key);
 if(c.state==='resolved'||c.version!==Number(p.version))fail('任务已更新，请刷新',409);
 if(!['working','waiting_source','recheck'].includes(p.state))fail('请提交处理依据，完成状态由源数据复核决定');
 const evidence=text(p.evidence,'处理依据与下一步',1000),review=date(p.reviewDate);if(review<today())fail('复查日期不能早于今天');
 const now=new Date().toISOString();
 await atomicBatch(db,[guardStatement(db,a,'reconciliation.followup',"EXISTS(SELECT 1 FROM reconciliation_cases WHERE case_key=? AND version=? AND owner_id=? AND state<>'resolved') AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?) AND (SELECT version FROM operator_workspace_clock WHERE id='global')=? AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters') AND (?<>'海运' OR ?<>'treasury' OR EXISTS(SELECT 1 FROM execution_grants WHERE user_id=? AND capability='withdrawals'))",[p.key,c.version,a.id,a.id,a.role,clock.version,a.role,a.id,a.role,c.kind,a.id]),
  db.prepare('UPDATE reconciliation_cases SET state=?,review_date=?,evidence=?,version=version+1,updated_at=? WHERE case_key=?').bind(p.state,review,evidence,now,p.key),
  db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),p.key,c.version+1,JSON.stringify({previousState:c.state,state:p.state,reviewDate:review,evidence,ownerId:a.id}),a.id,now)]);
 return {ok:true};
}
export async function assignCases(db,a,p){
 await assertWritable(db);
 const actor=await db.prepare('SELECT * FROM users WHERE id=?').bind(a.id).first();
 if(!actor?.active||actor.role!==a.role||!['管理员','财务'].includes(a.role)||await financeMode(db,a)==='scoped')fail('仅总部财务或管理员可分配差异',403);
 const state=p.state||'working';if(!['working','waiting_source','recheck'].includes(state))fail('不能手工关闭差异');
 if(!Array.isArray(p.items)||!p.items.length||p.items.length>100||p.items.some(i=>!i||typeof i.key!=='string')||new Set(p.items.map(i=>i.key)).size!==p.items.length)fail('每次选择1至100条不同差异');
 const clock=await db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").first();
 const owner=await db.prepare('SELECT * FROM users WHERE id=?').bind(p.ownerId).first(),review=date(p.reviewDate),evidence=text(p.evidence,'处理依据与下一步',1000);
 if(review<today())fail('复查日期不能早于今天');
 const cases=await Promise.all(p.items.map(i=>db.prepare("SELECT * FROM reconciliation_cases WHERE case_key=? AND kind<>'supply'").bind(i.key).first()));
 for(let i=0;i<cases.length;i++){const c=cases[i];if(!c||c.state==='resolved'||c.version!==Number(p.items[i].version))fail('所选差异已更新，本次未分配，请刷新',409);if(!await eligibleCaseOwner(db,owner,c))fail('负责人岗位或工作区不覆盖全部所选差异');}
 const now=new Date().toISOString();
 const treasuryGuard=owner.role==='海运'&&cases.some(c=>c.kind==='treasury')?[guardStatement(db,a,'reconciliation.treasury.grant',"EXISTS(SELECT 1 FROM execution_grants WHERE user_id=? AND capability='withdrawals')",[owner.id])]:[];
 const guards=[...treasuryGuard,guardStatement(db,a,'reconciliation.assign',"EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND (SELECT version FROM operator_workspace_clock WHERE id='global')=? AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters') AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters')",[a.id,a.role,owner.id,owner.role,clock.version,a.role,a.id,owner.role,owner.id]),...cases.map(c=>guardStatement(db,a,'reconciliation.assign.item',"EXISTS(SELECT 1 FROM reconciliation_cases WHERE case_key=? AND version=? AND state<>'resolved')",[c.case_key,c.version]))];
 await atomicBatch(db,[...guards,...cases.flatMap(c=>[
  db.prepare('UPDATE reconciliation_cases SET owner_id=?,review_date=?,evidence=?,state=?,version=version+1,updated_at=? WHERE case_key=?').bind(owner.id,review,evidence,state,now,c.case_key),
  db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),c.case_key,c.version+1,JSON.stringify({previousState:c.state,state,ownerId:owner.id,reviewDate:review,evidence}),a.id,now)])]);
 return {ok:true,count:cases.length};
}
