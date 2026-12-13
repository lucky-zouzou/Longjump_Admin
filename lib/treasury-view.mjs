// Withdrawal/document shop ownership is stored in versioned data; lot ownership is flat.
export function matchesTreasuryScope(record,{country='',platform='',shopFilter=''}={}){
 return (!country||record.site===country)&&(!platform||record.channel===platform)&&(!shopFilter||(record.shopId??record.data?.shopId)===shopFilter);
}
export function treasuryEntry(params,data){
 const stage=params.get('treasuryStage'),entity=params.get('entity')||'',transaction=data.transactions.find(t=>t.id===entity);
 const balance=data.balances?.find(b=>b.accountId+':'+b.currency===entity);
 const requested=stage==='accounts'&&entity==='bank-account'?'transfer':['collection','conversion','transfer','allocate'].includes(stage)?stage:transaction?.kind||(balance?(balance.currency==='CNY'?'transfer':'conversion'):'collection');
 return {tab:requested==='allocate'&&data.actor.role!=='财务'?'collection':requested,accountsOpen:stage==='accounts'};
}

// Share the same eligibility check between manual reporting and the scoped template.
export function canReportCollection(request){
 return ['open','receipt_pending'].includes(request.status)&&!!request.data?.shopId&&request.unreportedMinor>0;
}

export function treasuryStep(data,tab,scope={},entity=''){
 const collections=data.accounts.filter(a=>a.active&&a.kind==='collection');
 const banks=data.accounts.filter(a=>a.active&&a.kind==='bank');
 const requests=data.withdrawals.filter(r=>matchesTreasuryScope(r,scope)&&canReportCollection(r));
 const blockedAccount=tab==='allocate'?'':tab==='transfer'&&!banks.length?'人民币收款账户':!collections.length?'开时归集账户':'';
 const lots=data.lots.filter(l=>l.availableMinor>0&&collections.some(a=>a.id===l.accountId)&&
  (tab==='transfer'?l.currency==='CNY':l.currency!=='CNY')&&matchesTreasuryScope(l,scope));
 const target=lots.find(l=>l.accountId+':'+l.currency===entity);
 const linked=data.balances.some(b=>b.accountId+':'+b.currency===entity);
 const source=linked?target:lots[0];
 const funding=source?{sourceAccountId:source.accountId,currency:source.currency,
  destinationAccountId:tab==='conversion'?source.accountId:banks.length===1?banks[0].id:''}:null;
 return {requests,blockedAccount,funding};
}
