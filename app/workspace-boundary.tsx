'use client';
import {Component,lazy,Suspense,useEffect,useState,type ComponentType,type ReactNode} from 'react';
import {preloadModule} from '../lib/preload-module.mjs';
import {WorkspaceSkeleton} from './interaction-feedback';
import {useWorkspaceReload} from './workspace-hooks';
import {useWholesaleLanguage} from './wholesale-language';

// React.lazy accepts components with different page props; preserve each caller’s inferred props.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWorkspace<T extends ComponentType<any>>(load:()=>Promise<{default:T}>){
 const read=preloadModule(load);
 return Object.assign(lazy<T>(read),{preload:()=>{void read().catch(()=>{});}});
}

export function WorkspacePending({compact=false,onRetry}:{compact?:boolean;onRetry?:()=>void}){
 const {t}=useWholesaleLanguage();
 const [slow,setSlow]=useState(false);
 useEffect(()=>{const timer=setTimeout(()=>setSlow(true),4000);return()=>clearTimeout(timer);},[]);
 return <div className="workspace-pending">
  {!compact&&<WorkspaceSkeleton/>}
  <p role="status">{t(slow?'加载时间较长，请检查网络或重试。':compact?'正在打开…':'正在读取当前工作区…')}</p>
  {slow&&onRetry&&<button type="button" className="btn" onClick={onRetry}>{t('重新加载')}</button>}
 </div>;
}
class WorkspaceError extends Component<{children:ReactNode;onRetry:()=>void;t:(key:string)=>string},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?<div className="notice warn" role="alert"><p>{this.props.t('工作区未能打开，请重新加载。')}</p><button className="btn" onClick={this.props.onRetry}>{this.props.t('重新加载')}</button></div>:this.props.children;}
}
export function WorkspaceBoundary({children,compact=false}:{children:ReactNode;compact?:boolean}){
 const reload=useWorkspaceReload();
 const {t}=useWholesaleLanguage();
 return <WorkspaceError onRetry={reload} t={t}><Suspense fallback={<WorkspacePending compact={compact} onRetry={reload}/>}>{children}</Suspense></WorkspaceError>;
}
