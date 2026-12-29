"use client";
import SkuLabel from './sku-label';
import TransportCancel from './transport-cancel';
import TransportVoid from './transport-void';
import {hasPermission} from '../lib/permissions.mjs';

import BestTracking from './best-tracking';
import {isBestCarrier} from '../lib/best-carrier.mjs';
import {useDirtyGuard} from './workspace-hooks';
import {useEffect,useRef,useState} from 'react';
import {transportSteps,transportGuidance,transportBatchProgress,canConfirmTransportShelf} from '../lib/transport-workflow.mjs';
type Row=Record<string,any>;
type Act=(action:string,payload:Row,success:string,onError?:(message:string)=>void)=>Promise<Row|null>;
const fmt=(n:unknown)=>Number(n||0).toLocaleString('zh-CN');
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const stamp=(v:string)=>v?new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';

export function TransportBatchHeader({batch}:{batch:Row}){
  const progress=transportBatchProgress(batch.legs);
  const review=batch.legs.some((leg:Row)=>leg.stage!=='voided'&&leg.inboundIssues?.length);
  const tone=review||batch.exceptions?.length||batch.legs.some((leg:Row)=>leg.shelfRepair)?'amber':progress?.complete?'green':'blue';
  return <>
    <header>
      <div>
        <span>{batch.batch_no}</span>
        {batch.offlineShippedDate&&<p>线下已发货补录 · {batch.offlineShippedDate} · {batch.offlinePackingNo}</p>}
        {batch.packingNumbers&&<p>已复核装箱单 · {batch.packingNumbers}</p>}
        <h4>{batch.carrier_name}</h4>
        <p>{fmt(batch.series_count)} 个系列 · {fmt(progress?.skuCount??batch.visibleSkuCount)} 个 SKU
          {batch.voidedQty>0&&` · 已关闭旧单 ${fmt(batch.voidedQty)} 件，不计入进度`}</p>
      </div>
      <span className={`pill ${tone}`}>{review?'到仓待核对':progress?.label||'已关闭旧单'}</span>
    </header>
    {progress?.percent&&<div className="transport-arrival">
      <div>
        <strong>已到仓 {progress.percent}{progress.received>0&&progress.remaining>0&&`，剩余 ${fmt(progress.remaining)} 件待核对`}</strong>
        <span>实收 / 发运 {fmt(progress.received)} / {fmt(progress.total)} 件</span>
      </div>
      <progress aria-label="主批次到仓进度" max={progress.total} value={progress.received} aria-valuetext={progress.percent}/>
      <div>
        <span>已上架 <b>{fmt(progress.shelved)}</b> 件</span>
        <span>待上架 <b>{fmt(progress.pending)}</b> 件</span>
        {progress.held>0&&<span className="transport-wait">隔离 <b>{fmt(progress.held)}</b> 件</span>}
      </div>
    </div>}
  </>;
}

function InboundEvidence({leg}:{leg:Row}){
  const links:Row[]=leg.inboundLinks||[],issues:Row[]=leg.inboundIssues||[];
  return <>
    {links.length>0&&<details className="transport-trace">
      <summary>已关联入库明细 · {fmt(links.length)} 行</summary>
      <p>关联凭证用于核对实收。历史已入库数量不重复增加库存。</p>
      <div className="table-wrap"><table>
        <thead><tr><th>来源</th><th>入库单号</th><th>百世运单号</th><th>SKU</th><th>关联数量</th></tr></thead>
        <tbody>{links.map((link,i)=><tr key={i}>
          <td>{link.source==='history'?'历史到仓':'千易'}</td><td>{link.asnNo||link.documentNo}{link.asnNo&&link.asnNo!==link.documentNo&&<small> · {link.documentNo}</small>}</td><td>{link.waybill||'—'}</td>
          <td><SkuLabel sku={link.sku}/></td><td>{fmt(link.qty)} 件</td>
        </tr>)}</tbody>
      </table></div>
    </details>}
    {issues.length>0&&<details className="transport-inbound-issues notice warn" open={issues.length<=3}>
      <summary>入库待核对 · {fmt(issues.length)} 项</summary>
      {issues.map((issue,i)=><p key={i}>{[issue.documentNo,issue.sku,issue.message].filter(Boolean).join(' · ')}</p>)}
    </details>}
  </>;
}

