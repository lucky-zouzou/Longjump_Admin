'use client';
import {useEffect,useRef,useState} from 'react';
import {useDirtyGuard} from './workspace-hooks';
import {distributeShopTargets,eligibleShop as eligible,salesWeightIssue,targetUnits} from '../lib/shop-target-distribution.mjs';
import './shop-target-allocation.css';

type Target={revenue_cny:number;quantity:number;budget_cny:number;version:number};
type Team={site:string;channel:string;target:Target|null};
type Shop=Team&{shopId:string;shopName:string;ownerId:string;ownerName:string;readOnly?:boolean;assignmentConflict?:boolean;historical?:boolean;previousTarget?:Target};
type Report={month:string;shopRows:Shop[];rows:Team[];fx?:{status?:string;refreshFailed?:boolean}};
type Launch={site:string;channel:string;nonce:number};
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
const empty:Values={revenueCny:'',quantity:'',budgetCny:''};
type Preview={ids:string[];method:'equal'|'sales'};
const factor=(key:keyof Values)=>key==='quantity'?1:100;
const initial=(s:Shop):Values=>({revenueCny:String(s.target?.revenue_cny??''),quantity:String(s.target?.quantity??''),budgetCny:String(s.target?.budget_cny??'')});

export default function ShopTargetAllocation({data,onSaved,filters,launch}:{data:Record<string,unknown>;onSaved:Saved;filters:Filters;launch?:Launch}){
 const [dialog,setDialog]=useState<{nonce?:number;snapshot?:Report;filters?:Filters}>({});
 const open=(selection:Filters,nonce=dialog.nonce)=>setDialog({nonce,snapshot:data as Report,filters:selection});
 if(!data.canManage||!Array.isArray(data.shopRows))return null;
 if(launch&&launch.nonce!==dialog.nonce)open({owner:'',site:launch.site,channel:launch.channel,pending:false},launch.nonce);
 const matches=(s:Shop)=>eligible(s)&&(!filters.owner||s.ownerId===filters.owner)
  &&(!filters.site||s.site===filters.site)&&(!filters.channel||s.channel===filters.channel)&&(!filters.pending||!s.target);
 return <>
  <button className="btn primary" type="button" disabled={!data.shopRows.some(matches)} onClick={()=>open(filters)}>批量下达店铺目标</button>
  {dialog.snapshot&&dialog.filters&&<AllocationDialog data={dialog.snapshot} filters={dialog.filters} close={()=>setDialog({nonce:dialog.nonce})} onSaved={onSaved}/>}
 </>;
}

