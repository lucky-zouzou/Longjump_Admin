import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {mutateTreasury,readTreasury,treasurySnapshot,treasuryTasks,treasuryDay,treasuryClosureChecks} from '../lib/treasury.mjs';
import {mutateExecution,executionFinanceSummary,executionTasks} from '../lib/execution-finance.mjs';
import {mutateFinanceLedger,readFinanceLedger,ledgerDocuments,latestDocuments} from '../lib/finance-ledger.mjs';
import {matchesTreasuryScope,treasuryEntry} from '../lib/treasury-view.mjs';
import {readClosureCenter,mutateClosureCenter} from '../lib/closure-center.mjs';
import {readAssignedCase,updateAssignedCase,reconciliationTasks} from '../lib/reconciliation-work.mjs';
const D=treasuryDay();
const ago=n=>new Date(Date.parse(D)-n*86400000).toISOString().slice(0,10);
async function setup(){const f=fixture();f.sea={id:'sea-test',name:'TEST海运',role:'海运'};f.sqlite.prepare('INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(f.sea.id,'treasury@test.example',f.sea.name,f.sea.role,D,D);for(const id of ['shop-a','shop-b'])f.sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,1,?,?)').run(id,id,'印尼','TikTok','IDR','NORMAL',D);f.call=(actor,p)=>mutateTreasury(f.db,actor,{operationId:crypto.randomUUID(),businessDate:D,...p});f.exec=(actor,p)=>mutateExecution(f.db,actor,{operationId:crypto.randomUUID(),businessDate:D,...p});await f.exec(f.users.admin,{action:'grant',userId:f.sea.id,capabilities:['withdrawals'],reason:'TEST授权'});f.acc=(await f.call(f.users.finance,{action:'accountCreate',name:'TEST开时',accountRef:'TEST-COLLECT',kind:'collection',ownership:'company',evidence:'TEST公司账户'})).id;f.bank=(await f.call(f.users.finance,{action:'accountCreate',name:'TEST品链卡',accountRef:'TEST-BANK',kind:'bank',ownership:'company',evidence:'TEST银行依据'})).id;f.get=id=>f.sqlite.prepare('SELECT * FROM treasury_transactions WHERE id=?').get(id);f.step=(actor,id,action,p={})=>f.call(actor,{id,version:f.get(id).version,action,...p});f.request=p=>f.call(f.sea,{action:'request',destinationAccountId:f.acc,shopId:'shop-a',currency:'IDR',amount:'1000',reference:crypto.randomUUID(),withdrawnAt:new Date().toISOString(),expectedDate:D,evidence:'TEST提现',...p});f.collect=async(p={})=>{const r=await f.request(p);return (await f.call(f.sea,{action:'collection',withdrawalId:r.id,destinationAccountId:f.acc,sourceAmount:p.amount||'1000',receivedAmount:p.amount||'1000',bankReference:crypto.randomUUID(),evidence:'TEST到账',...p})).id;};f.verify=id=>f.step(f.users.finance,id,'verify',{evidence:'TEST银行核验',actualConfirmed:true,counterparty:'TEST平台'});return f;}

