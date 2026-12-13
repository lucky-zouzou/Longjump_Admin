'use client';
import {useEffect,useRef,useState} from 'react';
import {useDirtyGuard} from './workspace-hooks';
import './shop-target-allocation.css';

type Target={revenue_cny:number;quantity:number;budget_cny:number;version:number};
type Team={site:string;channel:string;target:Target|null};
type Shop=Team&{shopId:string;shopName:string;ownerId:string;ownerName:string;readOnly?:boolean;assignmentConflict?:boolean;historical?:boolean;previousTarget?:Target};
type Report={month:string;shopRows:Shop[];rows:Team[]};
type Saved=(count:number)=>Promise<void>;
type Filters={owner:string;site:string;channel:string;pending:boolean};
const fields=[
 {key:'revenueCny',name:'销售额目标（元）',source:'revenue_cny'},
 {key:'quantity',name:'销量目标（件）',source:'quantity'},
 {key:'budgetCny',name:'广告预算（元）',source:'budget_cny'},
] as const;
type Values=Record<(typeof fields)[number]['key'],string>;
const teamKey=(row:Pick<Team,'site'|'channel'>)=>row.site+' · '+row.channel;
const fmt=(n:number)=>n.toLocaleString('zh-CN',{maximumFractionDigits:2});
const eligible=(s:Shop)=>s.ownerId&&!s.readOnly&&!s.assignmentConflict&&!s.historical&&!s.previousTarget;
const initial=(s:Shop):Values=>({revenueCny:String(s.target?.revenue_cny??''),quantity:String(s.target?.quantity??''),budgetCny:String(s.target?.budget_cny??'')});

export default function ShopTargetAllocation({data,onSaved,filters}:{data:Record<string,unknown>;onSaved:Saved;filters:Filters}){
 const [snapshot,setSnapshot]=useState<Report|null>(null);
 if(!data.canManage||!Array.isArray(data.shopRows))return null;
 const matches=(s:Shop)=>eligible(s)&&(!filters.owner||s.ownerId===filters.owner)
  &&(!filters.site||s.site===filters.site)&&(!filters.channel||s.channel===filters.channel)&&(!filters.pending||!s.target);
 return <>
  <button className="btn primary" type="button" disabled={!data.shopRows.some(matches)} onClick={()=>setSnapshot(data as Report)}>批量下达店铺目标</button>
  {snapshot&&<AllocationDialog data={snapshot} filters={filters} close={()=>setSnapshot(null)} onSaved={onSaved}/>}
 </>;
}

