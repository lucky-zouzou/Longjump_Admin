import {financeRows as rows,financialRates,financeClock,financeGuardSql,assertFinanceOpen,latestClosedFinanceMonth} from './finance-periods.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {operatorWorkspaceActor,operatorShopDirectory,operatorShopGuard} from './operator-workspace.mjs';
import {salesShopScope} from './sales-shop-scope.mjs';
import {financeMode} from './finance-scope.mjs';
import {qianyiShopDirectory} from './qianyi-shops.mjs';
import {directoryContext,directoryAt} from './business-directory.mjs';
import {erpShopSales} from './erp-sales-source.mjs';
import {costContext} from './cost-source-context.mjs';
import {effectiveCost} from './effective-cost.mjs';
import {marketingSampleCostSummary} from './marketing-samples.mjs';
import {date,fail,text,allocate} from './cost-profit-model.mjs';
import {emptyValues,normalizeValues,sumKnown,aggregate,comparison,metrics,reportCsv,operatingGaps} from './operating-finance-model.mjs';
import {storeCostSources,storeCostSummary,readStoreCosts,mutateStoreCosts} from './store-cost-statements.mjs';
import {reviewedLandedEvidence,shopClosingBasis} from './shop-finance-bridge.mjs';
const reviewerSql="active=1 AND (role='管理员' OR (role='财务' AND COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=users.id),'headquarters')='headquarters'))";
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const endOf=m=>new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5)),0)).toISOString().slice(0,10);
const digest=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v)))),n=>n.toString(16).padStart(2,'0')).join('');
const group=(items,key)=>{const m=new Map();for(const r of items){const k=key(r);if(!m.has(k))m.set(k,[]);m.get(k).push(r);}return m;};
const parse=r=>({...r,data:JSON.parse(r.data_json)});
const days=(from,to)=>{const out=[];for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000)out.push(new Date(t).toISOString().slice(0,10));return out;};
const latest=rs=>rs.filter(r=>!rs.some(x=>x.kind===r.kind&&x.business_key===r.business_key&&x.revision>r.revision));
function period(p){const month=String(p.month||today().slice(0,7));if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month>today().slice(0,7)||month<'2020-01')fail('请选择有效经营月份');const yesterday=new Date(Date.parse(today())-86400000).toISOString().slice(0,10),to=date(p.to||[endOf(month),yesterday].sort()[0]);if(to<month+'-01'||to>endOf(month)||to>=today())fail('截止日期须为本月内已结束的完整日');return {month,from:month+'-01',to};}
async function access(db,identity){
 const a=await operatorWorkspaceActor(db,identity);
 if(!['管理员','财务','运营','运营主管'].includes(a.role)||a.role==='财务'&&await financeMode(db,a)!=='headquarters')fail('无店铺经营核算权限',403);
 return a;
}
async function stamp(db){return [await financeClock(db),...(await Promise.all(['reconciliation_clock','operator_workspace_clock','workplace_clock'].map(n=>db.prepare(`SELECT version FROM ${n} WHERE id='global'`).first()))).map(r=>r?.version||0)].join('|');}
const converted=(minor,currency,rates)=>Number.isSafeInteger(minor)&&rates[currency]?Math.round(minor*rates[currency].rate):null;

