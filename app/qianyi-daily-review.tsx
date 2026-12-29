'use client';
import {useEffect,useRef,useState} from 'react';
type Totals={qty:number;amount:number|null};
type Diff={oldId:string;oldQty:number;newQty:number;reversed:boolean;rows:{shopId:string|null;sku:string;currency:string;before:Totals;after:Totals}[]};
type Shop={id:string;name:string};
type Batch={business_date:string;site:string;channel:string;status:string;issue:string};
type Candidate={date:string;site:string;channel:string;fingerprint:string;next:string;requestId?:string;lines:number;reason?:string};
type Proposal=Candidate&{token:string;difference:Diff};
type Review=Batch&{id:string;blocker?:string;applicant:string;evidence:string;difference:Diff;decision?:string;new_id?:string};
type DailyRecheck={at:string;dates:string[];checked:number;linked:number;remaining:number;errors:number;
 details:{date:string;site:string;channel:string;linked:boolean;reason:string}[]};
type Model={admin?:boolean;configured?:boolean;canRequest?:boolean;canReview?:boolean;batches?:Batch[];dailyReplacements?:Review[];reviewCandidates?:Candidate[];shops?:Shop[];running?:boolean;
 settings?:{sync_enabled?:boolean|number;import_enabled?:boolean|number;stock_source?:string}|null;dailyRecheck?:DailyRecheck|null};
