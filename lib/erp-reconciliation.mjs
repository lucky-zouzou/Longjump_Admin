import {personalSalesScope,attributedSales} from './sales-shop-scope.mjs';
import {salesMoneySql} from './sales-money-quality.mjs';
import {resolveSourceCases} from './erp-finance-bridge.mjs';
import {financeAccess} from './finance-ledger.mjs';
import {financeRows as rows,financeClock,financeGuardSql} from './finance-periods.mjs';
import {atomicBatch,guardStatement,assertWritable} from './atomic.mjs';
import {date,fail,text} from './cost-profit-model.mjs';
import {saveBusinessDirectory,syncDirectoryAssignments} from './business-directory.mjs';
import {erpShopSales} from './erp-sales-source.mjs';
import {assignCases} from './reconciliation-work.mjs';
const linked=`EXISTS(SELECT 1 FROM erp_finance_links l JOIN finance_documents d ON d.id=l.document_id WHERE l.fact_id=f.id AND d.status='active' AND d.revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key))`;
const directoryReview=v=>v?JSON.parse(v.payload_json).map(s=>({...s,operating:s.reviewStatus==='pending'?null:s.operating})):[];
export async function readErpReconciliation(db,a,p={}){
 const from=date(p.from||new Date().toISOString().slice(0,7)+'-01'),to=date(p.to||new Date().toISOString().slice(0,10));
 if(to<from||Date.parse(to)-Date.parse(from)>366*86400000)fail('请选择一年内的日期范围');
 if(p.view==='sales'){
  const live=await db.prepare('SELECT role,active FROM users WHERE id=?').bind(a.id).first();
  if(!live?.active||live.role!==a.role||!['管理员','财务','运营','运营主管'].includes(a.role))fail('无权查看店铺销售来源',403);
  if(a.role==='财务')await financeAccess(db,a);
  const access=await personalSalesScope(db,a,{from,to});
  const selected=access&&new Set(access.shops.map(s=>s.id));
  const shops=await rows(db,'SELECT id,name,site,channel FROM qianyi_shops');
  const allowed=s=>a.role!=='运营'||s.site===a.site&&s.channel===a.channel&&(!access||selected.has(s.id));
  const observed=await erpShopSales(db,from,to),groups=[];
  // Keep the stricter ERP completeness check. Intersect its source IDs with
  // exactly the rows available on the dashboard, including recovered amounts.
  const permitted=access&&new Map((await rows(db,`SELECT r.id,r.qty,r.currency,${salesMoneySql('r',true).amount} amount
   FROM ${attributedSales(true)} r WHERE r.business_date BETWEEN ? AND ?`,[access.rows,from,to])).map(l=>[l.id,l]));
  const dates=access&&new Set(access.allowed.map(([date,id])=>date+'|'+id));
  for(const s of shops.filter(allowed)){
   const days=observed.filter(x=>x.shopId===s.id&&(!dates||dates.has(x.date+'|'+s.id))),currencies=new Map();
   for(const d of days)for(const line of d.lines){const l=permitted?permitted.get(line.id):line;if(!l)continue;const c=l.currency||'UNKNOWN',v=currencies.get(c)||{currency:c,qty:0,amount:0,missing:0};v.qty+=l.qty;if(l.amount==null)v.missing++;else v.amount+=l.amount;currencies.set(c,v);}
   groups.push({...s,acceptedDays:days.length,amounts:[...currencies.values()]});
  }
  return {from,to,shops:groups,method:access?'仅限当前授权店铺中按发货日归属本人的已核对订单。交接前其他人员的订单、未核定及已冲销的记录不计入。':'仅汇总已经核对且关联日报的店铺明细；未关联历史日报留待核对，不推算店铺业绩。'};
 }
 await financeAccess(db,a);
 const version=await financeClock(db);
 if(p.view==='directory'){
  if(a.role!=='管理员')fail('店铺目录仅管理员可核定',403);
  const versions=await rows(db,'SELECT * FROM business_directory_versions ORDER BY revision DESC LIMIT 20'),last=versions[0],current=await db.prepare('SELECT * FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1').bind(new Date(Date.now()+8*3600000).toISOString().slice(0,10)).first();
  return {version:last?.revision||0,currentVersion:current?.revision||0,currentEffectiveDate:current?.effective_date||'',current:directoryReview(current),shops:await rows(db,`SELECT s.*,a.user_id ownerId,u.name loginOwner,u.email loginEmail FROM qianyi_shops s LEFT JOIN operator_shop_assignments a ON a.shop_id=s.id LEFT JOIN users u ON u.id=a.user_id ORDER BY s.site,s.channel,s.name`),approved:directoryReview(last),users:await rows(db,"SELECT id,name,site,channel FROM users WHERE active=1 AND role='运营' ORDER BY name,id"),versions:versions.map(v=>({id:v.id,revision:v.revision,effective_date:v.effective_date,evidence:v.evidence,actor_id:v.actor_id,created_at:v.created_at}))};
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
 if(p.action==='directoryAccess')return syncDirectoryAssignments(db,a,p);
 if(p.action==='classify')return classifySource(db,a,p);
 if(p.action==='casesAssign')return assignCases(db,a,p);
 if(p.action!=='case')fail('不支持的核对动作');
 return assignCases(db,a,{...p,items:[{key:p.caseKey,version:p.version}]});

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
