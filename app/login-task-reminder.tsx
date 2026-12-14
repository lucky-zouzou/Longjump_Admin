"use client";
import {useEffect,useRef,useState} from "react";
import {claimReminder,rankedReminderTasks,reminderQueue} from "../lib/login-task-reminder.mjs";
import Icon from "./workspace-icons";
import "./xiaopin-mascot.css";
import {BottomSheet} from './mobile-sheet';
import {useMediaQuery} from './interaction-feedback';

type Task = {title:string;tab:string;detail?:string;level?:string;view?:string;month?:string;entity?:string};
type Props = {areas:Record<string,unknown>[];actor:Record<string,unknown>;scope:string;visit:string;name:string;allowed:string[];tasks:Record<string,unknown>[];
  ready:boolean;failed:boolean;startCollapsed?:boolean;go:(page:string,task:Task)=>boolean};

// The little carry handle and satchel match Xiaopin's existing mint-green face.
function XiaopinMascot() {
  return <span className="xiaopin-mascot" aria-hidden="true">
    <span className="xiaopin-jump">
      <span className="xiaopin-figure">
        <span className="xiaopin-feet"/>
        <span className="xiaopin-arm"/>
        <span className="xiaopin-wave"><span className="xiaopin-mitten"/></span>
        <span className="xiaopin-coat"><span className="xiaopin-satchel"/></span>
        <span className="xiaopin-head"><span className="xiaopin-screen">
          <span className="xiaopin-eyes"/><span className="xiaopin-smile"/>
        </span></span>
      </span>
    </span>
  </span>;
}

