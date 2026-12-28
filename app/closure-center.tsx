'use client';
import {useCallback,useEffect,useState,useRef} from 'react';
import Icon from './workspace-icons';
import PlatformAppeals from './platform-appeals';
import WarehouseReturnFinance from './warehouse-return-finance';
import {caseLabels} from '../lib/reconciliation-labels.mjs';
import {useReviewDate} from './use-review-date';
import {useDirtyGuard} from './workspace-hooks';
import './closure-center.css';
import './closure-priority.css';
/* eslint-disable @next/next/no-html-link-for-pages -- Native query navigation matches the existing workspace router. */
type Tier='active'|'urgent'|'attention'|'maintenance';
type CaseRow={
 groupId:string;tier:Tier;
 key:string;kind:string;issue:string;state:string;version:number;scope:Record<string,string>;
 ownerId:string|null;reviewDate?:string;evidence?:string;eligibleOwnerIds:string[];
 awaitingRecheck?:boolean;sourceChanged?:boolean;overdue?:boolean;needsTransfer?:boolean;action?:{label:string;href?:string};
};
type Counter="total"|"overdue"|"unassigned"|"recheck"|"handoff"|"submitted";
type Result={
 sourceCount:number;summary:Record<Counter|Exclude<Tier,"active">,number>&{kinds:Record<string,number>};total:number;page:number;pages:number;
 version:string;reviewDateMin:string;users:{id:string;name:string;role:string}[];items:CaseRow[];
};
const labels:Record<string,string>=caseLabels;
const states:Record<string,string>={unregistered:'待分配',open:'待处理',working:'处理中',waiting_source:'等待原单',recheck:'待复查',resolved:'已复核'};
const metrics:[Tier,string,string][]=[['active','日常待办','business-actions'],['urgent','必须处理','quality-incidents'],['attention','需要关注','audit'],['maintenance','资料维护','reviews']];
const queues:[Counter|'',string][]=[['','全部状态'],['unassigned','尚未分配'],['overdue','复查逾期'],['recheck','待复查'],['handoff','待转派'],['submitted','经办人已提交']];
const tierLabels={urgent:'必须处理',attention:'需要关注',maintenance:'资料维护',active:'日常待办'};
function groupRows(items:CaseRow[]){
 const groups=new Map<string,CaseRow[]>();
 for(const row of items){
  const list=groups.get(row.groupId)||[];
  list.push(row);groups.set(row.groupId,list);
 }
 return Array.from(groups.values());
}
const isLocal=(c:CaseRow)=>c.key.startsWith('closure:');
const canAssign=(c:CaseRow)=>!c.awaitingRecheck&&!c.sourceChanged&&c.eligibleOwnerIds.length>0;
function context(c:CaseRow){
 const {date,site,channel,sku,reference,warehouse}=c.scope;
 const fields=[date,site,channel,sku].filter(Boolean);
 if(warehouse&&!c.issue?.includes(warehouse))fields.push(warehouse);
 if(reference&&!c.issue?.includes(reference)&&!/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i.test(reference)
    &&!reference.split(/\s+\/\s+/).every(part=>fields.includes(part)))fields.push(reference);
 return fields.join(' · ');
}
export default function ClosureCenter({initialQueue='',canSync=false}:{initialQueue?:string;canSync?:boolean}){
 const [tab,setTab]=useState(()=>typeof window!=='undefined'&&['appeals','returns'].includes(new URLSearchParams(window.location.search).get('view')||'')?new URLSearchParams(window.location.search).get('view')!:'checks');
 const [data,setData]=useState<Result|null>(null),[kind,setKind]=useState(()=>typeof window!=='undefined'&&new URLSearchParams(window.location.search).get('kind')==='operating_finance'?'operating_finance':''),[query,setQuery]=useState(''),[page,setPage]=useState(1);
 const [tier,setTier]=useState<Tier>('active');
 const [expanded,setExpanded]=useState<string[]>([]);
 const [queue,setQueue]=useState<string>(queues.some(([k])=>k===initialQueue)?initialQueue:''),[assignee,setAssignee]=useState('');
 const [keys,setKeys]=useState<string[]>([]),[owner,setOwner]=useState(''),[review,setReview,minimum]=useReviewDate(data?.reviewDateMin),[evidence,setEvidence]=useState('');
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const requestKey=new URLSearchParams({tier,kind,queue,owner:assignee,search:query,page:String(page)}).toString();
 const [loadedKey,setLoadedKey]=useState('');
 const loadSequence=useRef({id:0});
 const guard=useDirtyGuard(Boolean(keys.length&&evidence.trim()));
 const clearSelection=()=>{setKeys([]);setOwner('');setEvidence('');setReview(minimum);};
 const load=useCallback(async()=>{
  const request=++loadSequence.current.id;
  setLoading(true);
  try{
   const r=await fetch('/api/closure-center?'+requestKey,{cache:'no-store'}),d=await r.json();
   if(!r.ok)throw Error(d.error);
   if(request===loadSequence.current.id){
    setData(d);setLoadedKey(requestKey);setError('');setPage(d.page);
   }
  }catch(e){if(request===loadSequence.current.id){setLoadedKey('');setError((e as Error).message);}}
  finally{if(request===loadSequence.current.id)setLoading(false);}
 },[requestKey]);
 useEffect(()=>{
  if(tab!=='checks')return;
  const sequence=loadSequence.current;
  const timer=setTimeout(()=>void load(),query.trim()?180:0);
  return()=>{clearTimeout(timer);sequence.id++;};
 },[load,tab,query]);
 const locked=busy||loading||requestKey!==loadedKey;
 const change=(update:()=>void,next=1)=>{
  if(busy||!guard())return;
  clearSelection();setExpanded([]);setPage(next);setNotice('');update();
 };
 const selected=data?.items.filter(c=>keys.includes(c.key))||[];
 const owners=data?.users.filter(u=>selected.every(c=>c.eligibleOwnerIds.includes(u.id)))||[];
 const groups=groupRows(data?.items||[]);
 const visible=groups.flatMap(g=>g.length===1||expanded.includes(g[0].groupId)?g:[]);
 const selectable=visible.filter(canAssign);
 const isFiling=tier==='maintenance';
 const reset=(next:Tier)=>{setTier(next);setQueue('');setKind('');setAssignee('');setQuery('');};
 const filtered=!!(query||kind||queue||assignee);
 const refreshKeys=(selected.length?selected:visible).filter(isLocal).map(c=>c.key);
 const allSelected=selectable.length>0&&selectable.length===keys.length;
 const assignTo=owners.some(u=>u.id===owner)?owner:'';
 async function post(action:'refresh'|'assign'){
  if(locked||!data||action==='refresh'&&keys.length&&!guard())return;
  setBusy(true);setError('');setNotice('');
  const input=action==='refresh'?{keys:refreshKeys}:{items:selected.map(({key,version})=>({key,version})),ownerId:assignTo,reviewDate:review,evidence};
  try{
   const r=await fetch('/api/closure-center',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,version:data.version,...input})}),d=await r.json();
   if(!r.ok){if(r.status===409)setLoadedKey('');throw Error(d.error);}
   clearSelection();
   setNotice(action==='refresh'?'复查完成，已关闭 '+d.resolved+' 项，仍需处理 '+d.remaining+' 项':'已分配 '+d.count+' 项，复查日 '+review);
   window.dispatchEvent(new Event('workflow-tasks-changed'));
   await load();
  }catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }
 return <section className="closure-work">
  <header><h1>闭环工作台</h1><div className="closure-toolbar"><a className="btn" href="/?page=production-tracking">备货全链路</a><a className="btn" href="/?page=warehouse-ledger">仓库与退货</a></div></header>
  <nav className="closure-tabs" aria-label="闭环工作区">{[['checks','待核跟进'],['appeals','平台申诉返款'],['returns','退货财务核对']].map(([id,label])=><button key={id} disabled={busy} className={tab===id?'active':''} onClick={()=>{if(tab!==id)change(()=>setTab(id));}}>{label}</button>)}</nav>
  {tab==='appeals'?<PlatformAppeals/>:tab==='returns'?<WarehouseReturnFinance/>:<>
   {error&&<p role="alert" className="notice warn">{error}</p>}{notice&&<p role="status">{notice}</p>}
   {!data?<div className="closure-detail"><p role="status">{loading?'正在核对业务来源…':'读取未完成'}</p>{!loading&&<button className="btn" onClick={()=>void load()}>重试</button>}</div>:<>
    <div className="closure-metrics" aria-label="按处理优先级查看">
     {metrics.map(([id,label,icon])=>{
      const n=data.summary[id==='active'?'total':id];
      return <button key={id} type="button" data-tier={id} data-empty={!n} aria-pressed={tier===id} disabled={busy} onClick={()=>change(()=>reset(id))}>
       <span>{label}<Icon name={icon}/></span><strong>{n.toLocaleString()}</strong>
      </button>;
     })}
    </div>
    {isFiling?<p className="closure-file-note">按需补充货权、批次和批发价格。仅在指定负责人后进入日常待办。</p>:
     <div className="closure-quick">{queues.slice(1,4).map(([id,label])=><button type="button" key={id} aria-pressed={queue===id} disabled={busy} onClick={()=>change(()=>setQueue(queue===id?'':id))}>{label} <b>{data.summary[id||'total']}</b></button>)}</div>}
    <div className="closure-table-shell">
    <div className="closure-toolbar">
     {!isFiling&&<label>跟进状态<select disabled={busy} value={queue} onChange={e=>change(()=>setQueue(e.target.value))}>{queues.map(([id,label])=><option key={label} value={id}>{label} · {data.summary[id||'total']}</option>)}</select></label>}
     <label>类型<select disabled={busy} value={kind} onChange={e=>change(()=>setKind(e.target.value))}><option value="">全部类型</option>{Object.entries(data.summary.kinds).map(([k,n])=><option key={k} value={k}>{labels[k]||k} · {n}</option>)}{kind&&!data.summary.kinds[kind]&&<option value={kind}>{labels[kind]} · 0</option>}</select></label>
     {!isFiling&&<label>当前负责人<select disabled={busy} value={assignee} onChange={e=>change(()=>setAssignee(e.target.value))}><option value="">全部负责人</option>{data.users.map(u=><option key={u.id} value={u.id}>{u.name} · {u.role}</option>)}</select></label>}
     <label className="closure-search">搜索<input disabled={busy} type="search" value={query} maxLength={100} onChange={e=>change(()=>setQuery(e.target.value))} placeholder="SKU、单号或处理依据"/></label>
     {filtered&&<button type="button" className="closure-clear" disabled={busy} onClick={()=>change(()=>reset(tier))}>重置筛选</button>}
     <button className="btn" disabled={busy||loading} onClick={()=>change(()=>void load(),page)}>刷新来源</button>
    </div>
    <div className="closure-toolbar closure-actions">
     <span role="status">{loading?'正在核对…':data.total.toLocaleString()+' 组'+(data.sourceCount>data.total?' · '+data.sourceCount.toLocaleString()+' 条明细':'')}</span>
     <button className="btn" disabled={locked||!selectable.length||selectable.length>100} onClick={()=>{if(!guard())return;clearSelection();if(!allSelected)setKeys(selectable.map(c=>c.key));}}>{allSelected?'取消全选':'全选可见项 · '+selectable.length}</button>
     {!isFiling&&!!refreshKeys.length&&refreshKeys.length<=100&&(!selected.length||refreshKeys.length===selected.length)&&<button className="btn" disabled={locked} onClick={()=>void post('refresh')}>{selected.length?'复查所选':'复查可见原单'} · {refreshKeys.length}</button>}
     {selected.length>0&&<button className="btn" disabled={busy} onClick={()=>{if(guard())clearSelection();}}>清空选择</button>}
    </div>
    {!!selected.length&&<form className="closure-assign" onSubmit={e=>{e.preventDefault();void post('assign');}}>
     <strong>分配所选 {selected.length} 项</strong>
     <div className="closure-toolbar">
      <label>负责人<select required disabled={locked} value={assignTo} onChange={e=>setOwner(e.target.value)}><option value="">请选择</option>{owners.map(u=><option key={u.id} value={u.id}>{u.name} · {u.role}</option>)}</select></label>
      <label>复查日期（北京时间）<input type="date" required disabled={locked} min={minimum} value={review} onChange={e=>setReview(e.target.value)}/></label>
      <label className="closure-search">依据与下一步<input required disabled={locked} maxLength={1000} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
      <button className="btn primary" disabled={!assignTo||!evidence.trim()||locked}>{isFiling?'转入日常待办':selected.some(c=>!c.version)?'登记并分配':'确认分配'}</button>
     </div>
     {selected.some(c=>c.ownerId)&&<small>所选中有 {selected.filter(c=>c.ownerId).length} 项已有负责人，确认后将更新分工和日期。</small>}
    </form>}
    {data.items.some(c=>!isLocal(c)&&c.state==='recheck'&&['stock','daily'].includes(c.kind))&&<p className="closure-note">{canSync?<a href="/?page=connections" target="_blank" rel="noopener noreferrer">前往千易复查来源差异 ↗</a>:'请管理员在千易连接复查来源差异'} · 本页复查仅处理本系统来源</p>}
    <div className="table-wrap" aria-busy={locked}><table><thead><tr><th>选择</th><th>待核事项</th><th>处理进度</th><th>负责人 / 复查日</th><th>来源</th></tr></thead>
     {groups.map(group=>{
      const head=group[0],open=expanded.includes(head.groupId);
      const multi=group.length>1;
      return <tbody key={head.groupId} className={multi?'closure-group':''}>
       {multi&&<tr className="closure-group-line"><td colSpan={5}><button type="button" aria-expanded={open} disabled={locked||group.some(r=>keys.includes(r.key))} onClick={()=>setExpanded(open?expanded.filter(id=>id!==head.groupId):[...expanded,head.groupId])}>
         <Icon name="chevron"/><strong>{head.kind==='stock'?[head.scope.site,head.scope.sku].join(' · '):head.issue.split(' · ')[0]}</strong>
         <span>{head.kind==='stock'?Array.from(new Set(group.map(c=>c.scope.channel||'千易来源'))).join(' / '):labels[head.kind]}</span>
         {group.some(c=>c.overdue)&&<b className="is-overdue">逾期</b>}
         <b>{group.length} 条明细</b>
       </button></td></tr>}
       {(!multi||open)&&group.map(c=><tr key={c.key} className={multi?'closure-child':''}><td><input aria-label={'选择 '+context(c)+' '+c.issue} type="checkbox" disabled={locked||!canAssign(c)||(!keys.includes(c.key)&&keys.length>=100)} checked={keys.includes(c.key)} onChange={e=>{if(keys.length===1&&!e.target.checked){if(guard())clearSelection();return;}setOwner('');setKeys(e.target.checked?[...keys,c.key]:keys.filter(k=>k!==c.key));}}/></td>
      <td><strong>{c.kind==='stock'?(c.scope.channel?c.scope.channel+' 份额':'千易库存'):labels[c.kind]||'来源核对'}</strong><span className={'closure-flag '+c.tier}>{tierLabels[c.tier]}</span><p>{c.issue||'来源待复查'}</p><small>{context(c)}</small></td>
      <td>{isFiling?'按需维护':c.awaitingRecheck?'来源已补齐，待复查':c.sourceChanged?'来源变化，待复查':states[c.state]}{c.evidence&&<small className="closure-evidence">{c.evidence}</small>}{!isLocal(c)&&c.state==='recheck'&&<small>{['stock','daily'].includes(c.kind)?'待千易来源复查':'按原单核定结果更新'}</small>}</td>
      <td>{isFiling?'—':c.needsTransfer?'待转派':data.users.find(u=>u.id===c.ownerId)?.name||'未分配'}{!isFiling&&<small className={c.overdue?'is-overdue':''}>{c.overdue?'已逾期 · ':''}{c.reviewDate||'—'}</small>}</td>
      <td>{c.action?.href?<a className="btn" target="_blank" rel="noopener noreferrer" href={c.action.href}>{c.action.label} ↗</a>:c.action?.label}</td></tr>)}
      </tbody>;
     })}
    </table>{!data.items.length&&!loading&&<div className="closure-empty"><Icon name="business-actions"/><strong>{filtered?'没有符合筛选条件的记录':isFiling?'暂时没有需要补充的资料':'该分类已处理完毕'}</strong>{filtered&&<button className="closure-clear" type="button" onClick={()=>change(()=>reset(tier))}>重置筛选</button>}</div>}</div>
    <div className="closure-toolbar closure-pagination"><span>第 {data.page} / {data.pages} 页</span><button className="btn" disabled={page===1||locked} onClick={()=>change(()=>{},page-1)}>上一页</button><button className="btn" disabled={page>=data.pages||locked} onClick={()=>change(()=>{},page+1)}>下一页</button></div>
    </div>
    <div className="closure-links">{canSync&&<a href="/?page=connections">千易库存与同步</a>}<a href="/?page=operating-finance">店铺成本与核定</a><a href="/?page=cost-profit&view=finance">平台结算与关账</a><a href="/?page=execution-finance">提现与银行到账</a><a href="/?page=wholesale">批发报价与应收</a></div>
   </>}
  </>}
 </section>;
}
