"use client";
import {useEffect,useRef,useState} from 'react';
import TableImport,{type ImportRow as Row} from './table-import';
import DispatchNoticeImport from './dispatch-notice-import';
import SkuLabel from './sku-label';
import {useDirtyGuard} from './workspace-hooks';
import {workspaceUrl} from '../lib/workspace-model.mjs';
import './transport-import.css';

type Act=(action:string,payload:Row,success:string,onError?:(message:string)=>void)=>Promise<Row|null>;
type Props={act:Act;busy:boolean;role:string;onClose:()=>void;onCreated:(id:string)=>void;initialAllocation?:boolean;initialReview?:boolean;initialReviewId?:string};
type Mode='standard'|'offline';
type Issue={row:number;message:string;owner?:string;page?:'fulfillment'|'batches';
 orders?:{orderRef:string;available:number;quota:number;seriesName?:string;month?:string}[];warehouses?:string[];packingNos?:string[]};
type Preview={ok:boolean;sourceKey:string;totalQty:number;rows:Row[];errors:Issue[]};
type Draft={fileName:string;original:Row[];rows:Row[]};
type Field='orderRef'|'warehouseName'|'packingNo';
const fields:Field[]=['orderRef','warehouseName','packingNo'];
const labels={orderRef:'采购订单号',warehouseName:'目的仓',packingNo:'装箱单号'};
const emptyForm={batchNo:'',carrierName:'',containerNo:'',billNo:'',shippedDate:'',evidenceRef:'',reason:''};
const fmt=(n:number)=>n.toLocaleString('zh-CN');
const messageOf=(e:unknown)=>e instanceof Error?e.message:'读取失败，请重试。';