test('reported collection creates no cash; finance verification closes original currency receipt exactly once',async()=>{const f=await setup();try{const id=await f.collect();assert.equal((await treasurySnapshot(f.db)).lots.length,0);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,0);await assert.rejects(()=>f.step(f.sea,id,'verify',{actualConfirmed:true,evidence:'TEST'}),/财务/);await f.verify(id);const s=await readTreasury(f.db,f.users.finance);assert.equal(s.balances[0].balanceMinor,100000);assert((await treasuryTasks(f.db,f.sea)).some(t=>t.title==='安排原币换汇'));assert.equal(s.withdrawals[0].receivedMinor,100000);assert.equal(s.documents[0].currency,'IDR');assert.equal(s.documents[0].data.shopId,'shop-a');await assert.rejects(()=>f.verify(id),/财务|核实/);assert.equal((await executionFinanceSummary(f.db)).currencies.find(c=>c.currency==='IDR').receivedMinor,100000);}finally{f.sqlite.close();}});
test('two shops merge conversion, split transfer, reserve funds and preserve each source without duplicate receipts',async()=>{const f=await setup();try{for(const shopId of ['shop-a','shop-b'])await f.verify(await f.collect({shopId}));let s=await treasurySnapshot(f.db);const conversion=(await f.call(f.sea,{action:'conversion',sourceAccountId:f.acc,destinationAccountId:f.acc,currency:'IDR',sources:s.lots.map(l=>({lotId:l.id,amount:'1000'})),receivedAmount:'0.70',feeAmount:'0.02',reference:'TEST-FX',evidence:'TEST实际换汇'})).id;s=await treasurySnapshot(f.db);assert.equal(s.balances[0].reservedMinor,200000);await assert.rejects(()=>f.call(f.sea,{action:'conversion',sourceAccountId:f.acc,destinationAccountId:f.acc,currency:'IDR',sources:[{lotId:s.lots[0].id,amount:'1'}],receivedAmount:'1',reference:'TEST-DOUBLE',evidence:'TEST'}),/可用余额/);await f.verify(conversion);s=await treasurySnapshot(f.db);const cny=s.lots.filter(l=>l.currency==='CNY');assert.deepEqual(cny.map(l=>l.amountMinor),[35,35]);assert.equal(s.fx.find(f=>f.currency==='IDR').windows[0].netRate,.00035);const transfer=(await f.call(f.sea,{action:'transfer',sourceAccountId:f.acc,destinationAccountId:f.bank,currency:'CNY',sources:cny.map(l=>({lotId:l.id,amount:'0.20'})),receivedAmount:'0.38',feeAmount:'0.02',reference:'TEST-TR',expectedDate:D,evidence:'TEST转款'})).id;await assert.rejects(()=>f.verify(transfer),/核实/);await f.step(f.sea,transfer,'arrived',{evidence:'TEST银行入账'});await f.verify(transfer);s=await treasurySnapshot(f.db);assert.equal(s.balances.find(b=>b.accountId===f.bank).balanceMinor,38);assert.equal(s.balances.find(b=>b.currency==='CNY'&&b.accountId===f.acc).balanceMinor,30);assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM finance_documents WHERE kind='platform_receipt'").get().n,2);assert.deepEqual(new Set(s.lots.filter(l=>l.accountId===f.bank).map(l=>l.shopId)),new Set(['shop-a','shop-b']));await assert.rejects(()=>f.step(f.users.finance,conversion,'reverse',{reason:'TEST更正'}),/后续/);}finally{f.sqlite.close();}});
test('partial reports and cancel release only the submitted portion; instant request can explicitly clear shop balance',async()=>{const f=await setup();try{const r=await f.request({alreadyArrived:true,zeroBalanceConfirmed:true,sourceAmount:'400',receivedAmount:'390',feeAmount:'10',bankReference:'TEST-PART',arrivalEvidence:'TEST即时到账'});let s=await readTreasury(f.db,f.sea);assert.equal(s.withdrawals[0].unreportedMinor,60000);assert.equal((await executionFinanceSummary(f.db)).balances[0].pendingMinor,0);const t=s.transactions[0];await f.step(f.sea,t.id,'cancel',{reason:'TEST录错'});s=await readTreasury(f.db,f.sea);assert.equal(s.withdrawals[0].unreportedMinor,100000);await f.call(f.sea,{action:'requestCancel',id:r.id,version:s.withdrawals[0].version,reason:'TEST原申请取消'});assert.equal((await readTreasury(f.db,f.sea)).withdrawals[0].status,'cancelled');await assert.rejects(()=>f.call(f.sea,{action:'collection',withdrawalId:r.id,sourceAmount:'1',receivedAmount:'1',bankReference:'BAD',evidence:'TEST'}),/有效/);}finally{f.sqlite.close();}});
test('fees clear gross platform receivable while cash is net, no generic bypass, reversal requires deallocation',async()=>{const f=await setup();try{const id=await f.collect({sourceAmount:'1000',receivedAmount:'990',feeAmount:'10'});await f.verify(id);let s=await readTreasury(f.db,f.users.finance);const cash=s.documents[0];await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_settlement',businessKey:'TEST-DEBT',revision:0,reference:'TEST-SETTLEMENT',shopId:'shop-a',from:D,to:D,gross:'1000',refunds:'0',fees:'0',adjustment:'0',reconciliationNote:'TEST平台对账',businessDate:D,counterparty:'TEST平台',site:'印尼',channel:'TikTok',currency:'IDR',amount:'1000',data:{shopId:'shop-a',shopName:'shop-a'},evidence:'TEST结算',reason:'TEST登记'});await f.call(f.users.finance,{action:'allocate',cashKey:cash.business_key,debtKey:'TEST-DEBT',amount:'990',feeAmount:'10',evidence:'TEST流水对应',reason:'TEST核销'});s=await readTreasury(f.db,f.users.finance);assert.equal(s.documents.find(d=>d.kind==='platform_receipt').remainingMinor,0);assert.equal(s.documents.find(d=>d.kind==='platform_settlement').remainingMinor,0);const ledger=await readFinanceLedger(f.db,f.users.finance,{month:D.slice(0,7)});assert(ledger.balances.filter(b=>b.kind==='platform_receipt'||b.kind==='platform_settlement').every(b=>b.remaining===0));await assert.rejects(()=>f.step(f.users.finance,id,'reverse',{reason:'TEST更正'}),/先.*解除核销/);const alloc=f.sqlite.prepare("SELECT * FROM finance_documents WHERE kind='platform_allocation'").get();await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_allocation',businessKey:alloc.business_key,revision:1,status:'void',businessDate:D,currency:'IDR',counterparty:'TEST平台',site:'印尼',channel:'TikTok',amount:'1000',evidence:'TEST',reason:'TEST取消核销'});await f.step(f.users.finance,id,'reverse',{reason:'TEST原到账错误'});assert.equal((await treasurySnapshot(f.db)).lots.length,0);}finally{f.sqlite.close();}});
test('CSV preview is read-only and imports validate the whole batch, exact currency, source and references',async()=>{const f=await setup();try{const r=await f.request({reference:'TEST-REQUEST'}),row={withdrawalReference:'TEST-REQUEST',accountRef:'TEST-COLLECT',currency:'IDR',bankReference:'TEST-CSV',businessDate:D,sourceAmount:'500',receivedAmount:'500',feeAmount:'0',evidence:'TEST开时流水'};const before=f.sqlite.prepare('SELECT COUNT(*) n FROM treasury_events').get().n;await f.call(f.sea,{action:'importPreview',rows:[row]});assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM treasury_events').get().n,before);await assert.rejects(()=>f.call(f.sea,{action:'importCollections',rows:[row,{...row,bankReference:'TEST-CSV2',currency:'USD'}]}),/第3行.*币种/);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM treasury_transactions').get().n,0);await assert.rejects(()=>f.call(f.sea,{action:'importCollections',rows:[row,row]}),/重复/);await f.call(f.sea,{action:'importCollections',rows:[row]});assert.equal((await readTreasury(f.db,f.sea)).withdrawals.find(x=>x.id===r.id).unreportedMinor,50000);await assert.rejects(()=>f.call(f.sea,{action:'importCollections',rows:[{...row,bankReference:'TEST-OVER',sourceAmount:'600',receivedAmount:'600'}]}),/超过/);}finally{f.sqlite.close();}});
test('idempotency, revoked grants, stale version and old API cannot bypass treasury chain',async()=>{const f=await setup();try{const p={action:'request',operationId:crypto.randomUUID(),destinationAccountId:f.acc,shopId:'shop-a',currency:'IDR',amount:'100',reference:'TEST-IDEM',withdrawnAt:new Date().toISOString(),expectedDate:D,evidence:'TEST'};const r=await f.call(f.sea,p);assert.equal((await f.call(f.sea,p)).replayed,true);const old=f.sqlite.prepare('SELECT * FROM execution_records WHERE id=?').get(r.id);await assert.rejects(()=>f.exec(f.users.finance,{action:'receipt',id:r.id,version:old.version,amount:'100',sourceAmount:'100',currency:'IDR',account:'TEST',bankReference:'TEST-BYPASS',actualConfirmed:true,evidence:'TEST',reason:'TEST'}),/归集链路/);await f.exec(f.users.admin,{action:'grant',userId:f.sea.id,capabilities:[],reason:'TEST撤权'});await assert.rejects(()=>readTreasury(f.db,f.sea),/未授予/);assert(!(await executionTasks(f.db,f.users.admin)).some(t=>t.title==='更新店铺待提现余额'));}finally{f.sqlite.close();}});
test('closed periods, scoped finance and concurrent permission changes prevent all writes',async()=>{const f=await setup();try{const id=await f.collect();f.sqlite.prepare("INSERT INTO finance_period_events VALUES('closed',?,1,'closed','{}','TEST',?,?)").run(D.slice(0,7),f.users.admin.id,D);await assert.rejects(()=>f.verify(id),/关账/);assert.equal(f.get(id).status,'reported');f.sqlite.prepare("INSERT INTO finance_access_modes VALUES(?, 'scoped', ?, 'TEST', ?)").run(f.users.finance.id,f.users.admin.id,D);await assert.rejects(()=>readTreasury(f.db,f.users.finance),/总部财务/);}finally{f.sqlite.close();}const g=await setup();try{const id=await g.collect(),batch=g.db.batch;g.db.batch=async statements=>{g.sqlite.prepare("INSERT INTO finance_access_modes VALUES(?, 'scoped', ?, 'TEST', ?)").run(g.users.finance.id,g.users.admin.id,D);return batch(statements);};await assert.rejects(()=>g.verify(id),/变化/);assert.equal(g.get(id).status,'reported');assert.equal(g.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,0);}finally{g.sqlite.close();}});
test('request requires active exact shop, accounts have explicit ownership, no implicit shop zero or forecast FX',async()=>{const f=await setup();try{await assert.rejects(()=>f.request({shopId:'unknown'}),/店铺/);await assert.rejects(()=>f.call(f.sea,{action:'accountCreate',name:'BAD'}),/财务/);await f.request();assert.equal((await executionFinanceSummary(f.db)).balances.length,0);const s=await treasurySnapshot(f.db);assert(s.fx.every(f=>f.windows.every(w=>w.rate===null)));const custody=await f.call(f.users.finance,{action:'accountCreate',name:'TEST代收',accountRef:'TEST-PERSON',kind:'bank',ownership:'custody',evidence:'TEST财务归属'});assert.equal((await readTreasury(f.db,f.users.finance)).accounts.find(a=>a.id===custody.id).ownership,'custody');f.sqlite.prepare("UPDATE qianyi_shops SET active=0 WHERE id='shop-a'").run();await assert.rejects(()=>f.request(),/使用/);}finally{f.sqlite.close();}});
test('pending conversion cancellation restores balance; finance reversal cannot bypass source allocations',async()=>{const f=await setup();try{const id=await f.collect();await f.verify(id);const lot=(await treasurySnapshot(f.db)).lots[0];const p={action:'conversion',sourceAccountId:f.acc,destinationAccountId:f.acc,currency:'IDR',sources:[{lotId:lot.id,amount:'500'}],receivedAmount:'0.18',reference:'TEST-CANCEL-FX',evidence:'TEST'};const c=(await f.call(f.sea,p)).id;await assert.rejects(()=>f.step(f.users.finance,id,'reverse',{reason:'TEST'}),/后续/);await f.step(f.sea,c,'cancel',{reason:'TEST未成交'});assert.equal((await treasurySnapshot(f.db)).lots[0].availableMinor,100000);const fresh=(await f.call(f.sea,p)).id;await f.verify(fresh);await f.step(f.users.finance,fresh,'reverse',{reason:'TEST更正成交'});assert.equal((await treasurySnapshot(f.db)).lots[0].availableMinor,100000);await f.step(f.users.finance,id,'reverse',{reason:'TEST更正到账'});assert.equal((await executionFinanceSummary(f.db)).currencies.find(c=>c.currency==='IDR').receivedMinor,0);}finally{f.sqlite.close();}});
test('partial verification keeps other reported portions awaiting finance rather than marking them unreported',async()=>{const f=await setup();try{const r=await f.request(),ids=[];for(const n of ['400','600'])ids.push((await f.call(f.sea,{action:'collection',withdrawalId:r.id,destinationAccountId:f.acc,sourceAmount:n,receivedAmount:n,bankReference:'TEST-PART-'+n,evidence:'TEST'})).id);await f.verify(ids[0]);let view=await readTreasury(f.db,f.users.finance);assert.equal(view.withdrawals[0].status,'receipt_pending');assert.equal(view.withdrawals[0].unreportedMinor,0);await f.step(f.sea,ids[1],'cancel',{reason:'TEST纠错'});view=await readTreasury(f.db,f.sea);assert.equal(view.withdrawals[0].status,'open');assert.equal(view.withdrawals[0].unreportedMinor,60000);}finally{f.sqlite.close();}});