// Same real read model backs the live report and immutable period close.
export async function operatingFinanceSnapshot(db,{month,from=month+'-01',to=endOf(month),acceptedDays},context=null,sampleSummary=null){
 const version=await stamp(db);
 const [shopDays,shops,directory,costs,rates,documents,users,entries,samples,staleDocs,costStatements,reportedAds]=await Promise.all([
  acceptedDays??erpShopSales(db,from,to),qianyiShopDirectory(db,{day:to}),directoryContext(db,to,from),context||costContext(db),financialRates(db,month),rows(db,"SELECT * FROM finance_documents WHERE kind='platform_settlement' ORDER BY business_key,revision"),rows(db,'SELECT id,name FROM users'),rows(db,'SELECT * FROM operating_finance_versions WHERE month=? AND through_date=? ORDER BY revision DESC',[month,to]),sampleSummary||marketingSampleCostSummary(db,{from,to}),rows(db,'SELECT DISTINCT document_id FROM erp_finance_links l WHERE NOT EXISTS(SELECT 1 FROM erp_latest_facts f WHERE f.id=l.fact_id)'),storeCostSources(db,from,to),rows(db,'SELECT id,business_date,site,channel,currency,amount,version FROM sales_ad_spend WHERE deleted_at IS NULL AND business_date BETWEEN ? AND ? ORDER BY id',[from,to])]);
 const calendar=days(from,to),expected=new Map(),ownersByShop=new Map();
 for(const day of calendar)for(const s of directoryAt(directory,day).shops){if(!expected.has(s.id))expected.set(s.id,[]);expected.get(s.id).push(day);if(!ownersByShop.has(s.id))ownersByShop.set(s.id,new Set());if(s.ownerId)ownersByShop.get(s.id).add(s.ownerId);}
 const allLines=shopDays.flatMap(d=>d.lines.map(l=>({...l,shopId:d.shopId,date:d.date,site:d.site}))),actualProduct=new Map(),productRefs=new Map();
 const linesBySale=group(allLines,l=>l.salesRecordId),linesByShop=group(allLines,l=>l.shopId),productsBySku=group(costs.products,p=>p.site+'|'+p.sku),referenceCache=new Map();
 const saleMap=new Map(costs.sales.map(s=>[s.id,s])),evidence=reviewedLandedEvidence(costs);
 for(const [id,es] of evidence){const lines=linesBySale.get(id)||[],sale=saleMap.get(id);if(!sale||!lines.length||lines.reduce((n,l)=>n+l.qty,0)!==sale.qty||es.reduce((n,e)=>n+e.qty,0)!==sale.qty)continue;
  const total=es.reduce((n,e)=>n+Object.values(e.costs).reduce((a,b)=>a+b,0),0);const parts=allocate(total,lines.map(l=>l.qty));lines.forEach((l,i)=>{actualProduct.set(l.id,parts[i]);productRefs.set(l.id,es.map(e=>e.costRecordId));});}
 const docs=latest(documents.map(parse)).filter(d=>d.status==='active'&&!staleDocs.some(s=>s.document_id===d.id)),result=[];
 for(const s of shops.filter(s=>s.active||expected.has(s.id)||shopDays.some(d=>d.shopId===s.id)||entries.some(e=>e.shop_id===s.id))){
  const ds=shopDays.filter(d=>d.shopId===s.id),lines=linesByShop.get(s.id)||[],expectedDates=expected.get(s.id)||[],covered=new Set(ds.map(d=>d.date));
  const missingDates=expectedDates.filter(d=>!covered.has(d)),complete=expectedDates.length>0&&!missingDates.length;
  const qty=complete?lines.reduce((n,l)=>n+l.qty,0):null,knownQty=lines.reduce((n,l)=>n+l.qty,0),estimate=emptyValues(),actual=emptyValues(),refs=[];
  const shipmentValues=lines.map(l=>l.amount==null?null:converted(Math.round(l.amount*100),l.currency,rates));
  estimate.revenue=complete?(lines.length?sumKnown(shipmentValues).value:0):null;
  const estimatedProducts=lines.map(l=>{const key=l.site+'|'+l.sku+'|'+l.date;if(!referenceCache.has(key))referenceCache.set(key,effectiveCost(productsBySku.get(l.site+'|'+l.sku)||[],l.site,l.sku,l.date));const p=referenceCache.get(key);refs.push({factId:l.id,productId:p?.id||null});return p?.total!=null&&p.basis!=='unconfirmed'?Math.round(p.total*l.qty/100):null;});
  estimate.product=complete?(lines.length?sumKnown(estimatedProducts).value:0):null;
  actual.product=complete?(lines.length?sumKnown(lines.map(l=>actualProduct.get(l.id)??null)).value:0):null;
  const settled=docs.filter(d=>d.data.shopId===s.id&&d.data.from>=from&&d.data.to<=to),crossPeriod=docs.filter(d=>d.data.shopId===s.id&&d.data.from<=to&&d.data.to>=from&&(d.data.from<from||d.data.to>to));
  const settlementCovered=expectedDates.length>0&&expectedDates.every(day=>{
   const dayLines=lines.filter(l=>l.date===day),currencies=[...new Set(dayLines.length?dayLines.map(l=>l.currency):[s.currency])];
   return currencies.every(currency=>currency&&currency!=='UNKNOWN'&&settled.some(d=>d.currency===currency&&d.data.from<=day&&d.data.to>=day));
  });
  if(settlementCovered&&!crossPeriod.length){actual.revenue=sumKnown(settled.map(d=>converted(d.data.gross-d.data.refunds,d.currency,rates))).value;actual.platform=sumKnown(settled.map(d=>converted(d.data.fees,d.currency,rates))).value;}
  const allocation=samples.allocations?.months.find(m=>m.month===month),matches=allocation?.rows.filter(r=>r.shop===s.name)||[];
  const sampleScope=s.site==='印尼'&&s.channel==='TikTok';
  if(!sampleScope||!samples.lines.length&&!samples.pending.length){actual.sample=0;actual.postage=0;}
  else if(matches.length===1&&shops.filter(x=>x.site===s.site&&x.channel===s.channel&&x.name===s.name).length===1){actual.sample=matches[0].sampleCnyMinor;actual.postage=matches[0].freightCnyMinor;}
  for(const k of ['sample','postage'])estimate[k]=actual[k];
  const expenseSources=Object.fromEntries(['ads','warehouse','other'].map(k=>[k,storeCostSummary(costStatements,s.id,k,from,to,expectedDates,rates)]));
  for(const k of ['ads','warehouse','other'])estimate[k]=actual[k]=expenseSources[k].value;
  const ownerIds=[...new Set([...lines.map(l=>l.ownerId).filter(Boolean),...(ownersByShop.get(s.id)||[])])],source={facts:refs,productEvidence:lines.map(l=>[l.id,productRefs.get(l.id)||[]]),rates:Object.values(rates).map(r=>r.id).sort(),settlements:settled.map(d=>d.id),crossPeriod:crossPeriod.map(d=>d.id),sample:s.site==='印尼'&&s.channel==='TikTok'?{basis:allocation?.basisId,lines:allocation?.lines.filter(l=>l.shop===s.name),issues:allocation?.issues,pending:samples.pending}:null,expectedDates,missingDates,estimate,actual};
  source.expenses=expenseSources;source.reportedAds=reportedAds.filter(a=>a.site===s.site&&a.channel===s.channel);
  const sourceHash=await digest(source),history=entries.filter(e=>e.shop_id===s.id),est=history.find(e=>e.basis==='estimate'),act=history.find(e=>e.basis==='actual'),actualStale=!!act&&act.source_hash!==sourceHash;
  const row={id:s.id,name:s.name,site:s.site,channel:s.channel,currency:s.currency,owners:ownerIds.map(id=>users.find(u=>u.id===id)?.name||'历史负责人'),qty,knownQty,skus:[...new Set(lines.map(l=>l.sku))],coveredDays:expectedDates.filter(d=>covered.has(d)).length,expectedDays:expectedDates.length,missingDates,sourceHash,
   independentReview:!act||act.actor_id!==est?.actor_id,estimateActorId:est?.actor_id,automatic:{estimate,actual},estimate:est?JSON.parse(est.snapshot_json):estimate,actual:act&&!actualStale?{...actual,...JSON.parse(act.values_json)}:actual,estimateVersion:est?.revision||0,actualVersion:act?.revision||0,actualStale,
   knownRevenue:sumKnown(shipmentValues).known,settlementAdjustment:sumKnown(settled.map(d=>converted(d.data.adjustment,d.currency,rates))).value,
   sources:{salesDays:ds.map(d=>({date:d.date,importId:d.importId,lines:d.lines.length})),costIds:[...new Set(lines.flatMap(l=>productRefs.get(l.id)||[]))],settlements:settled.map(d=>({id:d.id,key:d.business_key,from:d.data.from,to:d.data.to,currency:d.currency,net:d.amount_minor,fees:d.data.fees,adjustment:d.data.adjustment})),crossPeriod:crossPeriod.map(d=>({key:d.business_key,from:d.data.from,to:d.data.to})),sampleBasis:allocation?.basisId||null},
   history:history.map(e=>({id:e.id,basis:e.basis,revision:e.revision,evidence:e.evidence,actor:users.find(u=>u.id===e.actor_id)?.name||e.actor_id,at:e.created_at,values:JSON.parse(e.snapshot_json)}))};
  row.sources.expenses=expenseSources;row.sources.reportedAds=source.reportedAds;row.closingBasis=shopClosingBasis(row);result.push(row);
 }
 if(version!==await stamp(db))fail('来源正在更新，请刷新经营核算',409);
 return {month,from,to,version,rows:result,rates:Object.values(rates).map(r=>({currency:r.currency,rate:r.rate,revision:r.revision})),createdAt:new Date().toISOString()};
}
// Management targets are a view-only comparison. Keep them out of source hashes,
// accounting revisions, period-close snapshots and the finance CSV.
async function withShopTargets(db,a,month,visible){
 const personal=a.role==='运营';
 const allowed=personal?new Set((await salesShopScope(db,a))?.shops.map(s=>s.id)) : null;
 const ids=visible.map(r=>r.id).filter(id=>!allowed||allowed.has(id));
 const targets=ids.length?await rows(db,`SELECT shop_id,site,channel,revenue_cny,quantity,budget_cny
   FROM sales_shop_targets WHERE month=? AND shop_id IN (SELECT value FROM json_each(?))
   ${personal?'AND owner_id=?':''}`,[month,JSON.stringify(ids),...(personal?[a.id]:[])]):[];
 const byId=new Map(targets.map(t=>[t.shop_id,t]));
 return visible.map(r=>{
  const t=byId.get(r.id);
  const monthlyTarget=t&&t.site===r.site&&t.channel===r.channel?
   {revenueMinor:Math.round(t.revenue_cny*100),quantity:t.quantity,budgetMinor:Math.round(t.budget_cny*100)}:null;
  return {...r,monthlyTarget};
 });
}
export async function readOperatingFinance(db,identity,p={}){
 if(p.view==='cost-statements')return readStoreCosts(db,identity,p);
 const a=await access(db,identity),range=period(p),closed=await db.prepare("SELECT * FROM finance_period_events WHERE month=? ORDER BY revision DESC LIMIT 1").bind(range.month).first();
 let report,frozen=false,legacy=false;
 if(closed?.status==='closed'){frozen=true;const saved=JSON.parse(closed.snapshot_json).operatingFinance;legacy=!saved;if(saved&&saved.to!==range.to)fail('已关账月份请使用月末截止日期',409);report=saved||{...range,rows:[],rates:[],version:'closed'};}else report=await operatingFinanceSnapshot(db,range);
 let visible=report.rows;
 if(a.role==='财务'&&await financeMode(db,a)!=='headquarters')fail('财务权限已变化',403);
 if(a.role==='运营'){const allowed=new Set((await operatorShopDirectory(db,a)).map(s=>s.id));visible=visible.filter(r=>allowed.has(r.id));}
 const options=visible.map(r=>({id:r.id,name:r.name,site:r.site,channel:r.channel,owners:r.owners}));
 visible=visible.filter(r=>(!p.site||p.site===r.site)&&(!p.channel||p.channel===r.channel)&&(!p.shopId||p.shopId===r.id)&&(!p.owner||r.owners.includes(p.owner)));
 // Operators receive their store amounts, never company bank accounts or other stores' cost evidence.
 if(a.role==='运营')visible=visible.map(r=>({...r,estimateActorId:undefined,sources:{...r.sources,costIds:[],reportedAds:[],settlements:r.sources.settlements.map(s=>{const visible={...s};delete visible.id;return visible;})},history:r.history.map(h=>({...h,evidence:h.basis==='actual'?'财务核定留痕':h.evidence}))}));
 const caseRows=await rows(db,`SELECT c.*,u.name owner,json_extract(c.scope_json,'$.shopId') shopId,json_extract(c.scope_json,'$.to') cutoff
  FROM reconciliation_cases c LEFT JOIN users u ON u.id=c.owner_id WHERE c.kind='operating_finance' AND json_extract(c.scope_json,'$.month')=?
  ORDER BY c.updated_at DESC,c.version DESC`,[range.month]);
 visible=visible.map(r=>{
  const same=caseRows.filter(c=>c.shopId===r.id);
  const manual=same.filter(c=>!c.case_key.startsWith('closure:'));
  const c=manual.find(c=>c.cutoff===range.to&&c.state!=='resolved')||manual.find(c=>c.state!=='resolved')||manual.find(c=>c.cutoff===range.to);
  const followup=c?{caseKey:c.case_key,through:c.cutoff,owner:c.owner,reviewDate:c.review_date,state:(c.source_version!==r.sourceHash||c.state==='resolved'&&!r.closingBasis?.ready)?'recheck':c.state,evidence:a.role==='运营'?'':c.evidence}:null;
  const sourceReviews=same.filter(c=>c.case_key.startsWith('closure:shop-gap:')&&c.state!=='resolved').map(c=>({label:JSON.parse(c.scope_json).label,owner:c.owner,reviewDate:c.review_date}));
  return {...r,followup,sourceReviews};
 });
 if(!frozen&&p.targets==='shop'&&p.format!=='csv'&&visible.length)visible=await withShopTargets(db,a,range.month,visible);
 const reviewers=['管理员','财务'].includes(a.role)?await rows(db,'SELECT id,name FROM users WHERE '+reviewerSql):[];
 const out={...report,reviewers,rows:visible,options,frozen,legacy,canEstimate:!frozen&&['运营','管理员','财务'].includes(a.role),canActual:!frozen&&['管理员','财务'].includes(a.role),summary:{estimate:aggregate(visible,'estimate'),actual:aggregate(visible,'actual')},comparison:comparison(visible)};
 return p.format==='csv'?{csv:reportCsv(out,p.basis==='actual'?'actual':'estimate'),filename:`店铺经营核算-${range.month}-${p.basis==='actual'?'财务':'预估'}.csv`}:out;
}

