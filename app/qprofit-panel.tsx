'use client';
import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {parseProfitSheet} from '../lib/qprofit-import.mjs';
import {readProfitSheet} from './qprofit-file';
import './qprofit-panel.css';

const dimensions = {order:'订单',shop:'店铺',sku:'商品',owner:'店铺负责人',group:'店铺组'};
const statuses = {auto:'自动匹配',manual:'人工匹配',complete:'原单齐全',pending:'待核对',unmatched:'未配预先单',conflict:'关联冲突',linked:'预先单已配'};
const types = {match:'匹配单',advance:'预先单',normal:'普通单'};
type Scope = {from:string; to:string};
type PanelProps = Scope & {initialShopId?:string};
type Shop = {id:string; name:string; site:string; channel:string; currency:string};
type Amount = number|null;
type Metrics = {currency:string; income:Amount; cost:Amount; profit:Amount; details:Record<string,Amount>};
type Summary = Metrics & {matchedCount?:number; matchedProfit?:Amount; label:string; count:number; margin:Amount; pending:number; auto:number; manual:number};
type CostSource = {number:string;at:string;different:boolean;items:{
 sku?:string;businessNumber?:string;quantity?:number;issue?:string;
 purchaseAmount?:number;purchasePriceUnit?:string;firstLegAmount?:number;firstLegPriceUnit?:string;
 transferAmount?:number;transferPriceUnit?:string;
}[]};
type Order = Metrics & {
 costSources?:CostSource[];
 id:string; shopId:string; shop:string; site:string; channel:string; erpNo:string; platformNos:string[]; refs:string[];
 sku:string; kind:keyof typeof types; date:string; group:string; warehouse:string; qty:Amount; owner:string;
 status:keyof typeof statuses; reason:string; partnerId:string; partnerNo:string; partnerDate?:string; evidence?:string;
 effectiveCost:Amount; locked:boolean; salesLinked:boolean; tradeLinked:boolean;
 reference?:string; skuItems?:{sku:string;qty:number}[]; cancelled?:boolean; sample?:boolean; documentType?:string; paymentStatus?:string;
};
type Source = {shopId:string; shop:string; site:string; channel:string; currency:string; sales:Amount; transactions:Amount; returns:Amount;
 shippedQty:Amount; shippedAmount:Amount; settledAmount:Amount; orderCount:Amount; issues:Amount; lastSync:string};
type Page = {total:number; page:number; limit:number};
type Report = Page & {shops:Shop[]; rows:(Order|Summary)[]; totals:Summary[]; source:Source[]; canImport:boolean};
type Preview = Scope & {original?:{currency:string;count:number;income:Amount;signedCost:Amount;missingIncome:number;missingCost:number}[];reopened?:number; conflicts?:number; newReturnSignals?:number; added:number; duplicates:number; auto:number; pending:number};
type ReturnSignal = Pick<Order,'shopId'|'platformNos'|'erpNo'>;
type Sheet = {rows:ReturnType<typeof parseProfitSheet>['rows']; excluded:{row:number;reason:string;returnSignal?:ReturnSignal}[]};
type Intake = {name:string; count:number; shops:number; total:number; reasons:Map<string,number[]>; outside:string[]; signals:number};
type PopupProps = {close:()=>void; saved:(message:string)=>void};
const number = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4});
const money = (n:Amount|undefined)=>n==null||!Number.isFinite(n)?'待核':number.format(n);
const ratio = (n:Amount)=>n==null?'—':(100*n).toLocaleString('zh-CN',{maximumFractionDigits:2})+'%';
const errorMessage = (e:unknown)=>e instanceof Error?e.message:'操作未完成，请稍后重试';

