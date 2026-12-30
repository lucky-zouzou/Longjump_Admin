'use client';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {useDirtyGuard} from './workspace-hooks';
import './store-cost-statements.css';

const StoreAdsImport=lazy(()=>import('./store-ads-import'));
type Row={statement_key:string;revision:number;shop_id:string;category:string;from_date:string;to_date:string;currency:string;amount_minor:number;status:string;writer_id:string;writer:string;reviewer:string;source_reference:string;evidence:string};
type Shop={id:string;name:string;site:string;currency:string};
type Data={rows:Row[];shops:Shop[];actorId:string};
type Props={
 from:string;to:string;onChanged:()=>void;onBusyChange?:(busy:boolean)=>void;onClose?:()=>void;
 mode?:'create'|'view'|'import'|'review';shopId?:string;category?:string;
};
type Screen={name:'ledger'}|{name:'import'}|{name:'edit';row?:Row}|{name:'approve'|'void';items:Row[]};
type Action={action:string;[k:string]:unknown};
const labels:Record<string,string>={ads:'广告实际消耗',warehouse:'仓储费用',other:'其他经营费用'};
const status:Record<string,string>={pending:'待独立复核',reviewed:'已复核',void:'已作废'};
const money=(n:number)=>(n/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const shopsById=(s:Shop[])=>new Map(s.map(shop=>[shop.id,shop]));
const version=(row:Row)=>({key:row.statement_key,revision:row.revision});
const withAmount=(row:Row)=>labels[row.category]+' · '+row.currency+' '+money(row.amount_minor);
async function api(from:string,to:string,p?:Action){
 const r=await fetch('/api/operating-finance?'+new URLSearchParams({view:'cost-statements',from,to}),
  p?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(p)}:{cache:'no-store'});
 const d=await r.json();
 if(!r.ok)throw Error(d.error||'费用请求失败，请刷新后重试');
 return d;
}

