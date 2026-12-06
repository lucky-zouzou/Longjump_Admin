import {forecastDates} from './forecast-calendar.mjs';
// A lot contributes only on its own expected available date. Unknown and overdue
// arrivals remain unresolved rather than being silently credited today.
export function projectInventory({currentQty,dailyDemand,demandByDate,arrivals=[],horizonDays,asOf}){
  const days=Math.min(730,Math.max(1,Math.ceil(horizonDays))),byDay=new Map();
  let unknownQty=0;
  for(const lot of arrivals){const day=lot.days,qty=Math.max(0,Number(lot.qty)||0);
    if(day==null||!Number.isFinite(day)||day<0){unknownQty+=qty;continue;}
    byDay.set(Math.ceil(day),(byDay.get(Math.ceil(day))||0)+qty);
  }
  const nextDay=[...byDay.keys()].sort((a,b)=>a-b)[0]??null;
  let balance=Number(currentQty)||0,firstShortageDay=balance<0?0:null,minBalance=balance,atNext=null;
  const curve=[],dates=forecastDates(asOf,days+1);
  for(let day=0;day<=days;day++){
    // Lost retail demand is not a backorder. Arrivals are usable at the start
    // of their dated day; yesterday's lost sales must not consume today's lot.
    const openingQty=Math.max(0,balance),arrivalQty=byDay.get(day)||0;
    const date=dates[day];
    const demand=day?Math.max(0,Number(demandByDate?.[date]??dailyDemand)||0):0;
    balance=openingQty+arrivalQty-demand;
    const unmetDemand=Math.max(0,-balance);
    if(firstShortageDay===null&&balance<-.000001)firstShortageDay=day;
    minBalance=Math.min(minBalance,balance);
    if(day===nextDay)atNext=Math.floor(balance+.000001);
    curve.push({date,qty:Math.floor(balance+.000001),openingQty,arrivalQty,demand,unmetDemand,closingQty:Math.max(0,balance)});
  }
  return {curve,firstShortageDay,firstShortageDate:firstShortageDay===null?null:curve[firstShortageDay].date,maxShortage:Math.ceil(Math.max(0,-minBalance)),unmetDemand:Math.ceil(curve.reduce((s,r)=>s+r.unmetDemand,0)),projectedAtNextArrival:atNext,unknownArrivalQty:unknownQty};
}