// Materialize only at assignment/recheck. Keep navigation and the finance inbox
// cheap. One source has one monthly key, even as the cutoff moves forward.
export async function operatingSourceChecks(db,asOf=today()){
 const lastDay=new Date(Date.parse(asOf)-86400000).toISOString().slice(0,10);
 const previous=new Date(Date.parse(asOf.slice(0,7)+'-01')-86400000).toISOString().slice(0,7);
 const existing=await rows(db,"SELECT case_key,scope_json,state FROM reconciliation_cases WHERE kind='operating_finance' AND case_key LIKE 'closure:shop-gap:%'");
 const tracked=new Map(existing.map(c=>[c.case_key,{...JSON.parse(c.scope_json),state:c.state}]));
 const months=new Set([...tracked.values()].filter(c=>c.state!=='resolved').map(c=>c.month));
 const config=await db.prepare('SELECT start_date,import_enabled FROM qianyi_settings WHERE id=1').first();
 const active=await rows(db,`SELECT DISTINCT substr(business_date,1,7) month FROM qianyi_sales_batches WHERE business_date BETWEEN ? AND ? AND status='imported'
  UNION SELECT DISTINCT month FROM operating_finance_versions WHERE month BETWEEN ? AND ?`,[previous+'-01',lastDay,previous,lastDay.slice(0,7)]);
 for(const {month} of active)months.add(month);
 if(config?.import_enabled&&config.start_date&&config.start_date<=lastDay)months.add(lastDay.slice(0,7));
 if(!months.size)return [];
 const checks=[],locked=await latestClosedFinanceMonth(db);
 let context;
 for(const month of months){
  const to=[lastDay,endOf(month)].sort()[0];
  const frozen=locked&&month<=locked;
  let report;
  if(frozen){
   if(![...tracked.values()].some(c=>c.month===month&&c.state!=='resolved'))continue;
   const event=await db.prepare("SELECT status,snapshot_json FROM finance_period_events WHERE month=? ORDER BY revision DESC LIMIT 1").bind(month).first();
   if(event?.status==='closed')report=JSON.parse(event.snapshot_json).operatingFinance;
  }else{
   context??=await costContext(db);
   report=await operatingFinanceSnapshot(db,{month,to},context);
  }
  const seen=new Set();
  for(const r of report?.rows||[]){
   if(!r.expectedDays)continue;
   seen.add(r.id);
   const groups=new Map();
   for(const gap of operatingGaps([r],'actual')){
    const source=({revenue:'settlement',platform:'settlement',sample:'sample',postage:'sample'})[gap.key]||gap.key;
    const key='closure:shop-gap:'+month+':'+source+':'+encodeURIComponent(r.id);
    const prior=tracked.get(key);
    // Missing daily data can make several amounts unavailable. Do not fan out
    // dependent tasks or chase month-end statements before the month has ended.
    if(!prior||prior.state==='resolved'){
     if(frozen||r.missingDates.length&&source!=='salesDays')continue;
     if(to!==endOf(month)&&!['salesDays','changed'].includes(source))continue;
    }
    if(!groups.has(key))groups.set(key,{source,labels:[]});
    groups.get(key).labels.push(gap.label);
   }
   for(const [key,{source,labels}] of groups){
    const label=labels.join('、'),missing=source==='salesDays'?r.missingDates:null;
    const sourceUrl='/?page=operating-finance&month='+month+'&to='+to+'&shopId='+encodeURIComponent(r.id);
    const scope={shopId:r.id,shop:r.name,site:r.site,channel:r.channel,month,to,source,label,reference:r.name+' · '+month,sourceUrl};
    const issue=scope.reference+' · '+label+(missing?' '+missing.length+' 天，最早 '+missing[0]:'');
    checks.push({key,kind:'operating_finance',scope,issue,sourceVersion:await digest(missing||[r.sourceHash,labels,r.actualVersion])});
   }
  }
  // A disappeared directory entry / legacy snapshot is not proof of a correction.
  for(const [key,scope] of tracked)if(scope.month===month&&scope.state!=='resolved'&&!seen.has(scope.shopId))
   checks.push({key,kind:'operating_finance',scope,issue:scope.reference+' · 经营范围或核算快照缺失，请核对原单',sourceVersion:'missing-shop'});
 }
 return checks;
}

