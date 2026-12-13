'use client';

type Owner={id:string;name:string;kind:string};
type Rule={id:string;owner_id:string|null;owner_name:string;actor_id:string;actor_name:string;
 reviewer_name:string;status:string;revision:number;evidence:string;review_reason:string;created_at:string};
type Slot={id:string;scope:string;site:string;warehouseName:string;channel:string;sourceCount:number;unresolved:number;
 active?:Rule;pending?:Rule;history:Rule[];revision:number;registry:string;block:string;observed:string[];
 status:string;activeIssue:string;pendingIssue:string};
export type Draft={action:string;slot:Slot;ownerId:string;singleOwnerConfirmed:boolean;disable:boolean;evidence:string;reason:string};
const scopes:Record<string,string>={exclusive:'千易 · 整仓',supplier:'工厂 · 供应商货权',company:'工厂 · 公司货权'};
const statuses:Record<string,string>={pending:'待复核',active:'已启用',mixed:'混合货权',conflict:'已暂停',unset:'未启用'};
const reviewStatus:Record<string,string>={approved:'已核定',pending:'待复核',rejected:'已驳回'};
const title=(s:Slot)=>[s.site,s.warehouseName,s.channel].filter(Boolean).join(' · ');
const owner=(r:Rule)=>r.owner_id?r.owner_name:'停用规则';
export function WarehouseRules({rows,canMap,canReview,userId,busy,open,viewSources,hasOwners}:{
 rows:Slot[];canMap:boolean;canReview:boolean;userId:string;busy:boolean;open:(draft:Draft)=>void;
 viewSources:(key:string)=>void;hasOwners:boolean}){
 function start(slot:Slot,action:string,disable=false){
  open({slot,action,disable,ownerId:'',singleOwnerConfirmed:false,evidence:'',reason:''});
 }
 return <>
  <p className="wl-note">单一货权按仓维护，复核后自动匹配。混合货权按批次登记，缺少真实批次的保留在资料维护。</p>
  <div className="table-wrap"><table className="wl-rules">
   <thead><tr><th>仓库 / 范围</th><th>有货来源</th><th>适用主体</th><th>状态 / 依据</th><th>操作</th></tr></thead>
   <tbody>{rows.map(s=><tr key={s.id}>
    <td><strong>{title(s)}</strong><small>{scopes[s.scope]}</small></td>
    <td><button type="button" className="wl-inline" onClick={()=>viewSources(s.id)}>{s.sourceCount} 项</button>{s.status==='mixed'&&s.unresolved>0&&<small>{s.unresolved} 项待补批次</small>}</td>
    <td>{s.active?.owner_id?s.active.owner_name:'—'}
     {s.pending&&<small>申请 · {owner(s.pending)}</small>}
    </td>
    <td><span className={'wl-state '+s.status}>{statuses[s.status]}</span>
     {(s.activeIssue||s.pendingIssue||s.block)&&<small>{s.activeIssue||s.pendingIssue||s.block}</small>}
     {s.history.length>0&&<details><summary>查看记录 · {s.history.length}</summary>{s.history.map(r=><div key={r.id}>
      <strong>V{r.revision} · {reviewStatus[r.status]} · {owner(r)}</strong>
      <p>{r.actor_name} · {r.created_at.slice(0,10)} · {r.evidence}</p>
      {r.review_reason&&<p>{r.reviewer_name} · {r.review_reason}</p>}
     </div>)}</details>}
    </td>
    <td>{s.pending?(canReview&&s.pending.actor_id!==userId?
     <button className="btn" disabled={busy} onClick={()=>start(s,'ruleReview')}>复核规则</button>:
     <small>待另一位管理员或总部财务复核</small>):
     canMap&&<div className="wl-actions">
      {hasOwners&&!s.block&&<button className="btn" disabled={busy} onClick={()=>start(s,'ruleSubmit')}>{s.active?.owner_id?'调整':'设定'}归属</button>}
      {s.active?.owner_id&&<button className="wl-inline" disabled={busy} onClick={()=>start(s,'ruleSubmit',true)}>申请停用</button>}
     </div>}
    </td>
   </tr>)}</tbody>
  </table></div>
 </>;
}
export function WarehouseRuleForm({draft,owners,busy,update,act}:{draft:Draft;owners:Owner[];busy:boolean;
 update:(key:string,value:unknown)=>void;act:(payload:Record<string,unknown>,message:string)=>void}){
 const {slot:s,ownerId,disable,evidence,reason,singleOwnerConfirmed}=draft;
 const request={action:draft.action,slotId:s.id,registry:s.registry,revision:s.revision};
 const proposed=s.pending;
 const choices=owners.filter(o=>(s.scope==='exclusive'||o.kind===s.scope)&&(!s.observed.length||s.observed.includes(o.id)));
 const review=(decision:string)=>act({...request,id:proposed?.id,decision,reason},decision==='approve'?'规则已复核，按最新来源重新匹配':'已退回，保留原规则');
 return <>
  <p><strong>{title(s)}</strong> · {scopes[s.scope]} · 当前有货 {s.sourceCount} 项</p>
  <p className="wl-note">核定后适用于该范围的当前及后续库存。手工核定的批次优先，规则不改变实物数量。</p>
  {draft.action==='ruleReview'&&proposed?<>
   <p>{proposed.actor_name} 申请 · {owner(proposed)} · {proposed.evidence}</p>
   {!!s.pendingIssue&&<p className="notice warn">{s.pendingIssue}</p>}
   <label>复核依据<textarea value={reason} onChange={e=>update('reason',e.target.value)}/></label>
   <div className="wl-actions">
    <button className="btn" disabled={busy||!reason.trim()} onClick={()=>review('reject')}>退回</button>
    <button className="btn primary" disabled={busy||!reason.trim()||!!s.pendingIssue} onClick={()=>review('approve')}>{proposed.owner_id?'核定归属':'核定停用'}</button>
   </div>
  </>:<>
   {disable?<p>申请停用当前规则 · {s.active?.owner_name}</p>:<>
    <label>货权主体<select value={ownerId} onChange={e=>{update('ownerId',e.target.value);update('singleOwnerConfirmed',false);}}>
     <option value="">请选择</option>{choices.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
    </select></label>
    {!choices.length&&<p>尚无匹配主体，请管理员或总部财务先登记对应的公司或供应商。</p>}
    <label className="wl-check"><input type="checkbox" checked={singleOwnerConfirmed} onChange={e=>update('singleOwnerConfirmed',e.target.checked)}/>已核实该范围内所有商品仅归此主体</label>
   </>}
   <label>{disable?'停用':'归属'}依据<textarea value={evidence} onChange={e=>update('evidence',e.target.value)}/></label>
   <button className="btn primary" disabled={busy||!evidence.trim()||(!disable&&(!ownerId||!singleOwnerConfirmed))}
    onClick={()=>act({...request,ownerId,singleOwnerConfirmed,disable,evidence},'规则已提交，等待独立复核')}>提交复核</button>
  </>}
 </>;
}
