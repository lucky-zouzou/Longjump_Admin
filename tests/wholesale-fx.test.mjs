import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {convertCnyQuote} from '../lib/wholesale-price-model.mjs';
import {readCatalog,readPriceHistory} from '../lib/wholesale-catalog.mjs';
import {indonesiaDate,mutateWholesale,readWholesaleQuote} from '../lib/wholesale.mjs';
import {syncWholesaleFx} from '../lib/wholesale-fx.mjs';

const day=indonesiaDate(),start=Math.floor(Date.now()/3600000)*3600000,fxEffectiveAt=new Date(start).toISOString();
const quote=(db,rate=2500,time=start)=>syncWholesaleFx(db,{now:time,
 fetcher:async()=>Response.json({base:'CNY',updated_at:new Date(time).toISOString(),rates:{IDR:rate}})});
async function setup(t){
 const f=fixture();t.after(()=>f.sqlite.close());
 await quote(f.db);
 return f;
}
const base={sku:'BAG-A',priceVersion:1,standardCny:'60.42',minimumCny:'58.01'};
const batch={fxDay:day,fxRate:'2500',fxEffectiveAt,confirmed:true,reason:'财务复核批发价',rows:[base]};
const single={...base,priceCurrency:'CNY',fxDay:day,fxRate:'2500',fxEffectiveAt,reason:'按人民币维护',
 purchaseCost:'80000',freightCost:'0',taxCost:'0',inboundCost:'0',standardMarkup:'25',minimumMarkup:'20',
 costConfirmed:true,standardPrice:999,minimumPrice:123,rounding:1,longTerm:true,costReference:'TEST-CNY-REF'};
const latest=(f,sku='BAG-A')=>f.sqlite.prepare('SELECT * FROM wholesale_prices WHERE sku=? ORDER BY version DESC LIMIT 1').get(sku);

test('人民币分与汇率一次换算，精确处理不足半百、临界半百及两档同价',()=>{
 assert.deepEqual(convertCnyQuote('60.42','58.02','2500'),{standardPrice:151100,minimumPrice:145100});
 assert.deepEqual(convertCnyQuote('1.00','1','2449.9999999'),{standardPrice:2400,minimumPrice:2400});
 assert.deepEqual(convertCnyQuote(55,'52.80',2747.2527),{standardPrice:151100,minimumPrice:145100});
 for(const [a,b,r] of [['1.001',1,2500],[0,0,2500],[1,1.01,2500],[1,.01,2500],[1,1,0],[1,1,.0004],[1,1,Infinity],[1,1,'2500e0'],['9999999999',1,2500]])assert.throws(()=>convertCnyQuote(a,b,r));
});

test('单品发布只信服务器汇率与人民币基价。报价、导出、权限、历史、撤回与原单锁价',async t=>{
 const f=await setup(t),{db,users,call}=f;
 const id=await f.create({saleType:'cash'});await f.approve(id);
 const order=f.orderRow(id);
 for(const patch of [{fxDay:'2001-01-01'},{fxRate:'2499'},{fxEffectiveAt:new Date(start-3600000).toISOString()},{minimumCny:61},{standardCny:''},{priceCurrency:'USD'}])
  await assert.rejects(call(users.finance,'pricePublish',{...single,...patch}));
 await call(users.finance,'pricePublish',single);
 const current=latest(f);
 assert.equal(current.standard_price,151100);assert.equal(current.minimum_price,145000);
 assert.equal(current.rounding,100);assert.equal(current.valid_until,'9999-12-31');
 assert.equal((await quote(db,2600,start+3600000)).changed,1);
 t.mock.method(Date,'now',()=>start+3600000);
 assert.equal(latest(f).standard_price,157100);
 assert.deepEqual(f.orderRow(id),order);
 assert.equal(f.sqlite.prepare('SELECT unit_price FROM wholesale_order_items WHERE order_id=?').get(id).unit_price,100000);
 const manager=await readCatalog(db,users.finance);
 assert.equal(manager.fx.rate,'2600');
 assert.equal(manager.fx.provider,'CC');
 assert.equal(manager.products[0].fxBase.standardCny,'60.42');
 assert.equal(manager.products[0].fxIssue,false);assert.equal(manager.priceHistory.length,2);
 assert.equal((await readPriceHistory(db,users.finance,base.sku,3))[0].fx_rate,'2500');
 const snapshot=await readWholesaleQuote(db,users.sales);
 assert.equal(snapshot.products[0].standardPrice,157100);
 for(const response of [snapshot,await readCatalog(db,users.sales),await readCatalog(db,users.supply)])
  assert.doesNotMatch(JSON.stringify(response),/fxBase|fx_rate|standard_cents|CNY-REF|minimumCny|priceHistory/);
 await call(users.finance,'priceWithdraw',{sku:base.sku,priceVersion:3,reason:'调整批发范围'});
 assert.equal((await quote(db,2700,start+7200000)).changed,0);
 assert.equal(latest(f).status,'withdrawn');
 assert.equal((await readWholesaleQuote(db,users.sales)).products.some(r=>r.sku===base.sku),false);
});

