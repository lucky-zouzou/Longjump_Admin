// Withdrawal/document shop ownership is stored in versioned data; lot ownership is flat.
export function matchesTreasuryScope(record,{country='',platform='',shopFilter=''}={}){
 return (!country||record.site===country)&&(!platform||record.channel===platform)&&(!shopFilter||(record.shopId??record.data?.shopId)===shopFilter);
}
export function treasuryEntry(params,data){
 const stage=params.get('treasuryStage'),entity=params.get('entity')||'',transaction=data.transactions.find(t=>t.id===entity);
 const requested=['collection','conversion','transfer','allocate'].includes(stage)?stage:transaction?.kind||'collection';
 return {tab:requested==='allocate'&&data.actor.role!=='财务'?'collection':requested,accountsOpen:stage==='accounts'};
}
