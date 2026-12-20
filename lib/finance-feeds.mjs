import {adsMatch,applyAdsMatch,adDay} from './finance-ads-match.mjs';
import {cashMatch,applyCashMatch} from './finance-cash-match.mjs';

import {atomicBatch,guardStatement,assertWritable} from './atomic.mjs';
import {financeClock,financeGuardSql} from './finance-periods.mjs';
import {FeedError,feedKind,normalizeFeed,minor} from './finance-feed-format.mjs';

const permission = "EXISTS (SELECT 1 FROM users u LEFT JOIN finance_access_modes f ON f.user_id=u.id WHERE u.id=? AND u.role=? AND u.active=1 AND (u.role='管理员' OR (u.role='财务' AND COALESCE(f.mode,'headquarters')='headquarters')))";
const current="NOT EXISTS (SELECT 1 FROM finance_feed_entries n WHERE n.kind=e.kind AND n.account_id=e.account_id AND n.external_id=e.external_id AND n.edition>e.edition)";
const entries="FROM finance_feed_entries e LEFT JOIN finance_feed_decisions d ON d.entry_id=e.id AND d.revision=(SELECT MAX(revision) FROM finance_feed_decisions x WHERE x.entry_id=e.id) WHERE "+current;
const states={pending:"COALESCE(d.action,'') IN ('','reopened')",done:"d.action IN ('applied','linked')",ignored:"d.action='ignored'"};
async function allowed(db,a){
  return ['管理员','财务'].includes(a?.role)&&a.financeMode!=='scoped'&&!!(await db.prepare('SELECT 1 AS ok WHERE '+permission).bind(a.id,a.role).first());
}
export async function requireFeedAccess(db,a){
  if(!await allowed(db,a))throw new FeedError('仅限管理员与总部财务操作对账',403);
}
async function all(db,sql,args=[]){
  const result=await db.prepare(sql).bind(...args).all();
  if(!result.success||!Array.isArray(result.results))throw new FeedError('对账读取失败，请刷新重试',503);
  return result.results;
}
export async function financeFeedCounts(db,a){
  if(!await allowed(db,a))return null;
  const rows=await all(db,'SELECT e.kind,count(*) AS total '+entries+' AND '+states.pending+' GROUP BY e.kind');
  return Object.assign({ads:0,bank:0,ksher:0},Object.fromEntries(rows.map(x=>[x.kind,x.total])));
}
const identity=f=>JSON.stringify([f.accountId,f.externalId]);
const facts=f=>JSON.stringify([f.date,f.currency,f.amount,f.transaction,f.shopId,f.customerCode,
  f.kind==='ads'?'':f.reference,f.feeAmount,f.destinationId,f.sourceAmount]);
