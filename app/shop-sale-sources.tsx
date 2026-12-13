"use client";
import {useEffect,useId,useState} from 'react';
import './shop-sale-sources.css';

type SourceLine={date:string;orderId:string;sku:string;qty:number;amount:number|null;currency:string;basis?:string};
type SourcePage={rows:SourceLine[];page:number;hasMore:boolean};
const money=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});

function OrderLines({month,source,page,change}:{month:string;source:string;page:number;change:(page:number)=>void}){
 const [data,setData]=useState<SourcePage|null>(null),[error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  async function load(){
   const query=new URLSearchParams({month,source,page:String(page)});
   const response=await fetch('/api/sales-targets?'+query,{cache:'no-store',signal:controller.signal});
   const result=await response.json();
   if(!response.ok||!Array.isArray(result.rows))throw Error(result.error||'暂时无法读取销售原单');
   if(!controller.signal.aborted)setData(result);
  }
  void load().catch(e=>{if(!controller.signal.aborted)setError(e.message||'暂时无法读取销售原单');});
  return ()=>controller.abort();
 },[month,source,page]);
 if(error)return <div role="alert">{error} <button type="button" className="btn" onClick={()=>change(page)}>重试</button></div>;
 if(!data)return <div role="status">正在读取销售原单…</div>;
 return <>
  {(page>1||data.hasMore)&&<div className="st-source-nav">
   <button type="button" className="btn" disabled={page<=1} onClick={()=>change(page-1)}>上一页</button>
   <span aria-live="polite">第 {page} 页</span>
   <button type="button" className="btn" disabled={!data.hasMore} onClick={()=>change(page+1)}>下一页</button>
  </div>}
  {data.rows.length?<ul aria-label="销售原单明细">{data.rows.map((line,index)=>
   <li key={index}>
    <div><span>发货 {line.date}</span>{line.basis&&<span>{line.basis}</span>}</div>
    <div>订单号 {line.orderId||'待核实'}</div>
    <div><b>{line.sku} × {line.qty}</b><b>{line.amount==null||!line.currency?'金额待核实':money.format(line.amount)+' '+line.currency}</b></div>
   </li>
  )}</ul>:<div role="status">本页暂无销售原单</div>}
 </>;
}

export default function ShopSaleSources({month,row}:{month:string;row:Record<string,unknown>}){
 const id=useId();
 const [page,setPage]=useState(0),[attempt,setAttempt]=useState(0);
 function change(next:number){setPage(next);setAttempt(n=>n+1);}
 if(typeof row.key!=='string'||!row.key)return null;
 return <div className="st-shop-sources">
  <button type="button" className="btn" aria-controls={id} aria-expanded={page>0} onClick={()=>change(page?0:1)}>{page?'收起销售原单':'查看销售原单'}</button>
  <div id={id} hidden={!page}>
   {page>0&&<OrderLines key={JSON.stringify([month,row.key,page,attempt,row.qty,row.revenueCny])} month={month} source={row.key} page={page} change={change}/>}
  </div>
 </div>;
}