async function request<T>(params:string,body?:unknown,signal?:AbortSignal):Promise<T> {
 const response = await fetch('/api/qprofit'+(params?'?'+params:''),{
  cache:'no-store',signal,
  ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),
 });
 const result = await response.json().catch(()=>null);
 if(!response.ok||!result)throw Error(result?.error||'千易毛利数据暂未读取成功，请重新登录或重试');
 return result;
}
function useReport<T>(query:string,version:number) {
 const [loaded,setLoaded] = useState<{key:string; data?:T; error?:string}>();
 const key = query+'#'+version;
 useEffect(()=>{
  const ctl = new AbortController();
  request<T>(query,undefined,ctl.signal).then(data=>{
   if(!ctl.signal.aborted)setLoaded({key,data});
  }).catch(e=>{if(!ctl.signal.aborted)setLoaded({key,error:errorMessage(e)});});
  return ()=>ctl.abort();
 },[key,query]);
 return {catalog:loaded?.data,...(loaded?.key===key?loaded:{})};
}
function Pager({page,limit,total,go}:{go:(p:number)=>void}&Page) {
 const pages = Math.max(1,Math.ceil(total/limit));
 return <div className="qp-pager">
  <span>共 {number.format(total)} 条</span>
  {pages>1&&<><button type="button" disabled={page<=1} onClick={()=>go(page-1)}>上一页</button>
   <span>{page} / {pages}</span><button type="button" disabled={page>=pages} onClick={()=>go(page+1)}>下一页</button></>}
 </div>;
}
function Modal({name,children,busy,close}:{name:string;children:ReactNode;busy:boolean;close:()=>void}) {
 const ref = useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const dialog = ref.current!;
  dialog.showModal();
  return ()=>dialog.close();
 },[]);
 return <dialog className="qp-modal" aria-label={name} ref={ref} onCancel={e=>{e.preventDefault();if(!busy)close();}}>
  <header><h3>{name}</h3><button type="button" disabled={busy} onClick={close}>关闭</button></header>
  <div className="qp-modal-content">{children}</div>
 </dialog>;
}

function prepareSheet({rows,excluded}:Sheet,name:string,from:string,to:string,periodOnly:boolean) {
 const reasons = new Map<string,number[]>(), returnSignals:ReturnSignal[] = [], outside:string[] = [];
 for(const {row,reason,returnSignal} of excluded){
  if(!reasons.has(reason))reasons.set(reason,[]);
  reasons.get(reason)!.push(row);
  if(returnSignal)returnSignals.push(returnSignal);
 }
 const included = rows.filter(({date,documentType,shopId,platformNos,erpNo})=>{
  if(!date)throw Error('ERP 单号 '+erpNo+' 缺少完成日期，请核对原表。');
  if(date>=from&&date<=to)return true;
  outside.push(date+' · '+erpNo);
  if(periodOnly&&documentType==='退货单'&&platformNos.length)returnSignals.push({shopId,platformNos,erpNo});
  return !periodOnly;
 });
 const intake = {name,count:included.length,shops:new Set(included.map(r=>r.shopId)).size,
  total:rows.length+excluded.length,reasons,outside,signals:returnSignals.length};
 return {intake,rows:included,returnSignals};
}

function IntakeSummary({intake,periodOnly}:{intake:Intake;periodOnly:boolean}){
 return <div className="qp-intake">
  <strong>{intake.name}</strong>
  <p>读取 {number.format(intake.total)} 行，含筛选隐藏行 · 纳入 {number.format(intake.count)} 行，涉及 {intake.shops} 家店铺 · 排除 {number.format(intake.total-intake.count)} 行</p>
  {[...intake.reasons].map(([reason,lines])=><details key={reason}>
   <summary>{reason} · 排除 {number.format(lines.length)} 行 · 查看原表行号</summary>
   <p>原表行号 {lines.join('、')}</p>
  </details>)}
  {!!intake.outside.length&&<details>
   <summary>看板期间外 · {periodOnly?'排除':'仍纳入'} {number.format(intake.outside.length)} 行 · 查看完成日与 ERP 单号</summary>
   <p>{intake.outside.join('，')}</p>
  </details>}
  {!!intake.signals&&<p className="qp-issue">保留 {number.format(intake.signals)} 条退货提示，仅用于核对关联，不计入收入和成本。</p>}
 </div>;
}

