import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {loadSalesFx} from '../lib/sales-fx.mjs';
import {bindQuoteBase,currentWholesaleFx,syncWholesaleFx} from '../lib/wholesale-fx.mjs';
import {nextQuoteDelay,startWholesaleFxMonitor} from '../server/wholesale-fx-monitor.mjs';

const minute=60000,hour=60*minute,day=24*hour;
const midnight=Date.parse('2026-12-19T00:00:00+07:00');
const iso=ms=>new Date(ms).toISOString();
const endpoint='https://currency-backend.currency-backend.workers.dev/v1/rates?base=CNY&symbols=IDR';
const quote=(time,idr,base='CNY')=>Response.json({base,updated_at:typeof time==='number'?iso(time):time,rates:{IDR:idr}});
const last=(f,sku='BAG-A')=>f.sqlite.prepare('SELECT version,standard_price,minimum_price FROM wholesale_prices WHERE sku=? ORDER BY version DESC LIMIT 1').get(sku);
const count=(f,table)=>f.sqlite.prepare('SELECT count(*) n FROM '+table).get().n;
const lock=f=>f.sqlite.exec("INSERT INTO system_maintenance(id,mode,token_hash,actor_id,expires_at,updated_at) VALUES('global','backup','test','admin-1','9999-12-31','now')");
const stock=f=>f.sqlite.prepare('SELECT * FROM inventory_balances ORDER BY site,channel,sku').all();
const snapshots=f=>f.sqlite.prepare('SELECT * FROM sales_fx_snapshots ORDER BY id').all();

test('整点或启动后首次失败等一分钟，持续失败退避五分钟，均不跳过下个整点',()=>{
 const fail={fx:null},ok={fx:{nextUpdateAt:iso(midnight+hour)}};
 assert.equal(nextQuoteDelay(fail,midnight,5*minute,false),minute);
 assert.equal(nextQuoteDelay(fail,midnight+minute,5*minute,true),5*minute);
 assert.equal(nextQuoteDelay(fail,midnight+hour-2000,5*minute,true),17000);
 assert.equal(nextQuoteDelay(ok,midnight+minute,5*minute,false),hour-minute+15000);
 assert.equal(nextQuoteDelay(undefined,midnight,5*minute,false),5*minute);
 assert.equal(nextQuoteDelay(ok,midnight+hour,5*minute,false),minute);
});

async function setup(t){
 const f=fixture();
 t.after(()=>f.sqlite.close());
 // A has an approved CNY base from a previous publication. B stays fixed in IDR.
 const prior=iso(midnight-day);
 f.sqlite.prepare('INSERT INTO wholesale_fx_rates(day,rate,provider,effective_at,applied_at) VALUES(?,?,?,?,?)')
  .run('2026-12-18','2000','ExchangeRate-API',prior,prior);
 await bindQuoteBase(f.db,'test-price-BAG-A',prior,'50','45').run();
 return f;
}

function monitor(f,clock,fetcher,onError=()=>assert.fail('unexpected monitor error')){
 const job=startWholesaleFxMonitor({DB:f.db,readExchangeRateKey:()=>assert.fail('hourly pricing does not need a sales API key')},
  {clock,fetcher,onError});
 job.stop(); // Drive ticks explicitly. Never depend on wall time or the network.
 return job.run;
}

async function cacheDaily(f,time,rate){
 return loadSalesFx(f.db,{now:time,apiKey:'test_only_daily_key',fetcher:async()=>Response.json({
  result:'success',base_code:'CNY',time_last_update_unix:time/1000,time_next_update_unix:(time+day)/1000,
  conversion_rates:{CNY:1,IDR:rate,MYR:.6,USD:.14,VND:3500,PHP:8,THB:5}
 })});
}

