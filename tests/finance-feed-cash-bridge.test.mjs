import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {importFeeds,readFinanceFeeds,decideFeed,financeFeedCounts} from '../lib/finance-feeds.mjs';
import {indonesiaDate} from '../lib/wholesale.mjs';
import {mutateTreasury,treasuryDay,treasurySnapshot} from '../lib/treasury.mjs';

function inbox(t,kind){
 const f=fixture();
 t.after(()=>f.sqlite.close());
 const config={bankAccounts:['IDR-01']};
 f.ingest=rows=>importFeeds(f.db,f.users.finance,kind,rows,{save:true});
 f.list=(actor=f.users.finance,status='pending')=>readFinanceFeeds(f.db,actor,{kind,status},config);
 f.confirm=(actor,{id,revision},targetId,action='applied',confirmed=true)=>decideFeed(f.db,actor,{
  id,revision,action,targetId,reason:'已核对交易原单和银行流水',confirmed
 },config);
 f.count=table=>f.sqlite.prepare('SELECT count(*) n FROM '+table).get().n;
 return f;
}

async function wholesale(t){
 const f=inbox(t,'bank');
 const id=await f.create({businessDate:indonesiaDate()});
 await f.approve(id);
 const order=f.orderRow(id);
 const c=f.sqlite.prepare('SELECT * FROM wholesale_customers WHERE id=?').get(order.customer_id);
 f.bank={accountId:'IDR-01',date:indonesiaDate(),currency:'IDR',amount:'50000',externalId:'REC-01',reference:order.order_no,customerCode:c.code};
 f.order=order;
 return f;
}

async function treasury(t,day=treasuryDay()){
 const f=inbox(t,'ksher');
 f.execute=(actor,action,params)=>mutateTreasury(f.db,actor,{action,operationId:crypto.randomUUID(),businessDate:day,evidence:'已检查企业账户交易凭证',...params});
 f.verify=(id,version=1,businessDate=day)=>f.execute(f.users.finance,'verify',{id,version,businessDate,actualConfirmed:true,counterparty:'测试平台'});
 f.sqlite.prepare("INSERT INTO qianyi_shops VALUES('STORE','测试店铺','印尼','TikTok','IDR',1,'NORMAL',?)").run(day);
 for(const [kind,accountRef] of [['collection','K-01'],['bank','CN-01']]){
  f[kind]=(await f.execute(f.users.finance,'accountCreate',{kind,accountRef,name:accountRef,ownership:'company'})).id;
 }
 f.request=(await f.execute(f.users.admin,'request',{shopId:'STORE',destinationAccountId:f.collection,reference:'REQ-1',
  amount:'1010',currency:'IDR',expectedDate:day,withdrawnAt:day+'T00:00:00+08:00'})).id;
 f.arrival={accountId:'K-01',date:day,currency:'IDR',amount:'1000.00',sourceAmount:'1010.00',feeAmount:'10.00',externalId:'RECEIVE-1',
  shopId:'STORE',reference:'REQ-1',evidence:'开时回单编号 123'};
 return f;
}