async function query(payload:Row,signal?:AbortSignal){
 const r=await fetch('/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:signal||AbortSignal.timeout(30000)});
 const data=await r.json();
 if(!r.ok)throw Error(data.error||'读取失败，请重试。');
 return data;
}

async function downloadReference(catalog:Row){
 const X=await import('xlsx'),book=X.utils.book_new();
 const orders:unknown[][]=[['采购订单号','SKU','站点','渠道','目的仓','剩余份额','订单可发','装箱单号']];
 for(const o of catalog.orders)for(const i of o.available||[])for(const a of i.allocations||[])
  orders.push([o.orderRef||o.document?.number||o.id,i.sku,a.site,a.channel,'',a.qty,i.available,'']);
 const packed=catalog.notices.filter((n:Row)=>n.status==='confirmed'&&n.approval_status==='approved'&&!n.transport_batch_id&&!n.historicalClosedAt)
  .flatMap((n:Row)=>{
   const quantities=new Map<string,number>();
   for(const r of n.packing?.rows||[])quantities.set(r.itemId,(quantities.get(r.itemId)||0)+Number(r.qty));
   const warehouse=catalog.warehouses.find((w:Row)=>w.id===n.warehouse_id)?.name||'';
   return Array.from(quantities,([itemId,qty])=>[n.order_ref,n.items.find((i:Row)=>i.itemId===itemId)?.sku,n.site,n.channel,warehouse,qty,n.packing_no]);
  });
 X.utils.book_append_sheet(book,X.utils.aoa_to_sheet(orders),'订单参考');
 X.utils.book_append_sheet(book,X.utils.aoa_to_sheet([['站点','渠道','目的仓'],...catalog.warehouses.map((w:Row)=>[w.site,w.channel,w.name])]),'仓库');
 X.utils.book_append_sheet(book,X.utils.aoa_to_sheet([['采购订单号','SKU','站点','渠道','目的仓','数量','装箱单号'],...packed]),'已复核装箱');
 X.writeFile(book,'海运导入-系统匹配参考.xlsx');
}

// Multiple checks may flag the same spreadsheet row. Offer each field once, never pick the first of several matches.
function suggestions(issues:Issue[],offline:boolean){
 const choices:Record<Field,Map<string,string>>={orderRef:new Map(),warehouseName:new Map(),packingNo:new Map()};
 for(const issue of issues){
  for(const o of issue.orders||[])choices.orderRef.set(o.orderRef,[o.orderRef,o.seriesName,o.month,`可发 ${fmt(o.available)} 件`,`份额 ${fmt(o.quota)} 件`].filter(Boolean).join(' · '));
  for(const name of issue.warehouses||[])choices.warehouseName.set(name,name);
  if(!offline)for(const no of issue.packingNos||[])choices.packingNo.set(no,no);
 }
 return choices;
}

function IssueList({draft,errors,offline,locked,onEdit}:{draft:Draft;errors:Issue[];offline:boolean;locked:boolean;onEdit:(rows:Row[])=>void}){
 const groups=new Map<number,Issue[]>(),source=new Map(draft.original.map(r=>[r._row,r]));
 for(const issue of errors){
  if(!groups.has(issue.row))groups.set(issue.row,[]);
  groups.get(issue.row)!.push(issue);
 }
 const problems=draft.rows.filter(row=>groups.has(row._row));
 const candidates=new Map(problems.map(row=>[row._row,suggestions(groups.get(row._row)!,offline)]));
 const unique=new Map<number,Row>();
 for(const row of problems){
  const choices=candidates.get(row._row)!;
  for(const key of fields){
   const [value]=choices[key].keys();
   // Respect manual choices, including corrections made on an earlier pass.
   if(choices[key].size===1&&value&&row[key]!==value&&row[key]===source.get(row._row)?.[key])
    unique.set(row._row,{...unique.get(row._row),[key]:value});
  }
 }
 const describe=(issue:Issue,i:number)=><p className="ti-reason" key={i}>{issue.message}
  {issue.owner&&<span> · 处理人 {issue.owner}</span>}
  {issue.page&&<a target="_blank" rel="noopener noreferrer" href={workspaceUrl({page:issue.page})}>{issue.page==='fulfillment'?'查看采购与装箱':'查看海运批次'} ↗</a>}
 </p>;
 return <>
  <div className="ti-toolbar">
   <strong role="alert">整批未导入 · {errors.length} 处问题</strong>
   {unique.size>0&&<button className="btn" type="button" disabled={locked} onClick={()=>onEdit(draft.rows.map(r=>unique.has(r._row)?{...r,...unique.get(r._row)}:r))}>应用唯一建议（{unique.size} 行）</button>}
  </div>
  {errors.filter(e=>!e.row||!source.has(e.row)).map(describe)}
  {!!problems.length&&<>
   <p>请按原始凭据核对。修改只影响本次导入，重新匹配通过后才能提交。</p>
   <div className="ti-issues">{problems.map(row=>{
    const original=source.get(row._row)!,choices=candidates.get(row._row)!;
    return <article key={row._row}>
     <div className="ti-line"><strong>第 {row._row} 行</strong><SkuLabel sku={row.sku}/><span>{row.site} · {row.channel} · {fmt(row.qty)} 件</span></div>
     {groups.get(row._row)!.map(describe)}
     <div className="ti-fields">{fields.map(key=>{
      const current=row[key]??'',first=original[key]??'',name=offline&&key==='packingNo'?'外部装箱单号':labels[key];
      const edit=(v:string)=>onEdit(draft.rows.map(r=>r._row===row._row?{...r,[key]:v}:r));
      const aria=`第 ${row._row} 行${name}`;
      return <label key={key}><span>{name}{current!==first&&<small>原值 {first||'空白'}</small>}</span>
       {choices[key].size?<select aria-label={aria} value={current} disabled={locked} onChange={e=>edit(e.target.value)}>
        {!choices[key].has(first)&&<option value={first}>{first||'请选择'}（原值）</option>}
        {current!==first&&!choices[key].has(current)&&<option value={current}>{current||'空白'}</option>}
        {Array.from(choices[key],([value,label])=><option key={value} value={value}>{label}</option>)}
       </select>:<input aria-label={aria} value={current} disabled={locked} maxLength={key==='warehouseName'?120:100} onChange={e=>edit(e.target.value)}/>}
       {choices[key].size===1&&<small>建议 {Array.from(choices[key].values())[0]}</small>}
      </label>;
     })}</div>
    </article>;
   })}</div>
  </>}
 </>;
}

function OrderSummary({rows,totalQty,original=[]}:{rows:Row[];totalQty:number;original?:Row[]}){
 const orders=new Map<string,Row[]>(),source=new Map(original.map(r=>[r._row,r]));
 for(const row of rows){
  if(!orders.has(row.orderRef))orders.set(row.orderRef,[]);
  orders.get(row.orderRef)!.push(row);
 }
 return <div className="ti-orders">
  <strong>{orders.size} 张采购单 · {rows.length} 行 · 共 {fmt(totalQty)} 件</strong>
  {Array.from(orders,([orderRef,lines])=>{
   const packingNos=[...new Set(lines.map(r=>r.packingNo).filter(Boolean))];
   return <details key={orderRef} open={orders.size===1}>
    <summary><strong>{orderRef}</strong> · {lines.length} 行 · {fmt(lines.reduce((n,r)=>n+r.qty,0))} 件
     {!!packingNos.length&&<span>装箱单 {packingNos.join('、')}</span>}
    </summary>
    {lines.map((r,i)=>{
     const file=source.get(r._row),changes=file?fields.filter(k=>(file[k]??'')!==(r[k]??'')):[];
     return <div className="ti-line" key={i}>
      {r._row&&<span>第 {r._row} 行</span>}<SkuLabel sku={r.sku}/><span>{r.site} · {r.channel} · {r.warehouseName}</span>
      {packingNos.length>1&&<span>{r.packingNo}</span>}<strong>{fmt(r.qty)} 件</strong>
      {changes.length>0&&<small>{changes.map(k=>`${labels[k]} ${file![k]||'空白'} → ${r[k]||'空白'}`).join('，')}</small>}
     </div>;
    })}
   </details>;
  })}
 </div>;
}

const statusNames:Record<string,string>={pending:'待审核',approved:'已批准',rejected:'已退回',withdrawn:'已撤回'};
type Decision='approve'|'reject'|'withdraw';
const actions={approve:'批准并生成海运批次',reject:'退回补录',withdraw:'撤回申请'};

function OfflineReview({act,busy,role,onCreated,notice,initialReviewId}:{notice:string}&Pick<Props,'act'|'busy'|'role'|'onCreated'|'initialReviewId'>){
 const [requests,setRequests]=useState<Row[]|null>(null),[revision,setRevision]=useState(0);
 const [error,setError]=useState(''),[message,setMessage]=useState(notice);
 const [selected,setSelected]=useState<{id:string;decision:Decision}|null>(null),[reviewNote,setReviewNote]=useState('');
 const guard=useRef(false),target=useRef<HTMLDetailsElement>(null);
 const [expanded,setExpanded]=useState(initialReviewId);
 useEffect(()=>{if(requests&&initialReviewId)target.current?.scrollIntoView({block:'start'});},[requests,initialReviewId]);
 useDirtyGuard(Boolean(selected&&reviewNote.trim()));
 useEffect(()=>{
  const controller=new AbortController();
  query({action:'listOfflineTransport'},controller.signal).then(d=>{
   if(!controller.signal.aborted)setRequests(d.requests);
  }).catch(e=>{if(!controller.signal.aborted)setError(messageOf(e));});
  return ()=>controller.abort();
 },[revision]);
 function refresh(){
  setSelected(null);setReviewNote('');setError('');setRequests(null);setRevision(v=>v+1);
 }
 function begin(id:string,decision:Decision){
  if(selected&&reviewNote.trim()&&!window.confirm('切换申请会清空本次审核意见，是否继续？'))return;
  setSelected({id,decision});setReviewNote('');setError('');
 }
 async function submit(req:Row,decision:Decision){
  if(guard.current||expanded!==req.id||busy||req.status!=='pending'||(decision==='withdraw'?!req.canWithdraw:!req.canReview||reviewNote.trim().length<4))return;
  guard.current=true;setError('');setMessage('');
  try{
   const text=decision==='approve'?'补录已批准，海运批次已生成。':decision==='reject'?'补录已退回。':'补录申请已撤回。';
   const result=await act('reviewOfflineTransport',{id:req.id,decision,reviewNote:reviewNote.trim()},text,setError);
   if(result){setMessage(`${req.batchNo} · ${text}`);refresh();}
  }catch(e){setError(messageOf(e));}finally{guard.current=false;}
 }
 return <section id="offline-transport-review" aria-label="线下补录记录">
  <div className="ti-toolbar"><strong>{role==='管理员'?'全部补录申请':'我的补录申请'}{requests&&` · ${requests.filter(r=>r.status==='pending').length} 笔待审核`}</strong>
   <button type="button" className="btn" disabled={busy||(!requests&&!error)} onClick={()=>{if(!selected||!reviewNote.trim()||window.confirm("刷新会清空本次审核意见，是否继续？"))refresh();}}>刷新记录</button>
  </div>
  {message&&<p className="notice info" role="status">{message}</p>}
  {error&&<p className="notice error" role="alert">{error}</p>}
  {!requests&&!error&&<p role="status">正在读取补录记录…</p>}
  {requests?.length===0&&<p>暂无补录申请。</p>}
  {requests&&initialReviewId&&!requests.some(r=>r.id===initialReviewId)&&<p className="notice warn">当前列表没有这笔申请，请刷新记录或核对账号。</p>}
  {requests?.slice().sort((a,b)=>Number(b.id===initialReviewId)-Number(a.id===initialReviewId)).map(req=><details className="ti-request" key={req.id}
   ref={req.id===initialReviewId?target:undefined} open={expanded===req.id}
   onToggle={e=>{if(e.currentTarget.open)setExpanded(req.id);else setExpanded(old=>old===req.id?undefined:old);}}>
   <summary><strong>{req.batchNo}</strong> · {statusNames[req.status]} · {req.submittedBy} · {fmt(req.totalQty)} 件<span>发货日 {req.shippedDate} · 装箱单 {req.packingNo}</span></summary>
   <p>{req.carrierName} · 柜号 {req.containerNo||'未填'} · 提单号 {req.billNo||'未填'}</p>
   <p>发货凭据 {req.evidenceRef} · 补录原因 {req.reason}</p>
   {expanded===req.id&&<OrderSummary rows={req.rows} totalQty={req.totalQty}/>}
   {req.reviewedBy&&<p>{req.reviewedBy} · {req.reviewNote||statusNames[req.status]}</p>}
   {req.batchId&&<button className="btn" type="button" disabled={busy} onClick={()=>onCreated(req.batchId)}>查看海运批次</button>}
   {expanded===req.id&&req.status==='pending'&&(selected&&selected.id===req.id?<form onSubmit={e=>{e.preventDefault();void submit(req,selected.decision);}}>
    {selected.decision==='approve'&&<p className="notice warn">请核对实际发货日期、凭据、订单和数量。批准后将登记实际出库日期并生成海运批次。供应链还需确认开船及预计到港时间，系统不会自动标记已开船或到仓。</p>}
    {selected.decision==='withdraw'?<p>确定撤回 {req.batchNo} 的补录申请？</p>:<div className="transport-form-grid"><label className="wide">审核意见（至少 4 个字）
     <textarea rows={2} value={reviewNote} disabled={busy} required minLength={4} maxLength={500} onChange={e=>setReviewNote(e.target.value)}/>
    </label></div>}
    <div className="transport-actions">
     <button type="button" className="btn" disabled={busy} onClick={()=>setSelected(null)}>取消</button>
     <button type="submit" className="btn primary" disabled={busy||(selected.decision!=='withdraw'&&reviewNote.trim().length<4)}>确认{actions[selected.decision]}</button>
    </div>
   </form>:<div className="transport-actions">
    {req.canWithdraw&&<button className="btn" type="button" disabled={busy} onClick={()=>begin(req.id,'withdraw')}>撤回申请</button>}
    {req.canReview&&(['reject','approve'] as const).map(decision=><button className={decision==='approve'?'btn primary':'btn'} type="button" key={decision} disabled={busy} onClick={()=>begin(req.id,decision)}>{actions[decision]}</button>)}
    {!req.canReview&&<span>等待其他管理员审核</span>}
   </div>)}
  </details>)}
 </section>;
}

export default function TransportImport({act,busy,role,onClose,onCreated,initialAllocation=false,initialReview=false,initialReviewId}:Props){
 const [catalog,setCatalog]=useState<Row|null>(null),[catalogError,setCatalogError]=useState(''),[revision,setRevision]=useState(0);
 const [draft,setDraft]=useState<Draft|null>(null),[preview,setPreview]=useState<Preview|null>(null);
 const [mode,setMode]=useState<Mode>('standard'),[allocation,setAllocation]=useState(initialAllocation),[review,setReview]=useState(initialReview);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[matching,setMatching]=useState(false);
 const [form,setForm]=useState(emptyForm),[changed,setChanged]=useState(false);
 const guard=useRef(false),result=useRef<HTMLDivElement>(null);
 const leave=useDirtyGuard(!!draft);
 const locked=busy||matching,offline=mode==='offline';
 const [today]=useState(()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10));
 const ready=!!draft&&!!preview?.ok&&!changed&&form.batchNo.trim().length>=3&&!!catalog?.carriers.some((c:Row)=>c.name===form.carrierName)&&
  (!offline||!!form.shippedDate&&form.shippedDate<=today&&form.evidenceRef.trim().length>=3&&form.reason.trim().length>=4);
 useEffect(()=>{
  if(review)return;
  const ctl=new AbortController();
  fetch('/api/factory-documents?mode=transport',{cache:'no-store',signal:ctl.signal}).then(async r=>{
   const data=await r.json();if(!r.ok)throw Error(data.error||'订单参考读取失败');return data;
  }).then(d=>{if(!ctl.signal.aborted){setCatalog(d);setCatalogError('');}})
   .catch(e=>{if(!ctl.signal.aborted)setCatalogError(messageOf(e));});
  return ()=>ctl.abort();
 },[revision,review]);
 useEffect(()=>{if(preview||error)result.current?.scrollIntoView({block:'start'});},[preview,error]);
 function invalidate(){
  setPreview(null);setChanged(false);setError('');
 }
 function reset(){
  invalidate();setDraft(null);setForm(emptyForm);
 }
 async function match(file:Draft){
  if(locked||guard.current)return false;
  guard.current=true;setMatching(true);setError('');setNotice('');
  try{
   const data:Preview=await query({action:'previewTransportImport',mode,rows:file.rows});
   if(data.ok?(!data.sourceKey||data.rows?.length!==file.rows.length):!data.errors?.length)throw Error('匹配结果不完整，请重新匹配。');
   setDraft(file);setPreview(data);setChanged(false);
   // This editor owns the parsed file from here on, including when rows need correction.
   return true;
  }catch(e){
   setDraft(file);setPreview(null);setError(messageOf(e));
   return true;
  }finally{guard.current=false;setMatching(false);}
 }
 async function submit(){
  if(locked||guard.current||!ready||!draft||!preview?.ok)return;
  guard.current=true;setError('');
  try{
   const {batchNo,carrierName,containerNo,billNo,shippedDate,evidenceRef,reason}=form;
   const payload={batchNo,carrierName,containerNo,billNo,rows:draft.rows,sourceKey:preview.sourceKey};
   const text='补录申请已提交，待其他管理员审核。尚未生成海运批次。';
   const saved=offline
    ?await act('submitOfflineTransport',{...payload,shippedDate,evidenceRef:evidenceRef.trim(),reason:reason.trim()},text,setError)
    :await act('importTransportBatch',payload,'海运批次已生成',setError);
   if(!saved){setPreview(null);return;}
   reset();
   if(offline){setNotice(`${batchNo} · ${text}`);setReview(true);}
   else onCreated(saved.batchId);
  }catch(e){setError(messageOf(e));setPreview(null);}finally{guard.current=false;}
 }
 const description=offline
  ?'仅用于线下已发货、没有系统装箱单且尚未建海运批次的货物。同一外部装箱单可包含多个采购订单，每行填写相同的外部装箱单号。'
  :'一份文件可合并多张已复核装箱单，每张单须包含全部 SKU 和实际数量。无装箱单的历史订单请单独导入，装箱单号留空。';
 return <section className="transport-editor ti-import" aria-label="海运一键导入">
  <header className="ti-toolbar">
   <h4>{allocation?'申请调整站点份额':'海运发货一键导入'}</h4>
   <div className="transport-actions">
    {!review&&<button className="btn" type="button" disabled={locked||!catalog} onClick={()=>{setAllocation(!allocation);invalidate();}}>{allocation?'返回海运导入':'调整站点份额'}</button>}
    <button type="button" className="btn" disabled={locked} onClick={()=>{if(leave())onClose();}}>关闭</button>
   </div>
  </header>
  {!review&&catalogError&&<p className="notice error" role="alert">{catalogError} <button className="btn" disabled={locked} type="button" onClick={()=>setRevision(v=>v+1)}>重新读取</button></p>}
  {allocation&&<>
   <p>通过发货通知申请调入其他站点的可用份额。在模板的「调出来源」列填写来源及件数，提交后由管理员审核。</p>
   {catalog&&<DispatchNoticeImport orders={catalog.orders} warehouses={catalog.warehouses} onClose={()=>setAllocation(false)}
    onDone={async message=>{invalidate();setRevision(n=>n+1);setAllocation(false);setNotice(message);}}/>}
  </>}
  {!allocation&&<div className="ti-tabs">
   {(['standard','offline'] as const).map(value=><button type="button" key={value} aria-pressed={!review&&mode===value} disabled={locked}
    onClick={()=>{if(value!==mode){setMode(value);invalidate();}setReview(false);setNotice('');}}>{value==='standard'?'常规发货':'线下已发货补录'}</button>)}
   <button type="button" aria-pressed={review} disabled={locked} onClick={()=>{if(!review){invalidate();setReview(true);setNotice('');}}}>{role==='管理员'?'补录记录与审核':'我的补录记录'}</button>
  </div>}
  {review&&<OfflineReview act={act} role={role} busy={locked} onCreated={id=>{if(leave())onCreated(id);}} notice={notice} initialReviewId={initialReviewId}/>}
  <div hidden={allocation||review}>
   <div className="ti-toolbar">
    <p>{offline?'匹配采购单 → 填写发货凭据 → 提交管理员审核':'匹配系统订单 → 核对分单明细 → 生成海运主批次'}</p>
    <button className="btn" type="button" disabled={!catalog||locked} onClick={()=>catalog&&downloadReference(catalog).catch(e=>setError(messageOf(e)))}>下载订单、仓库与装箱单参考</button>
   </div>
   {notice&&!review&&<p className="notice info" role="status">{notice}</p>}
   {!draft&&<TableImport kind="transport" busy={locked} description={description+' 采购订单号不确定可先留空，再选择系统推荐。任何一行不匹配，整批不导入。'}
    confirmLabel="匹配系统订单" onApply={(rows,meta)=>match({fileName:meta.fileName,rows,original:rows})} successMessage="已读取文件，尚未写入系统。"/>}
   <div ref={result} className="ti-result">
    {error&&<p role="alert" className="notice error">{error}</p>}
    {draft&&<>
     <div className="ti-toolbar">
      <span>{draft.fileName} · {draft.rows.length} 行</span>
      <button type="button" className="btn" disabled={locked} onClick={()=>{if(leave())reset();}}>更换文件</button>
     </div>
     {!preview&&<p>{description} 已保留明细，请重新匹配。</p>}
     {preview&&!preview.ok&&<IssueList draft={draft} errors={preview.errors} offline={offline} locked={locked} onEdit={rows=>{setDraft({...draft,rows});setChanged(true);}}/>}
     {!preview?.ok&&<div className="transport-actions">
      {draft.rows!==draft.original&&<button type="button" className="btn" disabled={locked} onClick={()=>{setDraft({...draft,rows:draft.original});invalidate();}}>恢复文件原值</button>}
      <button type="button" className="btn primary" disabled={locked} onClick={()=>void match(draft)}>{matching?'正在匹配…':'重新匹配'}</button>
      {changed&&<span role="status">已修改，等待重新匹配</span>}
     </div>}
     {preview?.ok&&<>
      <strong role="status">匹配通过 · 尚未提交</strong>
      <OrderSummary rows={preview.rows} totalQty={preview.totalQty} original={draft.original}/>
      <form onSubmit={e=>{e.preventDefault();void submit();}}>
       <div className="transport-form-grid">
        <label>海运主批次号<input required disabled={locked} minLength={3} maxLength={100} value={form.batchNo} placeholder="至少 3 个字符" onChange={e=>setForm({...form,batchNo:e.target.value})}/></label>
        <label>承运商<select required disabled={!catalog||locked} value={form.carrierName} onChange={e=>setForm({...form,carrierName:e.target.value})}>
         <option value="">请选择</option>{catalog?.carriers.map((c:Row)=><option key={c.name}>{c.name}</option>)}
        </select></label>
        <label>柜号（选填）<input maxLength={100} disabled={locked} value={form.containerNo} onChange={e=>setForm({...form,containerNo:e.target.value})}/></label>
        <label>提单号（选填）<input maxLength={100} disabled={locked} value={form.billNo} onChange={e=>setForm({...form,billNo:e.target.value})}/></label>
        {offline&&<>
         <label>实际发货日<input type="date" required disabled={locked} max={today} value={form.shippedDate} onChange={e=>setForm({...form,shippedDate:e.target.value})}/></label>
         <label>发货凭据编号<input required disabled={locked} minLength={3} maxLength={120} value={form.evidenceRef} placeholder="至少 3 个字符" onChange={e=>setForm({...form,evidenceRef:e.target.value})}/></label>
         <label className="wide">补录原因<textarea required disabled={locked} minLength={4} maxLength={500} value={form.reason} placeholder="至少 4 个字" onChange={e=>setForm({...form,reason:e.target.value})}/></label>
        </>}
       </div>
       {catalog&&!catalog.carriers.length&&<p className="notice warn">暂无可用承运商，请管理员先启用承运商并绑定海运账号。</p>}
       {offline&&<p>同一发货凭据只能补录一个批次，申请人不能自审。管理员批准后登记实际出库日期并生成海运批次，供应链仍需确认开船和预计到港时间。</p>}
       <div className="transport-actions">
        <button type="button" className="btn" disabled={locked} onClick={()=>void match(draft)}>重新匹配</button>
        <button type="submit" className="btn primary" disabled={locked||!ready}>{offline?'提交补录审核':'确认生成海运批次'}</button>
       </div>
      </form>
     </>}
    </>}
   </div>
  </div>
 </section>;
}
