import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {loadSalesFx} from '../lib/sales-fx.mjs';
import {bindQuoteBase,syncWholesaleFx,wholesaleFxDay} from '../lib/wholesale-fx.mjs';
import {startWholesaleFxMonitor} from '../server/wholesale-fx-monitor.mjs';

const apiKey='test_wholesale_key_123456',minute=60000,day=86400000;
const midnight=Date.parse('2026-12-19T00:00:00+07:00');
const iso=ms=>new Date(ms).toISOString();
const quote=(time,idr,next=time+day)=>Response.json({
 result:'success',base_code:'CNY',time_last_update_unix:time/1000,time_next_update_unix:next/1000,
 conversion_rates:{CNY:1,IDR:idr,MYR:.6,USD:.14,VND:3500,PHP:8,THB:5}
});
const last=(f,sku='BAG-A')=>f.sqlite.prepare('SELECT version,standard_price,minimum_price FROM wholesale_prices WHERE sku=? ORDER BY version DESC LIMIT 1')
 .get(sku);
const count=(f,table)=>f.sqlite.prepare('SELECT count(*) n FROM '+table).get().n;
const lock=f=>f.sqlite.exec("INSERT INTO system_maintenance(id,mode,token_hash,actor_id,expires_at,updated_at) VALUES('global','backup','test','admin-1','9999-12-31','now')");

async function setup(t){
 const f=fixture();
 t.after(()=>f.sqlite.close());
 // Only A has been approved for daily conversion. B retains its fixed IDR quote.
 const prior=iso(midnight-day);
 f.sqlite.prepare('INSERT INTO wholesale_fx_rates(day,rate,provider,effective_at,applied_at) VALUES(?,?,?,?,?)')
  .run('2026-12-18','2000','ExchangeRate-API',prior,prior);
 await bindQuoteBase(f.db,'test-price-BAG-A',prior,'50','45').run();
 return f;
}
function monitor(f,clock,fetcher,onError=()=>assert.fail('unexpected monitor error')){
 const job=startWholesaleFxMonitor({DB:f.db,readExchangeRateKey:()=>apiKey},{clock,fetcher,onError});
 job.stop(); // Drive ticks explicitly. Never depend on wall time or the network.
 return job.run;
}

test('批发监控按雅加达当日及供应商发布时间更新，日内新汇率从固定人民币价格重算',async t=>{
 const f=await setup(t),urls=[];
 let now=midnight;
 const responses=[
  quote(midnight-minute,2300,midnight+5*minute),
  quote(midnight+5*minute,2501,midnight+10*minute),
  quote(midnight+10*minute,2502,midnight+15*minute),
  quote(midnight+15*minute,2502.01)
 ];
 const tick=monitor(f,()=>now,async url=>{urls.push(url);return responses.shift();});
 assert.equal((await tick()).fx,null);
 assert.equal(last(f).version,1);
 now+=4*minute;
 assert.equal((await tick()).fx,null);
 assert.equal(urls.length,1);
 now+=minute;
 assert.equal((await tick()).changed,1);
 assert.deepEqual({...last(f)},{version:2,standard_price:125100,minimum_price:112500});
 now+=5*minute;
 assert.equal((await tick()).changed,1);
 assert.deepEqual({...last(f)},{version:3,standard_price:125100,minimum_price:112600});
 now+=5*minute;
 assert.equal((await tick()).changed,0);
 assert.equal((await tick()).reused,true);
 assert.equal(last(f).version,3);
 assert.equal(last(f,'BAG-B').version,1);
 assert.equal((await wholesaleFxDay(f.db,'2026-12-19')).rate,'2502.01');
 assert.equal(count(f,'wholesale_fx_rates'),4);
 assert.equal(count(f,'audit_logs'),3);
 assert.deepEqual(urls,Array(4).fill('https://v6.exchangerate-api.com/v6/'+apiKey+'/latest/CNY'));
});

test('并发轮询和看板只请求一次，专用接口手动刷新间隔一分钟，同一时间戳不覆盖',async t=>{
 const f=await setup(t);
 let calls=0,now=midnight;
 const fetcher=async()=>{calls++;await new Promise(resolve=>setImmediate(resolve));return quote(now,2500);};
 const tick=monitor(f,()=>now,fetcher);
 const [first,reentrant,dashboard]=await Promise.all([tick(),tick(),loadSalesFx(f.db,{now,apiKey,fetcher})]);
 assert.equal(first.changed,1);
 assert.equal(reentrant,undefined);
 assert.equal(dashboard.rates.IDR,2500);
 assert.equal(calls,1);
 const refresh=()=>syncWholesaleFx(f.db,{now,apiKey,refresh:true,fetcher:async()=>{
  calls++;return calls===2?quote(midnight,2600):quote(now,2700);
 }});
 now+=minute-1;
 assert.equal((await refresh()).reused,true);
 assert.equal(calls,1);
 now++;
 assert.equal((await refresh()).fx.rate,'2500');
 assert.equal(calls,2);
 now+=minute;
 assert.equal((await refresh()).changed,1);
 assert.equal(last(f).standard_price,135000);
 assert.equal(calls,3);
 assert.equal(count(f,'audit_logs'),2);
});