function ImportSheet({shops,from,to,close,saved}:Scope&PopupProps&{shops:Shop[]}) {
 const [batch,setBatch] = useState<(Preview&{batchId:string})>();
 const [periodOnly,setPeriodOnly] = useState(false), [intake,setIntake] = useState<Intake>();
 const source = useRef<{name:string;sheet:Sheet}|null>(null);
 const hasChanges = !!(batch?.added||batch?.newReturnSignals);
 const [issues,setIssues] = useState<string[]>([]), [progress,setProgress] = useState(''), [saving,setSaving] = useState(false);
 const active = useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function inspect(onlyPeriod:boolean,file?:File) {
  active.current?.abort();
  const ctl = new AbortController();
  active.current = ctl;
  const signal = ctl.signal;
  setBatch(undefined);setIntake(undefined);setIssues([]);setProgress('正在检查表头、店铺和单号…');
  try {
   if(file){
    source.current=null;
    const matrix = await readProfitSheet(file);
    if(signal.aborted)return;
    const sheet = parseProfitSheet(matrix,shops);
    if(sheet.errors.length){setIssues(sheet.errors);return;}
    source.current={name:file.name,sheet};
   }
   if(!source.current)return;
   const {name,sheet}=source.current;
   const {rows,returnSignals,intake}=prepareSheet(sheet,name,from,to,onlyPeriod);
   setIntake(intake);
   if(!rows.length)throw Error(onlyPeriod&&sheet.rows.length?'看板期间没有可导入的明细。可取消期间限制，重新预检。':'没有可导入的已完成订单，本次不会提交退货提示。');
   const batchId = crypto.randomUUID(), total = Math.ceil(Math.max(rows.length,returnSignals.length)/500);
   for(let index=0;index<total;index++){
    if(signal.aborted)return;
    setProgress('正在预检 '+(index+1)+' / '+total+' 批，共 '+number.format(rows.length)+' 行');
    await request('',{action:'stage',batchId,index,total,rows:rows.slice(500*index,500*(index+1)),
     returnSignals:returnSignals.slice(500*index,500*(index+1))},signal);
   }
   setProgress('正在比对已有单据…');
   const preview = await request<Preview>('',{action:'preview',batchId},signal);
   if(!signal.aborted)setBatch({...preview,batchId});
  }catch(e){if(!signal.aborted)setIssues([errorMessage(e)]);}
  finally{if(!signal.aborted)setProgress('');}
 }
 async function commit(){
  if(!batch||!hasChanges||saving)return;
  setSaving(true);setIssues([]);
  try{
   const p = await request<Preview>('',{action:'commit',batchId:batch.batchId});
   saved('已核对 '+p.from+' 至 '+p.to+' 的订单，新增 '+p.added+' 条，重复 '+p.duplicates+' 条，新增退货提示 '+(p.newReturnSignals??0)+' 条，自动匹配 '+p.auto+' 条，待核 '+p.pending+' 条。');
  }catch(e){setIssues([errorMessage(e)]);setSaving(false);}
 }
 return <Modal name="导入千易运营毛利" close={close} busy={saving}>
  <p>在千易「统计 → 运营毛利 → 订单」按完成时间、原币种导出。保留线上单号、参考号（BH 列）、ERP 单号、SKU、数量和退货状态等原始列。长单号请设为文本。</p>
  <label className="qp-upload">选择 Excel 或 CSV · 最大 40 MB，最多 50,000 行
   <input type="file" accept=".xls,.xlsx,.csv" disabled={!!progress||saving} onClick={e=>{e.currentTarget.value='';}} onChange={e=>{
    const file = e.target.files?.[0];if(file)void inspect(periodOnly,file);
   }}/>
  </label>
  <label className="qp-period">
   <input type="checkbox" checked={periodOnly} disabled={saving||!!progress&&!intake} onChange={e=>{
    setPeriodOnly(e.target.checked);
    if(source.current)void inspect(e.target.checked);
   }}/>
   <span>仅导入当前看板期间 · {from} 至 {to}
    <small>{periodOnly?'按完成日筛选，保留期间外可识别的退货提示。':'默认按全表日期预检，包含 Excel 筛选隐藏行。上月已关账时可勾选此项。'}</small>
   </span>
  </label>
  {intake&&<IntakeSummary intake={intake} periodOnly={periodOnly}/>}
  {progress&&<p role="status">{progress} · 尚未导入</p>}
  {issues.length>0&&<div role="alert" className="qp-warning">
   {issues.map((message,i)=><div key={i}>{message}</div>)}
  </div>}
  {batch&&<>
   <h4>导入预览 · 尚未保存<small>纳入完成日 {batch.from} 至 {batch.to} · 新增退货提示 {number.format(batch.newReturnSignals??0)} 条</small></h4>
   <dl className="qp-values">
    <div><dt>新增明细</dt><dd>{number.format(batch.added)}</dd></div>
    <div><dt>重复明细</dt><dd>{number.format(batch.duplicates)}</dd></div>
    <div><dt>自动匹配</dt><dd>{number.format(batch.auto)}</dd></div>
    <div><dt>待核对</dt><dd>{number.format(batch.pending)}</dd></div>
   </dl>
   {!!batch.original?.length&&<div className="qp-control">
    <strong>原表金额核对</strong><small>仅按纳入行汇总各原币已知金额，含重复行，保留千易正负号。排除行和退货提示不计金额。</small>
    {batch.original.map(c=><div key={c.currency}>
     <b>{c.currency} · {number.format(c.count)} 行</b>
     <span>订单收入 {money(c.income)}{c.missingIncome?'（缺 '+c.missingIncome+' 行）':''}</span>
     <span>总成本 {money(c.signedCost)}{c.missingCost?'（缺 '+c.missingCost+' 行）':''}</span>
    </div>)}
   </div>}
   {(batch.duplicates>0||batch.pending>0||!!batch.reopened)&&<p className="qp-warning">
    {batch.duplicates>0&&'重复明细将跳过，不重复计算。'}
    {batch.pending>0&&'待核项可能包含缺少成本或单号冲突的记录。导入后请按订单查看待核对、关联冲突和未配预先单。'}
    {!!batch.conflicts&&<strong>其中 {batch.conflicts} 条存在关联冲突。</strong>}
    {!!batch.reopened&&<strong> 本次新增的候选单会使 {batch.reopened} 笔已自动匹配的订单重新待核，请确认后导入。</strong>}
   </p>}
   <p className={batch.from<from||batch.to>to?'qp-warning':''}>{periodOnly?'仅导入看板期间内的明细。':'按全表日期导入，期间外记录不会显示在当前看板。'}导入包含纳入范围的所有店铺，仅供运营参考，不自动入账。</p>
  </>}
  <footer><button type="button" disabled={saving} onClick={close}>取消</button>
   <button className="qp-primary" type="button" disabled={!hasChanges||saving} onClick={()=>void commit()}>{saving?'正在导入…':batch&&!hasChanges?'没有新增明细':batch&&!batch.added?'确认导入退货提示':'确认导入'}</button>
  </footer>
 </Modal>;
}


