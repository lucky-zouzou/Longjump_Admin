import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {financeMode} from './finance-scope.mjs';
import {financeClock,financeGuardSql,assertFinanceOpen} from './finance-periods.mjs';
const rows=async(db,q,args=[])=>{const r=await db.prepare(q).bind(...args).all();if(r.success!==true)throw Error('申诉来源读取失败');return r.results||[];};
const one=(db,q,args=[])=>db.prepare(q).bind(...args).first();
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const text=(v,name,max=1000)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)fail('请填写'+name);return v.trim();};
const money=v=>{if(!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(String(v??'')))fail('请填写有效金额，最多两位小数');return Math.round(Number(v)*100);};
const day=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const date=v=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(v||'')||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||v>day())fail('业务日期无效');return v;};
const parse=r=>({...r,data:JSON.parse(r.data_json)});
const recoveryDateFloor=(c,f)=>[c.business_date,f?.business_date].filter(Boolean).sort().at(-1);
async function access(db,a){const u=await one(db,'SELECT * FROM users WHERE id=?',[a?.id]);if(!u?.active||u.role!==a.role||!['管理员','财务'].includes(a.role)||await financeMode(db,u)==='scoped')fail('仅管理员和总部财务可核对申诉返款',403);return u;}
async function fact(db,id){const f=await one(db,"SELECT * FROM erp_latest_facts WHERE kind='return' AND id=?",[id]);if(!f)fail('原退款来源已更新，请重新选择最新版本',409);const d=JSON.parse(f.payload_json);if(!f.shop_id||!f.order_id||d.identityIssue||d.isDeleted||!['CNY','IDR','MYR','THB','VND','PHP','USD'].includes(d.currency)||!Number.isFinite(d.orderRefundAmount)||d.orderRefundAmount<=0)fail('原退款店铺、订单、币种或实际退款金额尚未核实');return {...f,data:d,refundMinor:Math.round(d.orderRefundAmount*100)};}
async function documents(db){const all=(await rows(db,"SELECT d.* FROM finance_documents d WHERE kind='platform_receipt' AND status='active' AND revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key)")).map(parse);return all.filter(d=>d.data.effect!==-1&&!d.data.reversalOf&&!all.some(x=>x.data.reversalOf===d.id));}
export async function platformAppealSnapshot(db){
 const [cases,links,docs,facts,after,events]=await Promise.all([rows(db,'SELECT * FROM platform_appeals ORDER BY updated_at DESC'),rows(db,'SELECT * FROM platform_appeal_recoveries ORDER BY created_at'),documents(db),rows(db,"SELECT id,source_key,revision,business_date FROM erp_latest_facts WHERE kind='return'"),rows(db,"SELECT id,version FROM after_sales"),rows(db,"SELECT appeal_id,data_json FROM platform_appeal_events WHERE action IN('create','amend') ORDER BY version DESC")]);
 return cases.map(c=>{const sourceStale=!facts.some(f=>f.id===c.fact_id),basis=events.find(e=>e.appeal_id===c.id),responsibilityStale=!!c.after_sale_id&&after.find(r=>r.id===c.after_sale_id)?.version!==JSON.parse(basis?.data_json||'{}').afterSaleVersion,rs=links.filter(r=>r.appeal_id===c.id).map(r=>({...r,stale:!docs.some(d=>d.id===r.document_id&&d.business_date>=recoveryDateFloor(c,facts.find(f=>f.id===c.fact_id))&&d.business_date<=r.business_date)})),valid=rs.filter(r=>!r.voided&&!r.stale),receivedMinor=valid.reduce((n,r)=>n+r.amount_minor,0),reviewed=!!c.reviewer_id&&!sourceStale&&!responsibilityStale;return {...c,sourceStale,responsibilityStale,reviewed,recoveries:rs,receivedMinor,pendingMinor:reviewed&&c.outcome==='won'?Math.max(0,c.awarded_minor-receivedMinor):null,status:sourceStale?'source_changed':responsibilityStale?'responsibility_changed':rs.some(r=>!r.voided&&r.stale)?'receipt_changed':!reviewed?'review_pending':c.outcome==='pending'?'decision_pending':c.outcome==='lost'?'lost':receivedMinor<c.awarded_minor?'recovery_pending':'recovered'};});
}
export async function readPlatformAppeals(db,identity,p={}){
 const actor=await access(db,identity),clock=await financeClock(db),cases=await platformAppealSnapshot(db);
 const sources=(await rows(db,"SELECT f.*,s.name shop_name FROM erp_latest_facts f LEFT JOIN qianyi_shops s ON s.id=f.shop_id WHERE f.kind='return' AND (f.order_id LIKE ? OR f.source_key LIKE ?) ORDER BY f.business_date DESC LIMIT 500",['%'+String(p.search||'').slice(0,100)+'%','%'+String(p.search||'').slice(0,100)+'%'])).map(f=>({...f,data:JSON.parse(f.payload_json)}));
 const docs=await documents(db),links=await rows(db,'SELECT * FROM platform_appeal_recoveries WHERE voided=0');
 const receipts=docs.map(d=>({...d,availableMinor:Math.max(0,d.amount_minor-links.filter(r=>r.document_key===d.business_key).reduce((n,r)=>n+r.amount_minor,0))}));
 if(await financeClock(db)!==clock)fail('来源已变化，请刷新',409);
 return {actor:{id:actor.id,role:actor.role},cases,sources,receipts,afterSales:await rows(db,"SELECT id,case_no,site,channel,sku,status FROM after_sales WHERE status NOT IN('draft','void') ORDER BY created_at DESC LIMIT 300"),events:(await rows(db,'SELECT * FROM platform_appeal_events ORDER BY created_at DESC LIMIT 300')).map(parse)};
}
export async function mutatePlatformAppeals(db,identity,p){
 const a=await access(db,identity);await assertWritable(db);
 const clock=await financeClock(db),fg=financeGuardSql(clock),at=new Date().toISOString(),businessDate=date(p.businessDate),evidence=text(p.evidence,'原单凭据与处理依据');await assertFinanceOpen(db,businessDate);
 const statements=[],guards=[],id=p.action==='create'?crypto.randomUUID():text(p.id,'申诉单',100);
 let c=p.action==='create'?null:await one(db,'SELECT * FROM platform_appeals WHERE id=?',[id]),version=c?.version||0,detail={evidence};
 if(p.action!=='create'&&(!c||Number(p.version)!==version))fail('申诉单已更新，请刷新',409);
 if(c&&['review','recover'].includes(p.action)&&(await platformAppealSnapshot(db)).find(r=>r.id===id)?.responsibilityStale)fail('原责任单已变化，请先更新关联依据',409);
 if(c&&['review','recover'].includes(p.action)&&businessDate<c.business_date)fail('处理日期不能早于平台结果日期');
 if(c)guards.push(guardStatement(db,a,'appeal.version','EXISTS(SELECT 1 FROM platform_appeals WHERE id=? AND version=?)',[id,version]));
 if(['create','amend'].includes(p.action)){
  const f=await fact(db,p.factId);if(f.business_date&&f.business_date>businessDate)fail('申诉日期不能早于原退款');if(c&&f.source_key!==c.source_key)fail('修订须保留同一退款来源');
  if(c&&await one(db,'SELECT id FROM platform_appeal_recoveries WHERE appeal_id=? AND voided=0 LIMIT 1',[id]))fail('先撤销原返款关联，再记录平台改判或来源修订',409);
  const outcome=p.outcome||'pending',award=money(p.awardedAmount||'0');if(!['pending','won','lost'].includes(outcome)||outcome==='won'&&(award<=0||award>f.refundMinor)||outcome!=='won'&&award!==0)fail('返款结果与金额不一致，金额不能超过原实际退款');
  const after=p.afterSaleId?await one(db,"SELECT * FROM after_sales WHERE id=? AND status NOT IN('draft','void')",[p.afterSaleId]):null;
  if(p.afterSaleId&&(!after||after.site!==f.site||after.channel!==f.channel||JSON.parse(after.data_json).orderNo!==f.order_id||p.responsibilityConfirmed!==true))fail('关联责任单须与原退款订单、站点、渠道一致，并确认关联依据');
  const ref=text(p.reference,'平台申诉编号',160);guards.push(guardStatement(db,a,'appeal.source','EXISTS(SELECT 1 FROM erp_latest_facts WHERE id=?)',[f.id]));
  detail={...detail,factId:f.id,sourceKey:f.source_key,sourceRevision:f.revision,orderId:f.order_id,afterSaleId:after?.id||null,afterSaleVersion:after?.version||null,outcome,awardedMinor:award,reference:ref};
  if(after)guards.push(guardStatement(db,a,'appeal.responsibility','EXISTS(SELECT 1 FROM after_sales WHERE id=? AND version=?)',[after.id,after.version]));
  if(!c)statements.push(db.prepare('INSERT INTO platform_appeals(id,source_key,fact_id,reference,shop_id,currency,after_sale_id,business_date,outcome,awarded_minor,evidence,actor_id,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)').bind(id,f.source_key,f.id,ref,f.shop_id,f.data.currency,after?.id||null,businessDate,outcome,award,evidence,a.id,at,at));
  else statements.push(db.prepare('UPDATE platform_appeals SET fact_id=?,shop_id=?,currency=?,reference=?,after_sale_id=?,business_date=?,outcome=?,awarded_minor=?,evidence=?,actor_id=?,reviewer_id=NULL,reviewed_version=NULL,version=version+1,updated_at=? WHERE id=?').bind(f.id,f.shop_id,f.data.currency,ref,after?.id||null,businessDate,outcome,award,evidence,a.id,at,id));
 }else if(p.action==='review'){
  if(a.role!=='财务'||c.actor_id===a.id)fail('申诉结果须由另一位总部财务核对',403);await fact(db,c.fact_id);if(p.confirmed!==true)fail('请确认已核对平台结果、原退款与责任关联');
  statements.push(db.prepare('UPDATE platform_appeals SET reviewer_id=?,reviewed_version=?,version=version+1,updated_at=? WHERE id=?').bind(a.id,version+1,at,id));detail={...detail,reviewedVersion:version+1};
 }else if(p.action==='recover'){
  if(a.role!=='财务'||a.id===c.actor_id)fail('返款关联由独立总部财务处理',403);if(!c.reviewer_id||c.outcome!=='won')fail('先核定平台申诉成功结果');const f=await fact(db,c.fact_id);
  const d=(await documents(db)).find(d=>d.id===p.documentId);if(!d||d.data.shopId!==c.shop_id||d.currency!==c.currency||d.business_date>businessDate||d.business_date<recoveryDateFloor(c,f))fail('请选择同店铺、同币种，且到账日期不早于原退款和平台结果、不晚于本次处理日期的有效到账单');
  const n=money(p.amount);if(n<=0||p.confirmed!==true)fail('请核对到账单中属于本次申诉的金额');
  const live=await rows(db,'SELECT * FROM platform_appeal_recoveries WHERE voided=0');
  if(live.filter(r=>r.appeal_id===id).reduce((s,r)=>s+r.amount_minor,0)+n>c.awarded_minor||live.filter(r=>r.document_key===d.business_key).reduce((s,r)=>s+r.amount_minor,0)+n>d.amount_minor)fail('金额超过申诉核定返款或原到账单可关联余额',409);
  const rid=crypto.randomUUID(),sourceRef=text(p.sourceRef,'到账凭据中的唯一分项编号',200);
  statements.push(db.prepare('INSERT INTO platform_appeal_recoveries(id,appeal_id,document_id,document_key,amount_minor,source_ref,evidence,business_date,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(rid,id,d.id,d.business_key,n,sourceRef,evidence,businessDate,a.id,at),db.prepare('UPDATE platform_appeals SET version=version+1,updated_at=? WHERE id=?').bind(at,id));detail={...detail,recoveryId:rid,documentId:d.id,documentRevision:d.revision,amountMinor:n,sourceRef};
 }else if(p.action==='reverseRecovery'){
  if(a.role!=='财务')fail('仅总部财务可撤销返款关联',403);const r=await one(db,'SELECT * FROM platform_appeal_recoveries WHERE id=? AND appeal_id=? AND voided=0',[p.recoveryId,id]);if(!r)fail('关联已撤销或不存在',409);
  statements.push(db.prepare('UPDATE platform_appeal_recoveries SET voided=1 WHERE id=?').bind(r.id),db.prepare('UPDATE platform_appeals SET version=version+1,updated_at=? WHERE id=?').bind(at,id));detail={...detail,recoveryId:r.id,documentId:r.document_id,amountMinor:r.amount_minor};
 }else fail('不支持的申诉动作');
 statements.push(db.prepare('INSERT INTO platform_appeal_events VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,version+1,p.action,businessDate,JSON.stringify(detail),a.id,at));
 await atomicBatch(db,[guardStatement(db,a,'appeal.finance',fg.sql+" AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters')",[...fg.args,a.id,a.role,a.role,a.id]),...guards,...statements]);return {ok:true,id};
}
