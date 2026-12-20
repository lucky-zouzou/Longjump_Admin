import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {cashMatch,applyCashMatch} from '../lib/finance-cash-match.mjs';
import {indonesiaDate} from '../lib/wholesale.mjs';
import {mutateTreasury,readTreasury,treasuryDay} from '../lib/treasury.mjs';

const accounts={bankAccounts:['IDR-COMPANY']};
const confirm=targetId=>({operationId:crypto.randomUUID(),reason:'测试已核对原始银行凭证',targetId,...accounts});
const count=(f,table)=>f.sqlite.prepare('SELECT count(*) n FROM '+table).get().n;
function setup(t){
 const f=fixture();
 t.after(()=>f.sqlite.close());
 f.customer=id=>f.sqlite.prepare('SELECT * FROM wholesale_customers WHERE id=?').get(id);
 f.bank=async()=>{
  const id=await f.create({businessDate:indonesiaDate()});
  await f.approve(id);
  const order=f.orderRow(id),customer=f.customer(order.customer_id);
  return {order,customer,feed:{id:crypto.randomUUID(),kind:'bank',accountId:'IDR-COMPANY',currency:'IDR',
   date:indonesiaDate(),amount:'100000.00',externalId:'IDR-001',reference:order.order_no,customerCode:customer.code}};
 };
 f.ksher=async()=>{
  const day=treasuryDay();
  f.treasury=(actor,p)=>mutateTreasury(f.db,actor,{operationId:crypto.randomUUID(),businessDate:day,...p});
  const account=await f.treasury(f.users.finance,{action:'accountCreate',kind:'collection',accountRef:'KSH-123',name:'开时归集',
   ownership:'company',evidence:'企业收款账户凭据'});
  f.sqlite.prepare("INSERT INTO qianyi_shops VALUES('SHOP1','店铺一','印尼','TikTok','IDR',1,'NORMAL',?)").run(day);
  f.request=reference=>f.treasury(f.users.admin,{action:'request',destinationAccountId:account.id,shopId:'SHOP1',currency:'IDR',
   amount:'1000',reference,withdrawnAt:new Date().toISOString(),expectedDate:day,evidence:'提现依据'});
  const request=await f.request('REQUEST-1');
  return {account,request,feed:{id:crypto.randomUUID(),kind:'ksher',accountId:'KSH-123',externalId:'INC-01',date:day,
   amount:'394.10',feeAmount:'5.90',currency:'IDR',shopId:'SHOP1',reference:'REQUEST-1',evidence:'到账回单 123'}};
 };
 return f;
}

test('银行按订单和客户识别部分收款，单事务登记实收，重复提交不二次核销',async t=>{
 const f=setup(t),{db,users,sqlite}=f,{order,customer,feed}=await f.bank();
 const match=await cashMatch(db,users.finance,feed,accounts);
 assert.equal(match.status,'matched');
 assert.equal(match.candidates[0].id,customer.id);
 assert.match(match.candidates[0].detail,/部分回款/);
 assert.equal(count(f,'wholesale_bank_receipts'),0);
 const input=confirm(customer.id),batch=db.batch;
 let writes=0;
 db.batch=async statements=>{writes++;return batch(statements);};
 const result=await applyCashMatch(db,users.finance,feed,input);
 assert.equal(writes,1);
 assert.equal(count(f,'wholesale_finance_entries'),0);
 const bank=sqlite.prepare('SELECT * FROM wholesale_bank_receipts WHERE id=?').get(result.id);
 assert.equal(bank.customer_id,customer.id);
 assert.equal(bank.amount,100000);
 assert.equal(bank.allocated_amount,0);
 assert.equal(bank.bank_account,feed.accountId);
 assert.equal((await applyCashMatch(db,users.finance,feed,input)).replayed,true);
 assert.equal(writes,1);
 await assert.rejects(()=>applyCashMatch(db,users.finance,{...feed,amount:'400000'},input),/操作编号/);
 await assert.rejects(()=>applyCashMatch(db,users.finance,feed,confirm(customer.id)),/已登记/);
 const duplicate=await cashMatch(db,users.finance,feed);
 assert.equal(duplicate.canLink,true);
 assert.equal(duplicate.existingId,bank.id);
 for(const changes of [{amount:'1'},{accountId:'OTHER'},{reference:'wrong'},{customerCode:'wrong'}]){
  const mismatch=await cashMatch(db,users.finance,{...feed,...changes});
  assert.equal(mismatch.status,'duplicate');
  assert.equal(mismatch.canLink,false);
  assert.equal(mismatch.existingId,undefined);
 }
 await f.call(users.finance,'bankReceiptAllocate',{receiptId:bank.id,version:bank.version,businessDate:feed.date,
  allocations:[{orderId:order.id,version:order.version,amount:60000}]});
 assert.equal(sqlite.prepare('SELECT allocated_amount FROM wholesale_bank_receipts WHERE id=?').get(bank.id).allocated_amount,60000);
 const excess=await cashMatch(db,users.finance,{...feed,externalId:'IDR-002',amount:'450000'});
 assert.equal(excess.status,'review');
 assert.equal(excess.canApply,true);
 assert.match(excess.candidates[0].detail,/440000.*10000/);
});

