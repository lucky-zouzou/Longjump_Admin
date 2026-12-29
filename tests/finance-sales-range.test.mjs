import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {costFixture} from './cost-fixture.mjs';
import {readFinanceSales,financeSalesToday,financeSalesWindow} from '../lib/finance-sales-dashboard.mjs';
import {createFinanceSnapshot} from '../lib/finance-ledger.mjs';
import {assembleDomesticFinancialSummary} from '../lib/domestic-distribution.mjs';
const today=()=>financeSalesToday();
function sale(f,date,amount,currency='CNY'){f.sqlite.prepare('INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,reported_amount,amount,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),'RANGE-'+date,date,'印尼','TikTok','BAG-A',1,currency,amount,amount,f.users.indonesia.id,date);}
function rate(f,month,value){f.sqlite.prepare('INSERT INTO finance_rates(id,month,currency,revision,rate,evidence,actor_id,created_at) VALUES(?,?,?,1,?,?,?,?)').run(crypto.randomUUID(),month,'MYR',value,'TEST ONLY',f.users.admin.id,today());}
test('单日只含当天销售，跨月逐月汇率折算且汇率证据保留',async()=>{const f=fixture();try{
 sale(f,'2026-10-31',100,'MYR');sale(f,'2026-11-01',100,'MYR');sale(f,'2026-11-02',777);rate(f,'2026-10',1.5);rate(f,'2026-11',1.6);
 const day=await readFinanceSales(f.db,f.users.finance,{from:'2026-11-01',to:'2026-11-01'});assert.equal(day.sales.knownCnyMinor,16000);assert.equal(day.sales.rows.length,1);
 const range=await readFinanceSales(f.db,f.users.finance,{from:'2026-10-31',to:'2026-11-01'});assert.equal(range.sales.knownCnyMinor,31000);assert.equal(range.sales.rows[0].rateMonth,'2026-10');assert.equal(range.periods.length,2);assert.equal(range.channels[0].knownCnyMinor,31000);
 }finally{f.sqlite.close();}});
test('国内发货、收款分日归集，截止日余额不重复相加',()=>{
 const source={orders:[{id:'a',order_no:'CN',customer_json:'{}',business_date:'2026-10-01',settlement_mode:'credit'}],events:[],entries:[{order_id:'a',kind:'receipt',amount_minor:500,business_date:'2026-11-03'}],shipments:[{order_id:'a',qty:10,amount_minor:1000,business_date:'2026-11-02'}],sold:[],bank:{receipts:[],events:[]}};
 const before=assembleDomesticFinancialSummary(source,{month:'2026-11',from:'2026-11-01',cutoff:'2026-11-01'});assert.equal(before.period.shippedMinor,0);assert.equal(before.rows.length,0);
 const shipped=assembleDomesticFinancialSummary(source,{month:'2026-11',from:'2026-11-02',cutoff:'2026-11-02'});assert.equal(shipped.period.shippedMinor,1000);assert.equal(shipped.period.netCashMinor,0);assert.equal(shipped.rows[0].receivableMinor,1000);
 const paid=assembleDomesticFinancialSummary(source,{month:'2026-11',from:'2026-11-03',cutoff:'2026-11-03'});assert.equal(paid.period.shippedMinor,0);assert.equal(paid.period.netCashMinor,500);assert.equal(paid.rows[0].receivableMinor,500);
});
test('已关账日查询取封存原始资料，实时修改不能污染；旧快照拒绝伪造日汇总',async()=>{const f=costFixture();try{
 sale(f,'2026-10-01',100);sale(f,'2026-10-02',300);const snapshot=await createFinanceSnapshot(f.db,f.users.admin,'2026-10');assert.equal(snapshot.financeSalesRangeSource.version,1);
 f.sqlite.prepare("INSERT INTO finance_period_events(id,month,revision,status,snapshot_json,evidence,actor_id,created_at) VALUES('range-close','2026-10',1,'closed',?,'TEST',?,?)").run(JSON.stringify(snapshot),f.users.admin.id,today());
 const r=await readFinanceSales(f.db,f.users.finance,{from:'2026-10-02',to:'2026-10-02'});assert.equal(r.sales.knownCnyMinor,30000);assert.equal(r.closed,true);
 assert.throws(()=>sale(f,'2026-10-02',999),/closed finance period/);sale(f,today(),999);const after=await readFinanceSales(f.db,f.users.finance,{from:'2026-10-02',to:'2026-10-02'});assert.equal(after.sales.knownCnyMinor,30000);
 delete snapshot.financeSalesRangeSource;f.sqlite.prepare("INSERT INTO finance_period_events(id,month,revision,status,snapshot_json,evidence,actor_id,created_at) VALUES('old-close','2026-10',2,'closed',?,'TEST',?,?)").run(JSON.stringify(snapshot),f.users.admin.id,today());
 await assert.rejects(readFinanceSales(f.db,f.users.finance,{from:'2026-10-02',to:'2026-10-02'}),e=>e.status===409&&e.message.includes('日明细'));
 }finally{f.sqlite.close();}});
test('日期拒绝不存在的日期、颠倒、未来、超长范围',()=>{for(const q of [{from:'2026-02-30',to:'2026-03-01'},{from:'2026-11-02',to:'2026-11-01'},{from:'2099-01-01',to:'2099-01-01'},{from:'2020-01-01',to:'2026-01-01'}])assert.throws(()=>financeSalesWindow(q),e=>e.status===400);});

test('跨月查询只读取一份批发快照和资金账册，每次刷新重新取数',async()=>{
 const f=fixture();
 try{
  const reads={orders:0,documents:0};
  const db={...f.db,prepare(sql){
   if(sql.includes('FROM wholesale_orders o LEFT JOIN wholesale_workflows'))reads.orders++;
   if(sql.includes('SELECT * FROM finance_documents ORDER BY created_at,id'))reads.documents++;
   return f.db.prepare(sql);
  }};
  const range={from:'2026-09-30',to:'2026-11-02'};
  const report=await readFinanceSales(db,f.users.finance,range);
  assert.deepEqual(report.periods.map(r=>r.month),['2026-09','2026-10','2026-11']);
  assert.deepEqual(reads,{orders:1,documents:1});
  sale(f,'2026-11-01',145);
  const refreshed=await readFinanceSales(db,f.users.finance,range);
  assert.equal(refreshed.sales.knownCnyMinor,14500);
  assert.deepEqual(reads,{orders:2,documents:2});
 }finally{f.sqlite.close();}
});
