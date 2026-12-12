import {readSupplyTimeline} from './supply-timeline.mjs';
import {financeRows as rows,financeClock,financeGuardSql} from './finance-periods.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {date,fail,text} from './cost-profit-model.mjs';
export async function supplyFollowups(db,a,result){
 const cases=await rows(db,"SELECT c.case_key,c.owner_id,u.name owner,c.review_date,c.version,c.updated_at FROM reconciliation_cases c LEFT JOIN users u ON u.id=c.owner_id WHERE c.kind='supply'");
 const editable=['管理员','供应链'].includes(a.role);
 const keys=new Set(result.rows.flatMap(r=>[...r.stages,...r.splits].map(s=>'supply:'+s.key)));
 const history=(await rows(db,"SELECT e.case_key,e.created_at,e.data_json,u.name actor,o.name owner FROM reconciliation_events e JOIN reconciliation_cases c ON c.case_key=e.case_key LEFT JOIN users u ON u.id=e.actor_id LEFT JOIN users o ON o.id=json_extract(e.data_json,'$.ownerId') WHERE c.kind='supply' ORDER BY e.created_at,e.version")).filter(e=>keys.has(e.case_key));
 const changes=key=>history.filter(e=>e.case_key===key).map(e=>{const d=JSON.parse(e.data_json);return {at:e.created_at,actor:e.actor,owner:e.owner,reviewDate:d.reviewDate,previousDate:d.previousDate,...(editable?{evidence:d.evidence}:{})};});
 for(const r of result.rows)for(const s of [...r.stages,...r.splits]){const c=cases.find(c=>c.case_key==='supply:'+s.key);if(c){s.followup={owner:c.owner,ownerId:editable?c.owner_id:undefined,reviewDate:c.review_date,version:c.version,updatedAt:c.updated_at,completed:['done','skipped','historical'].includes(s.state),history:changes(c.case_key)};if(r.current===s.id&&!s.followup.completed)r.owner=c.owner;}}
 return {...result,followupEditable:editable,followupUsers:editable?await rows(db,"SELECT id,name,role FROM users WHERE active=1 AND role IN ('管理员','供应链','工厂','海运') ORDER BY name"):[]};
}
export async function saveSupplyFollowup(db,a,p){
 await assertWritable(db);const live=await db.prepare('SELECT role,active FROM users WHERE id=?').bind(a.id).first();
 if(!live?.active||live.role!==a.role||!['管理员','供应链'].includes(a.role))fail('仅管理员、供应链可安排环节跟进',403);
 const fv=await financeClock(db),r=await readSupplyTimeline(db,a,{month:p.month});
 const stage=r.rows.flatMap(r=>[...r.stages,...r.splits]).find(s=>s.key===p.stageKey);
 if(!stage||!['active','attention'].includes(stage.state))fail('环节状态已变化，仅可安排进行中的事项',409);
 const key='supply:'+stage.key,old=await db.prepare('SELECT * FROM reconciliation_cases WHERE case_key=?').bind(key).first();
 if(Number(p.version)!==(old?.version||0))fail('安排已更新，请刷新',409);
 const owner=await db.prepare("SELECT id FROM users WHERE id=? AND active=1 AND role IN ('管理员','供应链','工厂','海运')").bind(p.ownerId).first();if(!owner)fail('请选择有效跟进负责人');
 const review=date(p.reviewDate),evidence=text(p.evidence,'承诺、调整依据及下一步',1000),now=new Date().toISOString(),v=(old?.version||0)+1;
 const fg=financeGuardSql(fv);
 const statements=[guardStatement(db,a,'supply.followup',fg.sql+" AND COALESCE((SELECT version FROM reconciliation_cases WHERE case_key=?),0)=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)",[...fg.args,key,v-1,a.id,a.role])];
 if(old)statements.push(db.prepare("UPDATE reconciliation_cases SET owner_id=?,review_date=?,evidence=?,version=?,state='working',updated_at=? WHERE case_key=?").bind(owner.id,review,evidence,v,now,key));
 else statements.push(db.prepare("INSERT INTO reconciliation_cases VALUES(?,'supply',?,? ,?,'working',?,?,?,?,?,?)").bind(key,JSON.stringify({month:p.month,stage:stage.key}),JSON.stringify([stage.state,stage.start,stage.end]),stage.label,owner.id,review,evidence,v,now,now));
 statements.push(db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),key,v,JSON.stringify({ownerId:owner.id,reviewDate:review,evidence,previousOwner:old?.owner_id||null,previousDate:old?.review_date||null}),a.id,now));
 await atomicBatch(db,statements);return {ok:true};
}
