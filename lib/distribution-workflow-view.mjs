// Read-only presentation of existing facts. Mutations still enforce server permissions.
const sum=(items,key)=>items.reduce((n,i)=>n+Number(i[key]||0),0);
const pendingReceipt=o=>o.fulfillment?.awaitingReceipt??((o.fulfillment?.shipped??sum(o.items||[],'shipped_qty'))-(o.fulfillment?.received??sum(o.items||[],'received_qty'))-sum(o.items||[],'unsigned_returned'));
export function domesticActions(o,c,actor){
 const items=o.items||[],f=o.financial||{},entries=o.entries||[],packed=o.fulfillment?.packed??sum(items,'packed_qty'),shipped=sum(items,'shipped_qty'),received=sum(items,'received_qty'),total=o.fulfillment?.workTotal??sum(items,'qty'),out=[];
 const independent=actor.id!==o.creator_id&&actor.id!==o.supply_user_id;
 if(o.cancelPending){const request=(o.cancellations||[]).find(r=>r.status==='pending');if(c.approve&&independent&&request?.actor_id!==actor.id)out.push('orderCancelDecide');return out;}
 const pending=o.remainders?.find(r=>r.status==='pending');
 if(c.approve&&independent&&pending&&pending.actor_id!==actor.id)out.push('remainderDecide');
 if(c.manage&&['draft','rejected'].includes(o.status)&&!packed&&!entries.length&&!f.hasLedgerEntries&&!f.paidMinor)out.push('orderVoid');
 if(c.manage&&['draft','rejected','quoted','contract_pending','approved'].includes(o.status)&&!shipped)out.push('orderCancelRequest');
 if((c.followup||c.manage||c.finance)&&o.status==='approved'&&(f.contractOutstandingMinor>0||f.unsettledConsignmentQty>0))out.push('collectionFollowup');
 if(c.manage){if(['draft','rejected'].includes(o.status))out.push('quoteConfirm','orderRevise');if(o.status==='quoted')out.push('contractSubmit');if(o.status==='approved'&&pendingReceipt(o)>0)out.push('receive');}
 if(c.approve&&independent&&o.status==='contract_pending')out.push('contractDecide');
 if(c.finance&&o.status==='approved'){
  if(f.contractOutstandingMinor>0){
   if(received>0&&f.unsignedMinor>0&&o.settlement_mode!=='consignment')out.unshift('financeConfirm');
   else out.push('financeConfirm');
  }
  if(!o.canShip&&shipped<total&&independent)out.push('releaseConfirm');
  if(o.settlement_mode==='consignment'&&received-sum(items,'returned_qty')+sum(items,'unsigned_returned')>sum(items,'sold_qty')-sum(items,'sold_returned'))out.push('consignmentSale');
 }
 if(c.execute&&o.status==='approved'){
  if(o.canShip&&packed>shipped)out.push('ship');
  if(packed<total)out.push('pack');
 }
 if(c.manage&&o.status==='approved'&&shipped>0&&shipped<total&&!pending)out.push('remainderRequest');
 if(c.approve&&independent){if(['quoted','contract_pending','approved'].includes(o.status)&&!packed)out.push('orderReturn');if(o.status!=='cancelled'&&!shipped)out.push('orderCancel');}
 if(c.finance){
  if((o.paymentSubmissions||[]).some(s=>s.status==='pending'&&s.actor_id!==actor.id))out.push('paymentProofReject');
  if(entries.some(e=>e.kind==='receipt'&&!e.bank_receipt_id&&!entries.some(r=>r.related_id===e.id)))out.push('financeReverse');
  if(entries.filter(e=>!e.bank_receipt_id).reduce((n,e)=>n+(['receipt','refund_reverse'].includes(e.kind)?e.amount_minor:-e.amount_minor),0)>0&&(['draft','rejected','cancelled'].includes(o.status)?f.paidMinor:f.refundDueMinor)>0)out.push('financeRefund');
  if(entries.some(e=>e.kind==='refund'&&!entries.some(r=>r.related_id===e.id)))out.push('financeRefundReverse');
 }
 return out;
}
// Keep cancelled facts available for finance and audit, but remove settled ones from the active list.
export function domesticOrderNeedsFinance(o){return (o.returns||[]).some(r=>r.state==='received')||Number(o.financial?.refundDueMinor||0)>0||(o.paymentSubmissions||[]).some(p=>p.status==='pending');}
export function domesticRemovalAction(o,c,actor){
 const actions=domesticActions(o,c,actor);
 return ['orderVoid','orderCancelDecide','orderCancel','orderCancelRequest'].find(a=>actions.includes(a))||'';
}
export function domesticOrderMatches(o,key,c,actor){
 if(key==='all')return true;
 if(key==='active')return o.status!=='cancelled'||domesticOrderNeedsFinance(o);
 if(key==='cancelled')return o.status==='cancelled';
 if(key==='finance')return domesticOrderNeedsFinance(o);
 if(key==='mine')return (o.returns||[]).some(r=>r.state==='received'&&c.finance||r.state==='requested'&&c.execute&&r.actor_id!==actor.id)||domesticActions(o,c,actor).some(a=>!['remainderRequest','orderRevise','orderReturn','orderVoid','orderCancelRequest','orderCancel','financeReverse','financeRefundReverse'].includes(a))||c.manage&&o.status==='approved'&&(o.financial?.contractOutstandingMinor>0||o.financial?.unsettledConsignmentQty>0);
 if(key==='receipt')return pendingReceipt(o)>0;
 if(key==='overdue')return Boolean(o.financial?.overdue);
 if(key==='collection')return o.status==='approved'&&(o.financial?.contractOutstandingMinor>0||o.financial?.unsettledConsignmentQty>0);
 return false;
}
export function domesticStage(o){
 if(o.status==='cancelled')return 'cancelled';
 if(['draft','rejected'].includes(o.status))return 'quote';
 if(o.status==='quoted')return 'contract';
 if(o.status==='contract_pending')return 'review';
 const f=o.fulfillment;
 if(f.held>0)return 'remainderReview';
 if(f.packed<f.total)return 'pack';
 if(f.shipped<f.total)return o.canShip?'ship':'release';
 if(pendingReceipt(o)>0)return 'receive';
 if(f.refusalPending>0)return (o.returns||[]).some(r=>r.unsigned_qty&&r.state==='received')?'returnCredit':'returnInspect';
 return o.financial?.unsettledConsignmentQty>0?'consignment':o.financial?.contractOutstandingMinor>0?'collection':o.financial?.refundDueMinor>0?'refund':'delivered';
}
export function wholesaleFollowup(o,today=new Date(Date.now()+7*3600000).toISOString().slice(0,10)){
 const mode=o.workflow?.mode||o.sale_type;
 const unsold=mode==='consignment'?Math.max(0,sum(o.items||[],'shipped_qty')-sum(o.items||[],'returned_qty')-sum(o.consignmentSales||[],'qty')+sum(o.returns||[],'consignment_sold_qty')):0;
 const actionable=!['pending','rejected','cancelled'].includes(o.status);
 return {unsold,overdue:Boolean(actionable&&o.due_date&&o.due_date<today&&(Number(o.outstanding)>0||unsold>0)),receiptPending:Number(o.customerReceipt?.pending||0),settled:actionable&&Number(o.outstanding)===0&&Number(o.refundDue)===0&&unsold===0};
}
export function sampleWorkKinds(o,{warehouseReady=true,followContent=false}={}){
 if(['rejected','cancelled'].includes(o.status))return [];
 const c=o.capabilities||{},ships=o.shipments||[],kinds=[];
 if(c.needsHandover)kinds.push('handover');
 if(c.review)kinds.push('review');
 if(c.assign&&(o.status==='approved'||!warehouseReady))kinds.push('assign');
 if(c.ship&&warehouseReady)kinds.push('ship');
 if(c.receipt&&ships.some(s=>!s.receipt))kinds.push('receipt');
 if(c.cost&&ships.some(s=>['sample','freight'].some(k=>!(s.costs||[]).some(v=>v.kind===k))))kinds.push('cost');
 if(followContent&&!(o.party_type==='mcn'&&o.status==='pending')&&o.terms?.sampleOnly!==true&&['approved','executing'].includes(o.contentStatus))kinds.push('content');
 return kinds;
}
