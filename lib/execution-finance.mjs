import {financialFollowups,adFunds,procurementWaiver} from './execution-followups.mjs';
import {linkedClear,treasurySnapshot,treasuryTasks} from './treasury.mjs';
import {qianyiShopDirectory,matchBudgetShop,requireQianyiShop,shopSnapshot,shopGuard} from './qianyi-shops.mjs';
import {executionActor,hasExecution,executionCapabilities,isDispatchCoordinator} from './execution-access.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {financeClock,financeGuardSql,assertFinanceOpen} from './finance-periods.mjs';
import {financeMode} from './finance-scope.mjs';
import {loadSalesFx} from './sales-fx.mjs';
export class ExecutionError extends Error {constructor(message,status=400){super(message);this.status=status;}}
const fail=(m,s=400)=>{throw new ExecutionError(m,s);};
const rows=async(db,s,a=[])=>{const res=await db.prepare(s).bind(...a).all();if(res.success!==true||!Array.isArray(res.results))fail('执行资金来源读取失败，请刷新',503);return res.results;};
const first=(db,s,a=[])=>db.prepare(s).bind(...a).first();
const stmt=(db,s,a=[])=>db.prepare(s).bind(...a);
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const text=(v,label='内容',max=600)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)fail(`请填写有效${label}`);return v.trim();};
const date=(v,future=false)=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||!future&&v>today())fail('日期无效');return v;};
const money=(v,zero=false)=>{if(!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(String(v??'')))fail('金额最多两位小数');const n=Math.round(Number(v)*100);if(!Number.isSafeInteger(n)||n<0||!zero&&!n)fail('金额须大于零');return n;};
const quantity=v=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<=0||n>1e7)fail('数量须为正整数');return n;};
const currencies=['CNY','IDR','MYR','THB','VND','PHP','USD'];
const currency=v=>{if(!currencies.includes(v))fail('币种无效');return v;};
export const executionScopes=['印尼','马来西亚','泰国','越南','菲律宾'].flatMap(site=>['TikTok','Shopee'].map(channel=>({site,channel})));
const scope=p=>{if(!executionScopes.some(s=>s.site===p.site&&s.channel===p.channel))fail('请选择五国十站点之一');return {site:p.site,channel:p.channel};};
const parse=r=>({...r,data:JSON.parse(r.data_json)});
const capFor=k=>({withdrawal:'withdrawals',balance:'withdrawals',procurement:'procurement',advertising:'advertising'})[k];
const sum=(es,action,key)=>es.filter(e=>e.action===action).reduce((n,e)=>n+Number(e.data[key]||0),0);
async function access(db,actor){const a=await executionActor(db,actor);if(a.role==='财务'&&await financeMode(db,a)==='scoped')fail('此工作区仅供总部财务',403);if(!['管理员','财务'].includes(a.role)&&!a.executionCapabilities.length)fail('未授予资金与采购执行权限',403);return a;}
const financial=a=>{if(a.role!=='财务')fail('实际收付款与资产核定由财务处理',403);};
const execute=(a,k)=>{if(!hasExecution(a,capFor(k)))fail('未授予本项执行权限',403);};
async function events(db,id){return (await rows(db,'SELECT * FROM execution_events WHERE record_id=? ORDER BY created_at,rowid',[id])).map(parse);}
const activeEvents=es=>es.filter(e=>!es.some(x=>x.action==='reverse'&&x.data.eventId===e.id));
function totals(r,es){const xs=activeEvents(es);return {receivedMinor:sum(xs,'receipt','sourceMinor'),paidMinor:sum(xs,'payment','amountMinor'),rechargedMinor:sum(xs,'recharge','amountMinor'),returnedMinor:sum(xs,'returnFunds','amountMinor'),assetQty:sum(xs,'asset','qty'),balanceMinor:r.kind==='balance'?r.data.amountMinor:0};}
async function bankDocument(db,a,r,eventId,kind,p,amount,cur,extra={}){
 const account=text(p.account,'公司账户'),reference=text(p.bankReference,'银行流水号',160),direction=kind==='platform_receipt'?'in':'out';
 if(p.actualConfirmed!==true)fail('请先核实实际银行流水');
 if(await first(db,"SELECT id FROM finance_documents d WHERE status='active' AND revision=(SELECT MAX(revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key) AND (json_extract(data_json,'$.bankReference')=? OR json_extract(data_json,'$.reference')=?)",[reference,reference]))fail('该银行流水已在资金账册登记，请核对，不能重复记账',409);
 return [stmt(db,'INSERT INTO execution_bank_refs VALUES(?,?,?,?)',[direction,account,reference,eventId]),stmt(db,'INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[eventId,kind,'EX-'+eventId,1,p.businessDate,r.data.supplier||r.actor_id,r.site,r.channel,cur,amount,'active',JSON.stringify({executionId:r.id,executionKind:r.kind,bankAccount:account,bankReference:reference,reference,...(r.data.shopId?{shopId:r.data.shopId,shopName:r.data.shopName,shop:r.data.shop,shopSource:'qianyi'}:{}),...(r.kind==='advertising'?{budgetLines:r.data.lines.map(l=>({lineId:l.id,budgetId:l.budgetId,shopId:l.shopId||null,shopName:l.shopName||l.shop,site:l.site,channel:l.channel,approvedMinor:l.amountMinor}))}:{}),category:r.kind==='advertising'?'advertising_advance':r.kind==='procurement'?'auxiliary_inventory':'platform_withdrawal',paymentType:r.kind==='advertising'?'advertising_advance':r.kind==='procurement'?'goods_advance':'platform_withdrawal',...extra}),text(p.evidence,'银行凭据'),text(p.reason||'按实际银行流水登记','核对说明'),a.id,new Date().toISOString()])];
}
async function adBudgets(db){return (await rows(db,"SELECT r.*,u.name,u.site FROM workplace_requests r JOIN users u ON u.id=r.user_id WHERE r.kind='expense' AND r.status='approved' AND json_extract(r.data_json,'$.category')='advertising' AND NOT EXISTS(SELECT 1 FROM workplace_request_cancellations c WHERE c.request_id=r.id)")).map(parse).filter(r=>r.data.budget?.approvedAmountMinor>0);}
async function budgetUsage(db){const records=(await rows(db,"SELECT * FROM execution_records WHERE kind='advertising' AND status NOT IN('cancelled','rejected')")).map(parse),es=(await rows(db,"SELECT * FROM execution_events WHERE action='recharge'")).map(parse);return records.flatMap(r=>r.data.lines.map(l=>({...l,amountMinor:r.status==='settled'?es.filter(e=>e.record_id===r.id&&e.data.lineId===l.id).reduce((n,e)=>n+e.data.amountMinor,0):l.amountMinor})));}
async function validateBudgetLines(db,lines,cur){
 if(!Array.isArray(lines)||!lines.length||lines.length>20)fail('请选择1至20份已批准广告预算');
 const budgets=await adBudgets(db),used=await budgetUsage(db),seen=new Set();
 const shops=await qianyiShopDirectory(db);
 return lines.map(l=>{const b=budgets.find(b=>b.id===l.budgetId);if(!b||seen.has(b.id)||b.data.currency!==cur)fail('预算无效、重复或币种不同');seen.add(b.id);const n=money(l.amount),reserved=used.filter(x=>x.budgetId===b.id).reduce((n,x)=>n+x.amountMinor,0);if(reserved+n>b.data.budget.approvedAmountMinor)fail('累计资金申请超过已批预算',409);const site=b.data.site||b.data.unit?.site||b.site,shop=matchBudgetShop(shops,b.data,site);if(!shop?.active)fail('预算店铺未匹配千易在用店铺，请运营核对店铺后重新申请');return {id:crypto.randomUUID(),budgetId:b.id,site,channel:shop.channel,...shopSnapshot(shop),account:b.data.budget.adAccount,amountMinor:n};});
}
export async function mutateExecution(db,actor,p){
 const a=await access(db,actor);await assertWritable(db);
 if(p.action==='refreshFx'){if(!['管理员','财务'].includes(a.role)&&!hasExecution(a,'withdrawals'))fail('无权刷新汇率',403);return {ok:true,fx:await loadSalesFx(db)};}
 const operationId=text(p.operationId,'操作编号',100),raw=JSON.stringify(p),old=await first(db,'SELECT * FROM execution_operations WHERE id=?',[operationId]);if(old){if(old.actor_id!==a.id||old.payload_json!==raw)fail('操作编号重复',409);return {ok:true,id:old.result_id,replayed:true};}
 const version=await financeClock(db),fg=financeGuardSql(version),now=new Date().toISOString();
 let statements=[],shopChecks=[],r,id=p.id||crypto.randomUUID(),detail={},action=p.action;
 if(action==='grant'){
  if(a.role!=='管理员')fail('仅管理员可授权',403);const user=await first(db,"SELECT * FROM users WHERE id=? AND role='海运' AND active=1",[p.userId]);if(!user||!Array.isArray(p.capabilities)||p.capabilities.some(x=>!executionCapabilities.includes(x)))fail('请选择有效海运负责人及权限');
  const reason=text(p.reason,'授权依据');id=user.id;statements.push(stmt(db,'DELETE FROM execution_grants WHERE user_id=?',[id]),...[...new Set(p.capabilities)].map(k=>stmt(db,'INSERT INTO execution_grants VALUES(?,?,?,?,?)',[id,k,a.id,reason,now])));
 }else if(action==='collection'){
  if(!isDispatchCoordinator(a)&&!['管理员','财务'].includes(a.role))fail('未授权回款跟进',403);const o=await first(db,'SELECT id,status FROM wholesale_orders WHERE id=?',[p.orderId]);if(!o||['pending','rejected','cancelled'].includes(o.status))fail('请选择有效印尼批发订单');const next=date(p.nextDate,true);if(next<today())fail('复查日期不能早于今天');id=o.id;statements.push(stmt(db,'INSERT INTO execution_collection_notes VALUES(?,?,?,?,?,?)',[crypto.randomUUID(),o.id,next,text(p.reason,'跟进事实与下一步'),a.id,now]));
 }else if(action==='create'){
  if(!capFor(p.kind))fail('申请类型无效');execute(a,p.kind);const when=date(p.businessDate);await assertFinanceOpen(db,when);const cur=currency(p.currency),reference=text(p.reference,'单据编号',120);let data={},s={site:'',channel:''};
  if(['withdrawal','balance'].includes(p.kind)){
   const shop=requireQianyiShop(await qianyiShopDirectory(db,{day:when}),p.shopId,p);s={site:shop.site,channel:shop.channel};shopChecks.push(shop);const n=money(p.amount,p.kind==='balance');data={...shopSnapshot(shop),amountMinor:n,evidence:text(p.evidence,'平台余额或提现凭据'),note:p.note?text(p.note):''};
   if(p.kind==='balance'){data.balanceAt=text(p.balanceAt||when+'T23:59:59+08:00','余额时点');if(!Number.isFinite(Date.parse(data.balanceAt))||Date.parse(data.balanceAt)>Date.now()||new Date(Date.parse(data.balanceAt)+8*3600000).toISOString().slice(0,10)!==when)fail('余额时点须为当日实际时点');}
   else {data.destination=text(p.destination,'提现目的账户');data.expectedDate=date(p.expectedDate,true);if(data.expectedDate<when)fail('预计到账不能早于提现');data.withdrawnAt=text(p.withdrawnAt,'提现时间');if(!Number.isFinite(Date.parse(data.withdrawnAt))||Date.parse(data.withdrawnAt)>Date.now()||new Date(Date.parse(data.withdrawnAt)+8*3600000).toISOString().slice(0,10)!==when)fail('提现时间与业务日期不符');}
  }else if(p.kind==='procurement'){
   if(!['中国',...new Set(executionScopes.map(s=>s.site))].includes(p.site))fail('目的国无效');s.site=p.site;
   data={supplier:text(p.supplier,'供应商'),warehouse:text(p.warehouse,'目的仓库'),purpose:text(p.purpose,'采购用途'),evidence:text(p.evidence,'报价依据'),lines:[]};
   if(!Array.isArray(p.lines)||!p.lines.length||p.lines.length>100)fail('请输入1至100项商品');
   data.lines=p.lines.map(l=>({id:crypto.randomUUID(),name:text(l.name,'商品名称'),category:text(l.category,'配件或挂饰分类'),qty:quantity(l.qty),unitMinor:money(l.unitPrice)}));data.amountMinor=data.lines.reduce((n,l)=>n+l.qty*l.unitMinor,0);if(!Number.isSafeInteger(data.amountMinor)||data.amountMinor>1e12)fail('采购金额过大');
  }else{
   const lines=await validateBudgetLines(db,p.lines,cur);shopChecks.push(...lines.map(l=>({id:l.shopId,site:l.site,channel:l.channel})));data={lines,amountMinor:lines.reduce((n,l)=>n+l.amountMinor,0),purpose:text(p.purpose,'申请说明'),destination:text(p.destination,'经办人收款账户')};
  }
  const status=['balance','withdrawal'].includes(p.kind)?'open':'submitted';r={id,kind:p.kind,reference,actor_id:a.id,...s,currency:cur,business_date:when,status,version:1,data};
  statements.push(stmt(db,'INSERT INTO execution_records VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?)',[id,p.kind,reference,a.id,s.site,s.channel,cur,when,status,JSON.stringify(data),now,now]));detail=data;p={...p,businessDate:when};
 }else{
  const rawRecord=await first(db,'SELECT * FROM execution_records WHERE id=?',[id]);if(!rawRecord)fail('单据不存在',404);r=parse(rawRecord);
  if(!['管理员','财务'].includes(a.role)&&!hasExecution(a,capFor(r.kind)))fail('单据不在授权范围',403);
  if(r.kind==='withdrawal'&&['receipt','receiptReport','reverse','cancel'].includes(action)&&(r.data.treasuryVersion||await first(db,"SELECT id FROM treasury_transactions WHERE json_extract(data_json,'$.withdrawalId')=? AND status NOT IN('cancelled','reversed')",[r.id])))fail('此单已进入归集链路，请从店铺资金的对应步骤处理');
  if(Number(p.version)!==r.version)fail('单据已更新，请刷新',409);const all=await events(db,id),es=activeEvents(all),t=totals(r,all),when=date(p.businessDate||today());p={...p,businessDate:when};await assertFinanceOpen(db,when);if(when<r.business_date)fail('处理日期不能早于单据');const correction=r.kind==='procurement'&&action==='reverse'&&['cancelled','rejected'].includes(r.status);
  if(['cancelled','rejected'].includes(r.status)&&!correction)fail('单据已关闭',409);
  const waiver=r.kind==='procurement'?procurementWaiver(es):null;
  if(['approve','pending'].includes(waiver)&&['payment','procurementBill'].includes(action))fail('存在无需付款核定，请先处理后再登记');
  const allocations=(amountMinor,direction,target)=>{
   if(r.kind!=='advertising')return undefined;
   const {lines,missing}=adFunds(r,es);
   if(!target&&missing.length)fail('请先核实历史拨款的店铺分配');
   if(p.allocations&&Object.keys(p.allocations).some(k=>!lines.some(l=>l.lineId===k)))fail('店铺分配行不属于本单');
   const values=Object.fromEntries(lines.map(l=>[l.lineId,lines.length===1?amountMinor:money(p.allocations?.[l.lineId]||0,true)]));
   if(Object.values(values).reduce((n,x)=>n+x,0)!==amountMinor)fail('各店铺分配之和须等于本笔实际金额');
   for(const l of lines){
    if(direction==='payment'&&values[l.lineId]+l.funded>l.budget)fail('店铺拨款超过该行预算');
    if(direction==='returnFunds'&&values[l.lineId]>l.available)fail('退回超过该店铺可退余额');
   }
   return values;
  };
  let status=r.status;
  if(['approve','reject'].includes(action)){
   if(!['procurement','advertising'].includes(r.kind)||r.status!=='submitted'||a.role!=='管理员'||a.id===r.actor_id)fail('申请须由另一位管理员审批',403);detail={reason:text(p.reason,'审批意见')};status=action==='approve'?'approved':'rejected';
  }else if(action==='cancel'){
   execute(a,r.kind);
   if(t.assetQty||es.some(e=>['ship','receive'].includes(e.action)))fail('已有履约事实，不能取消',409);
   if(r.kind==='procurement'&&(es.some(e=>e.action==='procurementBill')||await first(db,"SELECT id FROM finance_documents d WHERE kind IN ('supplier_bill','supplier_payment') AND json_extract(data_json,'$.executionId')=? AND status='active' AND revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key)",[id])))fail('已有采购应付或付款，请财务解除核销并更正资金凭证后再取消',409);
   if(t.receivedMinor||t.paidMinor||t.assetQty||es.some(e=>['ship','recharge','receiptReport'].includes(e.action)))fail('已有收付款或履约事实，不能取消',409);await assertFinanceOpen(db,r.business_date);detail={reason:text(p.reason,'取消原因')};status='cancelled';
  }else if(action==='receiptReport'){
   execute(a,r.kind);if(r.kind!=='withdrawal'||r.status==='complete')fail('仅未结清提现可登记到账凭据');detail={evidence:text(p.evidence,'到账凭据'),account:text(p.account,'实际到账账户'),amountMinor:money(p.amount),currency:currency(p.currency),note:text(p.reason,'到账说明')};status='receipt_pending';
  }else if(action==='receipt'){
   financial(a);if(r.kind!=='withdrawal')fail('仅提现可核实到账');const sourceMinor=money(p.sourceAmount),amountMinor=money(p.amount),cur=currency(p.currency);if(t.receivedMinor+sourceMinor>r.data.amountMinor)fail('累计核销超过本笔提现',409);
   const feeMinor=money(p.feeAmount||'0',true);if(cur===r.currency&&amountMinor+feeMinor!==sourceMinor)fail('同币种实收加手续费须等于本次提现核销金额');if(cur!==r.currency&&!p.reason)fail('换汇到账须填写实际换汇与差额依据');const eid=crypto.randomUUID();detail={eventId:eid,sourceMinor,amountMinor,currency:cur,feeMinor,account:p.account,bankReference:p.bankReference,evidence:p.evidence};statements.push(...await bankDocument(db,a,r,eid,'platform_receipt',p,amountMinor,cur,{sourceCurrency:r.currency,sourceAmountMinor:sourceMinor,feeMinor}));status=t.receivedMinor+sourceMinor===r.data.amountMinor?'complete':'open';
  }else if(action==='creditTerms'||action==='waiverRequest'||action==='waiverReview'){
   if(r.kind!=='procurement'||r.status!=='complete')fail('请先完成采购到仓及资产核定');
   if(when<es.filter(e=>e.action==='asset').at(-1)?.business_date)fail('核定日期不能早于资产确认');
   const evidence=text(p.evidence,'供应商凭据及核定依据');
   if(action==='creditTerms'){
    financial(a);const nextDate=date(p.nextDate,true);if(nextDate<when||waiver==='approve')fail('请核对约定付款日及付款义务');
    detail={nextDate,evidence,ownerId:a.id};
   }else{
    if(t.paidMinor||es.some(e=>e.action==='procurementBill')||waiver==='approve')fail('已有应付、付款或核定，不能重复豁免');
    if(action==='waiverRequest'){
     execute(a,r.kind);if(waiver==='pending')fail('已有待核申请');detail={evidence};
    }else{
     financial(a);const request=es.filter(e=>e.action==='waiverRequest').at(-1);
     if(waiver!=='pending'||request?.actor_id===a.id||!['approve','reject'].includes(p.decision)||when<request.business_date)fail('须由另一位财务独立核对申请');
     detail={eventId:request.id,decision:p.decision,evidence};
    }
   }
  }else if(action==='carryAdvance'||action==='assignAdvance'){
   financial(a);if(r.kind!=='advertising')fail('请选择广告备用金原单');
   const {missing,lines}=adFunds(r,es),evidence=text(p.evidence,'核对凭据');
   if(action==='assignAdvance'){
    const target=es.find(e=>e.id===p.eventId&&missing.includes(e.id));if(!target||when<target.business_date)fail('请核对未分配的历史流水');
    const split=allocations(target.data.amountMinor,target.action,target);
    if(missing.length===1&&lines.some(l=>l.available+split[l.lineId]*(target.action==='payment'?1:-1)<0))fail('分配后店铺余额不足');
    detail={eventId:target.id,evidence,allocations:split};
   }else{
    const nextDate=date(p.nextDate,true),nextMonth=new Date(Date.UTC(+when.slice(0,4),+when.slice(5,7),1)).toISOString().slice(0,7);
    const amountMinor=t.paidMinor-t.returnedMinor-t.rechargedMinor;
    if(!amountMinor||missing.length||nextDate.slice(0,7)!==nextMonth||nextDate<=today()||when<es.filter(e=>['payment','recharge','returnFunds'].includes(e.action)).at(-1)?.business_date)fail('请核对未处理余额、分店明细及下一期复查日期');
    if(!await first(db,"SELECT 1 FROM users u JOIN execution_grants g ON g.user_id=u.id WHERE u.id=? AND u.active=1 AND u.role='海运' AND g.capability='advertising'",[p.ownerId||'']))fail('请指定在职且已授权广告充值的经办人');
    detail={amountMinor,ownerId:p.ownerId,nextDate,evidence,lines};
   }
  }else if(action==='payment'){
   financial(a);if(!['procurement','advertising'].includes(r.kind)||!['approved','funded','executing','shipped','receiving','complete'].includes(r.status)||a.id===r.actor_id)fail('须先完成独立审批，再由财务付款',403);const amountMinor=money(p.amount);if(t.paidMinor+amountMinor>r.data.amountMinor)fail('累计付款超过批准金额',409);const eid=crypto.randomUUID();detail={eventId:eid,amountMinor,currency:r.currency,account:p.account,bankReference:p.bankReference,evidence:p.evidence};detail.allocations=allocations(amountMinor,'payment');statements.push(...await bankDocument(db,a,r,eid,'supplier_payment',p,amountMinor,r.currency,{allocations:detail.allocations}));if(['approved','funded'].includes(status))status='funded';
  }else if(action==='recharge'){
   execute(a,r.kind);if(r.kind!=='advertising'||!['funded','executing'].includes(status))fail('财务拨付后才可充值');const line=r.data.lines.find(l=>l.id===p.lineId);if(!line)fail('请选择预算店铺');const matched=line.shopId?line:matchBudgetShop(await qianyiShopDirectory(db),line,line.site);if(!matched)fail('历史充值行尚未匹配千易店铺，请先核对原预算');const identity=line.shopId?{shopId:line.shopId,shopName:line.shopName||line.shop,shop:line.shop}:shopSnapshot(matched);if(!es.some(e=>e.action==='payment')||when<es.filter(e=>e.action==='payment').at(-1).business_date)fail('充值日期不能早于拨款');const amountMinor=money(p.amount),already=es.filter(e=>e.action==='recharge'&&e.data.lineId===line.id).reduce((n,e)=>n+e.data.amountMinor,0);if(already+amountMinor>line.amountMinor||t.rechargedMinor+amountMinor+t.returnedMinor>t.paidMinor)fail('充值超出预算行或已拨资金',409);
   const distribution=adFunds(r,es);if(distribution.missing.length||distribution.lines.find(l=>l.lineId===line.id).available<amountMinor)fail('请先核实该店铺可用拨款，不能跨店充值');
   const transaction=text(p.transaction,'平台充值流水号');if((await rows(db,"SELECT data_json FROM execution_events WHERE action='recharge'")).some(e=>JSON.parse(e.data_json).transaction===transaction&&JSON.parse(e.data_json).account===line.account))fail('充值流水已登记',409);
   detail={lineId:line.id,...identity,amountMinor,currency:r.currency,site:line.site,channel:line.channel,account:line.account,transaction,evidence:text(p.evidence,'充值凭据')};status=t.rechargedMinor+amountMinor+t.returnedMinor===r.data.amountMinor?(t.returnedMinor?'settled':'complete'):'executing';
  }else if(action==='returnFunds'){
   financial(a);if(r.kind!=='advertising')fail('仅广告备用金可退回');const amountMinor=money(p.amount);if(amountMinor>t.paidMinor-t.rechargedMinor-t.returnedMinor)fail('退回超过经办人剩余资金');
   // Returning an advance reverses the payment cash effect; it is not sales income.
   const eid=crypto.randomUUID();detail={eventId:eid,amountMinor,currency:r.currency,evidence:text(p.evidence,'退回凭据')};if(when<es.filter(e=>['payment','recharge'].includes(e.action)).at(-1)?.business_date)fail('退回不能早于拨款或充值');detail.allocations=allocations(amountMinor,'returnFunds');const bank=await bankDocument(db,a,r,eid,'supplier_payment',p,amountMinor,r.currency,{effect:-1,advanceReturn:true,allocations:detail.allocations});bank[0]=stmt(db,'INSERT INTO execution_bank_refs VALUES(?,?,?,?)',['in',p.account,p.bankReference,eid]);statements.push(...bank);status=t.rechargedMinor+t.returnedMinor+amountMinor===t.paidMinor?'settled':'executing';
  }else if(action==='procurementBill'){
   financial(a);if(r.kind!=='procurement'||!['approved','funded','shipped','receiving','complete'].includes(status))fail('先审批采购，再核对真实供应商账单');const amountMinor=money(p.amount),billed=sum(es,'procurementBill','amountMinor');if(billed+amountMinor>r.data.amountMinor)fail('累计供应商应付超过批准采购额');const ref=text(p.invoiceReference,'供应商账单编号');if(await first(db,"SELECT id FROM finance_documents d WHERE kind='supplier_bill' AND status='active' AND revision=(SELECT MAX(revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key) AND counterparty=? AND json_extract(data_json,'$.reference')=?",[r.data.supplier,ref]))fail('供应商账单已登记',409);const eid=crypto.randomUUID();detail={eventId:eid,amountMinor,currency:r.currency,reference:ref,evidence:text(p.evidence,'实际账单与验收依据')};
   statements.push(stmt(db,'INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[eid,'supplier_bill','EX-'+eid,1,when,r.data.supplier,r.site,'',r.currency,amountMinor,'active',JSON.stringify({executionId:r.id,executionKind:'procurement',reference:ref,category:'auxiliary_inventory',billType:'auxiliary_goods',matchStatus:'matched'}),detail.evidence,text(p.reason,'核实依据'),a.id,now]));
  }else if(action==='ship'){
   execute(a,r.kind);if(r.kind!=='procurement'||!['approved','funded'].includes(status))fail('采购审批后方可登记发货');detail={tracking:text(p.tracking,'运单号'),carrier:text(p.carrier,'承运商'),warehouse:r.data.warehouse,evidence:text(p.evidence,'发货凭据')};status='shipped';
  }else if(action==='receive'){
   execute(a,r.kind);if(r.kind!=='procurement'||!['shipped','receiving'].includes(status))fail('仅已发货采购可登记到仓');const sh=es.find(e=>e.action==='ship');if(!sh||when<sh.business_date)fail('到仓不能早于发货');const l=r.data.lines.find(l=>l.id===p.lineId);if(!l)fail('商品明细无效');const qty=quantity(p.qty),received=es.filter(e=>e.action==='receive'&&e.data.lineId===l.id).reduce((n,e)=>n+e.data.qty,0);if(received+qty>l.qty)fail('实收超过采购数量');const sku=text(p.sku,'目的国SKU',100).toUpperCase();if(!/^[A-Z0-9][A-Z0-9_-]{1,99}$/.test(sku))fail('SKU请使用字母、数字、横线');if(await first(db,'SELECT sku FROM sku_settings WHERE sku=?',[sku]))fail('该SKU已属于现有包类商品，请使用辅助商品独立SKU');const product=await first(db,'SELECT * FROM auxiliary_products WHERE sku=?',[sku]);if(product&&(product.name!==l.name||product.category!==l.category))fail('SKU已被其他辅助商品使用');detail={lineId:l.id,qty,sku,name:l.name,category:l.category,warehouse:r.data.warehouse,evidence:text(p.evidence,'签收与清点凭据')};status='receiving';
  }else if(action==='asset'){
   financial(a);if(r.kind!=='procurement')fail('仅采购可确认资产');const receipt=es.find(e=>e.action==='receive'&&e.id===p.receiptId);if(!receipt||es.some(e=>e.action==='asset'&&e.data.receiptId===receipt.id))fail('到仓记录不存在或已入资产',409);if(when<receipt.business_date)fail('资产确认不能早于到仓');if(receipt.actor_id===a.id)fail('收货与资产核定须独立',403);const d=receipt.data,valueMinor=money(p.value,true);detail={...d,receiptId:receipt.id,valueMinor,currency:r.currency,evidence:text(p.evidence,'采购成本及费用核定依据')};
   const product=await first(db,'SELECT * FROM auxiliary_products WHERE sku=?',[d.sku]);if(product&&(product.name!==d.name||product.category!==d.category))fail('SKU已被其他商品使用',409);if(await first(db,'SELECT sku FROM sku_settings WHERE sku=?',[d.sku]))fail('SKU与包类商品冲突');
   statements.push(stmt(db,'INSERT INTO auxiliary_products VALUES(?,?,?,?,?) ON CONFLICT(sku) DO NOTHING',[d.sku,d.name,d.category,a.id,now]),stmt(db,'INSERT INTO auxiliary_stock VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),r.id,d.lineId,d.sku,d.warehouse,r.site,d.qty,valueMinor,r.currency,receipt.id,when,a.id,now]));status=t.assetQty+d.qty===r.data.lines.reduce((n,l)=>n+l.qty,0)?'complete':'receiving';
  }else if(action==='reverse'){
   financial(a);const e=es.find(e=>e.id===p.eventId);if(!e||!['receipt','payment','procurementBill'].includes(e.action))fail('请选择未冲销的收付款');if(when<e.business_date)fail('更正日期不能早于原资金事实');if(e.action==='payment'&&es.some(x=>['recharge','returnFunds','ship','receive','asset'].includes(x.action)))fail('已有后续履约，不能撤销原资金事实，请走退款核对');const doc=await first(db,"SELECT * FROM finance_documents WHERE id=?",[e.data.eventId]);if(!doc||doc.status!=='active'||JSON.parse(doc.data_json).executionId!==r.id||await first(db,'SELECT id FROM finance_documents WHERE kind=? AND business_key=? AND revision>?',[doc.kind,doc.business_key,doc.revision]))fail('原资金凭据不存在或已经更正');await assertFinanceOpen(db,doc.business_date);if(await first(db,"SELECT d.id FROM finance_documents d WHERE kind LIKE '%allocation' AND status='active' AND revision=(SELECT MAX(revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key) AND (json_extract(data_json,'$.cashKey')=? OR json_extract(data_json,'$.debtKey')=?)",[doc.business_key,doc.business_key]))fail('已核销的到账，请先在财务端撤销关联核销');
   detail={eventId:e.id,reason:text(p.reason,'冲销原因')};statements.push(stmt(db,'DELETE FROM execution_bank_refs WHERE event_id=?',[e.data.eventId]),stmt(db,'INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),doc.kind,doc.business_key,doc.revision+1,doc.business_date,doc.counterparty,doc.site,doc.channel,doc.currency,doc.amount_minor,'void',doc.data_json,doc.evidence,detail.reason,a.id,now]));status=correction?r.status:e.action==='receipt'?'open':e.action==='payment'?(t.paidMinor>e.data.amountMinor?'funded':'approved'):status;
  }else fail('操作无效');
  statements.push(stmt(db,'UPDATE execution_records SET status=?,version=version+1,updated_at=? WHERE id=?',[status,now,id]));
 }
 if(!['grant','collection'].includes(action))statements.push(stmt(db,'INSERT INTO execution_events VALUES(?,?,?,?,?,?,?)',[crypto.randomUUID(),id,action,a.id,p.businessDate||today(),JSON.stringify(detail),now]));
 statements.push(stmt(db,'INSERT INTO execution_operations VALUES(?,?,?,?)',[operationId,a.id,raw,id]),stmt(db,'INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)',[crypto.randomUUID(),'execution.'+action,'执行与财务',id,JSON.stringify({action,reason:p.reason||'',capabilities:p.capabilities||[],version:r?.version}),a.id,a.name,now]));
 await atomicBatch(db,[guardStatement(db,a,'execution.'+action,fg.sql+" AND NOT EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)",[...fg.args,a.id,a.role]),...shopChecks.map(s=>{const g=shopGuard(s);return guardStatement(db,a,'execution.shop',g.sql,g.args);}),...statements]);return {ok:true,id};
}
export function fxMonitor(snapshots,now=Date.now()){
 const quotes=snapshots.map(s=>({...s,rates:JSON.parse(s.rates_json)})).filter(s=>Date.parse(s.effective_at)<=now).sort((a,b)=>a.effective_at.localeCompare(b.effective_at)),latest=quotes.at(-1),fresh=latest&&now-Date.parse(latest.effective_at)<=36*3600000;
 return ['IDR','MYR','THB','VND','PHP','USD'].map(cur=>{const rate=latest?.rates[cur]>0?1/latest.rates[cur]:null;const windows=[7,30].map(days=>{const target=latest?Date.parse(latest.effective_at)-days*86400000:0,old=quotes.filter(s=>Date.parse(s.effective_at)<=target&&target-Date.parse(s.effective_at)<=2*86400000&&s.rates[cur]>0).at(-1),change=old&&rate!=null?(rate/(1/old.rates[cur])-1)*100:null;return {days,from:old?.effective_at||null,change:change==null?null:Math.round(change*100)/100,alert:!!fresh&&change!=null&&Math.abs(change)>=2};});return {currency:cur,rate,at:latest?.effective_at||null,stale:!fresh,windows,points:quotes.filter(q=>now-Date.parse(q.effective_at)<32*86400000&&q.rates[cur]>0).map(q=>({date:q.effective_at.slice(0,10),rate:1/q.rates[cur]}))};});
}
function shopFunds(records,balances){
 const grouped=new Map(),get=(identity,site,channel,currency)=>{
  const shopId=identity.shopId||null,key=JSON.stringify([shopId,site,channel,currency]);
  if(!grouped.has(key))grouped.set(key,{shopId,shopName:shopId?(identity.shopName||identity.shop||shopId):'历史店铺待核对',site,channel,currency,balanceReported:false,pendingMinor:null,inTransitMinor:0,receivedMinor:0,rechargedMinor:0});
  return grouped.get(key);
 };
 for(const b of balances)Object.assign(get(b.data,b.site,b.channel,b.currency),{balanceReported:true,pendingMinor:b.pendingMinor,balanceDate:b.business_date,reconciliationNeeded:b.reconciliationNeeded});
 for(const r of records){
  if(r.kind==='withdrawal'){
   get(r.data,r.site,r.channel,r.currency).inTransitMinor+=r.data.amountMinor-r.receivedMinor;
   for(const e of activeEvents(r.events))if(e.action==='receipt')get(r.data,r.site,r.channel,e.data.currency).receivedMinor+=e.data.amountMinor;
  }
  if(r.kind==='advertising')for(const e of activeEvents(r.events))if(e.action==='recharge'){
   const line=r.data.lines.find(l=>l.id===e.data.lineId)||{},identity=e.data.shopId?e.data:line;
   get(identity,e.data.site,e.data.channel,e.data.currency||r.currency).rechargedMinor+=e.data.amountMinor;
  }
 }
 return [...grouped.values()];
}
export async function executionFinanceSummary(db,{to=today()}={}){
 const rs=(await rows(db,'SELECT * FROM execution_records WHERE business_date<=?',[to])).map(parse),es=(await rows(db,'SELECT * FROM execution_events WHERE business_date<=? ORDER BY created_at,rowid',[to])).map(parse),assets=await rows(db,'SELECT s.*,p.name,p.category FROM auxiliary_stock s JOIN auxiliary_products p ON p.sku=s.sku WHERE s.business_date<=?',[to]);
 const cancelled=new Map(rs.filter(r=>r.kind==='withdrawal'&&es.some(e=>e.record_id===r.id&&e.action==='cancel')).map(r=>[r.id,r]));
 const restored=rs.filter(b=>b.kind==='balance'&&b.reference.startsWith('CLEAR-')&&cancelled.has(b.reference.slice(6))&&linkedClear(b,cancelled.get(b.reference.slice(6))));
 const out=[];for(const r of rs){if(restored.includes(r))continue;const re=es.filter(e=>e.record_id===r.id),cancel=re.some(e=>['cancel','reject'].includes(e.action));if(cancel)continue;out.push({...r,...totals(r,re),events:re});}
 const balances=new Map();for(const r of out.filter(r=>r.kind==='balance').sort((a,b)=>Date.parse(a.data.balanceAt)-Date.parse(b.data.balanceAt)||a.created_at.localeCompare(b.created_at)))balances.set(JSON.stringify([r.site,r.channel,r.data.shopId||null,r.currency]),r);
 const currencies={};const bucket=cur=>currencies[cur]||=( {currency:cur,pendingWithdrawalMinor:0,unassignedPendingWithdrawalMinor:0,inTransitMinor:0,receivedMinor:0,advanceMinor:0,procurementPaidMinor:0,assetMinor:0});
 for(const r of balances.values()){const after=out.filter(w=>w.kind==='withdrawal'&&w.site===r.site&&w.channel===r.channel&&(w.data.shopId||null)===(r.data.shopId||null)&&w.currency===r.currency&&Date.parse(w.data.withdrawnAt)>Date.parse(r.data.balanceAt)).reduce((n,w)=>n+w.data.amountMinor,0);r.pendingMinor=Math.max(0,r.data.amountMinor-after);r.restoredAfterCancel=restored.some(b=>b.data.shopId===r.data.shopId&&b.currency===r.currency&&Date.parse(b.data.balanceAt)>Date.parse(r.data.balanceAt));
 r.reconciliationNeeded=r.restoredAfterCancel||after>r.data.amountMinor;bucket(r.currency)[r.data.shopId?'pendingWithdrawalMinor':'unassignedPendingWithdrawalMinor']+=r.pendingMinor;}
 for(const r of out){const b=bucket(r.currency);if(r.kind==='withdrawal')b.inTransitMinor+=r.data.amountMinor-r.receivedMinor;if(r.kind==='advertising')b.advanceMinor+=r.paidMinor-r.rechargedMinor-r.returnedMinor;if(r.kind==='procurement')b.procurementPaidMinor+=r.paidMinor;for(const e of activeEvents(r.events))if(e.action==='receipt')bucket(e.data.currency).receivedMinor+=e.data.amountMinor;}
 for(const s of assets)bucket(s.currency).assetMinor+=s.value_minor;
 const operational=rs.filter(r=>['procurement','advertising'].includes(r.kind)).map(r=>{
  const record=out.find(x=>x.id===r.id);if(record)return record;
  return {...r,events:es.filter(e=>e.record_id===r.id)};
 });
 const followups=await financialFollowups(db,operational,to);
 const treasury=await treasurySnapshot(db,{to});return {followups,currencies:Object.values(currencies),balances:[...balances.values()],records:out,assets,shops:shopFunds(out,[...balances.values()]),treasury:{accounts:treasury.accounts,balances:treasury.balances,fx:treasury.fx,transactions:treasury.transactions}};
}
export async function executionFinanceFollowups(db,{to=today()}={}){return (await executionFinanceSummary(db,{to})).followups.filter(r=>r.issue);}
export async function readExecution(db,actor){
 const a=await access(db,actor),summary=await executionFinanceSummary(db),allowed=k=>['管理员','财务'].includes(a.role)||hasExecution(a,capFor(k));
 const records=(await rows(db,'SELECT r.*,u.name owner FROM execution_records r JOIN users u ON u.id=r.actor_id ORDER BY r.created_at DESC,r.id')).map(parse).filter(r=>allowed(r.kind));
 const es=(await rows(db,'SELECT * FROM execution_events ORDER BY created_at,rowid')).map(parse);for(const r of records){r.events=es.filter(e=>e.record_id===r.id);Object.assign(r,totals(r,r.events));r.financial=summary.followups.find(x=>x.id===r.id);}
 const shops=await qianyiShopDirectory(db),budgets=allowed('advertising')?await adBudgets(db):[],used=await budgetUsage(db);
 const fx=allowed('withdrawal')?fxMonitor(await rows(db,'SELECT * FROM sales_fx_snapshots')):[];
 const collections=isDispatchCoordinator(a)||['管理员','财务'].includes(a.role)?await rows(db,`SELECT o.id,o.order_no,o.due_date,o.total_amount,o.cancelled_amount,o.status,c.company_short_name,c.name,COALESCE((SELECT SUM(CASE WHEN kind IN ('receipt','refund_void') THEN amount WHEN kind IN ('receipt_void','receipt_unallocate','refund') THEN -amount ELSE 0 END) FROM wholesale_finance_entries WHERE order_id=o.id),0) paid,(SELECT next_date FROM execution_collection_notes WHERE order_id=o.id ORDER BY created_at DESC,rowid DESC LIMIT 1) next_date,(SELECT note FROM execution_collection_notes WHERE order_id=o.id ORDER BY created_at DESC,rowid DESC LIMIT 1) note FROM wholesale_orders o JOIN wholesale_customers c ON c.id=o.customer_id WHERE o.status NOT IN('pending','rejected','cancelled') ORDER BY o.due_date,o.order_no`):[];
 const adSpend=allowed('advertising')?await rows(db,`SELECT c.shop_id shopId,c.currency,c.from_date start,c.to_date end,c.amount_minor amountMinor FROM store_cost_statements c WHERE c.category='ads' AND c.status='reviewed' AND c.revision=(SELECT MAX(x.revision) FROM store_cost_statements x WHERE x.statement_key=c.statement_key) AND c.to_date>=? ORDER BY c.to_date DESC`,[today().slice(0,7)+'-01']):[];
 const handlers=allowed('advertising')?await rows(db,"SELECT u.id,u.name FROM users u JOIN execution_grants g ON g.user_id=u.id WHERE u.active=1 AND u.role='海运' AND g.capability='advertising'"):[];return {handlers,adSpend,collections,actor:a,scopes:executionScopes,shops,currencies,records,shopFunds:allowed('balance')?summary.shops:[],budgets:budgets.map(b=>{const site=b.data.site||b.data.unit?.site||b.site,shop=matchBudgetShop(shops,b.data,site);return {id:b.id,owner:b.name,site,channel:b.data.channel,shop:shop?.name||b.data.shop,shopId:shop?.id||null,shopReady:!!shop?.active,account:b.data.budget.adAccount,currency:b.data.currency,approvedMinor:b.data.budget.approvedAmountMinor,remainingMinor:b.data.budget.approvedAmountMinor-used.filter(l=>l.budgetId===b.id).reduce((n,l)=>n+l.amountMinor,0)};}),fx,assets:allowed('procurement')?summary.assets:[],balances:allowed('balance')?summary.balances:[],summary:['管理员','财务'].includes(a.role)?summary.currencies:[],grantUsers:a.role==='管理员'?await rows(db,"SELECT u.id,u.name,g.capability FROM users u LEFT JOIN execution_grants g ON g.user_id=u.id WHERE u.role='海运' AND u.active=1"):[]};
}
export async function executionTasks(db,actor){
 let a;try{a=await access(db,actor);}catch{return [];}
 const data=await readExecution(db,a),tasks=[],add=(id,title,detail,level='amber',tab='execution-finance')=>tasks.push({taskKey:'execution:'+id,tab,entity:id,title,detail,level});
 for(const r of data.records){
  const f=r.financial;
  if(f?.issue){
   if(a.role!=='海运'||a.id===f.ownerId)add(r.id,f.issue,r.reference+' · '+(f.advance!=null?(f.advance/100).toFixed(2)+' '+r.currency+' · ':'')+f.due+' 复查',f.due<=today()?'red':'amber');
   continue;
  }
  if(['cancelled','rejected','complete','settled'].includes(r.status))continue;if(a.role==='管理员'&&r.status==='submitted')add(r.id,'审批'+(r.kind==='procurement'?'辅助商品采购':'广告资金申请'),r.reference);if(a.role==='财务'&&(r.status==='receipt_pending'&&!r.data.treasuryVersion||['approved','funded','receiving'].includes(r.status)))add(r.id,'核对资金与资产',r.reference);if(r.kind==='withdrawal'&&r.status==='open'&&r.data.expectedDate<today()&&r.receivedMinor<r.data.amountMinor)add(r.id,'跟进店铺归集到账',(r.data.shopName||'历史店铺待核对')+' · '+r.site+' · '+r.channel+' · '+r.reference,'red');}
 if(hasExecution(a,'withdrawals')||a.role==='财务'){for(const b of data.balances.filter(b=>b.restoredAfterCancel||b.pendingMinor>0&&Date.parse(today())-Date.parse(b.business_date)>=7*86400000))add('shop:'+b.data.shopId,'复查店铺留存余额',(b.data.shopName||b.reference)+' · '+b.currency);for(const f of data.fx)for(const w of f.windows)if(w.alert)add(f.currency+w.days,'复查汇率变动',`${f.currency} / CNY · ${w.days}天 ${w.change}%`);}
 for(const o of data.collections||[])if(o.next_date&&o.next_date<=today())add(o.id,'复查客户回款跟进',o.order_no+' · '+o.note,'amber','execution-finance');
 if(hasExecution(a,'withdrawals')||a.role==='财务')tasks.push(...await treasuryTasks(db,a));return tasks;
}

export async function executionAdvertising(db,actor,input={}){
 const a=await access(db,actor);if(!['管理员','财务'].includes(a.role)&&!hasExecution(a,'advertising'))fail('未授权广告对比',403);scope(input);
 const {salesFactStatements}=await import('./sales-facts.mjs'),{buildAdvertisingTrend}=await import('./advertising-trend-model.mjs');
 const to=new Date(Date.now()-86400000+7*3600000).toISOString().slice(0,10),from=new Date(Date.parse(to)-29*86400000).toISOString().slice(0,10);
 const [sales,spend,coverage]=(await db.batch(salesFactStatements(db,from,to))).map(r=>r.results||[]);
 const comparison=executionScopes.flatMap(s=>{const d=buildAdvertisingTrend({sales,spend,coverage},{...s,from,to,today:today()});return (d.currencies.length?d.currencies:['—']).map(currency=>{let cost=0,revenue=0,days=0,knownCost=0,knownDays=0;for(const day of d.days){const entries=day.entries.filter(e=>e.currency===currency),ad=entries.length&&entries.every(e=>e.complete&&!e.repeated&&e.amount!=null)?entries:[],rr=sales.filter(r=>r.date===day.date&&r.site===s.site&&r.channel===s.channel&&r.currency===currency);if(ad.length){const n=ad.reduce((n,e)=>n+e.amount,0);knownCost+=n;knownDays++;if(day.salesComplete&&rr.length&&rr.every(r=>!r.revenueMissing&&r.revenue!=null)){cost+=n;revenue+=rr.reduce((n,r)=>n+r.revenue,0);days++;}}}return {...s,currency,knownCost:knownDays?knownCost:null,knownDays,comparableDays:days,ratio:cost>0?revenue/cost:null};});});
 const report=buildAdvertisingTrend({sales,spend,coverage},{...input,from,to,today:today()});
 return {from,to,comparison,rows:report.days.flatMap(d=>{const ss=sales.filter(s=>s.date===d.date&&s.site===input.site&&s.channel===input.channel),cs=[...new Set([...d.entries.map(e=>e.currency),...ss.map(s=>s.currency)])];return (cs.length?cs:['—']).map(currency=>{const entries=d.entries.filter(e=>e.currency===currency),s=ss.filter(s=>s.currency===currency),ads=entries.length&&entries.every(e=>e.complete&&!e.repeated&&e.amount!=null)?entries.reduce((n,e)=>n+e.amount,0):null,revenue=s.length&&d.salesComplete&&s.every(e=>!e.revenueMissing&&e.revenue!=null)?s.reduce((n,e)=>n+e.revenue,0):null;return {date:d.date,currency,adCost:ads,revenue};});})};
}
