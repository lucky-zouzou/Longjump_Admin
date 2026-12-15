import test from 'node:test';
import assert from 'node:assert/strict';
import {forecastPlan,forecastPerformance} from '../lib/forecast-model.mjs';
import {forecastSnapshot,openingForecasts,readForecastHistory} from '../lib/forecast-review.mjs';
import {recordForecastObservations} from '../lib/forecast-observations.mjs';
import {loadForecast} from '../lib/forecast.ts';
import {fixture} from './fixtures.mjs';

const base={dailySales:Array(56).fill(0),dailyCoverage:Array(56).fill(true),currentQty:0,arrivalLots:[]};
const online={...base,dailySales:Array(56).fill(2)};
const plan=(extra,policy={})=>forecastPlan({...base,...extra},policy,[],[],'2026-02-01');

test('批发首单不论观察跨度，都不能放大生产、安全库存或断货提醒',()=>{
  for(const days of [1,3,7,14,28,56]){
    const result=plan({offlineDailySales:[100],offlineCoverage:Array(days).fill(true)});
    assert.equal(result.wholesaleDemand.netQty,100);
    assert.equal(result.estimatedForecastDaily,0);
    for(const key of ['suggestedProduction','suggestedReplenishment','projection','forecastSales','safetyStock'])assert.equal(result[key],null);
    assert.deepEqual(result.actions.map(a=>a.kind),['reviewWholesale']);
  }
});

test('线上正常经营时，批发首单和仓外 A 退 B 转卖均不放大线上备货',()=>{
  const reference=plan(online);
  for(const daily of [[100],[100,-100,100],[-300]]){
    const row=plan({...online,offlineDailySales:daily,offlineCoverage:daily.map(()=>true)});
    for(const key of ['forecastDaily','targetQty','safetyStock','suggestedProduction'])assert.equal(row[key],reference[key]);
    assert.equal(row.wholesaleDemand.netQty,daily.reduce((a,b)=>a+b,0));
  }
  const arrived=plan({...online,productionInProgress:1000,productionArrivalLots:[{qty:1000,days:0}]});
  assert.equal(arrived.projection.firstShortageDate,null);
  assert.equal(arrived.alertLabel,'供应健康');
});

test('同单拆发、短间隔或近期未复购单列，复购限幅平摊，活动仅放大线上部分',()=>{
  const extra={offlineDailySales:[14,0,0,0,0,0,0,140],offlineCoverage:Array(8).fill(true)};
  const split=plan({...extra,wholesaleOrders:[{day:48,qty:154}]});
  assert.equal(split.forecastDaily,null);
  assert.equal(plan({...extra,offlineDailySales:[14,0,0,0,0,0,140]}).wholesaleDemand.status,'observe');
  const dormant=plan({offlineDailySales:[14,0,0,0,0,0,0,14,...Array(28).fill(0)],offlineCoverage:Array(36).fill(true)});
  assert.equal(dormant.forecastDaily,null);
  const recurring=plan({...online,...extra},{campaign_start:'2026-02-02',campaign_end:'2026-02-02',campaign_factor:3});
  assert.equal(recurring.wholesaleDemand.cappedQty,84);
  assert.equal(recurring.wholesaleDemand.daily,2.5);
  assert.equal(recurring.demandSchedule[0].demand,8.5);
  assert.equal(recurring.demandSchedule[1].demand,4.5);
  for(const offset of [0,7,13]){
    const orders=Array.from({length:4},(_,i)=>({day:offset+i*14,qty:28}));
    const row=plan({wholesaleOrders:orders,offlineDailySales:Array.from({length:56},(_,day)=>orders.find(o=>o.day===day)?.qty??0),
       offlineCoverage:Array(56-offset).fill(true)});
    assert.equal(row.wholesaleDemand.exposure,56);
    assert.equal(row.forecastDaily,2);
  }
  assert.equal(plan({...extra,dailyCoverage:[true]}).suggestedProduction,null);
  assert.equal(plan({...extra,inventoryKnown:false}).suggestedProduction,null);
});

