import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readCatalog,readPriceHistory} from '../lib/wholesale-catalog.mjs';
import {readWholesaleQuote} from '../lib/wholesale.mjs';
import {roundLegacyPrices} from '../scripts/round-wholesale-20261219.mjs';

function setup(t){
 const f=fixture({catalogPrices:false}),sql=f.sqlite;
 t.after(()=>sql.close());
 const db={...f.db,sqlite:sql};
 const insert=sql.prepare(`INSERT INTO wholesale_prices
  (id,sku,version,status,purchase_minor,freight_minor,tax_minor,inbound_minor,standard_markup_bp,
   minimum_markup_bp,rounding,standard_price,minimum_price,valid_until,cost_reference,cost_basis_json,
   reason,actor_id,actor_name,created_at)
  VALUES(?,?,?,?,7000000,610000,210000,120000,2500,1250,1,?,?,?,'REF-01','{"productVersion":3}',
   '测试定价','finance-1','财务',?)`);
 function price(sku,standard,minimum,{version=1,status='published',until='2099-01-01',at='2026-12-18T12:00:00.000Z'}={}){
  sql.prepare('INSERT OR IGNORE INTO sku_settings(sku,name,updated_at) VALUES(?,?,?)').run(sku,sku,at);
  insert.run(sku+'-'+version,sku,version,status,standard,minimum,until,at);
 }
 const run=(options={})=>roundLegacyPrices(db,{release:'a'.repeat(40),expected:2,today:'2026-12-19',apply:true,...options});
 const rows=table=>sql.prepare('SELECT * FROM '+table+' ORDER BY rowid').all();
 const state=()=>['wholesale_prices','wholesale_price_fx','wholesale_fx_rates','wholesale_operations','audit_logs'].map(rows);
 return {...f,db,sql,price,run,rows,state};
}

test('存量印尼盾两档独立取整，保留原版本、成本凭据和有效期，重试不重复调价',async t=>{
 const {price,run,rows,state,db,users}=setup(t);
 price('1175-001',151070,145028,{until:'9999-12-31'});
 price('1176B-001',229732,220542);
 const before=state();
 await run({apply:false});
 await assert.rejects(run({expected:3}));
 assert.deepEqual(state(),before);
 await run();
 const after=state(),prices=rows('wholesale_prices');
 assert.deepEqual(prices.slice(0,2),before[0]);
 assert.equal(prices.length,4);
 for(const [sku,standard,minimum] of [['1175-001',151100,145000],['1176B-001',229700,220500]]){
  const [old,next]=prices.filter(p=>p.sku===sku);
  assert.deepEqual([next.version,next.rounding,next.standard_price,next.minimum_price],[2,100,standard,minimum]);
  for(const key of ['status','valid_until','purchase_minor','freight_minor','tax_minor','inbound_minor',
   'standard_markup_bp','minimum_markup_bp','cost_reference','cost_basis_json'])assert.equal(next[key],old[key],key);
 }
 assert.equal(rows('wholesale_price_fx').length,0);
 assert.equal(rows('wholesale_fx_rates').length,0);
 for(const table of ['wholesale_operations','audit_logs']){
  const events=rows(table).filter(r=>r.action==='priceRoundIdr');
  assert.deepEqual(events.map(e=>e.entity_id??e.order_id).sort(),prices.slice(2).map(p=>p.id).sort());
 }
 const sales=await readCatalog(db,users.sales),finance=await readCatalog(db,users.finance);
 const item=sales.products.find(p=>p.sku==='1175-001');
 assert.deepEqual([item.price.standardPrice,item.price.minimumPrice,item.price.longTerm],[151100,145000,true]);
 assert.equal(finance.products.find(p=>p.sku===item.sku).fxBase,null);
 assert.equal((await readPriceHistory(db,users.finance,item.sku,2))[0].standard_price,151070);
 await assert.rejects(readPriceHistory(db,users.sales,item.sku,2),e=>e.status===403);
 const quote=(await readWholesaleQuote(db,users.sales)).products.find(p=>p.sku===item.sku);
 assert.equal(quote.standardPrice,151100);
 assert.equal(quote.version,2);
 assert.doesNotMatch(JSON.stringify(quote),/minimum|cost|145000|REF-01|fxBase/i);
 await run();
 assert.deepEqual(state(),after);
});

