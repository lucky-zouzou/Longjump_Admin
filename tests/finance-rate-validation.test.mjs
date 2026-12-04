import test from 'node:test';
import assert from 'node:assert/strict';
import {costFixture} from './cost-fixture.mjs';
import {financialRateIssue} from '../lib/finance-rate-validation.mjs';
import {mutateFinanceLedger} from '../lib/finance-ledger.mjs';
import {financialRates} from '../lib/finance-periods.mjs';
import {financeSalesMoney} from '../lib/finance-sales-dashboard.mjs';

const payload={action:'rate',month:'2026-09',currency:'IDR',rate:.000362,revision:0,evidence:'TEST ONLY verified quote'};

test('monthly rate rejects the peso-like IDR error and inverse quotes before any write',async()=>{
 const f=costFixture();try{
  const before=f.sqlite.prepare('SELECT * FROM finance_clock').all();
  for(const p of [{currency:'IDR',rate:.104},{currency:'IDR',rate:2762},{currency:'VND',rate:.104},{currency:'USD',rate:.15},{currency:'MYR',rate:1600}]){
   await assert.rejects(mutateFinanceLedger(f.db,f.users.admin,{...payload,...p}),/数量级异常/);
  }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_rates').get().n,0);
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM finance_clock').all(),before);
 }finally{f.sqlite.close();}
});

test('corrected monthly revision retains evidence and history, recalculates only the conversion',async()=>{
 const f=costFixture();try{
  // Reproduce a historical entry made before the input guard existed.
  f.sqlite.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)').run('old-rate','2026-09','IDR',1,.104,'TEST historical mis-entry',f.users.admin.id,'2026-09-01');
  const stock=f.sqlite.prepare('SELECT * FROM inventory_balances').all();
  await mutateFinanceLedger(f.db,f.users.admin,{...payload,revision:1});
  const rates=await financialRates(f.db,'2026-09');
  assert.equal(rates.IDR.rate,.000362);assert.equal(rates.IDR.revision,2);
  const old=f.sqlite.prepare("SELECT * FROM finance_rates WHERE id='old-rate'").get();
  assert.equal(old.rate,.104);assert.equal(old.evidence,'TEST historical mis-entry');
  const source=[{currency:'IDR',amountMinor:100000000,qty:10}];
  assert.equal(financeSalesMoney(source,rates).knownCnyMinor,36200);
  assert.deepEqual(source,[{currency:'IDR',amountMinor:100000000,qty:10}]);
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM inventory_balances').all(),stock);
  await assert.rejects(mutateFinanceLedger(f.db,f.users.admin,{...payload,revision:1}),/版本|更新|刷新/);
 }finally{f.sqlite.close();}
});

test('supported currencies retain decimal precision; blanks and non-finite rates are invalid',()=>{
 for(const [c,r] of Object.entries({CNY:1,USD:6.673429074796,MYR:1.606601203023,THB:.196873530216,PHP:.10399999584,IDR:.000362,VND:.000254}))assert.equal(financialRateIssue(c,r),'');
 for(const x of ['',null,0,-1,'NaN',Infinity,' '])assert.ok(financialRateIssue('IDR',x));
 assert.ok(financialRateIssue('CNY',.5));assert.ok(financialRateIssue('XYZ',1));
});
