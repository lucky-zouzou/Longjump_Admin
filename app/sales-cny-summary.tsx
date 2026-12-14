"use client";
import {useId,useMemo,useState} from 'react';
import ContextHelp from './context-help';
import {ComparisonBars} from './dashboard-visuals';
import type {Report} from './sales-dashboard';
const n=(value:unknown)=>value==null?'未填报':Number(value).toLocaleString('zh-CN',{maximumFractionDigits:2});
export type AmountRecord={
 date:string;site:string;channel:string;currency:string;qty:number|null;records:number|null;
 reason:string;source?:string;shopName?:string;amount?:number|null;
};
export type AmountSummary={
 qty:number;averagePrice:number|null;revenueCny:number|null;adCostCny:number|null;
 revenueMissing:number;costMissing:number;unconverted:number;revenueComplete:boolean;costComplete:boolean;
 knownAveragePrice?:number|null;knownQty?:number|null;missingQty?:number|null;
 amountCoverage?:number|null;recoveredQty?:number|null;
};
const currencyLabel=(currency:string)=>!currency||currency==='UNKNOWN'?'币种未标':currency;
const qtyLabel=(qty:number|null|undefined)=>qty==null?'—':n(qty)+' 件';
const coverageLabel=(ratio:number)=>{
 if(ratio>0&&ratio<0.00005)return '<0.01%';
 if(ratio<1&&ratio>=0.99995)return '>99.99%';
 return n(ratio*100)+'%';
};

export function amountExportSummary(total:AmountSummary){
 return {
  整体成交均价CNY:total.averagePrice??null,已知金额均价CNY:total.knownAveragePrice??null,
  已知金额件数:total.knownQty??null,待核金额件数:total.missingQty??null,
  '金额覆盖率（%）':total.amountCoverage==null?null:Number((total.amountCoverage*100).toFixed(6)),
  自动补齐件数:total.recoveredQty??null,
 };
}
export function amountExportRows(rows:AmountRecord[],recovered:boolean){
 return rows.map(r=>({
  日期:r.date,站点:r.site,渠道:r.channel,店铺:r.shopName||'',原币:currencyLabel(r.currency),
  件数:r.qty,记录数:r.records,...(recovered?{补齐金额原币:r.amount??null}:{}),
  来源:r.source||'',[recovered?'补齐依据':'待核原因']:r.reason,
 }));
}

function AmountTrace({issues,recoveries}:{issues:AmountRecord[];recoveries:AmountRecord[]}){
 const [tab,setTab]=useState<'missing'|'recovered'>(issues.length?'missing':'recovered');
 const [search,setSearch]=useState('');
 const [page,setPage]=useState(0);
 const recovered=!issues.length||(recoveries.length>0&&tab==='recovered');
 const entries=recovered?recoveries:issues;
 const rows=useMemo(()=>{
  const query=search.trim().toLowerCase();
  return query?entries.filter(r=>[r.date,r.site,r.channel,r.shopName,r.currency,r.reason,r.source].join(' ').toLowerCase().includes(query)):entries;
 },[search,entries]);
 const pages=Math.max(1,Math.ceil(rows.length/10)),current=Math.min(page,pages-1);
 const title=recovered?'已自动补齐':'待核金额';
 return <section className="panel cny-trace" aria-label="销售金额明细">
  <div className="cny-trace-tools">
   {issues.length>0&&recoveries.length>0?<div className="chart-mode" role="group" aria-label="金额核对状态">
    <button type="button" aria-pressed={!recovered} onClick={()=>{setTab('missing');setPage(0);setSearch('');}}>待核金额</button>
    <button type="button" aria-pressed={recovered} onClick={()=>{setTab('recovered');setPage(0);setSearch('');}}>已自动补齐</button>
   </div>:<h4>{title}</h4>}
   <input type="search" aria-label="搜索销售金额明细" placeholder="日期、站点、店铺或原因" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/>
  </div>
  <div className="table-wrap"><table aria-label={title}>
   <thead><tr><th>日期</th><th>站点 / 渠道 / 店铺</th><th>原币</th><th className="num">件数</th><th className="num">记录数</th>{recovered&&<th className="num">补齐金额（原币）</th>}<th>{recovered?'补齐依据':'待核原因'}</th></tr></thead>
   <tbody>{rows.slice(current*10,current*10+10).map((r,i)=><tr key={i}>
    <td>{r.date}</td><td>{r.site} · {r.channel}{r.shopName&&<small className="report-secondary">{r.shopName}</small>}</td>
    <td>{currencyLabel(r.currency)}</td><td className="num"><strong>{r.qty==null?'—':n(r.qty)}</strong></td><td className="num">{r.records==null?'—':n(r.records)}</td>
    {recovered&&<td className="num">{r.amount==null?'—':n(r.amount)}</td>}
    <td>{r.reason}{r.source&&<small className="report-secondary">{r.source}</small>}</td>
   </tr>)}{!rows.length&&<tr><td colSpan={recovered?7:6}>没有匹配的明细</td></tr>}</tbody>
  </table></div>
  {pages>1&&<div className="report-pagination"><span>第 {current+1}/{pages} 页</span>
   <button type="button" className="btn" disabled={!current} onClick={()=>setPage(current-1)}>上一页</button>
   <button type="button" className="btn" disabled={current===pages-1} onClick={()=>setPage(current+1)}>下一页</button>
  </div>}
 </section>;
}

