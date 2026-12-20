'use client';
import {useEffect,useState} from 'react';
import {feedBook,readFeedFile} from '../lib/finance-feed-format.mjs';
import {DrivePicker} from './document-tools';
import './finance-feeds.css';

const kinds={bank:'印尼批发收款',ksher:'开时资金',ads:'Shopee 广告'};
type Kind=keyof typeof kinds;
const options=Object.keys(kinds) as Kind[];
const hints={
  bank:'仅导入已到账的印尼盾收入，按对公账户、客户编号或订单号核对。登记后到批发核销，可一款多单。',
  ksher:'归集填实收原币和手续费，零手续费请填 0。换汇、转款只对照原单，不发起资金操作。',
  ads:'按千易店铺和当地完整日核对实际消耗。未返回的日期不补零，费用需另一人复核。'
};
const labels:Record<string,string>={collection:'归集到账',conversion:'实际换汇',transfer:'人民币转款',bank:'银行收入',ads:'广告消耗',
  added:'新增',duplicate:'已存在',corrected:'更正',conflict:'冲突',applied:'已登记',linked:'已关联',ignored:'已排除',reopened:'已恢复'};
type Feed={kind:Kind;externalId:string;accountId:string;date:string;currency:string;transaction:string;amount:string;reference:string;
  customerCode:string;shopId:string;feeAmount:string;sourceAmount:string;destinationId:string;memo:string;evidence:string};