type Act=(p:Record<string,unknown>)=>Promise<boolean>;
function Comparison({diff,shops}:{diff:Diff;shops:Shop[]}){
 return <><p>{diff.reversed?'已冲销':'上版'} {diff.oldQty} 件 → 新版 {diff.newQty} 件 · 原单 {diff.oldId}</p>
 {diff.rows.length?<div className="qy-table"><table><thead><tr><th>店铺</th><th>SKU</th><th>件数</th><th>原币金额</th></tr></thead>
 <tbody>{diff.rows.map((r,i)=><tr key={i}><td>{shops.find(s=>s.id===r.shopId)?.name||r.shopId||'历史团队日报'}</td><td>{r.sku}</td><td>{r.before.qty} → {r.after.qty}</td><td>{r.before.amount??'待核'} → {r.after.amount??'待核'} {r.currency}</td></tr>)}</tbody></table></div>:<p>分店汇总无变化，请核对订单明细或冲销原因。</p>}</>;
}
const batchKey=(date:string,site:string,channel:string)=>`QIANYI:${date}:${site}:${channel}`;
const keyOf=(r:Batch)=>batchKey(r.business_date,r.site,r.channel);
const labels:Record<string,string>={review:'待核对',preview:'待接管',imported:'已入日报',pending:'待复核',approved:'已替代',rejected:'已退回',stale:'已失效'};
function locate(el:HTMLElement|null){
 if(!el)return;
 for(let node:HTMLElement|null=el;node;node=node.parentElement)if(node instanceof HTMLDetailsElement)node.open=true;
 el.scrollIntoView({block:'center'});el.focus({preventScroll:true});
}
type Props={data:Model;busy:boolean;act:Act;manage:boolean;initialReviewId?:string;initialBatchId?:string};
function DailyRecheckPanel({data,busy,act,reviewCount,showReviews}:Pick<Props,'data'|'busy'|'act'>&{reviewCount:number;showReviews:()=>void}){
 const {settings,dailyRecheck:result}=data;
 const blocked=!data.configured?'请先配置千易接口。':!settings?.import_enabled?'需先在「自动同步设置」开启日报接管。':
  settings.stock_source!=='qianyi'?'仅在千易为实物库存来源时可用。':'';
 const scheduled=!blocked&&!!settings?.sync_enabled;
 const outstanding=result?.details.filter(d=>!d.linked)||[];
 return <section className="qy-recheck" aria-label="自动核对千易日报">
  <div className="qy-recheck-head">
   <div><strong>自动核对千易日报</strong> <span className={'qy-state '+(scheduled?'ready':'')}>{scheduled?'每 6 小时':'定时核对未开启'}</span></div>
   <div className="qy-recheck-buttons">
    {reviewCount>0&&<button type="button" className="btn" onClick={showReviews}>查看当前待核 · {reviewCount} 组</button>}
    <button type="button" className="btn primary" disabled={busy||!!blocked||!reviewCount} onClick={()=>void act({action:'recheckDaily'})}>重读并核对待核日报</button>
   </div>
  </div>
  <p>每轮从近 90 天的待核日报中选取最多 7 个发货日，不受页面筛选影响。只关联完全一致的原单，不改销量和库存。有差异的留待核对。</p>
  {blocked?<p>{blocked}</p>:data.running?<p role="status">千易后台任务运行中，完成后自动刷新。</p>:!reviewCount&&<p>当前没有待核日报。</p>}
  {result&&<><p role="status">上次核对 · <time dateTime={result.at}>{new Date(result.at).toLocaleString('zh-CN',{hour12:false})}</time> · {result.dates.length} 个发货日 · 核对 {result.checked} 组 · <strong>自动关联 {result.linked} 组</strong> · 仍待核 {result.remaining} 组
   {result.errors>0&&<span className="qy-state warn">异常 {result.errors} 项，请查看同步记录</span>}</p>
   {outstanding.length>0&&<details><summary>查看上次未关联原因</summary>
    <ul>{outstanding.map(d=><li key={batchKey(d.date,d.site,d.channel)}><strong>{d.date} · {d.site} {d.channel}</strong> {d.reason}</li>)}</ul>
   </details>}</>}
 </section>;
}
export default function DailyReview({data,busy,act,manage,initialReviewId='',initialBatchId=''}:Props){
 const [proposal,setProposal]=useState<Proposal|null>(null),[association,setAssociation]=useState<Candidate|null>(null);
 const [error,setError]=useState(''),[loading,setLoading]=useState(false),[evidence,setEvidence]=useState('');
 const [status,setStatus]=useState(''),[limit,setLimit]=useState(20),[query,setQuery]=useState(initialBatchId);
 const [selected,setSelected]=useState(initialReviewId);
 const target=useRef<HTMLElement|null>(null),editor=useRef<HTMLDivElement>(null),summary=useRef<HTMLElement>(null);
 const requests=data.dailyReplacements||[],pending=requests.filter(r=>r.status==='pending'),batches=data.batches||[];
 const active=association||proposal;
 const reviewCount=batches.filter(b=>b.status==='review').length;
 const candidates=new Map((data.reviewCandidates||[]).map(c=>[batchKey(c.date,c.site,c.channel),c]));
 const source=active&&candidates.get(batchKey(active.date,active.site,active.channel));
 const changed=active&&(source?.fingerprint!==active.fingerprint||source?.next!==active.next);
 const disabled=!!(busy||loading||data.running);
 const search=query.trim().toLowerCase();
 const rows=batches.filter(b=>(!status||b.status===status)&&(search.startsWith('qianyi:')?
  keyOf(b).toLowerCase()===search:[b.business_date,b.site,b.channel,b.issue].join(' ').toLowerCase().includes(search)));
 useEffect(()=>{if(selected||initialBatchId)locate(target.current);},[selected,initialBatchId]);
 useEffect(()=>{if(active||error)locate(editor.current);},[active,error]);
 async function compare(c:Candidate){
  setError('');setLoading(true);setEvidence('');
  try{
   const {date,site,channel,fingerprint}=c;
   const res=await fetch('/api/qianyi',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({date,site,channel,fingerprint,action:'previewDaily'})});
   const value=await res.json();if(!res.ok)throw Error(value.error||'核对失败');
   setProposal({...c,...value});
  }catch(e){setError(`${c.date} · ${c.site} ${c.channel} · ${(e as Error).message}`);}finally{setLoading(false);}
 }
 function clear(){setProposal(null);setAssociation(null);setError('');setEvidence('');}
 function submit(c:Candidate){
  const {date,site,channel,fingerprint}=c;
  void act({date,site,channel,fingerprint,evidence,confirmed:true,...(proposal?{action:'requestDaily',token:proposal.token}:{action:'reconcileDaily'})})
   .then(ok=>{if(ok)clear();});
 }
 function action(b:Batch){
  const c=candidates.get(keyOf(b)),id=c?.requestId||pending.find(r=>keyOf(r)===keyOf(b))?.id;
  const ready=manage&&data.admin;
  const jump=id&&<button className="btn" onClick={()=>{if(selected===id)locate(target.current);else setSelected(id);}}>查看待复核申请</button>;
  if(c?.next==='refresh')return <>{c.reason} · {ready?<button className="btn" disabled={!data.configured||disabled||!!active}
   onClick={()=>void act({action:'sync',date:b.business_date})}>重读该发货日</button>:'请管理员重读该发货日'} {jump}</>;
  if(jump)return jump;
  if(c?.next==='compare')return <button className="btn" disabled={disabled||!!active} onClick={()=>void compare(c)}>比对分店差异</button>;
  if(c?.next==='associate')return ready?<button className="btn" disabled={disabled||!!active} onClick={()=>{clear();setAssociation(c);}}>核对已有日报</button>:'请管理员核对已有日报';
  return c?.reason&&c.reason!==b.issue?c.reason:null;
 }
 return <>
 {manage&&data.admin&&<DailyRecheckPanel data={data} busy={disabled||!!active} act={act} reviewCount={reviewCount}
  showReviews={()=>{setStatus('review');setQuery('');setLimit(20);locate(summary.current);}}/>}
 {(data.canRequest||data.canReview)&&<details className="qy-matching" open={!!selected||pending.length>0}>
  <summary>日报版本替代 · 待财务复核 {pending.length} 笔</summary>
  {selected&&!requests.some(r=>r.id===selected)&&<p tabIndex={-1} ref={el=>{target.current=el;}} role="status">当前清单未返回这笔申请，请核对原待办编号或刷新。</p>}
  {requests.map(r=><details key={r.id} open={selected===r.id}>
   <summary ref={el=>{if(selected===r.id)target.current=el;}} data-entity-id={r.id}>{r.business_date} · {r.site} {r.channel} · {labels[r.status]||r.status}</summary>
   <p>{r.applicant} · {r.evidence}</p><Comparison diff={r.difference} shops={data.shops||[]}/>
   {r.decision&&<p>{r.decision} {r.new_id&&' · 新单 '+r.new_id}</p>}
   {r.blocker&&<p className="qy-error">{r.blocker}</p>}
   {r.status==='pending'&&data.canReview&&<form className="qy-config" onSubmit={e=>{
    e.preventDefault();const evidence=String(new FormData(e.currentTarget).get('evidence')||'');
    const action=((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value;
    if(action)void act({action,id:r.id,evidence,confirmed:true});
   }}>
    <label>独立复核依据<input required name="evidence" minLength={5} maxLength={1000}/></label>
    <button className="btn" disabled={disabled} value="reject">退回</button>
    <button className="btn primary" disabled={disabled||!!r.blocker} value="approve">确认替代 · 不重复扣库存</button></form>}</details>)}
 </details>}
 <details className="qy-matching" open={!manage||!!initialBatchId}>
  <summary ref={summary}>销售日报 · 最近 {batches.length} 组 · 待核对 {reviewCount} 组</summary>
  <div className="qy-actions">
   <label>日报状态<select value={status} onChange={e=>{setStatus(e.target.value);setLimit(20);}}>
    <option value="">全部</option>{['review','imported','preview'].map(s=><option key={s} value={s}>{labels[s]} · {batches.filter(b=>b.status===s).length}</option>)}</select></label>
   <label>查找日报<input type="search" value={query} placeholder="日期、站点、平台或问题" onChange={e=>{setQuery(e.target.value);setLimit(20);}}/></label>
   {(status||query)&&<button className="btn" onClick={()=>{setStatus('');setQuery('');setLimit(20);}}>清除筛选</button>}
  </div>
  {(error||active)&&<div ref={editor} tabIndex={-1} className="qy-config">
   {error&&<p className="qy-error" role="alert">{error}</p>}
   {active&&<><h3>{active.date} · {active.site} {active.channel}</h3>
    {proposal?<Comparison diff={proposal.difference} shops={data.shops||[]}/>:<p>关联 {active.lines} 条店铺订单来源，SKU、数量与原币金额需完全一致。保留原日报，不重复扣库。</p>}
    {changed&&<p role="alert">来源状态已变化，请取消后重新核对。</p>}
    <label>{proposal?'变更依据':'逐店核对依据'}<input value={evidence} placeholder="至少 5 个字" maxLength={1000} onChange={e=>setEvidence(e.target.value)}/></label>
    <button className="btn primary" disabled={disabled||!!changed||evidence.trim().length<5} onClick={()=>submit(active)}>{proposal?'申请独立复核':'确认核对并关联'}</button></>}
   <button className="btn" disabled={busy} onClick={clear}>取消</button></div>}
  <div className="qy-table"><table><thead><tr><th>发货日期</th><th>站点 / 平台</th><th>状态</th><th>核对事项</th></tr></thead>
   <tbody>{rows.slice(0,limit).map(b=><tr key={keyOf(b)} tabIndex={-1} data-entity-id={keyOf(b)}
    ref={el=>{if(!selected&&initialBatchId===keyOf(b))target.current=el;}}>
    <td>{b.business_date}</td><td>{b.site} · {b.channel}</td>
    <td><span className={'qy-state '+(b.status==='review'?'warn':b.status==='imported'?'ready':'')}>{labels[b.status]||b.status}</span></td>
    <td>{b.issue||(b.status==='imported'?'已按实际发货进入销售日报':'等待接管')}{b.status==='review'&&<div>{action(b)}</div>}</td>
   </tr>)}
   {!rows.length&&<tr><td colSpan={4} tabIndex={-1} ref={el=>{if(!selected)target.current=el;}}>
    {initialBatchId&&query===initialBatchId&&!status?'当前清单未返回这组日报，请核对发货日和站点。':!batches.length?'首次读取后显示核对结果。':'暂无符合条件的日报'}</td></tr>}</tbody></table></div>
  {rows.length>limit&&<button className="btn" onClick={()=>setLimit(n=>n+20)}>继续显示历史日报</button>}
 </details></>;
}
