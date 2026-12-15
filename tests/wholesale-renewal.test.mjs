import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {publicPrice} from '../lib/wholesale-catalog.mjs';
import {readWholesaleQuote} from '../lib/wholesale.mjs';
import {renewExpiredPrices} from '../scripts/renew-wholesale-20261215.mjs';

function setup(t){
  const f=fixture({catalogPrices:false}),sql=f.sqlite;
  t.after(()=>sql.close());
  const db={...f.db,sqlite:sql};
  const run=(options={})=>renewExpiredPrices(db,{
    today:'2026-12-15',release:'a'.repeat(40),expected:2,apply:true,...options
  });
  const insert=sql.prepare(`INSERT INTO wholesale_prices
    (id,sku,version,status,purchase_minor,freight_minor,tax_minor,inbound_minor,
     standard_markup_bp,minimum_markup_bp,rounding,standard_price,minimum_price,valid_until,
     cost_reference,cost_basis_json,reason,actor_id,actor_name,created_at)
    VALUES(?,?,?,?,7000000,610000,210000,120000,2500,1250,100,149900,128800,?,
      'TEST-REF','{"productVersion":3}','测试核价','admin-1','管理员','2026-11-06')`);
  const price=(sku,version=1,status='published',until='2026-12-06')=>
    insert.run(sku+'-'+version,sku,version,status,until);
  const prices=()=>sql.prepare('SELECT * FROM wholesale_prices ORDER BY sku,version').all();
  const counts=()=>['wholesale_operations','audit_logs'].map(table=>
    sql.prepare(`SELECT count(*) AS n FROM ${table} WHERE action='priceRenew'`).get().n);
  price('BAG-A');
  price('BAG-B');
  return {sql,price,prices,counts,run,db,sales:f.users.sales};
}

test('原价续期只追加指定批次的最新报价，保留成本凭据，预演及重试不重复写入',async t=>{
  const {sql,price,prices,counts,run,db,sales}=setup(t);
  for(const sku of ['WITHDRAWN','REPLACED','OTHER','UNPRICED'])
    sql.prepare('INSERT INTO sku_settings(sku,name,updated_at) VALUES(?,?,?)').run(sku,sku,'2026-11-01');
  price('WITHDRAWN');
  price('WITHDRAWN',2,'withdrawn');
  price('REPLACED');
  price('REPLACED',2,'published','2027-03-01');
  price('OTHER',1,'published','2026-12-05');
  sql.exec(`INSERT INTO wholesale_catalog_scope(sku,version,listed,reason,actor_id,created_at)
    VALUES ('BAG-B',1,1,'已列入','admin-1','2026-11-06'),('BAG-B',2,0,'已移除','admin-1','2026-12-09')`);
  const before=prices();
  await run({apply:false});
  await assert.rejects(run({expected:3}));
  assert.deepEqual(prices(),before);
  assert.deepEqual(counts(),[0,0]);

  assert.equal((await run()).renewed,1);
  const after=prices(),next=after.find(p=>p.sku==='BAG-A'&&p.version===2);
  assert.equal(publicPrice(next,'2099-12-31').longTerm,true);
  assert.equal(publicPrice(next).validUntil,null);
  const customerQuote=(await readWholesaleQuote(db,sales)).products.find(p=>p.sku==='BAG-A');
  assert.equal(customerQuote.validUntil,null);
  assert.equal(customerQuote.standardPrice,149900);
  assert.ok(!('minimumPrice' in customerQuote));
  assert.deepEqual(after.filter(p=>p!==next),before);
  const source=before.find(p=>p.sku==='BAG-A');
  for(const key of ['status','purchase_minor','freight_minor','tax_minor','inbound_minor','standard_markup_bp',
    'minimum_markup_bp','rounding','standard_price','minimum_price','cost_reference','cost_basis_json'])
    assert.equal(next[key],source[key],key);
  assert.equal(sql.prepare('SELECT listed FROM wholesale_catalog_scope WHERE sku=? ORDER BY version DESC LIMIT 1').get('BAG-B').listed,0);
  assert.deepEqual(counts(),[1,1]);
  assert.equal((await run()).renewed,0);
  assert.deepEqual(prices(),after);
  assert.deepEqual(counts(),[1,1]);
});

test('批发价续期中途失败，全部新版本、操作和审计一起回滚',async t=>{
  const {sql,prices,counts,run}=setup(t),before=prices();
  sql.exec(`CREATE TRIGGER fail_second_price BEFORE INSERT ON wholesale_prices
    WHEN EXISTS(SELECT 1 FROM wholesale_prices WHERE version=2)
    BEGIN SELECT RAISE(ABORT,'second renewal failed'); END`);
  await assert.rejects(run(),/second renewal failed/);
  assert.deepEqual(prices(),before);
  assert.deepEqual(counts(),[0,0]);
  sql.exec('DROP TRIGGER fail_second_price');
  assert.equal((await run()).renewed,2);
  assert.deepEqual(counts(),[2,2]);
});