type Item=Feed&{id:string;followup?:{label:string;warning?:boolean};revision:number;edition:number;source:string;reason:string;action:string;ledgerId:string;reviewer:string;match?:{
  status:string;message:string;canLink?:boolean;canApply?:boolean;existingId?:string;candidates:{id:string;label:string;detail:string}[];
}};
type Run={at:string;status:string;added:number;empty:number;missingDays:number;failed:number;conflict:number;issues?:{accountId:string;message:string}[]};
type List={items:Item[];total:number;counts:Record<Kind,number>;last?:Run;enabled:boolean;automatic:boolean;running:boolean};
type Preview={summary:{added:number;corrected:number;conflict:number;duplicate:number};preview:(Feed&{row:number;status:string;issue:string})[]};
const localTime=(v:string)=>new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const money=(x:Feed)=>Number(x.amount).toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+(['conversion','transfer'].includes(x.transaction)?'CNY':x.currency);
function ledger(x:Item){
  if(x.kind==='bank')return '/?page=wholesale&view=finance&'+new URLSearchParams({month:x.date.slice(0,7),receipt:x.ledgerId||x.match?.existingId||''});
  if(x.kind==='ads')return '/?page=operating-finance&'+new URLSearchParams({month:x.date.slice(0,7),to:x.date,shopId:x.shopId});
  return '/?page=execution-finance&'+new URLSearchParams({treasuryStage:x.transaction,entity:x.ledgerId||x.match?.existingId||x.match?.candidates[0]?.id||''});
}
async function post(payload:object){
  const r=await fetch('/api/finance-feeds',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const reply=await r.json();
  if(!r.ok)throw Error(reply.error||'未保存，请刷新核对');
  return reply;
}
const coverage='已逐笔确认当天店铺全部广告消耗。若还有其他投放，请改用完整账单。';
type Operation=(payload:Record<string,unknown>,message:string)=>Promise<void>;
function Resolve({item:x,busy,submit}:{item:Item;busy:boolean;submit:Operation}){
  const m=x.match,choices=m?.candidates||[],link=m?.canLink,ignored=x.action==='ignored';
  const [action,setAction]=useState(ignored?'reopened':link?'linked':m?.canApply?'applied':'ignored');
  const [target,setTarget]=useState(choices.length===1?choices[0].id:'');
  const move=action==='applied',reasonLabel=action==='ignored'?'排除原因':action==='reopened'?'恢复原因':'核对依据';
  const result=action==='ignored'?'已排除，可在已排除列表恢复':action==='reopened'?'已恢复到待核对':link?'已关联原单，未新增账款':
    {bank:'已登记到账，请到批发核销分配订单',ksher:'已提交到账报告，等待独立核实',ads:'费用已提交，等待独立复核'}[x.kind];
  return <form className="ff-resolve" onSubmit={e=>{
    e.preventDefault(); const reason=String(new FormData(e.currentTarget).get('reason')||'');
    void submit({action,id:x.id,revision:x.revision,reason,confirmed:move,targetId:move?target:action==='linked'?m?.existingId:''},result);
  }}>
    <div className="ff-row">
      <select value={action} onChange={e=>setAction(e.target.value)} aria-label="处理方式">
        {link&&<option value="linked">仅关联已有原单</option>}
        {m?.canApply&&<option value="applied">{{bank:'登记银行实收',ksher:'提交到账报告',ads:'提交费用复核'}[x.kind]}</option>}
        {ignored?<option value="reopened">恢复核对</option>:<option value="ignored">排除此条</option>}
      </select>
      {move&&<select aria-label="匹配原单或客户" required value={target} onChange={e=>setTarget(e.target.value)}><option value="">选择原单或客户</option>
        {choices.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select>}
    </div>
    {move&&<label className="ff-check"><input type="checkbox" required/>{x.kind==='ads'?coverage:'已核实账户、原单归属及实际到账金额'}</label>}
    <div className="ff-row"><input key={action} type="text" name="reason" aria-label={reasonLabel} minLength={4} maxLength={300} required placeholder={reasonLabel+'，至少 4 个字'}/>
      <button className="btn primary" disabled={busy}>{action==='ignored'?'确认排除':ignored?'恢复核对':link?'确认关联':'确认提交'}</button></div>
  </form>
}
export default function FinanceFeeds(){
  const [kind,setKind]=useState<Kind>(()=>{const v=typeof window==='undefined'?'bank':new URLSearchParams(window.location.search).get('feed') as Kind;return options.includes(v)?v:'bank'}),[status,setStatus]=useState('pending'),[page,setPage]=useState(1),[q,setQ]=useState('');
  const [loaded,setData]=useState<{key:string;value:List}|null>(null),[refresh,setRefresh]=useState(0),[busy,setBusy]=useState(false),[selected,setSelected]=useState<string[]>([]);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[show,setShow]=useState(false),[replace,setReplace]=useState(false);
  const [file,setFile]=useState<{name:string;rows:unknown[];result:Preview}|null>(null);

  const key=JSON.stringify([kind,status,page,q,refresh]);
  const data=loaded?.key===key?loaded.value:null;
  useEffect(()=>{
    const ctl=new AbortController();

    fetch('/api/finance-feeds?'+new URLSearchParams({kind,status,page:String(page),q}),{cache:'no-store',signal:ctl.signal}).then(async r=>{
      const result=await r.json();if(!r.ok)throw Error(result.error);if(!ctl.signal.aborted){setData({key,value:result});setSelected([])};
    }).catch(e=>{if(!ctl.signal.aborted)setError(e.message)});
    return ()=>ctl.abort();
  },[kind,status,page,q,key]);
  function change(kind:Kind){
    setKind(kind);setStatus('pending');setPage(1);setQ('');setFile(null);setShow(false);setReplace(false);setNotice('');setError('');
    const u=new URL(window.location.href);u.searchParams.set('feed',kind);u.searchParams.set('financeTab','feeds');
    window.history.replaceState(window.history.state,'',u);
  }
  async function run(task:()=>Promise<void>){
    setError('');setNotice('');setBusy(true);
    try{await task()}catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  async function submit(payload:Record<string,unknown>,message:string){
    await run(async()=>{
      const result=await post({...payload,kind});
      if(payload.action==='import'){
        message='新增 '+result.summary.added+' 条，更正 '+result.summary.corrected+' 条，跳过重复 '+result.summary.duplicate+' 条。请在待核对中确认。';
        setFile(null);setReplace(false);setShow(false);setPage(1);setStatus('pending');setQ('');
      }
      if(payload.action==='batchAds'){
        message='已提交 '+result.applied+' 条费用待复核。';
        if(result.failed.length)setError(result.failed.map((f:{id:string;message:string})=>(data?.items.find(x=>x.id===f.id)?.externalId||'')+' '+f.message).join(' / '));
      }
      if(payload.action==='sync')message='读取结束，新增 '+result.added+' 条，跳过重复 '+result.duplicate+' 条。';
      setNotice(message);if(payload.action!=='import'&&payload.action!=='sync'&&data?.items.length===1&&page>1)setPage(page-1);setRefresh(n=>n+1);
    })
  }
  async function readFile(f:File){
    setFile(null);
          await run(async()=>{if(f.size>4*1024*1024)throw Error('请分批导入，每个文件最多 4 MB');
            const XLSX=await import('xlsx'),rows=readFeedFile(XLSX,kind,await f.arrayBuffer());
            const result=await post({kind,action:'preview',rows,replace});setFile({name:f.name,rows,result});
          });
  }
  const preview=file?.result.summary,last=data?.last,batch=data?.items.filter(x=>selected.includes(x.id))||[];
  const ready=data?.items.filter(x=>x.kind==='ads'&&x.match?.canApply)||[];
  return <section className="ff" aria-label="流水对账" aria-busy={busy}>
    <div className="ff-types">{options.map(v=><button type="button" disabled={busy} key={v} aria-pressed={kind===v} onClick={()=>change(v)}>
      {kinds[v]}<b>{data?.counts[v]??'—'}</b></button>)}</div>
    <div className="ff-row ff-head"><div><h3>{kinds[kind]}核对</h3><p>跨月待办 · {hints[kind]}</p></div>
      {data?.enabled&&<button type="button" className="btn" disabled={busy||data.running} onClick={()=>submit({action:'sync'},'')}>{data.running?'读取中':'读取最新流水'}</button>}
      <button type="button" className="btn primary" disabled={busy} onClick={()=>setShow(!show)}>{show?'收起导入':'导入流水'}</button>
    </div>
    {data&&<p className={last&&last.status!=='ok'?'ff-warning':''}>{data.enabled?(data.automatic?'已启用定时读取':'按需读取'):'当前为文件导入，未连接外部账户'}
      {last&&' · 最近读取 '+localTime(last.at)+'（北京） · 新增 '+last.added+' 条'}
      {!!last?.missingDays&&' · 缺 '+last.missingDays+' 个店铺日，未按零计'}
      {!!last?.empty&&' · '+last.empty+' 个账户无返回'}
      {!!last?.failed&&' · '+last.failed+' 个账户读取失败，请核对连接'}
      {!!last?.conflict&&' · '+last.conflict+' 个账户与原流水冲突，请复核报表'}</p>}
    {!!last?.issues?.length&&<details><summary>查看最近读取时需核对的账户与日期</summary>
      {last.issues.map(({accountId,message},i)=><p key={i}>账户 {accountId} · {message}</p>)}</details>}
    {show&&<div className="ff-upload">
      <p>仅导入已核实的流水，使用 YYYY-MM-DD 日期和原币数字，编号列用文本。每批最多 500 行。</p>
      {kind==='ksher'&&<p>交易类型填 collection（归集）、conversion（换汇）或 transfer（转款）。换汇和转款请填原金额、人民币实收及人民币手续费，转款还需收款账户识别号。</p>}
      <div className="ff-row">
        <button type="button" className="btn" disabled={busy} onClick={()=>run(async()=>{
          const XLSX=await import('xlsx');XLSX.writeFile(feedBook(XLSX,kind),kinds[kind]+'模板.xlsx');
        })}>下载模板</button>
        <label className="ff-check"><input type="checkbox" checked={replace} disabled={busy} onChange={e=>{setReplace(e.target.checked);setFile(null)}}/>更正已排除的原流水</label>
        <input type="file" aria-label="选择流水文件" accept=".csv,.xlsx,.xls" disabled={busy} onChange={e=>{
          const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f)void readFile(f);
        }}/>
        <DrivePicker key={kind+String(replace)} target={kind} busy={busy} onFile={readFile}/>
      </div>
      {file&&preview&&<><p>{file.name} · 新增 {preview.added} · 更正 {preview.corrected} · 重复 {preview.duplicate} · 冲突 {preview.conflict}</p>
        <div className="ff-preview">{file.result.preview.map(x=><div key={x.row} className={x.issue?'ff-warning':''}>
          第 {x.row} 行 · {labels[x.status]} · {x.date} · {x.accountId} · {x.externalId} · {money(x)} {x.issue}</div>)}</div>
        {preview.conflict>0&&<p className="ff-warning">本批暂不能导入。请核对差异，需要改正时先排除未登记的原行再用更正模式导入。</p>}
        <button className="btn primary" type="button" disabled={busy||!!preview.conflict||!(preview.added+preview.corrected)}
          onClick={()=>submit({action:'import',rows:file.rows,replace},'')}>确认导入待核对</button></>}
    </div>}
    {error&&<p role="alert" className="ff-warning">{error}</p>}
    {notice&&<p role="status" className="ff-notice">{notice}</p>}
    <form className="ff-row ff-search" key={kind+status+q} onSubmit={e=>{e.preventDefault();setPage(1);setQ(String(new FormData(e.currentTarget).get('q')||'').trim());setRefresh(n=>n+1);setError('')}}>
      <select aria-label="处理状态" value={status} disabled={busy} onChange={e=>{setPage(1);setStatus(e.target.value);setError('');setNotice('')}}>
        <option value="pending">待核对</option><option value="done">已登记或关联</option><option value="ignored">已排除</option></select>
      <input type="search" name="q" disabled={busy} maxLength={100} defaultValue={q} placeholder="流水号、账户、客户编号或日期" aria-label="搜索流水"/>
      <button className="btn" disabled={busy}>查询</button>
      {q&&<button type="button" className="btn" onClick={()=>{setQ('');setPage(1)}}>清除</button>}
    </form>
    {ready.length>0&&<form className="ff-batch" onSubmit={e=>{
      e.preventDefault();void submit({action:'batchAds',confirmed:true,reason:new FormData(e.currentTarget).get('reason'),
        records:batch.map(x=>({id:x.id,revision:x.revision,targetId:x.shopId}))},'');
    }}>
      <label className="ff-check"><input type="checkbox" checked={selected.length===ready.length} onChange={e=>setSelected(e.target.checked?ready.map(x=>x.id):[])}/>选择本页可提交的 {ready.length} 条</label>
      {batch.length>0&&<><label className="ff-check"><input type="checkbox" required/>{coverage}</label><div className="ff-row">
        <input name="reason" required minLength={4} maxLength={300} placeholder="整批核对依据，至少 4 个字"/>
        <button className="btn primary" disabled={busy}>逐笔提交 {batch.length} 条待复核</button></div></>}
    </form>}
    {!data&&!error&&<p role="status">正在核对原单…</p>}
    {data&&!data.items.length&&<p className="ff-empty">{q?'没有找到符合条件的流水':status==='pending'?'当前没有待核对流水。可导入账单，或查看已登记记录。':'当前没有此类流水'}</p>}
    {data?.items.map(x=>{
      const m=x.match,canEdit=m||x.action==='ignored';
      return <article className="ff-item" key={x.id}>
        <div className="ff-identity">
          {kind==='ads'&&m?.canApply&&<input type="checkbox" aria-label={'选择 '+x.externalId} checked={selected.includes(x.id)}
            onChange={e=>setSelected(e.target.checked?[...selected,x.id]:selected.filter(id=>id!==x.id))}/>}
          <div><strong>{money(x)}</strong><p>{x.date} · {labels[x.transaction]}</p><p>{x.externalId}</p><p>账户 {x.accountId}{x.destinationId&&' → '+x.destinationId}</p></div>
        </div>
        <div><b className={m&&!m.canLink&&m.status!=='matched'?'ff-review':''}>{m?(m.canLink?'可关联原单':m.status==='matched'?'已匹配，待确认':'需核对'):labels[x.action]}</b>
          <p>{[x.shopId&&'店铺 '+x.shopId,x.customerCode&&'客户 '+x.customerCode,x.reference!==x.externalId&&x.reference].filter(Boolean).join(' · ')}</p>
          {x.feeAmount&&<p>{x.sourceAmount&&'原额 '+x.sourceAmount+' '+x.currency+' · '}手续费 {x.feeAmount} {x.transaction==='collection'?x.currency:'CNY'}</p>}
          {x.followup&&<p className={x.followup.warning?'ff-warning':''}>{x.followup.label}</p>}
          <p>{m?.message||[x.reviewer,x.reason].filter(Boolean).join(' · ')}</p>
          {m?.candidates.map(c=><p key={c.id}><strong>{c.label}</strong> · {c.detail}</p>)}
          <small>{x.source==='file'?'文件导入':'自动读取'} · 第 {x.edition} 版 {[x.memo,x.evidence].filter(Boolean).join(' · ')}</small>
        </div>
        <div className="ff-actions"><a href={ledger(x)}>{{bank:'批发核销',ksher:'资金执行',ads:'店铺费用'}[kind]} →</a>
          {canEdit&&<details><summary>{m?.canLink?'关联原单':m?.canApply?'核对处理':m?'排除此条':'恢复核对'}</summary>
            <Resolve item={x} busy={busy} submit={submit}/></details>}</div>
      </article>
    })}
    {data&&<div className="ff-row ff-page"><span>共 {data.total} 条 · 第 {page} 页</span><button className="btn" disabled={busy||page===1} onClick={()=>setPage(page-1)}>上一页</button>
      <button className="btn" disabled={busy||page*15>=data.total} onClick={()=>setPage(page+1)}>下一页</button></div>}
  </section>
}