function AverageMetric({total,open,onToggle,detailsId} :{total:AmountSummary;open:boolean;onToggle?:()=>void;detailsId:string}){
 const partial=!total.revenueComplete;
 const price=partial?total.knownAveragePrice:total.averagePrice;
 const noSales=total.qty===0&&total.revenueCny==null&&!total.revenueMissing;
 const coverage=total.amountCoverage;
 const caption=partial&&!noSales?'已知金额均价':'整体成交均价';
 const notes=[
  partial&&total.knownQty!=null&&total.knownQty>0?'已计 '+qtyLabel(total.knownQty):'',
  total.missingQty?'待核 '+qtyLabel(total.missingQty):'',
  (total.recoveredQty??0)>0?'自动补齐 '+qtyLabel(total.recoveredQty):'',
 ].filter(Boolean);
 return <div className={'metric cny-average'+(onToggle?' is-clickable':'')}>
  <div className="label">{caption}</div>
  <div className="cny-price-row">
   <div className="value">{price!=null?'¥'+n(price):noSales?'暂无销售记录':total.qty<=0?'净销量不足':'暂无可用均价'}{price!=null&&<small> / 件</small>}</div>
   {coverage!=null&&<div className="cny-coverage">
    <span>金额覆盖率 <strong>{coverageLabel(coverage)}</strong></span>
    <div aria-hidden="true"><i style={{width:coverage*100+'%'}}/></div>
   </div>}
  </div>
  <div className="foot">
   <span>{notes.length?notes.join(' · '):'人民币销售额 ÷ 同范围销售件数'}</span>
   {onToggle&&<button type="button" aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>{open?'收起明细':'查看明细'} <span aria-hidden="true">{open?'⌃':'⌄'}</span></button>}
  </div>
 </div>;
}

