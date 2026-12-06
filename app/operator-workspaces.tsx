'use client';
import {createContext,useContext,useEffect,useState,type ReactNode} from 'react';
import {workspaceFetch,setPageWorkspace} from '../lib/operator-workspace-client.mjs';
import {useDirtyGuard} from './workspace-hooks';
import './operator-workspaces.css';
type Scope={site:string;channel:string;home:boolean;shops:{id:string;name:string}[]};
const Context=createContext<{scopes:Scope[];current:string;switchTo:(key:string)=>void}>({scopes:[],current:'',switchTo:()=>{}});
const key=(s:Scope)=>s.site+'|'+s.channel;
export function OperatorWorkspaceProvider({userId,children}:{userId:string;children:ReactNode}){
 const [state,setState]=useState<{scopes:Scope[];selected:Scope|null}|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 const storageKey='loongjump.workspace.'+userId;
 useEffect(()=>{
  let disposed=false;const original=window.fetch;
  original('/api/operator-workspaces?mode=switcher',{cache:'no-store'}).then(async r=>{const data=await r.json();if(!r.ok)throw Error(data.error||'无法读取国家工作区');return data;}).then(data=>{
   if(disposed)return;const scopes:Scope[]=data.workspaces||[];let saved='';try{saved=sessionStorage.getItem(storageKey)||'';}catch{}
   const selected=scopes.find(s=>key(s)===saved)||scopes.find(s=>s.home)||scopes[0]||null;
   window.fetch=workspaceFetch(original.bind(window),window.location.origin,selected);
   setPageWorkspace(selected);
   setState({scopes,selected});setError('');
  }).catch(e=>{if(!disposed)setError(e.message);});
  return()=>{disposed=true;window.fetch=original;setPageWorkspace(null);};
 },[storageKey,retry]);
 if(!state)return <div className="operator-workspace-loading" role="status">{error||'正在打开工作区…'}{error&&<button className="btn" onClick={()=>setRetry(n=>n+1)}>重试</button>}</div>;
 const switchTo=(value:string)=>{if(!state.scopes.some(s=>key(s)===value))return;try{sessionStorage.setItem(storageKey,value);}catch{setError('浏览器无法保存工作区选择');return;}window.location.assign('/?page=overview');};
 return <Context.Provider value={{scopes:state.scopes,current:state.selected?key(state.selected):'',switchTo}}>{error&&<p role="alert">{error}</p>}{children}</Context.Provider>;
}
export function OperatorWorkspaceSelect(){
 const {scopes,current,switchTo}=useContext(Context),confirm=useDirtyGuard(false);
 if(!scopes.length)return null;
 const chosen=scopes.find(s=>key(s)===current);
 return <label className="operator-workspace-select"><span>当前工作区</span><select aria-label="切换国家工作区" value={current} onChange={e=>{if(e.target.value!==current&&confirm())switchTo(e.target.value);}}>{scopes.map(s=><option key={key(s)} value={key(s)}>{s.site} · {s.channel}{s.shops.length?' · '+s.shops.length+'家店':''}</option>)}</select>{chosen&&chosen.shops.length>0&&<span className="operator-shop-hint" title={chosen.shops.map(s=>s.name).join('\n')}>我的 {chosen.shops.length} 家店</span>}</label>;
}
