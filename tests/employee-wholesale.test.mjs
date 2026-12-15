import test from 'node:test';
import assert from 'node:assert/strict';
import {answerWholesale,validWholesaleSku} from '../lib/employee-wholesale.mjs';
import {answerWithKnowledge} from '../lib/employee-assistant.mjs';
import {fixture} from './fixtures.mjs';

const now='2026-12-15T04:00:00.000Z';
function setup(t){
  const {sqlite,db,users,stock}=fixture({catalogPrices:false});
  t.after(()=>sqlite.close());
  const add=sqlite.prepare('INSERT INTO sku_settings(sku,name,updated_at) VALUES(?,?,?)');
  for(const sku of ['GY202601-BROWN-L','GY202601-BROWN-S','1175-001','TEST 02'])add.run(sku,sku,now);
  const insert=sqlite.prepare("INSERT INTO wholesale_prices(id,sku,version,status,purchase_minor,freight_minor,tax_minor,inbound_minor,standard_markup_bp,minimum_markup_bp,rounding,standard_price,minimum_price,valid_until,cost_reference,reason,actor_id,actor_name,created_at) VALUES(?,?,?,?,8000000,0,0,0,2500,1250,100,100000,90000,?,'PRIVATE-REF','内部审核','admin-1','管理员',?)");
  function publish(sku,version=1,until='9999-12-31',status='published'){
    insert.run(sku+'-'+version,sku,version,status,until,now);
  }
  const ask=(q,previous='',actor=users.sales,at=now)=>answerWholesale(db,actor,q,at,previous);
  return {sqlite,db,users,ask,publish,stock};
}

test('小品只查所选规格的最新公开标准批发价，客户问价不带底价、成本或特批价',async t=>{
  const {sqlite,db,users,ask,publish}=setup(t);
  publish('GY202601-BROWN-S');
  sqlite.exec('PRAGMA query_only=ON');
  const small=await ask('客户想问 gy202601-brown-s 最低价是多少？');
  assert.match(small.answer,/标准批发价 IDR 100,000.*长期有效/);
  assert.equal(small.wholesaleSku,'GY202601-BROWN-S');
  assert.deepEqual([small.source,small.intent,small.ledger.page,small.ledger.view,small.ledger.entity],
    ['ledger','live','wholesale','catalog',small.wholesaleSku]);
  const other=await ask('Berapa harga minimum GY202601-BROWN-S untuk pelanggan?');
  assert.match(other.answer,/IDR 100\.000.*Tanpa batas waktu/);
  const large=await ask('手机看不到 GY202601-BROWN-L 的价格',small.wholesaleSku);
  assert.match(large.answer,/尚未发布批发价.*财务核价/);
  assert.equal(large.ledger.entity,'GY202601-BROWN-L');
  assert.doesNotMatch(large.answer,/IDR|100,000/);
  assert.doesNotMatch(JSON.stringify([small,large,other]),/90[,.]?000|8000000|PRIVATE-REF|内部审核|minimumPrice/);
  assert.match((await ask('Kenapa harga GY202601-BROWN-L tidak muncul?')).answer,/belum diterbitkan/);
  assert.match((await ask('GY202601-BROWN 批发价多少？')).answer,/未匹配到唯一 SKU/);
  assert.match((await ask('BAG-A 和 BAG-B 价格？')).answer,/一个完整 SKU/);
  let requests=0;
  const route=input=>answerWithKnowledge(db,users.sales,input,{now,apiKey:'test',request:async()=>{requests++;throw Error('unexpected external request');}});
  const local=await route({question:'GY202601-BROWN-S 的批发价是多少？'});
  assert.equal(local.wholesaleSku,small.wholesaleSku);
  assert.match((await route({question:'那， 有效期呢？',wholesaleSku:local.wholesaleSku})).answer,/长期有效/);
  assert.equal((await route({question:'Harga BAG-A?',mode:'public'})).source,'public-unavailable');
  assert.equal(requests,0);
});

test('追问按雅加达业务日重查，失效、停用和重新发布即时生效',async t=>{
  const {ask,publish}=setup(t);
  publish('1175-001',1,'2026-12-15');
  const first=await ask('1175-001 多少钱？','',undefined,'2026-12-15T16:59:59Z');
  assert.match(first.answer,/有效至 2026-12-15/);
  const expired=await ask('那，有效期呢？',first.wholesaleSku,undefined,'2026-12-15T17:00:00Z');
  assert.match(expired.answer,/已过期/);
  assert.doesNotMatch(expired.answer,/IDR/);
  publish('1175-001',2,'9999-12-31','withdrawn');
  const stop=await ask('这款多少钱？',first.wholesaleSku);
  assert.match(stop.answer,/已停用/);
  assert.doesNotMatch(stop.answer,/IDR|长期有效/);
  publish('1175-001',3);
  assert.match((await ask('Berlaku sampai kapan?',first.wholesaleSku)).answer,/Tanpa batas waktu/);
});

