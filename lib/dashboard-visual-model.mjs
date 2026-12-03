// Visuals preserve missing values and signed amounts; they do not invent business data.
export const visualNumber=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
export function completionProgress(actual,target){
 const a=visualNumber(actual),t=visualNumber(target);
 if(a===null||t===null||t<=0)return {ratio:null,percent:null,arc:0};
 const ratio=a/t;return {ratio,percent:ratio*100,arc:Math.max(0,Math.min(100,ratio*100))};
}
export function comparisonScale(values){
 const numbers=values.map(visualNumber).filter(n=>n!==null),min=Math.min(0,...numbers),max=Math.max(0,...numbers),span=max-min||1;
 return {min,max,span,zero:-min/span*100};
}
export function compositionSegments(rows){
 const valid=rows.filter(r=>visualNumber(r.value)!==null);
 if(valid.some(r=>r.value<0))return null;
 const total=valid.reduce((sum,r)=>sum+r.value,0);let offset=0;
 return {total,segments:valid.map(r=>{const share=total?r.value/total:0,start=offset;offset+=share;return {...r,share,start};})};
}
export function financeOnlineDays(rows,from,to,missingDates=[]){
 const grouped=new Map(),missing=new Set(missingDates.map(r=>r.date));
 for(const row of rows){
  if(row.business!=='online'||!/^\d{4}-\d{2}-\d{2}$/.test(row.date||'')||row.date<from||row.date>to)continue;
  const day=grouped.get(row.date)||{value:null,partial:false};
  if(visualNumber(row.cnyMinor)!==null)day.value=(day.value??0)+row.cnyMinor/100;
  day.partial ||= row.cnyMinor==null||row.missingAmountCount>0;
  grouped.set(row.date,day);
 }
 const count=Math.min(366,Math.max(0,Math.round((Date.parse(to)-Date.parse(from))/86400000)+1));
 return Array.from({length:count},(_,i)=>{const date=new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10),day=grouped.get(date);return {date,value:day?.value??null,partial:!!day?.partial||missing.has(date)};});
}
