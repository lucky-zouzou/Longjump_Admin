import {visualNumber} from './dashboard-visual-model.mjs';
import {financialPeriod,monthlyReconciliation,orderFinancials} from './wholesale-finance.mjs';

// Compare one assigned scope with its own target; unknown actuals stay unknown.
export function targetGap(row){
 const actual=visualNumber(row.revenueCny),target=visualNumber(row.target?.revenue_cny);
 const hasTarget=target!==null&&target>0,known=actual!==null&&hasTarget;
 const remainingDays=Math.max(0,(row.window?.monthDays||0)-(row.window?.expectedDays??row.expectedDays??0));
 const gap=known?Math.max(0,target-actual):null;
 return {actual,target:hasTarget?target:null,gap,exceeded:known?Math.max(0,actual-target):null,
  remainingDays,dailyNeeded:gap!==null&&remainingDays>0?gap/remainingDays:null,
  partial:!row.revenueComplete,hasTarget};
}

// Input is the existing permission-scoped wholesale response. No new data access.
export function offlineSalesCompass(orders,month,asOfDate){
 const period=financialPeriod(month,asOfDate),report=monthlyReconciliation(orders,month,asOfDate);
 const previousDate=new Date(`${month}-01T00:00:00Z`);previousDate.setUTCMonth(previousDate.getUTCMonth()-1);
 const previousMonth=previousDate.toISOString().slice(0,7),previousEnd=financialPeriod(previousMonth,asOfDate).end;
 const previousCutoff=period.isClosedMonth?previousEnd:`${previousMonth}-${String(Math.min(Number(period.cutoff.slice(-2)),Number(previousEnd.slice(-2)))).padStart(2,'0')}`;
 const previous=monthlyReconciliation(orders,previousMonth,previousCutoff);
 const delta=report.totals.netSales-previous.totals.netSales;
 const relevant=orders.filter(o=>o.business_date<=period.cutoff);
 const dates=new Set();
 for(const o of relevant){
  for(const r of [...(o.sale_type==='consignment'?o.consignmentSales||[]:o.shipments||[]),...(o.returns||[])]){
   if(r.business_date>=period.start&&r.business_date<=period.cutoff)dates.add(r.business_date);
  }
 }
 const byDate=new Map([...dates].map(date=>[date,relevant.reduce((sum,o)=>sum+orderFinancials(o,d=>d===date).netSales,0)]));
 const dayCount=Math.max(0,Math.round((Date.parse(period.cutoff)-Date.parse(period.start))/86400000)+1);
 const days=Array.from({length:dayCount},(_,i)=>{const date=new Date(Date.parse(period.start)+i*86400000).toISOString().slice(0,10);return {date,value:byDate.get(date)||0};});
 const receivables=report.rows.filter(r=>r.closingReceivable>0).map(r=>{
  const order=orders.find(o=>o.id===r.id),dueDate=order.due_date||null;
  return {...r,dueDate,overdue:!!dueDate&&dueDate<period.cutoff};
 }).sort((a,b)=>Number(b.overdue)-Number(a.overdue)||(a.dueDate||'9999').localeCompare(b.dueDate||'9999')||b.closingReceivable-a.closingReceivable);
 return {period,totals:report.totals,days,receivables,overdue:receivables.filter(r=>r.overdue).reduce((s,r)=>s+r.closingReceivable,0),
  previous:{from:previous.start,to:previous.cutoff,netSales:previous.totals.netSales},delta,
  change:previous.totals.netSales>0?delta/previous.totals.netSales:null};
}
