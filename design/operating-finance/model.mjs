// Design calculation contract. Monetary values are integer CNY minor units.
// This module does not access, mutate or authorize production data.
export const costKeys=['product','platform','ads','sample','postage','warehouse','other'];
export const costLabels={product:'商品成本',platform:'平台费用',ads:'广告成本',sample:'样品成本',postage:'样品邮费',warehouse:'仓储成本',other:'其他经营费用'};
export const sumKnown=values=>({value:values.length&&values.every(Number.isSafeInteger)?values.reduce((a,b)=>a+b,0):null,known:values.filter(Number.isSafeInteger).reduce((a,b)=>a+b,0),missing:values.filter(v=>!Number.isSafeInteger(v)).length});
export const ratio=(n,d)=>Number.isFinite(n)&&Number.isFinite(d)&&d>0?n/d:null;
export function allocation(amount,weights){
 if(!Number.isSafeInteger(amount)||amount<0||!weights.length||weights.some(v=>!Number.isSafeInteger(v)||v<0)||!weights.some(v=>v>0))return weights.map(()=>null);
 const total=weights.reduce((a,b)=>a+b,0),raw=weights.map(v=>amount*v/total),out=raw.map(Math.floor);
 const order=raw.map((v,i)=>({i,rem:v-out[i]})).sort((a,b)=>b.rem-a.rem||a.i-b.i);
 for(let i=0,left=amount-out.reduce((a,b)=>a+b,0);i<left;i++)out[order[i].i]++;
 return out;
}
export function metrics(row,mode){
 const x=row[mode],revenue=Number.isSafeInteger(x.net)&&Number.isSafeInteger(x.platform)?x.net+x.platform:null;
 const costs=sumKnown(costKeys.map(k=>x[k])),samples=sumKnown([x.sample,x.postage]);
 const profit=revenue!=null&&costs.value!=null?revenue-costs.value:null;
 return {...x,revenue,totalCost:costs.value,knownCost:costs.known,missing:costs.missing+(revenue==null?1:0),sampleTotal:samples.value,
   gross:revenue!=null&&x.product!=null?revenue-x.product:null,profit,profitRate:ratio(profit,revenue),costRate:ratio(costs.value,revenue)};
}
export function aggregate(rows,mode){
 const ms=rows.map(r=>metrics(r,mode)),result={};
 for(const k of ['revenue','net','totalCost','profit','gross','sampleTotal',...costKeys])result[k]=sumKnown(ms.map(m=>m[k]));
 result.totalCost.known=ms.reduce((n,m)=>n+m.knownCost,0);
 result.profitRate=ratio(result.profit.value,result.revenue.value);result.costRate=ratio(result.totalCost.value,result.revenue.value);
 result.qty=rows.reduce((n,r)=>n+r.qty,0);result.skus=new Set(rows.flatMap(r=>r.skus)).size;
 result.sampleQty=rows.reduce((n,r)=>n+r.sampleQty,0);result.complete=ms.filter(x=>x.missing===0).length;result.count=rows.length;
 return result;
}
export function paired(rows){
 const matched=rows.filter(r=>metrics(r,'estimate').profit!=null&&metrics(r,'actual').profit!=null);
 const estimate=aggregate(matched,'estimate'),actual=aggregate(matched,'actual');
 const changes=[{key:'revenue',label:'销售与退款差异',value:matched.length?actual.revenue.value-estimate.revenue.value:null},...costKeys.map(k=>({key:k,label:costLabels[k]+'差异',value:matched.length?estimate[k].value-actual[k].value:null}))];
 return {matched,excluded:rows.length-matched.length,estimate,actual,changes,delta:matched.length?actual.profit.value-estimate.profit.value:null};
}
export function scopedRows(rows,state){
 return rows.filter(r=>(state.role!=='operator'||r.owner==='林辰')&&(state.country==='all'||r.country===state.country)&&(state.platform==='all'||r.platform===state.platform)&&(state.owner==='all'||r.owner===state.owner)&&(state.shop==='all'||r.id===state.shop));
}
export function csvCell(v){const s=v==null?'待核':String(v);return '"'+(/^[=+@-]/.test(s)?"'"+s:s).replaceAll('"','""')+'"';}
