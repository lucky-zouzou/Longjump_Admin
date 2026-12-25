"use client";
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useVisibleRefresh} from './workspace-hooks';
import {dispatchByProduction} from '../lib/order-dispatch.mjs';

import type {readFactoryDocuments} from '../lib/factory-documents.mjs';

type Documents=Awaited<ReturnType<typeof readFactoryDocuments>>;
type Editor={mode:string; id:string; version?:number};

// One document feed per fulfillment workspace, shared by the list and all order cards.
export function useDispatchWorkspace(actor:Record<string,unknown>,revision:string) {
  const enabled=['管理员','供应链','工厂'].includes(String(actor.role));
  const [data,setData]=useState<Documents|null>(null);
  const [error,setError]=useState('');
  const [editor,setEditor]=useState<Editor|null>(null);
  const [importOpen,setImportOpen]=useState(false);
  const [feedback,setFeedback]=useState('');
  const [syncing,setSyncing]=useState(false);
  const returnTo=useRef('');
  const request=useRef<AbortController|null>(null);
  const load=useCallback(async()=>{
    if(!enabled)return;
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    const {signal}=controller;
    await fetch('/api/factory-documents',{cache:'no-store',signal}).then(async response=>{
      const result=await response.json();
      if(signal.aborted)return;
      if(!response.ok)throw Error(result.error||'读取发货单据失败');
      setData(result);
      setError('');
    }).catch(e=>{
      if(!signal.aborted)setError(e instanceof Error?e.message:'读取发货单据失败');
    }).finally(()=>{
      if(!signal.aborted)setSyncing(false);
    });
  },[enabled]);
  useEffect(()=>{void load();return ()=>request.current?.abort();},[load,revision]);
  useVisibleRefresh(load,30000,enabled,true);
  const index=useMemo(()=>dispatchByProduction(actor,data),[actor,data]);
  const focusEditor=useCallback(()=>{
    const node=document.querySelector<HTMLElement>('[data-dispatch-editor]');
    node?.focus({preventScroll:true});
    node?.scrollIntoView({block:'start'});
  },[]);
  useEffect(()=>{
    if(editor||importOpen||!returnTo.current)return;
    const entity=returnTo.current;
    returnTo.current='';
    const target=document.querySelector<HTMLElement>('[data-entity-id="'+CSS.escape(entity)+'"]')
      ??document.querySelector<HTMLElement>('[data-entity-id="dispatch-orders"]');
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'start'});
  },[editor,importOpen]);
  const open=(mode:string,id:string,version?:number,origin='')=>{
    if(syncing||error)return;
    if(editor||importOpen){focusEditor();return;}
    returnTo.current=origin;
    setFeedback('');
    setEditor({mode,id,version});
  };
  const complete=async(message:string)=>{
    // Disable actions until the authoritative quantities and notice versions are refreshed.
    setSyncing(true);
    setFeedback(message);
    returnTo.current=returnTo.current?'dispatch-orders':'dispatch-documents';
    setEditor(null);
    setImportOpen(false);
    await load();
  };
  return {data,load,error,enabled,index,editor,open,focusEditor,close:()=>setEditor(null),
    importOpen,setImportOpen,feedback,syncing,complete};
}

export type DispatchWorkspace=ReturnType<typeof useDispatchWorkspace>;
