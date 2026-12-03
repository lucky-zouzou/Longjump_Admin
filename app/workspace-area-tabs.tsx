'use client';
import React from 'react';

type Entry={id:string;page:string;view:string;label:string;secondary:boolean};
type Area={id:string;label:string;entries:Entry[]};
export default function WorkspaceAreaTabs({area,selected,onNavigate,t}:{area:Area;selected?:Entry;onNavigate:(page:string,route:{view:string})=>boolean;t:(text:string)=>string}){
 const primary=area.entries.filter(e=>!e.secondary),secondary=area.entries.filter(e=>e.secondary);
 const choose=(e:Entry)=>onNavigate(e.page,{view:e.view});
 return <div className="workspace-area-bar">
  <nav className="workspace-area-tabs" aria-label={t(area.label)+' · '+t('功能导航')}>
   {primary.map(e=><button key={e.id} type="button" aria-current={selected?.id===e.id?'page':undefined} onClick={()=>choose(e)}>{t(e.label)}</button>)}
   {secondary.length>0&&<details className="workspace-area-tools" onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false;}} onKeyDown={event=>{if(event.key==='Escape'){event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}>
    <summary className={selected?.secondary?'active':''}>{selected?.secondary?t(selected.label):t('更多功能')}<span aria-hidden="true">⌄</span></summary>
    <div>{secondary.map(e=><button key={e.id} aria-current={selected?.id===e.id?'page':undefined} onClick={event=>{if(choose(e))event.currentTarget.closest('details')?.removeAttribute('open');}}>{t(e.label)}</button>)}</div>
   </details>}
  </nav>
  <label className="workspace-area-select"><span>{t(area.label)}</span><select aria-label={t('工作区功能')} value={selected?.id||area.entries[0].id} onChange={event=>{const control=event.currentTarget,entry=area.entries.find(e=>e.id===control.value);if(entry&&!choose(entry))control.value=selected?.id||area.entries[0].id;}}>{area.entries.map(e=><option key={e.id} value={e.id}>{t(e.label)}</option>)}</select></label>
 </div>;
}
