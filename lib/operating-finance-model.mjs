// Integer CNY cents. Unknowns never become zero, including in totals.
export const costKeys=['product','platform','ads','sample','postage','warehouse','other'];
export const fieldLabels={revenue:'销售收入',product:'商品成本',platform:'平台费用',ads:'广告成本',sample:'样品成本',postage:'样品邮费',warehouse:'仓储成本',other:'其他经营费用',sampleQty:'样品数量'};
export const valueKeys=['revenue',...costKeys,'sampleQty'];

// Only pass the caller's already scoped rows. A shop can need more than one
// action, but it occurs once in a given group. Missing costs are never zero.
export function operatingGaps(rows,basis){
 const groups=[];
 function group(key,label,next,match){
  const shops=rows.filter(match);
  if(shops.length)groups.push({key,label,next,shops});
 }
 group('scope','经营范围待核','管理员核对店铺是否在营、归属和生效日期。',r=>r.expectedDays===0);
 group('salesDays','发货日报缺日','运营核对千易同步日期，无发货时查验零销量日报。',r=>r.missingDates?.length>0);
 const actions={
  revenue:basis==='actual'?'财务核对平台结算单和月度汇率。':'运营核对发货金额、原币和月度汇率。',
  product:basis==='actual'?'供应链检查到岸成本和销售批次，财务复核。':'供应链核对 SKU 成本和生效日期。',
  platform:'核对该店铺的平台扣费及所属期间。',
  ads:'核对店铺广告消耗记录，充值金额不能替代消耗。',
  sample:'核对寄样出库、成本和归属店铺。',postage:'核对寄样运费和归属店铺。',
  warehouse:'核对仓储账单及店铺分摊。',other:'核对其他费用依据，确认无费用后再填零。'
 };
 for(const key of ['revenue',...costKeys]){
  group(key,fieldLabels[key]+'待核',actions[key],r=>!Number.isSafeInteger(r[basis]?.[key]));
 }
 if(basis==='actual'){
  group('changed','核定依据变化','财务核对来源变化后重新核定。',r=>r.actualStale);
  group('review','核定流程待办','打开店铺查看关账依据，核对原单、差额和独立复核要求。',
   r=>r.closingBasis?.ready===false&&!r.actualStale&&r.expectedDays>0&&!r.missingDates?.length&&metrics(r.actual).missing===0);
 }
 return groups;
}
export const emptyValues=()=>Object.fromEntries(valueKeys.map(k=>[k,null]));
export const sumKnown=values=>({value:values.length&&values.every(Number.isSafeInteger)?values.reduce((a,b)=>a+b,0):null,known:values.filter(Number.isSafeInteger).reduce((a,b)=>a+b,0),missing:values.filter(v=>!Number.isSafeInteger(v)).length});
export const ratio=(n,d)=>Number.isFinite(n)&&Number.isFinite(d)&&d>0?n/d:null;
export function metrics(x){
 const costs=sumKnown(costKeys.map(k=>x[k])),samples=sumKnown([x.sample,x.postage]);
 const profit=x.revenue!=null&&costs.value!=null?x.revenue-costs.value:null;
 return {...x,net:x.revenue!=null&&x.platform!=null?x.revenue-x.platform:null,totalCost:costs.value,knownCost:costs.known,sampleTotal:samples.value,gross:x.revenue!=null&&x.product!=null?x.revenue-x.product:null,profit,profitRate:ratio(profit,x.revenue),costRate:ratio(costs.value,x.revenue),missing:costs.missing+(x.revenue==null?1:0)};
}
export function aggregate(rows,basis){
 const ms=rows.map(r=>metrics(r[basis])),out={};
 for(const k of [...valueKeys,'net','totalCost','sampleTotal','gross','profit'])out[k]=sumKnown(ms.map(x=>x[k]));
 out.totalCost.known=ms.reduce((n,x)=>n+x.knownCost,0);
 const qty=sumKnown(rows.map(r=>r.qty));qty.known=rows.reduce((n,r)=>n+(r.qty??r.knownQty??0),0);
 if(basis==='estimate')out.revenue.known=rows.reduce((n,r)=>n+(r.estimate.revenue??r.knownRevenue??0),0);
 return {...out,profitRate:ratio(out.profit.value,out.revenue.value),costRate:ratio(out.totalCost.value,out.revenue.value),qty,skus:new Set(rows.flatMap(r=>r.skus)).size,complete:ms.filter(x=>x.missing===0).length,count:rows.length};
}
export function comparison(rows){
 const matched=rows.filter(r=>r.estimateVersion&&metrics(r.estimate).profit!=null&&metrics(r.actual).profit!=null&&!r.actualStale);
 const estimate=aggregate(matched,'estimate'),actual=aggregate(matched,'actual');
 return {count:matched.length,excluded:rows.length-matched.length,delta:matched.length?actual.profit.value-estimate.profit.value:null,changes:[{key:'revenue',label:'销售收入变化',value:matched.length?actual.revenue.value-estimate.revenue.value:null},...costKeys.map(k=>({key:k,label:fieldLabels[k]+'变化',value:matched.length?estimate[k].value-actual[k].value:null}))]};
}
export function normalizeValues(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!valueKeys.includes(k)))throw Object.assign(Error('核定项目无效'),{status:400});
 return Object.fromEntries(Object.entries(input).map(([k,v])=>{if(v!==null&&(!Number.isSafeInteger(v)||Math.abs(v)>1e12||(k!=='revenue'&&v<0)))throw Object.assign(Error(fieldLabels[k]+'须为有效非负金额或数量（收入可为负）'),{status:400});return [k,v];}));
}
export const csvCell=v=>'"'+(v==null?'待核实':(/^[\s\uFEFF]*[=+@-]/u.test(String(v))?"'":'')+String(v)).replaceAll('"','""')+'"';
export function reportCsv(report,basis){
 const money=k=>!['sampleQty'].includes(k),keys=[...valueKeys,'net','sampleTotal','totalCost','gross','profit','profitRate'];
 const labels={...fieldLabels,net:'订单净结算额',sampleTotal:'样品费用小计',totalCost:'综合成本',gross:'商品毛利润',profit:'经营贡献利润',profitRate:'经营贡献利润率'};
 const lines=[['月份','截止日期','口径','店铺','国家','平台','运营人员','已发数量','SKU种数',...keys.map(k=>labels[k]),...costKeys.map(k=>fieldLabels[k]+'占比'),'覆盖情况','核定状态']];
 for(const r of report.rows){const m=metrics(r[basis]);lines.push([report.month,report.to,basis==='actual'?'财务核定':'经营预估',r.name,r.site,r.channel,r.owners.join(' / '),r.qty,r.skus.length,...keys.map(k=>k.endsWith('Rate')?m[k]==null?null:(m[k]*100).toFixed(2)+'%':m[k]==null?null:money(k)?(m[k]/100).toFixed(2):m[k]),...costKeys.map(k=>ratio(m[k],m.revenue)==null?null:(ratio(m[k],m.revenue)*100).toFixed(2)+'%'),`${r.coveredDays}/${r.expectedDays}`,r.actualStale?'来源变化待复核':m.missing?'待补依据':'完整']);}
 return '\uFEFF'+lines.map(l=>l.map(csvCell).join(',')).join('\r\n');
}
