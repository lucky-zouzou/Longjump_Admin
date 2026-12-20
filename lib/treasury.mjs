import {executionActor,hasExecution} from './execution-access.mjs';
import {financeMode} from './finance-scope.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {financeClock,financeGuardSql,assertFinanceOpen} from './finance-periods.mjs';
import {qianyiShopDirectory,requireQianyiShop,shopSnapshot,shopGuard} from './qianyi-shops.mjs';
export class TreasuryError extends Error {constructor(message,status=400){super(message);this.status=status;}}
const fail=(message,status=400)=>{throw new TreasuryError(message,status);};
const rows=async(db,q,a=[])=>{const r=await db.prepare(q).bind(...a).all();if(r.success!==true||!Array.isArray(r.results))fail('资金来源读取失败，请重试',503);return r.results;};
const one=(db,q,a=[])=>db.prepare(q).bind(...a).first();
const sql=(db,q,a=[])=>db.prepare(q).bind(...a);
const parse=r=>({...r,data:JSON.parse(r.data_json)});
export const treasuryDay=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const text=(v,label,max=300)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)fail('请填写有效'+label);return v.trim();};
const date=(v,future=false)=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||!future&&v>treasuryDay())fail('日期无效');return v;};
const amount=(v,zero=false)=>{if(!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(String(v??'')))fail('金额须为非负数，最多两位小数');const n=Math.round(Number(v)*100);if(!Number.isSafeInteger(n)||!zero&&n<=0)fail('金额须大于零');return n;};
const currencies=['CNY','IDR','MYR','THB','VND','PHP','USD'];
const currency=v=>{if(!currencies.includes(v))fail('币种无效');return v;};
const live=t=>!['cancelled','reversed'].includes(t.status);
const receiptDate=t=>t.kind==='transfer'&&t.data.arrivedDate?t.data.arrivedDate:t.business_date;
const id=()=>crypto.randomUUID();
async function actorFor(db,actor){const a=await executionActor(db,actor);if(a.role==='财务'&&await financeMode(db,a)==='scoped')fail('仅总部财务可核对归集资金',403);if(!['财务','管理员'].includes(a.role)&&!hasExecution(a,'withdrawals'))fail('未授予店铺资金权限',403);return a;}
const financial=a=>{if(a.role!=='财务')fail('此操作由财务处理',403);};
const execute=a=>{if(!hasExecution(a,'withdrawals'))fail('未授予店铺资金执行权限',403);};
const activeDocs=rs=>[...rs.reduce((m,r)=>{const k=r.kind+'|'+r.business_key;if(!m.has(k)||m.get(k).revision<r.revision)m.set(k,r);return m;},new Map()).values()].filter(r=>r.status==='active');
const consumed=(d,docs)=>docs.filter(x=>x.kind==='platform_allocation'&&x.data[d.kind==='platform_receipt'?'cashKey':'debtKey']===d.business_key).reduce((n,x)=>n+(d.kind==='platform_receipt'&&x.data.treasuryAllocation?x.data.cashUsedMinor:x.amount_minor)*(x.data.effect===-1?-1:1),0);
function distribute(total,weights){const all=weights.reduce((a,b)=>a+b,0);let assigned=0;return weights.map((w,i)=>{const n=i===weights.length-1?total-assigned:Number(BigInt(total)*BigInt(w)/BigInt(all));assigned+=n;return n;});}
export function linkedClear(b,r){
 return b.kind==='balance'&&b.reference==='CLEAR-'+r.id&&b.data.amountMinor===0&&b.currency===r.currency&&b.data.shopId===r.data.shopId&&b.data.balanceAt===r.data.withdrawnAt&&(b.data.clearWithdrawalId===r.id||b.data.note==='经办人按店铺凭据确认本次全部提完');
}
export async function treasurySnapshot(db,{to=treasuryDay()}={}){
 const [accounts,raw,uses,corrections,requests]=await Promise.all([rows(db,'SELECT * FROM treasury_accounts ORDER BY created_at,id'),rows(db,'SELECT * FROM treasury_transactions WHERE business_date<=? ORDER BY created_at,id',[to]),rows(db,'SELECT * FROM treasury_uses'),rows(db,"SELECT transaction_id,action,business_date FROM treasury_events WHERE action IN ('cancel','reverse') AND business_date>?",[to]),rows(db,"SELECT e.record_id,e.data_json FROM execution_events e JOIN execution_records r ON r.id=e.record_id WHERE r.kind='withdrawal' AND e.action='create' AND r.business_date<=?",[to])]);
 const correctionById=new Map(corrections.map(e=>[e.transaction_id,e])),requestById=new Map(requests.map(e=>[e.record_id,JSON.parse(e.data_json)]));
 for(const txn of raw){
  // A correction is effective on its own day. Keep its reference separately for historical views.
  const change=correctionById.get(txn.id);
  if(change){txn.latestCorrection={date:change.business_date,status:txn.status};txn.status=change.action==='reverse'?'confirmed':'reported';
   if(change.action==='cancel'&&txn.kind==='transfer'&&!JSON.parse(txn.data_json).arrivalEvidence)txn.status='pending';
  }
  if(txn.kind==='collection'){
   const data=JSON.parse(txn.data_json),requested=requestById.get(data.withdrawalId),actual=accounts.find(x=>x.id===txn.destination_account_id);
   const requestedId=requested?.destinationAccountId||data.requestedAccountId||null;
   Object.assign(data,{requestedAccountId:requestedId,requestedAccountName:requested?.destination||data.requestedAccountName||'',actualAccountId:txn.destination_account_id,actualAccountName:actual?.name||data.actualAccountName||'',accountVariance:!!requestedId&&requestedId!==txn.destination_account_id});
   txn.data_json=JSON.stringify(data);
  }
 }
 // A later bank arrival must not turn an earlier cutoff's in-transit funds into bank cash.
 // Verified evidence can substantiate an earlier business day; actual arrival cannot.
 const transactions=raw.map(parse).map(t=>t.kind==='transfer'&&['reported','confirmed'].includes(t.status)&&receiptDate(t)>to?{...t,status:'pending'}:t),byId=new Map(transactions.map(t=>[t.id,t])),lots=[];
 for(const t of transactions.filter(t=>t.status==='confirmed'))for(const [i,l] of t.data.lines.entries()){
  const spent=uses.filter(u=>u.source_id===t.id&&u.source_line===i&&byId.has(u.transaction_id)&&live(byId.get(u.transaction_id)));
  const reserved=spent.filter(u=>byId.get(u.transaction_id).status!=='confirmed').reduce((n,u)=>n+u.amount_minor,0),used=spent.filter(u=>byId.get(u.transaction_id).status==='confirmed').reduce((n,u)=>n+u.amount_minor,0);
  lots.push({...l,id:t.id+':'+i,transactionId:t.id,line:i,accountId:t.destination_account_id,currency:t.target_currency,businessDate:receiptDate(t),reference:t.reference,balanceMinor:l.amountMinor-used,availableMinor:l.amountMinor-used-reserved,reservedMinor:reserved});
 }
 const grouped=new Map();for(const l of lots){const k=l.accountId+'|'+l.currency;if(!grouped.has(k))grouped.set(k,{accountId:l.accountId,currency:l.currency,balanceMinor:0,availableMinor:0,reservedMinor:0});const b=grouped.get(k);for(const n of ['balanceMinor','availableMinor','reservedMinor'])b[n]+=l[n];}
 const converted=transactions.filter(t=>t.kind==='conversion'&&t.status==='confirmed');
 const fx=currencies.filter(c=>c!=='CNY').map(cur=>({currency:cur,windows:[7,30].map(days=>{const xs=converted.filter(t=>t.currency===cur&&Date.parse(to)-Date.parse(t.business_date)<days*86400000),source=xs.reduce((n,t)=>n+t.source_minor,0),net=xs.reduce((n,t)=>n+t.target_minor,0),gross=xs.reduce((n,t)=>n+t.target_minor+t.fee_minor,0);return {days,count:xs.length,rate:source?gross/source:null,netRate:source?net/source:null};})}));
 return {accounts,transactions,uses,lots,balances:[...grouped.values()],fx};
}
async function sourceWithdrawals(db,filter=null){
 const where=filter?' AND '+filter.sql:'',args=filter?.args||[];
 const [rs,es]=await Promise.all([
  rows(db,`SELECT r.*,u.name owner,(SELECT data_json FROM execution_events e WHERE e.record_id=r.id AND e.action='create' LIMIT 1) original_json
    FROM execution_records r JOIN users u ON u.id=r.actor_id WHERE r.kind='withdrawal'${where} ORDER BY r.created_at DESC`,args),
  rows(db,`SELECT e.id,e.record_id,e.action,e.data_json FROM execution_events e JOIN execution_records r ON r.id=e.record_id
    WHERE r.kind='withdrawal' AND e.action IN('receipt','reverse')${where}`,args)
 ]);
 const reversed=new Set(es.filter(e=>e.action==='reverse').map(e=>JSON.parse(e.data_json).eventId));
 const received=new Map();
 for(const e of es){
  if(e.action==='receipt'&&!reversed.has(e.id)){
   received.set(e.record_id,(received.get(e.record_id)??0)+JSON.parse(e.data_json).sourceMinor);
  }
 }
 return rs.map(parse).map(r=>{
  const original=JSON.parse(r.original_json||'{}');
  if(original.destinationAccountId)Object.assign(r.data,{destinationAccountId:original.destinationAccountId,destination:original.destination});
  delete r.original_json;
  return {...r,receivedMinor:received.get(r.id)??0};
 });
}