test('arrival import explains cancelled source and missing account without writing any part of a batch',async()=>{
 const f=await setup();try{
  await f.request({reference:'VALID-REQUEST'});
  const cancelled=await f.request({reference:'CANCELLED-REQUEST'});
  await f.call(f.sea,{action:'requestCancel',id:cancelled.id,version:1,reason:'TEST实际取消'});
  const row={withdrawalReference:'VALID-REQUEST',accountRef:'TEST-COLLECT',currency:'IDR',bankReference:'TEST-IMPORT-DIAGNOSTIC',businessDate:D,sourceAmount:'100',receivedAmount:'100',feeAmount:'0',evidence:'TEST实际到账流水'};
  const cases=[
   [{withdrawalReference:''},/申请编号为空/],
   [{withdrawalReference:'UNKNOWN'},/未找到归集申请.*UNKNOWN/],
   [{withdrawalReference:'CANCELLED-REQUEST'},/CANCELLED-REQUEST.*已取消.*不能导入/],
   [{accountRef:''},/账户识别号为空/],
   [{accountRef:'TEST开时'},/未找到开时账户识别号.*勿填账户名称/],
   [{accountRef:'TEST-BANK'},/不是开时归集账户/],
   [{currency:'USD'},/原单为 IDR.*文件为 USD/],
   [{businessDate:''},/到账日期为空/],
  ];
  for(const [changes,expected]of cases)await assert.rejects(()=>f.call(f.sea,{action:'importPreview',rows:[{...row,...changes}]}),expected);
  await assert.rejects(()=>f.call(f.sea,{action:'importCollections',rows:[row,{...row,withdrawalReference:'CANCELLED-REQUEST',bankReference:'TEST-CANCELLED'}]}),/第3行.*已取消/);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM treasury_transactions').get().n,0,'valid first row must not be saved before invalid second row');
  await f.call(f.users.finance,{action:'accountStatus',id:f.acc,active:false,reason:'TEST停用'});
  await assert.rejects(()=>f.call(f.sea,{action:'importPreview',rows:[row]}),/账户.*已停用/);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM finance_documents').get().n,0);
 }finally{f.sqlite.close();}
});