function DuplicateCorrection({row,act,busy}:{row:Row;act:Act;busy:boolean}){
  const [reason,setReason]=useState(''),[error,setError]=useState('');
  useDirtyGuard(Boolean(reason));
  return <details className="transport-trace"><summary>核对重复签收 · {row.sku} · {fmt(row.qty)} 件</summary>
    <p>保留千易 {row.documentNo} / {row.asnNo}，仅冲回手工签收 {row.receipt_no} 的待上架数量。原凭证 {row.proof}。不改变千易实物及已上架数量。</p>
    <form onSubmit={async e=>{
      e.preventDefault();setError('');
      const {rowId,linkedId,version,qty}=row;
      if(await act('correctDuplicateReceipt',{rowId,linkedId,legId:row.leg_id,version,qty,reason:reason.trim(),confirmed:true},
        '已更正重复签收，剩余数量继续核对',setError))setReason('');
    }}>
      <label>更正依据<input required minLength={4} maxLength={300} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <label><input type="checkbox" required disabled={busy}/> 已核对千易流水和签收凭证，确认同一批货重复登记</label>
      <button className="btn danger" type="submit" disabled={busy||reason.trim().length<4}>冲回重复待上架 {fmt(row.qty)} 件</button>
      {error&&<p role="alert">{error}</p>}
    </form>
  </details>;
}

function InboundReferences({leg,act,busy}:{leg:Row;act:Act;busy:boolean}){
  const [entry,setEntry]=useState({value:'',version:leg.version});
  const [message,setMessage]=useState(''),[error,setError]=useState('');
  const matched=new Set<string>((leg.inboundLinks||[]).flatMap((link:Row)=>[link.documentNo,link.asnNo].filter(Boolean).map(no=>no.toUpperCase())));
  const refs:string[]=(leg.inboundRefs||[]).filter((no:string)=>!matched.has(no.toUpperCase()));
  const completed=leg.stage==='on_shelf';
  const documentNo=entry.value.trim();
  const stale=Boolean(documentNo&&entry.version!==leg.version);
  useDirtyGuard(Boolean(documentNo));
  const save=async(no:string,remove=false)=>{
    if(!no||busy||(!remove&&stale)||completed&&(!remove||stale||documentNo.length<3))return;
    setMessage('');setError('');
    const success=remove?'已移除核对单号，已确认的实收保持不变。':'已保存单号，下次同步将按仓库和 SKU 核对千易入库明细。';
    const result=await act('linkTransportInbound',{legId:leg.id,version:leg.version,documentNo:no,...(remove?{remove:true}:{}),...(completed?{reason:documentNo}:{})},success,setError);
    if(result){
      if(!remove||completed)setEntry({value:'',version:leg.version});
      setMessage(success);
    }
  };
  if(completed&&!refs.length)return null;
  return <details className="transport-trace transport-refs">
    <summary>{completed?'更正未匹配的入库单号':'补充千易入库单号'}{refs.length>0&&` · 已填 ${fmt(refs.length)} 张`}</summary>
    {completed?<><p>本分批已完成。只能移除填错的待核单号，原签收、上架和库存保持不变，操作和原因将留档。</p>
      <label>更正原因<input required minLength={3} maxLength={300} placeholder="请说明单号填写错误的原因" value={entry.value} disabled={busy}
        onChange={e=>{setEntry({value:e.target.value,version:leg.version});setError('');setMessage('');}}/></label></>:
      <p>自动匹配缺少单号时，填写千易原单号即可。下次同步时核对仓库、SKU 和数量，移除单号不会撤销已确认的实收。</p>}
    {refs.map(no=><div key={no} className="transport-actions">
      <strong>{no}</strong>
      <button type="button" className="btn" aria-label={`移除入库单号 ${no}`} disabled={busy||completed&&(stale||documentNo.length<3)} onClick={()=>void save(no,true)}>移除单号</button>
    </div>)}
    {!completed&&<form className="transport-actions" onSubmit={e=>{e.preventDefault();void save(documentNo);}}>
      <input aria-label="千易入库单号" required placeholder="填写完整的千易入库单号" disabled={busy} value={entry.value}
        onChange={e=>{setEntry({value:e.target.value,version:leg.version});setError('');setMessage('');}}/>
      <button className="btn" type="submit" disabled={busy||!documentNo||stale||matched.has(documentNo.toUpperCase())||refs.includes(documentNo)}>保存核对单号</button>
    </form>}
    {stale&&<p role="alert" className="notice warn">本分批已更新，请核对后重新填写单号。</p>}
    {message&&<p role="status">{message}</p>}{error&&<p role="alert" className="notice error">{error}</p>}
  </details>;
}