const accessGuard=(db,a)=>guardStatement(db,a,'finance.feed',permission,[a.id,a.role]);
async function ingest(db,a,kind,rows,{save=false,replace=false}={}){
  feedKind(kind);
  if(!Array.isArray(rows)||!rows.length||rows.length>500)throw new FeedError('每次请提供 1 至 500 条记录');
  const records=rows.map((row,i)=>{
    try{
      const f=normalizeFeed(kind,row);
      if(kind==='ads')adDay(f.date,f.currency);
      return f;
    }catch(err){throw new FeedError('第'+(Number.isInteger(row?.fileRow)?row.fileRow:i+2)+'行，'+err.message)}
  });
  const keys=JSON.stringify(records.map(f=>[f.accountId,f.externalId]));
  const found=await all(db,'SELECT e.*,d.action '+entries+
    " AND e.kind=? AND (e.account_id,e.external_id) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))",[kind,keys]);
  const seen=new Map(found.map(r=>[identity(JSON.parse(r.payload_json)),r]));
  const mappings=new Map(),reverse=new Map();
  if(kind==='ads'){
    const existing=await all(db,"SELECT DISTINCT e.account_id,json_extract(e.payload_json,'$.shopId') shop "+entries+
      " AND e.kind='ads' AND COALESCE(d.action,'')<>'ignored'");
    for(const r of existing){mappings.set(r.account_id,r.shop);reverse.set(r.shop,r.account_id)}
  }
  const now=new Date().toISOString(),summary={added:0,duplicate:0,conflict:0,corrected:0},pending=[];
  const preview=records.map((f,i)=>{
    const key=identity(f),previous=seen.get(key);
    const different=previous&&facts(JSON.parse(previous.payload_json))!==facts(f);
    const mismatch=kind==='ads'&&((mappings.has(f.accountId)&&mappings.get(f.accountId)!==f.shopId)||
      (reverse.has(f.shopId)&&reverse.get(f.shopId)!==f.accountId));
    let status='added';
    if(mismatch)status='conflict';
    else if(previous){
      if(previous.action==='ignored'&&a&&replace&&previous.payload_json!==JSON.stringify(f))status='corrected';
      else status=different?'conflict':'duplicate';
    }
    if(status==='added'||status==='corrected'){
      const payload=JSON.stringify(f),edition=(previous?.edition||0)+1;
      seen.set(key,{payload_json:payload,edition});
      if(kind==='ads'){mappings.set(f.accountId,f.shopId);reverse.set(f.shopId,f.accountId)}
      pending.push(db.prepare('INSERT INTO finance_feed_entries VALUES(?,?,?,?,?,?,?,?,?,?)').bind(
        crypto.randomUUID(),kind,f.accountId,f.externalId,edition,f.date,payload,a?'file':'sync',a?.id||null,now));
    }
    summary[status]++;
    return {...f,status,row:rows[i].fileRow||i+2,issue:mismatch?'店铺与广告账户已有其他绑定':status==='conflict'?'同一流水存在不同金额、日期或业务归属':''};
  });
  if(save&&summary.conflict)throw new FeedError('同一流水内容或账户映射冲突，本批未导入。请核对来源，确需纠正时先排除未记账的原行，再按更正模式导入',409);
  if(save&&pending.length){
    await assertWritable(db);
    await atomicBatch(db,[...(a?[accessGuard(db,a)]:[]),...pending]);
  }
  return {summary,preview:save?[]:preview};
}
export async function importFeeds(db,a,kind,rows,options){
  await requireFeedAccess(db,a);
  return ingest(db,a,kind,rows,options);
}
// Server-side connectors get an inbox-only entry point. They cannot invoke a ledger action.
export async function ingestSync(db,kind,rows){return ingest(db,null,kind,rows,{save:true})}