test('reported but unverified arrivals exhaust import allowance and require review instead of another receipt',async()=>{
 const f=await setup();try{
  await f.request({reference:'FULL-REQUEST'});
  const row={withdrawalReference:'FULL-REQUEST',accountRef:'TEST-COLLECT',currency:'IDR',bankReference:'TEST-FULL',businessDate:D,sourceAmount:'1000',receivedAmount:'1000',feeAmount:'0',evidence:'TEST实际到账流水'};
  await f.call(f.sea,{action:'importCollections',rows:[row]});
  await assert.rejects(()=>f.call(f.sea,{action:'importPreview',rows:[{...row,bankReference:'TEST-REPEAT'}]}),/已全部报告到账.*待财务核实/);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM treasury_transactions').get().n,1);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM finance_documents').get().n,0,'import reports cannot silently become finance-confirmed cash');
 }finally{f.sqlite.close();}
});

async function crossDayTransfer(f,date=ago(2)){
 const collection=await f.collect({businessDate:date,withdrawnAt:date+'T04:00:00Z'});await f.verify(collection);
 const lot=(await treasurySnapshot(f.db)).lots[0];
 const conversion=(await f.call(f.sea,{action:'conversion',businessDate:date,sourceAccountId:f.acc,destinationAccountId:f.acc,currency:'IDR',sources:[{lotId:lot.id,amount:'1000'}],receivedAmount:'1',reference:'TEST-CROSS-FX',evidence:'TEST实际换汇'})).id;await f.verify(conversion);
 const cny=(await treasurySnapshot(f.db)).lots.find(l=>l.currency==='CNY');
 const transfer=(await f.call(f.sea,{action:'transfer',businessDate:date,sourceAccountId:f.acc,destinationAccountId:f.bank,currency:'CNY',sources:[{lotId:cny.id,amount:'1'}],receivedAmount:'1',reference:'TEST-CROSS-TRANSFER',expectedDate:D,evidence:'TEST已汇出'})).id;
 return transfer;
}

test('historical bank balances use actual arrival day, keeping earlier transfers reserved in transit',async()=>{
 const f=await setup();try{
  const id=await crossDayTransfer(f);await f.step(f.sea,id,'arrived',{evidence:'TEST今日到账'});await f.verify(id);
  const before=await treasurySnapshot(f.db,{to:ago(1)}),after=await treasurySnapshot(f.db);
  assert.equal(before.balances.find(b=>b.accountId===f.bank)?.balanceMinor||0,0,'bank must not show money before it arrived');
  assert.equal(before.transactions.find(t=>t.id===id).status,'pending');
  assert.equal(before.balances.find(b=>b.accountId===f.acc&&b.currency==='CNY').reservedMinor,100);
  assert.equal(after.balances.find(b=>b.accountId===f.bank).balanceMinor,100);
  assert.equal(after.lots.find(l=>l.accountId===f.bank).businessDate,D);
 }finally{f.sqlite.close();}
});

test('finance cannot backdate transfer verification ahead of reported bank arrival',async()=>{
 const f=await setup();try{
  const id=await crossDayTransfer(f);await f.step(f.sea,id,'arrived',{evidence:'TEST今日到账'});
  await assert.rejects(()=>f.step(f.users.finance,id,'verify',{businessDate:ago(1),evidence:'TEST核实',actualConfirmed:true}),/早于.*到账/);
  assert.equal(f.get(id).status,'reported');await f.verify(id);
 }finally{f.sqlite.close();}
});

test('arrival reporter cannot verify own evidence after a role change, even if another person created transfer',async()=>{
 const f=await setup();try{
  const id=await crossDayTransfer(f);await f.step(f.users.admin,id,'arrived',{evidence:'TEST管理员代报到账'});
  f.sqlite.prepare("UPDATE users SET role='财务' WHERE id=?").run(f.users.admin.id);
  await assert.rejects(()=>f.step({...f.users.admin,role:'财务'},id,'verify',{evidence:'TEST自行核实',actualConfirmed:true}),/另一位财务/);
  assert.equal(f.get(id).status,'reported');await f.verify(id);
 }finally{f.sqlite.close();}
});

test('shop filter preserves the selected shop requests and excludes other shops across both record shapes',()=>{
 const scope={country:'印尼',platform:'TikTok',shopFilter:'shop-a'};
 const base={site:'印尼',channel:'TikTok'};
 const records=[{...base,id:'withdrawal-a',data:{shopId:'shop-a'}},{...base,id:'withdrawal-b',data:{shopId:'shop-b'}},{...base,id:'lot-a',shopId:'shop-a'},{...base,id:'legacy-no-shop'}];
 assert.deepEqual(records.filter(r=>matchesTreasuryScope(r,scope)).map(r=>r.id),['withdrawal-a','lot-a']);
 assert.equal(matchesTreasuryScope({...base,data:{shopId:'shop-a'},site:'泰国'},scope),false);
 assert.equal(matchesTreasuryScope({...base,data:{shopId:'shop-a'},channel:'Shopee'},scope),false);
 assert.equal(records.filter(r=>matchesTreasuryScope(r)).length,4);
});

