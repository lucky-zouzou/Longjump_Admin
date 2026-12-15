import {wholesaleDemand} from './wholesale-demand.mjs';
import {datedDemand,forecastVersion,supplyActions} from './supply-diagnostics.mjs';
import {projectInventory} from './inventory-projection.mjs';
import {calculateSupplyPlan,roundSupplyQuantity} from './rules.mjs';
export function forecastPlan(input,policy={},corrections=[],dates=[],asOf=new Date().toISOString().slice(0,10)){
 const source=Array(56).fill(0),covered=Array(56).fill(false);(input.dailySales||[]).slice(-56).forEach((n,i,a)=>source[56-a.length+i]=Math.max(0,Number(n)||0));(input.dailyCoverage||Array(56).fill(false)).slice(-56).forEach((v,i,a)=>covered[56-a.length+i]=Boolean(v));
 const offline=Array(56).fill(0),offlineCovered=Array(56).fill(false);(input.offlineDailySales||[]).slice(-56).forEach((n,i,a)=>offline[56-a.length+i]=Number(n)||0);(input.offlineCoverage||[]).slice(-56).forEach((v,i,a)=>offlineCovered[56-a.length+i]=Boolean(v));
 const completeDays=covered.slice(-7).filter(Boolean).length;
 const missingDates=covered.slice(-7).flatMap((v,i)=>v?[]:[dates[49+i]||`第${i+1}天`]);
 const reportsReady=completeDays===7;
 const inventoryKnown=input.inventoryKnown!==false&&input.currentQty!=null&&Number.isFinite(Number(input.currentQty));
 const copy=[...source],correctionMap=new Map(corrections.map(c=>[c.business_date,c]));let stockoutDays=0;
 for(let i=0;i<56;i++){const c=correctionMap.get(dates[i]);if(c){copy[i]=Math.max(0,copy[i]-Number(c.return_qty||0));if(c.stockout){covered[i]=false;stockoutDays++;}}}
 const baseline=copy.filter((n,i)=>covered[i]&&n>0).sort((a,b)=>a-b),median=baseline.length?baseline[Math.floor(baseline.length/2)]:0;
 let spikeDays=0;for(let i=0;i<56;i++){const c=correctionMap.get(dates[i]);if(c?.exclude_spike){covered[i]=false;spikeDays++;}else if(median>0&&copy[i]>median*Number(policy.outlier_multiple||4)){copy[i]=median*Number(policy.outlier_multiple||4);spikeDays++;}}
 const usableDays=covered.filter(Boolean).length;
 const recentUsableDays=covered.slice(-7).filter(Boolean).length;
 const avg=n=>{
  const values=copy.slice(-n).filter((_,i)=>covered[56-n+i]);
  return values.length?values.reduce((s,x)=>s+x,0)/values.length:0;
 };
 const avg7=avg(7),avg21=avg(21),avg56=avg(56),onlineBaseDaily=avg7*.5+avg21*.3+avg56*.2;
 const wholesale=wholesaleDemand(offline,offlineCovered,input.wholesaleOrders,policy.outlier_multiple);
 const observeOnly=wholesale?.status==='observe'&&onlineBaseDaily===0;
 const dataReady=reportsReady&&recentUsableDays===7&&!observeOnly;
 const readinessReasons=[...(!reportsReady?[`近7天仅${completeDays}天完整日报，缺报或部分日报：${missingDates.join("、")}`]:[]),...(recentUsableDays<7?[`近7天排除断货和异常后仅${recentUsableDays}个有效需求观察日，至少需要7天`]:[]),...(!inventoryKnown?["库存记录缺失，请先核实库存"]:Number(input.currentQty)<0?["可售库存为负，请先核对库存差异"]:[])];
 if(observeOnly)readinessReasons.push(wholesale.reason);
 const p=Number(policy.production_days??input.productionLeadDays??21),sea=Number(policy.transport_days??input.seaLeadDays??35),review=Number(policy.review_days??input.reviewCycleDays??7),horizon=p+sea+review;
 const lifecycle=policy.lifecycle||'normal';
 const demandSchedule=datedDemand(onlineBaseDaily,policy,horizon,asOf,wholesale?.daily);
 const eventDays=demandSchedule.filter(r=>r.campaign).length;
 const eventFactor=1+eventDays/horizon*(Number(policy.campaign_factor??1)-1);
 const factor=Number(policy.season_factor??1)*eventFactor*(lifecycle==='declining'?.6:lifecycle==='discontinued'?0:1);
 const velocity=demandSchedule.reduce((s,r)=>s+r.demand,0)/horizon;
 const demandByDate=Object.fromEntries(demandSchedule.map(r=>[r.date,r.demand]));
 const productionArrivals=[...(input.productionArrivalLots||[])];
 const uncoveredProduction=Math.max(0,Number(input.productionInProgress||0)-productionArrivals.reduce((s,r)=>s+Number(r.qty||0),0));
 if(uncoveredProduction)productionArrivals.push({qty:uncoveredProduction,days:null,basis:'待补工厂交付承诺'});
 const unknownProductionQty=productionArrivals.filter(r=>r.days==null||!Number.isFinite(r.days)||r.days<0).reduce((s,r)=>s+Number(r.qty||0),0);
 const demandFor=days=>datedDemand(onlineBaseDaily,policy,days,asOf,wholesale?.daily).reduce((s,r)=>s+r.demand,0);
 // Retain legacy fields for callers; future demand and arrivals are calculated by date below.
 const legacy=calculateSupplyPlan({...input,dailySales:copy.slice(-28),dailyCoverage:covered.slice(-28),productionLeadDays:p,seaLeadDays:sea,reviewCycleDays:review,serviceLevel:Number(policy.service_level??input.serviceLevel??.95),dataDays:covered.filter(Boolean).length});
 const variance=(values,coverage)=>{const observed=values.filter((_,i)=>coverage[i]);if(!observed.length)return 0;const mean=observed.reduce((a,b)=>a+b,0)/observed.length;return observed.reduce((sum,n)=>sum+(n-mean)**2,0)/observed.length;};
 // Batch shipment sizes are not daily volatility. Recurring wholesale is covered by safety days.
 const std=Math.sqrt(variance(copy,covered));
 const z=Number(policy.service_level??input.serviceLevel??.95)>=.99?2.33:Number(policy.service_level??input.serviceLevel??.95)>=.98?2.05:Number(policy.service_level??input.serviceLevel??.95)>=.95?1.65:1.28;
 // Dated supply outside the coverage horizon cannot offset this period's order.
 const lateSeaQty=(input.arrivalLots||[]).filter(l=>Number.isFinite(l.days)&&l.days>horizon).reduce((n,l)=>n+Math.max(0,Number(l.qty)||0),0);
 const lateProductionQty=productionArrivals.filter(l=>Number.isFinite(l.days)&&l.days>horizon).reduce((s,l)=>s+Math.max(0,Number(l.qty)||0),0);
 const planningPosition=legacy.inventoryPosition-lateSeaQty-lateProductionQty;
 const lateReplenishmentQty=(input.arrivalLots||[]).filter(l=>Number.isFinite(l.days)&&l.days>sea+review).reduce((n,l)=>n+Math.max(0,Number(l.qty)||0),0);
 const safety=Math.ceil(Math.max(z*std*Math.sqrt(horizon)*factor,velocity*Number(policy.safety_days||0))),target=Math.ceil(velocity*horizon+safety-1e-8),raw=Math.max(0,target-planningPosition);
 const moq=Number(policy.min_order_qty??input.minOrderQty??1),multiple=Number(policy.order_multiple??input.orderMultiple??1),unconstrained=roundSupplyQuantity(raw,moq,multiple);
 const caps=[['产能',policy.capacity_qty],['仓容',policy.warehouse_qty],['资金',policy.budget_amount==null?null:(Number(policy.unit_cost)>0?Math.floor(policy.budget_amount/policy.unit_cost):0)],['最大库存覆盖',velocity>0?Math.max(0,Math.floor(velocity*Number(policy.max_cover_days||120)-planningPosition)):0]].filter(([,v])=>v!=null);
 let qty=unconstrained;const limits=[];for(const [name,cap] of caps)if(qty>Number(cap)){qty=Math.max(0,Math.floor(Number(cap)/multiple)*multiple);limits.push(name)}if(qty>0&&qty<moq){qty=0;limits.push('上限不足MOQ')}if(lifecycle==='discontinued')qty=0;
 const projection=dataReady&&inventoryKnown&&Array.isArray(input.arrivalLots)?projectInventory({currentQty:input.currentQty,dailyDemand:velocity,demandByDate,arrivals:[...input.arrivalLots,...productionArrivals],horizonDays:Math.max(7,horizon),asOf}):null;
 const cover=(n)=>velocity>0?Math.round(Math.max(0,n)/velocity*10)/10:null;
 let alertLevel='healthy',alertLabel='供应健康',alertReason='库存与供应链覆盖充足';
 const stockDays=cover(input.currentQty),seaQty=Number(input.seaInTransit||0),eta=input.daysToNextSea,wait=seaQty?Math.max(0,eta??sea):sea,stale=input.daysSinceLastImport;
 if(!inventoryKnown){alertLevel='data';alertLabel='库存待核实';alertReason='缺少库存记录，不按零库存生成确定补货量'}
 else if(Number(input.currentQty)<0){alertLevel='critical';alertLabel='负库存';alertReason='账面库存已小于0，需核销差异并安排补货'}
 else if(observeOnly&&reportsReady&&recentUsableDays===7){alertLevel='watch';alertLabel='批发复购待核实';alertReason=wholesale.reason+'，暂不生成生产建议'}
 else if(!dataReady){alertLevel='data';alertLabel=reportsReady?'需求样本不足':'日报待核实';alertReason=readinessReasons.join('；')+'；不输出确定补货量'}
 else if(projection&&velocity>0&&projection.firstShortageDay!==null){alertLevel='critical';alertLabel='断货风险';alertReason=`按各批预计到仓日期计算，${projection.firstShortageDate}开始出现缺口，周期内最大缺口${projection.maxShortage}件`}
 else if(!projection&&velocity>0&&stockDays<wait){alertLevel='critical';alertLabel='断货风险';alertReason='当前库存不足以覆盖下一次到仓前的预计需求'}
 else if(seaQty>0&&eta!=null&&eta<0){alertLevel='eta';alertLabel='在途逾期';alertReason='预计到仓日已逾期，请更新ETA或确认收货'}
 else if(stale!=null&&stale>1){alertLevel='data';alertLabel='销量未更新';alertReason='销售数据未及时更新，请先补齐导入'}
 else if(covered.filter((v,i)=>v||offlineCovered[i]).length<7){alertLevel='data';alertLabel='数据不足';alertReason='有效销量记录不足7天，建议仅供人工复核'}
 else if(limits.length){alertLevel='warning';alertLabel='备货受约束';alertReason=`建议${unconstrained}件，受${limits.join('、')}约束后${qty}件`}
 else if(seaQty>0&&eta==null){alertLevel='eta';alertLabel='在途缺ETA';alertReason='在途未填写预计到仓日期'}
 else if(qty>0){alertLevel='warning';alertLabel='需启动生产';alertReason='库存和在途生产合计低于目标库存位'}
 const unknownSeaQty=(input.arrivalLots||[]).filter(l=>l.days==null||!Number.isFinite(l.days)||l.days<0).reduce((s,l)=>s+Math.max(0,Number(l.qty)||0),0);
 if(unknownSeaQty>0)readinessReasons.push(`${unknownSeaQty}件在途缺有效到仓日期`);
 const recommendationReady=dataReady&&inventoryKnown&&Number(input.currentQty)>=0&&!(unknownSeaQty>0);
 if(wholesale?.status==='observe'&&dataReady)alertReason+='。'+wholesale.reason+'，仅按线上需求测算';
 const result={...legacy,asOf,onlineBaseDaily,wholesaleDemand:wholesale,demandSchedule,productionArrivalLots:productionArrivals,unknownProductionQty,lateProductionQty,forecastReady:dataReady,reportsReady,inventoryKnown,usableDays,recentUsableDays,readinessReasons,recommendationReady,confidence:dataReady?legacy.confidence:'待核实',completeDays,missingDates,estimatedForecastDaily:velocity,horizonDays:horizon,leadDays:p+sea,lateSeaQty,planningPosition,arrivalLots:input.arrivalLots||[],dailySales:source.map((n,i)=>n+offline[i]),adjustedDailySales:copy.map((n,i)=>n+offline[i]),onlineDailySales:source,offlineDailySales:offline,projection,avg7,avg21,avg56,forecastDaily:dataReady?velocity:null,forecastSales:dataReady?demandFor(30):null,forecastVersion,safetyStock:dataReady?safety:null,targetQty:dataReady?target:null,rawSuggestedProduction:recommendationReady?raw:null,suggestedProduction:recommendationReady?qty:null,unconstrainedQty:recommendationReady?unconstrained:null,suggestedReplenishment:recommendationReady?roundSupplyQuantity(Math.max(0,Math.ceil(demandFor(sea+review)+safety-1e-8)-Number(input.currentQty||0)-Number(input.pendingShelf||0)-Number(input.seaInTransit||0)+lateReplenishmentQty),moq,multiple):null,stockCoverDays:dataReady&&inventoryKnown?cover(input.currentQty):null,landedCoverDays:dataReady&&inventoryKnown?cover(Number(input.currentQty||0)+Number(input.pendingShelf||0)+Number(input.seaInTransit||0)):null,pipelineCoverDays:dataReady&&inventoryKnown?cover(legacy.inventoryPosition):null,stockoutDays,spikeDays,eventFactor,lifecycle,limits,policy,alertLevel,alertLabel,alertReason,projectedAtNextArrival:!dataReady||!inventoryKnown?null:projection?projection.projectedAtNextArrival:Math.floor(Number(input.currentQty||0)-velocity*wait+seaQty),productionStartInDays:dataReady&&projection?.firstShortageDay!=null?Math.max(0,projection.firstShortageDay-p-sea):null};
 return {...result,actions:supplyActions(result)};
}
export function forecastPerformance(rows){
 const valid=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value));
 const scored=rows.filter(r=>r.reviewEligible!==false&&valid(r.forecast_sales)&&Number(r.forecast_sales)>=0&&valid(r.actual_sales)&&Number(r.actual_sales)>=0);
 const actual=scored.reduce((sum,r)=>sum+Number(r.actual_sales),0);
 const predicted=scored.reduce((sum,r)=>sum+Number(r.forecast_sales),0);
 const error=scored.reduce((sum,r)=>sum+Math.abs(Number(r.actual_sales)-Number(r.forecast_sales)),0);
 const wape=actual>0?error/actual:null;
 return {scored:scored.length,excluded:rows.length-scored.length,actual:scored.length?actual:null,
   predicted:scored.length?predicted:null,absoluteError:scored.length?error:null,wape,
   accuracy:wape==null?null:Math.max(0,1-wape),bias:actual>0?(predicted-actual)/actual:null,zeroActual:scored.length>0&&actual===0};
}
