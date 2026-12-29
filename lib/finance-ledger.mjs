import {createFinanceCostReader} from './finance-sales-costs.mjs';
import {storeCostSources} from './store-cost-statements.mjs';
import {operatingFinanceSnapshot} from './operating-finance.mjs';
import {erpShopSales} from './erp-sales-source.mjs';
import {directoryContext,directoryAt} from './business-directory.mjs';
import {erpFinanceLinks,erpFinanceQuality} from './erp-finance-bridge.mjs';
import {qianyiShopDirectory} from './qianyi-shops.mjs';
import {executionFinanceSummary} from './execution-finance.mjs';
import {factoryStockFinance} from './factory-stock.mjs';
import {financeSalesEvidence} from './finance-sales-evidence.mjs';
import {financialRateIssue} from './finance-rate-validation.mjs';
import {marketingFinance} from './finance-marketing.mjs';
import {financeMode} from './finance-scope.mjs';
import {context as workplaceContext,has as workplaceHas,guard as workplaceGuard} from './workplace-common.mjs';
import {wholesaleBankSnapshot} from './finance-bank-snapshot.mjs';
import {marketingSampleCostSummary} from './marketing-samples.mjs';
import {domesticFinancialSummary} from './domestic-distribution.mjs';
import {financeBrief} from './business-insights.mjs';
import {localDay} from './promotion-model.mjs';
import {settlementSources} from './settlement-source.mjs';
import {monthProfit} from './month-profit.mjs';
import {monthEndStock} from './month-end-stock.mjs';
import {claimFinanceState,claimOffsets,mutateClaimSource} from './claim-finance.mjs';
import {purchaseInvoiceCandidates} from './finance-candidates.mjs';
import {loadWholesaleExportSnapshot} from './wholesale-export.mjs';
import {seriesBooks} from './series-finance.mjs';
import {monthlyReconciliation} from './wholesale-finance.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {fail,text,number,date,cents,fx} from './cost-profit-model.mjs';
import {financeRows as rows,financeClock,financeGuardSql,financialRates,latestClosedFinanceMonth,assertFinanceOpen,financePeriodSequence} from './finance-periods.mjs';
import {costContext} from './cost-source-context.mjs';
import {readSalesDashboard} from './sales-dashboard.mjs';
import {inventoryValuation,valuationBasis} from './finance-inventory.mjs';
import {platformReconciliation} from './finance-reconciliation.mjs';
import {warehouseReturnFinanceSnapshot} from './warehouse-return-finance.mjs';
export const FINANCE_KINDS={supplier_bill:'供应商应付/发票',supplier_payment:'供应商付款/预付',supplier_allocation:'供应商付款核销',platform_settlement:'平台结算账单',platform_receipt:'平台银行到账',platform_allocation:'平台到账核销',inventory_valuation:'存货批次价值核对'};
export const latestDocuments=rs=>[...rs.reduce((m,r)=>{const k=r.kind+'|'+r.business_key;if(!m.has(k)||m.get(k).revision<r.revision)m.set(k,r);return m;},new Map()).values()];
const active=rs=>latestDocuments(rs).filter(r=>r.status==='active');
const parse=r=>({...r,data:JSON.parse(r.data_json)});
export async function ledgerDocuments(db){
 const docs=(await rows(db,'SELECT * FROM finance_documents ORDER BY created_at,id')).map(parse);
 if(docs.some(d=>d.status==='void'&&d.data.treasuryTxn)){
  const dates=new Map((await rows(db,"SELECT transaction_id,business_date FROM treasury_events WHERE action='reverse'")).map(e=>[e.transaction_id,e.business_date]));
  for(const d of docs)if(d.status==='void'&&d.kind==='platform_receipt'&&dates.has(d.data.treasuryTxn))d.business_date=dates.get(d.data.treasuryTxn);
 }
 return docs;
}
export async function financeAccess(db,a,workplace=false){if(!a||!['管理员','财务'].includes(a.role))fail('仅管理员和财务可查看资金账册',403);const live=await db.prepare('SELECT active,role FROM users WHERE id=?').bind(a.id).first();if(!live?.active||live.role!==a.role)fail('账号权限已变化',403);if(!workplace&&await financeMode(db,a)==='scoped')fail('范围财务请使用已授权组织费用工作台，中央账册仅供总部财务',403);}
const period=m=>{if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)||m>new Date(Date.now()+8*3600000).toISOString().slice(0,7))fail('请选择有效月份');return m;};
const monthEnd=m=>new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5)),0)).toISOString().slice(0,10);
function periodCutoff(month){
 const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 return monthEnd(month)<today?monthEnd(month):today;
}
export async function readPeriodProfitLines(db,actor,month){
 await financeAccess(db,actor);
 period(month);
 const version=await financeClock(db);
 const last=await db.prepare(`SELECT status, CASE WHEN status='closed' THEN json_extract(snapshot_json,'$.profitSummary.lines') END lines
   FROM finance_period_events WHERE month=? ORDER BY revision DESC LIMIT 1`).bind(month).first();
 let lines;
 if(last?.status==='closed'){
   lines=JSON.parse(last.lines||'[]');
 }else{
   const [context,rates]=await Promise.all([costContext(db),financialRates(db,month)]);
   const from=month+'-01',to=periodCutoff(month),[report,days]=await Promise.all([operatingFinanceSnapshot(db,{month,from,to},context),erpShopSales(db,from,to)]);
   const result=await monthProfit(db,context,rates,from,to,{report,days});
   lines=result.profitSummary.lines;
 }
 if(await financeClock(db)!==version)fail('读取期间财务数据变化，请刷新',409);
 return {closed:last?.status==='closed',lines};
}
const compactSnapshot=s=>({marketing:s.marketing,bank:s.bank,domestic:s.domestic,sampleCosts:s.sampleCosts,createdAt:s.createdAt,inventory:s.inventory,profit:s.profitSummary,quality:s.quality,exception:s.exception||null});
const audit=(db,a,entity,action,detail)=>db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),action,'finance_chain',entity,JSON.stringify(detail),a.id,a.name,new Date().toISOString());
async function write(db,a,version,statements,workplace=false){await assertWritable(db);await financeAccess(db,a,workplace);const g=financeGuardSql(version);await atomicBatch(db,[guardStatement(db,a,'finance-chain',g.sql+' AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)',[...g.args,a.id,a.role]),...statements]);}
function used(doc,docs,offsets=[]){if(doc.kind.endsWith('_allocation')||doc.kind==='inventory_valuation')return 0;const field=['supplier_payment','platform_receipt'].includes(doc.kind)?'cashKey':'debtKey';return docs.filter(r=>r.kind.endsWith('_allocation')&&r.data[field]===doc.business_key&&r.kind.startsWith(doc.kind.split('_')[0])).reduce((s,r)=>s+(doc.kind==='platform_receipt'&&r.data.treasuryAllocation?r.data.cashUsedMinor:r.amount_minor)*(r.data.effect===-1?-1:1),0)+(doc.kind==='supplier_bill'?offsets.filter(s=>s.debt_key===doc.business_key).reduce((n,s)=>n+s.amount_minor,0):0);}
export function ledgerBalances(documents,offsets=[]){
 const docs=active(documents);return docs.filter(d=>!d.kind.endsWith('_allocation')&&d.kind!=='inventory_valuation'&&d.data.effect!==-1).map(d=>{const reversed=docs.some(x=>x.data.reversalOf===d.id);return {...d,reversed,allocated:used(d,docs,offsets),remaining:(reversed?0:d.amount_minor)-used(d,docs,offsets)};});
}
async function purchaseMatches(db){
 const [orders,items,received]=await Promise.all([rows(db,'SELECT * FROM series_purchase_orders'),rows(db,'SELECT p.*,COALESCE(i.company_stock_qty,0) company_stock_qty FROM series_purchase_order_items p LEFT JOIN series_production_order_items i ON i.purchase_order_item_id=p.id'),rows(db,`SELECT pi.purchase_order_id,pi.sku,SUM(li.received_qty) qty FROM transport_leg_items li JOIN transport_batch_items bi ON bi.id=li.batch_item_id JOIN series_production_order_items pr ON pr.id=bi.production_order_item_id JOIN series_purchase_order_items pi ON pi.id=pr.purchase_order_item_id GROUP BY pi.purchase_order_id,pi.sku`)]);
 return orders.map(o=>{const d=JSON.parse(o.quantity_document_json||o.document_json||'{}');return {id:o.id,reference:o.order_ref||o.id,supplier:o.supplier_name,document:d,approved:!!o.approval_id&&o.status!=='cancelled',items:items.filter(i=>i.purchase_order_id===o.id).map(i=>({...i,fulfillmentQty:i.ordered_qty,ordered_qty:i.ordered_qty-i.company_stock_qty,companyStockQty:i.company_stock_qty,receivedQty:Math.max(0,(received.find(r=>r.purchase_order_id===o.id&&r.sku===i.sku)?.qty||0)-i.company_stock_qty),unitPrice:d.items?.find(x=>x.sku===i.sku)?.purchasePrice??null}))};});
}
export async function readFinanceLedger(db,a,query={}){
 await financeAccess(db,a);const version=await financeClock(db),month=period(query.month||new Date().toISOString().slice(0,7));
 if(query.view==='period-detail')return readPeriodDetails(db,a,month,query,version);
 const [all,purchases,periods,rates,inventory,offlineSnapshot,access]=await Promise.all([ledgerDocuments(db),purchaseMatches(db),rows(db,'SELECT * FROM finance_period_events ORDER BY month,revision DESC'),financialRates(db,month),inventoryValuation(db),loadWholesaleExportSnapshot(db,a),a.role==='管理员'?rows(db,"SELECT u.id,u.name,u.role,COALESCE(c.can_read,0) can_read,COALESCE(c.can_write,0) can_write,COALESCE(c.can_review,0) can_review FROM users u LEFT JOIN cost_access c ON c.user_id=u.id WHERE u.active=1 AND u.role IN ('财务','运营','运营主管','供应链') ORDER BY u.role,u.name"):[]]);
 const claims=await claimFinanceState(db);
 const offline=monthlyReconciliation(offlineSnapshot.orders,month,new Date(Date.now()+7*3600000).toISOString().slice(0,10));
 const closed=periods.find(r=>r.month===month),snapshot=closed?.status==='closed'?JSON.parse(closed.snapshot_json):null,balances=snapshot?snapshot.balances:ledgerBalances(all.filter(d=>d.business_date<=monthEnd(month)),claimOffsets(claims.sources).filter(s=>s.business_date<=monthEnd(month)));
 const domestic=snapshot?(snapshot.domestic||null):await domesticFinancialSummary(db,{month});
 const sampleCosts=snapshot?(snapshot.sampleCosts||null):await marketingSampleCostSummary(db,{from:month+'-01',to:periodCutoff(month)});
 const sequence=query.view==='period'?await financePeriodSequence(db,month,await latestClosedFinanceMonth(db)):null;
 if(sequence?.priorMonth){
  const pending=active(all).filter(d=>d.kind==='supplier_bill'&&d.business_date.startsWith(sequence.priorMonth+'-')&&['exception','pending_review'].includes(d.data.matchStatus));
  const names=pending.length?new Map((await rows(db,'SELECT id,name FROM users')).map(u=>[u.id,u.name])):new Map();
  sequence.pendingBills=pending.map(d=>({key:d.business_key,handler:names.get(d.actor_id)||'经办人待核',reason:d.data.matchStatus==='pending_review'?'待另一位财务复核':'采购或收货差异'}));
 }
 const preview=!snapshot&&query.view==='period'?await createFinanceSnapshot(db,a,month):null;
 const factoryStock=await factoryStockFinance(db),execution=snapshot?snapshot.execution||null:await executionFinanceSummary(db,{to:periodCutoff(month)});
 if(await financeClock(db)!==version)fail('读取期间财务数据变化，请刷新',409);
 const result={sequence,shops:await qianyiShopDirectory(db),erpQuality:await erpFinanceQuality(db,month+'-01',periodCutoff(month)),execution,factoryStock,serviceUnits:(await workplaceContext(db,a)).units.filter(u=>u.active),bank:snapshot?(snapshot.bank||null):wholesaleBankSnapshot(offlineSnapshot,month,localDay(new Date(),'印尼')),domestic,sampleCosts,brief:financeBrief(balances,snapshot?.rates||rates,monthEnd(month)<new Date().toISOString().slice(0,10)?monthEnd(month):new Date().toISOString().slice(0,10)),claims,factories:await rows(db,"SELECT id,name FROM business_partners WHERE type='supplier' AND active=1"),month,version,offline:snapshot?.offline||offline,documents:all.filter(d=>d.business_date.slice(0,7)===month),valuations:active(all).filter(d=>d.kind==='inventory_valuation'),balances,purchases:purchaseInvoiceCandidates(purchases,active(all)),rates:Object.values(rates),periods:periods.map(r=>({id:r.id,month:r.month,revision:r.revision,status:r.status,preclose:r.status==='open'&&r.snapshot_json!=='{}',evidence:r.evidence,actor_id:r.actor_id,created_at:r.created_at})),snapshot:snapshot?{...compactSnapshot(snapshot),closedAt:closed.created_at}:null,preclose:closed?.status==='open'&&closed.snapshot_json!=='{}'?compactSnapshot(JSON.parse(closed.snapshot_json)):null,preview:preview?compactSnapshot(preview):null,inventory,access,method:'应付、实付、结算、到账分别登记；核销不新增现金流。余额按原币独立统计，凭据与修订留痕。库存为当前时点，已关账库存单独保留。'};
 if(await financeClock(db)!==version)fail('读取期间财务数据变化，请刷新',409);
 return query.compact==='1'?compactLedgerResponse(result,query.view):result;
}
export async function mutateFinanceLedger(db,a,p,workflow=null){
 if(workflow!==null&&typeof workflow!=='function')fail('工作台上下文无效',403);
 await financeAccess(db,a,!!workflow);if(['claimSource','voidClaimSource'].includes(p.action))return mutateClaimSource(db,a,p);const version=await financeClock(db),offsets=claimOffsets((await claimFinanceState(db)).sources),now=new Date().toISOString(),id=crypto.randomUUID();
 if(p.action==='access'){
  if(a.role!=='管理员')fail('仅管理员可配置成本权限',403);const u=await db.prepare('SELECT * FROM users WHERE id=? AND active=1').bind(p.userId).first();if(!u||!['财务','运营','运营主管','供应链'].includes(u.role))fail('该岗位不开放成本权限');
  const read=p.canRead===true?1:0,canWrite=read&&p.canWrite===true?1:0,review=read&&u.role==='财务'&&p.canReview===true?1:0;
  await write(db,a,version,[db.prepare('INSERT INTO cost_access(user_id,can_read,can_write,can_review) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET can_read=excluded.can_read,can_write=excluded.can_write,can_review=excluded.can_review').bind(u.id,read,canWrite,review),audit(db,a,u.id,'finance.access',{read,canWrite,review,reason:text(p.reason,'授权依据')})]);return {ok:true};
 }
 if(p.action==='rate'){
  const month=period(p.month);await assertFinanceOpen(db,month+'-01');const rate=fx({currency:p.currency,fx:p.rate,fxVersion:month});const issue=financialRateIssue(rate.currency,rate.fx);if(issue)fail(issue);const previous=(await financialRates(db,month))[rate.currency];if(rate.currency==='CNY')fail('人民币固定为1，无需登记');if(Number(p.revision)!==(previous?.revision||0))fail('汇率版本已变化',409);
  await write(db,a,version,[db.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)').bind(id,month,rate.currency,(previous?.revision||0)+1,rate.fx,text(p.evidence,'财务汇率凭据/核定依据',1000),a.id,now),audit(db,a,id,'finance.rate',{month,currency:rate.currency,rate:rate.fx})]);return {ok:true};
 }
 if(['preclose','close','reopen'].includes(p.action)){
  if(a.role!=='管理员'&&p.action!=='preclose')fail('关账及反关账由管理员确认',403);const month=period(p.month);
  const previous=await db.prepare('SELECT status,revision FROM finance_period_events WHERE month=? ORDER BY revision DESC LIMIT 1').bind(month).first();
  if(Number(p.revision)!==(previous?.revision||0))fail('期间版本已变化',409);if(p.action!=='reopen'&&previous?.status==='closed'||p.action==='reopen'&&previous?.status!=='closed')fail('期间状态已变化',409);
  const latestClosed=await latestClosedFinanceMonth(db);
  if(latestClosed>month)fail('请从最新已关账月份 '+latestClosed+' 开始倒序反关账，不能跨过后续已关账月份',409);
  if(p.action==='close'){
   const {priorMonth}=await financePeriodSequence(db,month,latestClosed);
   if(priorMonth)fail(priorMonth+' 有未关账业务或预结记录，请先完成该月关账，再关 '+month+'。本月例外不能跳过前期',409);
  }
  if(p.action!=='reopen'&&month>=new Date(Date.now()+7*3600000).toISOString().slice(0,7))fail('月份未结束，不能关账');const evidence=text(p.evidence,'关账/反关账依据',1000);
  const snapshot=p.action!=='reopen'?await createFinanceSnapshot(db,a,month):{};
  if(p.action==='close'){
   if(snapshot.quality.missingRates.length)fail('请先核定本月所有有金额币种的财务汇率');
   const keys=snapshot.quality.checks.filter(c=>c.blocking&&c.count>0).map(c=>c.key).sort();
   if(keys.length){
    if(!p.exceptionReason||!Array.isArray(p.exceptionKeys)||JSON.stringify([...new Set(p.exceptionKeys)].sort())!==JSON.stringify(keys)||p.reviewVersion!==version)fail('正式关账仍有未核对事项：'+keys.join('、')+'；请补齐，或核对最新清单并逐项确认例外范围',409);
    snapshot.exception={keys,reason:text(p.exceptionReason,'例外依据',1000),actorId:a.id,reviewVersion:version,at:now};
   }
  }
  await write(db,a,version,[db.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)').bind(id,month,(previous?.revision||0)+1,p.action==='close'?'closed':'open',JSON.stringify(snapshot),evidence,a.id,now),audit(db,a,id,'finance.'+p.action,{month,evidence,version})]);return {ok:true};
 }
 let serviceReviewer=false;
 if(['serviceReview','serviceReject'].includes(p.action)){
  const reject=p.action==='serviceReject';
  const original=latestDocuments(await ledgerDocuments(db)).find(d=>d.kind==='supplier_bill'&&d.business_key===p.businessKey);
  if(!original||original.status!=='active'||original.data.billType!=='service'||original.data.matchStatus!=='pending_review')fail('服务应付不存在或已完成复核',409);
  if(original.actor_id===a.id||a.role!=='财务')fail('服务应付须由另一位财务复核',403);
  if(Number(p.revision)!==original.revision)fail('应付版本已变化',409);
  const reviewContext=await workplaceContext(db,a);if(!workplaceHas(reviewContext,'finance',original.data.unitId))fail('无权复核该组织的服务应付',403);
  p={...original.data,allocations:original.data.allocations?.map(x=>({...x,amount:x.amountMinor/100})),action:'document',kind:'supplier_bill',businessKey:original.business_key,revision:original.revision,businessDate:original.business_date,currency:original.currency,counterparty:original.counterparty,site:original.site,channel:original.channel,amount:original.amount_minor/100,evidence:original.evidence,reason:text(p.reason,'独立复核依据',1000),...(reject?{status:'void'}:{})};serviceReviewer=true;
 }
 if(p.action!=='document')fail('不支持的财务动作');const kind=text(p.kind,'单据类型');if(!Object.hasOwn(FINANCE_KINDS,kind))fail('单据类型无效');
 const key=text(p.businessKey,'唯一单据编号',120),dateValue=date(p.businessDate);await assertFinanceOpen(db,dateValue);if(dateValue>new Date(Date.now()+8*3600000).toISOString().slice(0,10))fail('经营日期不能晚于今天');
 const all=await ledgerDocuments(db),current=latestDocuments(all),docs=active(all),old=current.find(d=>d.kind===kind&&d.business_key===key);if(Number(p.revision)!==(old?.revision||0))fail('单据已存在或版本已变化',409);
 if(old?.data?.treasuryAllocation&&p.status!=='void')fail('归集核销请先作废原核销，再从店铺资金重新关联',403);
 if((key.startsWith('EX-')||old?.data?.executionId)&&(!workflow||old))fail('执行单资金请沿资金与采购执行入口更正',403);
 if(!workflow&&(key.startsWith('WF-')||old?.data?.workplaceRequestId))fail('工作台资金凭据只能沿原审批流程处理',403);
 if(!workflow&&kind==='supplier_allocation'&&docs.some(d=>d.kind==='supplier_payment'&&d.business_key===p.cashKey&&d.data.workplaceRequestId))fail('工作台付款须经独立银行核对后核销',403);
 if(old&&kind==='supplier_bill'&&await db.prepare("SELECT id FROM workplace_requests WHERE kind='expense' AND status IN('approved','complete') AND NOT EXISTS(SELECT 1 FROM workplace_request_cancellations z WHERE z.request_id=workplace_requests.id) AND json_extract(data_json,'$.sourceKey')=? LIMIT 1").bind(key).first())fail('应付已关联已批付款申请，请先完成工作台审计修订流程',409);
 if(old){if(kind==='inventory_valuation'){if(dateValue<old.business_date)fail('库存价值续记日期不得早于上次核对');}else{await assertFinanceOpen(db,old.business_date);if(old.business_date!==dateValue)fail('修订保留原业务日期');}if(used(old,docs,offsets)>0)fail('单据已核销；请先作废关联核销，再修订或作废原单',409);}
 if(old&&old.kind==='supplier_bill'&&old.data.billType!=='service'&&p.billType==='service')fail('商品采购应付不可改成服务应付');
 if(old?.data.billType==='service'&&p.billType!=='service'&&p.status!=='void')fail('服务应付不可改成商品采购应付');
 const status=p.status==='void'?'void':'active';if(status==='void'&&!old)fail('没有可作废的原单');
 const currency=fx({currency:p.currency,fx:p.currency==='CNY'?1:1,fxVersion:'币种校验'}).currency;
 const base={id,kind,business_key:key,revision:(old?.revision||0)+1,business_date:dateValue,counterparty:text(p.counterparty,'供应商/平台主体'),site:text(p.site,'站点',50,true),channel:text(p.channel,'渠道',50,true),currency,amount_minor:cents(number(p.amount,'原币金额')),status,data:{},evidence:text(p.evidence,'凭据文件编号/存放地址',1000),reason:text(p.reason,'登记或修订原因',1000),actor_id:a.id,created_at:now};
 if(old&&p.shopId&&old.data.shopId&&p.shopId!==old.data.shopId)fail('修订不能更改原店铺，应作废后新建');
 if(old&&(currency!==old.currency||base.counterparty!==old.counterparty||base.site!==old.site||base.channel!==old.channel))fail('修订不能更改币种、交易主体和站点渠道；应作废后新建');
 if(status==='void'){base.data=old.data;base.amount_minor=old.amount_minor;}
 else if(kind==='inventory_valuation'){
  if(currency!=='CNY')fail('存货价值统一以人民币核算');const inventory=await inventoryValuation(db),row=inventory.rows.find(r=>r.site===base.site&&r.channel===base.channel&&r.sku===p.sku);if(!row||row.anomalies.length||row.totalQty<=0)fail('请先核对有效的实物库存');
  if(docs.some(d=>d.kind===kind&&d.business_key!==key&&d.site===base.site&&d.channel===base.channel&&d.data.sku===p.sku))fail('该站点渠道SKU已有估值，请修订原核对记录');
  const context=await costContext(db);if(!Array.isArray(p.lots)||!p.lots.length||p.lots.length>200)fail('请选择实物对应的成本批次与数量');const selected=[],seen=new Set();let total=0,qty=0;
  base.data.lots=p.lots.map(x=>{const lot=context.state.lots.find(l=>l.ticket.business_key===x.ticketKey&&l.lineKey===x.lineKey);const key=x.ticketKey+'|'+x.lineKey;if(!lot||lot.sku!==p.sku||lot.ticket.site!==base.site||!lot.ticket.reviewed_at||lot.estimated||lot.missing.length||seen.has(key))fail('批次必须为同站点SKU的已复核实际成本，且不能重复');seen.add(key);const n=number(x.qty,'批次对应数量',{integer:true,min:1});const allocations=docs.filter(d=>d.kind==='inventory_valuation'&&d.business_key!==base.business_key).flatMap(d=>d.data.lots||[]).filter(l=>l.ticketKey===x.ticketKey&&l.lineKey===x.lineKey),others=allocations.reduce((s,l)=>s+l.qty,0),otherValue=allocations.reduce((s,l)=>s+l.valueMinor,0),remainingValue=Object.values(lot.remaining).reduce((s,v)=>s+v,0);if(n+others>lot.remainingQty)fail('各库存核对累计对应数量超过成本批次未售余额');if(allocations.some(l=>l.costId!==lot.ticket.id)||otherValue>remainingValue)fail('其他存货核对仍引用旧成本，请先修订或作废原核对记录');const value=n+others===lot.remainingQty?remainingValue-otherValue:Math.min(Math.round(remainingValue*n/lot.remainingQty),remainingValue-otherValue);total+=value;qty+=n;selected.push(lot);return {ticketKey:x.ticketKey,lineKey:x.lineKey,qty:n,valueMinor:value,costId:lot.ticket.id};});
  if(qty!==row.totalQty)fail('各类存货总数量必须与批次对应数量完全一致');if(!Number.isSafeInteger(total)||total>1e13)fail('存货金额超过安全范围');base.amount_minor=total;base.data={...base.data,sku:p.sku,buckets:row.buckets,basis:valuationBasis(row,selected),method:'财务凭据核对批次，不自动调整库存'};
 }else if(kind.endsWith('_allocation')){
  const supplier=kind==='supplier_allocation',cashKind=supplier?'supplier_payment':'platform_receipt',debtKind=supplier?'supplier_bill':'platform_settlement';
  const cash=docs.find(d=>d.kind===cashKind&&d.business_key===p.cashKey),debt=docs.find(d=>d.kind===debtKind&&d.business_key===p.debtKey);
  if(supplier)for(const d of [cash,debt])if(d?.data?.executionId&&await db.prepare("SELECT id FROM execution_records WHERE id=? AND kind='procurement' AND status IN ('cancelled','rejected')").bind(d.data.executionId).first())fail('采购已关闭，请先从原采购单更正资金凭据');
  if(cash?.data?.treasuryTxn)fail('开时归集到账请从店铺资金的财务核销入口处理');
  if(!cash||!debt||cash.data.effect===-1||docs.some(x=>x.data.reversalOf===cash.id))fail('请选择有效的资金单和应付/结算单');if([cash,debt].some(d=>d.currency!==currency||d.counterparty!==base.counterparty||d.site!==base.site||d.channel!==base.channel||d.business_date>dateValue))fail('核销须同币种、主体、站点及渠道，日期不得早于来源单据');
  if(!supplier){const cashShop=cash.data.shopId||null,debtShop=debt.data.shopId||null;
   if(cashShop!==debtShop||!cashShop&&(await qianyiShopDirectory(db)).length)fail('平台核销须为同一已核定店铺；历史未归属或多店合并打款须先拆分核对');
   if(cashShop)base.data={shopId:cashShop,shopName:cash.data.shopName||debt.data.shopName};
  }
  const other=docs.filter(d=>!(d.kind===kind&&d.business_key===key));if(base.amount_minor<=0||[cash,debt].some(d=>used(d,other,offsets)+base.amount_minor>d.amount_minor))fail('核销金额超过未核销余额',409);base.data={...base.data,cashKey:cash.business_key,debtKey:debt.business_key,cashVersion:cash.revision,debtVersion:debt.revision};
 }else{
  const reference=text(p.reference,'发票/银行流水/平台账单唯一编号',160);if(['supplier_payment','platform_receipt'].includes(kind)&&await db.prepare('SELECT event_id FROM execution_bank_refs WHERE reference=?').bind(reference).first())fail('该流水已在执行资金中登记，请沿原单核对',409);if(docs.some(d=>d.kind===kind&&d.business_key!==key&&d.data.reference===reference&&!docs.some(x=>x.data.reversalOf===d.id)&&d.data.effect!==-1&&d.counterparty===base.counterparty&&d.currency===currency))fail('同一凭据已登记，不能更换单号重复记账',409);base.data={reference};
  if(kind==='supplier_bill'&&p.billType==='service'){
   const wc=await workplaceContext(db,a),unit=wc.units.find(u=>u.id===p.unitId&&u.active);
   if(!unit||!(a.role==='管理员'||workplaceHas(wc,'finance',unit.id))||unit.site!==base.site)fail('无权登记或复核该组织的服务应付',403);
   const category=text(p.category,'费用科目');if(!['freight','warehouse','subscription','office','service'].includes(category))fail('服务应付请选择运输、仓储、订阅、办公或服务费用');
   const serviceFrom=date(p.serviceFrom),serviceTo=date(p.serviceTo),dueDate=date(p.dueDate);if(serviceTo<serviceFrom)fail('服务期结束不能早于开始');
   let allocations=p.allocations;try{if(typeof allocations==='string'&&allocations.trim())allocations=JSON.parse(allocations);}catch{fail('费用分摊格式无效');}let distribution=null;if(allocations){if(!Array.isArray(allocations)||!allocations.length||allocations.length>50)fail('分摊须为1至50行');const seen=new Set();distribution=allocations.map(x=>{const u=wc.units.find(u=>u.id===x.unitId&&u.active);if(!u||u.legal_entity!==unit.legal_entity||!(a.role==='管理员'||workplaceHas(wc,'finance',u.id))||seen.has(u.id))fail('分摊组织须同法人、已授权且不重复');seen.add(u.id);return {unitId:u.id,costCenter:u.department,site:u.site,amountMinor:cents(number(x.amount,'分摊原币金额')),basis:text(x.basis,'分摊依据',300)};});if(distribution.reduce((n,x)=>n+x.amountMinor,0)!==base.amount_minor)fail('分摊合计必须等于应付原币总额');}
   base.data={...base.data,allocations:distribution,billType:'service',category,unitId:unit.id,legalEntity:unit.legal_entity,costCenter:unit.department,serviceFrom,serviceTo,dueDate,contractReference:text(p.contractReference,'合同/服务协议编号',160),acceptanceEvidence:text(p.acceptanceEvidence,'验收或服务确认依据',1000),matchStatus:serviceReviewer?'matched':'pending_review',reviewerId:serviceReviewer?a.id:null,reviewedAt:serviceReviewer?now:null};
   const scope=await db.prepare('SELECT * FROM workplace_bill_scopes WHERE business_key=?').bind(key).first();
   if(scope&&(scope.unit_id!==unit.id||scope.legal_entity!==unit.legal_entity))fail('原应付组织及法人不可更改');
   base._serviceExtra={before:[workplaceGuard(wc)],after:scope?[]:[db.prepare('INSERT INTO workplace_bill_scopes VALUES(?,?,?,?,?)').bind(key,unit.id,unit.legal_entity,a.id,now)]};
  }else if(kind==='supplier_bill'){
   const po=(await purchaseMatches(db)).find(o=>o.id===p.purchaseOrderId);if(!po?.approved||po.supplier!==base.counterparty)fail('须关联对应供应商已审批的采购订单');if(po.document.currency!==currency)fail('发票币种与已批采购单不符');
   if(!Array.isArray(p.lines)||!p.lines.length||p.lines.length>200)fail('请逐行登记发票SKU、数量和不含税单价');const seen=new Set();let subtotal=0;
   base.data.lines=p.lines.map(l=>{const sku=text(l.sku,'SKU'),i=po.items.find(x=>x.sku===sku);if(!i||seen.has(sku))fail('SKU不属于采购单或重复');seen.add(sku);const qty=number(l.qty,'发票数量',{integer:true,min:1}),price=cents(number(l.unitPrice,'不含税单价'));const billed=docs.filter(d=>d.kind==='supplier_bill'&&d.business_key!==key&&d.data.purchaseOrderId===po.id).flatMap(d=>d.data.lines).filter(x=>x.sku===sku).reduce((n,x)=>n+x.qty,0);if(billed+qty>i.ordered_qty)fail('累计发票数量超过已批采购数量');subtotal+=qty*price;return {sku,qty,unitPriceMinor:price,receivedQty:i.receivedQty,poQty:i.ordered_qty,poPriceMinor:i.unitPrice==null?null:cents(i.unitPrice),priceMatches:i.unitPrice!=null&&price===cents(i.unitPrice),receiptMatches:billed+qty<=i.receivedQty};});
   base.data.taxMinor=cents(number(p.taxAmount,'发票税额'));if(base.amount_minor!==subtotal+base.data.taxMinor)fail('应付总额须等于明细不含税金额加税额');base.data.purchaseOrderId=po.id;base.data.purchaseReference=po.reference;
   base.data.expectedTaxMinor=po.document.taxRate==null||po.document.taxRate===''?null:Math.round(subtotal*Number(po.document.taxRate)/100);base.data.taxMatches=base.data.expectedTaxMinor===base.data.taxMinor;
   base.data.matchStatus=base.data.taxMatches&&base.data.lines.every(l=>l.priceMatches&&l.receiptMatches)?'matched':'exception';base.data.exceptionReason=base.data.matchStatus==='exception'?text(p.exceptionReason,'采购价/收货差异说明',1000):'';
  }
  if(['platform_settlement','platform_receipt'].includes(kind)){
   const shops=await qianyiShopDirectory(db),shopId=p.shopId||old?.data.shopId,shop=shops.find(s=>s.id===shopId);
   if(shops.length&&!shop)fail('请选择来源对应店铺；历史未归属金额不能混入某家店铺');
   if(shop){if(shop.site!==base.site||shop.channel!==base.channel)fail('店铺与站点渠道不一致');base.data={...base.data,shopId:shop.id,shopName:shop.name};}
  }
  if(kind==='platform_settlement'){
   if(!['印尼','马来西亚','泰国','越南','菲律宾'].includes(base.site)||!['TikTok','Shopee'].includes(base.channel))fail('平台结算须指定站点及渠道');
   const from=date(p.from),to=date(p.to);if(from>to||to>dateValue)fail('结算起止日期无效');
   if(docs.some(d=>d.kind===kind&&d.business_key!==key&&d.site===base.site&&d.channel===base.channel&&d.currency===currency&&(!d.data.shopId||!base.data.shopId||d.data.shopId===base.data.shopId)&&d.data.from<=to&&d.data.to>=from))fail('该范围已有结算单，重叠账期请修订原单，不得重复登记',409);
   const gross=cents(number(p.gross,'平台销售总额')),refunds=cents(number(p.refunds,'平台退款')),fees=cents(number(p.fees,'平台及履约扣费')),adjustment=cents(number(p.adjustment,'其他扣款'));
   if(gross-refunds-fees-adjustment!==base.amount_minor)fail('待到账净额须等于总销售减退款、费用及其他扣款');
   const [live]=await settlementSources(db,[{...base,data:{...base.data,from,to,gross}}]);
   base.data={...base.data,from,to,gross,refunds,fees,adjustment,sourceRevenueMinor:live.sourceRevenueMinor,difference:live.differenceMinor,missingDates:live.missingDates,reconciliationNote:text(p.reconciliationNote,'平台账单与销售、退款及费用核对说明',1000)};
  }
 }
 if(base.amount_minor<=0&&!['platform_settlement'].includes(kind)&&status==='active')fail('金额须大于0');
 const extra=workflow?await workflow(base):{before:[],after:[]};const bridge=status==='active'?await erpFinanceLinks(db,a,{...p,priorSources:old?.data.erpSources,erpSourceIds:p.erpSourceIds||old?.data.erpSources?.map(s=>s.id)},base):{before:[],after:[]};extra.before.push(...bridge.before);extra.after.push(...bridge.after);if(base._serviceExtra){extra.before.push(...base._serviceExtra.before);extra.after.push(...base._serviceExtra.after);delete base._serviceExtra;}
 await write(db,a,version,[...extra.before,db.prepare('INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(base.id,base.kind,base.business_key,base.revision,base.business_date,base.counterparty,base.site,base.channel,base.currency,base.amount_minor,base.status,JSON.stringify(base.data),base.evidence,base.reason,base.actor_id,base.created_at),audit(db,a,id,'finance.document',{kind,key,revision:base.revision,status,reason:base.reason}),...extra.after],!!workflow);return {ok:true,id};
}
export async function createFinanceSnapshot(db,a,month){
 await financeAccess(db,a);
 const from=month+'-01',today=new Date(Date.now()+8*3600000).toISOString().slice(0,10),to=periodCutoff(month);
 const [report,all,context,rates,claims]=await Promise.all([readSalesDashboard(db,a,{from,to},today,true),ledgerDocuments(db),costContext(db),financialRates(db,month),claimFinanceState(db)]);
 const offlineSnapshot=await loadWholesaleExportSnapshot(db,a);
 const [inventory,scopes,baseline]=await Promise.all([monthEndStock(db,month,context,all),rows(db,`SELECT site,channel,MIN(start) start FROM (
 SELECT site,channel,substr(created_at,1,10) start FROM users WHERE role='运营' AND channel IN ('TikTok','Shopee') AND active=1
 UNION ALL SELECT site,channel,MIN(business_date) FROM sales_imports WHERE reversed_at IS NULL GROUP BY site,channel) WHERE site IN ('印尼','马来西亚','菲律宾','越南','泰国') GROUP BY site,channel`),db.prepare("SELECT CASE WHEN action='inventoryBaselineApply' THEN json_extract(detail_json,'$.startDate') END start FROM audit_logs WHERE action IN ('inventoryBaselineApply','inventoryBaselineUndo') ORDER BY rowid DESC LIMIT 1").first()]);
 const [domestic,sampleCosts,salesEvidence]=await Promise.all([domesticFinancialSummary(db,{month,includeSource:true}),marketingSampleCostSummary(db,{from,to,includeSource:true}),financeSalesEvidence(db,from,to,createFinanceCostReader(db,{context,documents:all}))]);
 const [operatingFinance,shopDays]=await Promise.all([operatingFinanceSnapshot(db,{month,from,to},context,sampleCosts),erpShopSales(db,from,to)]);
 const profit=await monthProfit(db,context,rates,from,to,{report:operatingFinance,days:shopDays});
 const bank=wholesaleBankSnapshot(offlineSnapshot,month,localDay(new Date(),'印尼'));
 const currencies=new Set([...(bank.balances.length||bank.cash.length?['IDR']:[]),...sampleCosts.lines.map(l=>l.currency),...profit.missingDailyRates,...report.scopes.map(r=>r.currency),...claims.sources.filter(s=>!s.voided&&s.business_date<=to).map(s=>s.currency),...active(all.filter(d=>d.business_date<=to)).map(d=>d.currency)]);
 const directory=await directoryContext(db,to,from),erp=await erpFinanceQuality(db,from,to);
 if(directory.settings?.import_enabled||directory.versions.length)for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000){const day=new Date(t).toISOString().slice(0,10);for(const s of directoryAt(directory,day).scopes)if(!scopes.some(x=>x.site===s.site&&x.channel===s.channel))scopes.push({...s,start:day});}
 const missingRates=[...currencies].filter(c=>!rates[c]),missingScopeDates=[];
 for(const scope of scopes)for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000){const date=new Date(t).toISOString().slice(0,10);if(directoryAt(directory,date).scopes.some(s=>s.site===scope.site&&s.channel===scope.channel)&&date>=scope.start&&(!baseline?.start||date>=baseline.start)&&date<localDay(new Date(),scope.site)&&!profit.coverage.has(JSON.stringify([scope.site,scope.channel,date])))missingScopeDates.push({site:scope.site,channel:scope.channel,date});}
 const docs=active(all.filter(d=>d.business_date<=to)),balances=ledgerBalances(all.filter(d=>d.business_date<=to),claimOffsets(claims.sources).filter(s=>s.business_date<=to));
 const settlementChecks=await settlementSources(db,docs.filter(d=>d.kind==='platform_settlement'&&d.data.from<=to&&d.data.to>=from));
 const settlementIssues=settlementChecks.filter(d=>d.differenceMinor!==0||d.missingDates.length);
 const noShopSettlement=shopDays.flatMap(r=>[...new Set(r.lines.filter(l=>l.qty).map(l=>l.currency))].filter(currency=>!docs.some(d=>d.kind==='platform_settlement'&&d.data.shopId===r.shopId&&d.currency===currency&&d.data.from<=r.date&&d.data.to>=r.date)).map(currency=>({shopId:r.shopId,site:r.site,channel:r.channel,date:r.date,currency})));
 const noSettlement=report.dayScopes.filter(r=>r.channel!=='线下分销'&&!shopDays.some(s=>s.site===r.site&&s.channel===r.channel&&s.date===r.date)&&(r.qty||r.adCost||r.revenue)&&!docs.some(d=>d.kind==='platform_settlement'&&!d.data.shopId&&d.site===r.site&&d.channel===r.channel&&d.currency===r.currency&&d.data.from<=r.date&&d.data.to>=r.date)).map(r=>({site:r.site,channel:r.channel,date:r.date,currency:r.currency,revenue:r.revenue,adCost:r.adCost}));
 const purchaseIssues=docs.filter(d=>d.kind==='supplier_bill'&&d.business_date>=from&&['exception','pending_review'].includes(d.data.matchStatus)).map(d=>d.business_key);
 const counts=[['千易退款与结算来源待核',erp.pending.reduce((n,r)=>n+r.count,0)],['寄样成本与运费待核',sampleCosts.pending.length],['日报缺报',missingScopeDates.length],['成本利润待核对',profit.profitSummary.pending],['广告分配差额',profit.adGaps.length],['缺固定汇率',missingRates.length],['平台结算待核对',settlementIssues.length+noSettlement.length+noShopSettlement.length],['采购票据差异',purchaseIssues.length],['月末库存待核实',inventory.unavailableSites.length+inventory.rows.filter(r=>r.anomaly||r.actualValueCny==null).length]];
 counts.push(['寄样销售额分摊待核',sampleCosts.allocations.months.filter(m=>m.sourceCount>0&&m.status==='pending').length]);
 const marketing=await marketingFinance(db,a,month);counts.push(['广告账户对账待核',marketing.statements.filter(s=>s.status==='pending'||s.status==='reviewed'&&s.stale).length]);
 counts.push(['店铺经营核算待核',operatingFinance.rows.filter(r=>(r.expectedDays||r.knownQty)&&!r.closingBasis.ready).length]);
 const storeCosts=await storeCostSources(db,from,to);counts.push(['店铺实际费用待独立复核',storeCosts.filter(s=>s.status==='pending').length]);
 const execution=await executionFinanceSummary(db,{to});const treasuryPending=execution.treasury.transactions.filter(t=>['pending','reported'].includes(t.status));counts.push(['店铺归集换汇转款待核',treasuryPending.length]);
 const unresolved=execution.followups.filter(f=>f.issue);
 counts.push(['已关闭采购遗留有效应付或付款',unresolved.filter(f=>f.legacy).length]);
 const platformChain=platformReconciliation({documents:all,settlementChecks,execution,from,to});counts.push(['平台资金来源关联异常',platformChain.filter(r=>r.issues.length).length]);
 const warehouseReturns=await warehouseReturnFinanceSnapshot(db,{to});counts.push(['实物退货财务待核',warehouseReturns.filter(r=>r.financeStatus!=='approved').length]);
 const checks=counts.map(([key,count])=>({key,count,blocking:true}));checks.push({key:'辅助采购票据或付款待跟进',count:unresolved.filter(f=>f.kind==='procurement'&&!f.legacy).length,blocking:false},{key:'广告备用金余额待跟进',count:unresolved.filter(f=>f.kind==='advertising').length,blocking:false});checks.push({key:'国内分销逾期未回款',count:domestic.balances.overdueOrders,blocking:false});checks.push({key:'未核销应收应付等余额',count:balances.filter(b=>b.remaining!==0).length,blocking:false});
 const seriesMembers=await rows(db,'SELECT sku,product_series FROM sku_settings ORDER BY sku');
 const offline=monthlyReconciliation(offlineSnapshot.orders,month,localDay(new Date(),'印尼'));
 const seriesFinance=seriesBooks(seriesMembers,profit.profitSummary.lines,offlineSnapshot.orders,from,offline.cutoff);
 return {operatingFinance,storeCosts,financeSalesRangeSource:{version:1,domestic:domestic.rangeSource,wholesale:offlineSnapshot,documents:all.filter(d=>d.business_date<=to),samples:sampleCosts.rangeSource},execution,factoryStock:await factoryStockFinance(db),month,financeSalesEvidence:salesEvidence,marketing,financeActivity:docs.filter(d=>d.business_date>=from),bank,domestic:Object.fromEntries(Object.entries(domestic).filter(([k])=>k!=='rangeSource')),sampleCosts:Object.fromEntries(Object.entries(sampleCosts).filter(([k])=>k!=='rangeSource')),claims,seriesFinance,offline,createdAt:new Date().toISOString(),balances,salesDays:report.dayScopes,rates,orders:context.state.orders.filter(o=>o.business_date>=from&&o.business_date<=to),sales:context.sales.filter(s=>s.business_date>=from&&s.business_date<=to),inventory,profitSummary:profit.profitSummary,quality:{erp,checks,warehouseReturns:warehouseReturns.map(r=>({receiptId:r.id,reference:r.reference,orderId:r.order_id,orderNo:r.order_no,site:r.site,channel:r.channel,sku:r.sku,qty:r.qty,currency:r.currency,receivedDate:r.business_date,financeStatus:r.financeStatus,creditAmount:r.creditAmount,linkedRefundAmount:r.linkedRefundAmount,reviewId:r.review?.id,returnId:r.financial?.id,refundLinks:r.refundLinks})),shopAccounting:profit.shopAccounting,platformReconciliation:platformChain,reportingStart:baseline?.start||null,missingRates,settlementIssues,noSettlement,noShopSettlement,purchaseIssues,adGaps:profit.adGaps,uncoveredSales:profit.uncoveredSales,missingScopeDates,missingSalesDays:[...new Set(missingScopeDates.map(r=>r.date))].sort(),note:'完整核定的店铺期间账与旧逐日/SKU 账同源去重；店铺共用费用不虚构 SKU 实际投入。月末库存按历史截点核对。贡献利润不等同公司净利润。'}};
}

// Keep financial totals intact; large evidence lists are fetched only when opened.
export function compactLedgerResponse(r,view){
 const snap=s=>s?{createdAt:s.createdAt,closedAt:s.closedAt,exception:s.exception,profit:{...s.profit,lines:[],lineCount:s.profit?.lines?.length||0},inventory:{...s.inventory,rows:[]},quality:Object.fromEntries(Object.entries(s.quality||{}).map(([k,v])=>[k,k==='shopAccounting'?{...v,shops:[],pending:[],advertisingComparisons:[]}:Array.isArray(v)&&k!=='checks'?[]:v]))}:null;
 return {...r,inventory:{...r.inventory,rows:view==='inventory'?r.inventory.rows:[]},snapshot:snap(r.snapshot),preview:snap(r.preview),preclose:snap(r.preclose),
  sampleCosts:r.sampleCosts?{...r.sampleCosts,lines:r.sampleCosts.lines.map(l=>({kind:l.kind,cnyMinor:l.cnyMinor})),pending:[],rangeSource:undefined}:null};
}
async function readPeriodDetails(db,a,month,p,version){
 if(p.version&&p.version!==version)fail('财务资料已变化，请刷新月结清单后再查看',409);
 const last=await db.prepare('SELECT status,snapshot_json FROM finance_period_events WHERE month=? ORDER BY revision DESC LIMIT 1').bind(month).first();
 const s=last?.status==='closed'?JSON.parse(last.snapshot_json):await createFinanceSnapshot(db,a,month);
 const lists={profit:s.profitSummary.lines,shopPeriodAccounting:s.quality.shopAccounting?.shops||[],shopAccountingPending:s.quality.shopAccounting?.pending||[],advertisingComparisons:s.quality.shopAccounting?.advertisingComparisons||[],...Object.fromEntries(Object.entries(s.quality).filter(([k,v])=>Array.isArray(v)&&k!=='checks'))};
 const key=Object.hasOwn(lists,p.list)?p.list:'profit',page=Math.max(1,Math.min(10000,Number(p.page)||1)),limit=40,items=lists[key];
 if(await financeClock(db)!==version)fail('财务资料已变化，请刷新',409);
 return {version,list:key,page,limit,total:items.length,items:items.slice((page-1)*limit,page*limit),lists:Object.entries(lists).map(([key,items])=>({key,count:items.length}))};
}
