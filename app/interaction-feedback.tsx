'use client';
import {useEffect,useRef,useState} from 'react';
import {easedProgress} from '../lib/interaction-motion.mjs';

export function useMediaQuery(query:string){
 const [matches,setMatches]=useState(false);
 useEffect(()=>{const media=window.matchMedia(query),sync=()=>setMatches(media.matches);sync();media.addEventListener('change',sync);return()=>media.removeEventListener('change',sync);},[query]);
 return matches;
}
export function SuccessMark(){return <svg className="lj-success-mark" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m7 12 3.5 3.5L17 9" pathLength="1"/></svg>;}
export function SuccessFeedback({children,className=''}:{children:React.ReactNode;className?:string}){
 return <div className={'lj-success-feedback '+className} role="status"><SuccessMark/><span>{children}</span></div>;
}
export function PendingStatus({active,label='正在处理…',floating=false}:{active:boolean;label?:string;floating?:boolean}){
 return <div className={'lj-pending-slot'+(floating?' lj-pending-floating':'')} aria-live="polite" aria-atomic="true">{active&&<span className="lj-pending"><i aria-hidden="true"/>{label}</span>}</div>;
}
export function WorkspaceSkeleton({kind='table',label='正在读取工作区…',cards=4}:{kind?:'dashboard'|'table'|'form';label?:string;cards?:number}){
 return <div className={'lj-skeleton lj-placeholder-'+kind} role="status" aria-label={label}><span className="lj-visually-hidden">{label}</span><div aria-hidden="true">
  {kind!=='form'&&<div className="lj-skeleton-metrics" style={{'--skeleton-cards':cards} as React.CSSProperties}>{Array.from({length:cards},(_,i)=><div className="lj-skeleton-card" key={i}><i/><b/><i/></div>)}</div>}
  {kind==='dashboard'?<div className="lj-skeleton-plots"><div><i/><span/></div><div><i/><span/></div></div>:kind==='form'?<div className="lj-skeleton-form">{Array.from({length:6},(_,i)=><div key={i}><i/><b/></div>)}</div>:<div className="lj-skeleton-table">{Array.from({length:5},(_,i)=><div key={i}><i/><i/><i/></div>)}</div>}
 </div></div>;
}
// Only completion percentages are animated. Money, inventory and ledger data stay exact.
export function useAnimatedProgress(target:number|null){
 const [display,setDisplay]=useState<number|null>(target===null?null:0),current=useRef(display);
 useEffect(()=>{
  const media=window.matchMedia('(prefers-reduced-motion: reduce)');let frame=0;
  const show=(v:number|null)=>{current.current=v;setDisplay(v);};
  const settle=()=>{if(media.matches){cancelAnimationFrame(frame);show(target);}};
  media.addEventListener('change',settle);
  if(target===null||media.matches||document.visibilityState==='hidden')show(target);
  else {const start=performance.now(),from=current.current??0;const tick=(now:number)=>{show(easedProgress(from,target,now-start));if(now-start<440)frame=requestAnimationFrame(tick);};frame=requestAnimationFrame(tick);}
  const visible=()=>{if(document.visibilityState==='hidden'){cancelAnimationFrame(frame);show(target);}};
  document.addEventListener('visibilitychange',visible);
  return()=>{cancelAnimationFrame(frame);media.removeEventListener('change',settle);document.removeEventListener('visibilitychange',visible);};
 },[target]);
 return target===null?null:display??target;
}