type FormProps={data:Data;busy:boolean;submit:(p:Action)=>Promise<void>;cancel:()=>void};
function EntryForm({from,to,data,busy,submit,cancel,row,shopId,category}:Props&FormProps&{row?:Row}){
 const shops=shopsById(data.shops);
 const initial=row?.shop_id||shopId||'';
 const [shop,setShop]=useState(initial),[kind,setKind]=useState(row?.category||category||'ads');
 const [start,setStart]=useState(row?.from_date||from),[end,setEnd]=useState(row?.to_date||to);
 const [currency,setCurrency]=useState(row?.currency||shops.get(initial)?.currency||'CNY');
 const [changed,setChanged]=useState(false);
 useDirtyGuard(changed);
 const conflict=data.rows.find(r=>r.status!=='void'&&r.statement_key!==row?.statement_key&&
  r.category===kind&&r.shop_id===shop&&r.from_date<=end&&r.to_date>=start);
 const missing=!!shop&&!shops.has(shop);
 return <form className="scs-form" onChange={()=>setChanged(true)} onSubmit={e=>{
  e.preventDefault();
  if(conflict||missing||!shop||busy)return;
  const f=new FormData(e.currentTarget);
  void submit({action:'costStatementSave',...(row?version(row):{revision:0}),shopId:shop,category:kind,
   from:start,to:end,currency,amount:f.get('amount'),reference:f.get('reference'),evidence:f.get('evidence'),confirmed:f.has('confirmed')});
 }}>
  <div className="scs-fields">
   <label>店铺<select required disabled={!!row||!!shopId} value={shop} onChange={e=>{
    setShop(e.target.value);setCurrency(shops.get(e.target.value)?.currency||'CNY');
   }}><option value="">请选择店铺</option>
    {data.shops.map(s=><option key={s.id} value={s.id}>{s.name} · {s.site} · {s.id}</option>)}</select></label>
   <label>费用<select disabled={!!row||!!category} value={kind} onChange={e=>setKind(e.target.value)}>
    {Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
   <label>开始日期<input required disabled={!!row} type="date" min={from} max={end||to} value={start} onChange={e=>setStart(e.target.value)}/></label>
   <label>结束日期<input required disabled={!!row} type="date" min={start||from} max={to} value={end} onChange={e=>setEnd(e.target.value)}/></label>
   <label>原币<select value={currency} onChange={e=>setCurrency(e.target.value)}>
    {['CNY','USD','IDR','MYR','PHP','THB','VND'].map(c=><option key={c}>{c}</option>)}</select></label>
   <label>实际费用合计<input required type="number" min="0" step="0.01" name="amount" placeholder="请输入账单原币金额" defaultValue={row?String(row.amount_minor/100):''}/></label>
  </div>
  {missing&&<p role="alert">店铺 {shop} 未在当前千易店铺清单中找到，请先核对店铺。</p>}
  {conflict&&<p role="alert">该店 {conflict.from_date} 至 {conflict.to_date} 已有{labels[kind]}单 {conflict.source_reference}（{status[conflict.status]}）。请调整日期或在费用台账查看原单。</p>}
  <label>账单 / 消耗报表编号<input required name="reference" maxLength={240} defaultValue={row?.source_reference}/></label>
  <label>凭据与分摊依据<textarea required name="evidence" maxLength={1000} placeholder="填写原单依据，多店共用账单请说明本店分摊方式"/></label>
  <label className="scs-check"><input required type="checkbox" name="confirmed"/>已核对本店此期间完整费用，零费用有明确依据。{kind==='ads'?'广告仅填实际消耗，不含充值。':kind==='warehouse'?'已剔除平台代扣的履约费。':''}</label>
  <div className="scs-tools"><button className="btn primary" disabled={busy||!!conflict||missing}>提交复核</button>
   <button className="btn" type="button" disabled={busy} onClick={cancel}>取消</button></div>
 </form>;
}

function DecisionForm({items,voiding,data,busy,submit,cancel,from,to}:FormProps&{items:Row[];voiding:boolean;from:string;to:string}){
 const shops=shopsById(data.shops);
 const totals=new Map<string,number>();
 for(const r of items)totals.set(r.currency,(totals.get(r.currency)||0)+r.amount_minor);
 const batch=items.length>1;
 useDirtyGuard(true);
 return <form className="scs-form" onSubmit={e=>{
  e.preventDefault();
  const f=new FormData(e.currentTarget),evidence=f.get('evidence');
  void submit(batch?{action:'costStatementBatchReview',from,to,items:items.map(version),confirmed:f.has('confirmed'),evidence}:
    {action:voiding?'costStatementVoid':'costStatementReview',...version(items[0]),evidence});
 }}>
  <h3>{voiding?'作废费用单':batch?'批量独立复核':'独立复核'} · {items.length} 笔</h3>
  <strong>{[...totals].map(([c,m])=>c+' '+money(m)).join(' / ')}</strong>
  <div className="scs-evidence">{items.map(r=><article key={r.statement_key}>
   <strong>{shops.get(r.shop_id)?.name||r.shop_id} · {withAmount(r)}</strong>
   <small>{r.from_date} 至 {r.to_date} · {r.writer} · {r.source_reference}</small>
   <div>{r.evidence}</div>
  </article>)}</div>
  <label>{voiding?'作废原因与依据':'核对结论与依据'}<textarea name="evidence" required maxLength={1000}/></label>
  {batch&&<label className="scs-check"><input type="checkbox" name="confirmed" required/>已逐笔核对上述店铺、账期、金额和凭据，确认整批复核。</label>}
  <div className="scs-tools">
   <button className="btn primary" disabled={busy}>{voiding?'确认作废':batch?'确认复核 '+items.length+' 笔':'确认复核'}</button>
   <button type="button" className="btn" disabled={busy} onClick={cancel}>返回列表</button>
  </div>
 </form>;
}

function Ledger({from,to,shopId,category,mode,data,show,reload}:Props&{data:Data;show:(s:Screen)=>void;reload:()=>void}){
 const shops=shopsById(data.shops);
 const [pending,setPending]=useState(mode==='review'),[query,setQuery]=useState('');
 const [selected,setSelected]=useState<string[]>([]);
 const needle=query.trim().toLowerCase();
 const scoped=data.rows.filter(r=>(!shopId||r.shop_id===shopId)&&(!category||r.category===category));
 const queue=scoped.filter(r=>r.status==='pending');
 const visible=(pending?queue:scoped).filter(r=>!needle||[r.shop_id,shops.get(r.shop_id)?.name,labels[r.category],r.source_reference,r.writer].join(' ').toLowerCase().includes(needle));
 const outside=(r:Row)=>r.from_date<from||r.to_date>to;
 const eligible=visible.filter(r=>!outside(r)&&r.status==='pending'&&r.writer_id!==data.actorId);
 const checked=eligible.filter(r=>selected.includes(r.statement_key));
 const all=checked.length===Math.min(50,eligible.length);
 function toggle(key:string){setSelected(prev=>prev.includes(key)?prev.filter(k=>k!==key):[...prev,key]);}
 return <>
  <div className="scs-tools">
   <button className="btn" aria-pressed={!pending} onClick={()=>{setPending(false);setSelected([]);}}>全部 {scoped.length}</button>
   <button className="btn" aria-pressed={pending} onClick={()=>{setPending(true);setSelected([]);}}>待复核 {queue.length}</button>
   <input type="search" aria-label="筛选费用单" placeholder="店铺、费用、编号或登记人" value={query} onChange={e=>{setQuery(e.target.value);setSelected([]);}}/>
   <button type="button" className="btn" onClick={reload}>刷新</button>
  </div>
  {pending&&<div className="scs-tools scs-batch">
   <span>可由我复核 {eligible.length} 笔</span>
   <button className="btn" disabled={!eligible.length} onClick={()=>setSelected(all?[]:eligible.slice(0,50).map(r=>r.statement_key))}>
    {all&&checked.length?'取消全选':eligible.length>50?'选前 50 笔':'全选可复核'}</button>
   <button className="btn primary" disabled={!checked.length} onClick={()=>show({name:'approve',items:checked})}>批量复核 · {checked.length}</button>
  </div>}
  {visible.length===0?<p className="scs-empty">{needle?'没有符合筛选条件的记录。':pending?'该期间暂无待复核费用。':'本期尚无实际费用记录。'}</p>:
   <div className="scs-list">
   {visible.map(r=>{
    const own=r.writer_id===data.actorId,canCheck=r.status==='pending'&&!own&&!outside(r);
    const isSelected=selected.includes(r.statement_key);
    return <article key={r.statement_key} className={isSelected?'scs-picked':''}>
     <div className="scs-id">
      {pending&&canCheck&&<input type="checkbox" aria-label={'勾选 '+r.source_reference+' '+r.shop_id} checked={isSelected}
       disabled={checked.length>=50&&!isSelected} onChange={()=>toggle(r.statement_key)}/>}
      <div><strong>{shops.get(r.shop_id)?.name||r.shop_id}</strong>
       <small>{r.from_date} 至 {r.to_date}</small>
       <small>{r.writer}{r.reviewer?' → '+r.reviewer:''} · v{r.revision}</small></div>
     </div>
     <div><strong>{withAmount(r)}</strong>
      <small className={r.status==='pending'?'scs-attention':''}>{status[r.status]}{own&&r.status==='pending'?' · 本人登记，需他人复核':''}</small></div>
     <div>{r.source_reference}<details><summary>核对依据</summary>{r.evidence}</details></div>
     {outside(r)?<small>请切换至覆盖该单的完整账期</small>:r.status!=='void'&&<div className="scs-tools">
      {canCheck&&<button className="btn primary" onClick={()=>show({name:'approve',items:[r]})}>独立复核</button>}
      <button className="btn" onClick={()=>show({name:'edit',row:r})}>修订</button>
      <button className="btn" onClick={()=>show({name:'void',items:[r]})}>作废</button>
     </div>}
    </article>;
   })}
   </div>}
 </>;
}

export default function StoreCostStatements(props:Props){
 const {from,to,category,mode,onChanged,onBusyChange,onClose}=props;
 const [data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[sequence,setSequence]=useState(0);
 const [error,setError]=useState(''),[notice,setNotice]=useState('');
 const [screen,setScreen]=useState<Screen>(mode==='create'?{name:'edit'}:mode==='import'?{name:'import'}:{name:'ledger'});
 const saving=useRef(false),top=useRef<HTMLElement>(null);
 useEffect(()=>{
  let live=true;
  api(from,to).then(d=>{if(live)setData(d);}).catch(e=>{if(live)setError(e.message);});
  return()=>{live=false;};
 },[from,to,sequence]);
 function reload(){setData(null);setError('');setSequence(v=>v+1);}
 function show(next:Screen){
  setError('');setNotice('');setScreen(next);
  requestAnimationFrame(()=>top.current?.scrollIntoView({block:'nearest'}));
 }
 function cancel(){
  if((mode==='create'||mode==='import')&&onClose)onClose();
  else show({name:'ledger'});
 }
 async function submit(p:Action){
  if(saving.current)return;
  saving.current=true;setBusy(true);onBusyChange?.(true);setError('');
  try{
   const result=await api(from,to,p);
   const saved=p.action==='costStatementSave'||p.action==='costStatementBatchAds';
   show({name:'ledger'});
   setNotice(saved?'已提交 '+(result.count??1)+' 笔，请由另一位总部财务或管理员复核。':
    p.action==='costStatementVoid'?'费用已作废。':'已复核 '+(result.count??1)+' 笔，请在经营核算中核定相关店铺。');
   reload();onChanged();
  }catch(e){
   setError(e instanceof Error?e.message:'提交失败，请核对记录后重试');
   top.current?.scrollIntoView({block:'start'});
  }finally{saving.current=false;setBusy(false);onBusyChange?.(false);}
 }
 return <section ref={top} className="scs" aria-label="店铺实际费用">
  {screen.name==='ledger'&&<div className="scs-tools scs-heading">
   <strong>店铺实际费用</strong>
   <button type="button" className="btn" disabled={!data} onClick={()=>show({name:'edit'})}>登记费用合计</button>
   {!category&&<button type="button" className="btn" disabled={!data} onClick={()=>show({name:'import'})}>批量导入广告消耗</button>}
   <a href={'/?page=finance-workbench&financeTab=feeds&feed=ads'}>广告数据源 →</a>
  </div>}
  {error&&<p className="notice warn" role="alert">{error} <button className="btn" onClick={reload}>重新读取</button></p>}
  {notice&&<p className="scs-notice" role="status">{notice}</p>}
  {!data?(!error&&<p role="status">正在读取费用…</p>):
   screen.name==='import'?<Suspense fallback={<p>正在加载导入工具…</p>}>
    <StoreAdsImport key={from+to} from={from} to={to} shops={data.shops} rows={data.rows} busy={busy} onCancel={cancel}
     onSubmit={items=>submit({action:'costStatementBatchAds',from,to,items,confirmed:true})}/>
   </Suspense>:
   screen.name==='edit'?<EntryForm {...props} row={screen.row} data={data} busy={busy} submit={submit} cancel={cancel}/>:
   screen.name==='ledger'?<Ledger {...props} data={data} show={show} reload={reload}/>:
   <DecisionForm from={from} to={to} items={screen.items} voiding={screen.name==='void'} data={data} busy={busy} submit={submit} cancel={()=>show({name:'ledger'})}/>}
 </section>;
}
