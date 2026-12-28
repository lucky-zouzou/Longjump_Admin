// Keep bank evidence separate from money entries. All posting paths reserve
// the same normalized reference in the same transaction as the ledger writes.
import {returnProofKey} from './wholesale-return-proof.mjs';
import {WholesaleError,settlement} from './wholesale.mjs';

export const duplicateRefund='退款流水已登记，请核对原单和未分配余额，勿重复退款。';
export const invalidRefund='请输入有效的退款流水号，最多 160 个字符。';

export async function refundClaim(db,actor,input,customerId,amount,day,parts,now){
  const reference=typeof input==='string'?input.trim():'';
  const key=returnProofKey(reference);
  if(!key||reference.length>160)throw new WholesaleError(400,invalidRefund);
  // Pre-migration evidence is immutable. Normalize it at comparison time,
  // including reversed entries, whose real bank reference stays reserved.
  const prior=await db.prepare(`SELECT reference FROM wholesale_finance_entries WHERE kind='refund'
     UNION ALL SELECT reference FROM wholesale_bank_events WHERE kind='refund'`).all();
  if(!prior.success||!Array.isArray(prior.results))throw new WholesaleError(503,'退款凭据读取失败');
  if(prior.results.some(row=>returnProofKey(row.reference)===key)||
    await db.prepare('SELECT 1 FROM wholesale_refund_claims WHERE reference_key=?').bind(key).first())
    throw new WholesaleError(409,duplicateRefund);
  return db.prepare(`INSERT INTO wholesale_refund_claims
    (reference_key,reference,customer_id,amount,business_date,parts_json,actor_id,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).bind(key,reference,customerId,amount,day,JSON.stringify(parts),actor.id,now);
}

export function refundWarnings(entries,events){
  const reversed=new Set([...entries,...events].map(r=>r.reverses_id).filter(Boolean)),seen=new Set(),warnings=new Map();
  for(const row of [...entries,...events]){
    if(row.kind!=='refund'||reversed.has(row.id))continue;
    const key=returnProofKey(row.reference);
    if(key&&seen.has(key))warnings.set(key,{order:row.reference,type:'退款流水疑似重复，需核对银行原单'});
    seen.add(key);
  }
  return [...warnings.values()];
}

// Check each dated balance from the posting day forward. Later returns,
// receipts or cancelled quantities cannot fund an earlier refund.
export async function assertRefundDate(db,row,fromOrder,amount,day){
  const list=async(sql)=>{
    const result=await db.prepare(sql).bind(row.id).all();
    if(!result.success)throw new WholesaleError(503,'退款凭据读取失败');
    return result.results;
  };
  const entries=await list('SELECT kind,amount,business_date FROM wholesale_finance_entries WHERE '+(fromOrder?'order_id':'bank_receipt_id')+'=?');
  const returns=fromOrder?await list('SELECT * FROM wholesale_returns WHERE order_id=?'):[];
  const sales=fromOrder?await list('SELECT * FROM wholesale_consignment_sales WHERE order_id=?'):[];
  const events=fromOrder?[]:await list('SELECT * FROM wholesale_bank_events WHERE receipt_id=?');
  let cutoff='';
  if(fromOrder&&(row.cancelled_amount||row.status==='cancelled')){
    const action=await db.prepare("SELECT created_at FROM wholesale_operations WHERE order_id=? AND action IN ('orderCloseRemainder','orderCancel') ORDER BY created_at DESC LIMIT 1").bind(row.id).first();
    const time=Date.parse(action?.created_at||row.completed_at||row.updated_at);
    cutoff=Number.isFinite(time)?new Date(time+7*3600000).toISOString().slice(0,10):'9999-12-31';
  }
  const dates=new Set([day,...[...entries,...returns,...sales,...events].map(e=>e.business_date).filter(d=>d>day)]);
  for(const date of dates){
    const byDate=e=>e.business_date<=date;
    const due=fromOrder
      ?settlement(date<cutoff?{...row,status:'approved',cancelled_amount:0}:row,entries.filter(byDate),returns.filter(byDate),sales.filter(byDate)).refundDue
      :row.amount-entries.filter(byDate).reduce((n,e)=>n+(e.kind==='receipt'?e.amount:e.kind==='receipt_unallocate'?-e.amount:0),0)
        -events.filter(byDate).reduce((n,e)=>n+(e.kind==='refund_void'?-e.amount:e.amount),0);
    if(amount>due)throw new WholesaleError(409,'退款业务日期对应的可退余额不足，请核对退货、收款或冲正日期。');
  }
}

export async function reverseRefundGroup(db,actor,p,commit,day,now){
  const claim=await db.prepare('SELECT * FROM wholesale_refund_claims WHERE reference_key=? AND json_array_length(parts_json)>1').bind(returnProofKey(p.originalReference)).first();
  const proof=String(p.reference||'').trim(),note=String(p.note||'').trim();
  if(!claim||!returnProofKey(proof)||proof.length>160||note.length<4||note.length>600||day<claim.business_date||p.confirmed!==true)
    throw new WholesaleError(400,'请核对整笔分摊退款、冲正日期、凭证和原因。');
  const parts=JSON.parse(claim.parts_json),guards=[],args=[],writes=[];
  const conflict=()=>{throw new WholesaleError(409,'分摊明细已变化、已关联售后或已经冲正，请刷新核对。');};
  if(p.amount!==claim.amount||p.customerId!==claim.customer_id||!Array.isArray(p.versions)||p.versions.length!==parts.length)conflict();
  for(const [i,part] of parts.entries()){
    const order=!!part.orderId,source=part.orderId||part.receiptId,entry=part.entryId||part.eventId;
    const ledger=order?'wholesale_finance_entries':'wholesale_bank_events',table=order?'wholesale_orders':'wholesale_bank_receipts',column=order?'order_id':'receipt_id';
    const check=`EXISTS(SELECT 1 FROM ${table} s JOIN ${ledger} e ON e.${column}=s.id
      WHERE s.id=? AND s.version=? AND s.customer_id=? AND e.id=? AND e.amount=? AND e.kind='refund' AND e.business_date=?
      AND NOT EXISTS(SELECT 1 FROM ${ledger} v WHERE v.reverses_id=e.id)
      ${order?"AND NOT EXISTS(SELECT 1 FROM distributor_refund_allocations WHERE kind='refund' AND source_id=e.id)":"AND s.refunded_amount>=e.amount"})`;
    if(!Number.isSafeInteger(p.versions[i]))conflict();
    const bind=[source,p.versions[i],claim.customer_id,entry,part.amount,claim.business_date];
    if(!await db.prepare('SELECT 1 WHERE '+check).bind(...bind).first())conflict();
    guards.push(check);args.push(...bind);
    const ref=proof+' ['+(i+1)+'/'+parts.length+']';
    writes.push(db.prepare(`INSERT INTO ${ledger}(id,${column},kind,amount,reference,business_date,note,actor_id,created_at,reverses_id) VALUES(?,?,'refund_void',?,?,?,?,?,?,?)`)
      .bind((order?'whfin_':'bankevt_')+crypto.randomUUID(),source,part.amount,ref,day,note,actor.id,now,entry),
      order?db.prepare('UPDATE wholesale_orders SET version=version+1,updated_at=? WHERE id=?').bind(now,source)
        :db.prepare('UPDATE wholesale_bank_receipts SET refunded_amount=refunded_amount-?,version=version+1 WHERE id=?').bind(part.amount,source));
  }
  return commit(db,actor,p,claim.customer_id,writes,guards.join(' AND '),args,{originalReference:claim.reference,parts});
}
