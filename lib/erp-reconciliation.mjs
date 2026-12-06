import {resolveSourceCases} from './erp-finance-bridge.mjs';
import {financeAccess} from './finance-ledger.mjs';
import {financeRows as rows,financeClock,financeGuardSql} from './finance-periods.mjs';
import {atomicBatch,guardStatement,assertWritable} from './atomic.mjs';
import {date,fail,text} from './cost-profit-model.mjs';
import {saveBusinessDirectory} from './business-directory.mjs';
import {erpShopSales} from './erp-sales-source.mjs';
const linked=`EXISTS(SELECT 1 FROM erp_finance_links l JOIN finance_documents d ON d.id=l.document_id WHERE l.fact_id=f.id AND d.status='active' AND d.revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key))`;
export async function readErpReconciliation(db,a,p={}){
 const from=date(p.from||new Date().toISOString().slice(0,7)+'-01'),to=date(p.to||new Date().toISOString().slice(0,10));
 if(to<from||Date.parse(to)-Date.parse(from)>366*86400000)fail('请选择一年内的日期范围');
 if(p.view==='sales'){
  const live=await db.prepare('SELECT role,active FROM users WHERE id=?').bind(a.id).first();
  if(!live?.active||live.role!==a.role||!['管理员','财务','运营','运营主管'].includes(a.role))fail('无权查看店铺销售来源',403);
  if(a.role==='财务')await financeAccess(db,a);
  const owners=await rows(db,'SELECT shop_id FROM operator_shop_assignments WHERE user_id=?',[a.id]);
  const shops=await rows(db,'SELECT id,name,site,channel FROM qianyi_shops');
  const allowed=s=>a.role!=='运营'||s.site===a.site&&s.channel===a.channel&&(!owners.length||owners.some(o=>o.shop_id===s.id));
  const observed=await erpShopSales(db,from,to),groups=[];
  for(const s of shops.filter(allowed)){
   const days=observed.filter(x=>x.shopId===s.id),currencies=new Map();
   for(const d of days)for(const l of d.lines){const c=l.currency||'UNKNOWN',v=currencies.get(c)||{currency:c,qty:0,amount:0,missing:0};v.qty+=l.qty;if(l.amount==null)v.missing++;else v.amount+=l.amount;currencies.set(c,v);}
   groups.push({...s,acceptedDays:days.length,amounts:[...currencies.values()]});
  }
  return {from,to,shops:groups,method:'仅汇总已经核对且关联日报的店铺明细；未关联历史日报留待核对，不推算店铺业绩。'};
 }
 await financeAccess(db,a);
 const version=await financeClock(db);
 if(p.view==='directory'){
  if(a.role!=='管理员')fail('店铺目录仅管理员可核定',403);
  const versions=await rows(db,'SELECT * FROM business_directory_versions ORDER BY revision DESC LIMIT 20'),last=versions[0];
  return {version:last?.revision||0,shops:await rows(db,`SELECT s.*,a.user_id ownerId FROM qianyi_shops s LEFT JOIN operator_shop_assignments a ON a.shop_id=s.id ORDER BY s.site,s.channel,s.name`),approved:last?JSON.parse(last.payload_json):[],users:await rows(db,"SELECT id,name,site,channel FROM users WHERE active=1 AND role='运营' ORDER BY name,id"),versions:versions.map(v=>({id:v.id,revision:v.revision,effective_date:v.effective_date,evidence:v.evidence,actor_id:v.actor_id,created_at:v.created_at}))};
 }
 if(p.view==='cases')return {cases:(await rows(db,"SELECT c.*,u.name owner FROM reconciliation_cases c LEFT JOIN users u ON u.id=c.owner_id WHERE c.kind<>'supply' ORDER BY c.state='resolved',c.review_date,c.updated_at DESC LIMIT 500")).map(({scope_json,...r})=>({...r,scope:JSON.parse(scope_json)})),users:await rows(db,"SELECT id,name,role FROM users WHERE active=1 ORDER BY name"),version};
 const kind=['return','settlement'].includes(p.kind)?p.kind:'settlement',page=Math.max(1,Math.min(10000,Number(p.page)||1)),limit=30;
 const args=[kind,from,to],where=["f.kind=?","(f.business_date BETWEEN ? AND ? OR f.business_date='')"];
 if(p.shopId){where.push('f.shop_id=?');args.push(p.shopId);}
 if(p.state!=='all')where.push('NOT '+linked,"COALESCE((SELECT disposition FROM erp_source_decisions z WHERE z.fact_id=f.id ORDER BY revision DESC LIMIT 1),'reopen')<>'not_financial'");
 const predicate=where.join(' AND '),total=await db.prepare(`SELECT COUNT(*) count FROM erp_latest_facts f WHERE ${predicate}`).bind(...args).first();
 const facts=await rows(db,`SELECT f.*,s.name shopName,${linked} linked,(SELECT disposition FROM erp_source_decisions z WHERE z.fact_id=f.id ORDER BY revision DESC LIMIT 1) disposition FROM erp_latest_facts f LEFT JOIN qianyi_shops s ON s.id=f.shop_id WHERE ${predicate} ORDER BY f.business_date DESC,f.id LIMIT ? OFFSET ?`,[...args,limit,(page-1)*limit]);
 if(await financeClock(db)!==version)fail('来源正在变化，请刷新',409);
 return {version,page,limit,total:total.count,from,to,rows:facts.map(({payload_json,...r})=>({...r,data:JSON.parse(payload_json)})),shops:await rows(db,'SELECT id,name,site,channel FROM qianyi_shops ORDER BY site,channel,name')};
}
export async function mutateErpReconciliation(db,a,p){
 await financeAccess(db,a);await assertWritable(db);
 if(p.action==='directory')return saveBusinessDirectory(db,a,p);
 if(p.action==='classify')return classifySource(db,a,p);
 if(p.action!=='case')fail('不支持的核对动作');
 const old=await db.prepare("SELECT * FROM reconciliation_cases WHERE case_key=? AND kind<>'supply'").bind(p.caseKey).first();
 if(!old||old.state==='resolved'||old.version!==Number(p.version))fail('差异已变化或已解决，请刷新',409);
 if(!['working','waiting_source','recheck'].includes(p.state))fail('只能由源数据复核关闭差异，不能手工标记完成');
 const owner=await db.prepare('SELECT id FROM users WHERE id=? AND active=1').bind(p.ownerId).first();if(!owner)fail('请选择有效负责人');
 const review=date(p.reviewDate),evidence=text(p.evidence,'处理依据及下一步',1000),now=new Date().toISOString();
 const fv=await financeClock(db),fg=financeGuardSql(fv);
 await atomicBatch(db,[guardStatement(db,a,'reconciliation.case',fg.sql+" AND EXISTS(SELECT 1 FROM reconciliation_cases WHERE case_key=? AND version=?) AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)",[...fg.args,old.case_key,old.version,a.id,a.role]),
  db.prepare('UPDATE reconciliation_cases SET owner_id=?,review_date=?,evidence=?,state=?,version=version+1,updated_at=? WHERE case_key=?').bind(owner.id,review,evidence,p.state,now,old.case_key),
  db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),old.case_key,old.version+1,JSON.stringify({previousState:old.state,state:p.state,ownerId:owner.id,reviewDate:review,evidence}),a.id,now)]);
 return {ok:true};
}