test('人工刷新在定时任务提交前完成时，两个任务合计只新增一次报价和审计',async t=>{
 const f=await setup(t);
 let calls=0,winner;
 const fetcher=async()=>{calls++;return quote(midnight,2500);};
 const batch=f.db.batch;
 f.db.batch=async statements=>{
  // Interleave the manual transaction after the monitor read but before its commit.
  f.db.batch=batch;
  winner=await syncWholesaleFx(f.db,{now:midnight,apiKey,fetcher,refresh:true,actor:f.users.finance});
  return batch(statements);
 };
 const loser=await monitor(f,()=>midnight,fetcher)();
 assert.equal(winner.changed,1);
 assert.equal(loser.reused,true);
 assert.equal(loser.changed,0);
 assert.equal(calls,1);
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

test('过期、未来、无效或缺失的汇率不能改写旧价或冒充当日报价',async t=>{
 for(const [reason,fetcher] of [
  ['expired',async()=>quote(midnight-8*day,2500)],
  ['overdue',async()=>quote(midnight,2500,midnight+minute)],
  ['future',async()=>quote(midnight+minute,2500)],
  ['missing',async()=>quote(midnight,undefined)],
  ['zero',async()=>quote(midnight,0)],
  ['inverse',async()=>quote(midnight,.0004)],
  ['unavailable',async()=>new Response('',{status:503})]
 ]){
  const f=await setup(t);
  const before=last(f);
  assert.deepEqual(await monitor(f,()=>reason==='overdue'?midnight+minute:midnight,fetcher)(),{fx:null,changed:0},reason);
  assert.deepEqual(last(f),before,reason);
  assert.equal(count(f,'wholesale_fx_rates'),1,reason);
  assert.equal(count(f,'audit_logs'),0,reason);
 }
});

test('刷新返回倒退时间戳时不覆盖已发布价格，故障退避后自动恢复',async t=>{
 const f=await setup(t);
 let calls=0,now=midnight+minute;
 const tick=monitor(f,()=>now,async()=>{
  calls++;
  if(calls===1)return quote(now,2500,now+minute);
  if(calls===2)return quote(midnight,2400);
  return quote(now,2600);
 });
 await tick();
 const before=last(f);
 now+=minute;
 assert.equal((await tick()).fx,null);
 now+=59*minute;
 await tick();
 assert.equal(calls,2);
 assert.deepEqual(last(f),before);
 now+=minute;
 assert.equal((await tick()).changed,1);
 assert.equal(last(f).standard_price,130000);
 assert.equal(count(f,'sales_fx_snapshots'),2);
});

test('百位取整变为零的商品保留旧报价，记录例外，其余商品仍正常更新',async t=>{
 const f=await setup(t);
 await bindQuoteBase(f.db,'test-price-BAG-B',iso(midnight-day),'0.03','0.03').run();
 const before=last(f,'BAG-B');
 const result=await monitor(f,()=>midnight,async()=>quote(midnight,1600))();
 assert.deepEqual(result.skipped,['BAG-B']);
 assert.equal(result.changed,1);
 assert.equal(last(f).standard_price,80000);
 assert.deepEqual(last(f,'BAG-B'),before);
 const log=f.sqlite.prepare("SELECT detail_json FROM audit_logs WHERE action='wholesale.fx.daily'").get();
 assert.deepEqual(JSON.parse(log.detail_json).skipped,['BAG-B']);
});

test('维护期间及拉取过程中加锁均保留原价格，不写入快照或调价记录',async t=>{
 for(const beforeFetch of [true,false]){
  const f=await setup(t);
  let errors=0,calls=0;
  if(beforeFetch)lock(f);
  const tick=monitor(f,()=>midnight,async()=>{calls++;lock(f);return quote(midnight,2500);},()=>errors++);
  await tick();
  assert.equal(calls,beforeFetch?0:1);
  assert.equal(errors,beforeFetch?1:0);
  assert.equal(last(f).version,1);
  assert.equal(count(f,'sales_fx_snapshots'),0);
  assert.equal(count(f,'wholesale_fx_rates'),1);
  assert.equal(count(f,'audit_logs'),0);
 }
});