test('按雅加达整点从人民币基价重算，百位金额不变时只记录汇率，固定价及库存不受影响',async t=>{
 const f=await setup(t),urls=[],before=stock(f),fixed=last(f,'BAG-B');
 let now=midnight+5*minute;
 const responses=[quote(midnight+2123,2501),quote(iso(midnight+hour+2000).replace('.000Z','Z'),2502),quote(midnight+2*hour+2000,2502.01)];
 const tick=monitor(f,()=>now,async(url,options)=>{
  urls.push(String(url));
  assert.equal(new Headers(options?.headers).has('authorization'),false);
  return responses.shift();
 });
 assert.equal((await tick()).changed,1);
 assert.deepEqual({...last(f)},{version:2,standard_price:125100,minimum_price:112500});
 const fx=await currentWholesaleFx(f.db,now);
 assert.equal(fx.provider,'CC');
 assert.equal(fx.effectiveAt,iso(midnight+2123));
 assert.equal(fx.nextUpdateAt,iso(midnight+hour));
 now=midnight+hour-1;
 assert.equal((await tick()).reused,true);
 assert.equal(urls.length,1);
 assert.equal(await currentWholesaleFx(f.db,midnight+hour),null);
 now=midnight+hour+2000;
 assert.equal((await tick()).changed,1);
 assert.equal((await currentWholesaleFx(f.db,now)).effectiveAt,iso(now));
 assert.deepEqual({...last(f)},{version:3,standard_price:125100,minimum_price:112600});
 now+=hour;
 assert.equal((await tick()).changed,0);
 assert.equal((await tick()).reused,true);
 assert.equal(last(f).version,3);
 assert.deepEqual(last(f,'BAG-B'),fixed);
 assert.deepEqual(stock(f),before);
 assert.equal((await currentWholesaleFx(f.db,now)).rate,'2502.01');
 assert.equal(count(f,'wholesale_fx_rates'),4);
 assert.equal(count(f,'audit_logs'),3);
 assert.equal(count(f,'sales_fx_snapshots'),0);
 assert.deepEqual(urls,Array(3).fill(endpoint));
});

test('跨整点返回的上一小时行情不写入报价，新一小时可以立即重试',async t=>{
 const f=await setup(t),before=last(f);
 let now=midnight+hour-100;
 const tick=monitor(f,()=>now,async()=>{
  if(now<midnight+hour){now+=3000;return quote(midnight+2000,2500);}
  return quote(midnight+hour+2000,2501);
 });
 assert.equal((await tick()).fx,null);
 assert.deepEqual(last(f),before);
 assert.equal(count(f,'wholesale_fx_rates'),1);
 assert.equal((await tick()).changed,1);
 assert.equal((await currentWholesaleFx(f.db,now)).rate,'2501');
});

test('批发小时行情与销售日报缓存严格分离，同小时的历史日更快照不能充作小时行情',async t=>{
 const f=await setup(t),now=midnight+minute;
 const sales=await cacheDaily(f,midnight,2500);
 assert.equal(sales.rates.IDR,2500);
 f.sqlite.prepare('INSERT INTO wholesale_fx_rates(day,rate,provider,effective_at,applied_at) VALUES(?,?,?,?,?)')
   .run('2026-12-19','2500','ExchangeRate-API',iso(midnight),iso(midnight));
 const before=snapshots(f);
 assert.equal(await currentWholesaleFx(f.db,now),null);
 let calls=0;
 const tick=monitor(f,()=>now,async()=>{calls++;return quote(midnight+2000,2501);});
 assert.equal((await tick()).changed,1);
 assert.equal(calls,1);
 assert.equal((await currentWholesaleFx(f.db,now)).rate,'2501');
 assert.deepEqual(snapshots(f),before);
});

test('36 小时内的日更参考值仅作偏差保护，涨跌超过 5% 均保留原价',async t=>{
 const now=midnight+minute;
 for(const rate of [2374.99,2625.01]){
  const f=await setup(t),prior=last(f);
  await cacheDaily(f,now-36*hour,2500);
  const before=snapshots(f);
  assert.equal((await monitor(f,()=>now,async()=>quote(now,rate))()).fx,null);
  assert.equal(await currentWholesaleFx(f.db,now),null);
  assert.deepEqual(last(f),prior);
  assert.deepEqual(snapshots(f),before);
  assert.equal(count(f,'wholesale_fx_rates'),1);
  assert.equal(count(f,'audit_logs'),0);
 }
});

test('日更参考价偏差恰为 5% 或参考价超过 36 小时，均按小时行情计算',async t=>{
 const now=midnight+minute;
 for(const [age,rate,standard] of [[36*hour,2625,131300],[36*hour+1000,2747.837628,137400]]){
  const f=await setup(t);
  await cacheDaily(f,now-age,2500);
  const before=snapshots(f);
  const result=await monitor(f,()=>now,async()=>quote(now,rate))();
  assert.equal(result.fx.rate,String(rate));
  assert.equal(last(f).standard_price,standard);
  assert.deepEqual(snapshots(f),before);
 }
});

