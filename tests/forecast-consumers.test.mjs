import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {actionCandidates,actionFinanceDay} from '../lib/business-action-data.mjs';
import {refreshBusinessActions} from '../lib/business-actions.mjs';
import {actionWindow} from '../lib/business-action-model.mjs';
import {loadForecast} from '../lib/forecast.ts';
import {forecastPlan} from '../lib/forecast-model.mjs';
import {rankProductionOrders} from '../lib/production-priority.mjs';
import {datedDemand} from '../lib/supply-diagnostics.mjs';
import {projectInventory} from '../lib/inventory-projection.mjs';

const asOf='2026-12-15',scope={site:'印尼',channel:'TikTok',sku:'BAG-A'};
test('经营行动与备货共用千易有效份额和完整日报，旧余额不触发积压也不消除风险',async t=>{
 const now=new Date(asOf+'T04:00:00Z'),stamp=now.toISOString();
 t.mock.timers.enable({apis:['Date'],now});
 const {db,sqlite:s,users:{admin}}=fixture();t.after(()=>s.close());
 const w=actionWindow(scope.site,now);
 for(const date of w.days)s.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) VALUES(?,?,?,'印尼','TikTok',0,0,?,?,'zero')").run(date,date,date,admin.id,stamp);
 s.prepare("INSERT INTO promotion_availability(site,channel,sku,listed_since,available_since,verified_through,reference,note,actor_id,updated_at) VALUES('印尼','TikTok','BAG-A',?,?,?,'test','test',?,?)").run(w.previousStart,w.previousStart,w.cutoff,admin.id,stamp);
 s.exec("UPDATE inventory_balances SET reserved_qty=3 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'; UPDATE qianyi_settings SET stock_source='qianyi' WHERE id=1");
 s.prepare("INSERT INTO qianyi_physical_stock(site,sku,total,available,allocated,unavailable,last_seen_at,last_seen_run,checked_at,checked_run,state) VALUES ('印尼','BAG-A',20,20,0,0,?,'a',?,'b','missing')").run(stamp,stamp);
 s.prepare("INSERT INTO qianyi_quota_state(site,sku,channel,allocated_qty,pending_outbound_qty,issue,source_run,updated_at) VALUES ('印尼','BAG-A','TikTok',10,0,'','a',?)").run(stamp);
 const matches=r=>r.site===scope.site&&r.channel===scope.channel&&r.sku===scope.sku;
 const plan=async()=>(await loadForecast(db,admin,w.today)).suggestions.find(matches);
 const actions=async()=>Object.fromEntries((await actionCandidates(db,admin,now)).filter(matches).map(r=>[r.kind,r]));
 const stored=()=>s.prepare("SELECT status,json_extract(snapshot_json,'$.condition') AS condition FROM business_actions WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A' AND kind='weakening'").get();
 const missing=await actions();
 assert.equal((await plan()).qty,null);
 assert.equal(missing.weakening.available,null);assert.equal(missing.weakening.condition,'verify');
 assert.equal(missing.stockout.condition,'verify');
 await refreshBusinessActions(db,admin,now);assert.equal(stored(),undefined);
 s.exec("UPDATE qianyi_physical_stock SET state='current',checked_run='a'");
 const current=await actions();
 assert.equal(current.weakening.available,7);assert.equal(current.weakening.available,(await plan()).qty);
 assert.equal(current.weakening.condition,'active');
 await refreshBusinessActions(db,admin,now);assert.equal(stored().condition,'active');
 s.exec("UPDATE qianyi_quota_state SET source_run='old'");
 await refreshBusinessActions(db,admin,now);
 assert.equal(stored().condition,'verify');assert.equal(stored().status,'open');
 s.exec("UPDATE qianyi_quota_state SET source_run='a'; UPDATE qianyi_physical_stock SET last_seen_at='2026-12-13T00:00:00Z'");
 const expired=await actions();
 assert.equal(expired.weakening.available,null);assert.equal(expired.stockout.condition,'verify');
 s.prepare("UPDATE qianyi_physical_stock SET last_seen_at=?").run(stamp);
 s.prepare("INSERT INTO qianyi_sales_batches(business_date,site,channel,import_id,fingerprint,status,updated_at) VALUES(?,'印尼','TikTok',?,'test','review',?)").run(w.cutoff,w.cutoff,stamp);
 const review=await actions();
 assert.equal((await plan()).completeDays,6);assert.equal(review.weakening.coverage,6);
 assert.equal(review.weakening.condition,'verify');assert.equal(review.stockout.condition,'verify');
 assert.equal((await actionFinanceDay(db,scope,w.cutoff)).status,'sales_pending');
});

function priority(row,promised='2026-12-19'){
 const order={id:'current',status:'in_production',promised_completion_date:promised,
  items:[{sku:scope.sku,visiblePlanned:2,visibleProduced:0,allocations:[{...scope,qty:2}]}]};
 return rankProductionOrders([order],[row],'供应链')[0].priority;
}
function forecast(qty,lots=[],policy={}){
 return {...scope,qty,...forecastPlan({currentQty:qty,dailySales:Array(56).fill(1),dailyCoverage:Array(56).fill(true),
  productionLeadDays:3,seaLeadDays:1,reviewCycleDays:7,arrivalLots:[],productionArrivalLots:lots,
  productionInProgress:lots.reduce((sum,r)=>sum+r.qty,0)},policy,[],[],asOf)};
}
test('排产延长测算周期沿用既有曲线，原周期及延长期各批到货只计一次',()=>{
 const early=forecast(4,[{orderId:'previous',days:4,qty:100}]);
 assert.equal(early.projection.firstShortageDate,null);
 assert.equal(priority(early).level,'normal');
 const own=forecast(11,[{orderId:'current',days:12,qty:2}]);
 const result=priority(own,'2026-12-26');
 assert.equal(result.lead,12);assert.equal(result.shortage,'2026-12-29');assert.equal(result.slack,2);
 const short=forecast(4,[{orderId:'previous',days:4,qty:7}]);
 assert.equal(priority(short).shortage,'2026-12-27');
 const gap=forecast(0,[{orderId:'current',days:12,qty:100}]);
 assert.equal(priority(gap,'2026-12-26').shortage,'2026-12-16');
});

test('排产延长期按活动日期计算，常规批发不跟随线上促销，季节系数只应用一次',()=>{
 const policy={season_factor:2,campaign_start:'2026-12-27',campaign_end:'2026-12-27',campaign_factor:3};
 for(const qty of [39,40]){
  const row=forecast(qty,[],policy);
  const schedule=datedDemand(1,policy,11,asOf,1);
  const projection=projectInventory({asOf,currentQty:qty,horizonDays:11,demandByDate:Object.fromEntries(schedule.map(r=>[r.date,r.demand]))});
  const result=priority({...row,demandSchedule:schedule,projection,forecastDaily:3});
  // 11 days at 3 units, then one day at 2 × 3 online plus one offline.
  assert.equal(result.shortage,qty===39?'2026-12-27':null);
 }
});
