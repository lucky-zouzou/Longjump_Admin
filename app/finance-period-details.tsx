'use client';
import {useEffect,useState} from 'react';
type R=Record<string,unknown>;
type Result={lists:{key:string;count:number}[];total:number;limit:number;items:(R|string)[]};
const labels:Record<string,string>={profit:'利润来源',missingRates:'缺少汇率',settlementIssues:'结算差异',noSettlement:'缺结算账单',noShopSettlement:'店铺缺结算账单',purchaseIssues:'采购差异',adGaps:'广告分配差异',missingScopeDates:'日报缺报',missingSalesDays:'缺报日期'};
export default function FinancePeriodDetails({month,version}:{month:string;version:string}){
 const [loaded,setLoaded]=useState<{key:string;data:Result}|null>(null),[list,setList]=useState('profit'),[page,setPage]=useState(1),[error,setError]=useState('');
 const query=new URLSearchParams({month,view:'period-detail',list,page:String(page),version}).toString(),data=loaded?.key===query?loaded.data:null;
 useEffect(()=>{const ac=new AbortController();fetch('/api/finance-ledger?'+query,{cache:'no-store',signal:ac.signal}).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.error);return d;}).then(d=>{if(!ac.signal.aborted){setLoaded({key:query,data:d});setError('');}}).catch(e=>{if(!ac.signal.aborted)setError(e.message);});return()=>ac.abort();},[query]);
 return <div>{error&&<p role="alert">{error}</p>}<label>核对项目 <select value={list} onChange={e=>{setList(e.target.value);setPage(1);}}>{(data?.lists||[{key:list}]).map((l:{key:string;count?:number})=><option key={l.key} value={l.key}>{labels[l.key]||l.key}{l.count!=null?' · '+l.count:''}</option>)}</select></label>{!data&&!error?<p role="status">读取本页依据…</p>:data&&<><p>共 {data.total} 项 · 第 {page} 页</p>{data.items.map((r:R|string,i:number)=><DetailRow key={i} item={r}/>)}{!data.total&&<p>该项目没有待核事项。</p>}<div className="form-actions"><button className="btn" disabled={page===1} onClick={()=>setPage(page-1)}>上一页</button><button className="btn" disabled={page*data.limit>=data.total} onClick={()=>setPage(page+1)}>下一页</button></div></>}</div>;
}

const fields:Record<string,string>={site:'国家',channel:'平台',shopId:'店铺编号',shopName:'店铺',sku:'SKU',date:'业务日期',businessDate:'业务日期',business_date:'业务日期',from:'开始日期',to:'结束日期',currency:'币种',reference:'单据编号',qty:'数量',reason:'待核原因',basis:'核算依据',missingDates:'缺少日报的日期',differenceMinor:'当前差额',originalDifferenceMinor:'原核对差额',sourceRevenueMinor:'来源销售额',saleIds:'销售来源',batchIds:'成本批次'};
function DetailRow({item}:{item:R|string}){
 if(typeof item==='string')return <p>{item}</p>;
 const entries=Object.entries(item).filter(([k])=>fields[k]);
 const display=(k:string,v:unknown)=>v==null?'待核实':k.endsWith('Minor')&&typeof v==='number'?(v/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})+(item.currency?' '+String(item.currency):''):Array.isArray(v)?v.join('、')||'无':String(v);
 return <article className="cp-ticket"><dl>{entries.map(([k,v])=><div key={k}><dt>{fields[k]}</dt><dd>{display(k,v)}</dd></div>)}</dl><details><summary>查看完整核对依据</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(item,null,2)}</pre></details></article>;
}