async function classifySource(db,a,p){
 const version=await financeClock(db),f=await db.prepare(`SELECT f.*,${linked} linked FROM erp_latest_facts f WHERE id=? AND kind IN ('return','settlement')`).bind(p.factId).first();
 if(!f||f.linked)fail('来源已变化或已入账，请沿原财务单处理',409);
 const posted=await db.prepare("SELECT 1 yes FROM erp_finance_links l JOIN erp_facts old ON old.id=l.fact_id JOIN finance_documents d ON d.id=l.document_id WHERE old.kind=? AND old.source_key=? AND d.status='active' AND d.revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key) LIMIT 1").bind(f.kind,f.source_key).first();
 if(posted)fail('该来源旧版本已入账，请先沿原财务单修订或作废，不能直接排除',409);
 if(p.confirmed!==true||!['not_financial','reopen'].includes(p.disposition))fail('请核对原始状态后明确处理方式');
 if(p.disposition==='not_financial'&&!['cancelled_without_refund','non_transaction'].includes(p.category))fail('请选择无需入账的具体原因');
 const evidence=text(p.evidence,'原单状态及无需入账依据',1000),prior=await db.prepare('SELECT revision FROM erp_source_decisions WHERE fact_id=? ORDER BY revision DESC LIMIT 1').bind(f.id).first(),now=new Date().toISOString(),fg=financeGuardSql(version);
 const resolved=p.disposition==='not_financial'?await resolveSourceCases(db,a,f,evidence,now):[];
 await atomicBatch(db,[guardStatement(db,a,'erp.source.classify',fg.sql+' AND EXISTS(SELECT 1 FROM erp_latest_facts WHERE id=?)',[...fg.args,f.id]),db.prepare('INSERT INTO erp_source_decisions VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),f.id,(prior?.revision||0)+1,p.disposition,p.category||'reopen',evidence,a.id,now),...resolved]);
 return {ok:true};
}