function AllocationDialog({data,filters,close,onSaved}:{data:Report;filters:Filters;close:()=>void;onSaved:Saved}){
 const modal=useRef<HTMLDialogElement>(null),sending=useRef(false);
 useEffect(()=>{const el=modal.current;el?.showModal();return()=>el?.close();},[]);
 const shops=data.shopRows.filter(s=>eligible(s)&&(!filters.site||s.site===filters.site)&&(!filters.channel||s.channel===filters.channel)&&(!filters.pending||!s.target)),people=new Map(shops.map(s=>[s.ownerId,s.ownerName]));
 const teams=new Set(shops.map(teamKey));
 if(filters.site&&filters.channel)teams.add(teamKey(filters));
 const initialScope=filters.owner?'owner:'+filters.owner:filters.site&&filters.channel?'team:'+teamKey(filters):people.size===1?'owner:'+shops[0].ownerId:'';
 const [scope,setScope]=useState(initialScope),[reason,setReason]=useState(''),[draft,setDraft]=useState<Record<string,Values>>({});
 const [amounts,setAmounts]=useState<Values>(empty),[preview,setPreview]=useState<Preview|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const team=data.rows.find(t=>'team:'+teamKey(t)===scope);
 const visible=shops.filter(s=>team?teamKey(s)===teamKey(team):'owner:'+s.ownerId===scope);
 // A handover can have two performance rows but only one monthly shop target.
 const fixed=new Map<string,Target>(),allocated=new Map<string,Target>();
 if(team)for(const s of data.shopRows){
  const target=s.target||s.previousTarget;
  if(target&&teamKey(s)===teamKey(team)){
   allocated.set(s.shopId,target);
   if(!visible.some(v=>v.shopId===s.shopId))fixed.set(s.shopId,target);
  }
 }
 const rows=visible.map(shop=>{
  const values=Object.hasOwn(draft,shop.shopId)?draft[shop.shopId]:initial(shop);
  const changed=!!preview?.ids.includes(shop.shopId)||fields.some(({key,source})=>values[key]===''?!!shop.target:Number(values[key])!==shop.target?.[source]);
  return {shop,values,changed};
 });
 const updates=rows.filter(r=>r.changed),dirty=updates.length>0||!!reason||Object.values(amounts).some(Boolean);
 const confirmLeave=useDirtyGuard(dirty);
 const leave=()=>{if(!sending.current&&(!dirty||confirmLeave()))close();};
 const changeScope=(value:string)=>{
  if(sending.current||dirty&&!confirmLeave())return;
  setScope(value);setReason('');setDraft({});setError('');setAmounts(empty);setPreview(null);
 };
 const blank=rows.filter(r=>!r.shop.target&&!r.changed).map(r=>r.shop);
 const weightIssue=data.fx?.refreshFailed?'参考汇率更新失败':salesWeightIssue(blank,data.shopRows,data.fx?.status);
 const totals=fields.map(({key,source})=>{
  const scale=factor(key);
  const entries=rows.filter(r=>r.changed||r.shop.target).map(r=>targetUnits(key,r.values[key]));
  const locked=[...fixed.values()].reduce((n,t)=>n+Math.round(t[source]*scale),0);
  const units=entries.includes(null)?null:entries.reduce<number>((n,v)=>n+Number(v),locked);
  const target=team?.target?.[source];
  const remaining=target==null||units==null?null:(Math.round(target*scale)-units)/scale;
  const generated=preview?rows.filter(r=>preview.ids.includes(r.shop.shopId)).map(r=>targetUnits(key,r.values[key])):[];
  const requested=targetUnits(key,amounts[key]);
  const balance=team?.target?remaining:!preview||requested==null||generated.includes(null)?null:
   (requested-generated.reduce<number>((n,v)=>n+Number(v),0))/scale;
  return {key,sum:units==null||(!entries.length&&!fixed.size)?null:units/scale,target,remaining,balance,fixedAmount:locked/scale};
 });
 const excess=totals.some(t=>t.remaining!=null&&t.remaining<0);
 const unbalanced=!!preview&&totals.some(t=>t.balance!==0);
 const incomplete=totals.some(t=>t.target!=null&&t.remaining==null);
 const zeroTeam=!!team?.target&&totals.every(t=>t.remaining===0);
 const locked=busy||excess||incomplete||zeroTeam;
 const distribute=(method:Preview['method'])=>{
  if(locked||sending.current||method==='sales'&&weightIssue)return;
  try{
   const input=team?.target?Object.fromEntries(totals.map(t=>[t.key,String(t.remaining)])):amounts;
   const generated=distributeShopTargets(blank,input,method,data.shopRows,data.fx?.status);
   setDraft({...draft,...generated});setPreview({ids:Object.keys(generated),method});setError('');
  }catch(err){setError((err as Error).message);}
 };
 const undo=()=>{
  if(!preview)return;
  setDraft(Object.fromEntries(Object.entries(draft).filter(([id])=>!preview.ids.includes(id))));
  setPreview(null);setError('');
 };
 async function save(e:React.FormEvent){
  e.preventDefault();
  if(sending.current||!updates.length)return;
  if(unbalanced){setError('请核对拆分差额，三项分齐后再保存。');return;}
  if(updates.length>100){setError('每次最多下达 100 家店铺，请分批保存。');return;}
  if(reason.trim().length<4){setError('分配依据至少填写 4 个字。');return;}
  if(!preview&&!team?.target&&Object.values(amounts).some(Boolean)&&!window.confirm('本次合计尚未拆分，只会保存下方逐店修改的目标。确定继续？'))return;
  if(!preview&&excess&&!window.confirm('店铺合计超过站点平台目标，确定按手工填写的目标保存？'))return;
  if(updates.some(r=>fields.every(f=>Number(r.values[f.key])===0))&&!window.confirm('有店铺的三项目标均为 0，保存后将标记为已下达。确定保存？'))return;
  const teamSnapshot=preview&&team?.target?{site:team.site,channel:team.channel,version:team.target.version,
   allocated:[...allocated].map(([shopId,t])=>({shopId,version:t.version}))}:undefined;
  const allocations=updates.map(({shop,values})=>({shopId:shop.shopId,ownerId:shop.ownerId,site:shop.site,channel:shop.channel,version:shop.target?.version??0,...values}));
  sending.current=true;setBusy(true);setError('');
  try{
   const response=await fetch('/api/sales-targets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({month:data.month,reason:reason.trim(),allocations,teamSnapshot})});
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
   {!scope&&<p>选择负责人或站点平台，拆分目标或逐店填写。</p>}
   {scope&&(!rows.length?<p>该范围暂无可分配的在营店铺，请先核对负责人及目标交接状态。</p>:
    <section className="sta-split" aria-label="拆分月度目标">
     {preview?<div className="sta-split-head">
      <b>已{preview.method==='sales'?'按销售额占比拆分到':'均分到'} {preview.ids.length} 家店铺 · 未保存</b>
      <button type="button" className="btn" disabled={busy} onClick={undo}>撤销拆分</button>
     </div>:blank.length?<div className="sta-split-head">
      <b>{team?.target?'团队剩余目标':'本次待分配合计'} · {blank.length} 家空白店铺</b>
      <div>
       <button type="button" className="btn" disabled={locked} onClick={()=>distribute('equal')}>一键均分</button>
       <button type="button" className="btn" disabled={locked||!!weightIssue} onClick={()=>distribute('sales')}>按本月销售额占比拆分</button>
      </div>
     </div>:<b>当前范围没有空白店铺</b>}
     {(!!blank.length||preview)&&<div className="sta-amounts">{fields.map(({key,name},i)=>{
      const t=totals[i],delta=t.balance;
      return <div key={key}><label>{name}
       {team?.target||preview?<strong>{team?.target?(preview?fmt(t.target!):t.remaining==null?'待填齐':fmt(t.remaining)):fmt(Number(amounts[key]))}</strong>:
        <input value={amounts[key]} disabled={busy} inputMode={key==='quantity'?'numeric':'decimal'} placeholder="本次合计"
         aria-label={'待分配'+name} onChange={e=>{setAmounts({...amounts,[key]:e.target.value});setError('');}}/>}
      </label>{preview&&<small className={delta===0?'':'sta-over'}>{delta==null?'待填齐':delta===0?'已分齐':(delta<0?'超出 ':'还差 ')+fmt(Math.abs(delta))}</small>}</div>;
     })}</div>}
     {preview?<small>可调整各店数值，{team?.target?'店铺合计应与团队目标一致':'拆分行合计应与本次合计一致'}。撤销将清空拆分行及其调整。</small>:
      blank.length>0&&<small>{team?.target?'已扣除已有目标和手填值。':'仅拆分本次合计，已有目标和手填值不参与。'}{weightIssue?weightIssue+'，可均分或逐店填写。':'按销售额拆分时，销量和预算也使用相同比例。'}</small>}
     {excess?<small className="sta-over">店铺合计已超出团队目标，请核对下方差额。</small>:
      !preview&&!!blank.length&&zeroTeam?<small>团队目标已分齐，空白店铺将保留待下达。</small>:
      incomplete&&<small>请先填齐已修改店铺的三项数值。</small>}
    </section>)}

   <div className="sta-grid" hidden={!scope}>
    <table aria-label="本月店铺目标分配">
     <thead><tr><th scope="col">店铺 / 负责人</th>{fields.map(f=><th key={f.key} scope="col">{f.name}</th>)}</tr></thead>
     <tbody>{rows.map(({shop,values,changed})=><tr key={shop.shopId} className={changed?'sta-changed':''}>
      <th scope="row">{shop.shopName}{preview?.ids.includes(shop.shopId)&&<span className="sta-badge">拆分</span>}<small>{teamKey(shop)} · {shop.ownerName}</small></th>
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
    <button type="submit" className="btn primary" disabled={!updates.length||busy||unbalanced}>{busy?'正在保存…':'保存 '+updates.length+' 家变更'}</button>
   </div>
   {error&&<div role="alert">{error}</div>}
  </form>
 </dialog>;
}
