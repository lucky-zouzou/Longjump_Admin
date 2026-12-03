"use client";
import ContextHelp from './context-help';
import {ComparisonBars} from './dashboard-visuals';
type R=Record<string,any>;
const n=(value:any)=>value==null?'未填报':Number(value).toLocaleString('zh-CN',{maximumFractionDigits:2});
function Original({rows,field}:{rows:R[];field:string}){
 const sums=new Map<string,{amount:number|null;missing:boolean}>();
 for(const row of rows){const old=sums.get(row.currency)||{amount:null,missing:false};if(row[field]!=null)old.amount=(old.amount??0)+row[field];old.missing ||= Boolean(row[field==='revenue'?'revenueMissing':'costMissing']);sums.set(row.currency,old);}
 return <>{[...sums].map(([currency,value])=><div key={currency}>{n(value.amount)} {currency==='UNKNOWN'?'币种未标':currency}{value.missing&&<small className="report-missing">部分未填报</small>}</div>)}{!rows.length&&'暂无数据'}</>;
}
export default function SalesCnySummary({report}:{report:R}){
 const c=report.cny;if(!c)return null;const {fx,total,sites}=c;
 const amountLabel=(complete:boolean)=>complete?(c.mode==='financial'?'财务核定汇率 / 已关账快照':'参考汇率折算'):'仅已知部分 · 未齐全';
 const cards=[['人民币销售额合计',n(total.revenueCny)+' CNY',amountLabel(total.revenueComplete)],['销售总数量',n(c.mode==='financial'?total.qty:report.totalQty)+' 件','当前日期、站点和渠道 · 全币种'],c.mode==='financial'?['核定汇率版本',n(c.rateVersions.length),'按月份及币种追溯 · 封存后保持稳定']:['产生销量的 SKU',n(report.skuCount),'同一 SKU 跨站点合并去重'],['人民币广告费合计',n(total.adCostCny)+' CNY',amountLabel(total.costComplete)],['整体投产比',total.roas==null?total.revenueComplete&&total.costComplete&&total.adCostCny===0?'无投放':'资料不完整':n(total.roas)+'×','人民币销售额 ÷ 人民币广告费'],['整体成交均价',total.averagePrice==null?'资料不完整':n(total.averagePrice)+' CNY','人民币销售额 ÷ 同范围销售件数']];
 return <section className="cny-summary" aria-label="人民币经营汇总">
  <div className="panel-head"><div><h3>人民币经营汇总</h3><p>{report.filters.from} — {report.filters.to} · {report.filters.site||'全部可见站点'} · {report.filters.channel||'全部渠道'}</p></div></div>
  <div className="report-metrics cny-metrics">{cards.map(([label,value,note])=><div className="metric" key={label}><div className="label">{label}</div><div className="value">{value}</div><div className="foot">{note}</div></div>)}</div>
  {c.mode==='financial'?<ContextHelp title="财务折算口径"><p>{c.method}</p><p>封存月份：{c.closedMonths.join('、')||'尚无关账月份'}。参考汇率更新不改变本口径。</p></ContextHelp>:<ContextHelp title="参考汇率口径"><p>{c.method}</p><a href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">参考汇率来源</a></ContextHelp>}
  {(!total.revenueComplete||!total.costComplete)&&<p className="notice warn">{total.revenueMissing>0?`${n(total.revenueMissing)} 条记录未填销售额；`:''}{total.costMissing>0?`${n(total.costMissing)} 条记录未填广告费；`:''}{total.unconverted>0?`${n(total.unconverted)} 个站点／渠道／币种组合缺少可用汇率；`:''}不完整金额只展示已知部分，整体投产比暂不计算。没有销售记录也不代表零销售。</p>}
  <section className="dv-panel"><header><div><h3>站点销售表现</h3><p>同一人民币口径 · 已登记金额</p></div></header><ComparisonBars unit="CNY" label="各站点销售额比较" items={[...sites].sort((a:R,b:R)=>(b.revenueCny??-Infinity)-(a.revenueCny??-Infinity)).map((s:R)=>({key:s.site,label:s.site,value:s.rows.length?s.revenueCny:null,note:!s.rows.length?'暂无记录':s.revenueComplete?`${n(s.qty)} 件`:'仅已知部分'}))}/></section>
  <details className="panel chart-details"><summary>站点原币与人民币对照</summary>
   <div className="table-wrap"><table><thead><tr><th>站点</th><th className="num">销量</th><th className="num">原币销售额</th><th className="num">折合人民币</th><th className="num">原币广告费</th><th className="num">折合人民币</th></tr></thead><tbody>{sites.map((s:R)=><tr key={s.site}><td><strong>{s.site}</strong></td><td className="num">{s.rows.length?n(s.qty):'暂无记录'}</td><td className="num"><Original rows={s.rows} field="revenue"/></td><td className="num">{n(s.revenueCny)}{s.rows.length>0&&!s.revenueComplete&&<small className="report-missing">部分数据</small>}</td><td className="num"><Original rows={s.rows} field="adCost"/></td><td className="num">{n(s.adCostCny)}{s.rows.length>0&&!s.costComplete&&<small className="report-missing">部分数据</small>}</td></tr>)}</tbody></table></div>
   <details className="chart-details"><summary>查看折算汇率与统计口径</summary><p>{c.method}</p>{c.mode==='financial'?<ul>{c.rateVersions.map((r:R)=><li key={r.month+r.id}>{r.month} · {r.currency} → CNY {r.rate} · v{r.revision} · {r.frozen?'已封存':'核定汇率'}</li>)}</ul>:<div className="table-wrap"><table><thead><tr><th>原币</th><th>1 原币折合人民币</th></tr></thead><tbody>{report.currencies.map((r:R)=><tr key={r.currency}><td>{r.currency==='UNKNOWN'?'币种未标':r.currency}</td><td>{fx.rates[r.currency]?(1/fx.rates[r.currency]).toLocaleString('zh-CN',{maximumFractionDigits:8})+' CNY':'暂不折算'}</td></tr>)}</tbody></table></div>}</details>
  </details>
 </section>;
}
