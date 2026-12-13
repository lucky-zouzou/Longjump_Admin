import {financeMode} from './finance-scope.mjs';
import {financeClock,financeGuardSql,assertFinanceOpen} from './finance-periods.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
const one=(db,q,a=[])=>db.prepare(q).bind(...a).first();
const rows=async(db,q,a=[])=>{const r=await db.prepare(q).bind(...a).all();if(r.success!==true||!Array.isArray(r.results))throw Error('退货财务来源读取失败');return r.results;};
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const text=(v,label)=>{if(typeof v!=='string'||v.trim().length<3||v.length>1000)fail('请填写'+label);return v.trim();};
const day=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
const validDate=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||v>day())fail('财务日期无效');return v;};
async function access(db,a){const u=await one(db,'SELECT * FROM users WHERE id=?',[a.id]);if(!u?.active||u.role!==a.role||!['管理员','财务'].includes(a.role)||await financeMode(db,a)==='scoped')fail('仅总部财务和管理员可核定实物退货',403);return u;}
const digest=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v)))),n=>n.toString(16).padStart(2,'0')).join('');
const unreversed=(entry,entries)=>entry&&!entries.some(e=>e.reverses_id===entry.id);

export async function warehouseReturnFinanceSnapshot(db,{to=day()}={}){
 const [receipts,reviews,returns,entries,sold,links,distributorRefunds,replacements]=await Promise.all([
  rows(db,`SELECT r.*,i.order_id,i.unit_price,i.shipped_qty,i.returned_qty,o.order_no,o.sale_type,o.version order_version FROM warehouse_return_receipts r JOIN wholesale_order_items i ON i.id=r.source_id JOIN wholesale_orders o ON o.id=i.order_id WHERE r.source_kind='wholesale' AND r.business_date<=? ORDER BY r.business_date,r.id`,[to]),
  rows(db,'SELECT * FROM warehouse_return_finance ORDER BY revision DESC'),rows(db,'SELECT * FROM wholesale_returns'),rows(db,'SELECT * FROM wholesale_finance_entries'),rows(db,'SELECT * FROM wholesale_consignment_sales'),rows(db,'SELECT * FROM warehouse_return_refund_links'),rows(db,"SELECT DISTINCT source_id FROM distributor_refund_allocations WHERE kind='refund'"),rows(db,'SELECT * FROM warehouse_refund_replacements WHERE business_date<=? ORDER BY created_at DESC',[to])
 ]);
 const out=[];
 for(const r of receipts){const review=reviews.find(v=>v.receipt_id===r.id),financial=returns.find(x=>x.warehouse_receipt_id===r.id&&x.business_date<=to),es=entries.filter(e=>e.order_id===r.order_id&&e.business_date<=to),rs=returns.filter(x=>x.order_item_id===r.source_id),ss=sold.filter(s=>s.order_item_id===r.source_id),netSold=ss.reduce((n,s)=>n+s.qty,0)-rs.reduce((n,s)=>n+s.consignment_sold_qty,0);
  const sourceHash=await digest([r.id,r.qty,r.source_id,r.unit_price,r.order_version,r.returned_qty,ss.map(s=>[s.id,s.qty,s.amount]),rs.map(s=>[s.id,s.qty,s.consignment_sold_qty])]);
  const ownLinks=links.filter(l=>l.receipt_id===r.id&&entries.some(e=>e.id===l.refund_id&&e.business_date<=to)).map(l=>{const refund=es.find(e=>e.id===l.refund_id),original=es.find(e=>e.id===l.original_receipt_id);return {...l,valid:!!(unreversed(refund,es)&&unreversed(original,es)),refundReference:refund?.reference||'',originalReference:original?.reference||'',bankReceiptId:original?.bank_receipt_id||null};});
  const credit=financial?(r.sale_type==='consignment'?financial.consignment_sold_qty*r.unit_price:financial.amount):null;
  const validLinks=ownLinks.filter(l=>l.valid),linkedRefundAmount=validLinks.reduce((n,l)=>n+l.amount,0);
  const invalidIds=ownLinks.filter(l=>!l.valid).map(l=>l.id).sort(),validIds=validLinks.map(l=>l.id).sort();
  // A subsequent correction changes the reviewed set; no prior sign-off then applies.
  const replacementHash=invalidIds.length?await digest([r.id,credit,invalidIds,validIds]):null;
  const replacementReview=replacements.find(x=>x.receipt_id===r.id&&x.link_hash===replacementHash);
  out.push({...r,currency:'IDR',sourceHash,review,financial,creditAmount:credit,linkedRefundAmount,replacementHash,replacementReview,refundLinks:ownLinks,netSold,latestSaleActivity:[r.business_date,...ss.map(s=>s.business_date),...rs.map(s=>s.business_date)].sort().at(-1),unsold:r.shipped_qty-r.returned_qty-netSold,financeStatus:financial?(invalidIds.length&&!replacementReview?'refund_changed':'approved'):review?.status==='pending'?(review.source_hash===sourceHash?'pending':'source_changed'):'unreviewed',refundOptions:es.filter(e=>e.kind==='refund'&&unreversed(e,es)&&!distributorRefunds.some(a=>a.source_id===e.id)).map(e=>({id:e.id,reference:e.reference,amount:e.amount,date:e.business_date})),receiptOptions:es.filter(e=>e.kind==='receipt'&&unreversed(e,es)).map(e=>({id:e.id,reference:e.reference,amount:e.amount,date:e.business_date,bankReceiptId:e.bank_receipt_id||null}))});
 }
 return out;
}
export async function readWarehouseReturnFinance(db,a,p={}){await access(db,a);const version=await financeClock(db),items=await warehouseReturnFinanceSnapshot(db,p);if(version!==await financeClock(db))fail('退货来源已变化，请刷新',409);return {version,actorId:a.id,items};}
export async function mutateWarehouseReturnFinance(db,identity,p){
 const a=await access(db,identity);await assertWritable(db);const operationId=text(p.operationId,'操作编号'),payload=JSON.stringify(p),prior=await one(db,'SELECT * FROM warehouse_return_finance_operations WHERE id=?',[operationId]);if(prior){if(prior.actor_id!==a.id||prior.payload_json!==payload)fail('操作编号冲突',409);return {ok:true,id:prior.result_id,replayed:true};}
 const version=await financeClock(db);if(p.version!==version)fail('财务来源已变化，请刷新',409);const all=await warehouseReturnFinanceSnapshot(db),r=all.find(r=>r.id===p.receiptId);if(!r)fail('未找到已实收的线下退货');
 const now=new Date().toISOString(),id=crypto.randomUUID(),st=[],evidence=text(p.evidence,'客户退货约定及财务核对依据'),fg=financeGuardSql(version);
 if(p.action==='submit'){
  if(r.financial||r.review?.status==='pending')fail('已经核定或正在复核，不能重复登记',409);const when=validDate(p.businessDate);await assertFinanceOpen(db,when);if(when<r.business_date)fail('财务核定日期不能早于仓库实收日期');
  if(r.sale_type==='consignment'&&when<r.latestSaleActivity)fail('寄售财务退回日期不能早于已售结算或其他退货日期');
  let qty=0;if(r.sale_type==='consignment'){qty=Number(p.soldQty);if(!Number.isSafeInteger(qty)||qty<0||qty>Math.min(r.qty,r.netSold)||r.qty-qty>r.unsold)fail('请核对寄售退货中已售和未售数量');}if(r.qty>r.shipped_qty-r.returned_qty)fail('退货数量超过未核定的原已发数量',409);
  st.push(db.prepare("INSERT INTO warehouse_return_finance VALUES(?,?,?,'pending',?,?,?,?,?,NULL,'',?,'')").bind(id,r.id,(r.review?.revision||0)+1,when,qty,r.sourceHash,evidence,a.id,now));
 }else if(p.action==='review'){
  const v=r.review;if(!v||v.status!=='pending'||v.id!==p.reviewId)fail('复核单已变化',409);if(v.writer_id===a.id||r.actor_id===a.id)fail('须由另一位总部财务或管理员独立复核',403);if(!['approve','reject'].includes(p.decision))fail('请选择批准或退回');await assertFinanceOpen(db,v.business_date);
  if(p.decision==='approve'&&v.source_hash!==r.sourceHash)fail('原订单、已售或退货数量变化，请退回重新核对',409);
  st.push(db.prepare('UPDATE warehouse_return_finance SET status=?,reviewer_id=?,review_evidence=?,reviewed_at=? WHERE id=?').bind(p.decision==='approve'?'approved':'rejected',a.id,evidence,now,v.id));
  if(p.decision==='approve'){
   const amount=r.qty*r.unit_price;if(!Number.isSafeInteger(amount)||r.qty>r.shipped_qty-r.returned_qty)fail('原订单退货额度需重新核对',409);
   st.push(db.prepare("INSERT INTO wholesale_returns(id,order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,proof_ref,reason,actor_id,created_at,consignment_sold_qty,warehouse_receipt_id) VALUES(?,?,?,?,?,0,'[]',?,?,?,?,?,?,?)").bind(id,r.order_id,r.source_id,r.qty,amount,v.business_date,r.reference,v.evidence+'；独立复核：'+evidence,a.id,now,v.sold_qty,r.id),db.prepare('UPDATE wholesale_order_items SET returned_qty=returned_qty+? WHERE id=?').bind(r.qty,r.source_id),db.prepare('UPDATE wholesale_orders SET version=version+1,updated_at=? WHERE id=?').bind(now,r.order_id));
  }
 }else if(p.action==='reviewRefundReplacement'){
  if(r.financeStatus!=='refund_changed'||!r.replacementHash||p.linkHash!==r.replacementHash)fail('退款关联已变化，请刷新后重新复核',409);
  const valid=r.refundLinks.filter(l=>l.valid);
  if(!valid.length||r.linkedRefundAmount!==r.creditAmount)fail('替代退款尚未足额关联，请核对已有凭据，不要重复退款',409);
  if(valid.some(l=>l.actor_id===a.id))fail('须由另一位总部财务或管理员独立复核替代关系',403);
  const when=day();await assertFinanceOpen(db,when);
  st.push(db.prepare('INSERT INTO warehouse_refund_replacements VALUES(?,?,?,?,?,?,?,?,?,?)').bind(id,r.id,when,r.replacementHash,JSON.stringify(r.refundLinks.filter(l=>!l.valid).map(l=>l.id)),JSON.stringify(valid.map(l=>l.id)),r.linkedRefundAmount,a.id,evidence,now));
 }else if(p.action==='linkRefund'){
  if(!r.financial)fail('先完成实物退货的财务独立核定');const entries=await rows(db,'SELECT * FROM wholesale_finance_entries WHERE order_id=?',[r.order_id]),refund=entries.find(e=>e.id===p.refundId&&e.kind==='refund'),original=entries.find(e=>e.id===p.originalReceiptId&&e.kind==='receipt');if(!unreversed(refund,entries)||!unreversed(original,entries))fail('请选择本订单有效的原收款与已登记银行退款');
  if(await one(db,"SELECT 1 FROM distributor_refund_allocations WHERE kind='refund' AND source_id=? LIMIT 1",[refund.id]))fail('该退款已在分销售后核销，请先在原售后撤销核销后重新核对，不能跨流程重复关联',409);
  if(refund.business_date<r.financial.business_date||refund.business_date<original.business_date)fail('退款日期不能早于原收款和本次退货财务核定');await assertFinanceOpen(db,refund.business_date);
  const amount=Number(p.amount);if(!Number.isSafeInteger(amount)||amount<=0)fail('退款关联金额须为正整数 IDR');const links=await rows(db,'SELECT * FROM warehouse_return_refund_links'),valid=links.filter(l=>unreversed(entries.find(e=>e.id===l.refund_id),entries)&&unreversed(entries.find(e=>e.id===l.original_receipt_id),entries));
  if(amount+r.linkedRefundAmount>r.creditAmount||amount+valid.filter(l=>l.refund_id===refund.id).reduce((n,l)=>n+l.amount,0)>refund.amount||amount+valid.filter(l=>l.original_receipt_id===original.id).reduce((n,l)=>n+l.amount,0)>original.amount)fail('关联金额超过退货、原收款或退款的剩余额度',409);
  st.push(db.prepare('INSERT INTO warehouse_return_refund_links VALUES(?,?,?,?,?,?,?,?)').bind(id,r.id,refund.id,original.id,amount,evidence,a.id,now));
 }else fail('不支持的财务退货动作');
 st.push(db.prepare('INSERT INTO warehouse_return_finance_operations VALUES(?,?,?,?)').bind(operationId,a.id,payload,id),db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),'warehouseReturnFinance.'+p.action,'warehouse_return',r.id,JSON.stringify({reviewId:p.reviewId,decision:p.decision,refundId:p.refundId,originalReceiptId:p.originalReceiptId,amount:p.amount,evidence}),a.id,a.name,now));
 await atomicBatch(db,[guardStatement(db,a,'warehouse.return.finance',fg.sql+" AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1) AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters')",[...fg.args,a.id,a.role,a.role,a.id]),...st]);return {ok:true,id};
}
