'use client';
import {useEffect,useState} from 'react';
import './qianyi-sources.css';

type Source = {
 key:string;group:string;label:string;lookup:boolean;current:boolean;placeholder?:string;
 last:null|{run_id:string;count:number;from_date:string;to_date:string;fetched_at:string};
 attempt:null|{status:string;message?:string;code?:string;issues?:number;at:string};
};
type Props={sources:Source[];admin:boolean;disabled:boolean;end:string;scheduled:boolean;
 act:(body:Record<string,unknown>)=>Promise<boolean>};
type Data={page:number;limit:number;total:number;columns:Record<string,string>;rows:Record<string,string|number|boolean>[]};
const stamp=(iso:string)=>new Date(iso).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const display=(v:unknown)=>v==null||v===''?'—':typeof v==='boolean'?(v?'是':'否'):String(v);
const notices:Record<string,string>={
 订单:'按店铺当地发货日核对。采购、头程和调拨保留原币，缺少费用不补零。可从运营毛利的订单明细追溯来源。',
 资金:'回款、提现和交易按平台原币展示。与已有结算明细可能重叠，仅供对账，不重复计入收入。',
 库存:'按仓库核对进销存和入库单。库龄及 SBS 库存显示读取时的存量。只读查询不会增加可售库存。',
 采购与物流:'按采购和物流更新日期查询。可用业务单号、跟踪号或 SKU 核对，收货数量以仓库实收为准。',
 商品:'展示千易当前商品分类、款号与规格。参考采购成本仅用于核对，不改变已核定的财务成本。'
};

function SourceRow({row,entries,primary}:{row:Data['rows'][number];entries:[string,string][];primary:[string,string][]}){
 const [open,setOpen]=useState(false);
 const values=entries.filter(([k])=>row[k]!=null);
 return <>
  <tr>{primary.map(([k])=><td key={k} className={k==='issue'?'qyx-warn':''}>{display(row[k])}</td>)}
   <td><button type="button" className="btn" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起':row.issue?'待核':'明细'}</button></td>
  </tr>
  {open&&<tr className="qyx-detail"><td colSpan={primary.length+1}>
   <dl>{values.map(([k,label])=><div key={k}><dt>{label}</dt><dd className={k==='issue'?'qyx-warn':''}>{display(row[k])}</dd></div>)}</dl>
   <small>仅列出千易返回的字段。未提供的金额待核实。</small>
  </td></tr>}
 </>;
}

function SourceRows({source}:{source:Source}){
 const [term,setTerm]=useState(''),[query,setQuery]=useState({term:'',page:1});
 const [response,setResponse]=useState<{query:typeof query;data?:Data;error?:string}>();
 const [wide,setWide]=useState(false);
 const runId=source.last!.run_id;
 useEffect(()=>{
  const controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
  const params=new URLSearchParams({key:source.key,runId,term:query.term,page:String(query.page)});
  void (async()=>{
   try{
    const answer=await fetch('/api/qianyi?'+params,{cache:'no-store',signal});
    const data=await answer.json();
    if(!answer.ok)throw Error(data.error||'读取明细失败');
    if(!controller.signal.aborted)setResponse({query,data});
   }catch(e){if(!controller.signal.aborted)setResponse({query,error:(e as Error).message});}
  })();
  return ()=>controller.abort();
 },[query,source.key,runId]);
 const result=response?.query===query?response:undefined;
 const data=result?.data;
 const entries=Object.entries(data?.columns||{});
 const primary=wide?entries:entries.slice(0,6);
 const compact=entries.length>6;
 return <div className="qyx-rows">
  <form className="qyx-line" onSubmit={e=>{e.preventDefault();setQuery({term:term.trim(),page:1});}}>
   <input aria-label="查询同步明细" type="search" placeholder="订单号、SKU、店铺或仓库" maxLength={128} value={term} onChange={e=>setTerm(e.target.value)}/>
   <button className="btn" type="submit">查明细</button>
   {query.term&&<button className="btn" type="button" onClick={()=>{setTerm('');setQuery({term:'',page:1});}}>重置</button>}
   {compact&&<button type="button" className="btn qyx-wide" aria-pressed={wide} onClick={()=>setWide(!wide)}>{wide?'精简表格':'全部列'}</button>}
   <small>{data&&('共 '+data.total.toLocaleString('zh-CN')+' 条')}</small>
  </form>
  {!result?<p role="status">正在读取明细…</p>:result.error?<p role="alert">{result.error}</p>:!data?.rows.length?
   <p>{query.term?'未找到对应明细，请调整关键词。':'该次查询没有返回记录，未据此认定金额或库存为零。'}</p>:
   <>
    <div className="qyx-scroll" role="region" aria-label={source.label+'明细'}>
     <table><thead><tr>{primary.map(([k,label])=><th key={k}>{label}</th>)}<th>核对</th></tr></thead>
      <tbody>{data.rows.map((row,i)=>
       <SourceRow row={row} entries={entries} primary={primary} key={i}/>
      )}</tbody>
     </table>
    </div>
    {data.total>data.limit&&<div className="qyx-line">
     <button type="button" className="btn" disabled={query.page<=1} onClick={()=>setQuery({...query,page:query.page-1})}>上一页</button>
     <span>{query.page} / {Math.ceil(data.total/data.limit)}</span>
     <button type="button" className="btn" disabled={query.page*data.limit>=data.total} onClick={()=>setQuery({...query,page:query.page+1})}>下一页</button>
    </div>}
   </>}
 </div>;
}