test('印尼批发对账中心同时支持登记和关联，已登记原单不会再次核销，篡改目标或重复提交失败',async t=>{
 const f=await wholesale(t),{users,bank,order}=f;
 const existing=await f.call(users.finance,'bankReceiptCreate',{customerId:order.customer_id,amount:50000,bankAccount:bank.accountId,
  businessDate:bank.date,reference:'ALREADY-POSTED',note:'原有对公到账记录'});
 const input=[bank,{...bank,externalId:'ALREADY-POSTED'}];
 const preview=await importFeeds(f.db,users.finance,'bank',input,{save:false});
 assert.equal(preview.summary.added,2);
 assert.equal(f.count('finance_feed_entries'),0);
 assert.equal((await f.ingest(input)).summary.added,2);
 const pending=await f.list(),fresh=pending.items.find(r=>r.externalId===bank.externalId),old=pending.items.find(r=>r.externalId==='ALREADY-POSTED');
 assert.equal(pending.counts.bank,2);
 assert.equal(fresh.match.canApply,true);
 assert.equal(old.match.canLink,true);
 assert.equal(old.match.existingId,existing.id);
 await assert.rejects(()=>f.confirm(users.finance,old,order.customer_id,'linked'));
 await assert.rejects(()=>f.confirm(users.finance,fresh,order.customer_id,'applied',false));
 await assert.rejects(()=>f.confirm(users.sales,fresh,order.customer_id),{status:403});
 await f.confirm(users.finance,fresh,order.customer_id);
 await f.confirm(users.finance,old,existing.id,'linked');
 await assert.rejects(()=>f.confirm(users.finance,fresh,order.customer_id),{status:409});
 const done=await f.list(users.finance,'done');
 assert.equal(done.counts.bank,0);
 assert.equal(done.total,2);
 assert.equal(f.count('wholesale_bank_receipts'),2);
 assert.equal(f.count('wholesale_finance_entries'),0);
 for(const row of done.items){
  const receipt=f.sqlite.prepare('SELECT * FROM wholesale_bank_receipts WHERE id=?').get(row.ledgerId);
  assert.equal(receipt.reference,row.externalId);
  assert.equal(receipt.allocated_amount,0);
  assert.equal(receipt.amount,50000);
 }
 assert.equal((await f.ingest(input)).summary.duplicate,2);
 await assert.rejects(()=>f.ingest([{...bank,amount:'1000'}]),{status:409});
 assert.equal(f.count('finance_feed_decisions'),2);
 assert.match(done.items[0].followup.label,/待分配/);
 const ref=f.sqlite.prepare('SELECT * FROM wholesale_bank_receipts WHERE id=?').get(existing.id);
 await f.call(users.finance,'bankReceiptVoid',{receiptId:ref.id,version:ref.version,businessDate:bank.date,
   amount:50000,note:'测试银行冲销流水',reference:'TEST-VOID'});
 const after=await f.list(users.finance,'done');
 assert.equal(after.items.find(x=>x.ledgerId===ref.id).followup.warning,true);
 assert.equal(after.counts.bank,0);
});

test('对账处理记录写入失败时银行收款一并回滚，重新确认只生成一笔',async t=>{
 const f=await wholesale(t);
 await f.ingest([f.bank]);
 const [row]=(await f.list()).items;
 f.sqlite.exec("CREATE TEMP TRIGGER fail_decision BEFORE INSERT ON finance_feed_decisions BEGIN SELECT RAISE(ABORT,'guard_test_decision'); END");
 await assert.rejects(()=>f.confirm(f.users.finance,row,f.order.customer_id),{status:409});
 assert.equal(f.count('wholesale_bank_receipts'),0);
 assert.equal(f.count('finance_feed_decisions'),0);
 f.sqlite.exec('DROP TRIGGER fail_decision');
 await f.confirm(f.users.finance,row,f.order.customer_id);
 assert.equal(f.count('wholesale_bank_receipts'),1);
 assert.equal(f.count('finance_feed_decisions'),1);
});

test('开时流水生成待核报告，确认后可溯源，财务无法越权代报',async t=>{
 const f=await treasury(t),{users,request}=f;
 await f.ingest([f.arrival]);
 const [item]=(await f.list()).items;
 assert.equal(item.match.canApply,false);
 await assert.rejects(()=>f.confirm(users.finance,item,request),{status:403});
 const [admin]=(await f.list(users.admin)).items;
 assert.equal(admin.match.canApply,true);
 await f.confirm(users.admin,admin,request);
 const [done]=(await f.list(users.finance,'done')).items;
 const original=f.sqlite.prepare('SELECT * FROM treasury_transactions WHERE id=?').get(done.ledgerId);
 assert.equal(original.status,'reported');
 assert.equal(original.source_minor,101000);
 assert.equal(original.target_minor,100000);
 assert.equal(original.fee_minor,1000);
 assert.equal((await treasurySnapshot(f.db)).lots.length,0);
 assert.equal(f.count('finance_documents'),0);
 await f.verify(original.id);
 assert.equal(f.count('finance_documents'),1);
 assert.equal((await treasurySnapshot(f.db)).lots[0].availableMinor,100000);
 assert.equal((await financeFeedCounts(f.db,users.finance)).ksher,0);
});