test('银行不按金额猜客户，拒绝串单、错误账户、非 IDR、旧单已记流水和越权',async t=>{
 const f=setup(t),{db,users}=f,{order,customer,feed}=await f.bank(),second=await f.bank();
 for(const changes of [{reference:'',customerCode:''},{reference:'不存在'},{customerCode:second.customer.code},
  {accountId:'KSH-1'},{currency:'CNY'},{amount:'1.01'},{amount:'-1'},{amount:'1e3'},{date:'2026-02-31'},{shopId:'SHOP1'}]){
  const match=await cashMatch(db,users.finance,{...feed,...changes},accounts);
  assert.equal(match.canApply,false,JSON.stringify(changes));
  assert.deepEqual(match.candidates,[]);
 }
 assert.equal((await cashMatch(db,users.finance,feed)).canApply,false,'无对公账户配置或历史记录不接受随意填入的收款账户');
 assert.equal((await cashMatch(db,users.finance,{...feed,reference:''},accounts)).candidates[0].id,customer.id);
 assert.equal((await cashMatch(db,users.finance,{...feed,customerCode:''},accounts)).candidates[0].id,customer.id);
 await assert.rejects(()=>applyCashMatch(db,users.finance,feed,confirm(second.customer.id)),/目标/);
 await assert.rejects(()=>cashMatch(db,users.sales,feed,accounts),{status:403});
 await f.change(users.finance,order.id,'financeAdd',{kind:'receipt',amount:100000,reference:feed.externalId,businessDate:feed.date,note:'已核对回单'});
 const legacy=await cashMatch(db,users.finance,feed,accounts);
 assert.equal(legacy.status,'duplicate');
 assert.equal(legacy.canLink,false);
 assert.equal(count(f,'wholesale_bank_receipts'),0);
});

test('银行收款与外层确认同时回滚，批次执行前撤销财务权限也不入账',async t=>{
 const f=setup(t),{db,users,sqlite}=f,{customer,feed}=await f.bank(),input=confirm(customer.id),batch=db.batch;
 db.batch=statements=>batch([...statements,db.prepare("INSERT INTO system_operations VALUES('test','a','x','{}',0,'test')")]);
 await assert.rejects(()=>applyCashMatch(db,users.finance,feed,input));
 assert.equal(count(f,'wholesale_bank_receipts'),0);
 assert.equal(sqlite.prepare('SELECT id FROM wholesale_operations WHERE id=?').get(input.operationId),undefined);
 db.batch=statements=>{
  sqlite.prepare("INSERT INTO finance_access_modes VALUES(?,'scoped',?,'权限已调整',?)").run(users.finance.id,users.admin.id,feed.date);
  return batch(statements);
 };
 await assert.rejects(()=>applyCashMatch(db,users.finance,feed,input));
 assert.equal(count(f,'wholesale_bank_receipts'),0);
 await assert.rejects(()=>cashMatch(db,users.finance,feed,accounts),{status:403});
});

test('开时按实收加显式手续费预占额度，仅生成待核报告；复核后仍准确关联唯一原单',async t=>{
 const f=setup(t),{db,users,sqlite}=f,{request,feed}=await f.ksher();
 const input=confirm(request.id);
 const finance=await cashMatch(db,users.finance,feed);
 assert.equal(finance.status,'matched');
 assert.equal(finance.canApply,false);
 await assert.rejects(()=>applyCashMatch(db,users.finance,feed,input),{status:403});
 const result=await applyCashMatch(db,users.admin,feed,input);
 assert.equal((await applyCashMatch(db,users.admin,feed,input)).replayed,true);
 const txn=sqlite.prepare('SELECT * FROM treasury_transactions WHERE id=?').get(result.id);
 assert.equal(txn.status,'reported');
 assert.equal(txn.source_minor,40000);
 assert.equal(txn.fee_minor,590);
 assert.equal(txn.target_minor,39410);
 assert.equal(count(f,'finance_documents'),0);
 assert.equal((await readTreasury(db,users.finance)).withdrawals[0].unreportedMinor,60000);
 assert.equal((await cashMatch(db,users.finance,feed)).existingId,result.id);
 const next={...feed,id:'next',externalId:'INC-02',amount:'600',feeAmount:'0'};
 assert.equal((await cashMatch(db,users.admin,next)).canApply,true);
 assert.equal((await cashMatch(db,users.admin,{...next,amount:'600.01'})).canApply,false);
 await f.treasury(users.finance,{action:'verify',id:result.id,version:1,actualConfirmed:true,counterparty:'测试平台',evidence:'财务已核对'});
 const duplicate=await cashMatch(db,users.finance,feed);
 assert.equal(duplicate.canLink,true);
 assert.equal(duplicate.existingId,result.id);
 assert.equal((await cashMatch(db,users.admin,{...feed,feeAmount:'0'})).canLink,false);
 await applyCashMatch(db,users.admin,next,confirm(request.id));
 assert.equal((await readTreasury(db,users.finance)).withdrawals[0].unreportedMinor,0);
 assert.equal(count(f,'treasury_transactions'),2);
 assert.equal(count(f,'finance_documents'),1,'只计独立财务复核的一笔');
});