test('批量转换保留凭据、原有效期、成本和加成，幂等重放，切换固定价后不再更新',async t=>{
 const f=await setup(t),old=latest(f);
 const p={...batch,action:'priceFxBatch',operationId:crypto.randomUUID(),rows:[base,{...base,sku:'BAG-B',standardCny:'70'}]};
 await mutateWholesale(f.db,f.users.admin,p);
 assert.equal((await mutateWholesale(f.db,f.users.admin,p)).replayed,true);
 assert.equal(latest(f,'BAG-B').standard_price,175000);
 const converted=latest(f);
 assert.equal(converted.version,2);
 for(const key of ['cost_reference','cost_basis_json','valid_until','purchase_minor','standard_markup_bp'])assert.equal(converted[key],old[key]);
 await assert.rejects(f.call(f.users.admin,'pricePublish',{...single,priceVersion:2,priceCurrency:undefined}));
 await f.call(f.users.admin,'pricePublish',{...single,priceVersion:2,priceCurrency:'IDR',standardPrice:123499,minimumPrice:110000});
 await quote(f.db,2600,start+3600000);
 assert.equal(latest(f).standard_price,123499);assert.equal(latest(f,'BAG-B').standard_price,182000);
 assert.equal((await readCatalog(f.db,f.users.finance)).products[0].fxBase,null);
});

test('无权限、未核价、重复 SKU、错误汇率、变价与过期预览均不得部分写入',async t=>{
 const f=await setup(t),{db,users,call}=f;
 f.sqlite.prepare("INSERT INTO finance_access_modes VALUES(?,'scoped',?,'TEST','now')").run(users.finance.id,users.admin.id);
 for(const actor of [users.sales,users.supply,users.finance]){
  for(const action of ['priceFxRefresh','priceFxBatch','pricePublish'])await assert.rejects(call(actor,action,batch),e=>e.status===403);
  await assert.rejects(readPriceHistory(db,actor,base.sku,2),e=>e.status===403);
 }
 for(const patch of [{rows:[base,base]},{rows:[base,{...base,sku:'missing'}]},{rows:[base,{...base,sku:'BAG-B',priceVersion:0}]},
  {confirmed:false},{fxRate:'1'},{fxDay:'2020-01-01'},{fxEffectiveAt:undefined},{rows:[base,{...base,sku:'BAG-B',minimumCny:99}]}])
  await assert.rejects(call(users.admin,'priceFxBatch',{...batch,...patch}));
 assert.equal(latest(f).version,1);
 const write=db.batch;
 db.batch=async statements=>{db.batch=write;await quote(db,2600,start+3600000);return write(statements);};
 await assert.rejects(call(users.admin,'priceFxBatch',batch),e=>e.status===409);
 assert.equal(latest(f).version,1);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM wholesale_price_fx').get().n,0);
});

test('日内已过供应商预计更新时间，旧价可售但不能再用于人民币核价',async t=>{
 const f=await setup(t);
 await f.call(f.users.finance,'priceFxBatch',batch);
 const before=latest(f);
 t.mock.method(Date,'now',()=>start+3600000);
 assert.equal((await readCatalog(f.db,f.users.finance)).fx,null);
 assert.equal((await readWholesaleQuote(f.db,f.users.sales)).products[0].standardPrice,before.standard_price);
 await assert.rejects(f.call(f.users.finance,'pricePublish',{...single,priceVersion:2}),e=>e.status===409);
 assert.deepEqual(latest(f),before);
});

test('并发新增人民币基价时旧调价任务整批撤回，再次执行按新基价计算',async t=>{
 const f=await setup(t),write=f.db.batch;
 f.db.batch=async statements=>{f.db.batch=write;await f.call(f.users.finance,'priceFxBatch',batch);return write(statements);};
 await assert.rejects(quote(f.db,2600,start+3600000),/guard/);
 assert.equal(latest(f).standard_price,151100);
 assert.equal((await quote(f.db,2600,start+3600000)).changed,1);
 assert.equal(latest(f).standard_price,157100);
});