test('监控与财务刷新并发只取一次，同小时重复请求不重复发布',async t=>{
 const f=await setup(t);
 let calls=0,now=midnight;
 const fetcher=async()=>{calls++;await new Promise(resolve=>setImmediate(resolve));return quote(now,2500);};
 const tick=monitor(f,()=>now,fetcher);
 const refresh=()=>syncWholesaleFx(f.db,{now,fetcher,refresh:true,actor:f.users.finance});
 const [first,reentrant,manual]=await Promise.all([tick(),tick(),refresh()]);
 assert.equal(reentrant,undefined);
 assert.equal(first.fx.rate,'2500');
 assert.equal(manual.fx.rate,'2500');
 assert.equal(calls,1);
 now+=30*minute;
 assert.equal((await refresh()).reused,true);
 assert.equal(calls,1);
 assert.equal(last(f).version,2);
 assert.equal(count(f,'wholesale_fx_rates'),2);
 assert.equal(count(f,'audit_logs'),1);
});

test('另一服务进程抢先写入相同小时行情时，只保留一份调价版本和审计',async t=>{
 const f=await setup(t);
 const batch=f.db.batch,secondConnection={...f.db};
 let winner;
 const fetcher=async()=>quote(midnight,2500);
 f.db.batch=async statements=>{
  f.db.batch=batch;
  winner=await syncWholesaleFx(secondConnection,{now:midnight,fetcher,refresh:true,actor:f.users.finance});
  return batch(statements);
 };
 const loser=await monitor(f,()=>midnight,fetcher)();
 assert.equal(winner.changed,1);
 assert.equal(loser.reused,true);
 assert.equal(loser.changed,0);
 assert.equal(last(f).version,2);
 assert.equal(count(f,'wholesale_fx_rates'),2);
 assert.equal(count(f,'audit_logs'),1);
});

test('没有有效报价时定时任务不请求供应商，也不自动续期',async t=>{
 const f=await setup(t);
 let calls=0;
 const expired=Date.parse('2100-01-01T00:00:00+07:00');
 await monitor(f,()=>expired,async()=>{calls++;return quote(expired,2500);})();
 assert.equal(calls,0);
 assert.equal(last(f).version,1);
 assert.equal(count(f,'wholesale_fx_rates'),1);
});

test('上一小时、未来、错币种、缺失或无效数据均不得改价，断网或限流时保持旧价',async t=>{
 for(const [reason,fetcher] of [
  ['expired',async()=>quote(midnight-8*day,2500)],
  ['previousHour',async()=>quote(midnight+hour-1000,2500)],
  ['future',async()=>quote(midnight+hour+1,2500)],
  ['wrongBase',async()=>quote(midnight+hour,2500,'USD')],
  ['missing',async()=>quote(midnight+hour,undefined)],
  ['zero',async()=>quote(midnight+hour,0)],
  ['inverse',async()=>quote(midnight+hour,.0004)],
  ['missingUpdatedAt',async()=>Response.json({base:'CNY',rates:{IDR:2500}})],
  ['legacyTimestamp',async()=>Response.json({base:'CNY',timestamp:(midnight+hour)/1000,rates:{IDR:2500}})],
  ['missingUtc',async()=>quote(iso(midnight+hour).slice(0,-1),2500)],
  ['nonUtc',async()=>quote('2026-12-19T01:00:00+07:00',2500)],
  ['network',async()=>{throw Error('offline');}],
  ['rateLimit',async()=>new Response('',{status:429})],
  ['unavailable',async()=>new Response('',{status:503})]
 ]){
  const f=await setup(t),before=last(f),now=midnight+hour;
  assert.deepEqual(await monitor(f,()=>now,fetcher)(),{fx:null,changed:0},reason);
  assert.equal(await currentWholesaleFx(f.db,now),null,reason);
  assert.deepEqual(last(f),before,reason);
  assert.equal(count(f,'wholesale_fx_rates'),1,reason);
  assert.equal(count(f,'sales_fx_snapshots'),0,reason);
  assert.equal(count(f,'audit_logs'),0,reason);
 }
});

test('不接受仅含日期或会被日期解析器自动修正的无效时间，五分钟后重试',async t=>{
 // Each invalid value would parse as a time within the current hour.
 const start=Date.parse('2027-03-01T00:00:00Z');
 for(const updatedAt of ['2027-03-01','2027-02-29T00:00:00.000Z','2027-02-28T24:00:00Z']){
  const f=await setup(t),before=last(f);
  let calls=0,now=start;
  const tick=monitor(f,()=>now,async()=>quote(++calls===1?updatedAt:now,2500));
  assert.equal((await tick()).fx,null,updatedAt);
  now+=5*minute-1;
  assert.equal((await tick()).fx,null);
  assert.equal(calls,1);
  assert.deepEqual(last(f),before);
  now++;
  assert.equal((await tick()).changed,1);
  assert.equal(calls,2);
 }
});

