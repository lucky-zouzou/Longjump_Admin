"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {createWorkspaceLoader} from '../lib/workspace-loader.mjs';
import {parseWorkspaceResponse} from '../lib/workspace-response.mjs';
import {useVisibleRefresh} from './workspace-hooks';
type Row=Record<string,any>;
export default function EvidenceSummary({go}:{go:(tab:string,task?:Row)=>void}){
 const [data,setData]=useState<Row|null>(null),[error,setError]=useState('');
 const card=useRef<HTMLElement>(null),near=useRef(false),lastRead=useRef(0);
 const [loader]=useState(()=>createWorkspaceLoader(async(_:string,signal:AbortSignal)=>
  parseWorkspaceResponse(await fetch('/api/business-actions?evidence=summary',{cache:'no-store',signal}))));
 const load=useCallback(async()=>{
  try{
   const d=await loader.load('evidence');
   if(!d)return; // Unmounted, or superseded by another account.
   if(!Array.isArray(d.items)||!d.items.every((item:Row)=>typeof item?.key==='string'&&item.key))
    throw new Error('核对任务返回不完整，请重试。');
   lastRead.current=Date.now();setData(d);setError('');
  }catch(e){setError((e as Error).message);}
 },[loader]);
 useEffect(()=>{
  // Let navigation and the visible dashboard finish first on small screens.
  let disposed=false;
  const visible=(active:boolean)=>{
   if(disposed)return;
   near.current=active;
   if(active&&document.visibilityState==='visible'&&(!lastRead.current||Date.now()-lastRead.current>=60000))void load();
  };
  let observer:IntersectionObserver|undefined;
  if(card.current&&typeof IntersectionObserver==='function'){
   observer=new IntersectionObserver(entries=>visible(entries[entries.length-1].isIntersecting),{rootMargin:'180px 0px'});
   observer.observe(card.current);
  }else visible(true);
  return()=>{disposed=true;observer?.disconnect();loader.cancel();};
 },[load,loader]);
 // Focus and visibility events can arrive separately just after the same read.
 useVisibleRefresh(async()=>{if(near.current&&(!lastRead.current||Date.now()-lastRead.current>=3000))await load();},60000,true);
 return <section ref={card} className="overview-card"><header><div><h2>今天先补哪份资料</h2><p>同类日期缺口归组展示，优先显示本人负责、影响商品更多的任务。</p></div><button className="overview-link" onClick={()=>go('business-actions',{view:'evidence'})}>查看核对任务{data?' · '+data.count:''} →</button></header>
 {error?<p role="alert">{error} <button className="btn" onClick={()=>void load()}>重试</button></p>:!data?<p>正在读取共同缺口…</p>:data.items.length?<div className="overview-task-list">{data.items.map((t:Row)=><button key={t.key} className="overview-task" onClick={()=>go('business-actions',{view:'evidence',entity:t.key})}><span className="task-copy"><strong>{t.title} · {t.site} / {t.channel} · {t.firstDate&&t.firstDate!==t.lastDate?t.firstDate+' — '+t.lastDate:t.date||'当前'}</strong><span>{t.taskCount||1} 项核对 · 当前代表任务影响 {t.skuCount} 个 SKU{t.showValue&&<> · 已知可售库存参考货值 {t.valueCny==null?'待核实':'¥'+t.valueCny.toLocaleString('zh-CN',{maximumFractionDigits:2})}{t.unknown?' · '+t.unknown+' 款货值待核实':''}</>} · {t.owner||('待分配 · '+(t.suggested?'建议 '+t.suggested:t.role))}{t.status==='review_ready'?' · 来源已补齐，待复查':''}</span></span></button>)}</div>:<p>当前岗位没有待补的共同资料。</p>}</section>;
}