function AllocationDialog({data,filters,close,onSaved}:{data:Report;filters:Filters;close:()=>void;onSaved:Saved}){
 const modal=useRef<HTMLDialogElement>(null),sending=useRef(false);
 useEffect(()=>{const el=modal.current;el?.showModal();return()=>el?.close();},[]);
 const shops=data.shopRows.filter(s=>eligible(s)&&(!filters.site||s.site===filters.site)&&(!filters.channel||s.channel===filters.channel)&&(!filters.pending||!s.target)),people=new Map(shops.map(s=>[s.ownerId,s.ownerName]));
 const teams=new Set(shops.map(teamKey));
 const initialScope=filters.owner?'owner:'+filters.owner:filters.site&&filters.channel?'team:'+teamKey(filters):people.size===1?'owner:'+shops[0].ownerId:'';
 const [scope,setScope]=useState(initialScope),[reason,setReason]=useState(''),[draft,setDraft]=useState<Record<string,Values>>({});
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const team=data.rows.find(t=>'team:'+teamKey(t)===scope);
 const visible=shops.filter(s=>team?teamKey(s)===teamKey(team):'owner:'+s.ownerId===scope);
 // A handover can have two performance rows but only one monthly shop target.
 const fixed=new Map<string,Target>();
 if(team)for(const s of data.shopRows){
  const target=s.target||s.previousTarget;
  if(target&&teamKey(s)===teamKey(team)&&!visible.some(v=>v.shopId===s.shopId))fixed.set(s.shopId,target);
 }
 const rows=visible.map(shop=>{
  const values=draft[shop.shopId]||initial(shop);
  const changed=fields.some(({key,source})=>values[key]===''?!!shop.target:Number(values[key])!==shop.target?.[source]);
  return {shop,values,changed};
 });
 const updates=rows.filter(r=>r.changed),dirty=updates.length>0||!!reason;
 const confirmLeave=useDirtyGuard(dirty);
 const leave=()=>{if(!sending.current&&(!dirty||confirmLeave()))close();};
 const changeScope=(value:string)=>{
  if(sending.current||dirty&&!confirmLeave())return;
  setScope(value);setReason('');setDraft({});setError('');
 };
 // Sum in cents. Blank shops stay unallocated until explicitly filled in.
 const totals=fields.map(({key,source})=>{
  const entries=rows.filter(r=>r.changed||r.shop.target).map(r=>r.values[key]);
  const fixedCents=[...fixed.values()].reduce((n,t)=>n+Math.round(t[source]*100),0);
  const sum=(entries.length||fixed.size)&&entries.every(v=>v!==''&&Number.isFinite(Number(v)))?entries.reduce((n,v)=>n+Math.round(Number(v)*100),fixedCents)/100:null;
  const target=team?.target?.[source],remaining=target==null||sum==null&&entries.length?null:Math.round((target-(sum??0))*100)/100;
  return {key,sum,target,remaining,fixedAmount:fixedCents/100};
 });
 async function save(e:React.FormEvent){
  e.preventDefault();
  if(sending.current||!updates.length)return;
  if(updates.length>100){setError('每次最多下达 100 家店铺，请分批保存。');return;}
  if(reason.trim().length<4){setError('分配依据至少填写 4 个字。');return;}
  const allocations=updates.map(({shop,values})=>({shopId:shop.shopId,ownerId:shop.ownerId,site:shop.site,channel:shop.channel,version:shop.target?.version??0,...values}));
  sending.current=true;setBusy(true);setError('');
  try{
   const response=await fetch('/api/sales-targets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({month:data.month,reason:reason.trim(),allocations})});
   const result=await response.json();
   if(!response.ok||!result.ok)throw Error(result.error||'未能保存，请核对后重试。');
  }catch(err){
   setError((err as Error).message);sending.current=false;setBusy(false);return;
  }
  close();
  // The parent reports refresh failures. Never prompt a second submission after a successful write.
  await onSaved(updates.length).catch(()=>{});
 }
 return <dialog className="sta-dialog" ref={modal} aria-labelledby="sta-title" onCancel={e=>{e.preventDefault();leave();}}>
  <form onSubmit={save}>
   <div className="sta-heading">
    <div><small>{data.month} · {rows.length} 家可分配</small><h3 id="sta-title">批量下达店铺目标</h3></div>
    <select aria-label="按负责人或站点平台选择店铺" disabled={busy} value={scope} onChange={e=>changeScope(e.target.value)}>
     {!scope&&<option value="" disabled>请选择负责人或站点平台</option>}
     <optgroup label="负责人">{[...people].map(([id,name])=><option key={id} value={'owner:'+id}>{name} · {shops.filter(s=>s.ownerId===id).length} 家</option>)}</optgroup>
     <optgroup label="站点与平台">{[...teams].map(key=><option key={key} value={'team:'+key}>{key}</option>)}</optgroup>
    </select>
   </div>
   {!scope&&<p>选定范围后，逐店填写本月目标。</p>}
   <div className="sta-grid" hidden={!scope}>
    <table aria-label="本月店铺目标分配">
     <thead><tr><th scope="col">店铺 / 负责人</th>{fields.map(f=><th key={f.key} scope="col">{f.name}</th>)}</tr></thead>
     <tbody>{rows.map(({shop,values,changed})=><tr key={shop.shopId} className={changed?'sta-changed':''}>
      <th scope="row">{shop.shopName}<small>{teamKey(shop)} · {shop.ownerName}</small></th>
      {fields.map(({key,name})=><td key={key}><input aria-label={shop.shopName+' '+name} value={values[key]} placeholder="未下达"
       disabled={busy} required={changed} inputMode={key==='quantity'?'numeric':'decimal'}
       pattern={key==='quantity'?'[0-9]+':'(0|[1-9][0-9]*)([.][0-9]{1,2})?'} title={key==='quantity'?'请填写非负整数':'请填写非负金额，最多两位小数'}
       onChange={e=>{setError('');setDraft({...draft,[shop.shopId]:{...values,[key]:e.target.value}});}}/></td>)}
     </tr>)}</tbody>
     <tfoot>
      {fixed.size>0&&<tr><th scope="row">另计 {fixed.size} 家已下达目标</th>{totals.map(t=><td key={t.key}>{fmt(t.fixedAmount)}</td>)}</tr>}
      <tr><th scope="row">店铺目标合计</th>{totals.map(t=><td key={t.key}>{t.sum==null?'—':fmt(t.sum)}</td>)}</tr>
      {team?.target&&<tr><th scope="row">站点平台目标</th>{totals.map(t=><td key={t.key}>{fmt(t.target!)}
       {t.remaining!=null&&<small className={t.remaining<0?'sta-over':''}>{t.remaining===0?'已分齐':(t.remaining<0?'超出 ':'待分配 ')+fmt(Math.abs(t.remaining))}</small>}</td>)}</tr>}
     </tfoot>
    </table>
   </div>
   <div className="sta-actions">
    <input aria-label="分配依据" placeholder="分配依据，至少 4 个字" value={reason} disabled={busy} required minLength={4} maxLength={1000} onChange={e=>{setReason(e.target.value);setError('');}}/>
    <button type="button" className="btn" onClick={leave} disabled={busy}>取消</button>
    <button type="submit" className="btn primary" disabled={!updates.length||busy}>{busy?'正在保存…':'保存 '+updates.length+' 家变更'}</button>
   </div>
   {error&&<div role="alert">{error}</div>}
  </form>
 </dialog>;
}