test('429 的 Retry-After 跨整点生效，财务刷新与定时任务均须等待，恢复后只发布一次',async t=>{
 const f=await setup(t),before=last(f),start=midnight-minute;
 let calls=0,now=start;
 const fetcher=async()=>++calls===1?new Response(null,{status:429,headers:{'Retry-After':'600'}}):quote(now,2500);
 const tick=monitor(f,()=>now,fetcher);
 assert.equal((await tick()).fx,null);
 now=midnight;
 assert.equal((await tick()).fx,null);
 now=start+10*minute-1;
 assert.equal((await syncWholesaleFx(f.db,{now,fetcher,actor:f.users.finance,refresh:true})).fx,null);
 assert.equal(calls,1);
 assert.deepEqual(last(f),before);
 assert.equal(count(f,'audit_logs'),0);
 now++;
 assert.equal((await tick()).changed,1);
 assert.equal((await tick()).reused,true);
 assert.equal(calls,2);
 assert.equal(count(f,'audit_logs'),1);
});

test('首次网络中断保留报价，一分钟后即可恢复取价',async t=>{
 const f=await setup(t),before=last(f);
 let calls=0,now=midnight;
 const tick=monitor(f,()=>now,async()=>{
  if(++calls===1)throw Error('offline');
  return quote(now,2500);
 });
 assert.equal((await tick()).fx,null);
 now+=minute-1;
 assert.equal((await tick()).fx,null);
 assert.equal(calls,1);
 assert.deepEqual(last(f),before);
 now++;
 assert.equal((await tick()).changed,1);
 assert.equal(calls,2);
});

test('跨雅加达午夜旧行情立即失效，倒退时间戳不能改价，退避后恢复最新报价',async t=>{
 const f=await setup(t);
 let calls=0,now=midnight-minute;
 const tick=monitor(f,()=>now,async()=>{
  calls++;
  if(calls===1)return quote(now,2500);
  if(calls===2)return quote(midnight-2*minute,2400);
  return quote(now,2502);
 });
 await tick();
 const before=last(f);
 assert.equal((await currentWholesaleFx(f.db,now)).day,'2026-12-18');
 now=midnight;
 assert.equal((await tick()).fx,null);
 assert.equal(await currentWholesaleFx(f.db,now),null);
 now+=5*minute-1;
 assert.equal((await tick()).fx,null);
 assert.equal(calls,2);
 assert.deepEqual(last(f),before);
 now++;
 assert.equal((await tick()).changed,1);
 assert.equal(last(f).minimum_price,112600);
 assert.equal((await currentWholesaleFx(f.db,now)).day,'2026-12-19');
 assert.equal(count(f,'sales_fx_snapshots'),0);
});

test('百位取整变为零的商品保留旧报价，记录例外，其余商品仍正常更新',async t=>{
 const f=await setup(t);
 await bindQuoteBase(f.db,'test-price-BAG-B',iso(midnight-day),'0.01','0.01').run();
 const before=last(f,'BAG-B');
 const result=await monitor(f,()=>midnight,async()=>quote(midnight,2500))();
 assert.deepEqual(result.skipped,['BAG-B']);
 assert.equal(result.changed,1);
 assert.equal(last(f).standard_price,125000);
 assert.deepEqual(last(f,'BAG-B'),before);
 const log=f.sqlite.prepare("SELECT detail_json FROM audit_logs WHERE action='wholesale.fx.hourly'").get();
 assert.deepEqual(JSON.parse(log.detail_json).skipped,['BAG-B']);
});

test('销售和供应链无权触发主动调价，未发出行情请求',async t=>{
 const f=await setup(t);
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return quote(midnight,2500);});
 for(const actor of [f.users.sales,f.users.supply]){
  await assert.rejects(f.call(actor,'priceFxRefresh',{}),e=>e.status===403);
 }
 assert.equal(calls,0);
 assert.equal(count(f,'audit_logs'),0);
});

test('维护期间及拉取过程中加锁均保留原价格，不写入快照或调价记录',async t=>{
 for(const beforeFetch of [true,false]){
  const f=await setup(t);
  let errors=0,calls=0;
  if(beforeFetch)lock(f);
  const tick=monitor(f,()=>midnight,async()=>{calls++;lock(f);return quote(midnight,2500);},()=>errors++);
  const result=await tick();
  assert.equal(calls,beforeFetch?0:1);
  assert.equal(errors,beforeFetch?1:0);
  if(!beforeFetch)assert.deepEqual(result,{fx:null,changed:0});
  assert.equal(last(f).version,1);
  assert.equal(count(f,'sales_fx_snapshots'),0);
  assert.equal(count(f,'wholesale_fx_rates'),1);
  assert.equal(count(f,'audit_logs'),0);
 }
});