// Recheck only previously completed shop cases in open periods. Sales, directory,
// landed cost and sample changes cannot all be inferred from statement revisions.
export async function operatingCaseChanges(db,stored){
 const candidates=stored.filter(c=>c.kind==='operating_finance'&&!c.case_key.startsWith('closure:')&&c.state==='resolved'),changes=new Map();
 if(!candidates.length)return changes;
 const frozen=new Set((await rows(db,"SELECT month FROM finance_period_events e WHERE status='closed' AND revision=(SELECT MAX(revision) FROM finance_period_events v WHERE v.month=e.month)")).map(p=>p.month));
 const pending=candidates.map(c=>({...c,scope:JSON.parse(c.scope_json)})).filter(c=>!frozen.has(c.scope.month));
 if(!pending.length)return changes;
 const costs=await costContext(db);
 for(const records of group(pending,c=>c.scope.to).values()){
  const {month,to}=records[0].scope;
  const report=await operatingFinanceSnapshot(db,{month,to},costs);
  for(const c of records){
   const r=report.rows.find(r=>r.id===c.scope.shopId);
   if(!r?.closingBasis?.ready||r.sourceHash!==c.source_version)changes.set(c.case_key,{
    key:c.case_key,issue:(r?.name||c.scope.shop||c.scope.shopId)+' · '+to+' 核算来源变更或未齐，请从店铺重新核定',sourceVersion:'recheck:'+(r?.sourceHash||'missing')
   });
  }
 }
 return changes;
}

