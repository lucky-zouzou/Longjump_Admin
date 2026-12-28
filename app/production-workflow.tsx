"use client";
import type {DispatchWorkspace} from './dispatch-workspace';
import SkuLabel from './sku-label';

import {purchaseWorkbook,writeFactoryWorkbook} from '../lib/factory-document-export.mjs';
import {useDirtyGuard} from './workspace-hooks';
import {useState} from 'react';
import {hasPermission} from '../lib/permissions.mjs';
import {productionStage,productionStageLabel,productionWorkbook,productionQcStep} from '../lib/production-workflow.mjs';
type Row=Record<string,any>;
type Act=(action:string,payload:Row,success:string,onError?:(message:string)=>void)=>Promise<Row|null>;
const fmt=(n:unknown)=>Number(n||0).toLocaleString('zh-CN');
const time=(v:string)=>v?new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const eventLabels:Record<string,string>={rework_completed:'工厂已提交返工回执',order_quantity_changed:'实际工厂下单数量已调整',factory_accepted:'确认接单并开始生产',production_progress:'更新生产进度',production_completed:'生产完成，转待质检',qc_passed:'质检通过',qc_rejected:'质检不通过',dispatch_submitted:'供应链提交发货通知',dispatch_rejected:'管理员驳回发货通知',dispatch_issued:'管理员批准并下发发货通知',packing_submitted:'工厂发货并提交装箱清单',packing_confirmed:'装箱清单复核通过',packing_returned:'装箱清单退回补正',dispatch_cancelled:'取消发货通知',transport_linked:'装箱清单转海运批次'};
function Flow({stage}:{stage:string}){
  if(stage==='historical')return <p className="production-next">线下历史结转 · 真实库存、运输与财务记录继续核对</p>;
  const current=stage==='awaiting_order'?0:stage==='awaiting_factory'?1:stage==='in_production'||stage==='pending'?2:stage==='ready_to_ship'?5:4;
  return <ol className="production-flow" aria-label="工厂生产流程">{['收到订单','导出确认','生产中','生产完成','待质检','可发货'].map((label,i)=><li key={label} className={i<current?'done':i===current?'current':''}><span>{i<current?'✓':i+1}</span>{label}</li>)}</ol>;
}
function Timeline({events}:{events:Row[]}){
  return <ol className="production-timeline">{events.map((event,i)=><li key={i}><strong>{event.label}</strong>{event.progressPct!==undefined&&<span> · {event.progressPct}%</span>}<small>{time(event.at)}{event.by&&` · ${event.by}`}</small>{event.note&&<p>{event.note}</p>}{event.reference&&<p>凭证：{event.reference}</p>}</li>)}</ol>;
}
function OrderDispatch({order,actor,dispatch,busy}:{order:Row;actor:Row;dispatch:DispatchWorkspace;busy:boolean}){
  const info=dispatch.index.get(order.id);
  if(!dispatch.enabled||order.historicalClosedAt)return null;
  if(!dispatch.data)return dispatch.error?null:<p role="status">正在核对发货单据…</p>;
  if(!info)return <p className="production-next">当前未匹配到可用的采购单，请供应链核对订单状态。</p>;
  const {order:po,steps,available,canIssue}=info;
  const factory=actor.role==='工厂';
  const supplyName=po.supplyUserId?(po.supplyName||'负责人待核实'):'待指派';
  const editing=Boolean(dispatch.editor||dispatch.importOpen);
  const locked=busy||editing||dispatch.syncing||Boolean(dispatch.error);
  function handler(step:Row){
    if(step.mode==='approve')return '';
    if(step.mode==='packing')return factory?'':po.factoryOperatorName||po.factoryName;
    if(factory)return '';
    return step.notice.supply_user_id===po.supplyUserId?supplyName:'原通知负责人';
  }
  return <section className="order-dispatch" aria-label="发货进度">
    <div className="dispatch-row">
      <div>
        {!factory&&<span>供应链负责人 · <strong>{supplyName}</strong></span>}
        <div className="dispatch-qty">
          <span>剩余可发 <strong>{order.remainingToShip==null?'—':fmt(order.remainingToShip)}</strong> 件</span>
          {!factory&&<span>还可开通知 <strong>{fmt(available)}</strong> 件</span>}
        </div>
        {!factory&&order.remainingToShip>available&&<small>还可开通知的数量已扣除现有通知占用，未通过质检的新品暂不计入。</small>}
        {!factory&&available>0&&!canIssue&&<small>{po.supplyUserId?'请由该单供应链负责人或管理员提交通知。':'请先联系管理员指派供应链负责人。'}</small>}
        {factory&&!steps.length&&available>0&&<small>请等待供应链提交通知、管理员审核通过，再按通知登记发货。</small>}
        {!steps.length&&!available&&<small>{po.next?.label||'暂无可执行的发货任务'}</small>}
      </div>
      {canIssue&&<button type="button" className="btn primary" disabled={locked} onClick={()=>dispatch.open('issue',po.productionId,undefined,order.id)}>提交发货通知</button>}
    </div>
    {steps.map((step:Row)=>{
      const n=step.notice,person=handler(step);
      const sumQty=(rows:Row[])=>fmt(rows.reduce((sum:number,i:Row)=>sum+i.qty,0));
      const shipped=['review','transport'].includes(step.mode)&&n.packing?.rows?.length>0;
      return <div className="dispatch-row" key={n.id}>
        <div><strong>{step.next}</strong>{person&&<span> · {person}</span>}
          <small>{n.notice_no} · {n.site} / {n.channel} · {n.warehouse_name} · 通知 {sumQty(n.items)} 件{shipped&&<> · 实发 {sumQty(n.packing.rows)} 件</>}</small>
        </div>
        {step.allowed&&<button type="button" className="btn primary" disabled={locked} onClick={()=>dispatch.open(step.mode,n.id,n.version,order.id)}>{step.label}</button>}
      </div>;
    })}
  </section>;
}
export function ProductionOrders({data,act,busy,dispatch,dispatchView=false}:{data:Row;act:Act;busy:boolean;dispatch:DispatchWorkspace;dispatchView?:boolean}){
  const [search,setSearch]=useState(''),[filter,setFilter]=useState(dispatch.enabled&&dispatchView?'dispatch':'active');
  const shipping=filter==='dispatch';
  const orders=data.productionOrders.filter((order:Row)=>{
    const info=dispatch.index.get(order.id);
    if(shipping){
      if(order.historicalClosedAt||!info?.inQueue)return false;
    }else if(filter!=='all'&&(filter==='active'?order.historicalClosedAt:productionStage(order)!==filter))return false;
    return [order.series_name,order.factory_name,order.id,info?.order.orderRef,info?.order.supplyName,
      ...(info?.steps||[]).map((s:Row)=>s.notice.notice_no),...order.items.map((i:Row)=>i.sku)]
      .join(' ').toLowerCase().includes(search.trim().toLowerCase());
  });
  const hint=data.actor.role==='工厂'?'仅展示本厂已批准、待发货或待补正的通知。':data.actor.role==='供应链'?'查看自己负责的订单，按目的仓分别提交通知、复核装箱和转海运。':'核对发货通知与装箱进度。自己提交的通知须由其他管理员审核。';
  return <section className="panel production-panel">
    <div className="panel-head" data-entity-id="dispatch-orders" tabIndex={-1}>
      <div><h4>{shipping?'待发货订单':'工厂生产订单'}</h4><p>{shipping?hint:'先导出核对订单，再确认接单开始生产。完成后交供应链质检，每步自动留痕。'}</p></div>
      {(dispatch.editor||dispatch.importOpen)&&<button type="button" className="btn" onClick={dispatch.focusEditor}>返回当前单据</button>}
    </div>
    {dispatch.feedback&&<p className="notice info" role="status">{dispatch.feedback}{dispatch.syncing&&' · 正在更新发货进度…'}</p>}
    <div className="production-filters">
      <label>查找订单<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="采购单号、通知号、系列、工厂或 SKU"/></label>
      <label>当前阶段<select value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="active">正在执行</option>
        {dispatch.enabled&&<option value="dispatch">待发货订单</option>}
        <option value="all">全部阶段</option>
        {[['historical','线下历史结转'],['awaiting_order','待采购确认'],['awaiting_factory','待导出确认'],['in_production','生产中'],['awaiting_qc','待质检'],['qc_rejected','质检不通过'],['ready_to_ship','可发货']].map(([v,l])=><option key={v} value={v}>{l}</option>)}
      </select></label>
    </div>
    {dispatch.error&&<p className="notice warn" role="alert">发货单据读取失败，请重试后再操作。 <button type="button" className="btn" onClick={dispatch.load}>重试</button></p>}
    <div className="production-order-list">
      {shipping&&!dispatch.data?(dispatch.error?null:<p role="status">正在核对订单与发货通知…</p>):
        orders.length?orders.map((order:Row)=><ProductionOrder key={order.id} order={order} actor={data.actor} act={act} busy={busy} dispatch={dispatch}/>):
        <p className="empty">{shipping&&!search.trim()?(data.actor.role==='工厂'?'本厂暂无已批准的待发货通知。':'当前没有待处理的发货订单。可切换至「正在执行」核对订单归属和进度。'):'暂无符合条件的生产订单'}</p>}
    </div>
  </section>;
}
function ProductionOrder({order,actor,act,busy,dispatch}:{order:Row;actor:Row;act:Act;busy:boolean;dispatch:DispatchWorkspace}){
  const info=dispatch.index.get(order.id);
  const showAvailable=info&&!order.historicalClosedAt&&actor.role!=='工厂';
  const [mode,setMode]=useState(''),[receipt,setReceipt]=useState(''),[downloading,setDownloading]=useState(false),[feedback,setFeedback]=useState(''),[error,setError]=useState('');
  const [form,setForm]=useState({disposition:'rework',requestId:'',dueDate:'',date:order.promised_completion_date||today(),reference:'',note:'',progress:String(Math.max(1,Number(order.progress_pct||1))),reviewed:false});
  useDirtyGuard(Boolean(mode));
  const [qty,setQty]=useState<Record<string,string>>({});
  const stage=productionStage(order),assigned=actor.role==='管理员'||actor.role==='工厂'&&order.assigned_user_id===actor.id;
  const review=productionQcStep(order),rework=review.type==='rework',recheck=review.type==='recheck';
  const can=(p:string)=>!order.historicalClosedAt&&hasPermission(actor.role,p)&&(p==='production.qc'?order.canReviewQc!==false:assigned);
  const pending=busy||downloading,done=['completed','completed_with_variance'].includes(order.status);
  const begin=(next:string)=>{setMode(next);setError('');setForm({...form,disposition:'rework',requestId:review.event?.requestId||'',dueDate:'',reference:'',note:'',reviewed:false,progress:String(Math.max(1,Number(order.progress_pct||1)))});if(next==='rework')setQty({});if(next==='complete')setQty(Object.fromEntries(order.items.map((i:Row)=>[i.id,String(Math.max(Number(i.produced_qty||0),i.newProductionQty??i.planned_qty))])));};
  const download=async()=>{
    setDownloading(true);setError('');setFeedback('');setReceipt('');
    try{
      const XLSX=await import('xlsx');
      const result=await act('exportProductionOrder',{productionOrderId:order.id},'工厂订单导出已生成',setError);if(!result)return;
      const bytes=result.purchaseDocument?writeFactoryWorkbook(XLSX,purchaseWorkbook(XLSX,result.purchaseDocument)):XLSX.write(productionWorkbook(XLSX,result.document),{type:'array',bookType:'xlsx',compression:true});
      const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),link=document.createElement('a');
      link.href=url;link.download=`工厂生产订单-${order.month}-${String(order.series_name).replace(/[\\/:*?"<>|]/g,'_')}-${order.id}.xlsx`;document.body.appendChild(link);
      try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
      setReceipt(result.exportReceiptId);setFeedback(`已生成 Excel，包含 ${result.document.items.length} 个 SKU；请打开下载文件核对数量与交期。`);
    }catch(e){setError(e instanceof Error?e.message:'导出失败，请重试');}finally{setDownloading(false);}
  };
  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();setError('');let action='',payload:Row={productionOrderId:order.id,evidenceRef:form.reference,note:form.note},success='';
    if(mode==='accept'){action='acceptProductionOrder';payload={...payload,promisedCompletionDate:form.date,orderReviewed:form.reviewed,exportReceiptId:receipt};success='已确认接单，进入生产中';}
    if(mode==='progress'){action='updateProductionProgress';payload.progressPct=Number(form.progress);success='生产进度已同步';}
    if(mode==='complete'){action='completeProductionOrder';payload.items=order.items.map((i:Row)=>({id:i.id,producedQty:Number(qty[i.id])}));success='生产完成已登记，已转待质检';}
    if(mode==='rework'){
      payload.items=order.items.filter((i:Row)=>Number(qty[i.id])>0).map((i:Row)=>({id:i.id,qty:Number(qty[i.id])}));
      if(!payload.items.length){setError('请填写本轮至少一个 SKU 的返工数量');return;}
      action='submitProductionRework';payload.requestId=form.requestId;success='返工回执已交供应链复检，完工数量保持不变';
    }
    if(mode==='pass'||mode==='reject'){
      action='confirmProductionQc';payload.decision=mode;payload.requestId=form.requestId;
      if(mode==='reject'){payload.disposition=form.disposition;payload.dueDate=form.dueDate;}
      success=mode==='pass'?'质检通过，可安排海运发货':form.disposition==='rework'?'已退回工厂返工，暂停发货':'已退回供应链更正资料，暂停发货';
    }
    if(await act(action,payload,success,setError)){setMode('');setFeedback(success);}
  };
  const events=(order.evidence||[]).filter((e:Row)=>eventLabels[e.stage]).map((e:Row)=>({...e,label:eventLabels[e.stage]}));
  return <article className="production-card" data-entity-id={order.id} tabIndex={-1}><header><div><h4>{order.series_name}</h4><p>{order.factory_name||'待分配工厂'} · {order.month} · {order.items.length} 个 SKU{info?.order.orderRef&&<strong> · {info.order.orderRef}</strong>}</p><small className="production-id">{order.id}</small></div><span className={`production-badge ${['awaiting_qc','qc_rejected','awaiting_factory'].includes(stage)?'attention':''}`}>{stage==='ready_to_ship'&&info&&!info.available?(info.steps.length===1?info.steps[0].next:info.steps.length?'分批处理中':order.remainingToShip>0?'等待发货安排':'暂无可发余量'):productionStageLabel(order)}</span></header>
    <Flow stage={stage}/><div className="production-stats"><span>新增排产<strong>{fmt(order.visibleNewProductionQty??order.visiblePlannedQty)}</strong></span><span>实际完工<strong>{fmt(order.visibleProducedQty)}</strong></span><span>生产进度<strong>{fmt(order.progress_pct)}%</strong></span><span>承诺完工日<strong>{order.promised_completion_date||'待确认'}</strong></span></div>
    {!order.historicalClosedAt&&review.event&&<p className="notice warn">
      <strong>{rework?'工厂返工 · 截止 '+review.event.dueDate:recheck?'工厂已提交回执，待供应链复检':'供应链更正质检资料后重新确认'}</strong>
      <br/>{review.event.note} · 凭证 {review.event.reference}
      {recheck&&review.event.items?.map((i:Row)=><span key={i.id}><br/>{i.sku} · 本轮返工 {fmt(i.qty)} 件</span>)}
    </p>}
    {!review.event&&(stage!=='ready_to_ship'||!dispatch.enabled)&&<p className="production-next">{order.historicalClosedAt?'已关闭后续执行，不再计为待排产或待发货。':stage==='awaiting_factory'?'下一步：工厂导出订单，核对SKU和数量后确认接单。':['in_production','pending'].includes(stage)?'下一步：工厂更新进度；完成后逐项登记实际完工数量。':stage==='awaiting_qc'?'下一步：供应链核对质检报告并确认结果。':stage==='qc_rejected'?'下一步：工厂按质检意见整改，供应链复检后重新确认。':stage==='ready_to_ship'?'下一步：供应链按实际需求提交发货通知，管理员审核后下发工厂；工厂发货并提交装箱清单，供应链复核后转海运。':'下一步：供应链先确认采购订单。'}</p>}
    {(stage==='ready_to_ship'||info?.available>0||info?.steps.length>0)&&<OrderDispatch order={order} actor={actor} dispatch={dispatch} busy={pending||Boolean(mode)}/>}
    {!order.historicalClosedAt&&done&&order.producedVariance&&<p className="notice warn">逐 SKU 核对 · 短产 {fmt(order.shortQty)} 件，超产 {fmt(order.surplusQty)} 件，剩余可发 {fmt(order.remainingToShip)} 件。{order.shortQty>0?(rework||recheck?'完成返工复检后再申请补产。':'供应链可在「调整实际工厂下单数量」申请补产或减量。'):''}{order.surplusQty>0?'超产件单独留在工厂成品仓。':''}</p>}
    <details className="production-detail"><summary>SKU明细与操作记录</summary><div className="table-wrap"><table><thead><tr><th>SKU / 商品</th><th className="num">需求 / 现货 / 新排产</th><th className="num">实际完工</th><th className="num">累计发货</th><th className="num">{order.historicalClosedAt?'原未发数量':'剩余可发'}</th>{showAvailable&&<th className="num">还可开通知</th>}</tr></thead><tbody>{order.items.map((i:Row)=><tr key={i.id}><td><strong><SkuLabel sku={i.sku}/></strong><small>{i.name}</small></td><td className="num">{fmt(i.visiblePlanned)} / {fmt(i.stock_qty)} / {fmt(i.newProductionQty??i.planned_qty)}</td><td className="num">{fmt(i.visibleProduced)}{done&&i.shortQty>0&&<small>短产 {fmt(i.shortQty)}</small>}{done&&i.surplusQty>0&&<small>超产 {fmt(i.surplusQty)}</small>}</td><td className="num">{fmt(i.shippedQty)}</td><td className="num">{fmt(i.remainingToShip)}</td>{showAvailable&&<td className="num">{info.byItem.has(i.id)?fmt(info.byItem.get(i.id)):'—'}</td>}</tr>)}</tbody></table></div>{events.length?<Timeline events={events}/>:<p>暂无工厂操作记录</p>}</details>
    <div className="production-actions">{can('production.export')&&order.status!=='awaiting_order'&&<button className="btn" disabled={pending} onClick={download}>{downloading?'正在生成…':'导出工厂订单 Excel'}</button>}{order.status==='awaiting_factory'&&can('production.accept')&&<button className="btn primary" disabled={pending||!receipt} onClick={()=>begin('accept')}>确认接单并开始生产</button>}{order.status==='in_production'&&can('production.progress')&&<button className="btn" disabled={pending} onClick={()=>begin('progress')}>更新生产进度</button>}{['in_production','pending'].includes(order.status)&&can('production.complete')&&<button className="btn primary" disabled={pending} onClick={()=>begin('complete')}>登记生产完成</button>}{done&&rework&&actor.role==='工厂'&&can('production.complete')&&<button className="btn primary" disabled={pending} onClick={()=>begin('rework')}>提交返工回执</button>}
      {done&&!rework&&order.qc_status!=='passed'&&can('production.qc')&&<><button className="btn primary" disabled={pending} onClick={()=>begin('pass')}>{recheck?'复检通过':review.type==='documents'?'更正资料并确认通过':'质检通过'}</button><button className="btn danger" disabled={pending} onClick={()=>begin('reject')}>质检不通过</button></>}</div>
    {feedback&&<p className="notice info" role="status">{feedback}</p>}{error&&<p className="notice warn" role="alert">{error}</p>}
    {mode&&!order.historicalClosedAt&&<form className="production-editor" onSubmit={submit}><h4>{{accept:'核对订单并开始生产',progress:'更新生产进度',complete:'登记实际完工，提交质检',pass:recheck?'复检通过，填写新报告':'确认质检通过',reject:'登记质检问题',rework:'提交返工回执，不重复计产'}[mode]}</h4><div className="production-form-grid">
      {mode==='accept'&&<label>承诺完工日<input type="date" required min={today()} value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>}
      {mode==='progress'&&<label>生产进度（1—99%）<input type="number" required step="1" min={Math.max(1,Number(order.progress_pct||1))} max="99" value={form.progress} onChange={e=>setForm({...form,progress:e.target.value})}/></label>}
      {mode==='reject'&&<>
        <label>处理方式<select value={form.disposition} onChange={e=>setForm({...form,disposition:e.target.value})}>
          <option value="rework">实物返工 · 工厂提交回执后复检</option><option value="documents">仅更正资料 · 供应链核对报告</option>
        </select></label>
        {form.disposition==='rework'&&<label>返工期限<input required type="date" min={today()} value={form.dueDate} onChange={e=>setForm({...form,dueDate:e.target.value})}/></label>}
      </>}
      <label>{mode==='rework'?'返工凭证编号':recheck?'复检报告编号（须使用新编号）':['pass','reject'].includes(mode)?'质检报告／抽检单编号':mode==='complete'?'完工单／生产凭证编号':'接单／进度凭证编号'}<input required maxLength={240} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></label>
      <label className="wide">{mode==='rework'?'整改结果及涉及的 SKU':mode==='reject'?(form.disposition==='rework'?'不通过原因、SKU 与返工要求':'资料错误及更正要求'):'操作说明（至少3个字）'}<textarea required minLength={3} maxLength={500} rows={3} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label></div>
      {mode==='rework'&&<><p>只填本轮实际整改件数，未返工的款式留空。返工不增加完工量。</p>
        {order.items.filter((i:Row)=>i.produced_qty>0).map((i:Row)=><label key={i.id}>{i.sku} · 返工件数（已完工 {fmt(i.produced_qty)} 件）
          <input type="number" min={0} max={i.produced_qty} step={1} value={qty[i.id]??''} onChange={e=>setQty({...qty,[i.id]:e.target.value})}/></label>)}</>}
      {mode==='complete'&&<><p>填写各 SKU 累计完工数量，补产也需包含此前完工件。短产或超产请填写原因。</p><div className="table-wrap"><table><thead><tr><th>SKU</th><th>计划</th><th>实际完工</th></tr></thead><tbody>{order.items.map((i:Row)=><tr key={i.id}><td><SkuLabel sku={i.sku}/></td><td>{fmt(i.newProductionQty??i.planned_qty)}</td><td><input aria-label={`${i.sku}实际完工`} type="number" required min={Number(i.produced_qty||0)} max={Math.max(Number(i.produced_qty||0),(i.newProductionQty??i.planned_qty)*(order.evidence?.filter((e:Row)=>e.stage==='order_quantity_changed').at(-1)?.makeup?1:2))} step="1" value={qty[i.id]??''} onChange={e=>setQty({...qty,[i.id]:e.target.value})}/></td></tr>)}</tbody></table></div></>}
      {mode==='accept'&&<label className="production-check"><input type="checkbox" required checked={form.reviewed} onChange={e=>setForm({...form,reviewed:e.target.checked})}/>我已打开导出的订单，核对全部 SKU、数量及交期，确认开始生产。</label>}
      <div className="production-actions"><button type="button" className="btn" disabled={pending} onClick={()=>setMode('')}>取消操作</button><button type="submit" className="btn primary" disabled={pending||mode==='accept'&&(!receipt||!form.reviewed)}>{pending?'正在提交…':mode==='complete'?'确认完工并转待质检':'确认提交'}</button></div></form>}
  </article>;
}
export default function ProductionTracking({rows,generatedAt}:{rows:Row[];generatedAt:string}){
  const [query,setQuery]=useState(''),[stage,setStage]=useState('all');
  const list=rows.filter(r=>(stage==='all'||r.stage===stage)&&`${r.seriesName} ${r.factoryName} ${r.items.map((i:Row)=>i.sku).join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="production-tracking"><div className="page-head"><div><h3>生产动态</h3><p>全账号共享生产进展 · 页面开启时每30秒同步</p><small>最近数据时间：{time(generatedAt)}（北京时间）</small></div></div><div className="production-summary">{[['awaiting_factory','待工厂确认'],['in_production','生产中'],['awaiting_qc','待质检'],['ready_to_ship','质检通过']].map(([v,l])=><button key={v} className={stage===v?'selected':''} onClick={()=>setStage(stage===v?'all':v)}><span>{l}</span><strong>{rows.filter(r=>r.stage===v).length}</strong></button>)}</div><div className="production-filters"><label>搜索生产动态<input placeholder="系列、工厂或SKU" value={query} onChange={e=>setQuery(e.target.value)}/></label><label>阶段<select value={stage} onChange={e=>setStage(e.target.value)}><option value="all">全部阶段</option>{[['historical','线下历史结转'],['awaiting_order','待采购确认'],['awaiting_factory','待工厂确认'],['in_production','生产中'],['pending','历史待生产'],['awaiting_qc','待质检'],['qc_rejected','质检不通过'],['ready_to_ship','质检通过']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label></div><div className="production-order-list">{list.map(order=><article className="production-card" data-entity-id={order.id} tabIndex={-1} key={order.id}><header><div><h4>{order.seriesName}</h4><p>{order.factoryName} · {order.month} · {order.items.length} 个 SKU</p></div><span className="production-badge">{order.stageLabel}</span></header><Flow stage={order.stage}/><div className="production-stats"><span>计划数量<strong>{fmt(order.plannedQty)}</strong></span><span>实际完工<strong>{fmt(order.producedQty)}</strong></span><span>生产进度<strong>{order.progressPct}%</strong></span><span>{order.dateBasis==='confirmed'?'工厂承诺完工日':'预计完工日（待工厂确认）'}<strong>{order.promisedDate||'待确认'}</strong>{order.overdueDays>0&&<small className="error">承诺已逾期 {order.overdueDays} 天 · 供应链跟进</small>}</span></div><details className="production-detail"><summary>查看SKU明细与动态记录</summary><p className="production-id">{order.id}</p><div className="table-wrap"><table><thead><tr><th>SKU / 商品</th><th>计划</th><th>完工</th></tr></thead><tbody>{order.items.map((i:Row)=><tr key={i.sku}><td><SkuLabel sku={i.sku}/><small>{i.name}</small></td><td>{fmt(i.plannedQty)}</td><td>{fmt(i.producedQty)}</td></tr>)}</tbody></table></div><Timeline events={order.events}/></details></article>)}{!list.length&&<p className="empty">暂无符合条件的生产动态</p>}</div></section>;
}