async function checkMovement(db,f){
  const check=message=>({status:'review',message,canApply:false,canLink:false,candidates:[]});
  const list=await all(db,`SELECT t.*,a.account_ref AS src,b.account_ref AS dest FROM treasury_transactions t
    JOIN treasury_accounts a ON a.id=t.source_account_id JOIN treasury_accounts b ON b.id=t.destination_account_id
    WHERE t.reference=? AND t.kind=? AND t.status NOT IN ('reversed','cancelled')`,[f.externalId,f.transaction]);
  if(list.length!==1)return check('未找到唯一有效交易，请在资金执行核对原交易流水号');
  const [r]=list;
  const data=JSON.parse(r.data_json),day=r.kind==='transfer'&&data.arrivedDate?data.arrivedDate:r.business_date;
  if(f.shopId&&(!data.lines?.length||data.lines.some(l=>l.shopId!==f.shopId)))return check('资金来源含不同店铺，请核对资金分摊明细');
  if(r.src!==f.accountId||r.dest!==(f.destinationId||f.accountId)||r.currency!==f.currency||r.target_currency!=='CNY'||
     day!==f.date||r.source_minor!==minor(f.sourceAmount)||r.target_minor!==minor(f.amount)||r.fee_minor!==minor(f.feeAmount))
    return check('交易账户、日期、币种、金额或手续费与原单不符，请在资金执行核对');
  if(r.status==='pending')return check('转款仍在途，先由经办人在原单报告实际到账');
  return {...check('已匹配同一交易。仅关联流水，独立复核仍在资金执行办理'),status:'matched',canLink:true,existingId:r.id};
}
async function match(db,a,f,config){
  if(f.kind==='ads'){
    const result=await adsMatch(db,a,f);
    return {...result,canApply:result.status==='matched'};
  }
  if(f.kind==='ksher'&&f.transaction!=='collection')return checkMovement(db,f);
  return cashMatch(db,a,f,config);
}
// Decisions remain immutable. Always show the current downstream state, including later reversals.
async function ledgerStatus(db,kind,rows){
  const ids=JSON.stringify(rows.map(r=>r.ledger_id));
  const queries={
    bank:'SELECT * FROM wholesale_bank_receipts WHERE id IN (SELECT value FROM json_each(?))',
    ksher:'SELECT id,status FROM treasury_transactions WHERE id IN (SELECT value FROM json_each(?))',
    ads:`SELECT statement_key AS id,status,currency,amount_minor,source_reference FROM store_cost_statements c
      WHERE statement_key IN (SELECT value FROM json_each(?))
      AND revision=(SELECT MAX(revision) FROM store_cost_statements v WHERE v.statement_key=c.statement_key)`
  };
  const map=new Map((await all(db,queries[kind],[ids])).map(row=>[row.id,row]));
  return (id,f)=>{
    const r=map.get(id);
    const warning=label=>({label,warning:true});
    if(!r)return warning('原单未找到，请回查业务台账');
    if(kind==='ads'){
      if(r.status==='void')return warning('原费用已作废');
      if(r.amount_minor!==minor(f.amount)||r.currency!==f.currency||r.source_reference!==f.externalId)
        return warning('原费用已修订，请核对差异');
      return {label:r.status==='reviewed'?'费用已复核':'费用待另一人复核'};
    }
    if(kind==='bank'){
      if(r.voided_amount)return warning('银行收款已冲销，请复核原单');
      const left=r.amount-r.allocated_amount-r.refunded_amount;
      return {label:(left?'待分配 '+left.toLocaleString('zh-CN')+' IDR':'已分配完毕')+
        (r.refunded_amount?' · 已退 '+r.refunded_amount.toLocaleString('zh-CN')+' IDR':'')};
    }
    if(['cancelled','reversed'].includes(r.status))return warning('原交易已取消或冲正，请复核');
    return {label:r.status==='confirmed'?'财务已核实':r.status==='pending'?'转款在途':'待财务核实'};
  };
}
export async function readFinanceFeeds(db,a,filter={},config={}){
  await requireFeedAccess(db,a);
  const kind=feedKind(filter.kind||'bank'),status=filter.status||'pending';
  if(!Object.hasOwn(states,status))throw new FeedError('筛选状态无效');
  const page=Number(filter.page||1),q=String(filter.q||'').trim();
  if(!Number.isInteger(page)||page<1||page>100000||q.length>100)throw new FeedError('请检查筛选条件');
  const where=entries+' AND e.kind=? AND '+states[status]+(q?' AND instr(lower(e.payload_json),lower(?))>0':'');
  const args=q?[kind,q]:[kind];
  const [{total},list,counts,run]=await Promise.all([
    db.prepare('SELECT count(*) total '+where).bind(...args).first(),
    all(db,'SELECT e.*,d.revision,d.action,d.target_id,d.ledger_id,d.reason,d.created_at decided_at,(SELECT name FROM users WHERE id=d.actor_id) reviewer '+where+
      ' ORDER BY e.business_date DESC,e.created_at DESC,e.id LIMIT 15 OFFSET ?',[...args,(page-1)*15]),
    financeFeedCounts(db,a),
    db.prepare('SELECT created_at,status,summary_json FROM finance_feed_runs WHERE kind=? ORDER BY created_at DESC LIMIT 1').bind(kind).first()
  ]);
  const lookup=status==='done'?await ledgerStatus(db,kind,list):null;
  const items=await Promise.all(list.map(async r=>{
    const f={...JSON.parse(r.payload_json),id:r.id};
    const info=status==='pending'?await match(db,a,f,config):null;
    return {...f,followup:lookup?.(r.ledger_id,f),revision:r.revision||0,edition:r.edition,source:r.source,action:r.action,ledgerId:r.ledger_id,
      reviewer:r.reviewer,decidedAt:r.decided_at,reason:r.reason,match:info};
  }));
  return {kind,status,counts,items,total,page,last:run?{at:run.created_at,status:run.status,...JSON.parse(run.summary_json)}:null};
}
const ledgerQueries={
  ads:"(SELECT statement_key FROM store_cost_statements WHERE statement_key=? AND revision=1 AND writer_id=?)",
  bank:"(SELECT order_id FROM wholesale_operations WHERE id=? AND actor_id=? AND action='bankReceiptCreate')",
  ksher:"(SELECT result_id FROM execution_operations WHERE id=? AND actor_id=? AND json_extract(payload_json,'$.action')='collection')"
};
export async function decideFeed(db,a,p,config={}){
  await requireFeedAccess(db,a);
  await assertWritable(db);
  const {id,revision,action,targetId=''}=p,reason=typeof p.reason==='string'?p.reason.trim():'';
  if(!['applied','linked','ignored','reopened'].includes(action)||!Number.isInteger(revision)||typeof id!=='string'||typeof targetId!=='string')throw new FeedError('请选择有效操作');
  if(reason.length<4||reason.length>300)throw new FeedError('请填写 4 至 300 字的核对依据');
  const row=await db.prepare('SELECT e.*,d.revision,d.action '+entries+' AND e.id=?').bind(id).first();
  if(!row||p.kind&&p.kind!==row.kind||(row.revision||0)!==revision||['applied','linked'].includes(row.action)||
     (row.action==='ignored')!==(action==='reopened'))throw new FeedError('记录已变化，刷新后查看原处理结果',409);
  const f={...JSON.parse(row.payload_json),id},op=crypto.randomUUID();
  const decision=(expression,args)=>db.prepare('INSERT INTO finance_feed_decisions VALUES(?,?,?,?,'+expression+',?,?,?)')
    .bind(id,revision+1,action,targetId,...args,reason,a.id,new Date().toISOString());
  const guard=accessGuard(db,a);
  if(action==='ignored'||action==='reopened'){
    await atomicBatch(db,[guard,decision('?',[''])]);
  }else if(action==='linked'){
    const clock=financeGuardSql(await financeClock(db)),info=await match(db,a,f,config);
    if(!info.canLink||!targetId||targetId!==info.existingId)throw new FeedError('原单已变化，无法关联，请刷新后核对',409);
    await atomicBatch(db,[guard,guardStatement(db,a,'finance.feed.link',clock.sql,clock.args),decision('?',[targetId])]);
  }else{
    if(!targetId||f.kind==='ksher'&&f.transaction!=='collection')throw new FeedError('请选择可登记的原单');
    if(p.confirmed!==true)throw new FeedError('请先核对实际流水和覆盖范围');
    // Commit the business mutation and its receipt together. If either guard fails, neither is saved.
    let committed=false;
    const locked={prepare:s=>db.prepare(s),batch:async statements=>{
      if(committed)throw new FeedError('当前业务不能拆分登记',409);
      const result=await atomicBatch(db,[guard,...statements,decision(ledgerQueries[f.kind],[op,a.id])]);
      committed=true;
      return result.slice(1,-1);
    }};
    await (f.kind==='ads'?applyAdsMatch:applyCashMatch)(locked,a,f,{targetId,reason,operationId:op,bankAccounts:config.bankAccounts||[]});
    if(!committed)throw new FeedError('尚未完成登记，请刷新核对',409);
  }
  return {ok:true,action,id};
}
