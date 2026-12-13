'use client';
import {useEffect,useRef,useState} from 'react';
import {WorkspaceSkeleton,SuccessFeedback,PendingStatus} from './interaction-feedback';
import './warehouse-ledger.css';
/* eslint-disable @next/next/no-html-link-for-pages -- Existing workspace router uses native query navigation. */
// Source records use the existing JSON workspace boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
const stateLabels:Row={available:'可售',reserved:'已预留',pending:'待验',quarantine:'隔离',unclassified:'源仓未分类'};
const returnLabels:Row={inspection:'待质检',quarantine:'隔离待处理',external_pending:'待千易核对',completed:'实物处理完成'};
const financeLabels:Row={unreviewed:'财务待登记',pending:'财务待独立复核',source_changed:'财务来源待重新核定',refund_changed:'退款关联待核',approved:'退货抵减已核定',external:'平台退款单独核对'};
const num=(n:unknown)=>Number(n||0).toLocaleString('zh-CN');
const today=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
async function api(p?:Row){const r=await fetch('/api/warehouse-ledger',p?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(p)}:{cache:'no-store'});const d=await r.json();if(!r.ok)throw Error(d.error||'请求失败');return d;}
const sourceLabels:Record<string,string>={
 unmapped:'待补归属',pending:'待独立复核',stale:'归属需重核',review:'来源待核',expired:'历史值',mapped:'已核定',empty:'零库存'
};
const guidance:Record<string,string>={
 warehouse:'核对千易仓库名称、国家和分配规则。',duplicate:'检查同仓重复返回的编码和大小写别名，重复行均未计入。',
 invalid:'核对千易返回的数量字段，缺失值不会按零处理。',imbalance:'核对千易在库数是否等于可用、占用和不可用之和。',
 unmatched:'对照千易商品资料，在系统商品资料中核实 SKU 编码。',ambiguous:'核对相似编码，确认唯一的系统商品。',
 missing:'等待下一次同步，历史值不计入当前在库。',awaiting:'暂不计入当前在库，同步完成后刷新。'
};
function IssueGroup({group}:{group:Row}){
 const [query,setQuery]=useState(''),[limit,setLimit]=useState(25);
 const rows=group.details.filter((line:string)=>line.toLowerCase().includes(query.trim().toLowerCase()));
 return <details className="wl-problem">
  <summary>{group.label} <b>{num(group.details.length)} 项</b></summary>
  {guidance[group.code]&&<p>{guidance[group.code]}</p>}
  {group.details.length>25&&<input type="search" aria-label={'搜索'+group.label} placeholder="搜索仓库、国家或 SKU" value={query} onChange={e=>{setQuery(e.target.value);setLimit(25);}}/>}
  <ul>{rows.slice(0,limit).map((line:string,i:number)=><li key={i}>{line}</li>)}</ul>
  {!rows.length&&<p>没有匹配的明细</p>}
  {rows.length>limit&&<button className="btn" onClick={()=>setLimit(limit+25)}>继续显示 · 还有 {num(rows.length-limit)} 项</button>}
 </details>;
}
export default function WarehouseLedger(){
 const formRef=useRef<HTMLElement|null>(null);
 const [filter,setFilter]=useState(''),[page,setPage]=useState(0);
 const [data,setData]=useState<Row|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[tab,setTab]=useState('sources'),[search,setSearch]=useState(''),[form,setForm]=useState<Row|null>(null),[revision,setRevision]=useState(0);
 useEffect(()=>{let live=true;api().then(d=>{if(live){setData(d);setError('');}}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[revision]);
 useEffect(()=>{if(form?.action){formRef.current?.scrollIntoView({behavior:'smooth',block:'center'});formRef.current?.focus({preventScroll:true});}},[form?.action,form?.source?.key,form?.id]);
 const act=async(p:Row,message:string)=>{if(busy)return;setBusy(true);setError('');setNotice('');try{await api({...p,operationId:crypto.randomUUID()});setNotice(message);setForm(null);setRevision(v=>v+1);}catch(e){setError(e instanceof Error?e.message:'操作失败');}finally{setBusy(false);}};
 if(!data)return <section><h2>实体仓与退货</h2>{error?<p role="alert">{error}</p>:<WorkspaceSkeleton label="读取实体仓和退货来源…"/>}</section>;
 const a=data.actor,canMap=['管理员','供应链','海运'].includes(a.role),canReview=['管理员','财务'].includes(a.role),canInspect=['管理员','供应链'].includes(a.role),match=(r:Row)=>JSON.stringify([r.reference,r.sku,r.warehouseName,r.sourceReference,r.ownerName,r.lotCode,r.lot_code,r.warehouse_key]).toLowerCase().includes(search.toLowerCase());
 const initial=(s:Row)=>({ownerId:'',warehouseKey:s.warehouseKey||'',lotCode:s.kind==='factory'?s.reference:'',...Object.fromEntries(data.states.map((k:string)=>[k,s[k]]))});
 const update=(k:string,v:unknown)=>setForm(f=>({...f,[k]:v}));
 const {physical,summary:{counts}}=data;
 const filtered=data.sources.filter((s:Row)=>(!filter||filter===s.state)&&match(s));
 const pageSize=40,pages=Math.max(1,Math.ceil(filtered.length/pageSize)),current=Math.min(page,pages-1);
 const showTab=(name:string,state='')=>{setTab(name);setFilter(state);setSearch('');setPage(0);};
 const physicalAt=Number.isFinite(Date.parse(physical.asOf))?new Date(physical.asOf).toLocaleString('zh-CN',{hour12:false}):'';
 return <section className="warehouse-ledger">
  <header className="wl-header"><div><h2>实体仓与退货</h2></div><div className="wl-actions"><button className="btn" disabled={busy} onClick={()=>setRevision(v=>v+1)}>刷新</button>{canReview&&<button className="btn" onClick={()=>setForm({action:'ownerCreate',code:'',name:'',kind:'company',evidence:''})}>新增货权主体</button>}{canMap&&<button className="btn primary" onClick={()=>{showTab('returns');setForm({action:'returnReceive',sourceKey:'',ownerId:'',warehouseKey:'',lotCode:'',qty:'',reference:'',evidence:'',businessDate:today(),receivedConfirmed:false});}}>登记退货实收</button>}</div></header>
  {error&&<p role="alert" className="notice warn">{error}</p>}{notice&&!busy&&<SuccessFeedback>{notice}</SuccessFeedback>}{busy&&<PendingStatus active/>}
  <div className="wl-metrics">
   {data.mode==='qianyi'?<article>
    <span>千易在库{physical.total!=null?' · 本次已返回':''}</span>
    <strong>{physical.total==null?'待同步':num(physical.total)}{physical.total!=null&&<small> 件</small>}</strong>
    {physicalAt&&<small>{physical.fresh?'读取于':'上次读取'} {physicalAt}</small>}
   </article>:<article><span>已核定归属</span><strong>{num(counts.mapped)}<small> 项</small></strong></article>}
   <article><span>货权与批次待补</span><strong>{num(counts.unmapped)}<small> 项</small></strong>
    <div className="wl-shortcuts"><button onClick={()=>showTab('sources','unmapped')}>查看明细</button>
     <button onClick={()=>showTab('reviews')}>待复核 {num(data.mappings.filter((m:Row)=>m.status==='pending').length)}</button>
    </div>
   </article>
   <article><span>退货待检</span><strong>{num(data.summary.inspectionQty)}<small> 件</small></strong></article>
   <article><span>退货待千易核对</span><strong>{num(data.summary.externalPending)}<small> 单</small></strong></article>
  </div>
  {data.issueGroups.length>0&&<section aria-label="库存数据核对" className="wl-problems">
   {data.issueGroups.map((g:Row)=><IssueGroup key={g.code} group={g}/>)}
  </section>}
  <div className="wl-toolbar">
   <nav aria-label="仓库底账视图">{[['sources','来源核对'],['lots','货权与批次'],['reviews','映射复核'],['returns','退货实收']].map(([k,label])=><button key={k} className={tab===k?'active':''} onClick={()=>showTab(k)}>{label}</button>)}</nav>
   {tab!=='reviews'&&<input aria-label="搜索仓库批次" placeholder="搜索 SKU、仓库、批次" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/>}
  </div>
  {tab==='sources'&&<>
   <div className="wl-source-filter">
    <select aria-label="筛选来源状态" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
     <option value="">全部来源 · {num(data.summary.sources)}</option>
     {Object.entries(sourceLabels).map(([k,label])=><option key={k} value={k}>{label} · {num(counts[k])}</option>)}
    </select>
    <span>已核定 {num(counts.mapped)} 项 · 归属登记不改变实物库存</span>
    {counts.stale>0&&<button onClick={()=>showTab('sources','stale')}>归属需重核 {num(counts.stale)} 项</button>}
    {counts.review>0&&<button onClick={()=>showTab('sources','review')}>来源待核 {num(counts.review)} 项</button>}
   </div>
   <div className="table-wrap"><table>
    <thead><tr><th>来源 / SKU</th><th>实体仓</th>{data.states.map((k:string)=><th key={k}>{stateLabels[k]}</th>)}<th>核对状态</th><th>操作</th></tr></thead>
    <tbody>{filtered.slice(current*pageSize,(current+1)*pageSize).map((s:Row)=><tr key={s.key}>
     <td><strong>{s.sku}</strong><small>{s.reference}</small></td><td>{s.warehouseName}<small>{s.site} {s.channel}</small></td>
     {data.states.map((k:string)=><td key={k}>{num(s[k])}</td>)}
     <td>{sourceLabels[s.state]}</td>
     <td>{s.pendingId?<button className="btn" onClick={()=>showTab('reviews')}>查看复核</button>:canMap&&s.valid&&s.fresh&&s.state!=='empty'&&<button className="btn" onClick={()=>setForm({action:'mappingSubmit',source:s,allocations:[initial(s)],evidence:''})}>核对归属</button>}</td>
    </tr>)}</tbody>
   </table>{!filtered.length&&<p className="wl-empty">没有符合条件的来源</p>}</div>
   <div className="wl-source-filter">
    <span>共 {num(filtered.length)} 条</span>
    {pages>1&&<><button className="btn" disabled={!current} onClick={()=>setPage(current-1)}>上一页</button><span>{current+1} / {pages}</span><button className="btn" disabled={current+1===pages} onClick={()=>setPage(current+1)}>下一页</button></>}
    {physical.ignoredEmpty>0&&<span>另有 {num(physical.ignoredEmpty)} 条未建档的千易零库存记录，无需处理</span>}
   </div>
  </>}
  {tab==='lots'&&<div className="table-wrap"><table><thead><tr><th>SKU / 批次</th><th>货权主体</th><th>实体仓</th>{data.states.map((k:string)=><th key={k}>{stateLabels[k]}</th>)}<th>来源</th></tr></thead><tbody>{data.lots.filter(match).slice(0,200).map((l:Row)=><tr key={l.id}><td><strong>{l.sku}</strong><small>{l.lotCode}</small></td><td>{l.ownerName}</td><td>{l.warehouseName}</td>{data.states.map((k:string)=><td key={k}>{num(l[k])}</td>)}<td>{l.sourceReference}</td></tr>)}</tbody></table>{!data.lots.length&&<p className="wl-empty">完成来源映射与独立复核后，在此查看真实批次归属。</p>}</div>}
  {tab==='reviews'&&<div className="wl-records">{data.mappings.map((m:Row)=><article key={m.id}><header><strong>{m.source.reference} · V{m.revision}</strong><span>{m.stale?'来源已变化 · ':''}{{pending:'待复核',approved:'已核定',rejected:'已驳回'}[m.status as string]}</span></header><p>{m.evidence}</p>{m.allocations.map((l:Row,i:number)=><p key={i}>{l.ownerName} · {l.warehouseName} · {l.lotCode} · {num(data.states.reduce((n:number,k:string)=>n+l[k],0))} 件</p>)}{canReview&&m.status==='pending'&&m.actor_id!==a.id&&<button className="btn" onClick={()=>setForm({action:'mappingReview',id:m.id,stale:m.stale,reason:''})}>复核映射</button>}{m.review_reason&&<small>{m.review_reason}</small>}</article>)}{!data.mappings.length&&<p className="wl-empty">暂无映射复核记录。</p>}</div>}
  {tab==='returns'&&<><p className="wl-note">实物退货与退款分别核对。千易主责仓在千易登记入库，本页不会再次增加库存。</p><div className="wl-records">{data.returns.filter(match).map((r:Row)=><article key={r.id}><header><strong>{r.reference} · {r.sku}</strong><span>{returnLabels[r.status]}{r.mode==='qianyi'?' · 千易主责':''}</span></header><p>实收 {num(r.qty)} · 待检 {num(r.qty-r.inspected_qty)} · 合格 {num(r.released_qty)} · 隔离 {num(r.quarantine_qty)} · 报损 {num(r.written_off_qty)}</p><p>{data.owners.find((o:Row)=>o.id===r.owner_id)?.name} · {data.warehouses.find((w:Row)=>w.key===r.warehouse_key)?.name||r.warehouse_key} · {r.lot_code}</p><p>{r.evidence}</p><p className="wl-note">{financeLabels[r.financeStatus]}{canReview&&r.source_kind==='wholesale'&&<> · <a href="/?page=closure-center&view=returns">财务核对</a></>}</p><div className="wl-actions">{canInspect&&r.actor_id!==a.id&&r.qty>r.inspected_qty&&<button className="btn" onClick={()=>setForm({action:'returnInspect',receipt:r,passed:'',quarantine:'',writtenOff:'',evidence:''})}>登记质检</button>}{canInspect&&r.actor_id!==a.id&&r.quarantine_qty>0&&<button className="btn" onClick={()=>setForm({action:'returnResolve',receipt:r,passed:'',writtenOff:'',evidence:''})}>处理隔离</button>}{canInspect&&r.status==='external_pending'&&r.actor_id!==a.id&&<button className="btn" onClick={()=>setForm({action:'returnExternalConfirm',receipt:r,externalReference:'',externalRecorded:false,evidence:''})}>核对千易入库</button>}</div><details><summary>处理记录</summary>{data.returnEvents.filter((e:Row)=>e.receipt_id===r.id).map((e:Row)=><p key={e.id}>{e.business_date} · {{receive:'实际收货',inspect:'质检',resolve:'隔离处置',external_confirm:'千易对账'}[e.action as string]} · {e.data.evidence}</p>)}</details></article>)}</div></>}
  {form&&<section ref={formRef} tabIndex={-1} className="wl-form" aria-label="仓库处理表单"><header><h3>{{ownerCreate:'新增货权主体',mappingSubmit:'核对货权与批次',mappingReview:'复核映射',returnReceive:'登记退货实收',returnInspect:'登记质检',returnResolve:'处理隔离',returnExternalConfirm:'核对千易入库'}[form.action as string]}</h3><button className="btn" disabled={busy} onClick={()=>setForm(null)}>收起</button></header>
   {form.action==='ownerCreate'&&<><div className="wl-fields"><label>主体编码<input value={form.code} onChange={e=>update('code',e.target.value)}/></label><label>主体全称<input value={form.name} onChange={e=>update('name',e.target.value)}/></label><label>货权类型<select value={form.kind} onChange={e=>update('kind',e.target.value)}><option value="company">公司货权</option><option value="supplier">供应商货权</option></select></label></div><label>货权依据<textarea value={form.evidence} onChange={e=>update('evidence',e.target.value)}/></label><button className="btn primary" disabled={busy} onClick={()=>act(form,'货权主体已登记')}>保存主体</button></>}
   {form.action==='mappingSubmit'&&<><p>{form.source.reference}</p><div className="table-wrap"><table><thead><tr><th>货权</th><th>实体仓</th><th>真实批次</th>{data.states.map((k:string)=><th key={k}>{stateLabels[k]}</th>)}<th/></tr></thead><tbody>{form.allocations.map((r:Row,i:number)=>{const set=(k:string,v:unknown)=>update('allocations',form.allocations.map((x:Row,j:number)=>j===i?{...x,[k]:v}:x));return <tr key={i}><td><select aria-label={`货权 ${i+1}`} value={r.ownerId} onChange={e=>set('ownerId',e.target.value)}><option value="">选择主体</option>{data.owners.map((o:Row)=><option key={o.id} value={o.id}>{o.name}</option>)}</select></td><td><select aria-label={`实体仓 ${i+1}`} value={r.warehouseKey} onChange={e=>set('warehouseKey',e.target.value)}><option value="">选择实际仓库</option>{data.warehouses.filter((w:Row)=>form.source.warehouseKey?w.key===form.source.warehouseKey:w.site===form.source.site&&w.channel===form.source.channel).map((w:Row)=><option key={w.key} value={w.key}>{w.name}</option>)}</select></td><td><input aria-label={`批次 ${i+1}`} value={r.lotCode} onChange={e=>set('lotCode',e.target.value)}/></td>{data.states.map((k:string)=><td key={k}><input aria-label={`${stateLabels[k]} ${i+1}`} type="number" min="0" step="1" value={r[k]} onChange={e=>set(k,e.target.value)}/></td>)}<td><button className="btn" onClick={()=>update('allocations',form.allocations.filter((_:Row,j:number)=>i!==j))}>移除</button></td></tr>;})}</tbody></table></div><button className="btn" onClick={()=>update('allocations',[...form.allocations,{...initial(form.source),lotCode:'',...Object.fromEntries(data.states.map((k:string)=>[k,0]))}])}>增加批次</button><label>盘点、货权和批次依据<textarea value={form.evidence} onChange={e=>update('evidence',e.target.value)}/></label><button className="btn primary" disabled={busy} onClick={()=>act({action:form.action,sourceKey:form.source.key,fingerprint:form.source.fingerprint,allocations:form.allocations,evidence:form.evidence},'已提交独立复核，原库存没有变化')}>提交复核</button></>}
   {form.action==='mappingReview'&&<><label>复核依据<textarea value={form.reason} onChange={e=>update('reason',e.target.value)}/></label><div className="wl-actions"><button className="btn primary" disabled={busy||form.stale} onClick={()=>act({...form,decision:'approve'},'映射已核定')}>核定映射</button><button className="btn" disabled={busy} onClick={()=>act({...form,decision:'reject'},'已驳回，保留原记录')}>驳回</button></div></>}
   {form.action==='returnReceive'&&<><div className="wl-fields"><label>原发货 / 千易退货单<select value={form.sourceKey} onChange={e=>{const origin=data.origins.find((o:Row)=>o.key===e.target.value);setForm({...form,sourceKey:e.target.value,sourceVersion:origin?.version,warehouseKey:''});}}><option value="">请选择真实来源</option>{data.origins.map((o:Row)=><option key={o.key} value={o.key}>{o.reference} · {o.sku} · {o.channel} · 可收 {o.remaining}</option>)}</select></label><label>实际收货仓<select value={form.warehouseKey} onChange={e=>update('warehouseKey',e.target.value)}><option value="">请选择</option>{data.warehouses.filter((w:Row)=>{const o=data.origins.find((o:Row)=>o.key===form.sourceKey);return w.mode===data.mode&&w.site===o?.site&&(!w.channel||w.channel===o?.channel);}).map((w:Row)=><option key={w.key} value={w.key}>{w.name}</option>)}</select></label><label>货权主体<select value={form.ownerId} onChange={e=>update('ownerId',e.target.value)}><option value="">请选择</option>{data.owners.map((o:Row)=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label>退货批次<input value={form.lotCode} onChange={e=>update('lotCode',e.target.value)}/></label><label>实收数量<input type="number" min="1" step="1" value={form.qty} onChange={e=>update('qty',e.target.value)}/></label><label>收货凭证编号<input value={form.reference} onChange={e=>update('reference',e.target.value)}/></label><label>实际收货日<input type="date" value={form.businessDate} onChange={e=>update('businessDate',e.target.value)}/></label></div><label>实收凭据<textarea value={form.evidence} onChange={e=>update('evidence',e.target.value)}/></label><label className="wl-check"><input type="checkbox" checked={form.receivedConfirmed} onChange={e=>update('receivedConfirmed',e.target.checked)}/>已实际收到商品，数量和原单已核对</label><button className="btn primary" disabled={busy||!form.receivedConfirmed} onClick={()=>act(form,'退货实收已登记，等待独立质检')}>登记实收</button></>}
   {['returnInspect','returnResolve'].includes(form.action)&&<><p>{form.receipt.reference} · {form.receipt.sku}</p><div className="wl-fields"><label>合格数量<input type="number" min="0" step="1" value={form.passed} onChange={e=>update('passed',e.target.value)}/></label>{form.action==='returnInspect'&&<label>隔离数量<input type="number" min="0" step="1" value={form.quarantine} onChange={e=>update('quarantine',e.target.value)}/></label>}<label>报损数量<input type="number" min="0" step="1" value={form.writtenOff} onChange={e=>update('writtenOff',e.target.value)}/></label></div><label>质检 / 处置凭据<textarea value={form.evidence} onChange={e=>update('evidence',e.target.value)}/></label><button className="btn primary" disabled={busy} onClick={()=>act({action:form.action,id:form.receipt.id,version:form.receipt.version,passed:form.passed,quarantine:form.quarantine,writtenOff:form.writtenOff,evidence:form.evidence},'质检处置已记录')}>确认处置</button></>}
   {form.action==='returnExternalConfirm'&&<><p>由另一位人员核对千易已登记的入库 / 处置单，使用质检完成后重新读取的库存快照。</p><label>千易单号<input value={form.externalReference} onChange={e=>update('externalReference',e.target.value)}/></label><label>核对凭据<textarea value={form.evidence} onChange={e=>update('evidence',e.target.value)}/></label><label className="wl-check"><input type="checkbox" checked={form.externalRecorded} onChange={e=>update('externalRecorded',e.target.checked)}/>对应千易单已登记，并已核对实际仓库与库存</label><button className="btn primary" disabled={busy||!form.externalRecorded} onClick={()=>act({action:form.action,id:form.receipt.id,version:form.receipt.version,externalReference:form.externalReference,evidence:form.evidence,externalRecorded:form.externalRecorded,snapshotFingerprint:data.sources.find((s:Row)=>s.warehouseKey===form.receipt.warehouse_key&&s.sku===form.receipt.sku)?.fingerprint},'千易入库已核对；未重复增加库存')}>完成实物核对</button></>}
  </section>}
 </section>;
}
