// Local, deterministic sensitivity checks. No ERP access or operational writes.
// Each origin sees only the preceding 56 days and the published campaign calendar.
import {forecastPlan,forecastPerformance} from '../lib/forecast-model.mjs';
import {datedDemand} from '../lib/supply-diagnostics.mjs';

const day=i=>new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);
const range=(n,start=0)=>Array.from({length:n},(_,i)=>i+start);
const sum=values=>values.reduce((a,b)=>a+b,0);
const avg=values=>sum(values)/Math.max(1,values.length);
const weighted=values=>.5*avg(values.slice(-7))+.3*avg(values.slice(-21))+.2*avg(values.slice(-56));
const campaign={campaign_start:day(88),campaign_end:day(94),campaign_factor:2};
const samples=[
  {name:'新品爬坡',online:i=>i<49?0:Math.min(8,1+Math.floor((i-49)/7))},
  {name:'稳定零售',online:i=>[5,6,3,6,7,8,7][i%7]},
  {name:'已知促销',online:i=>i>=88&&i<=94?10:5,policy:campaign},
  {name:'零售加一次批发',online:()=>2,offline:i=>i===55?100:0},
  {name:'零售加双周批发',online:()=>2,offline:i=>i%14===13?28:0},
  {name:'仅一笔批发',online:()=>0,offline:i=>i===55?100:0},
];
const percent=n=>n==null?null:Math.round(n*1000)/10;
const results=[];
for(const {name,online,offline=()=>0,policy={}} of samples){
  const total=i=>online(i)+offline(i);
  const windows=range(12).map(week=>{
    const origin=56+7*week,history=range(56,origin-56),dates=history.map(day);
    const orders=history.flatMap((i,index)=>offline(i)?[{day:index,qty:offline(i)}]:[]);
    const coverage=history.map((_,i)=>i>=orders[0]?.day);
    const row=forecastPlan({dailySales:history.map(online),dailyCoverage:history.map(()=>true),
      offlineDailySales:history.map(offline),offlineCoverage:coverage,wholesaleOrders:orders,
      currentQty:0,arrivalLots:[]},policy,[],dates,day(origin));
    const first=range(origin).find(i=>offline(i)>0);
    const legacy=weighted(history.map(online))+weighted(history.filter(i=>i>=first).map(offline));
    return {actual:range(63,origin+1).map(total),
      predictions:{v3:datedDemand(legacy,policy,63,day(origin)).map(r=>r.demand),
        mean28:Array(63).fill(avg(history.slice(-28).map(total))),
        v4:row.forecastReady?row.demandSchedule.map(r=>r.demand):null}};
  });
  for(const horizon of [7,28,63])for(const method of ['v3','mean28','v4']){
    let shortDays=0,surplus=0;
    const rows=windows.flatMap(({actual,predictions})=>{
      if(!predictions[method])return [];
      const forecast=sum(predictions[method].slice(0,horizon));
      // Compare equal starting conditions, no additional receipts or safety stock.
      let stock=Math.ceil(forecast-1e-8);
      for(const demand of actual.slice(0,horizon)){
        if(demand>stock)shortDays++;
        stock=Math.max(0,stock-demand);
      }
      surplus+=stock;
      return [{forecast_sales:forecast,actual_sales:sum(actual.slice(0,horizon))}];
    });
    const score=forecastPerformance(rows);
    results.push({name,horizon,method,scored:score.scored,abstained:windows.length-score.scored,
      wapePct:percent(score.wape),biasPct:percent(score.bias),shortDays,surplus});
  }
}
console.log(JSON.stringify(results,null,2));