// Internal workbench summary: use persisted review work, not a full month-close
// calculation. The caller must enforce finance/workspace authorization.
export async function readShopFinanceFollowups(db,p={}){
 const range=period(p),version=await stamp(db);
 const read=async(q,args)=>{const r=await db.prepare(q).bind(...args).all();if(r.success!==true||!Array.isArray(r.results))throw Error('核对任务来源读取失败');return r.results;};
 const [actualReviews,expenseReviews,cases]=await Promise.all([
  read(`SELECT v.id,v.shop_id shopId,s.name shop,v.revision,v.source_hash sourceHash,v.actor_id actorId,v.created_at at FROM operating_finance_versions v LEFT JOIN qianyi_shops s ON s.id=v.shop_id WHERE v.month=? AND v.through_date=? AND v.basis='actual' AND v.revision=(SELECT MAX(x.revision) FROM operating_finance_versions x WHERE x.month=v.month AND x.through_date=v.through_date AND x.shop_id=v.shop_id AND x.basis='actual') ORDER BY v.shop_id`,[range.month,range.to]),
  read(`SELECT c.id,c.statement_key statementKey,c.shop_id shopId,s.name shop,c.category,c.from_date dateFrom,c.to_date dateTo,c.currency,c.amount_minor amountMinor,c.revision,c.writer_id writerId FROM store_cost_statements c LEFT JOIN qianyi_shops s ON s.id=c.shop_id WHERE c.from_date<=? AND c.to_date>=? AND c.status='pending' AND c.revision=(SELECT MAX(x.revision) FROM store_cost_statements x WHERE x.statement_key=c.statement_key) ORDER BY c.shop_id,c.category`,[range.to,range.from]),
  read(`SELECT c.case_key caseKey,json_extract(c.scope_json,'$.shopId') shopId,json_extract(c.scope_json,'$.shop') shop,c.state,c.issue,c.owner_id ownerId,u.name owner,c.review_date reviewDate,c.source_version sourceHash,c.version FROM reconciliation_cases c LEFT JOIN users u ON u.id=c.owner_id WHERE c.kind='operating_finance' AND json_extract(c.scope_json,'$.month')=? AND (json_extract(c.scope_json,'$.to')=? OR c.state<>'resolved') ORDER BY c.state,c.review_date`,[range.month,range.to])
 ]);
 if(version!==await stamp(db))fail('核对任务正在更新，请刷新',409);
 return {...range,version,actualReviews,expenseReviews,cases,liveSourceVerification:false,method:'仅汇总已登记的复核版本和任务；来源完整性及是否过期由店铺经营核算和月结重新校验'};
}
export async function mutateOperatingFinance(db,identity,p){
 if(String(p.action).startsWith('costStatement'))return mutateStoreCosts(db,identity,p);
 const a=await access(db,identity);await assertWritable(db);const range=period(p);await assertFinanceOpen(db,range.to);
 if(!['estimate','actual'].includes(p.basis)||!['save','followup'].includes(p.action)||p.basis==='actual'&&!['管理员','财务'].includes(a.role)||a.role==='运营主管')fail('当前岗位不能执行此核定',403);
 if(p.action==='followup'&&(!['管理员','财务'].includes(a.role)||p.basis!=='actual'))fail('仅财务可分配核对任务',403);
 if(p.confirmed!==true)fail('请确认本次填写的是该店铺、该期间合计，覆盖已有值而非追加');
 const evidence=text(p.evidence,'核算依据',1000),values=normalizeValues(p.values),report=await readOperatingFinance(db,a,range),r=report.rows.find(r=>r.id===p.shopId);
 if(!r)fail('店铺不存在或不在授权范围',403);
 if(p.sourceHash!==r.sourceHash||p.version!==report.version||Number(p.revision)!==r[p.basis+'Version'])fail('数据或核定版本已变化，请刷新后重试',409);
 const caseKey=r.followup?.caseKey||`operating-finance:${range.month}:${range.to}:${r.id}`,oldCase=await db.prepare('SELECT * FROM reconciliation_cases WHERE case_key=?').bind(caseKey).first();
 const value={...r.automatic[p.basis],...values};if(p.basis==='actual'&&metrics(value).missing===0&&r.expectedDays===0)fail('店铺在营范围尚未核定，请先核对店铺目录');
 const fg=financeGuardSql(report.version.split('|')[0]),extra=report.version.split('|').slice(1),sg=a.role==='运营'?operatorShopGuard(a,{id:r.id}):{sql:'1=1',args:[]},now=new Date().toISOString(),id=crypto.randomUUID();
 let caseStatements=[];
 const checked=shopClosingBasis({...r,actual:value,actualStale:false,actualVersion:r.actualVersion+1,independentReview:a.id!==r.estimateActorId});
 const resolves=p.action==='save'&&p.basis==='actual'&&checked.ready;
 if(p.action==='followup'||oldCase&&p.basis==='actual'&&(resolves||oldCase.state==='resolved')){
  if(oldCase&&JSON.parse(oldCase.scope_json).to>range.to)fail('请在原复查截止日或之后核定，不能用较早的资料覆盖后续期间',409);
  const owner=p.action==='followup'?await db.prepare('SELECT id FROM users WHERE id=? AND '+reviewerSql).bind(p.ownerId||'').first():{id:oldCase.owner_id};
  if(!owner)fail('请选择有总部核算权限的在职财务或管理员作为核对负责人');
  const review=p.action==='followup'?date(p.reviewDate):oldCase.review_date;if(p.action==='followup'&&review<today())fail('复查日期不能早于今天');
  const state=resolves?'resolved':'working',next=(oldCase?.version||0)+1;
  caseStatements=[db.prepare("INSERT INTO reconciliation_cases(case_key,kind,scope_json,source_version,issue,state,owner_id,review_date,evidence,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(case_key) DO UPDATE SET scope_json=excluded.scope_json,source_version=excluded.source_version,issue=excluded.issue,state=excluded.state,owner_id=excluded.owner_id,review_date=excluded.review_date,evidence=excluded.evidence,version=excluded.version,updated_at=excluded.updated_at").bind(caseKey,'operating_finance',JSON.stringify({shopId:r.id,shop:r.name,month:range.month,to:range.to}),r.sourceHash,resolves?'':r.name+' 经营成本与结算待核',state,owner.id,review,evidence,next,now,now),db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),caseKey,next,JSON.stringify({state,evidence,sourceRecheck:resolves,sourceVersion:r.sourceHash}),a.id,now)];
 }
 await atomicBatch(db,[guardStatement(db,a,'operating-finance.save',fg.sql+` AND (SELECT version FROM reconciliation_clock WHERE id='global')=? AND (SELECT version FROM operator_workspace_clock WHERE id='global')=? AND (SELECT version FROM workplace_clock WHERE id='global')=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters') AND (${sg.sql}) AND (SELECT COALESCE(MAX(revision),0) FROM operating_finance_versions WHERE month=? AND through_date=? AND shop_id=? AND basis=?)=?`,[...fg.args,...extra.map(Number),a.id,a.role,a.role,a.id,...sg.args,range.month,range.to,r.id,p.basis,p.revision]),
  ...(p.action==='followup'?[guardStatement(db,a,'operating-finance.owner','EXISTS(SELECT 1 FROM users WHERE id=? AND '+reviewerSql+')',[p.ownerId])]:[]),
  ...(p.action==='save'?[db.prepare('INSERT INTO operating_finance_versions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,range.month,range.to,r.id,p.basis,Number(p.revision)+1,r.sourceHash,JSON.stringify(values),JSON.stringify(value),evidence,a.id,now)]:[]),...caseStatements,
  db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),'operatingFinance.save','operating_finance',id,JSON.stringify({month:range.month,to:range.to,shopId:r.id,basis:p.basis,revision:Number(p.revision)+1,evidence}),a.id,a.name,now)]);
 return {ok:true,id};
}