export function TransportCreated({batchNo}:{batchNo:string}){
  const target=useRef<HTMLDivElement>(null);
  useEffect(()=>{target.current?.focus({preventScroll:true});target.current?.scrollIntoView({block:'center',behavior:'smooth'});},[]);
  return <div className="notice info transport-created" ref={target} tabIndex={-1} role="status"><strong>{batchNo} 已建立。</strong> 下一步：供应链在下方每个目的地点击“登记开船并交接海运”，补齐日期与凭证。创建批次不等于已经开船。</div>;
}
export default function TransportLegCard({leg,carrier,actor,users,act,busy,onReceive,receipt}:{leg:Row;carrier?:string;actor:Row;users:Row[];act:Act;busy:boolean;onReceive:()=>void;receipt?:React.ReactNode}){
  const guide=transportGuidance(leg,actor,users);
  const voided=leg.stage==='voided';
  const canShelf=canConfirmTransportShelf(leg,actor);
  const canLink=(guide.index>0&&guide.index<transportSteps.length-1||leg.stage==='on_shelf'&&leg.inboundRefs?.length)&&hasPermission(actor.role,'transport.receive')
    &&(actor.role!=='海运'||Boolean(leg.assigned_user_id&&leg.assigned_user_id===actor.id));
  const receiving=leg.stage==='awaiting_receipt';
  const partial=receiving&&leg.receivedQty>0;
  const autoReceiving=receiving&&leg.autoInbound;
  const reviewInbound=Boolean(leg.inboundIssues?.length);
  const receiveLabel=autoReceiving?'手动补录到仓':guide.label;
  const cancellation=(leg.evidence||[]).find((e:Row)=>e.kind==='unshipped_cancel');
  const canVoid=!voided&&hasPermission(actor.role,'transport.void')&&transportSteps.slice(0,6).some(([stage])=>stage===leg.stage)&&(leg.items||[]).every((item:Row)=>!Number(item.received_qty)&&!Number(item.pending_shelf_qty)&&!Number(item.sellable_qty)&&!Number(item.quarantine_qty));
  const [mode,setMode]=useState(''),[error,setError]=useState(''),[feedback,setFeedback]=useState('');
  useDirtyGuard(Boolean(mode||receipt));
  const [form,setForm]=useState({confirmationId:'',reference:'',note:'',etd:'',eta:'',ata:'',portName:'',version:0,stage:'',itemId:'',qty:''});
  const editor=useRef<HTMLFormElement>(null);
  useEffect(()=>{if(mode)editor.current?.scrollIntoView({block:'center',behavior:'smooth'});},[mode]);
  const begin=(next:string,item?:Row)=>{setMode(next);setError('');setFeedback('');setForm({confirmationId:crypto.randomUUID(),reference:'',note:'',etd:leg.etd||today(),eta:leg.eta||'',ata:leg.ata||today(),portName:leg.port_name||'',version:leg.version,stage:leg.stage,itemId:item?.id||'',qty:String(item?.pending_shelf_qty||'')});};
  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();setError('');
    if(mode==='shelf'&&!shelfItem){setError('该明细当前不可上架，请核对千易入库凭证。');return;}
    if(form.version!==leg.version||form.stage!==leg.stage){setError('该节点已更新，请取消后重新打开操作并核对。');return;}
    let action='advanceTransportLeg',payload:Row={legId:leg.id,version:form.version,evidenceRef:form.reference,note:form.note},success='节点已更新，请按新的下一步指引继续。';
    if(mode==='eta'){action='updateTransportLegPlan';payload={legId:leg.id,eta:form.eta,etd:form.etd,reason:form.note};success='预计到仓日期已更新。';}
    else if(mode==='shelf'){action='confirmTransportShelf';payload={confirmationId:form.confirmationId,version:form.version,legItemId:form.itemId,shelvedQty:Number(form.qty),listingRef:form.reference,note:form.note};success='上架已登记，千易接管的库存按同步结果显示。';}
    else{if(leg.stage==='booking')Object.assign(payload,{etd:form.etd,eta:form.eta});if(leg.stage==='port_arrived')Object.assign(payload,{ata:form.ata,portName:form.portName});}
    if(await act(action,payload,success,setError)){setMode('');setFeedback(success);}
  };
  const pendingItems=(leg.items||[]).filter((item:Row)=>!item.shelfBlocked&&Number(item.pending_shelf_qty)>0);
  const blockedItems=(leg.items||[]).filter((item:Row)=>item.shelfBlocked&&Number(item.pending_shelf_qty)>0);
  const readyQty=pendingItems.reduce((sum:number,item:Row)=>sum+Number(item.pending_shelf_qty),0);
  const shelfItem=pendingItems.find((i:Row)=>i.id===form.itemId);
  const receiptOwner=reviewInbound?(leg.corrections?.length?'管理员':leg.assigned_user_id?'海运负责人':'供应链'):autoReceiving?'系统自动核对':guide.owner;
  const holdOnly=leg.stage==='shelf_pending'&&leg.pendingShelfQty===0&&leg.quarantineQty>0;
  const canResolve=hasPermission(actor.role,'inventory.hold.resolve');
  const canHandle=canResolve&&(leg.shelfRepair||holdOnly&&(actor.role==='管理员'||actor.role===guide.owner));
  const statusOverride=reviewInbound?'到仓待核对':leg.shelfRepair||holdOnly?guide.label:'';
  return <section className="transport-guide" data-entity-id={leg.id} tabIndex={-1} aria-label={`目的地 ${leg.leg_no}`}>
    <header><div><h4>{leg.leg_no}</h4><p>{leg.site} · {leg.channel} · {leg.warehouse_name}</p></div><span className={`pill ${statusOverride?'amber':leg.stage==='on_shelf'?'green':'blue'}`}>{statusOverride||(voided?(cancellation?'已取消 · 未发货':'已关闭 · 历史到仓已另录'):partial?'部分到仓':transportSteps[guide.index]?.[1]||leg.stage)}</span></header>
    {!voided&&<ol className="transport-flow" aria-label="目的地运输流程">{transportSteps.map(([key,label],i)=><li key={key} className={i<guide.index?'done':i===guide.index?'current':''} aria-current={i===guide.index?'step':undefined}><i>{i<guide.index?'✓':i+1}</i><span>{i===guide.index&&statusOverride?statusOverride:partial&&key==='awaiting_receipt'?'分批到仓':partial&&key==='shelf_pending'&&pendingItems.length?'可先上架':label}</span></li>)}</ol>}
    <div className="transport-facts"><span>当前处理人<strong>{receiptOwner}{partial&&pendingItems.length>0?' · 站点运营':''}</strong></span><span>开船 / 预计到仓<strong>{voided?'已停止到仓跟进':`${leg.etd||'未登记'} / ${leg.eta||'未登记'}`}</strong></span><span>已到仓 / 发运<strong>{fmt(leg.receivedQty)} / {fmt(leg.total_qty)} 件</strong></span><span>待上架 / 隔离<strong>{fmt(leg.pendingShelfQty)} / {fmt(leg.quarantineQty)} 件</strong></span></div>
    {!voided && isBestCarrier(carrier) && (leg.bestTracking||[]).map((r:Row)=><div key={r.waybill} className="transport-next"><strong>百世 · {r.waybill}</strong><p>{r.description||r.status||'等待实际节点'}{r.at?' · '+stamp(r.at)+'（北京时间）':''}</p>{r.timelineConflict&&<div className="notice warn"><strong>运输日期待核对，自动推进已暂停</strong><p>百世实际到港 {r.timelineConflict.arrival}，早于本分批登记的开船日 {r.timelineConflict.departure}。请海运负责人核对运单；如开船日期填错，在下方“调整预计到仓日期”中更正开船日并说明原因。核实后系统自动重新判断。</p></div>}{r.error&&<small>{r.error} · 上次同步 {stamp(r.updatedAt)}</small>}</div>)}
    {!voided && isBestCarrier(carrier) && <BestTracking key={leg.id} legId={leg.id} references={(leg.evidence || []).map((e:Row) => String(e.reference || ''))}/>}
    {!voided&&<InboundEvidence leg={leg}/>}
    {!voided&&actor.role==='管理员'&&leg.corrections?.map((row:Row)=>
      <DuplicateCorrection key={row.rowId+'-'+row.version} row={row} act={act} busy={busy||Boolean(mode||receipt)}/>)}
    {blockedItems.length>0&&<p className="notice warn">{blockedItems.map((i:Row)=>i.sku).join('、')} 的千易入库流水有变更或疑似重复签收，请核对原单后再上架。</p>}
    {canLink&&<InboundReferences leg={leg} act={act} busy={busy||Boolean(mode||receipt)}/>}
    <div className="transport-next">
      <strong>{voided?'旧单已关闭，记录可追溯':reviewInbound?'核对入库差异':leg.stage==='on_shelf'&&!leg.shelfRepair?'流程完成':
        partial&&pendingItems.length?'合格品可先上架，余货继续核对':
        autoReceiving?'等待千易入库凭证':`下一步：${guide.label}`}</strong>
      <p>{reviewInbound?'请按上方提示核对原单。重复待上架件请管理员核验后更正，已上架件保留记录，不自动冲回。':autoReceiving?'系统按入库明细核对实收。百世签收仅表示交付，已关联的入库单无需补录。':guide.hint}</p>
      {partial&&pendingItems.length>0&&<p>{leg.site} · {leg.channel} 运营可按平台实际情况分次确认 {fmt(readyQty)} 件。千易接管的库存以同步结果为准。</p>}
      {!voided&&!guide.allowed&&!canShelf&&!canHandle&&!autoReceiving&&!reviewInbound&&leg.stage!=='on_shelf'&&<p className="transport-wait">等待 {guide.owner} 处理，当前账号可查看进展。</p>}
    </div>
    {(leg.exceptions||[]).map((issue:Row,i:number)=><div className="notice warn" key={i}><strong>{issue.type}</strong> {issue.detail}</div>)}
    {!mode&&!voided&&!receipt&&<div className="transport-actions">
      {canVoid&&leg.stage==='booking'&&!leg.evidence?.length&&<button className="btn danger" disabled={busy} onClick={()=>begin('cancel')}>取消未发货错单</button>}
      {canVoid&&<button className="btn danger" disabled={busy} onClick={()=>begin('void')}>历史到仓已另录</button>}
      {guide.allowed&&guide.index<5&&<button className="btn primary" disabled={busy} onClick={()=>begin('advance')}>{guide.label}</button>}
      {guide.canEta&&<button className="btn" disabled={busy} onClick={()=>begin('eta')}>调整预计到仓日期</button>}
      {canShelf&&pendingItems.map((item:Row)=><button key={item.id} className="btn primary" disabled={busy} onClick={()=>begin('shelf',item)}><SkuLabel sku={item.sku} preview={false}/>{item.orderRef&&` · ${item.orderRef}`} · 确认上架（待上架 {fmt(item.pending_shelf_qty)} 件）</button>)}
      {guide.allowed&&receiving&&<button className={autoReceiving||canShelf?'btn':'btn primary'} disabled={busy} onClick={onReceive}>{receiveLabel}</button>}
    </div>}
    {!mode&&!voided&&canResolve&&<>
      {leg.shelfRepair&&<button disabled={busy} type="button" className="btn" onClick={()=>{setError('');void act('resolveInventoryHold',{repairShelf:true,legId:leg.id},'已核对原凭证并恢复状态，库存未变。',setError);}}>核对凭证并恢复状态</button>}
      {leg.shelfRepair&&error&&<p role="alert" className="notice error">{error}</p>}
      {(leg.items||[]).filter((i:Row)=>i.quarantine_qty>0).map((item:Row)=><TransportHold key={item.id+':'+item.quarantine_qty+':'+(item.writeoffRequest?.id||'')} item={item} actor={actor} act={act} busy={busy}/>)}
    </>}
    {mode==='cancel'&&!voided&&<TransportCancel key={`${leg.id}:${form.version}`} leg={leg} act={act} busy={busy} onClose={()=>setMode('')}/>}
    {mode==='void'&&!voided&&<TransportVoid key={`${leg.id}:${form.version}`} leg={leg} act={act} busy={busy} onClose={()=>setMode('')}/>}
    {mode&&mode!=='void'&&mode!=='cancel'&&!voided&&<form ref={editor} className="transport-editor" onSubmit={submit}><h4>{mode==='eta'?'调整预计到仓日期':mode==='shelf'?'登记实际已上架数量':guide.label}</h4><div className="transport-form-grid">
      {(mode==='eta'||mode==='advance'&&leg.stage==='booking')&&<><label>开船日期（ETD）<input type="date" required value={form.etd} onChange={e=>setForm({...form,etd:e.target.value})}/></label><label>预计到仓日期（ETA）<input type="date" required min={mode==='eta'?(form.etd>today()?form.etd:today()):form.etd} value={form.eta} onChange={e=>setForm({...form,eta:e.target.value})}/></label></>}
      {mode==='advance'&&leg.stage==='port_arrived'&&<><label>实际到港日期<input type="date" required max={today()} value={form.ata} onChange={e=>setForm({...form,ata:e.target.value})}/></label><label>到港港口<input maxLength={120} value={form.portName} onChange={e=>setForm({...form,portName:e.target.value})}/></label></>}
      {mode==='shelf'&&<p className="wide">{shelfItem?.sku} {shelfItem?.orderRef} · 当前待上架 {fmt(shelfItem?.pending_shelf_qty)} 件，按实际数量分次确认。</p>}
      {mode==='shelf'&&<label>本次上架数量<input type="number" step="1" min="1" required max={shelfItem?.pending_shelf_qty||0} value={form.qty} onChange={e=>setForm({...form,qty:e.target.value})}/></label>}
      {mode!=='eta'&&<label>{mode==='shelf'?'平台上架凭证或链接':'业务凭证／单据编号'}<input required maxLength={240} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></label>}
      <label className="wide">{mode==='eta'?'调整原因（至少3个字）':'操作说明（至少3个字）'}<textarea required minLength={3} maxLength={500} rows={3} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label></div>
      {error&&<p role="alert" className="notice error">{error}</p>}<div className="transport-actions"><button className="btn" type="button" disabled={busy} onClick={()=>{setMode('');setError('');}}>取消操作</button><button className="btn primary" type="submit" disabled={busy}>{busy?'正在提交…':mode==='eta'?'确认调整':mode==='shelf'?'确认上架':guide.label}</button></div>
    </form>}
    {cancellation&&<div className="notice info"><strong>未发货错单已取消 · 已释放 {cancellation.originalQty} 件</strong><p>{cancellation.note}</p><p>{(cancellation.originalItems||[]).map((i:Row)=>`${i.sku} × ${i.qty}`).join('、')}</p><small>{cancellation.by} · {stamp(cancellation.at)}</small></div>}
    {voided&&leg.voidRecord&&<div className="notice info"><strong>删除依据</strong><p>{leg.voidRecord.reason}</p>{leg.voidRecord.discrepancyReason&&<p>差异说明：{leg.voidRecord.discrepancyReason}</p>}<p>关联历史到仓：{(leg.voidRecord.historyRefs||[]).map((row:Row)=>row.receiptNo).join('、')||'可在审计记录中查询'}</p><small>{leg.voidRecord.actorName} · {stamp(leg.voidRecord.createdAt)}</small></div>}
    {feedback&&<p className="notice info" role="status">{feedback}</p>}{!voided&&mode!=='void'&&mode!=='cancel'&&receipt}
    <details className="transport-trace"><summary>核对参考需求 → 工厂下单 → 本票发运 → 到仓上架</summary><p>前两列是本站点、渠道整张原订单；后面是当前票次。分批发运不要求单票等于整单，缺少原单映射显示待核。</p><div className="table-wrap"><table><thead><tr>{['SKU','运营参考','工厂下单','装箱系数','本票发运','实收到仓','已上架','待上架 / 隔离','本票未收'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{(leg.items||[]).map((item:Row)=>{const q=item.quantityChain||{};return <tr key={item.id}><td><SkuLabel sku={item.sku}/>{item.orderRef&&<div className="cell-note">{item.orderRef}</div>}</td><td>{q.demandQty==null?'待核':fmt(q.demandQty)}</td><td>{q.factoryQty==null?'待核':fmt(q.factoryQty)}{q.adjustment!=null&&q.adjustment!==0&&<small>较参考 {q.adjustment>0?'+':''}{q.adjustment}</small>}</td><td>{q.cartonQty||'未填'}</td><td>{fmt(item.qty)}</td><td>{fmt(item.received_qty)}</td><td>{fmt(item.sellable_qty)}</td><td>{fmt(item.pending_shelf_qty)} / {fmt(item.quarantine_qty)}</td><td>{fmt(Number(item.qty)-Number(item.received_qty))}</td></tr>;})}</tbody></table></div><p>差异沿下方节点凭据追踪；财务在“成本利润透明”按原运输票次核对成本，不重复登记数量。</p></details>
    <details className="transport-trace"><summary>查看 SKU 明细与节点记录</summary><div className="table-wrap"><table><thead><tr><th>SKU / 商品</th><th>发运</th><th>已收</th><th>待上架</th><th>已上架</th><th>隔离</th></tr></thead><tbody>{(leg.items||[]).map((item:Row)=><tr key={item.id}><td><SkuLabel sku={item.sku}/>{item.orderRef&&<div className="cell-note">{item.orderRef}</div>}<div className="cell-note">{item.name}</div></td><td>{fmt(item.qty)}</td><td>{fmt(item.received_qty)}</td><td>{fmt(item.pending_shelf_qty)}</td><td>{fmt(item.sellable_qty)}</td><td>{fmt(item.quarantine_qty)}</td></tr>)}</tbody></table></div><ol className="production-timeline">{(leg.evidence||[]).map((e:Row,i:number)=><li key={i}><strong>{e.kind==='offline_dispatch'?'线下已发货 · '+e.shippedDate:e.stage==='voided'?(e.kind==='unshipped_cancel'?'取消未发货错单':'关闭旧单 · 历史到仓已另录'):transportSteps.find(([key])=>key===e.stage)?.[1]||e.stage}</strong><small>{stamp(e.at)} · {e.by} · {e.role}</small><p>{e.note}</p>{e.reference&&<p>凭证：{e.reference}</p>}</li>)}</ol>{!(leg.evidence||[]).length&&<p>尚无节点交接记录，请按上方下一步操作。</p>}</details>
  </section>;
}

function TransportHold({item,actor,act,busy}:{item:Row;actor:Row;act:Act;busy:boolean}){
  const pending=item.writeoffRequest;
  const [qty,setQty]=useState(String(item.quarantine_qty)),[reason,setReason]=useState(''),[error,setError]=useState('');
  const submit=async(choice:string)=>{
    const review=choice==='approve'||choice==='reject';
    const payload={legItemId:item.id,qty:Number(qty),reason,...(review?{requestId:pending.id,decision:choice}:{resolution:choice})};
    const message:Record<string,string>={approve:'已批准报损，隔离记录已结转。',reject:'已退回供应链重新核对。',writeoff:'报损申请已交管理员复核。',release:'质检已放行，运营可确认本次上架。'};
    setError('');
    if(await act('resolveInventoryHold',payload,message[choice],setError))setReason('');
  };
  const valid=!busy&&reason.trim().length>=4&&(pending||Number.isSafeInteger(Number(qty))&&Number(qty)>0&&Number(qty)<=item.quarantine_qty);
  return <details className="transport-trace">
    <summary>{item.sku} · 隔离 {fmt(item.quarantine_qty)} 件 · {pending?'报损待复核':'质检或报损'}</summary>
    {pending&&<p>{pending.requester} 申请报损 {fmt(pending.qty)} 件 · {pending.reason}</p>}
    {(!pending||actor.role==='管理员')&&<div className="transport-form-grid">
      {!pending&&<label>本次处理数量<input type="number" min="1" max={item.quarantine_qty} value={qty} onChange={e=>setQty(e.target.value)}/></label>}
      <label>{pending?'复核意见':'质检依据或报损原因'}<input minLength={4} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} placeholder="至少 4 个字，附凭证编号"/></label>
      <div className="transport-actions">{(pending?[['approve','批准报损'],['reject','驳回']]:actor.role==='供应链'?[['release','质检放行'],['writeoff','申请报损']]:[['release','质检放行']]).map(([key,label])=><button type="button" className="btn" key={key} disabled={!valid} onClick={()=>void submit(key)}>{label}</button>)}</div>
    </div>}
    {error&&<p role="alert">{error}</p>}
  </details>;
}