test('finance can reactivate an idle account but cannot disable money or unverified arrivals',async()=>{
 const f=await setup();try{
  const p={action:'accountStatus',id:f.acc,reason:'TEST账户状态维护'};
  await f.call(f.users.finance,{...p,active:false});
  await assert.rejects(()=>f.request(),/有效开时归集/);
  await assert.rejects(()=>f.call(f.sea,{...p,active:true}),/财务/);
  await f.call(f.users.finance,{...p,active:true});
  const id=await f.collect();await assert.rejects(()=>f.call(f.users.finance,{...p,active:false}),/余额或待核实/);
  await f.verify(id);await assert.rejects(()=>f.call(f.users.finance,{...p,active:false}),/余额或待核实/);
  assert.equal((await readTreasury(f.db,f.users.finance)).accounts.find(a=>a.id===f.acc).active,1);
 }finally{f.sqlite.close();}
});

test('closure checks follow real money through accounts, partial reports, verification, settlement and internal transfers',async()=>{
 const f=await setup();try{
  assert.deepEqual(await treasuryClosureChecks(f.db),[]);
  await f.call(f.users.finance,{action:'accountStatus',id:f.acc,active:false,reason:'TEST停用'});
  assert((await treasuryClosureChecks(f.db)).some(c=>c.key==='treasury:accounts'),'a bank account cannot stand in for an active collection account');
  await f.call(f.users.finance,{action:'accountStatus',id:f.acc,active:true,reason:'TEST启用'});
  await f.call(f.users.finance,{action:'accountStatus',id:f.bank,active:false,reason:'TEST停用'});
  assert((await treasuryClosureChecks(f.db)).some(c=>c.key==='treasury:bank-account'));
  await f.call(f.users.finance,{action:'accountStatus',id:f.bank,active:true,reason:'TEST启用'});
  const request=await f.request(),ids=[];
  for(const n of ['400','600'])ids.push((await f.call(f.sea,{action:'collection',withdrawalId:request.id,destinationAccountId:f.acc,sourceAmount:n,receivedAmount:n,bankReference:'TEST-CLOSURE-'+n,evidence:'TEST到账'})).id);
  let checks=await treasuryClosureChecks(f.db);
  assert(!checks.some(c=>c.key==='treasury:withdrawal:'+request.id),'fully reported money must await review, not another arrival report');
  assert.equal(checks.filter(c=>c.key.startsWith('treasury:transaction:')).length,2);
  const taskKey='closure:treasury:transaction:'+ids[0];let center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});
  await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[taskKey],version:center.version});
  for(const id of ids)await f.verify(id);
  center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});
  assert(center.items.find(c=>c.key===taskKey).awaitingRecheck);
  assert.equal(center.items.filter(c=>c.key.startsWith('closure:treasury:allocation:')).length,2,'verified cash still needs settlement allocation');
  await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[taskKey],version:center.version});
  assert.equal(f.sqlite.prepare('SELECT state FROM reconciliation_cases WHERE case_key=?').get(taskKey).state,'resolved');
  await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_settlement',businessKey:'TEST-CLOSURE-DEBT',revision:0,reference:'TEST-CLOSURE-SETTLEMENT',shopId:'shop-a',from:D,to:D,gross:'1000',refunds:'0',fees:'0',adjustment:'0',reconciliationNote:'TEST平台对账',businessDate:D,counterparty:'TEST平台',site:'印尼',channel:'TikTok',currency:'IDR',amount:'1000',data:{shopId:'shop-a',shopName:'shop-a'},evidence:'TEST结算',reason:'TEST登记'});
  for(const cash of (await readTreasury(f.db,f.users.finance)).documents.filter(d=>d.kind==='platform_receipt'))await f.call(f.users.finance,{action:'allocate',cashKey:cash.business_key,debtKey:'TEST-CLOSURE-DEBT',amount:String(cash.amount_minor/100),evidence:'TEST真实对应',reason:'TEST核销'});
  let s=await treasurySnapshot(f.db);
  const conversion=(await f.call(f.sea,{action:'conversion',sourceAccountId:f.acc,destinationAccountId:f.acc,currency:'IDR',sources:s.lots.map(l=>({lotId:l.id,amount:String(l.availableMinor/100)})),receivedAmount:'1',reference:'TEST-CLOSURE-FX',evidence:'TEST换汇'})).id;
  checks=await treasuryClosureChecks(f.db);assert(checks.some(c=>c.key==='treasury:transaction:'+conversion));assert(!checks.some(c=>c.key.startsWith('treasury:balance:')),'reserved amounts cannot be requested again');await f.verify(conversion);
  checks=await treasuryClosureChecks(f.db);assert(checks.some(c=>c.issue.includes('待安排人民币转款')));
  s=await treasurySnapshot(f.db);const transfer=(await f.call(f.sea,{action:'transfer',sourceAccountId:f.acc,destinationAccountId:f.bank,currency:'CNY',sources:s.lots.filter(l=>l.currency==='CNY').map(l=>({lotId:l.id,amount:String(l.availableMinor/100)})),receivedAmount:'1',reference:'TEST-CLOSURE-TR',expectedDate:D,evidence:'TEST转款'})).id;
  checks=await treasuryClosureChecks(f.db);assert.equal(checks.find(c=>c.key==='treasury:transaction:'+transfer).scope.handler,'execution');
  const transferKey='closure:treasury:transaction:'+transfer;
  center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[transferKey],version:center.version});
  await mutateClosureCenter(f.db,f.users.admin,{action:'assign',items:[{key:transferKey,version:1}],ownerId:f.sea.id,reviewDate:D,evidence:'TEST经办跟进到账'});
  await f.step(f.sea,transfer,'arrived',{evidence:'TEST实际到账'});checks=await treasuryClosureChecks(f.db);assert.equal(checks.find(c=>c.key==='treasury:transaction:'+transfer).scope.handler,'finance');
  center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[transferKey],version:center.version});
  const handoff=f.sqlite.prepare('SELECT * FROM reconciliation_cases WHERE case_key=?').get(transferKey);assert.equal(handoff.owner_id,null,'new finance stage must be reassigned');
  await assert.rejects(()=>readAssignedCase(f.db,f.sea,transferKey),/授权/);
  await mutateClosureCenter(f.db,f.users.admin,{action:'assign',items:[{key:transferKey,version:handoff.version}],ownerId:f.users.finance.id,reviewDate:D,evidence:'TEST独立财务核实'});
  await f.verify(transfer);assert.deepEqual(await treasuryClosureChecks(f.db),[]);
  assert.equal((await treasurySnapshot(f.db)).balances.find(b=>b.accountId===f.bank).balanceMinor,100);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM finance_documents WHERE kind='platform_receipt'").get().n,2,'internal movements do not create more receipts');
 }finally{f.sqlite.close();}
});

