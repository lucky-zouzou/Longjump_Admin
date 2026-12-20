import {guardStatement} from './atomic.mjs';
import {executionActor,hasExecution} from './execution-access.mjs';
import {financeMode} from './finance-scope.mjs';
import {closedFinanceMonths,financeClock,financeGuardSql} from './finance-periods.mjs';
import {collectionSources,mutateTreasury,treasuryDay} from './treasury.mjs';
import {indonesiaDate,mutateWholesale,settlement} from './wholesale.mjs';

const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
async function rows(db,sql,...args){
 const result=await db.prepare(sql).bind(...args).all();
 if(!result.success||!Array.isArray(result.results))fail('对账来源读取失败，请重试',503);
 return result.results;
}
function fail(message,status=409){throw Object.assign(new Error(message),{status});}
const review=message=>({status:'review',message,candidates:[],canApply:false,canLink:false});
const fields=['id','kind','accountId','externalId','date','amount','feeAmount','currency','reference','customerCode','shopId','evidence','transaction','sourceAmount','destinationId'];
const clean=value=>typeof value==='string'?value.trim():'';
const normalize=feed=>Object.fromEntries(fields.map(k=>[k,clean(feed?.[k])]));
const major=n=>(n/100).toFixed(2);
function minor(value){
 if(!/^(0|[1-9]\d{0,12})(\.\d{1,2})?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return Number(whole)*100+Number(fraction.padEnd(2,'0'));
}
async function authorize(db,actor,kind){
 if(!actor?.id)fail('请先登录',403);
 const a=await executionActor(db,actor);
 if(!['bank','ksher'].includes(kind))fail('不支持的到账来源',400);
 if(await financeMode(db,a)!=='headquarters'&&!(kind==='ksher'&&hasExecution(a,'withdrawals')))
  fail('当前账号无权核对该类流水',403);
 return a;
}

function invalid(f){
 if(!f.externalId||f.externalId.length>160)return '请核对唯一的外部到账流水号，最多 160 字';
 if(!f.accountId||f.accountId.length>(f.kind==='bank'?200:300))return '请先映射实际收款账户识别号';
 if(!/^\d{4}-\d{2}-\d{2}$/.test(f.date)||!Number.isFinite(Date.parse(f.date))||
    new Date(f.date).toISOString().slice(0,10)!==f.date||f.date>(f.kind==='bank'?indonesiaDate():treasuryDay()))
  return '到账日期无效或晚于当地今天';
 const net=minor(f.amount),fee=minor(f.feeAmount);
 if(!net)return '实收金额须大于零，最多两位小数';
 if(f.feeAmount&&fee===null)return '手续费须为非负金额，最多两位小数';
 if(f.kind==='bank'){
  if(f.transaction&&f.transaction!=='bank')return '银行流水类型不匹配';
  if(f.currency!=='IDR'||net%100||net>1e14)return '印尼批发仅登记正整数印尼盾实收，其他币种请走对应收款流程';
  if(f.shopId)return '店铺流水请核对归集原单，不能登记为批发客户收款';
 }else{
  if(f.transaction&&f.transaction!=='collection')return '换汇和转款请按实际资金来源登记，流水仅供核对';
  if(!f.currency)return '请核对开时原币币种';
  if(f.customerCode)return '开时归集不能关联批发客户编号';
  if(fee===null)return '请补充原币手续费，无手续费也须明确填 0';
  if(net+fee>=1e12)return '开时归集金额超出原单金额范围';
  if(f.sourceAmount&&minor(f.sourceAmount)!==net+fee)return '原金额须等于实收加手续费';
 }
}

// The finance document and execution reference created by verifying a Ksher
// collection are projections of that same transaction, not additional arrivals.
async function existing(db,f){
 const ref=f.externalId;
 const [bank,txn]=await Promise.all([
  first(db,`SELECT b.*,c.code FROM wholesale_bank_receipts b JOIN wholesale_customers c ON c.id=b.customer_id
    WHERE b.reference=?`,ref),
  first(db,`SELECT t.*,a.account_ref,r.reference request_ref,json_extract(r.data_json,'$.shopId') shop_id
    FROM treasury_transactions t JOIN treasury_accounts a ON a.id=t.destination_account_id
    LEFT JOIN execution_records r ON r.id=json_extract(t.data_json,'$.withdrawalId') AND r.kind='withdrawal'
    WHERE t.reference=? AND t.status NOT IN ('cancelled','reversed')`,ref)
 ]);
 const ownDocument=txn?JSON.parse(txn.data_json).financeDocumentId||'':'';
 const other=await first(db,`SELECT 1 FROM wholesale_finance_entries WHERE reference=? AND kind='receipt' AND bank_receipt_id IS NULL
   UNION ALL SELECT 1 FROM domestic_bank_receipts WHERE bank_reference=?
   UNION ALL SELECT 1 FROM domestic_finance_entries WHERE bank_reference=?
   UNION ALL SELECT 1 FROM execution_bank_refs WHERE reference=? AND event_id<>?
   UNION ALL SELECT 1 FROM finance_documents d WHERE status='active'
     AND revision=(SELECT MAX(revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key)
     AND (json_extract(data_json,'$.reference')=? OR json_extract(data_json,'$.bankReference')=?)
     AND id<>? LIMIT 1`,ref,ref,ref,ref,ownDocument,ref,ref,ownDocument);
 if(!bank&&!txn&&!other)return null;
 let id;
 if(bank&&!txn&&!other&&f.kind==='bank'&&!bank.voided_amount&&bank.bank_account===f.accountId&&
    bank.business_date===f.date&&bank.amount*100===minor(f.amount)&&(!f.customerCode||bank.code===f.customerCode)&&
    (!f.reference||await first(db,`SELECT 1 FROM wholesale_orders o WHERE o.order_no=? AND o.customer_id=?
      AND (?=0 OR EXISTS(SELECT 1 FROM wholesale_finance_entries e WHERE e.bank_receipt_id=? AND e.order_id=o.id
        AND e.kind='receipt' AND NOT EXISTS(SELECT 1 FROM wholesale_finance_entries x WHERE x.reverses_id=e.id)))`,
     f.reference,bank.customer_id,bank.allocated_amount,bank.id)))id=bank.id;
 if(txn&&!bank&&!other&&f.kind==='ksher'&&txn.kind==='collection'&&txn.request_ref&&txn.shop_id&&
    txn.account_ref===f.accountId&&txn.business_date===f.date&&txn.currency===f.currency&&
    txn.target_minor===minor(f.amount)&&txn.fee_minor===minor(f.feeAmount)&&txn.source_minor===txn.target_minor+txn.fee_minor&&
    (!f.reference||txn.request_ref===f.reference)&&(!f.shopId||txn.shop_id===f.shopId))id=txn.id;
 const message=id?'流水已登记，账户、日期和金额一致，可关联已有记录，无需再次入账':
  '流水号已占用，记录不一致或已冲销，请核对原始凭据，不可重复登记';
 return {...review(message),status:'duplicate',canLink:!!id,...(id?{existingId:id}:{})};
}

async function bankMatch(db,f,bankAccounts){
 // Treasury "bank" accounts are for RMB transfers. IDR account identifiers
 // come exclusively from server configuration or existing wholesale receipts.
 if(!Array.isArray(bankAccounts))return review('请核对印尼批发收款账户配置');
 const known=bankAccounts.length?bankAccounts.includes(f.accountId):
  await first(db,'SELECT 1 FROM wholesale_bank_receipts WHERE bank_account=? AND voided_amount=0 LIMIT 1',f.accountId);
 if(!known)return review('未匹配印尼批发对公收款账户，请先核对银行账户映射');
 if(!f.customerCode&&!f.reference)return review('请提供准确的客户编号或批发订单号，不能只凭金额或备注识别客户');
 const order=f.reference?await first(db,'SELECT * FROM wholesale_orders WHERE order_no=?',f.reference):null;
 if(f.reference&&!order)return review('未找到该批发订单，请核对原订单号');
 if(order&&['cancelled','rejected'].includes(order.status))return review('原订单已取消或驳回，请核对收款用途');
 const c=order?await first(db,'SELECT * FROM wholesale_customers WHERE id=?',order.customer_id):
  await first(db,'SELECT * FROM wholesale_customers WHERE code=?',f.customerCode);
 if(!c?.active)return review('客户编号无效或客户已停用，请核对客户档案');
 if(f.customerCode&&c.code!==f.customerCode)return review('订单和客户编号归属不一致，不能跨客户登记');
 if(await first(db,"SELECT 1 FROM wholesale_finance_periods WHERE status='closed' AND month>=?",f.date.slice(0,7)))
  return review('印尼批发到账月份已关账，请先核对关账记录');

 // Use the same payable and reversal rules as manual allocation. Restrict all
 // four queries to this customer or the specifically referenced order.
 const condition=order?'o.id=?':'o.customer_id=?',key=order?.id||c.id;
 const orders=order?[order]:await rows(db,`SELECT * FROM wholesale_orders o WHERE ${condition}
    AND status NOT IN ('cancelled','pending','rejected') ORDER BY business_date,order_no`,key);
 const related=async table=>{
  const groups=new Map();
  for(const row of await rows(db,`SELECT x.* FROM ${table} x JOIN wholesale_orders o ON o.id=x.order_id WHERE ${condition}`,key)){
   if(!groups.has(row.order_id))groups.set(row.order_id,[]);
   groups.get(row.order_id).push(row);
  }
  return groups;
 };
 const facts=await Promise.all(['wholesale_finance_entries','wholesale_returns','wholesale_consignment_sales'].map(related));
 const due=orders.filter(o=>o.status!=='pending'&&o.business_date<=f.date).map(o=>({
  no:o.order_no,amount:settlement(o,...facts.map(m=>m.get(o.id)||[])).outstanding
 })).filter(o=>o.amount>0);
 const total=due.reduce((n,o)=>n+o.amount,0),net=minor(f.amount)/100;
 const basis=order?'订单 '+order.order_no:'同一客户 '+due.length+' 张可核销订单';
 const excess=net>total;
 const detail=basis+' · 待收 '+total+' IDR'+(excess?' · 未覆盖订单的余额 '+(net-total)+' IDR':net<total?' · 部分回款':'');
 const message=(excess?'到账超出当前可核销金额，请确认预收用途。':'已定位收款客户。')+
  '仅登记实收，到账后请在批发月度对账核销，未分配余额保留为客户预收。'+(minor(f.feeAmount)>0?'手续费仅记入备注，请另行核算。':'');
 return {status:excess?'review':'matched',canApply:true,canLink:false,message,candidates:[{id:c.id,label:c.code+' · '+c.name,detail}]};
}

async function ksherMatch(db,a,f){
 const account=await first(db,'SELECT * FROM treasury_accounts WHERE account_ref=?',f.accountId);
 if(!account?.active||account.kind!=='collection'||account.ownership!=='company')
  return review('请核对财务已启用的公司开时归集账户识别号');
 if(!f.reference&&!f.shopId)return review('请补齐归集申请编号或准确店铺编号，不能仅凭金额认领到账');
 const sources=await collectionSources(db,a,f),gross=minor(f.amount)+minor(f.feeAmount);
 if(f.reference&&sources.length!==1)return review('归集申请编号未匹配唯一原单，请从归集记录核对编号');
 const candidates=[];
 for(const r of sources){
  let issue;
  if(!['open','receipt_pending'].includes(r.status))issue='归集原单已取消、驳回或完成';
  else if(!r.data.shopId||f.shopId&&f.shopId!==r.data.shopId)issue='店铺编号与归集原单不一致';
  else if(r.data.destinationAccountId!==account.id)issue='到账账户与归集申请不一致，请走原单账户差异核实流程';
  else if(r.currency!==f.currency)issue='到账原币与归集申请币种不一致';
  else if(r.business_date>f.date)issue='到账日期早于归集申请日期';
  else if(!Number.isSafeInteger(r.unreportedMinor)||r.unreportedMinor<gross)
   issue='实收加手续费超过未报告余额，待财务核实的到账也已占用原单额度';
  if(issue){if(f.reference)return review(issue);continue;}
  candidates.push({id:r.id,label:r.reference+' · '+(r.data.shopName||r.data.shopId),
   detail:r.business_date+' · 可报告 '+major(r.unreportedMinor)+' '+r.currency+' · 本次归集 '+major(gross)+' · 剩余 '+major(r.unreportedMinor-gross)});
 }
 if(!candidates.length)return review('未找到符合店铺、账户、币种、日期及未报告余额的归集申请');
 const canApply=hasExecution(a,'withdrawals');
 const message=(f.reference?'已匹配归集申请。':'缺少申请编号，请按凭据核实对应原单。')+
  (canApply?'提交后仅生成待核到账，须由财务独立核实。':'请由有店铺资金权限的经办人报告到账，财务另行核实。');
 return {status:f.reference?'matched':'review',message,candidates,canApply,canLink:false};
}

async function match(db,a,f,bankAccounts){
 const issue=invalid(f);
 if(issue)return review(issue);
 const prior=await existing(db,f);
 if(prior)return prior;
 if(f.kind==='ksher'&&(!f.evidence||f.evidence.length>600))return review('请提供开时到账凭据，最多 600 字');
 if((await closedFinanceMonths(db)).some(row=>row.month>=f.date.slice(0,7)))return review('到账日期所属期间已关账');
 return f.kind==='bank'?bankMatch(db,f,bankAccounts):ksherMatch(db,a,f);
}

export async function cashMatch(db,actor,feed,{bankAccounts=[]}={}){
 const f=normalize(feed),a=await authorize(db,actor,f.kind);
 return match(db,a,f,bankAccounts);
}

// Bind the match decision and the existing service's write to one transaction.
// The caller can append the immutable feed event to this same db.batch.
export async function applyCashMatch(db,actor,feed,{targetId,reason,operationId,bankAccounts=[]}={}){
 const f=normalize(feed),a=await authorize(db,actor,f.kind);
 if(f.kind==='ksher'&&!hasExecution(a,'withdrawals'))fail('仅资金经办人可报告开时到账，财务须独立核实',403);
 if(!f.id||!clean(targetId)||!/^[-_a-zA-Z0-9]{16,100}$/.test(clean(operationId))||clean(operationId)!==operationId)fail('缺少有效流水、匹配目标或操作编号',400);
 reason=clean(reason);
 if(reason.length<4||reason.length>300)fail('请填写 4 至 300 字的核对依据',400);
 const bank=f.kind==='bank',guardId='cash-match:'+operationId,request={...f,targetId,reason};
 const replay=async()=>{
  const prior=await first(db,'SELECT * FROM system_operations WHERE id=?',guardId);
  if(!prior)return null;
  if(prior.actor_id!==a.id||prior.request_json!==JSON.stringify(request))fail('操作编号已用于其他匹配');
  const result=await first(db,bank?'SELECT order_id id FROM wholesale_operations WHERE id=?':'SELECT result_id id FROM execution_operations WHERE id=?',operationId);
  if(!result?.id)fail('未找到原匹配结果，请刷新核对');
  return {ok:true,id:result.id,replayed:true};
 };
 const prior=await replay();
 if(prior)return prior;
 const version=await financeClock(db),decision=await match(db,a,f,bankAccounts);
 if(!decision.canApply||!decision.candidates.some(c=>c.id===targetId)){
  const retry=await replay();
  if(retry)return retry;
  fail(decision.canApply?'目标不在当前可匹配范围，请重新核对':decision.message);
 }
 const guard=financeGuardSql(version);
 let sql=guard.sql+' AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)'+
  " AND NOT EXISTS(SELECT 1 FROM finance_access_modes WHERE user_id=? AND mode='scoped')";
 const args=[...guard.args,a.id,a.role,a.id];
 if(bank){
  sql+=" AND EXISTS(SELECT 1 FROM wholesale_customers WHERE id=? AND active=1 AND (?='' OR code=?))";
  args.push(targetId,f.customerCode,f.customerCode);
 }
 const statement=guardStatement(db,a,'finance.cashMatch',sql,args,guardId,request);
 const locked={prepare:q=>db.prepare(q),batch:statements=>db.batch([statement,...statements])};
 try{
  if(bank){
   const note=[reason,f.reference&&'订单 '+f.reference,f.feeAmount&&'手续费 '+f.feeAmount+' IDR',f.evidence].filter(Boolean).join(' · ');
   if(note.length>1000)fail('核对依据和到账凭据合计超过 1000 字，请缩短说明',400);
   return await mutateWholesale(locked,a,{action:'bankReceiptCreate',operationId,customerId:targetId,
    businessDate:f.date,amount:minor(f.amount)/100,bankAccount:f.accountId,reference:f.externalId,note});
  }
  const account=await first(db,'SELECT id FROM treasury_accounts WHERE account_ref=?',f.accountId);
  if(!account)fail('开时账户已变更，请重新核对');
  return await mutateTreasury(locked,a,{action:'collection',operationId,withdrawalId:targetId,destinationAccountId:account.id,
   businessDate:f.date,receivedAmount:f.amount,feeAmount:f.feeAmount,sourceAmount:major(minor(f.amount)+minor(f.feeAmount)),
   bankReference:f.externalId,evidence:f.evidence,reason});
 }catch(error){
  const retry=await replay();
  if(retry)return retry;
  throw error;
 }
}
