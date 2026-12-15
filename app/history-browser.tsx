"use client";
import SkuLabel from './sku-label';
import {useEffect,useMemo,useState} from 'react';
import {historyColumn,historyValue} from '../lib/history-query.mjs';
type Row=Record<string,unknown>&{id:string;sku?:string|null};
type Page={scopeNotice?:string;total:number;page:number;pages:number;pageSize:number;columns:string[];rows:Row[]};
type Props={initialSearch?:string;kind:string;actor:Record<string,unknown>;refreshToken?:unknown;actions?:(r:Row)=>React.ReactNode};
function detailText(value:unknown){try{return JSON.stringify(JSON.parse(String(value||'{}')),null,2)}catch{return String(value||'—')}}
const titles:Record<string,string>={movements:'库存变动记录',sales:'销售明细',imports:'全部导入批次',audit:'操作日志'};
export default function HistoryBrowser(props:Props){
  const {id,role,site,channel}=props.actor;
  return <HistoryQuery key={JSON.stringify([id,role,site,channel,props.kind])} {...props}/>;
}
function HistoryQuery({kind,actor,refreshToken,actions,initialSearch=''}:Props){
  const [draft,setDraft]=useState({from:'',to:'',site:actor.role==='运营'?String(actor.site||''):'',channel:actor.role==='运营'?String(actor.channel||''):'',search:initialSearch}),[query,setQuery]=useState(draft),[page,setPage]=useState(1),[exporting,setExporting]=useState(false);
  const request=useMemo(()=>({query,kind,page,refreshToken}),[query,kind,page,refreshToken]);
  const [loaded,setLoaded]=useState<{request:typeof request;data?:Page;error?:string}>();
  const busy=loaded?.request!==request,result=busy?null:loaded?.data,error=busy?'':loaded?.error;
  const setError=(message:string)=>setLoaded(prev=>prev?.request===request?{...prev,error:message}:prev);
  useEffect(()=>{
    const abort=new AbortController();
    fetch('/api/system?'+new URLSearchParams({...request.query,history:request.kind,page:String(request.page),pageSize:'50'}),{cache:'no-store',signal:abort.signal})
      .then(async r=>{const v=await r.json();if(!r.ok)throw Error(v.error||'查询失败');return v;})
      .then(data=>{if(!abort.signal.aborted)setLoaded({request,data})})
      .catch(e=>{if(!abort.signal.aborted)setLoaded({request,error:e.message})});
    return()=>abort.abort();
  },[request]);
  const download=async()=>{setExporting(true);try{const r=await fetch('/api/system?'+new URLSearchParams({...query,history:kind,export:'1'}),{cache:'no-store'});if(!r.ok){const v=await r.json();throw Error(v.error||'导出失败');}const url=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=url;a.download=`${titles[kind]}-${query.from||'全部'}-${query.to||'至今'}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}catch(e){setError(e instanceof Error?e.message:'导出失败');}finally{setExporting(false);}};
  const columns=(result?.columns||[]).filter((k:string)=>!['id','import_key','reversal_reason'].includes(k));
  return <section className="panel history-browser"><div className="panel-head"><div><h4>{titles[kind]}</h4><p>{result?.scopeNotice?result.scopeNotice+' 导出范围与筛选结果一致。':'按日期和关键词查询全部历史；导出包含当前筛选的全部记录。事件日期按北京时间。'}</p></div><button className="btn" disabled={busy||exporting||!result?.total} onClick={download}>{exporting?'正在导出…':'导出筛选 CSV'}</button></div>
    <form className="history-filters" onSubmit={e=>{e.preventDefault();setPage(1);setQuery({...draft})}}>
      <label>开始日期<input type="date" value={draft.from} max={draft.to} onChange={e=>setDraft({...draft,from:e.target.value})}/></label><label>结束日期<input type="date" value={draft.to} min={draft.from} onChange={e=>setDraft({...draft,to:e.target.value})}/></label>
      {kind!=='audit'&&<><label>站点<select value={draft.site} disabled={actor.role==='运营'} onChange={e=>setDraft({...draft,site:e.target.value})}><option value="">全部</option>{['马来西亚','印尼','泰国','越南','菲律宾'].map(s=><option key={s}>{s}</option>)}</select></label><label>渠道<select value={draft.channel} disabled={actor.role==='运营'} onChange={e=>setDraft({...draft,channel:e.target.value})}><option value="">全部</option>{['TikTok','Shopee','线下分销'].map(s=><option key={s}>{s}</option>)}</select></label></>}
      <label>关键词<input type="search" placeholder={kind==='audit'?'操作 / 对象 / 操作人':'SKU / 凭证 / 文件名称'} value={draft.search} onChange={e=>setDraft({...draft,search:e.target.value})}/></label><button className="btn primary" disabled={busy}>查询</button>
    </form>
    {error&&<p className="notice error" role="alert">{error}</p>}{busy&&<p role="status">正在读取当前筛选…</p>}
    {result&&!busy&&<><div className="history-result-meta">共 {result.total.toLocaleString()} 条 · 第 {result.page} / {result.pages} 页 · 每页 {result.pageSize} 条</div><div className="table-wrap"><table><thead><tr>{columns.map((k:string)=><th key={k}>{historyColumn(k)}</th>)}{actions&&<th>操作</th>}</tr></thead><tbody>{result.rows.map((r:Row)=><tr key={r.id}>{columns.map((k:string)=><td key={k}>{k==='sku'?<SkuLabel sku={r[k]}/>:k==='detail_json'?<details><summary>查看变更内容</summary><pre className="history-json">{detailText(r[k])}</pre></details>:String(historyValue(k,r[k])??'—')}</td>)}{actions&&<td>{actions(r)}</td>}</tr>)}{!result.rows.length&&<tr><td colSpan={columns.length+1}>当前筛选没有记录，可扩大日期范围。</td></tr>}</tbody></table></div><div className="report-pagination"><button className="btn" disabled={result.page<=1} onClick={()=>setPage(result.page-1)}>上一页</button><span>{result.page} / {result.pages}</span><button className="btn" disabled={result.page>=result.pages} onClick={()=>setPage(result.page+1)}>下一页</button></div></>}
  </section>;
}