test('treasury followup can go to an authorized executor, never finance verification or a revoked executor',async()=>{
 const f=await setup();try{
  const request=await f.request(),key='closure:treasury:withdrawal:'+request.id;
  let center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[key],version:center.version});
  const assign={action:'assign',items:[{key,version:1}],ownerId:f.sea.id,reviewDate:D,evidence:'TEST跟进到账'};
  await mutateClosureCenter(f.db,f.users.admin,assign);
  let c=await readAssignedCase(f.db,f.sea,key);assert.equal(c.scope.handler,'execution');assert((await reconciliationTasks(f.db,f.sea)).some(t=>t.reconciliationKey===key));
  await updateAssignedCase(f.db,f.sea,{key,version:c.version,state:'waiting_source',reviewDate:D,evidence:'TEST等待真实银行流水'});
  const id=(await f.call(f.sea,{action:'collection',withdrawalId:request.id,destinationAccountId:f.acc,sourceAmount:'1000',receivedAmount:'1000',bankReference:'TEST-CLOSURE-ROLE',evidence:'TEST到账'})).id,verifyKey='closure:treasury:transaction:'+id;
  center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[verifyKey],version:center.version});
  await assert.rejects(()=>mutateClosureCenter(f.db,f.users.admin,{...assign,items:[{key:verifyKey,version:1}]}),/岗位/);
  await f.exec(f.users.admin,{action:'grant',userId:f.sea.id,capabilities:[],reason:'TEST撤权'});
  await assert.rejects(()=>readAssignedCase(f.db,f.sea,key),/授权/);assert(!(await reconciliationTasks(f.db,f.sea)).some(t=>t.reconciliationKey===key));
  await f.exec(f.users.admin,{action:'grant',userId:f.sea.id,capabilities:['withdrawals'],reason:'TEST重新授权'});
  c=await readAssignedCase(f.db,f.sea,key);const batch=f.db.batch;
  f.db.batch=async statements=>{f.sqlite.prepare("DELETE FROM execution_grants WHERE user_id=? AND capability='withdrawals'").run(f.sea.id);return batch(statements);};
  await assert.rejects(()=>updateAssignedCase(f.db,f.sea,{key,version:c.version,state:'recheck',reviewDate:D,evidence:'TEST交错撤权'}),/变化/);
  assert.equal(f.sqlite.prepare('SELECT version FROM reconciliation_cases WHERE case_key=?').get(key).version,c.version);
 }finally{f.sqlite.close();}
});

test('failed treasury source reads cannot make a tracked followup look resolved',async()=>{
 const f=await setup();try{
  const id=await f.collect(),key='closure:treasury:transaction:'+id;let center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});
  await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[key],version:center.version});center=await readClosureCenter(f.db,f.users.admin,{kind:'treasury'});
  const prepare=f.db.prepare;f.db.prepare=q=>q.includes('FROM treasury_transactions WHERE business_date')?{bind(){return this;},async all(){return {success:false,error:'TEST unavailable'};}}:prepare(q);
  await assert.rejects(()=>mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[key],version:center.version}),/资金来源读取失败/);
  assert.equal(f.sqlite.prepare('SELECT state FROM reconciliation_cases WHERE case_key=?').get(key).state,'open');
 }finally{f.sqlite.close();}
});

test('task links select their real treasury stage without exposing finance-only allocation to executors',()=>{
 const data={actor:{role:'财务'},transactions:[{id:'transfer-id',kind:'transfer'}]};
 assert.equal(treasuryEntry(new URLSearchParams('entity=transfer-id'),data).tab,'transfer');
 assert.equal(treasuryEntry(new URLSearchParams('treasuryStage=allocate&entity=transfer-id'),data).tab,'allocate');
 assert.equal(treasuryEntry(new URLSearchParams('treasuryStage=accounts'),data).accountsOpen,true);
 assert.deepEqual(treasuryEntry(new URLSearchParams('treasuryStage=accounts&entity=bank-account'),data),{tab:'transfer',accountsOpen:true});
 assert.equal(treasuryEntry(new URLSearchParams('treasuryStage=unknown'),data).tab,'collection');
 assert.equal(treasuryEntry(new URLSearchParams('treasuryStage=allocate'),{...data,actor:{role:'海运'}}).tab,'collection');
});