function products(order:Order) {
 if(order.skuItems?.length)return order.skuItems.map(item=>item.sku+' × '+item.qty).join('、');
 return [order.sku||'未提供 SKU',order.qty==null?'':order.qty+' 件'].filter(Boolean).join(' · ');
}
function orderState(order:Order) {
 return [order.documentType==='退货单'?'退货单':'', order.cancelled?'已取消':'', order.sample?'样品单':'',
  order.paymentStatus&&order.paymentStatus!=='-'?order.paymentStatus==='预估'?'预估回款':order.paymentStatus:''].filter(Boolean).join(' · ');
}
function orderNumbers(order:Order) {
 return [order.platformNos.length?'线上单号 '+order.platformNos.join('、'):'',order.reference?'参考号 '+order.reference:'',
  order.refs.length?'关联单号 '+order.refs.join('、'):''].filter(Boolean).join(' · ');
}
function manualEligible(row:Order) {
 return !row.cancelled&&!row.sample&&row.documentType!=='退货单'&&(row.skuItems?.length??0)<2;
}

function LinkDialog({order,close,saved}:PopupProps&{order:Order}) {
 const undo = order.status==='manual'||order.status==='auto';
 const [selected,setSelected] = useState<Order>(), [reason,setReason] = useState('');
 const [saving,setSaving] = useState(false), [error,setError] = useState('');
 const ready = !order.locked&&(undo?!!order.partnerId:!!selected&&manualEligible(order)&&manualEligible(selected)&&!selected.locked)&&reason.trim().length>=4;
 async function confirm(){
  if(!ready||saving)return;
  setSaving(true);setError('');
  try{
   await request('',{action:undo?'unlink':'link',matchId:order.id,advanceId:undo?order.partnerId:selected?.id,reason:reason.trim()});
   saved(order.erpNo+(undo?' 的匹配已撤销，需人工重新确认。':' 已与预先单 '+selected?.erpNo+' 匹配。'));
  }catch(e){setError(errorMessage(e));setSaving(false);}
 }
 return <Modal name={undo?'撤销成本匹配':'为匹配单查找预先单'} close={close} busy={saving}>
  <div className="qp-current">
   <strong>{order.shop} · 匹配单 {order.erpNo}</strong>
   <p>{order.date} · {products(order)} · 订单收入 {order.currency} {money(order.income)}</p>
   <p>{orderNumbers(order)||'未提供线上单号或参考号'}</p>
   {orderState(order)&&<p>{orderState(order)}</p>}
   <p>{order.reason}</p>
  </div>
  {undo?<><h4>{statuses[order.status]} · 原预先单 {order.partnerNo}</h4>
   <p>{order.partnerDate} · 已关联成本 {order.currency} {money(order.effectiveCost)}</p>
   {order.evidence&&<p>原核对依据 · {order.evidence}</p>}
   <p className="qp-warning">撤销后两张单据将待核，后续导入不会自动重新配对。</p></>:
   selected?<div className="qp-selection">
    <h4>已选择预先单 {selected.erpNo}</h4>
    <p>{selected.date} · {products(selected)} · 成本 {selected.currency} {money(selected.cost)}</p>
    <p>{orderNumbers(selected)||'未提供线上单号或参考号'}</p>
    {orderState(selected)&&<p>{orderState(selected)}</p>}
    {selected.date.slice(0,7)!==order.date.slice(0,7)&&<p className="qp-warning">两笔单据跨月，请复核完成时间和原始凭证。</p>}
    <button type="button" disabled={saving} onClick={()=>{setSelected(undefined);setError('');setReason('');}}>重新选择</button>
   </div>:<Candidates order={order} select={setSelected}/>}
  {(undo||selected)&&<label className="qp-reason">{undo?'撤销依据':'匹配依据'} · 至少 4 个字
   <textarea maxLength={300} rows={2} placeholder="填写已核对的原单号、凭证或说明" value={reason} disabled={saving} onChange={e=>setReason(e.target.value)}/>
  </label>}
  {error&&<p className="qp-warning" role="alert">{error}</p>}
  <footer><button type="button" disabled={saving} onClick={close}>取消</button>
   <button className={undo?'qp-caution':'qp-primary'} type="button" disabled={saving||!ready} onClick={()=>void confirm()}>{saving?'正在保存…':undo?'确认撤销':'确认匹配'}</button>
  </footer>
 </Modal>;
}