function state(s:Source){
 if(s.attempt?.status==='failed')return '读取失败';
 if(s.attempt?.status==='skipped')return '本次跳过';
 if(!s.last)return s.lookup?'按需查询':'等待读取';
 return s.last.count.toLocaleString('zh-CN')+' 条'+(s.attempt?.issues?' · 待核 '+s.attempt.issues:'');
}

export default function QianyiSources({sources,admin,disabled,end,scheduled,act}:Props){
 const [open,setOpen]=useState(false),[group,setGroup]=useState('订单'),[key,setKey]=useState('orderCost');
 const [text,setText]=useState(''),[days,setDays]=useState(7),[date,setDate]=useState(end);
 const failed=sources.filter(s=>s.attempt?.status==='failed');
 const groups=[...new Set(sources.map(s=>s.group)),...(failed.length?['读取失败']:[])];
 const current=groups.includes(group)?group:'订单';
 const filtered=current==='读取失败'?failed:sources.filter(s=>s.group===current);
 const source=filtered.find(s=>s.key===key)??filtered[0];
 const auto=sources.filter(s=>!s.lookup);
 const run=(all:boolean)=>void act({action:'syncSources',date,days,...(all?{}:{key:source.key,text:source.lookup?text.trim():''})});
 return <details className="qyx" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>千易业务明细 <span>定时来源 {auto.length} 项 · 按需查询 {sources.length-auto.length} 项</span>
   {!!failed.length&&<b className="qyx-warn"> {failed.length} 项读取失败</b>}
  </summary>
  {open&&source&&<div className="qyx-content">
   {admin&&<div className="qyx-line">
    <label>截止日 <input type="date" aria-label="来源截止日" max={end} min={new Date(Date.parse(end)-89*86400000).toISOString().slice(0,10)} value={date} onChange={e=>setDate(e.target.value)}/></label>
    <select aria-label="同步天数" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={7}>近 7 天</option><option value={1}>单日</option></select>
    <button className="btn primary" type="button" disabled={disabled||!date||date>end} onClick={()=>run(true)}>同步全部定时来源</button>
    <small>{scheduled?'每 6 小时自动同步':'定时同步未开启'} · 只读核对，不过账或扣库</small>
   </div>}
   <div className="qyx-line qyx-tabs" role="group" aria-label="千易业务分类">
    {groups.map(g=><button type="button" key={g} aria-pressed={current===g} onClick={()=>{setGroup(g);setKey('');setText('');}}>{g}</button>)}
   </div>
   <div className="qyx-options">
    {filtered.map(s=><button key={s.key} type="button" aria-pressed={source.key===s.key} onClick={()=>{setKey(s.key);setText('');}}>
     <strong>{s.label}</strong>
     <span className={s.attempt?.status==='failed'?'qyx-warn':''}>{state(s)}</span>
    </button>)}
   </div>
   <div className="qyx-line"><strong>{source.label}</strong>
    {source.last&&<small>{source.current?'当前快照':source.last.from_date+' 至 '+source.last.to_date} · 上次成功 {stamp(source.last.fetched_at)}</small>}
    {admin&&<>{source.lookup&&<input key={source.key} aria-label={source.label+'条件'} placeholder={source.placeholder} value={text} maxLength={720} onChange={e=>setText(e.target.value)}/>}
     <button type="button" className="btn" disabled={disabled||!date||date>end||source.lookup&&!text.trim()} onClick={()=>run(false)}>{source.lookup?'按条件查询':'只同步本项'}</button>
    </>}
   </div>
   {source.attempt?.message&&<p className="qyx-warn" role="status">{stamp(source.attempt.at)} · {source.attempt.message} {source.attempt.code}{source.last?'。下方保留上次成功的结果。':''}</p>}
   <p>{notices[source.group]}</p>
   {source.last&&<SourceRows key={source.key+source.last.run_id} source={source}/>}
  </div>}
 </details>;
}