test('16 原单撤回只作废该单自动清零快照，优先后续独立余额',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());
 const balance=(n,at)=>f.exec(f.sea,{action:'create',kind:'balance',reference:'BAL-'+n,currency:'IDR',businessDate:ago(1),shopId:'shop-a',amount:n,evidence:'余额凭据',balanceAt:ago(1)+at});
 await balance('1000','T01:00:00Z');
 for(const [hour,next] of [['02',false],['03',true]]){
  const request=await f.request({zeroBalanceConfirmed:true,businessDate:ago(1),withdrawnAt:ago(1)+'T'+hour+':00:00Z'});
  if(next)await balance('450','T04:00:00Z');
  await f.call(f.sea,{action:'requestCancel',id:request.id,version:1,reason:'TEST撤回'});
  const s=await executionFinanceSummary(f.db);assert.equal(s.currencies[0].pendingWithdrawalMinor,next?45000:100000);assert.equal(s.currencies[0].inTransitMinor,0);assert.equal(s.balances[0].restoredAfterCancel,!next);
 }
});
test('17 申请账户与实收分开，导入明确原因并独立确认',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());await f.request({reference:'CHECK-A'});
 const b=(await f.call(f.users.finance,{action:'accountCreate',name:'TEST开时B',accountRef:'TEST-COLLECT-B',kind:'collection',ownership:'company',evidence:'TEST公司账户'})).id;
 const rows=[{withdrawalReference:'CHECK-A',accountRef:'TEST-COLLECT-B',currency:'IDR',sourceAmount:'1000',receivedAmount:'1000',businessDate:D,bankReference:'TEST-CHK',evidence:'TEST到账'}];
 await assert.rejects(f.call(f.sea,{action:'importPreview',rows}),/账户差异原因/);rows[0].accountVarianceReason='TEST平台改付';
 assert.equal((await f.call(f.sea,{action:'importPreview',rows})).rows[0].accountVariance,true);await f.call(f.sea,{action:'importCollections',rows});
 const s=await readTreasury(f.db,f.users.finance),id=s.transactions[0].id;
 assert.equal(s.withdrawals[0].data.destinationAccountId,f.acc);assert.equal(s.transactions[0].data.actualAccountId,b);
 await assert.rejects(f.verify(id),/独立核实/);await f.step(f.users.finance,id,'verify',{actualConfirmed:true,accountVarianceConfirmed:true,evidence:'TEST核实凭据',counterparty:'TEST平台'});
 const after=await treasurySnapshot(f.db);assert.equal(after.lots.length,1);assert.equal(after.lots[0].accountId,b);
});
test('18 例外关账月在途转款只在实际到账月入银行',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());const prev=ago(new Date(D).getUTCDate()),month=prev.slice(0,7);
 const id=await crossDayTransfer(f,prev);
 await mutateFinanceLedger(f.db,f.users.finance,{action:'rate',month,currency:'IDR',rate:0.0005,revision:0,evidence:'TEST核定汇率'});
 const r=await readFinanceLedger(f.db,f.users.admin,{month,view:'period'}),keys=r.preview.quality.checks.filter(c=>c.blocking&&c.count>0).map(c=>c.key);
 assert(keys.includes('店铺归集换汇转款待核'));
 await mutateFinanceLedger(f.db,f.users.admin,{action:'close',month,revision:0,evidence:'TEST封存',reviewVersion:r.version,exceptionKeys:keys,exceptionReason:'TEST保留在途'});
 const sealed=()=>f.sqlite.prepare("SELECT snapshot_json FROM finance_period_events WHERE month=?").get(month).snapshot_json,before=sealed();
 await f.step(f.sea,id,'arrived',{evidence:'TEST次月到账'});await f.verify(id);
 assert.equal(sealed(),before);assert.equal((await treasurySnapshot(f.db,{to:prev})).transactions.find(t=>t.id===id).status,'pending');
 const after=await treasurySnapshot(f.db);assert.equal(after.balances.find(b=>b.accountId===f.bank).balanceMinor,100);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM finance_documents WHERE kind='platform_receipt'").get().n,1);
 await assert.rejects(f.step(f.users.finance,id,'reverse',{reason:'TEST不得改汇出单'}),/关账/);
});
test('19 跨日冲销不抹去原截止日的收款和资金余额',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());const yesterday=ago(1),id=await f.collect({businessDate:yesterday,withdrawnAt:yesterday+'T04:00:00Z'});await f.verify(id);
 await f.step(f.users.finance,id,'reverse',{reason:'TEST跨日冲销'});
 for(const [to,n] of [[yesterday,100000],[D,0]]){
  const hist=await executionFinanceSummary(f.db,{to});assert.equal(hist.currencies[0].receivedMinor,n);assert.equal(hist.treasury.balances[0]?.balanceMinor||0,n);
  const docs=latestDocuments((await ledgerDocuments(f.db)).filter(d=>d.business_date<=to)).filter(d=>d.status==='active');
  assert.equal(docs.reduce((s,d)=>s+d.amount_minor,0),n);
 }
});

test('开时预填模板按店铺保留可报原单，Excel 回读后仍需独立核实',async t=>{
 const XLSX=await import('xlsx'),{treasuryStep}=await import('../lib/treasury-view.mjs'),{arrivalBook,readArrivalFile}=await import('../lib/treasury-import.mjs');
 const f=await setup();t.after(()=>f.sqlite.close());
 const selected=await f.request({reference:'000120012345678901234'});
 await f.request({reference:'OUTSIDE',shopId:'shop-b'});
 const cancelled=await f.request({reference:'CANCEL'});
 await f.call(f.sea,{action:'requestCancel',id:cancelled.id,version:1,reason:'TEST取消'});
 await f.collect({reference:'FULL'});
 await f.call(f.sea,{action:'collection',withdrawalId:selected.id,destinationAccountId:f.acc,sourceAmount:'250',receivedAmount:'250',bankReference:'EARLY',evidence:'TEST先到一笔'});
 const scope={shopFilter:'shop-a'},s=await readTreasury(f.db,f.sea),step=treasuryStep(s,'collection',scope);
 assert.equal(step.blockedAccount,'');
 assert.deepEqual(step.requests.map(r=>r.id),[selected.id]);
 assert.equal(step.requests[0].unreportedMinor,75000);
 const book=arrivalBook(XLSX,step.requests,s.accounts),sheet=book.Sheets[book.SheetNames[0]];
 const read=()=>readArrivalFile(XLSX,XLSX.write(book,{type:'array',bookType:'xlsx'}));
 assert.deepEqual(read(),[{withdrawalReference:'000120012345678901234',accountRef:'TEST-COLLECT',currency:'IDR',bankReference:'',businessDate:'',sourceAmount:'',receivedAmount:'',feeAmount:'',evidence:'',accountVarianceReason:''}]);
 assert.equal(sheet.L2.v,'750.00');
 XLSX.utils.sheet_add_aoa(sheet,[['0004567890123456789012345',(Date.parse(D)-Date.parse('1899-12-30'))/86400000,750,749,1,'TEST到账凭据']],{origin:'D2'});
 sheet.E2.z='m/d/yy';sheet.F2.z='#,##0.00';sheet.G2.z='#,##0.00';
 const rows=read();
 assert.equal(rows[0].bankReference,'0004567890123456789012345');
 assert.equal(rows[0].businessDate,D);
 const filtered=(await f.call(f.sea,{action:'importPreview',rows})).rows;
 assert.equal(filtered[0].withdrawalReference,'000120012345678901234');
 assert.equal(filtered[0].amount,'749');
 await f.call(f.sea,{action:'importCollections',rows});
 const after=await readTreasury(f.db,f.sea);
 assert.equal(treasuryStep(after,'collection',scope).requests.length,0);
 assert.equal(after.lots.length,0);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM finance_documents').get().n,0);
 await assert.rejects(f.call(f.sea,{action:'importCollections',rows}),/已全部报告/);
});