test('开时无编号仅按店铺、账户、币种列候选，拒绝误配和已取消原单，缺凭证或手续费不入账',async t=>{
 const f=setup(t),{db,users}=f,{request,feed}=await f.ksher(),second=await f.request('REQUEST-2');
 for(const changes of [{reference:'001'},{currency:'USD'},{shopId:'X'},{customerCode:'客户'},{accountId:'开时归集'},
  {amount:'0'},{amount:'995.01'},{feeAmount:''},{feeAmount:'1.001'},{feeAmount:'-5'},{evidence:''},{reference:'',shopId:''}]){
  const match=await cashMatch(db,users.admin,{...feed,...changes});
  assert.equal(match.canApply,false,JSON.stringify(changes));
  assert.deepEqual(match.candidates,[]);
 }
 const ambiguous=await cashMatch(db,users.admin,{...feed,reference:''});
 assert.equal(ambiguous.status,'review');
 assert.deepEqual(ambiguous.candidates.map(c=>c.id).sort(),[request.id,second.id].sort());
 await assert.rejects(()=>applyCashMatch(db,users.admin,feed,confirm(second.id)),/目标/);
 await f.treasury(users.admin,{action:'requestCancel',id:request.id,version:1,reason:'原单已撤销'});
 await assert.rejects(()=>applyCashMatch(db,users.admin,feed,confirm(request.id)),/取消/);
 assert.equal(count(f,'treasury_transactions'),0);
});

test('关账、跨渠道同一流水以及审核期间额度变化均拦截',async t=>{
 const f=setup(t),{db,users,sqlite}=f,{request,feed}=await f.ksher(),bank=await f.bank(),batch=db.batch;
 db.batch=async statements=>{
  db.batch=batch;
  await applyCashMatch(db,users.finance,{...bank.feed,externalId:feed.externalId},confirm(bank.customer.id));
  return batch(statements);
 };
 await assert.rejects(()=>applyCashMatch(db,users.admin,feed,confirm(request.id)),/变化/);
 assert.equal(count(f,'treasury_transactions'),0);
 assert.equal((await cashMatch(db,users.admin,feed)).canLink,false);
 sqlite.prepare("INSERT INTO finance_period_events VALUES('closed',?,1,'closed','{}','TEST',?,?)").run(feed.date.slice(0,7),users.admin.id,feed.date);
 for(const source of [feed,bank.feed]){
  const decision=await cashMatch(db,users.admin,{...source,externalId:'AFTER-CLOSE'},accounts);
  assert.match(decision.message,/已关账/);
  assert.equal(decision.canApply,false);
 }
});

test('开时冲正退回原申请额度，未核实的其他报告继续占用，换汇流水不能冒充归集',async t=>{
 const f=setup(t),{db,users}=f,{request,feed}=await f.ksher();
 const original=await applyCashMatch(db,users.admin,feed,confirm(request.id));
 await f.treasury(users.finance,{action:'verify',id:original.id,version:1,actualConfirmed:true,counterparty:'平台',evidence:'独立复核凭据'});
 await applyCashMatch(db,users.admin,{...feed,id:'partial',externalId:'INC-03',amount:'500',feeAmount:'0'},confirm(request.id));
 await f.treasury(users.finance,{action:'reverse',id:original.id,version:2,reason:'退回原始到账报告'});
 const remaining={...feed,id:'new',externalId:'INC-04',amount:'500',feeAmount:'0'};
 assert.equal((await readTreasury(db,users.finance)).withdrawals[0].unreportedMinor,50000);
 assert.equal((await cashMatch(db,users.admin,remaining)).canApply,true);
 for(const change of [{amount:'500.01'},{transaction:'conversion'},{transaction:'transfer'},{sourceAmount:'499'}]){
  assert.equal((await cashMatch(db,users.admin,{...remaining,...change})).canApply,false);
 }
});
