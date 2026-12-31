'use client';
import QianyiSources from './qianyi-sources';
import DailyReview from './qianyi-daily-review';
import QianyiStock from './qianyi-stock';
import ErpReconciliation from './erp-reconciliation';
import {useCallback,useEffect,useRef,useState} from 'react';
import './qianyi-connection.css';
import './qianyi-daily-recheck.css';
type Labels=Record<string,string>;
type WarehouseRule={id:string;name:string;site:string;allocation:string};
type Config={syncEnabled:boolean;importEnabled:boolean;startDate:string;version:number;confirmed:boolean;stockSource:string;excludedSkus:string[];warehouseRules:WarehouseRule[]};
type Matching={exact:number;case:number;orderUnresolved:number;unresolved:number;
 rows:{sourceSku:string;sku:string;title:string;qty:number;groups:string[];method:string;candidates:string[]}[]};
type Run={id:string;status:string;error_code?:string;started_at:string;summary:{recheckOnly?:boolean;stockOnly?:boolean;sourceOnly?:boolean;
 sources?:{read:number;failed:number;skipped:number};errors?:{resource:string;message:string;code:string}[];
 dailyRecheck?:{linked:number;remaining:number;errors:number}}};
type ReviewData=Parameters<typeof DailyReview>[0]['data'];
type Connection=Omit<ReviewData,'settings'|'shops'> & {
 scopeHash:string;summary?:boolean;admin:boolean;finance:boolean;running:boolean;configured:boolean;pendingReplacements:number;
 sources:Parameters<typeof QianyiSources>[0]['sources'];matching:Matching;takeover:{enabled:boolean;startDate:string};
 shops:{id:string;name:string;active:number;site:string;channel:string;auth_status:string}[];
 batches:NonNullable<ReviewData['batches']>;
 daily:{scope:string;fetched_at:string;groups:{rows:{qty:number}[]}[]}[];
 stock:Parameters<typeof QianyiStock>[0]['data'] & {warehouseReview:{changes:string[];sites:string[];rules:WarehouseRule[]}};
 settings:{stock_source:string;sync_enabled:number;import_enabled:number;start_date:string;version:number;excluded_skus_json:string};
 stockIssues:{sku:string;site:string;channel:string;balance:number|null;shipped:number;date:string}[];
 settlements:{channel:string;from:string;to:string;count:number;amounts:{currency:string;count:number;net:number;missing:number}[]}[];
 snapshots:{kind:string;scope:string;count:number;fetched_at:string}[];runs:Run[];
};
const fmt=(v:unknown)=>Number(v).toLocaleString('zh-CN',{maximumFractionDigits:2});
const stamp=(v:string)=>v?new Date(v).toLocaleString('zh-CN',{hour12:false}):'尚未读取';
const tomorrow=()=>new Date(Date.now()+32*3600000).toISOString().slice(0,10);
const yesterday=()=>new Date(Date.now()-16*3600000).toISOString().slice(0,10);
const labels:Labels={preview:'待接管',review:'待核对',imported:'已入日报',success:'已完成',partial:'部分待重试',failed:'读取失败',running:'正在读取',interrupted:'中断待重试'};
const summaryUrl='/api/qianyi?summary=1';
async function readConnection(open:boolean,signal:AbortSignal,pollScope:string|undefined,clearAccess:()=>void){
 async function read(url:string){
  const response=await fetch(url,{cache:'no-store',signal});
  signal.throwIfAborted();
  if([401,403,404].includes(response.status)){
   clearAccess();
   return null;
  }
  const data=await response.json().catch(()=>{throw Error('千易状态读取失败，请稍后刷新。');});
  signal.throwIfAborted();
  if(!response.ok)throw Error(data.error||'读取失败');
  return data;
 }
 if(!open)return read(summaryUrl);
 // While a sync is running keep the current detail. Never reuse it across access changes.
 if(pollScope){
  const progress=await read(summaryUrl);
  if(!progress)return null;
  if(progress.scopeHash!==pollScope)clearAccess();
  else if(progress.running)return undefined;
 }
 return read('/api/qianyi');
}
export default function QianyiConnection({manage=false,financial=false,initialReviewId='',initialBatchId='',stockSite='',stockSku='',onApproved}:{manage?:boolean;financial?:boolean;initialReviewId?:string;initialBatchId?:string;stockSite?:string;stockSku?:string;onApproved?:()=>void}){
 const[data,setData]=useState<Connection|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[config,setConfig]=useState<Config|null>(null),[date,setDate]=useState(yesterday()),[open,setOpen]=useState(manage||!!initialReviewId),[directoryOpen,setDirectoryOpen]=useState(false);
 const awaitedRun=useRef('');
 const request=useRef<AbortController|null>(null);
 const clearAccess=useCallback(()=>{
  awaitedRun.current='';
  setData(null);setConfig(null);setMessage('');setDirectoryOpen(false);
  setError(initialReviewId?'无法读取这笔千易日报，请确认登录和总部财务权限。':'');
 },[initialReviewId]);
 const load=useCallback(async(pollScope?:string)=>{
  request.current?.abort();
  const controller=new AbortController();request.current=controller;
  try{
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]);
   const d=await readConnection(open,signal,pollScope,clearAccess);
   if(controller.signal.aborted||d===null)return;
   setError('');
   if(d){
    setData(d);
    if(awaitedRun.current&&!d.running&&!d.summary){
     const run=d.runs?.find((entry:Run)=>entry.id===awaitedRun.current);
     awaitedRun.current='';
     if(run?.summary?.sourceOnly&&run.summary.sources){
      const {read,failed,skipped}=run.summary.sources;
      setMessage('千易业务明细已读取 '+read+' 项，跳过 '+skipped+' 项，读取失败 '+failed+' 项。');
     }else if(run?.summary?.recheckOnly&&run.summary.dailyRecheck){
      const {linked,remaining,errors}=run.summary.dailyRecheck;
      setMessage(`日报核对结束，自动关联 ${linked} 组，仍待核 ${remaining} 组。`+(errors?'部分读取异常，请查看同步记录。':''));
     }else setMessage(run?.status==='success'?(run.summary?.stockOnly?'库存与出库已更新。':'千易数据已更新。'):run?.status==='partial'?'部分数据未能更新，请查看同步记录。':'请查看同步记录。');
     window.dispatchEvent(new Event('workflow-tasks-changed'));
    }
   }}
  catch(e){if(!controller.signal.aborted)throw e;}
  finally{if(request.current===controller)request.current=null;}
 },[open,clearAccess]);
 useEffect(()=>{let active=true;void Promise.resolve().then(()=>active?load():undefined).catch(e=>{if(active)setError(e.message);});return()=>{active=false;request.current?.abort();};},[load]);
 const pollScope=open&&!data?.summary?data?.scopeHash:undefined;
 useEffect(()=>{
  if(!data?.running||busy)return;
  const timer=setInterval(()=>{
   if(document.visibilityState==='visible'&&!request.current)void load(pollScope).catch(e=>setError(e.message));
  },4000);
  return()=>clearInterval(timer);
 },[data?.running,busy,load,pollScope]);
 async function act(input:Record<string,unknown>){request.current?.abort();setBusy(true);setError('');setMessage('');try{const r=await fetch('/api/qianyi',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}),d=await r.json();if(!r.ok)throw Error(d.error||'操作未完成');setData(d);setConfig(null);if(input.action==='approve')onApproved?.();
  if(r.status===202)awaitedRun.current=d.runs?.[0]?.id||'';
  if(['requestDaily','approve','reject','reconcileDaily','refreshCases','confirmStock'].includes(String(input.action)))window.dispatchEvent(new Event('workflow-tasks-changed'));
  setMessage(r.status===202?(input.action==='recheckDaily'?'后台正在重读并比对待核日报，离开页面也会继续。':'后台正在读取，离开页面也会继续。'):({approve:'已替代，销售日报已更新。',reject:'已退回，请经办人按复核意见重新比对。',requestDaily:'已提交，等待总部财务复核。',reconcileDaily:'已关联现有日报。',recheckDaily:'没有符合条件的待核日报。接管日前、已关账和待审批的记录不会自动关联。'} as Labels)[String(input.action)]||'已保存。');return true;}catch(e){setError((e as Error).message);return false;}finally{setBusy(false);}}
 if(!manage&&initialReviewId&&!data)return error?<p className="qy-error" role="alert">{error}</p>:<p role="status">正在读取日报复核申请…</p>;
 if(!manage&&(!data||(!data.shops.length&&!(financial&&data.finance)&&!data.pendingReplacements&&!initialReviewId)))return null;
 const latest=data?.daily[0],groups=latest?.groups||[],settings=data?.settings;
 return <section className="qy-panel" aria-label="千易 ERP 同步"><header className="qy-head"><div><h2>千易 ERP <span className={'qy-state '+(data?.configured?'ready':'')}>{data?.configured?'接口已配置':'等待配置'}</span></h2><p>{data?.running?'正在读取真实数据…':latest?`最近日报 ${latest.scope} · ${stamp(latest.fetched_at)}`:'自动读取店铺发货，按国家与平台归集'}</p></div><button className="btn" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'收起':data?.pendingReplacements?'日报待复核 · '+data.pendingReplacements:'查看同步'}</button></header>
  {error&&<p role="alert" className="qy-error">{error}</p>}{message&&<p role="status">{message}</p>}
  {open&&<>{!data||data.summary?<p role="status">正在读取同步明细…</p>:<>
   <div className="qy-stats"><div><span>在用店铺</span><b>{data.shops.filter((s)=>s.active).length}</b></div><div><span>最近日报发货件数</span><b>{groups.length?fmt(groups.reduce((n:number,g)=>n+g.rows.reduce((m:number,r)=>m+r.qty,0),0)):'—'}</b></div><div><span>需核对日报</span><b className={data.batches.some((b)=>b.status==='review')?'warn':''}>{data.batches.filter((b)=>b.status==='review').length}</b></div><div><span>自动销售接管</span><b>{data.takeover?.enabled?data.takeover.startDate:'尚未开启'}</b></div></div>
   {manage&&data.admin&&settings&&<><div className="qy-actions"><label>核对发货日<input type="date" value={date} max={yesterday()} onChange={e=>setDate(e.target.value)}/></label><button className="btn primary" disabled={busy||data.running||!data.configured} onClick={()=>void act({action:'sync',date})}>{data.running?'后台同步中…':'读取并核对'}</button><button className="btn" disabled={busy||data.running||!data.configured} onClick={()=>void act({action:'sync',date,days:7})}>重新核对近 7 天</button><button className="btn" disabled={busy||data.running} onClick={()=>setConfig({syncEnabled:!!settings.sync_enabled,importEnabled:!!settings.import_enabled,startDate:settings.start_date||tomorrow(),version:settings.version,confirmed:false,stockSource:settings.stock_source,excludedSkus:JSON.parse(settings.excluded_skus_json||'[]'),warehouseRules:data.stock.warehouseReview.rules})}>自动同步设置</button><button className="btn" onClick={()=>void load().catch(e=>setError(e.message))}>刷新</button></div>
    {data.stock.source==='qianyi'&&data.stock.warehouseReview?.changes.length>0&&<div className="qys-warn" role="status">
     <strong>仓库清单有变动 · 请核对自动同步设置</strong>
     <ul>{data.stock.warehouseReview.changes.map((label:string,i:number)=><li key={i}>{label}</li>)}</ul>
     {!!data.stock.warehouseReview.sites.length&&<p>{data.stock.warehouseReview.sites.join('、')}的旧余额仅供查询。请先核对千易启用仓库和账号权限，确认清单与分配后保存，再点「刷新库存与出库」。</p>}
    </div>}
    {config&&<form className="qy-config" onSubmit={e=>{e.preventDefault();void act({action:'configure',...config,excludedSkus:config.excludedSkus.map((x:string)=>x.trim()).filter(Boolean)});}}><h3>同步接管</h3><label><input type="checkbox" checked={config.syncEnabled} onChange={e=>setConfig({...config,syncEnabled:e.target.checked})}/>每 6 小时读取在用的五国 TikTok / Shopee 店铺</label><label><input type="checkbox" checked={config.importEnabled} onChange={e=>setConfig({...config,importEnabled:e.target.checked})}/>将核对通过的完整发货日报写入销售看板</label>{config.importEnabled&&<><label>开始接管日期<input type="date" required value={config.startDate} max={tomorrow()} onChange={e=>setConfig({...config,startDate:e.target.value})}/></label><label><input type="checkbox" required checked={config.confirmed} onChange={e=>setConfig({...config,confirmed:e.target.checked})}/>{config.stockSource==='qianyi'?'确认千易为实物库存来源；日报只记销售，不重复扣库。已有日报仅在比对无差异时自动关联。':'确认本系统库存已核准；新日报会扣库一次。已有手工日报的日期留待核对。'}</label></>}<label>不参与同步的商品编码<textarea value={config.excludedSkus.join('\n')} placeholder="每行一个千易 SKU" onChange={e=>setConfig({...config,excludedSkus:e.target.value.split('\n'),confirmed:false})}/></label><label>实物库存来源<select value={config.stockSource} onChange={e=>setConfig({...config,stockSource:e.target.value,confirmed:false})}><option value="local" disabled={settings.stock_source==='qianyi'}>本系统</option><option value="qianyi">千易实物库存</option></select></label>{config.stockSource==='qianyi'&&<div className="qy-table"><table><thead><tr><th>仓库</th><th>国家</th><th>可用量分配</th></tr></thead><tbody>{config.warehouseRules.map((r,i:number)=><tr key={r.id}><td>{r.name}</td><td>{r.site||'国家待核对'}</td><td><select required aria-label={r.name+'分配'} value={r.allocation} onChange={e=>setConfig({...config,warehouseRules:config.warehouseRules.map((x,n:number)=>n===i?{...x,allocation:e.target.value}:x),confirmed:false})}>{!r.allocation&&<option value="">请选择分配规则</option>}<option value="shared">TK / Shopee 各 50%</option><option value="TikTok">全部 TikTok</option><option value="Shopee">全部 Shopee</option></select></td></tr>)}</tbody></table><p>保留手动调拨和已锁份额。本地出入库未对账、待上架或隔离数量单独核对。</p></div>}<div className="qy-actions">{!config.importEnabled&&config.stockSource==='qianyi'&&<label><input type="checkbox" required checked={config.confirmed} onChange={e=>setConfig({...config,confirmed:e.target.checked})}/>确认仓库归属和份额分配</label>}<button className="btn primary" disabled={busy||!data.configured}>保存设置</button><button className="btn" type="button" onClick={()=>setConfig(null)}>取消</button></div></form>}
   </>}
   {manage&&data.admin&&<><button className="btn" onClick={()=>setDirectoryOpen(v=>!v)}>{directoryOpen?'收起在营核定':'核定在营店铺'}</button><button className="btn" disabled={busy||data.running} onClick={()=>void act({action:'refreshCases'})}>复查并登记来源差异</button>{directoryOpen&&<ErpReconciliation view="directory"/>}</>}
   {(financial||manage)&&data.finance&&data.sources?.length>0&&<QianyiSources key={data.scopeHash} sources={data.sources} admin={data.admin} disabled={busy||data.running||!data.configured} end={yesterday()} scheduled={!!settings?.sync_enabled} act={act}/>}
   <DailyReview key={initialBatchId} initialBatchId={initialBatchId} data={data} manage={manage} initialReviewId={initialReviewId} busy={busy} act={act}/>
   {manage&&data.admin&&data.stock&&<QianyiStock data={data.stock} error={error} initialSku={stockSku} initialSite={stockSite} configured={!!data.configured} busy={busy||data.running} act={act}/>}
   {manage&&data.admin&&data.matching&&<QianyiMatching data={data.matching}/>}
   {manage&&data.admin&&data.stockIssues?.length>0&&<details className="qy-matching"><summary>库存核对 · 最近发货日 {data.stockIssues.length} 项余额不足</summary><p className="qy-matching-note">这些发货数据已读取，库存差异仍需核对。这里对比本系统当前余额，不用千易仓库总量覆盖渠道库存。</p><div className="qy-table"><table><thead><tr><th>站点 / 平台</th><th>SKU</th><th>发货日期</th><th>当日已发货</th><th>系统当前余额</th></tr></thead><tbody>{data.stockIssues.map((r)=><tr key={r.site+r.channel+r.sku}><td>{r.site} · {r.channel}</td><td>{r.sku}</td><td>{r.date}</td><td>{fmt(r.shipped)}</td><td>{r.balance===null?'未建库存':fmt(r.balance)}</td></tr>)}</tbody></table></div></details>}
   {(financial||manage)&&data.finance&&<div className="qy-settlements"><h3>平台结算对账来源</h3><p>这是平台结算明细，银行到账仍由财务核销；未返回的记录保留待核对。</p>{data.settlements.map((s)=><article key={s.channel}><strong>{s.channel}</strong><span>{s.from} — {s.to} · {s.count} 条</span>{!s.amounts.length?<b>未返回记录 · 待核对</b>:s.amounts.map((a)=><b key={a.currency}>{a.count===a.missing?'待核对':fmt(a.net)} {a.currency}{a.missing?` · ${a.missing} 条金额待核`:''}</b>)}</article>)}</div>}
   {manage&&<details><summary>店铺与数据源</summary><div className="qy-table"><table><thead><tr><th>店铺</th><th>归属</th><th>状态</th></tr></thead><tbody>{data.shops.map((s)=><tr key={s.id}><td>{s.name}</td><td>{s.site} · {s.channel}</td><td>{s.active?'在用':'停用'} · {s.auth_status==='NORMAL'?'授权正常':'授权需核对'}</td></tr>)}</tbody></table></div><p>广告消耗仍使用广告报表；退货在千易登记后参与实物库存同步。</p>{data.snapshots.map((s)=><p key={s.kind+s.scope}>{({products:'商品',inventoryLogs:'库存流水读取记录',inventory:'仓库库存',warehouses:'仓库',returns:'退货退款',settlement:'平台结算'} as Labels)[s.kind]} · {s.count} 条 · {stamp(s.fetched_at)}</p>)}</details>}
   {manage&&data.runs.length>0&&<details><summary>同步记录</summary>{data.runs.map((r)=><div className="qy-run" key={r.id}><strong>{r.summary.recheckOnly?'待核日报 · ':r.summary.sourceOnly?'业务明细 · ':r.summary.stockOnly?'库存与出库 · ':''}{labels[r.status]||r.status}</strong> · {stamp(r.started_at)}{r.error_code&&<p>{r.error_code}</p>}{r.summary.errors?.map((e,i:number)=><p key={i}>{e.resource} · {e.message}（{e.code}）</p>)}</div>)}</details>}
  </>}</>}
 </section>;
}