test('真实批发流程按独立订单和渠道识别复购，退回后撤销信号，月度净销量不重复',async t=>{
  const f=fixture(),{db,sqlite:s,users:{admin,supply}}=f;
  t.after(()=>s.close());
  f.stock('BAG-A',100,100);
  const read=async()=> (await loadForecast(db,admin,'2026-08-22')).suggestions.filter(r=>r.site==='印尼'&&r.sku==='BAG-A');
  const a=await f.create({qty:20});
  await f.approve(a);
  const reserved=await read();
  assert.equal(reserved.reduce((n,r)=>n+r.qty,0),180);
  assert.ok(reserved.every(r=>!r.wholesaleDemand));
  await f.ship(a,10,'2026-08-01');
  await f.ship(a,10,'2026-08-12',{trackingNo:'TEST-A2'});
  const split=await read();
  assert.equal(split.reduce((n,r)=>n+r.qty,0),180);
  assert.ok(split.every(r=>r.wholesaleDemand.orders===1&&r.wholesaleDemand.status==='observe'));
  const b=await f.create({qty:10});
  await f.approve(b);
  await f.ship(b,10,'2026-08-20',{trackingNo:'TEST-B'});
  assert.ok((await read()).every(r=>r.wholesaleDemand.status==='recurring'));
  const itemId=s.prepare('SELECT id FROM wholesale_order_items WHERE order_id=?').get(b).id;
  await f.change(supply,b,'orderReturn',{itemId,qty:10,businessDate:'2026-08-21',reason:'客户退回全部商品',proofRef:'FORECAST-RT-001',receivedConfirmed:true,resellable:false});
  const returned=await read();
  assert.ok(returned.every(r=>r.wholesaleDemand.orders===1&&r.wholesaleDemand.status==='observe'));
  for(const row of returned)await forecastSnapshot(db,row.channel,'2026-08',row,0,'2026-08-22').run();
  const rows=await readForecastHistory(db,admin,new Date('2026-09-01'));
  assert.equal(rows.reduce((sum,r)=>sum+r.actual_sales,0),20);
  assert.ok(rows.every(r=>!r.reviewEligible));
});

test('复盘只评价完整月，保留月初预测及活动日期，重提仅改最新方案',async t=>{
  const {db,sqlite:s,users:{admin}}=fixture();
  t.after(()=>s.close());
  const month='2026-02',scope={site:'印尼',channel:'TikTok',sku:'BAG-A'};
  const snapshot=async(row,qty)=>forecastSnapshot(db,crypto.randomUUID(),month,{...scope,...row},qty,'2026-02-01').run();
  await snapshot(plan(online,{campaign_start:'2026-02-01',campaign_end:'2026-02-03',campaign_factor:2}),5);
  await snapshot({...plan({...online,dailySales:Array(56).fill(10)}),asOf:'2026-02-08'},11);
  const read=async(now='2026-03-01')=>(await readForecastHistory(db,admin,new Date(now)))[0];
  const empty=await read();
  assert.equal(empty.operator_qty,11);
  assert.equal(empty.forecast_sales,62);
  assert.equal(empty.actual_sales,null);
  assert.equal(empty.reviewEligible,false);
  assert.equal('model_json' in empty,false);
  const put=s.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) VALUES(?,?,?,'印尼','TikTok',0,0,?,?,'zero')");
  for(let i=1;i<=28;i++){const d=month+'-'+String(i).padStart(2,'0');put.run(d,d,d,admin.id,d);}
  assert.equal((await read('2026-02-28T16:59:59Z')).reviewEligible,false);
  const complete=await read('2026-02-28T17:00:00Z');
  assert.equal(complete.reviewEligible,true);
  assert.equal(complete.actual_sales,0);
  assert.equal(forecastPerformance([complete]).absoluteError,62);
  s.prepare("UPDATE sales_imports SET reversed_at='2026-03-02' WHERE business_date='2026-02-02'").run();
  assert.equal((await read()).reviewEligible,false);
});

test('月中提交可用月初定时观察，优先保留首个有效值，不混用其他国家或平台',async t=>{
  const {db,sqlite:s,users:{admin}}=fixture();
  t.after(()=>s.close());
  const scope={site:'印尼',channel:'TikTok',sku:'BAG-A'},month='2026-02';
  const row={...scope,...plan(online)};
  const changed={...scope,...plan({...online,dailySales:Array(56).fill(10)})};
  await recordForecastObservations(db,[row],'2026-02-01T02:00:00Z');
  await recordForecastObservations(db,[changed],'2026-02-01T08:00:00Z');
  const opening=await openingForecasts(db,month,scope.site,scope.channel);
  assert.equal((await openingForecasts(db,month,scope.site,'Shopee')).size,0);
  assert.equal((await openingForecasts(db,month,'马来西亚',scope.channel)).size,0);
  await forecastSnapshot(db,'mid',month,{...changed,asOf:'2026-02-10'},1,'2026-02-10',opening.get(scope.sku)).run();
  const [review]=await readForecastHistory(db,admin,new Date('2026-03-01'));
  assert.equal(review.forecast_sales,56);
  assert.equal(review.baseline_date,'2026-02-01');
});

test('缺失、净退货不评分，明确零销保留绝对误差，准确率不越界',()=>{
  const row=(forecast_sales,actual_sales)=>({forecast_sales,actual_sales});
  const invalid=[row(5,-3),row(50,null),row(null,3),row(1,''),row(Infinity,2),row('abc',5),{...row(5,4),reviewEligible:false}];
  assert.equal(forecastPerformance(invalid).accuracy,null);
  const good=forecastPerformance([...invalid,row(50,50)]);
  assert.equal(good.scored,1);
  assert.equal(good.accuracy,1);
  assert.equal(forecastPerformance([row(10,0)]).bias,null);
  assert.equal(forecastPerformance([row(10,1)]).accuracy,0);
});