test('开时 CSV 保留前导零，重复列和已丢精度的 Excel 编号不能进入匹配',async()=>{
 const XLSX=await import('xlsx'),{readArrivalFile}=await import('../lib/treasury-import.mjs');
 const input=['归集申请编号','开时账户识别号','币种','开时入账流水号','到账日期','本次归集金额','开时实收金额','原币手续费','到账凭据'];
 const row=['0001','001','IDR','00123456789123456789',D,'1250','1250','0','TEST到账'];
 const csv=cols=>new TextEncoder().encode('\uFEFF'+cols.join(',')+'\r\n'+row.join(',')+'\r\n');
 const [parsed]=readArrivalFile(XLSX,csv(input));
 assert.deepEqual([parsed.withdrawalReference,parsed.accountRef,parsed.bankReference],['0001','001','00123456789123456789']);
 assert.throws(()=>readArrivalFile(XLSX,csv([...input,'withdrawalReference'])),/重复/);
 assert.throws(()=>readArrivalFile(XLSX,csv(input.slice(0,-1))),/缺少.*到账凭据/);
 const book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([input,row]);
 XLSX.utils.book_append_sheet(book,sheet,'TEST');
 sheet.D2={t:'n',v:Number('123456789012345678')};
 assert.throws(()=>readArrivalFile(XLSX,XLSX.write(book,{type:'array',bookType:'xlsx'})),/第2行.*流水号.*文本/);
});

test('预检一次显示多行原因，失败行不占原单额度或流水号，保存继续整批校验',async t=>{
 const f=await setup();t.after(()=>f.sqlite.close());
 await f.request({reference:'OK'});
 const row={withdrawalReference:'OK',accountRef:'TEST-COLLECT',currency:'IDR',bankReference:'IMPORT',businessDate:D,sourceAmount:'1000',receivedAmount:'1000',feeAmount:'0',evidence:'TEST原始凭据'};
 const rows=[{...row,evidence:''},{...row,withdrawalReference:'001'},{...row,currency:'USD'},row];
 await assert.rejects(f.call(f.sea,{action:'importPreview',rows}),e=>{
  assert.match(e.message,/第2行.*到账凭据\n第3行.*未找到.*001.*\n第4行.*IDR.*USD/);
  assert.doesNotMatch(e.message,/第5行/);
  return true;
 });
 await assert.rejects(f.call(f.sea,{action:'importCollections',rows:[row,rows[1]]}),/第3行.*001/);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM treasury_transactions').get().n,0);
});

test('账户未启用时给出对应阶段阻点，换汇和转款待办直达正确账户、币种',async t=>{
 const {treasuryStep}=await import('../lib/treasury-view.mjs');
 const f=await setup();t.after(()=>f.sqlite.close());
 const activate=(id,active)=>f.call(f.users.finance,{action:'accountStatus',id,active,reason:'TEST账户核定'});
 await activate(f.acc,false);
 let s=await readTreasury(f.db,f.sea);
 assert.equal(treasuryStep(s,'collection').blockedAccount,'开时归集账户');
 await activate(f.acc,true);await activate(f.bank,false);
 await f.verify(await f.collect({reference:'TASK-FX'}));
 s=await readTreasury(f.db,f.sea);
 const fx=(await treasuryTasks(f.db,f.sea)).find(x=>x.title==='安排原币换汇');
 assert.equal(treasuryEntry(new URLSearchParams({entity:fx.entity}),s).tab,'conversion');
 assert.equal(treasuryStep(s,'conversion',{shopFilter:'shop-b'},fx.entity).funding,null);
 assert.deepEqual(treasuryStep(s,'conversion',{},fx.entity).funding,{sourceAccountId:f.acc,currency:'IDR',destinationAccountId:f.acc});
 assert.equal(treasuryStep(s,'transfer').blockedAccount,'人民币收款账户');
 assert.equal(treasuryStep(s,'conversion').blockedAccount,'');
 const conversion=await f.call(f.sea,{action:'conversion',sourceAccountId:f.acc,destinationAccountId:f.acc,currency:'IDR',sources:[{lotId:s.lots[0].id,amount:'1000'}],receivedAmount:'1',feeAmount:'0',reference:'TASK-CONVERT',evidence:'TEST换汇'});
 await f.verify(conversion.id);await activate(f.bank,true);
 s=await readTreasury(f.db,f.sea);
 const transfer=(await treasuryTasks(f.db,f.sea)).find(x=>x.title==='安排人民币归集');
 assert.equal(treasuryEntry(new URLSearchParams({entity:transfer.entity}),s).tab,'transfer');
 const link=(await treasuryClosureChecks(f.db)).find(c=>c.key==='treasury:balance:'+transfer.entity).scope.sourceUrl;
 assert.equal(new URL(link,'http://localhost').searchParams.get('entity'),transfer.entity);
 assert.deepEqual(treasuryStep(s,'transfer',{},transfer.entity).funding,{sourceAccountId:f.acc,currency:'CNY',destinationAccountId:f.bank});
 assert.equal(treasuryStep(s,'conversion').funding,null);
 assert.equal(treasuryStep(s,'transfer',{},fx.entity).funding,null,'a stale balance task cannot silently target another lot');
});