function Candidates({order,select}:{order:Order;select:(row:Order)=>void}){
 const [term,setTerm] = useState(''), [search,setSearch] = useState(''), [page,setPage] = useState(1), [version,setVersion] = useState(0);
 const {data,error} = useReport<Page&{rows:Order[]}>(new URLSearchParams({matchId:order.id,page:String(page),search}).toString(),version);
 return <>
  <p>可跨月查找同店、同币种的未配预先单。请交叉核对两单的线上单号和参考号，再确认商品、数量及退货情况。</p>
  <form className="qp-actions" onSubmit={e=>{e.preventDefault();setPage(1);setSearch(term.trim());setVersion(v=>v+1);}}>
   <input type="search" maxLength={200} aria-label="查找预先单" placeholder="预先单号、线上单号、参考号或 SKU" value={term} onChange={e=>setTerm(e.target.value)}/>
   <button type="submit">查找</button>
  </form>
  {error?<p role="alert" className="qp-warning">{error}</p>:!data?<p role="status">正在查找预先单…</p>:<>
   <div className="qp-candidates">
    {data.rows.map(r=><div key={r.id}>
     <div><strong>{r.erpNo}</strong> · {r.date}
      <small>{[products(r),r.warehouse,orderState(r)].filter(Boolean).join(' · ')}</small>
      <small>{orderNumbers(r)||'未提供线上单号或参考号'}</small>
     </div>
     <strong>{r.currency} {money(r.cost)}</strong>
     <button type="button" disabled={r.locked||!manualEligible(r)} aria-label={'选择预先单 '+r.erpNo} onClick={()=>select(r)}>选择</button>
    </div>)}
    {!data.rows.length&&<p>未找到可关联的预先单，请核对单号，或补充对应期间的运营毛利原表。</p>}
   </div>
   <Pager {...data} go={setPage}/>
  </>}
 </>;
}

function SourceTable({rows,defaultOpen}:{rows:Source[];defaultOpen:boolean}){
 const [open,setOpen] = useState(defaultOpen);
 return <details className="qp-sync" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>千易自动同步对照 · {rows.length} 家店铺<span>{open?'收起':'查看发货、结算与退货'}</span></summary>
  <p>按各自的发货日、结算日和退货日统计，金额为原币。对照表与下方按完成日导入的运营毛利分开计算。</p>
  {rows.length>0?<div className="qp-scroll"><table>
   <thead><tr><th>店铺 / 站点</th><th>订单 / 发货行</th><th>发货件数</th><th>发货金额</th><th>交易净额</th><th>结算 / 退货</th><th>待核行数</th><th>来源更新</th></tr></thead>
   <tbody>{rows.map(r=><tr key={r.shopId}>
    <td><strong>{r.shop}</strong><small>{r.site} · {r.channel} · {r.currency}</small></td>
    <td data-label="订单 / 发货行">{money(r.orderCount)} / {money(r.sales)}</td>
    <td data-label="发货件数">{money(r.shippedQty)}</td>
    <td data-label="发货金额">{money(r.shippedAmount)}</td>
    <td data-label="交易净额">{money(r.settledAmount)}</td>
    <td data-label="结算 / 退货">{money(r.transactions)} / {money(r.returns)}</td>
    <td data-label="待核行数" className={r.issues?'qp-issue':''}>{money(r.issues)}</td>
    <td data-label="来源更新">{r.lastSync?new Date(r.lastSync).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+' 北京时间':'待同步'}</td>
   </tr>)}</tbody>
  </table></div>:<p>当前范围没有可对照的数据，请检查店铺筛选及千易同步状态。</p>}
 </details>;
}

