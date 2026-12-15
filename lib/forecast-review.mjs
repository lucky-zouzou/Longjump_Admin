import {localDay} from './promotion-model.mjs';
import {datedDemand} from './supply-diagnostics.mjs';

const calendar=month=>{
  const [year,monthNumber]=month.split('-').map(Number);
  return {days:new Date(Date.UTC(year,monthNumber,0)).getUTCDate(),
    prior:new Date(Date.parse(month+'-01')-86400000).toISOString().slice(0,10)};
};

function monthlySales(month,base,policy,wholesale){
  const {days,prior}=calendar(month);
  return datedDemand(base,policy||{},days,prior,wholesale).reduce((sum,d)=>sum+d.demand,0);
}

// The daily monitor uses sales through yesterday. A first-of-month observation
// can therefore provide a clean benchmark even when operations submit later.
export async function openingForecasts(db,month,site,channel){
  const asOf=month+'-01';
  const result=await db.prepare(`SELECT sku,first_json,latest_json FROM forecast_daily_observations
    WHERE site=? AND channel=? AND business_date=?`).bind(site,channel,asOf).all();
  if(result.success===false)throw Error('读取月初预测失败');
  const benchmarks=new Map();
  for(const row of result.results){
    for(const json of [row.first_json,row.latest_json]){
      const basis=JSON.parse(json);
      if(!basis.forecastReady||!Number.isFinite(basis.onlineBaseDaily))continue;
      benchmarks.set(row.sku,{asOf,version:basis.version,
        sales:monthlySales(month,basis.onlineBaseDaily,basis.policy,basis.wholesaleDaily)});
      break;
    }
  }
  return benchmarks;
}

// Plan revisions can change the operational recommendation, but not the benchmark.
export function forecastSnapshot(db,id,month,row,qty,timestamp,opening=null){
  const sales=row.forecastReady&&Number.isFinite(row.onlineBaseDaily)
    ?monthlySales(month,row.onlineBaseDaily,row.policy,row.wholesaleDemand?.daily):null;
  const reviewBaseline=opening??{asOf:row.asOf||localDay(timestamp,row.site),version:row.forecastVersion,sales};
  return db.prepare(`INSERT INTO forecast_snapshots
    (id,month,sku,site,channel,system_qty,forecast_sales,operator_qty,model_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(month,sku,site,channel) DO UPDATE SET system_qty=excluded.system_qty,
      forecast_sales=excluded.forecast_sales,operator_qty=excluded.operator_qty,created_at=excluded.created_at,
      model_json=CASE
        WHEN NOT json_valid(forecast_snapshots.model_json) THEN excluded.model_json
        WHEN json_extract(forecast_snapshots.model_json,'$.reviewBaseline.sales') IS NOT NULL
        THEN json_set(excluded.model_json,'$.reviewBaseline',json_extract(forecast_snapshots.model_json,'$.reviewBaseline'))
        ELSE excluded.model_json END`)
    .bind(id,month,row.sku,row.site,row.channel,row.suggestedProduction??0,sales??0,qty,
      JSON.stringify({...row,reviewBaseline}),timestamp);
}