test('有货无有效报价与目录筛选一致，排除预留完毕、库存缺行和异常份额',async t=>{
  const {sqlite,ask,publish,stock}=setup(t);
  stock('GY202601-BROWN-L',0,1);
  stock('GY202601-BROWN-S',100,100);
  stock('1175-001',1,1);
  stock('TEST 02',1,1);
  publish('GY202601-BROWN-S');
  publish('1175-001',1,'2026-12-06');
  sqlite.exec("UPDATE inventory_balances SET reserved_qty=qty WHERE site='印尼' AND sku='BAG-A';UPDATE inventory_balances SET qty=-1 WHERE sku='BAG-B' AND channel='TikTok'");
  const result=await ask('有哪些有货但未核价的商品？');
  assert.match(result.answer,/3 个 SKU.*没有有效批发报价/);
  assert.match(result.answer,/1175-001, GY202601-BROWN-L, TEST 02/);
  assert.doesNotMatch(result.answer,/BAG-|BROWN-S/);
  for(const question of result.questions)assert.ok((await ask(question)).wholesaleSku);
  assert.match((await ask('Berapa SKU dengan stok tanpa harga aktif?')).answer,/3 SKU/);
  sqlite.exec("UPDATE qianyi_settings SET stock_source='qianyi' WHERE id=1");
  const missing=await ask('有货无有效报价有多少？');
  assert.doesNotMatch(missing.answer,/GY202601|1175-001|TEST 02/);
  assert.match(missing.answer,/5 个无有效报价的 SKU 库存待核实/);
  assert.doesNotMatch(missing.answer,/0 个 SKU/);
  sqlite.prepare("INSERT INTO qianyi_physical_stock(site,sku,total,available,allocated,unavailable,last_seen_at,last_seen_run,checked_at,checked_run,state) VALUES('印尼','1175-001',2,2,0,0,?,'sample',?,'sample','current')").run(now,now);
  for(const channel of ['TikTok','Shopee'])sqlite.prepare("INSERT INTO qianyi_quota_state(site,sku,channel,allocated_qty,pending_outbound_qty,issue,source_run,updated_at) VALUES('印尼','1175-001',?,1,0,'','sample',?)").run(channel,now);
  const fresh=await ask('有货无有效报价有多少？','',undefined,'2026-12-16T16:00:00Z');
  assert.match(fresh.answer,/1 个 SKU.*\n1175-001/);
  const stale=await ask('有货无有效报价有多少？','',undefined,'2026-12-16T16:00:01Z');
  assert.match(stale.answer,/无法确认.*\n.*\n.*千易份额已过期/);
  assert.doesNotMatch(stale.answer,/1175-001|0 个 SKU/);
});

test('每轮按最新角色、工作区和财务范围鉴权，无权限不返回链接或 SKU',async t=>{
  const {sqlite,ask,publish,users}=setup(t);
  publish('BAG-A');
  for(const who of [users.indonesia,users.admin,users.sales,users.supply,users.finance]){
    assert.match((await ask('BAG-A 价格','',who)).answer,/100,000/);
  }
  sqlite.exec("INSERT INTO finance_access_modes VALUES('finance-1','scoped','admin-1','测试','2026-12-15'); UPDATE users SET active=0 WHERE id='sales-1'");
  for(const who of [users.malaysia,users.sales,users.finance,{...users.sales2,role:'海运',executionCapabilities:['dispatch']}]){
    const result=await ask('有效期呢？','BAG-A',who);
    assert.match(result.answer,/权限/);
    assert.equal(result.ledger,null);
    assert.doesNotMatch(JSON.stringify(result),/BAG-A|100,000/);
  }
});

test('非报价问题不访问批发数据，日期、其他站点和伪造上下文不会误用上一次报价',async t=>{
  for(const value of [null,undefined,{},'@pricing','A'.repeat(101),'A\nB','BAG-A;SELECT',''])assert.equal(validWholesaleSku(value),false);
  for(const q of ['库存还有多少？','BAG-A 今天卖了多少件','印尼TK BAG-A 本月卖多少钱','BAG-A 卖了多少钱？','为什么有库存但看不到批发报价？','批发报价怎么导出？','谁来核价？','Harga grosir untuk produk lain?','今天天气怎么样？']){
    assert.equal(await answerWholesale(null,null,q,now,'BAG-A'),null,q);
  }
  const {ask,publish}=setup(t);
  publish('BAG-A');
  assert.equal(await ask('有效期呢？',{sku:'BAG-A'}),null);
  for(const q of ['BAG-A 昨天价格多少','马来西亚 BAG-A 价格','BAG-A 虾皮价格','2026-12-10 BAG-A 批发价']){
    assert.match((await ask(q)).answer,/仅能核对印尼线下批发/);
  }
});