function CostTrace({source}:{source:CostSource}){
 const value=(n?:number,unit?:string)=>n==null||!unit?'待核':unit+' '+n.toLocaleString('zh-CN',{maximumFractionDigits:8});
 return <section>
  <strong>千易原始业务单 · {source.number}</strong>
  <p>读取于 {new Date(source.at).toLocaleString('zh-CN')} · 按占用件数计算，保留原币，不再扣减毛利。</p>
  {source.different&&<p className="qp-issue">原始业务单与报表的 SKU 未完全对应，请核对商品和数量。</p>}
  {source.items.map((x,i)=><div key={i}>
   <b>{[x.sku,x.businessNumber,x.quantity!=null?x.quantity+' 件':''].filter(Boolean).join(' · ')}</b>
   {x.issue&&<p className="qp-issue">{x.issue}</p>}
   {x.businessNumber&&<dl className="qp-values">
    <div><dt>采购金额</dt><dd>{value(x.purchaseAmount,x.purchasePriceUnit)}</dd></div>
    <div><dt>头程金额</dt><dd>{value(x.firstLegAmount,x.firstLegPriceUnit)}</dd></div>
    <div><dt>调拨金额</dt><dd>{value(x.transferAmount,x.transferPriceUnit)}</dd></div>
   </dl>}
  </div>)}
 </section>;
}
function Details({row}:{row:Order|Summary}) {
 const fields = Object.entries(row.details||{});
 return <div className="qp-breakdown">
  {'id' in row&&<>
   <p>{[row.shop,'千易店铺 '+row.shopId,row.owner,row.group,row.warehouse,row.qty!=null?row.qty+' 件':''].filter(Boolean).join(' · ')}</p>
   <p>{orderNumbers(row)||'未提供线上单号或参考号'}</p>
   <p>{[row.documentType||types[row.kind],row.cancelled===undefined?'':row.cancelled?'已取消':'未取消',row.sample?'样品单':'',
    row.paymentStatus&&row.paymentStatus!=='-'?'回款状态 '+row.paymentStatus:'回款状态未提供'].filter(Boolean).join(' · ')}</p>
   <p>{products(row)}</p>
   <p>原单成本（支出为正） {row.currency} {money(row.cost)}{row.partnerNo?' · 已关联 '+row.partnerNo+' '+(row.partnerDate||''):''}</p>
   {row.costSources?.map(s=><CostTrace key={s.number} source={s}/>)}
   {row.evidence&&<p>人工核对依据 · {row.evidence}</p>}
  </>}
  {!fields.length&&<p>原表未提供可汇总的费用分项。</p>}
  {!!fields.length&&<><p>原表分项 · {row.currency} · 仅汇总已知分项，保留原始正负号，不再与总成本相加。</p>
   <dl className="qp-values">{fields.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
  </>}
 </div>;
}

function canLink(row:Order) {
 return row.kind==='match'&&manualEligible(row)&&!row.partnerId&&(row.income??0)>0&&!row.cost&&(row.status==='pending'||row.status==='conflict');
}

function OrderRow({row,edit}:{row:Order;edit?:(row:Order)=>void}){
 const [open,setOpen] = useState(false);
 const actionable = canLink(row), reversible = row.kind==='match'&&['manual','auto'].includes(row.status)&&!!row.partnerId;
 const key = [row.site,row.channel,row.date].join(' · ');
 const isAdvance = row.kind==='advance';
 const linked = row.status==='linked';
 return <>
  <tr>
   <td><strong>{row.erpNo}</strong><small>{row.shop} · {row.documentType==='退货单'?'退货单':types[row.kind]}</small><small>{key}</small>
    {orderNumbers(row)&&<small className="qp-numbers">{orderNumbers(row)}</small>}
   </td>
   <td data-label="商品 / 对照">{row.skuItems?.length?<details className="qp-products"><summary>组合商品 · {row.skuItems.length} 个 SKU</summary><small>{products(row)}</small></details>:products(row)}
    <small>{[row.salesLinked?'已对照发货':'',row.tradeLinked?'已对照交易':'',row.costSources?.length?'可查成本来源':''].filter(Boolean).join(' · ')||'待对照'}</small>
    {orderState(row)&&<small className={manualEligible(row)?'':'qp-issue'}>{orderState(row)}</small>}
   </td>
   <td data-label="订单收入">{row.currency} {money(row.income)}</td>
   <td data-label="总成本">{linked?'已转匹配单':money(isAdvance?row.cost:row.effectiveCost)}</td>
   <td data-label="运营毛利">{isAdvance?'—':money(row.profit)}</td>
   <td data-label="匹配情况">
    <span className={'qp-badge'+(['pending','conflict','unmatched'].includes(row.status)?' qp-attention':'')}>{statuses[row.status]}</span>
    {row.partnerNo&&<small>{row.partnerNo} · {row.partnerDate||''}</small>}
    {row.reason&&<small>{row.reason}</small>}
    {row.locked&&<small>涉及已关账月份 · 只读</small>}
   </td>
   <td><div className="qp-links">{edit&&(actionable||reversible)&&<button type="button" disabled={row.locked} className={reversible?'':'qp-match'} onClick={()=>edit(row)}>{reversible?'撤销匹配':'匹配预先单'}</button>}
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起':'明细'}</button>
   </div></td>
  </tr>
  {open&&<tr className="qp-detail-row"><td colSpan={7}><Details row={row}/></td></tr>}
 </>;
}

function PartialProfit({summary}:{summary:Summary}){
 if(!summary.pending||!summary.matchedCount||summary.matchedProfit==null)return null;
 return <small className="qp-partial">已配齐部分毛利 {summary.currency} {money(summary.matchedProfit)}（{summary.matchedCount} 笔），整体待核</small>;
}

function AggregateRow({row}:{row:Summary}){
 const [open,setOpen] = useState(false);
 return <>
  <tr>
   <td><strong>{row.label}</strong><small>{row.currency}</small></td>
   <td data-label="记录">{money(row.count)}</td>
   <td data-label="订单收入">{money(row.income)}</td>
   <td data-label="总成本">{money(row.cost)}</td>
   <td data-label="运营毛利">{money(row.profit)}<small>毛利率 {ratio(row.margin)}</small><PartialProfit summary={row}/></td>
   <td data-label="自动 / 人工">{money(row.auto)} / {money(row.manual)}{row.pending>0&&<small className="qp-issue">{row.pending} 条待核</small>}</td>
   <td><div className="qp-links"><button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起':'费用明细'}</button></div></td>
  </tr>
  {open&&<tr className="qp-detail-row"><td colSpan={7}><Details row={row}/></td></tr>}
 </>;
}

function Results({data,dimension,go,edit}:{data:Report;dimension:keyof typeof dimensions;go:(p:number)=>void;edit:(row:Order)=>void}){
 const heading = dimension==='order'?['ERP 单号 / 店铺','商品 / 对照','订单收入','总成本','运营毛利','匹配情况','操作']:
  [dimensions[dimension],'记录','订单收入','总成本','运营毛利','自动 / 人工','操作'];
 return <>
  {data.totals.length>0&&<div className="qp-totals">
   {data.totals.map(t=><div key={t.currency}>
    <div><strong>{t.currency}</strong><small>{number.format(t.count)} 条</small></div>
    <dl className="qp-values">
     <div><dt>订单收入</dt><dd>{money(t.income)}</dd></div>
     <div><dt>总成本</dt><dd>{money(t.cost)}</dd></div>
     <div><dt>运营毛利</dt><dd>{money(t.profit)}</dd></div>
     <div><dt>毛利率</dt><dd>{ratio(t.margin)}</dd></div>
    </dl>
    <div className="qp-state">自动 {t.auto} · 人工 {t.manual}<small className={t.pending?'qp-issue':''}>待核 {t.pending} 条</small></div>
    <PartialProfit summary={t}/>
   </div>)}
  </div>}
  {data.rows.length>0?<><p>按原币分别列示。预先单成本仅计入匹配单完成日，跨月也不重复。缺失金额保留待核，运营参考不替代财务核定。</p>
   <div className="qp-scroll"><table>
    <thead><tr>{heading.map(h=><th key={h}>{h}</th>)}</tr></thead>
    <tbody>{data.rows.map((row,index)=>'id' in row?<OrderRow row={row} key={row.id} edit={data.canImport?edit:undefined}/>:<AggregateRow key={JSON.stringify([row.label,row.currency,index])} row={row}/>)}</tbody>
   </table></div></>:<div className="qp-empty"><strong>当前范围没有运营毛利明细</strong>
    <p>请检查完成日期和筛选条件。{data.canImport?'可导入千易运营毛利订单原表，自动核对预先单成本。':'请联系财务导入千易运营毛利订单原表。'}</p>
   </div>}
  <Pager {...data} go={go}/>
 </>;
}

const distinct = (v:string[])=>[...new Set(v.filter(Boolean))];
const initial = {site:'',channel:'',shopId:'',status:'',search:''};
function Workbench({from,to,initialShopId=''}:PanelProps){
 const [filter,setFilter] = useState({...initial,shopId:initialShopId}), [term,setTerm] = useState('');
 const [dimension,setDimension] = useState<keyof typeof dimensions>('order');
 const [page,setPage] = useState(1), [version,setVersion] = useState(0);
 const [popup,setPopup] = useState<Order|'import'>(), [notice,setNotice] = useState('');
 const key = new URLSearchParams({from,to,...filter,dimension,page:String(page)}).toString();
 const {data,error,catalog} = useReport<Report>(key,version);
 const shops = (catalog?.shops||[]).filter(s=>!initialShopId||s.id===initialShopId);
 const visible = shops.filter(s=>(!filter.site||s.site===filter.site)&&(!filter.channel||s.channel===filter.channel));
 function apply(values:Partial<typeof initial>){
  setPage(1);setNotice('');setFilter(prev=>({...prev,...values,...(initialShopId?{shopId:initialShopId}:{})}));
 }
 function saved(message:string){
  setPopup(undefined);setNotice(message);setPage(1);setVersion(v=>v+1);
 }
 function close(){setPopup(undefined);}
 return <div className="qp-body">
  <div className="qp-toolbar">
   <div className="qp-actions">
    {initialShopId?<strong>{shops[0]?.name||initialShopId} · 仅本店</strong>:<>
    <select aria-label="毛利站点" value={filter.site} onChange={e=>apply({site:e.target.value,shopId:''})}>
     <option value="">全部站点</option>{distinct(shops.map(s=>s.site)).map(s=><option key={s}>{s}</option>)}
    </select>
    <select aria-label="毛利平台" value={filter.channel} onChange={e=>apply({channel:e.target.value,shopId:''})}>
     <option value="">全部平台</option>{distinct(shops.map(s=>s.channel)).map(s=><option key={s}>{s}</option>)}
    </select>
    <select aria-label="毛利店铺" value={filter.shopId} onChange={e=>apply({shopId:e.target.value})}>
     <option value="">全部店铺</option>
     {!!filter.shopId&&!visible.some(s=>s.id===filter.shopId)&&<option value={filter.shopId}>店铺 ID {filter.shopId}</option>}
     {visible.map(s=><option key={s.id} value={s.id}>{s.name} · {s.id}</option>)}
    </select>
    </>}
   </div>
   <div className="qp-actions">
    <button type="button" disabled={!data&&!error} onClick={()=>{setVersion(v=>v+1);setNotice('');}}>刷新</button>
    {catalog?.canImport&&<button className="qp-primary" type="button" disabled={!data} onClick={()=>setPopup('import')}>导入运营毛利</button>}
   </div>
  </div>
  {notice&&<p className="qp-note" role="status">{notice}</p>}
  {error?<p role="alert" className="qp-warning">{error}</p>:!data?<p role="status">正在读取千易毛利和同步对照…</p>:
   <SourceTable rows={data.source} defaultOpen={!data.total&&!filter.search&&!filter.status}/>}
  <div className="qp-toolbar">
   <div className="qp-tabs" role="group" aria-label="毛利统计维度">
    {(Object.keys(dimensions) as (keyof typeof dimensions)[]).map(d=><button type="button" key={d} aria-pressed={dimension===d} onClick={()=>{setPage(1);setDimension(d);}}>{dimensions[d]}</button>)}
   </div>
   <form className="qp-actions" onSubmit={e=>{e.preventDefault();apply({search:term.trim()});}}>
    <select aria-label="毛利匹配状态" value={filter.status} onChange={e=>apply({status:e.target.value})}>
     <option value="">全部状态</option>{Object.entries(statuses).map(([k,label])=><option key={k} value={k}>{label}</option>)}
    </select>
    <input type="search" maxLength={200} aria-label="按 ERP 单号、线上单号、参考号或 SKU 搜索" value={term} placeholder="ERP 单号、线上单号、参考号或 SKU" onChange={e=>setTerm(e.target.value)}/>
    <button type="submit">查询</button>
    <button type="button" onClick={()=>{setTerm('');apply(initial);}}>重置</button>
   </form>
  </div>
  {data&&<Results data={data} dimension={dimension} edit={setPopup} go={setPage}/>}
  {data?.canImport&&popup&&(popup==='import'?<ImportSheet from={from} to={to} shops={shops} close={close} saved={saved}/>:<LinkDialog order={popup} close={close} saved={saved}/>)}
 </div>;
}

export default function QprofitPanel(props:PanelProps){
 const [open,setOpen] = useState(!!props.initialShopId), id = useId();
 return <section className="qp-panel" aria-label="千易运营毛利">
  <h2><button type="button" className="qp-title" aria-controls={id} aria-expanded={open} onClick={()=>setOpen(!open)}>
   <span>千易运营毛利<small>完成日 {props.from} 至 {props.to} · 原币参考</small></span>
   <span>{open?'收起':'查看明细'}<i aria-hidden="true"/></span>
  </button></h2>
  <div id={id} hidden={!open}>{open&&<Workbench key={[props.from,props.to,props.initialShopId].join('|')} {...props}/>}</div>
 </section>;
}
