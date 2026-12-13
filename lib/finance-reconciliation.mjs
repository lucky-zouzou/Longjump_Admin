const ref=d=>({id:d.id,key:d.business_key,revision:d.revision,date:d.business_date,currency:d.currency});
const signed=d=>d.data.effect===-1?-1:1;
const valid=d=>d.status==='active'&&d.data.effect!==-1;

// This is a read-only proof chain, not another revenue or cash ledger. A receipt
// shared by several settlements contributes only its allocated amount to each.
// Internal conversion/transfer legs stay separate and retain both currencies.
export function platformReconciliation({documents,settlementChecks,execution,from,to}){
 const latest=[...documents.filter(d=>d.business_date<=to).reduce((m,d)=>{const k=d.kind+'|'+d.business_key;if(!m.has(k)||m.get(k).revision<d.revision)m.set(k,d);return m;},new Map()).values()].filter(d=>d.status==='active'&&d.business_date<=to);
 const reversed=new Set(latest.map(d=>d.data.reversalOf).filter(Boolean)),live=latest.filter(d=>valid(d)&&!reversed.has(d.id));
 const receipts=new Map(live.filter(d=>d.kind==='platform_receipt').map(d=>[d.business_key,d]));
 const allocations=latest.filter(d=>d.kind==='platform_allocation');
 return live.filter(d=>d.kind==='platform_settlement'&&d.data.from<=to&&d.data.to>=from).map(d=>{
  const check=settlementChecks.find(s=>s.reference===d.business_key),links=allocations.filter(a=>a.data.debtKey===d.business_key),issues=[];
  const netByCash=new Map();for(const a of links)netByCash.set(a.data.cashKey,(netByCash.get(a.data.cashKey)||0)+a.amount_minor*signed(a));
  const bankLinks=links.map(a=>{const cash=receipts.get(a.data.cashKey),same=!!cash&&cash.currency===d.currency&&cash.site===d.site&&cash.channel===d.channel&&(cash.data.shopId||null)===(d.data.shopId||null)&&cash.counterparty===d.counterparty;
   if(netByCash.get(a.data.cashKey)!==0&&(!same||a.data.cashVersion!==cash?.revision||a.data.debtVersion!==d.revision))issues.push('核销 '+a.business_key+' 的来源、币种、店铺或版本不一致');
   return {...ref(a),effect:signed(a),appliedMinor:a.amount_minor*signed(a),cashAppliedMinor:(a.data.treasuryAllocation?a.data.cashUsedMinor:a.amount_minor)*signed(a),feeMinor:(a.data.treasuryAllocation?a.data.feeMinor||0:0)*signed(a),receipt:cash?{...ref(cash),amountMinor:cash.amount_minor,reference:cash.data.bankReference||cash.data.reference,withdrawalId:cash.data.executionId||null,treasuryId:cash.data.treasuryTxn||null}:null};
  });
  const applied=bankLinks.reduce((n,l)=>n+l.appliedMinor,0),cashApplied=bankLinks.reduce((n,l)=>n+l.cashAppliedMinor,0),fees=bankLinks.reduce((n,l)=>n+l.feeMinor,0),withdrawalIds=new Set(bankLinks.map(l=>l.receipt?.withdrawalId).filter(Boolean));
  if(d.data.gross-d.data.refunds-d.data.fees-d.data.adjustment!==d.amount_minor)issues.push('结算单总额、退款、费用与净额不相符');
  if(applied!==cashApplied+fees||applied<0||applied>d.amount_minor)issues.push('核销现金、手续费与结算余额不相符');
  const withdrawals=(execution.records||[]).filter(w=>w.kind==='withdrawal'&&withdrawalIds.has(w.id)).map(w=>({id:w.id,reference:w.reference,currency:w.currency,amountMinor:w.data.amountMinor,receivedMinor:w.receivedMinor,status:w.status}));
  const movements=(execution.treasury?.transactions||[]).filter(t=>!['cancelled','reversed'].includes(t.status)&&(withdrawalIds.has(t.data.withdrawalId)||t.data.lines?.some(l=>withdrawalIds.has(l.withdrawalId)))).map(t=>({id:t.id,kind:t.kind,reference:t.reference,status:t.status,date:t.business_date,sourceCurrency:t.currency,sourceMinor:t.source_minor,targetCurrency:t.target_currency,targetMinor:t.target_minor,feeMinor:t.fee_minor,lines:t.data.lines?.filter(l=>withdrawalIds.has(l.withdrawalId)).map(l=>({shopId:l.shopId,withdrawalId:l.withdrawalId,sourceLotId:l.sourceLotId||null,sourceMinor:l.sourceMinor??null,targetMinor:l.amountMinor}))||[]}));
  return {...ref(d),shopId:d.data.shopId||null,shop:d.data.shopName||null,site:d.site,channel:d.channel,from:d.data.from,to:d.data.to,asOf:to,settlementStatus:check?.sourceRevenueMinor==null?'来源待核':check.differenceMinor?'期间差额待核对':'已对齐',collectionStatus:applied===d.amount_minor?'已核销':applied>0?'部分核销':'未核销',shipmentMinor:check?.sourceRevenueMinor??null,grossMinor:d.data.gross,refundMinor:d.data.refunds,platformFeeMinor:d.data.fees,adjustmentMinor:d.data.adjustment,settlementNetMinor:d.amount_minor,shipmentDifferenceMinor:check?.differenceMinor??null,missingDates:check?.missingDates||[],bankAppliedMinor:cashApplied,collectionFeeAppliedMinor:fees,unallocatedMinor:d.amount_minor-applied,bankLinks,withdrawals,movements,issues,method:'发货与结算按原单期间核对；到账仅按核销关联归属，换汇与内部转款不重复记收入或回款'};
 });
}