test('归集、换汇和跨日人民币转款只关联各自原始流水，在途转款不冒充到账，关联不触发财务复核',async t=>{
 const today=treasuryDay(),yesterday=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
 const f=await treasury(t,yesterday),{users,arrival}=f;
 const receipt=await f.execute(users.admin,'collection',{withdrawalId:f.request,destinationAccountId:f.collection,sourceAmount:'1010',
  receivedAmount:'1000',feeAmount:'10',bankReference:arrival.externalId});
 await f.verify(receipt.id);
 const fx=await f.execute(users.admin,'conversion',{sourceAccountId:f.collection,destinationAccountId:f.collection,currency:'IDR',
  sources:[{lotId:receipt.id+':0',amount:'1000'}],reference:'FX-01',receivedAmount:'0.40',feeAmount:'0.01'});
 await f.verify(fx.id);
 const tx=await f.execute(users.admin,'transfer',{sourceAccountId:f.collection,destinationAccountId:f.bank,currency:'CNY',
  sources:[{lotId:fx.id+':0',amount:'0.40'}],reference:'TR-01',receivedAmount:'0.38',feeAmount:'0.02'});
 const conversion={transaction:'conversion',date:arrival.date,accountId:'K-01',currency:'IDR',sourceAmount:'1000',amount:'0.40',feeAmount:'0.01',externalId:'FX-01'};
 const transfer={transaction:'transfer',date:today,accountId:'K-01',destinationId:'CN-01',currency:'CNY',sourceAmount:'0.40',amount:'0.38',feeAmount:'0.02',externalId:'TR-01'};
 await f.ingest([arrival,{...conversion,shopId:'OTHER'},transfer]);
 const find=async id=>(await f.list()).items.find(r=>r.externalId===id);
 const misassigned=await find('FX-01');
 assert.equal(misassigned.match.canLink,false);
 await f.confirm(users.finance,misassigned,'','ignored');
 await importFeeds(f.db,users.finance,'ksher',[{...conversion,shopId:'STORE'}],{save:true,replace:true});
 const inTransit=await find('TR-01');
 assert.equal(inTransit.match.canLink,false);
 await assert.rejects(()=>f.confirm(users.finance,inTransit,tx.id,'linked'));
 await f.execute(users.admin,'arrived',{id:tx.id,version:1,businessDate:today});
 for(const [externalId,id] of [[arrival.externalId,receipt.id],['FX-01',fx.id],['TR-01',tx.id]]){
  const row=await find(externalId);
  assert.equal(row.match.canApply,false);
  assert.equal(row.match.canLink,true);
  assert.equal(row.match.existingId,id);
  await assert.rejects(()=>f.confirm(users.admin,row,id,'applied'));
  await f.confirm(users.finance,row,id,'linked');
 }
 assert.equal((await f.list()).total,0);
 const done=await f.list(users.finance,'done');
 assert.equal(done.items.filter(r=>r.action==='linked').length,3);
 assert.equal(f.count('treasury_transactions'),3);
 assert.equal(f.count('finance_documents'),1);
 assert.equal(f.sqlite.prepare('SELECT status FROM treasury_transactions WHERE id=?').get(tx.id).status,'reported');
 await f.verify(tx.id,2,today);
 assert.equal((await treasurySnapshot(f.db)).balances.find(b=>b.accountId===f.bank).balanceMinor,38);
});
