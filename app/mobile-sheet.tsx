'use client';
import {useCallback,useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {sheetHeight,snapSheet} from '../lib/interaction-motion.mjs';
import {useMediaQuery} from './interaction-feedback';

export function BottomSheet({title,children,onClose,language='zh'}:{title:string;children:React.ReactNode;onClose:()=>void;language?:string}){
 const id=useId(),dialog=useRef<HTMLDialogElement>(null),closeRef=useRef(onClose),timer=useRef<ReturnType<typeof setTimeout>|null>(null),closingRef=useRef(false);
 closeRef.current=onClose;
 const [mounted,setMounted]=useState(false),[stage,setStage]=useState<'half'|'expanded'>('half'),[height,setHeight]=useState<number|null>(null),[closing,setClosing]=useState(false),[viewport,setViewport]=useState(800);
 const drag=useRef<{id:number;y:number;height:number}|null>(null),moved=useRef(false),tr=(z:string,i:string)=>language==='id'?i:z;
 const dismiss=useCallback(()=>{if(closingRef.current)return;closingRef.current=true;if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)closeRef.current();else{setClosing(true);timer.current=setTimeout(()=>closeRef.current(),170);}},[]);
 useEffect(()=>{setMounted(true);return()=>{if(timer.current)clearTimeout(timer.current);};},[]);
 useEffect(()=>{
  if(!mounted||!dialog.current)return;
  const el=dialog.current,previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;
  const sync=()=>setViewport(window.visualViewport?.height||window.innerHeight),wide=window.matchMedia('(min-width:761px)'),resize=()=>{sync();if(wide.matches)closeRef.current();};
  sync();el.showModal();document.body.style.overflow='hidden';
  window.visualViewport?.addEventListener('resize',sync);window.addEventListener('resize',resize);
  return()=>{window.visualViewport?.removeEventListener('resize',sync);window.removeEventListener('resize',resize);el.close();document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus({preventScroll:true});};
 },[mounted]);
 if(!mounted)return null;
 return createPortal(<dialog ref={dialog} className={'lj-sheet'+(closing?' is-closing':'')+(height!==null?' is-dragging':'')} aria-labelledby={id} aria-modal="true" data-stage={stage}
  style={{height:height??sheetHeight(stage,viewport),maxHeight:Math.max(180,viewport-16)}} onCancel={e=>{e.preventDefault();dismiss();}}
  onKeyDown={e=>{if(e.key==='Escape')e.stopPropagation();}}
  onClick={e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientY<r.top||e.clientX<r.left||e.clientX>r.right)dismiss();}}}>
  <button type="button" className="lj-sheet-handle" aria-label={stage==='half'?tr('展开面板','Perluas panel'):tr('收起面板','Perkecil panel')} aria-expanded={stage==='expanded'}
   onClick={e=>{if(e.detail===0||!moved.current)setStage(s=>s==='half'?'expanded':'half');moved.current=false;}}
   onPointerDown={e=>{if(e.button!==0)return;moved.current=false;drag.current={id:e.pointerId,y:e.clientY,height:dialog.current!.getBoundingClientRect().height};e.currentTarget.setPointerCapture(e.pointerId);}}
   onPointerMove={e=>{const d=drag.current;if(!d||d.id!==e.pointerId)return;const delta=d.y-e.clientY;if(Math.abs(delta)>5)moved.current=true;if(moved.current)setHeight(Math.min(sheetHeight('expanded',viewport),Math.max(sheetHeight('half',viewport),d.height+delta)));}}
   onPointerUp={e=>{const d=drag.current;if(!d||d.id!==e.pointerId)return;if(moved.current)setStage(snapSheet(d.height+d.y-e.clientY,viewport));drag.current=null;setHeight(null);e.currentTarget.releasePointerCapture(e.pointerId);}}
   onPointerCancel={()=>{drag.current=null;moved.current=false;setHeight(null);}}
  ><i aria-hidden="true"/></button>
  <header><h2 id={id}>{title}</h2><div><button type="button" className="btn" onClick={()=>setStage(s=>s==='half'?'expanded':'half')}>{stage==='half'?tr('展开','Perluas'):tr('半屏','Separuh')}</button><button type="button" className="btn" onClick={dismiss}>{tr('关闭','Tutup')}</button></div></header>
  <div className="lj-sheet-content" onFocusCapture={e=>{if(e.target.matches('input,select,textarea'))setStage('expanded');}}>{children}</div>
 </dialog>,document.body);
}
export function MobileFilters({title='筛选条件',summary,children}:{title?:string;summary:string;children:React.ReactNode}){
 const mobile=useMediaQuery('(max-width:760px)'),[open,setOpen]=useState(false);
 useEffect(()=>{if(!mobile)setOpen(false);},[mobile]);
 if(!mobile)return <>{children}</>;
 return <><div className="lj-filter-trigger"><span>{summary}</span><button type="button" className="btn" aria-haspopup="dialog" aria-expanded={open} onClick={()=>setOpen(true)}>筛选</button></div>{open&&<BottomSheet title={title} onClose={()=>setOpen(false)}>{children}<button type="button" className="btn primary lj-filter-done" onClick={()=>setOpen(false)}>查看结果</button></BottomSheet>}</>;
}