// Reuse the original requested account and reversal-aware receipts without loading
// all treasury events, company balances and exchange history for each feed row.
export async function collectionSources(db,actor,{reference,shopId}){
 await actorFor(db,actor);
 if(!reference&&!shopId)return [];
 const filter=reference?{sql:'r.reference=?',args:[reference]}:
  {sql:"r.status IN ('open','receipt_pending') AND json_extract(r.data_json,'$.shopId')=?",args:[shopId]};
 const [requests,pending]=await Promise.all([
  sourceWithdrawals(db,filter),
  rows(db,`SELECT r.id,SUM(t.source_minor) amount FROM treasury_transactions t
    JOIN execution_records r ON r.id=json_extract(t.data_json,'$.withdrawalId')
    WHERE t.kind='collection' AND t.status IN ('pending','reported') AND ${filter.sql} GROUP BY r.id`,filter.args)
 ]);
 const amounts=new Map(pending.map(row=>[row.id,row.amount]));
 return requests.map(r=>({...r,unreportedMinor:r.data.amountMinor-r.receivedMinor-(amounts.get(r.id)||0)}));
}
// Internal read model: callers enforce headquarters access. Checks never post cash or resolve tasks.
export async function treasuryClosureChecks(db){
 const [s,withdrawals,rawDocs]=await Promise.all([treasurySnapshot(db),sourceWithdrawals(db),rows(db,"SELECT * FROM finance_documents WHERE kind LIKE 'platform_%'")]);
 const docs=activeDocs(rawDocs.map(parse)),checks=[],money=(n,c)=>(n/100).toFixed(2)+' '+c;
 const add=(key,scope,version,issue,stage='collection',entity='')=>checks.push({key:'treasury:'+key,kind:'treasury',scope:{...scope,sourceUrl:'/?page=execution-finance&treasuryStage='+stage+(entity?'&entity='+encodeURIComponent(entity):'')},sourceVersion:JSON.stringify(version),issue});
 for(const [kind,key,label]of [['collection','accounts','开时归集账户'],['bank','bank-account','人民币收款账户']]){
  const accounts=s.accounts.filter(a=>a.kind===kind);
  if(!accounts.some(a=>a.active))add(key,{handler:'finance'},accounts.map(a=>[a.id,a.active]),`尚无启用的${label}，请财务添加或启用并核对账户归属`,'accounts',key);
 }
 for(const r of withdrawals.filter(r=>['open','receipt_pending'].includes(r.status))){
  const pending=s.transactions.filter(t=>t.kind==='collection'&&t.data.withdrawalId===r.id&&['pending','reported'].includes(t.status)).reduce((n,t)=>n+t.source_minor,0),remaining=r.data.amountMinor-r.receivedMinor-pending;
  if(remaining>0)add('withdrawal:'+r.id,{handler:'execution',withdrawalId:r.id,shopId:r.data.shopId,site:r.site,channel:r.channel},[r.version,r.receivedMinor,pending],`${r.reference} · 尚有 ${money(remaining,r.currency)} 未报告到账`,'collection',r.id);
 }
 for(const t of s.transactions.filter(t=>['pending','reported'].includes(t.status))){
  const label=t.status==='pending'?'转款在途，待报告实际到账':({collection:'开时到账待财务核实',conversion:'实际换汇待财务核实',transfer:'收款到账待财务核实'}[t.kind]);
  add('transaction:'+t.id,{handler:t.status==='pending'?'execution':'finance',transactionId:t.id},[t.version,t.status],`${t.reference} · ${label}`,t.kind,t.id);
 }
 for(const b of s.balances.filter(b=>b.availableMinor>0&&s.accounts.some(a=>a.id===b.accountId&&a.kind==='collection'))){
  const account=s.accounts.find(a=>a.id===b.accountId),stage=b.currency==='CNY'?'transfer':'conversion';
  add('balance:'+b.accountId+':'+b.currency,{handler:'execution',accountId:b.accountId,currency:b.currency},[b.balanceMinor,b.availableMinor,b.reservedMinor],`${account.name} · ${money(b.availableMinor,b.currency)} ${stage==='transfer'?'待安排人民币转款':'待安排实际换汇'}`,stage,b.accountId+':'+b.currency);
 }
 for(const cash of docs.filter(d=>d.kind==='platform_receipt'&&d.data.treasuryTxn)){
  const allocations=docs.filter(d=>d.kind==='platform_allocation'&&d.data.cashKey===cash.business_key),remaining=cash.amount_minor-consumed(cash,docs),fee=(cash.data.feeMinor||0)-allocations.reduce((n,d)=>n+(d.data.feeMinor||0)*(d.data.effect===-1?-1:1),0);
  if(remaining>0||fee>0)add('allocation:'+cash.business_key,{handler:'finance',cashKey:cash.business_key,shopId:cash.data.shopId,site:cash.site,channel:cash.channel},[cash.id,cash.revision,remaining,fee],`${cash.data.reference||cash.business_key} · 待核销实收 ${money(remaining,cash.currency)}，手续费 ${money(fee,cash.currency)}`,'allocate',cash.data.treasuryTxn);
 }
 return checks;
}
export async function readTreasury(db,actor){const a=await actorFor(db,actor),version=await financeClock(db),snapshot=await treasurySnapshot(db),withdrawals=await sourceWithdrawals(db),documents=a.role==='财务'?activeDocs((await rows(db,"SELECT * FROM finance_documents WHERE kind LIKE 'platform_%'")).map(parse)):[];
 for(const r of withdrawals){r.reportedMinor=snapshot.transactions.filter(t=>t.kind==='collection'&&t.data.withdrawalId===r.id&&['pending','reported'].includes(t.status)).reduce((n,t)=>n+t.source_minor,0);r.unreportedMinor=r.data.amountMinor-r.receivedMinor-r.reportedMinor;}
 const events=(await rows(db,'SELECT e.*,u.name actor FROM treasury_events e JOIN users u ON u.id=e.actor_id ORDER BY e.created_at,e.rowid')).map(parse);
 if(await financeClock(db)!==version)fail('资金数据已变化，请刷新',409);
 return {...snapshot,actor:a,withdrawals,events,documents:documents.filter(d=>['platform_settlement','platform_receipt'].includes(d.kind)).map(d=>({...d,remainingMinor:d.amount_minor-consumed(d,documents),feeRemainingMinor:d.kind==='platform_receipt'&&d.data.treasuryTxn?(d.data.feeMinor||0)-documents.filter(x=>x.kind==='platform_allocation'&&x.data.cashKey===d.business_key).reduce((n,x)=>n+(x.data.feeMinor||0)*(x.data.effect===-1?-1:1),0):0})),currencies};
}
async function uniqueReference(db,reference,except=null){if(await one(db,"SELECT id FROM treasury_transactions WHERE reference=? AND id<>? AND status NOT IN('cancelled','reversed')",[reference,except||''])||await one(db,'SELECT event_id FROM execution_bank_refs WHERE reference=?',[reference])||await one(db,"SELECT id FROM finance_documents d WHERE status='active' AND revision=(SELECT MAX(revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key) AND (json_extract(data_json,'$.reference')=? OR json_extract(data_json,'$.bankReference')=?)",[reference,reference]))fail('该流水已登记，请查看原单，不能重复入账',409);}
export async function mutateTreasury(db,actor,p){
 const a=await actorFor(db,actor);await assertWritable(db);const op=text(p.operationId,'操作编号',100),payload=JSON.stringify(p),prior=await one(db,'SELECT * FROM execution_operations WHERE id=?',[op]);if(prior){if(prior.actor_id!==a.id||prior.payload_json!==payload)fail('操作编号重复',409);return {ok:true,id:prior.result_id,replayed:true};}
 const version=await financeClock(db),guard=financeGuardSql(version),now=new Date().toISOString(),when=date(p.businessDate||treasuryDay()),snapshot=await treasurySnapshot(db),st=[],guards=[];await assertFinanceOpen(db,when);let resultId=id(),eventData={};
 const account=(key,kind)=>{const acc=snapshot.accounts.find(x=>x.id===key&&x.active);if(!acc||kind&&acc.kind!==kind)fail('请选择有效'+(kind==='collection'?'开时归集':'收款')+'账户');return acc;};
 const addEvent=(entity,action,data,eventDate=when)=>st.push(sql(db,'INSERT INTO treasury_events VALUES(?,?,?,?,?,?,?)',[id(),entity,action,a.id,eventDate,JSON.stringify(data),now]));
 const addTxn=t=>{st.push(sql(db,'INSERT INTO treasury_transactions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)',[t.id,t.kind,t.reference,t.source_account_id||null,t.destination_account_id,t.currency,t.source_minor,t.target_currency,t.target_minor,t.fee_minor,t.business_date||when,t.expected_date||t.business_date||when,t.status,JSON.stringify(t.data),a.id,now,now]));addEvent(t.id,'report',{kind:t.kind,reference:t.reference,evidence:t.data.evidence},t.business_date||when);return t.id;};
 const queuedCollections=new Map(),queuedRefs=new Set();
 const reportCollection=async(r,fields)=>{const collectedDate=date(fields.businessDate||when);await assertFinanceOpen(db,collectedDate);const dest=account(fields.destinationAccountId||r.data.destinationAccountId,'collection'),source=amount(fields.sourceAmount||fields.amount),fee=amount(fields.feeAmount||'0',true),net=amount(fields.receivedAmount||fields.amount),ref=text(fields.bankReference,'开时入账流水号',160);if(net+fee!==source)fail('开时实收加原币手续费须等于本次归集金额');if(collectedDate<r.business_date)fail('开时到账不能早于店铺归集');const reported=snapshot.transactions.filter(t=>live(t)&&t.status!=='confirmed'&&t.kind==='collection'&&t.data.withdrawalId===r.id).reduce((n,t)=>n+t.source_minor,0);const remaining=r.data.amountMinor-r.receivedMinor-reported-(queuedCollections.get(r.id)||0);if(remaining<=0)fail('该归集申请已全部报告到账；请查看已有到账记录，待财务核实的金额也已占用额度',409);if(source>remaining)fail(`累计归集超过原单未到账金额；当前剩余可报告 ${(remaining/100).toFixed(2)} ${r.currency}`,409);await uniqueReference(db,ref);if(queuedRefs.has(ref))fail('文件内开时流水号重复');const requestedAccountId=r.data.destinationAccountId||null,requestedAccountName=r.data.destination||'',accountVariance=!!requestedAccountId&&requestedAccountId!==dest.id;
  const accountVarianceReason=accountVariance?String(fields.accountVarianceReason||'').trim():'';
  if(accountVariance&&(accountVarianceReason.length<3||accountVarianceReason.length>600))fail('申请账户 '+requestedAccountName+' 与实际到账 '+dest.name+' 不同，请填写账户差异原因（3 至 600 字）');
  const txn={id:id(),kind:'collection',business_date:collectedDate,reference:ref,destination_account_id:dest.id,currency:r.currency,source_minor:source,target_currency:r.currency,target_minor:net,fee_minor:fee,status:'reported',data:{withdrawalId:r.id,requestedAccountId,requestedAccountName,actualAccountId:dest.id,actualAccountName:dest.name,accountVariance,accountVarianceReason,evidence:text(fields.arrivalEvidence||fields.evidence,'开时到账凭据',600),lines:[{...shopSnapshot({id:r.data.shopId,name:r.data.shopName||r.data.shop,site:r.site,channel:r.channel}),site:r.site,channel:r.channel,withdrawalId:r.id,amountMinor:net}],sourceReference:r.reference}};queuedRefs.add(ref);queuedCollections.set(r.id,(queuedCollections.get(r.id)||0)+source);addTxn(txn);st.push(sql(db,"UPDATE execution_records SET status='receipt_pending',data_json=json_set(data_json,'$.treasuryVersion',1),version=version+1,updated_at=? WHERE id=?",[now,r.id]));return txn.id;};
 if(p.action==='accountCreate'){
  financial(a);if(!['collection','bank'].includes(p.kind)||!['company','custody'].includes(p.ownership))fail('请选择账户类型和资金归属');if(p.kind==='collection'&&p.ownership!=='company')fail('开时归集账户须由财务确认为公司管理账户');eventData={name:text(p.name,'账户名称'),accountRef:text(p.accountRef,'账户识别号'),kind:p.kind,ownership:p.ownership,evidence:text(p.evidence,'账户归属依据',600)};st.push(sql(db,'INSERT INTO treasury_accounts VALUES(?,?,?,?,?,1,?,?,?)',[resultId,eventData.name,eventData.accountRef,p.kind,p.ownership,a.id,eventData.evidence,now]));addEvent(resultId,'accountCreate',eventData);
 }else if(p.action==='accountStatus'){
  financial(a);const acc=snapshot.accounts.find(x=>x.id===p.id);if(!acc)fail('账户不存在');if(typeof p.active!=='boolean')fail('请选择账户状态');if(!p.active&&(snapshot.lots.some(l=>l.accountId===acc.id&&l.balanceMinor>0)||snapshot.transactions.some(t=>['pending','reported'].includes(t.status)&&[t.source_account_id,t.destination_account_id].includes(acc.id))))fail('账户仍有余额或待核实交易，不能停用');resultId=acc.id;st.push(sql(db,'UPDATE treasury_accounts SET active=? WHERE id=?',[p.active?1:0,acc.id]));addEvent(acc.id,'accountStatus',{active:p.active,reason:text(p.reason,'处理依据')});
 }else if(p.action==='requestCancel'){
  execute(a);const r=(await sourceWithdrawals(db)).find(r=>r.id===p.id);if(!r||r.version!==Number(p.version)||['cancelled','complete'].includes(r.status))fail('归集单已更新，请刷新',409);await assertFinanceOpen(db,r.business_date);if(r.receivedMinor||snapshot.transactions.some(t=>t.kind==='collection'&&t.data.withdrawalId===r.id&&live(t)))fail('已有到账记录，请先按原链路更正');resultId=r.id;const reason=text(p.reason,'取消依据',600);st.push(sql(db,"UPDATE execution_records SET status='cancelled',version=version+1,updated_at=? WHERE id=?",[now,r.id]),sql(db,"INSERT INTO execution_events VALUES(?,?,'cancel',?,?,?,?)",[id(),r.id,a.id,when,JSON.stringify({reason}),now]));addEvent(r.id,'requestCancel',{reason});
  const clear=await one(db,"SELECT * FROM execution_records WHERE kind='balance' AND reference=? AND status='open'",['CLEAR-'+r.id]);
  if(clear&&linkedClear(parse(clear),r)){
   st.push(sql(db,"UPDATE execution_records SET status='cancelled',version=version+1,updated_at=? WHERE id=?",[now,clear.id]),
    sql(db,"INSERT INTO execution_events VALUES(?,?,'cancel',?,?,?,?)",[id(),clear.id,a.id,when,JSON.stringify({reason,withdrawalId:r.id}),now]));
  }
 }else if(p.action==='request'){
  execute(a);const dest=account(p.destinationAccountId,'collection'),shop=requireQianyiShop(await qianyiShopDirectory(db,{day:when}),p.shopId,p),n=amount(p.amount),cur=currency(p.currency),ref=text(p.reference,'归集申请编号',120),expected=date(p.expectedDate||when,true),stamp=text(p.withdrawnAt,'归集时间');if(expected<when||!Number.isFinite(Date.parse(stamp))||Date.parse(stamp)>Date.now()||new Date(Date.parse(stamp)+8*3600000).toISOString().slice(0,10)!==when)fail('归集时间或预计到账日无效');const g=shopGuard(shop);guards.push(guardStatement(db,a,'treasury.shop',g.sql,g.args));const data={...shopSnapshot(shop),amountMinor:n,evidence:text(p.evidence,'店铺提现凭据',600),destination:dest.name,destinationAccountId:dest.id,treasuryVersion:1,expectedDate:expected,withdrawnAt:stamp};
  st.push(sql(db,"INSERT INTO execution_records VALUES(?,'withdrawal',?,?,?,?,?,?,'open',1,?,?,?)",[resultId,ref,a.id,shop.site,shop.channel,cur,when,JSON.stringify(data),now,now]),sql(db,"INSERT INTO execution_events VALUES(?,?,'create',?,?,?,?)",[id(),resultId,a.id,when,JSON.stringify(data),now]));const r={id:resultId,reference:ref,currency:cur,site:shop.site,channel:shop.channel,business_date:when,data,receivedMinor:0};if(p.alreadyArrived===true)await reportCollection(r,{...p,sourceAmount:p.sourceAmount||p.amount});
  if(p.zeroBalanceConfirmed===true){const b={...shopSnapshot(shop),amountMinor:0,clearWithdrawalId:resultId,evidence:data.evidence,balanceAt:stamp,note:'经办人按店铺凭据确认本次全部提完'};const bid=id();st.push(sql(db,"INSERT INTO execution_records VALUES(?,'balance',?,?,?,?,?,?,'open',1,?,?,?)",[bid,'CLEAR-'+resultId,a.id,shop.site,shop.channel,cur,when,JSON.stringify(b),now,now]),sql(db,"INSERT INTO execution_events VALUES(?,?,'create',?,?,?,?)",[id(),bid,a.id,when,JSON.stringify(b),now]));}
  addEvent(resultId,'request',{reference:ref,evidence:data.evidence});
 }else if(['importPreview','importCollections'].includes(p.action)){
  execute(a);if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>100)fail('每次导入1至100条开时原币到账流水');const withdrawals=await sourceWithdrawals(db),preview=[],issues=[];
  for(const [i,row] of p.rows.entries()){
   try{
    const reference=String(row.withdrawalReference||'').trim();if(!reference)fail('归集申请编号为空；请填写系统归集原单编号，不是开时入账流水号');
    const matches=withdrawals.filter(r=>r.reference===reference);
    if(!matches.length)fail(`未找到归集申请“${reference}”；请从系统原单复制编号，尚未登记的提现须先登记店铺归集`);
    if(matches.length!==1)fail(`归集申请编号“${reference}”对应多笔原单，请核对编号`);
    const r=matches[0];
    if(['cancelled','rejected'].includes(r.status))fail(`归集申请“${reference}”${r.status==='cancelled'?'已取消':'已驳回'}，不能导入到账；如提现实际发生，请核实后登记有效归集申请并使用新编号`);
    if(!r.data.shopId)fail(`归集申请“${reference}”尚未关联具体店铺，请先补全原单店铺信息`);
    if(row.currency!==r.currency)fail(`币种与原单不符；原单为 ${r.currency}，文件为 ${row.currency||'空'}`);
    const accountRef=String(row.accountRef||'').trim();if(!accountRef)fail('开时账户识别号为空；请填写财务账户配置中的识别号');
    const acc=snapshot.accounts.find(a=>a.account_ref===accountRef);
    if(!acc)fail(`未找到开时账户识别号“${accountRef}”；请由财务核对或添加账户，勿填账户名称`);
    if(acc.kind!=='collection')fail(`账户“${accountRef}”不是开时归集账户，请使用实际到账的开时账户识别号`);
    if(!acc.active)fail(`开时归集账户“${accountRef}”已停用，请由财务核对账户状态`);
    if(!row.businessDate)fail('到账日期为空，请填写实际到账日期 YYYY-MM-DD');
    const tid=await reportCollection(r,{...row,destinationAccountId:acc.id});preview.push({row:i+2,id:tid,withdrawalReference:reference,requestedAccountName:r.data.destination,actualAccountName:acc.name,accountVariance:!!r.data.destinationAccountId&&r.data.destinationAccountId!==acc.id,accountVarianceReason:row.accountVarianceReason||'',reference:row.bankReference,shopName:r.data.shopName,currency:r.currency,amount:row.receivedAmount});}catch(e){
     // Collect independent validation failures only. A failed read must stop the entire check.
     if(!(e instanceof TreasuryError)||![400,409].includes(e.status))throw e;
     const issue=`第${i+2}行：${e.message}`;
     if(p.action!=='importPreview')fail(issue,e.status);
     issues.push(issue);
    }
  }
  if(issues.length)fail(issues.join('\n'));
  if(p.action==='importPreview')return {ok:true,rows:preview};addEvent(resultId,'importCollections',{count:preview.length});
 }else if(p.action==='collection'){
  execute(a);const r=(await sourceWithdrawals(db)).find(r=>r.id===p.withdrawalId);if(!r||['cancelled','rejected'].includes(r.status)||!r.data.shopId)fail('请选择有明确店铺的有效归集原单');resultId=await reportCollection(r,p);
 }else if(['conversion','transfer'].includes(p.action)){
  execute(a);const from=account(p.sourceAccountId,'collection'),to=account(p.destinationAccountId,p.action==='conversion'?'collection':'bank'),cur=currency(p.currency),ref=text(p.reference,'开时交易流水号',160);await uniqueReference(db,ref);if(p.action==='conversion'&&(cur==='CNY'||from.id!==to.id))fail('换汇须在同一开时账户内由原币换成人民币');if(p.action==='transfer'&&cur!=='CNY')fail('转款请选择人民币资金');if(!Array.isArray(p.sources)||!p.sources.length||p.sources.length>100)fail('请选择1至100条实际资金来源');const seen=new Set(),inputs=p.sources.map(x=>{const l=snapshot.lots.find(l=>l.id===x.lotId);if(!l||seen.has(l.id)||l.accountId!==from.id||l.currency!==cur||when<l.businessDate)fail('资金来源须为同账户同币种、已核实且不重复的记录');seen.add(l.id);const n=amount(x.amount);if(n>l.availableMinor)fail('使用金额超过来源可用余额',409);return {...l,usedMinor:n};});const source=inputs.reduce((n,l)=>n+l.usedMinor,0);if(!Number.isSafeInteger(source)||source>1e12)fail('交易金额过大');const fee=amount(p.feeAmount||'0',true),net=amount(p.receivedAmount);if(p.action==='transfer'&&net+fee!==source)fail('收款金额加人民币手续费须等于转出金额');const allocated=distribute(net,inputs.map(l=>l.usedMinor)),data={evidence:text(p.evidence,'实际交易凭据',600),arrivalEvidence:p.alreadyArrived?text(p.arrivalEvidence||p.evidence,'到账凭据',600):null,lines:inputs.map((l,i)=>({shopId:l.shopId,shopName:l.shopName,shop:l.shop,site:l.site,channel:l.channel,withdrawalId:l.withdrawalId,amountMinor:allocated[i],sourceLotId:l.id,sourceMinor:l.usedMinor})),rate:p.action==='conversion'?(net+fee)/source:null,netRate:p.action==='conversion'?net/source:null};const expected=date(p.expectedDate||when,true);if(expected<when)fail('预计到账日不能早于转款');
  addTxn({id:resultId,kind:p.action,reference:ref,source_account_id:from.id,destination_account_id:to.id,currency:cur,source_minor:source,target_currency:'CNY',target_minor:net,fee_minor:fee,status:p.action==='conversion'||p.alreadyArrived===true?'reported':'pending',expected_date:expected,data});for(const l of inputs)st.push(sql(db,'INSERT INTO treasury_uses VALUES(?,?,?,?,?)',[id(),resultId,l.transactionId,l.line,l.usedMinor]));
 }else if(p.action==='allocate'){
  financial(a);const docs=activeDocs((await rows(db,"SELECT * FROM finance_documents WHERE kind LIKE 'platform_%'")).map(parse)),cash=docs.find(d=>d.kind==='platform_receipt'&&d.business_key===p.cashKey),debt=docs.find(d=>d.kind==='platform_settlement'&&d.business_key===p.debtKey);if(!cash||!debt||!cash.data.treasuryTxn||cash.data.effect===-1||debt.data.effect===-1||docs.some(d=>d.data.reversalOf===cash.id||d.data.reversalOf===debt.id))fail('请选择有效的归集到账和平台结算单');if(!cash.data.shopId||cash.data.shopId!==debt.data.shopId||cash.currency!==debt.currency||cash.site!==debt.site||cash.channel!==debt.channel||cash.counterparty!==debt.counterparty)fail('核销须同店铺、币种、主体、国家和平台');if(when<cash.business_date||when<debt.business_date)fail('核销日期不得早于来源单');const n=amount(p.amount,true),fee=amount(p.feeAmount||'0',true);if(n+fee<=0)fail('核销金额须大于零');if(n>cash.amount_minor-consumed(cash,docs)||n+fee>debt.amount_minor-consumed(debt,docs))fail('核销超过来源未核销余额');const feeUsed=docs.filter(d=>d.kind==='platform_allocation'&&d.data.cashKey===cash.business_key).reduce((n,d)=>n+(d.data.feeMinor||0)*(d.data.effect===-1?-1:1),0);if(feeUsed+fee>(cash.data.feeMinor||0))fail('手续费核销超过原归集费用');const data={cashKey:cash.business_key,debtKey:debt.business_key,cashVersion:cash.revision,debtVersion:debt.revision,shopId:cash.data.shopId,shopName:cash.data.shopName,treasuryAllocation:true,treasuryTxn:cash.data.treasuryTxn,cashUsedMinor:n,feeMinor:fee};st.push(sql(db,'INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[resultId,'platform_allocation','TR-A-'+resultId,1,when,debt.counterparty,debt.site,debt.channel,debt.currency,n+fee,'active',JSON.stringify(data),text(p.evidence,'对应依据',600),text(p.reason,'核销说明'),a.id,now]));addEvent(cash.data.treasuryTxn,'allocate',{documentId:resultId,...data});
 }else{
  const t=snapshot.transactions.find(t=>t.id===p.id);if(!t||Number(p.version)!==t.version)fail('记录不存在或已更新，请刷新',409);if(when<t.business_date)fail('处理日期不能早于交易');if(when<receiptDate(t))fail('处理日期不能早于实际到账日期');// Posting an arrival in an open period never edits the original transfer or the sealed snapshot.
  if(t.kind==='transfer'&&p.action==='verify')await assertFinanceOpen(db,receiptDate(t));
  else if(t.kind!=='transfer'||p.action!=='arrived')await assertFinanceOpen(db,t.business_date);
  resultId=t.id;const data={...t.data};let status=t.status;
  if(p.action==='arrived'){
   execute(a);if(t.kind!=='transfer'||status!=='pending')fail('仅在途转款可报告到账');data.arrivalEvidence=text(p.evidence,'实际到账凭据',600);data.arrivedDate=when;status='reported';
  }else if(p.action==='verify'){
   financial(a);if(status!=='reported'||a.id===t.actor_id||await one(db,"SELECT id FROM treasury_events WHERE transaction_id=? AND actor_id=? AND action IN('report','arrived') LIMIT 1",[t.id,a.id]))fail('须由另一位财务核实已提交的到账凭据',403);if(p.actualConfirmed!==true)fail('请核实实际账户流水');account(t.destination_account_id);if(t.source_account_id)account(t.source_account_id);status='confirmed';data.verifiedDate=when;data.verifiedBy=a.id;data.verifyEvidence=text(p.evidence,'财务核实凭据',600);
   if(t.kind==='collection'){
    if(data.accountVariance){
     if(!data.accountVarianceReason)fail('原到账报告缺少账户差异原因，请经办人撤回报告后补录');
     if(p.accountVarianceConfirmed!==true)fail('请独立核实申请账户与实际到账账户的差异');
     data.accountVarianceConfirmed=true;
    }
    const r=(await sourceWithdrawals(db)).find(r=>r.id===data.withdrawalId);if(!r||r.receivedMinor+t.source_minor>r.data.amountMinor)fail('累计到账超过原归集单',409);await uniqueReference(db,t.reference,t.id);const docId=id(),eventId=id(),counterparty=text(p.counterparty,'平台结算主体');data.financeDocumentId=docId;data.cashKey='TR-'+docId;data.executionEventId=eventId;const bankData={executionId:r.id,treasuryTxn:t.id,executionKind:'withdrawal',bankAccount:snapshot.accounts.find(x=>x.id===t.destination_account_id).name,bankReference:t.reference,reference:t.reference,...shopSnapshot({id:r.data.shopId,name:r.data.shopName||r.data.shop}),sourceCurrency:r.currency,sourceAmountMinor:t.source_minor,feeMinor:t.fee_minor,category:'platform_withdrawal'};
    st.push(sql(db,'INSERT INTO execution_bank_refs VALUES(?,?,?,?)',['in',t.destination_account_id,t.reference,docId]),sql(db,'INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[docId,'platform_receipt',data.cashKey,1,t.business_date,counterparty,r.site,r.channel,t.currency,t.target_minor,'active',JSON.stringify(bankData),data.verifyEvidence,'开时原币到账核实',a.id,now]),sql(db,"INSERT INTO execution_events VALUES(?,?,'receipt',?,?,?,?)",[eventId,r.id,a.id,t.business_date,JSON.stringify({eventId:docId,treasuryTxn:t.id,sourceMinor:t.source_minor,amountMinor:t.target_minor,currency:t.currency,feeMinor:t.fee_minor,account:t.destination_account_id,bankReference:t.reference,evidence:data.verifyEvidence}),now]),sql(db,'UPDATE execution_records SET status=?,version=version+1,updated_at=? WHERE id=?',[r.receivedMinor+t.source_minor===r.data.amountMinor?'complete':snapshot.transactions.some(x=>x.id!==t.id&&x.kind==='collection'&&x.data.withdrawalId===r.id&&x.status==='reported')?'receipt_pending':'open',now,r.id]));
   }
  }else if(p.action==='cancel'||p.action==='reverse'){
   if(p.action==='reverse'){financial(a);if(status!=='confirmed')fail('仅已核实交易可更正');}else{execute(a);if(!['pending','reported'].includes(status))fail('已核实交易请由财务更正');}
   await assertFinanceOpen(db,t.business_date);if(snapshot.uses.some(u=>u.source_id===t.id&&snapshot.transactions.some(x=>x.id===u.transaction_id&&live(x))))fail('已有后续换汇或转款，请先更正后续单据');data.correctionReason=text(p.reason,'更正依据',600);status=p.action==='reverse'?'reversed':'cancelled';
   if(t.kind==='collection'&&p.action==='cancel'){const r=(await sourceWithdrawals(db)).find(r=>r.id===data.withdrawalId);st.push(sql(db,'UPDATE execution_records SET status=?,version=version+1,updated_at=? WHERE id=?',[r.receivedMinor===r.data.amountMinor?'complete':snapshot.transactions.some(x=>x.id!==t.id&&x.kind==='collection'&&x.data.withdrawalId===r.id&&x.status==='reported')?'receipt_pending':'open',now,r.id]));}
   if(t.kind==='collection'&&p.action==='reverse'){
    const docs=activeDocs((await rows(db,"SELECT * FROM finance_documents WHERE kind LIKE 'platform_%'")).map(parse)),doc=docs.find(d=>d.id===data.financeDocumentId);if(!doc)fail('原财务记录不存在');if(docs.some(d=>d.kind==='platform_allocation'&&d.data.cashKey===doc.business_key))fail('已核销，请先在财务台账解除核销');st.push(sql(db,'INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[id(),doc.kind,doc.business_key,doc.revision+1,when,doc.counterparty,doc.site,doc.channel,doc.currency,doc.amount_minor,'void',JSON.stringify(doc.data),doc.evidence,data.correctionReason,a.id,now]),sql(db,'DELETE FROM execution_bank_refs WHERE event_id=?',[data.financeDocumentId]),sql(db,"INSERT INTO execution_events VALUES(?,?,'reverse',?,?,?,?)",[id(),data.withdrawalId,a.id,when,JSON.stringify({eventId:data.executionEventId,reason:data.correctionReason,treasuryTxn:t.id}),now]),sql(db,'UPDATE execution_records SET status=?,version=version+1,updated_at=? WHERE id=?',[snapshot.transactions.some(x=>x.id!==t.id&&x.kind==='collection'&&x.data.withdrawalId===data.withdrawalId&&x.status==='reported')?'receipt_pending':'open',now,data.withdrawalId]));
   }
  }else fail('操作无效');
  st.push(sql(db,'UPDATE treasury_transactions SET status=?,version=version+1,data_json=?,updated_at=? WHERE id=?',[status,JSON.stringify(data),now,t.id]));addEvent(t.id,p.action,{evidence:p.evidence||'',reason:p.reason||'',status});
 }
 st.push(sql(db,'INSERT INTO execution_operations VALUES(?,?,?,?)',[op,a.id,payload,resultId]),sql(db,'INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)',[id(),'treasury.'+p.action,'店铺资金',resultId,JSON.stringify({action:p.action,reason:p.reason||''}),a.id,a.name,now]));
 const permission=a.role==='海运'?" AND EXISTS(SELECT 1 FROM execution_grants WHERE user_id=? AND capability='withdrawals')":a.role==='财务'?" AND NOT EXISTS(SELECT 1 FROM finance_access_modes WHERE user_id=? AND mode='scoped')":'',args=['海运','财务'].includes(a.role)?[a.id]:[];
 await atomicBatch(db,[guardStatement(db,a,'treasury.'+p.action,guard.sql+" AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?) AND NOT EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))"+permission,[...guard.args,a.id,a.role,...args]),...guards,...st]);return {ok:true,id:resultId};
}
export async function treasuryTasks(db,actor){
 const a=await actorFor(db,actor),s=await treasurySnapshot(db),out=[],add=(id,title,detail,severity='amber')=>out.push({taskKey:'treasury:'+id,title,detail,tab:'execution-finance',entity:id,level:severity});
 for(const r of (await sourceWithdrawals(db)).filter(r=>r.status==='receipt_pending'&&r.data.expectedDate<treasuryDay())){const pending=s.transactions.filter(t=>t.kind==='collection'&&t.data.withdrawalId===r.id&&['pending','reported'].includes(t.status)).reduce((n,t)=>n+t.source_minor,0);if(r.data.treasuryVersion&&r.receivedMinor+pending<r.data.amountMinor)add(r.id,'跟进剩余归集到账',r.reference,'red');}
 for(const t of s.transactions){if(t.status==='reported'&&a.role==='财务')add(t.id,'核实'+({collection:'开时到账',conversion:'换汇',transfer:'收款到账'}[t.kind]),t.reference);if(t.status==='pending'&&t.expected_date<treasuryDay())add(t.id,'跟进转款到账',t.reference,'red');}
 for(const b of s.balances.filter(b=>b.availableMinor>0&&s.accounts.find(a=>a.id===b.accountId)?.kind==='collection'))add(b.accountId+':'+b.currency,b.currency==='CNY'?'安排人民币归集':'安排原币换汇',`${s.accounts.find(a=>a.id===b.accountId).name} · ${(b.availableMinor/100).toFixed(2)} ${b.currency}`);
 return out;
}
