'use client';
import {useState} from 'react';
type Row={site?:string;sku?:string;name?:string;stockKnown?:boolean;sourceState?:string;sourceSeenAt?:string;sourceCheckedAt?:string;physicalTotal?:number|null;physicalAvailable?:number|null;physicalAllocated?:number|null;physicalUnavailable?:number|null;historicalPhysicalTotal?:number|null};
const n=(x:unknown)=>x==null?'—':Number(x).toLocaleString('zh-CN');
const time=(x?:string)=>x?new Date(x).toLocaleString('zh-CN',{hour12:false}):'尚未读取';
export default function QianyiStockView({rows}:{rows:Row[]}){
 const [query,setQuery]=useState(''),[page,setPage]=useState(0);
 const physical=[...new Map(rows.map(r=>[JSON.stringify([r.site,r.sku]),r])).values()];
 const filtered=physical.filter(r=>`${r.site} ${r.sku} ${r.name}`.toLowerCase().includes(query.trim().toLowerCase()));
 const limit=40,current=Math.min(page,Math.max(0,Math.ceil(filtered.length/limit)-1)),known=physical.filter(r=>r.stockKnown),missing=physical.length-known.length;
 return <section className="panel" aria-label="千易实物库存"><div className="panel-head"><div><h2>千易实物库存</h2><p>{missing?`${missing} 项未取得当前数量，历史值不计入合计`:'按国家与 SKU 汇总，不重复计算渠道份额'}</p></div><label>搜索<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}} placeholder="国家、SKU 或品名"/></label></div>
 <div className="metrics">{([['在库总量','physicalTotal'],['千易可用','physicalAvailable'],['千易已占用','physicalAllocated'],['千易不可用','physicalUnavailable']] as const).map(([title,key])=><div className="metric" key={key}><div className="label">{title}{missing?' · 已返回部分':''}</div><div className="value">{known.length?n(known.reduce((s,r)=>s+Number(r[key]||0),0)):'待同步'}</div></div>)}</div>
 <div className="table-wrap"><table><thead><tr><th>国家 / SKU</th><th>在库</th><th>可用</th><th>占用 / 不可用</th><th>数据状态</th><th>同步 / 检查时间</th></tr></thead><tbody>{filtered.slice(current*limit,(current+1)*limit).map(r=><tr key={`${r.site}|${r.sku}`}><td>{r.site}<br/><strong>{r.sku}</strong><br/>{r.name}</td><td>{n(r.physicalTotal)}</td><td>{n(r.physicalAvailable)}</td><td>{n(r.physicalAllocated)} / {n(r.physicalUnavailable)}</td><td>{r.stockKnown?'千易已返回':r.sourceState==='missing'?'本次未返回':'尚未读取'}{!r.stockKnown&&r.historicalPhysicalTotal!=null&&<div className="muted">历史在库 {n(r.historicalPhysicalTotal)} · {time(r.sourceSeenAt)}</div>}</td><td>{!r.stockKnown&&<span className="muted">最近检查<br/></span>}{time(r.stockKnown?r.sourceSeenAt:r.sourceCheckedAt)}</td></tr>)}</tbody></table></div>
 {filtered.length>limit&&<div className="form-actions"><button className="btn" disabled={!current} onClick={()=>setPage(current-1)}>上一页</button><span>{current+1} / {Math.ceil(filtered.length/limit)}</span><button className="btn" disabled={(current+1)*limit>=filtered.length} onClick={()=>setPage(current+1)}>下一页</button></div>}
 </section>;
}