// Aggregate each scope exactly once, and keep partial observations visible without scoring them.
export async function readForecastHistory(db,actor,now=new Date()){
  const scoped=actor.role==='运营';
  const result=await db.prepare(`WITH snapshots AS (
    SELECT id,month,site,channel,sku,system_qty,operator_qty,approved_qty,approval_id,created_at,
      forecast_sales,CASE WHEN json_valid(model_json) THEN model_json ELSE '{}' END model
    FROM forecast_snapshots ${scoped?'WHERE site=? AND channel=?':''}
  ), scopes AS (SELECT DISTINCT month,site,channel FROM snapshots),
  per_day AS (
    SELECT p.month,p.site,p.channel,r.business_date,r.sku,SUM(r.qty) qty,
      COUNT(DISTINCT CASE WHEN r.qty>0 THEN r.import_id END) imports
    FROM scopes p JOIN sales_records r ON r.site=p.site AND r.channel=p.channel
      AND r.business_date BETWEEN p.month||'-01' AND p.month||'-31'
    WHERE r.reversed_at IS NULL GROUP BY p.month,p.site,p.channel,r.business_date,r.sku
  ), sales AS (
    SELECT month,site,channel,sku,SUM(qty) qty FROM per_day GROUP BY month,site,channel,sku
  ), overlaps AS (
    SELECT DISTINCT month,site,channel,business_date FROM per_day WHERE imports>1
  ), coverage AS (
    SELECT p.month,p.site,p.channel,COUNT(DISTINCT i.business_date) complete_days
    FROM scopes p JOIN sales_complete_imports i ON i.site=p.site AND i.channel=p.channel
      AND i.business_date BETWEEN p.month||'-01' AND date(p.month||'-01','+1 month','-1 day')
    LEFT JOIN overlaps o ON o.month=p.month AND o.site=p.site AND o.channel=p.channel AND o.business_date=i.business_date
    WHERE o.business_date IS NULL GROUP BY p.month,p.site,p.channel
  ), corrections AS (
    SELECT p.month,p.site,p.channel,c.sku,SUM(c.return_qty) qty FROM scopes p
    JOIN sales_demand_corrections c ON c.site=p.site AND c.channel=p.channel
      AND c.business_date BETWEEN p.month||'-01' AND p.month||'-31'
    GROUP BY p.month,p.site,p.channel,c.sku
  ), id_months AS (SELECT DISTINCT month FROM scopes WHERE site='印尼'),
  wholesale_lines AS (
    SELECT p.month,i.sku,a.value->>'channel' channel,a.value->>'qty' qty
    FROM id_months p JOIN wholesale_shipments sh ON sh.business_date BETWEEN p.month||'-01' AND p.month||'-31'
    JOIN wholesale_shipment_items si ON si.shipment_id=sh.id JOIN wholesale_order_items i ON i.id=si.order_item_id
    JOIN json_each(si.allocations_json) a
    UNION ALL
    SELECT p.month,i.sku,a.value->>'channel',-(a.value->>'qty')
    FROM id_months p JOIN wholesale_returns r ON r.business_date BETWEEN p.month||'-01' AND p.month||'-31'
    JOIN wholesale_order_items i ON i.id=r.order_item_id JOIN json_each(r.allocations_json) a
  ), wholesale AS (SELECT month,sku,channel,SUM(qty) qty FROM wholesale_lines GROUP BY month,sku,channel)
  SELECT f.id,f.month,f.site,f.channel,f.sku,f.operator_qty,f.approved_qty,f.approval_id,f.created_at,
    CASE WHEN json_type(f.model,'$.suggestedProduction')='null' THEN NULL ELSE f.system_qty END system_qty,
    CASE WHEN json_type(f.model,'$.reviewBaseline')='object' THEN json_extract(f.model,'$.reviewBaseline.sales')
      WHEN json_extract(f.model,'$.forecastReady')=0 THEN NULL ELSE f.forecast_sales END forecast_sales,
    json_extract(f.model,'$.reviewBaseline.asOf') baseline_date,
    json_extract(f.model,'$.reviewBaseline.version') baseline_version,
    COALESCE(d.complete_days,0) complete_days,s.qty online_qty,c.qty return_qty,w.qty wholesale_qty
  FROM snapshots f LEFT JOIN sales s USING(month,site,channel,sku)
    LEFT JOIN corrections c USING(month,site,channel,sku)
    LEFT JOIN coverage d USING(month,site,channel)
    LEFT JOIN wholesale w ON f.site='印尼' AND w.month=f.month AND w.channel=f.channel AND w.sku=f.sku
  ORDER BY f.month DESC,f.site,f.channel,f.sku`).bind(...(scoped?[actor.site,actor.channel]:[])).all();
  if(result.success===false)throw Error('读取预测复盘失败');
  return result.results.map(r=>{
    const expectedDays=calendar(r.month).days,full=r.complete_days===expectedDays;
    const observed=full||r.online_qty!=null||r.wholesale_qty!=null||r.return_qty>0;
    const actual=observed?(r.online_qty??0)-(r.return_qty??0)+(r.wholesale_qty??0):null;
    const reason=localDay(now,r.site).slice(0,7)<=r.month?'本月尚未结束':
      !full?'日报未齐或待核对':actual<0?'净退货':r.forecast_sales==null?'缺少有效预测':
      !r.baseline_date?'历史预测未锁定':r.baseline_date>r.month+'-01'?'月中留档':'';
    return {...r,expectedDays,actual_sales:actual,reviewEligible:!reason,reviewReason:reason};
  });
}