test('百位临界值按 50 进位，旧订单、原锁价和客户特批不跟着变价',async t=>{
 const {price,run,rows,users,create,approve,call,orderRow}=setup(t);
 price('BAG-A',151050,145049);
 price('BAG-B',110049,109950);
 const id=await create({saleType:'cash',items:[{sku:'BAG-A',qty:2,unitPrice:151050}]});
 await approve(id);
 const request=await call(users.sales,'priceRequestCreate',{customerId:orderRow(id).customer_id,sku:'BAG-A',qty:2,unitPrice:145021,reason:'原单客户特价'});
 await call(users.admin,'priceRequestDecide',{requestId:request.id,version:1,decision:'approve',priceVersion:1,unitPrice:145021,
  validUntil:'2099-01-01',reason:'已核实客户特价',priceExceptionConfirmed:true});
 const orders=()=>['wholesale_orders','wholesale_order_items','wholesale_price_snapshots','wholesale_price_requests','inventory_balances'].map(rows);
 const before=orders();
 assert.equal(before[2].length,2);
 assert.equal(before[3][0].approved_price,145021);
 await run();
 const latest=rows('wholesale_prices').filter(p=>p.version===2).sort((a,b)=>a.sku.localeCompare(b.sku));
 assert.deepEqual(latest.map(p=>[p.standard_price,p.minimum_price]),[[151100,145000],[110000,110000]]);
 assert.deepEqual(orders(),before);
});

test('仅处理截止时仍生效且未改动的固定报价，跳过整百、过期、撤销、换版、新增及人民币报价',async t=>{
 const {sql,price,run,rows}=setup(t),later='2026-12-19T08:59:40.000Z';
 price('ALREADY',151100,145000);
 price('EXPIRED',151070,145028,{until:'2026-12-18'});
 price('ENDS-TODAY',151070,145028,{until:'2026-12-19'});
 price('REMOVED',151070,145028);
 price('REMOVED',151070,145028,{version:2,status:'withdrawn'});
 price('CHANGED',151070,145028);
 price('CHANGED',179040,173003,{version:2,at:later});
 price('NEW',151070,145028,{at:later});
 price('CNY',151070,145028);
 sql.exec(`INSERT INTO wholesale_fx_rates VALUES('2026-12-18','2500','ExchangeRate-API','2026-12-18T00:00:01.000Z','2026-12-18T00:03:00.000Z');
  INSERT INTO wholesale_price_fx VALUES('CNY-1','2026-12-18T00:00:01.000Z',6043,5801)`);
 price('BAG-A',141020,121020);
 price('BAG-A',141100,121051,{version:2});
 const prices=rows('wholesale_prices'),bases=rows('wholesale_price_fx');
 await run({today:'2026-12-20',expected:5});
 const result=rows('wholesale_prices');
 assert.deepEqual(result.slice(0,-1),prices);
 const p=result.at(-1);
 assert.deepEqual([p.sku,p.version,p.standard_price,p.minimum_price],['BAG-A',3,141100,121100]);
 assert.deepEqual(rows('wholesale_price_fx'),bases);
});

test('任一档取整为零或批中写入失败，所有新版本和审计记录均回滚',async t=>{
 for(const invalid of [true,false]){
  const {sql,price,run,state}=setup(t);
  price('BAG-A',151070,145028);
  price('BAG-B',229732,invalid?49:220542);
  if(!invalid)sql.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON wholesale_prices
   WHEN EXISTS(SELECT 1 FROM wholesale_prices WHERE version=2)
   BEGIN SELECT RAISE(ABORT,'test rollback'); END`);
  const before=state();
  await assert.rejects(run());
  assert.deepEqual(state(),before);
 }
});