function QianyiMatching({data}:{data:Matching}){
 const[query,setQuery]=useState(''),[onlyUnmatched,setOnlyUnmatched]=useState(true),[limit,setLimit]=useState(30);
 const rows=data.rows.filter((r)=>(!onlyUnmatched||!r.sku)&&`${r.sourceSku} ${r.sku||''} ${r.title}`.toLowerCase().includes(query.toLowerCase()));
 function exportRows(){
  const cell=(x:unknown)=>{let s=String(x??'');if(/^[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
  const text=[['千易SKU','系统SKU','商品','匹配结果','近7个日报发货件数','站点/平台'],...data.rows.map((r)=>[r.sourceSku,r.sku||'',r.title,({exact:'完全一致',case:'大小写唯一匹配',ambiguous:'多个候选，待核对',missing:'无对应商品'} as Labels)[r.method],r.qty,r.groups.join('；')])].map(r=>r.map(cell).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff'+text],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='千易SKU对照.csv';a.click();URL.revokeObjectURL(url);
 }
 return <details className="qy-matching"><summary>SKU 对照 · {data.exact+data.case} 已匹配 · {data.orderUnresolved} 个已发货 SKU 待核对</summary>
  <div className="qy-matching-summary"><span>完全一致 <b>{data.exact}</b></span><span>大小写唯一匹配 <b>{data.case}</b></span><span>待核对 <b>{data.unresolved}</b></span></div>
  <div className="qy-actions"><label>搜索商品<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setLimit(30);}} placeholder="千易 / 系统 SKU 或商品名称"/></label><label><input type="checkbox" checked={onlyUnmatched} onChange={e=>{setOnlyUnmatched(e.target.checked);setLimit(30);}}/>只看未匹配</label><button className="btn" onClick={exportRows}>导出全部对照</button></div>
  <div className="qy-table"><table><thead><tr><th>千易 SKU / 商品</th><th>系统 SKU</th><th>近 7 个日报发货件数</th><th>匹配结果</th></tr></thead><tbody>{rows.slice(0,limit).map((r)=><tr key={r.sourceSku}><td><strong>{r.sourceSku}</strong><div>{r.title||'商品名称待核对'}</div></td><td>{r.sku||'待核对'}</td><td>{fmt(r.qty)}<div>{r.groups.join(' · ')}</div></td><td>{({exact:'完全一致',case:'大小写唯一匹配',ambiguous:'多个候选，需核对',missing:'系统没有对应编码'} as Labels)[r.method]}{r.method==='ambiguous'&&<div>{r.candidates.join('、')}</div>}</td></tr>)}{!rows.length&&<tr><td colSpan={4}>{query?'没有符合搜索条件的商品。':'当前范围已全部匹配。'}</td></tr>}</tbody></table></div>
  {rows.length>limit&&<button className="btn" onClick={()=>setLimit(n=>n+30)}>继续显示（已显示 {limit} / {rows.length}）</button>}
  <p className="qy-matching-note">保留千易原始编码；仅将唯一对应的商品用于日报。不同款式、颜色、规格与升级后缀需单独核对。</p>
 </details>;
}