function Original({rows,field}:{rows:Report['scopes'];field:'revenue'|'adCost'}){
 const sums=new Map<string,{amount:number|null;missing:boolean}>();
 for(const row of rows){const old=sums.get(row.currency)||{amount:null,missing:false};if(row[field]!=null)old.amount=(old.amount??0)+row[field];old.missing ||= Boolean(row[field==='revenue'?'revenueMissing':'costMissing']);sums.set(row.currency,old);}
 return <>{[...sums].map(([currency,value])=><div key={currency}>{n(value.amount)} {currency==='UNKNOWN'?'币种未标':currency}{value.missing&&<small className="report-missing">部分未填报</small>}</div>)}{!rows.length&&'暂无数据'}</>;
}
export default function SalesCnySummary({report,period}:{report:Report;period:string}){
 const [open,setOpen]=useState(false);
 const detailsId=useId();
 const c=report.cny;if(!c)return null;const {fx,total,sites}=c;
 const financial=c.mode==='financial';
 const trace=!financial&&!!(c.amountIssues?.length||c.recoveries?.length);
 const amountLabel=(complete:boolean)=>complete?(c.mode==='financial'?'财务核定汇率 / 已关账快照':'参考汇率折算'):'仅已知部分 · 未齐全';
 const financialGap=total.unconverted?'缺财务汇率':total.revenueMissing?'销售金额待核':total.qty<0?'净销量不足':'暂无可用均价';
 const cards=[
  ['人民币销售额合计',total.revenueCny==null?'待核实':n(total.revenueCny)+' CNY',amountLabel(total.revenueComplete)],
  ['销售总数量',n(financial?total.qty:report.totalQty)+' 件','当前日期、站点和渠道 · 全币种'],
  financial?['核定汇率版本',n(c.rateVersions.length),'按月份及币种追溯 · 封存后保持稳定']:['产生销量的 SKU',n(report.skuCount),'同一 SKU 跨站点合并去重'],
  ['人民币广告费合计',total.adCostCny==null?'待核实':n(total.adCostCny)+' CNY',amountLabel(total.costComplete)],
 ];
 return <section className="cny-summary" aria-label="人民币经营汇总">
  <div className="panel-head"><div><h3>人民币经营汇总</h3><p>{period} · {report.filters.site||'全部可见站点'} · {report.filters.channel||'全部渠道'}</p></div></div>
  <div className="report-metrics cny-metrics">
   {cards.map(([label,value,note])=><div className="metric" key={label}><div className="label">{label}</div><div className="value">{value}</div><div className="foot">{note}</div></div>)}
   {financial?<div className="metric"><div className="label">整体成交均价</div><div className="value">{total.averagePrice==null?financialGap:n(total.averagePrice)+' CNY'}</div><div className="foot">人民币销售额 ÷ 同范围销售件数</div></div>:
    <AverageMetric total={total} open={open} onToggle={trace?()=>setOpen(!open):undefined} detailsId={detailsId}/>}
  </div>
  {trace&&<div id={detailsId} hidden={!open}>{open&&<AmountTrace issues={c.amountIssues||[]} recoveries={c.recoveries||[]}/>}</div>}
  {c.mode==='financial'?<ContextHelp title="财务折算口径"><p>{c.method}</p><p>封存月份：{c.closedMonths.join('、')||'尚无关账月份'}。参考汇率更新不改变本口径。</p></ContextHelp>:<ContextHelp title="参考汇率口径"><p>{c.method}</p><a href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">参考汇率来源</a></ContextHelp>}
  {financial&&(!total.revenueComplete||!total.costComplete)&&<p className="notice warn">{total.revenueMissing>0?`${n(total.revenueMissing)} 条记录未填销售额；`:''}{total.costMissing>0?`${n(total.costMissing)} 条记录未填广告费；`:''}{total.unconverted>0?`${n(total.unconverted)} 个站点／渠道／币种组合缺少可用汇率；`:''}不完整金额只展示已知部分，未填费用不当作0。没有销售记录也不代表零销售。</p>}
  {!financial&&!!(total.revenueMissing||total.unconverted||total.costMissing)&&<div className="cny-notes">
   {total.revenueMissing>0&&<span>{n(total.revenueMissing)} 条记录缺有效销售额</span>}
   {total.unconverted>0&&<span>{n(total.unconverted)} 组记录缺可用汇率</span>}
   {total.costMissing>0&&<span className="cny-ad-note">{n(total.costMissing)} 条记录缺广告费，均价不受影响</span>}
  </div>}
  <section className="dv-panel"><header><div><h3>站点销售表现</h3><p>同一人民币口径 · 已登记金额</p></div></header><ComparisonBars unit="CNY" label="各站点销售额比较" items={[...sites].sort((a,b)=>(b.revenueCny??-Infinity)-(a.revenueCny??-Infinity)).map(s=>({key:s.site,label:s.site,value:s.rows.length?s.revenueCny:null,note:!s.rows.length?'暂无记录':s.revenueComplete?`${n(s.qty)} 件`:'仅已知部分'}))}/></section>
  <details className="panel chart-details"><summary>站点原币与人民币对照</summary>
   <div className="table-wrap"><table><thead><tr><th>站点</th><th className="num">销量</th><th className="num">原币销售额</th><th className="num">折合人民币</th><th className="num">原币广告费</th><th className="num">折合人民币</th></tr></thead><tbody>{sites.map(s=><tr key={s.site}><td><strong>{s.site}</strong></td><td className="num">{s.rows.length?n(s.qty):'暂无记录'}</td><td className="num"><Original rows={s.rows} field="revenue"/></td><td className="num">{n(s.revenueCny)}{s.rows.length>0&&!s.revenueComplete&&<small className="report-missing">部分数据</small>}</td><td className="num"><Original rows={s.rows} field="adCost"/></td><td className="num">{n(s.adCostCny)}{s.rows.length>0&&!s.costComplete&&<small className="report-missing">部分数据</small>}</td></tr>)}</tbody></table></div>
   <details className="chart-details"><summary>查看折算汇率与统计口径</summary><p>{c.method}</p>{c.mode==='financial'?<ul>{c.rateVersions.map(r=><li key={r.month+r.id}>{r.month} · {r.currency} → CNY {r.rate} · v{r.revision} · {r.frozen?'已封存':'核定汇率'}</li>)}</ul>:<div className="table-wrap"><table><thead><tr><th>原币</th><th>1 原币折合人民币</th></tr></thead><tbody>{report.currencies.map(r=><tr key={r.currency}><td>{r.currency==='UNKNOWN'?'币种未标':r.currency}</td><td>{fx.rates[r.currency]?(1/fx.rates[r.currency]).toLocaleString('zh-CN',{maximumFractionDigits:8})+' CNY':'暂不折算'}</td></tr>)}</tbody></table></div>}</details>
  </details>
 </section>;
}