export default function LoginTaskReminder({areas,actor,scope,visit,name,allowed,tasks,ready,failed,go,startCollapsed=false}:Props) {
  const mobile=useMediaQuery('(max-width:760px)'),[preview,setPreview]=useState<Task|null>(null);
  const [phase,setPhase]=useState<"closed"|"open"|"leaving">("closed");
  const reopenButton=useRef<HTMLButtonElement>(null);
  const returnFocus=useRef(false);
  const closeButton=useRef<HTMLButtonElement>(null);
  const focusOnOpen=useRef(false);
  const [showAll,setShowAll]=useState(false);
  useEffect(()=>{
    if(!ready||startCollapsed)return;
    let active=true;
    const offer=()=>{
      if(active && document.visibilityState==="visible" && claimReminder(scope,visit))setPhase("open");
    };
    const onVisible=()=>{
      if(document.visibilityState!=="visible")return;
      if(visit && navigator.locks)void navigator.locks.request("lj-login-reminder:"+visit,offer).catch(offer);
      else offer();
    };
    onVisible();
    document.addEventListener("visibilitychange",onVisible);
    return ()=>{active=false;document.removeEventListener("visibilitychange",onVisible);};
  },[scope,visit,ready,startCollapsed]);

  useEffect(()=>{
    if(phase==="open" && focusOnOpen.current){
      focusOnOpen.current=false;
      closeButton.current?.focus({preventScroll:true});
    }
    if(phase==="leaving"){
      const timer=window.setTimeout(()=>setPhase("closed"),180);
      return ()=>window.clearTimeout(timer);
    }
    if(phase==="closed" && returnFocus.current){
      returnFocus.current=false;
      reopenButton.current?.focus({preventScroll:true});
    }
  },[phase]);

  const list=ready?rankedReminderTasks(tasks,allowed) as Task[]:[];
  const priority=list.filter(task=>task.level==="red").length;
  const [query,setQuery]=useState(''),[area,setArea]=useState(''),[urgent,setUrgent]=useState(false),[limit,setLimit]=useState(20);
  const resetFilters=()=>{setArea('');setQuery('');setUrgent(false);setLimit(20);};
  const {matches,groups}=showAll&&phase==='open'?reminderQueue(list,areas,actor,{area,query,urgent}):{matches:list,groups:[]};
  const openTasks=()=>{
    resetFilters();setPreview(null);
    claimReminder(scope,visit);
    focusOnOpen.current=true;
    setShowAll(false);
    setPhase("open");
  };
  const dismiss=()=>{
    returnFocus.current=true;
    setPhase(window.matchMedia("(prefers-reduced-motion: reduce)").matches?"closed":"leaving");
  };
  const intro=priority?`有 ${priority} 项要优先跟进，先从第一件开始吧。`:
    list.length?"待办给你理好了，挑一件顺手的开始吧。":"手头的待办都清啦，按自己的节奏开工吧。";
  if(phase==="closed")return <section className="login-reminder is-closed" aria-label="小品同学的待办提醒" lang="zh-CN">
    <button ref={reopenButton} className="login-reminder-toggle" type="button" aria-expanded={false} onClick={openTasks}>
      <Icon name="business-actions"/><strong>我的待办{ready?` · ${list.length}`:""}</strong>
      {ready&&priority>0&&<span className="task-urgent-total">{priority} 项优先</span>}
      <span className="login-reminder-disclosure">展开<Icon name="chevron"/></span>
    </button>
  </section>;

  return <section className={`login-reminder ${phase==="leaving"?"is-leaving":""}`} data-has-tasks={list.length>0}
    aria-label="小品同学的待办提醒" lang="zh-CN"
    onKeyDownCapture={e=>{if(e.key==="Escape" && phase==="open"&&(!preview||!list.includes(preview))){e.stopPropagation();dismiss();}}}>
    <div className="login-reminder-greeting">
      <XiaopinMascot/>
      <div className="login-reminder-message"><strong>小品同学</strong><span className="login-reminder-caption">我的待办{ready?` · ${list.length}`:""}</span>
        <p role="status">{failed?"待办还没更新成功，可以点工作区的「重新连接」。":!ready?"稍等一下，我在核对你的待办。":`${name?name+"，":""}${intro}`}</p>
      </div>
      <button ref={closeButton} className="login-reminder-close" type="button" aria-label="关闭小品提醒" onClick={dismiss}><Icon name="close"/><span>关闭</span></button>
    </div>
    {list.length>0 && <div className="login-reminder-body" inert={phase==="leaving"}>
      {showAll&&<div className="reminder-filters">
        <select aria-label="待办工作区" value={area} onChange={e=>{setArea(e.target.value);setLimit(20);}}>
          <option value="">所有工作区 · {list.length}</option>
          {groups.map((g:{id:string;label:string;count:number})=><option value={g.id} key={g.id}>{g.label} · {g.count}</option>)}
        </select>
        <input aria-label="搜索我的待办" type="search" placeholder="搜索单号、店铺或事项" value={query} onChange={e=>{setQuery(e.target.value);setLimit(20);}}/>
        <button type="button" aria-pressed={urgent} onClick={()=>{setUrgent(!urgent);setLimit(20);}}>只看优先</button>
        <span role="status">{matches.length?matches.length+' 项':'未找到匹配的待办'}</span>
        {(area||urgent||query)&&<button type="button" onClick={resetFilters}>清空筛选</button>}
      </div>}
      <div className="overview-task-list">
        {(showAll?matches.slice(0,limit):list.slice(0,3)).map((task,i)=><button className={`overview-task ${task.level}`} type="button"
          key={JSON.stringify([task.tab,task.entity,task.view,task.month,task.title,i])}
          onClick={()=>{if(mobile){setPreview(task);return;}if(go(task.tab,task)){setShowAll(false);setPhase("closed");}}}>
          <span className="task-mark"><Icon name={task.tab}/></span>
          <span className="task-copy"><strong>{task.title}</strong><span>{task.detail}</span></span>
          {task.level==="red" && <span className="task-priority">优先处理</span>}<Icon name="arrow"/>
        </button>)}
      </div>
      {showAll&&matches.length>limit&&<button className="overview-link" type="button" onClick={()=>setLimit(n=>n+20)}>再看 {Math.min(20,matches.length-limit)} 项</button>}
      {(list.length>3||showAll) && <button className="overview-link" type="button" aria-expanded={showAll}
        onClick={()=>{resetFilters();setShowAll(!showAll);}}>{showAll?"只看前三项":`看全部 ${list.length} 项待办`}</button>}
    </div>}
    {preview&&list.includes(preview)&&<BottomSheet title={preview.title} onClose={()=>setPreview(null)}><div className="lj-task-detail">{preview.level==='red'&&<span className="task-priority">优先处理</span>}<p>{preview.detail}</p><button type="button" className="btn primary" onClick={()=>{if(go(preview.tab,preview)){setPreview(null);setShowAll(false);setPhase('closed');}}}>前往处理</button></div></BottomSheet>}
  </section>;
}
