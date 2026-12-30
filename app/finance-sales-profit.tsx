'use client';
import {useState} from 'react';
import './finance-sales-profit.css';

const costLabels={
 product:'商品到岸成本',platform:'平台费用（含履约）',warehouse:'仓储费用',ads:'广告消耗',
 sample:'样品成本',postage:'样品邮费',other:'其他经营费用'
};
type Kind=keyof typeof costLabels;
type Money={revenueCnyMinor:number|null;costCnyMinor:number|null;profitCnyMinor:number|null;profitRate:number|null;issues:string[]};
type Shop=Money&{shopId:string;shop:string;site:string;channel:string;rank:number|null;costs:Record<Kind,number|null>};
type Profit=Money&{from:string;to:string|null;complete:boolean;rankedCount:number;rows:Shop[]};
export type ProfitActions={
 gaps:{shopId:string;category:'warehouse'|'ads';from:string;to:string;mode:'create'|'review'|'view';reason:string}[];
 open:(gap:ProfitActions['gaps'][number])=>void;
 account:(period:{month:string;to:string},shopId?:string)=>void;
};
type Gap=ProfitActions['gaps'][number];
type ProfitProps={profit:Profit;actions?:ProfitActions};
const keys=Object.keys(costLabels) as Kind[];
const amount=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY',currencyDisplay:'narrowSymbol'});
const percent=new Intl.NumberFormat('zh-CN',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2});
const cny=(n:number|null)=>n==null?'—':amount.format(n/100);
const pct=(n:number|null)=>n==null?'—':percent.format(n);
const yuan=(n:number|null)=>n==null?'':n/100;
// The dashboard exports via SheetJS. Retain numeric ratios for Excel sorting.
const rateCell=(n:number|null)=>n==null?'':{t:'n',v:n,z:'0.00%'};
const label=(p:Profit)=>!p.rankedCount?'暂无已核店铺':p.complete?'已核店铺合计':'已核店铺小计';
const loss=(n:number|null)=>n!=null&&n<0?'fsp-loss':'';
const method='仅 TikTok 和 Shopee。已核平台销售扣除退款后，再减去七项经营成本。千易参考价不计入利润。';
const ranking='按经营利润从高到低排列，同利润并列。待核店铺不参与排名和汇总。';
const ordered=(p:Profit)=>[...p.rows].sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity));
const rateNote='经营利润率按经营利润除以扣退款后收入计算。收入为零或负数时不计算利润率。';
function months(p:Profit){
 const result:{month:string;to:string}[]=[];
 if(!p.to)return result;
 for(let month=p.from.slice(0,7);month<=p.to.slice(0,7);){
  const next=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),1));
  const end=new Date(next.getTime()-86400000).toISOString().slice(0,10);
  result.push({month,to:end<p.to?end:p.to});
  month=next.toISOString().slice(0,7);
 }
 return result;
}
function accounting({month,to}:{month:string;to:string},shopId?:string){
 const params=new URLSearchParams({page:'operating-finance',month,to});
 if(shopId)params.set('shopId',shopId);
 return '/?'+params.toString();
}
function AccountLink({part,shopId,actions}:{part:{month:string;to:string};shopId?:string;actions?:ProfitActions}){
 return <a href={accounting(part,shopId)} aria-haspopup={actions?'dialog':undefined} onClick={actions?e=>{
  if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  e.preventDefault();
  actions.account(part,shopId);
 }:undefined}>{shopId?'核对本店 '+part.month+' 月初至 ':'截至 '}{part.to} ↗</a>;
}

const feeNames={warehouse:'仓储费',ads:'广告费'};
const gapStates={create:'待补录',review:'待复核',view:'待核对'};
function gapSummary(gaps:Gap[]){
 return [...new Set(gaps.map(g=>feeNames[g.category]+gapStates[g.mode]))].join(' · ');
}
function FeeActions({gaps,actions,shop}:{gaps:Gap[];actions:ProfitActions;shop:string}){
 return <ul className="fsp-fees" aria-label={shop+'的待核费用'}>
  {gaps.map(g=>{
   const name=feeNames[g.category],period=g.from===g.to?g.from:g.from+' 至 '+g.to;
   const label=g.mode==='create'?'补录'+name:g.mode==='review'?'查看待复核':'查看费用单';
   return <li key={[g.category,g.from,g.to,g.mode].join(':')}>
    <div><strong>{name}</strong> {period}{g.reason&&<small>{g.reason}</small>}</div>
    <button type="button" className="btn" aria-haspopup="dialog"
     aria-label={[g.mode==='create'?label:label+' '+name,shop,period].join(' ')} onClick={()=>actions.open(g)}>{label}</button>
   </li>;
  })}
 </ul>;
}

export function appendProfitSheets(add:(name:string,values:unknown[][])=>void,p:Profit){
 add('店铺经营利润',[
  ['统计开始',p.from],['统计截止',p.to??'暂无完整日'],['汇总范围',label(p)],
  ['已排名店铺',p.rankedCount],['范围内店铺',p.rows.length],['扣退款后收入（CNY）',yuan(p.revenueCnyMinor)],
  ['经营成本（CNY）',yuan(p.costCnyMinor)],['经营利润（CNY）',yuan(p.profitCnyMinor)],['经营利润率',rateCell(p.profitRate)],
  ['计算口径',method],['七项经营成本',Object.values(costLabels).join('、')],['利润率口径',rateNote],['排名口径',ranking],
  ...p.issues.map(s=>['待核说明',s])
 ]);
 add('店铺盈利排名',[
  ['排名','店铺','千易店铺 ID','站点','渠道','经营利润（CNY）','经营利润率','扣退款后收入（CNY）','经营成本（CNY）',
   ...Object.values(costLabels).map(s=>s+'（CNY）'),'待核原因'],
  ...ordered(p).map(r=>[r.rank??'待核',r.shop,r.shopId,r.site,r.channel,r.rank==null?'':yuan(r.profitCnyMinor),r.rank==null?'':rateCell(r.profitRate),
   yuan(r.revenueCnyMinor),yuan(r.costCnyMinor),...keys.map(k=>yuan(r.costs[k])),r.issues.join('，')])
 ]);
}

function ProfitHeading({profit:p,actions}:ProfitProps){
 const counts=new Map<string,number>();
 for(const r of p.rows)if(r.rank==null)for(const issue of new Set(r.issues))counts.set(issue,(counts.get(issue)??0)+1);
 const reasons=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,3);
 const periods=months(p);
 return <>
  <div className="fs-section-title">
   <div><h2>线上店铺经营利润</h2><p>{p.to?'经营利润统计期为 '+p.from+' 至 '+p.to+'，仅计完整日，不含今天。':'所选期间暂无已结束的完整日。'} 金额以人民币列示。</p></div>
   <div className="fsp-coverage"><strong>{label(p)}</strong> 已核 {p.rankedCount} / {p.rows.length} 家</div>
  </div>
  <dl className="fsp-summary">
   <div><dt>经营利润</dt><dd className={loss(p.profitCnyMinor)}>{cny(p.profitCnyMinor)}</dd></div>
   <div><dt>经营利润率</dt><dd className={loss(p.profitRate)}>{pct(p.profitRate)}</dd></div>
   <div><dt>扣退款后收入</dt><dd>{cny(p.revenueCnyMinor)}</dd></div>
   <div><dt>经营成本</dt><dd>{cny(p.costCnyMinor)}</dd></div>
  </dl>
  <p>{method} {rateNote}</p>
  {(p.issues.length>0||reasons.length>0||!p.rankedCount)&&<div className="fsp-warning">
   <strong>{p.rankedCount?'待核说明':'暂无可排名店铺'}</strong>
   {p.issues.map((s,i)=><span key={i}>{s}</span>)}
   {reasons.map(([s,count])=><span key={s}>{s}（{count} 家）</span>)}
   {!p.issues.length&&!reasons.length&&<span>{!p.to?'请改选已结束的日期。':'所选期间缺少可核定的店铺记录。'}</span>}
  </div>}
  {!!periods.length&&<div className="fs-period-links">
   <span>店铺经营核算（从各月月初起）</span>
   {periods.map(part=><AccountLink key={part.month} part={part} actions={actions}/>)}
  </div>}
 </>;
}
function Ranking({profit:p,actions}:ProfitProps){
 const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[page,setPage]=useState(0);
 // Only the expense ledger identifies an actionable gap. A pending profit
 // calculation can have empty amounts even when expenses are fully recorded.
 const byShop=new Map<string,Gap[]>();
 for(const g of actions?.gaps||[]){
  const existing=byShop.get(g.shopId);
  if(existing)existing.push(g);
  else byShop.set(g.shopId,[g]);
 }
 const gapsFor=(r:Shop)=>r.rank==null?byShop.get(r.shopId)||[]:[];
 const needle=query.trim().toLowerCase();
 const rows=ordered(p).filter(r=>
  (filter==='all'||(filter==='pending'?r.rank==null:filter==='loss'?r.rank!=null&&(r.profitCnyMinor??0)<0:r.rank!=null))&&
  (!needle||[r.shop,r.shopId,r.site,r.channel,...r.issues,gapSummary(gapsFor(r)),...gapsFor(r).map(g=>g.reason)].join(' ').toLowerCase().includes(needle)));
 const pages=Math.max(1,Math.ceil(rows.length/12)),index=Math.min(pages-1,page);
 const periods=months(p);
 return <>
  <p>{ranking} 展开单店查看成本明细和待核原因。</p>
  <div className="fs-filter">
   <input className="fs-search" type="search" aria-label="搜索盈利排名" placeholder="店铺、站点、平台或原因" value={query}
    onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
   <select aria-label="按盈利状态筛选" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
    <option value="all">全部店铺</option><option value="ranked">已排名</option>
    <option value="loss">亏损</option><option value="pending">待核</option>
   </select>
   <span aria-live="polite">{rows.length} 家店铺</span>
  </div>
  {rows.length>0?<div className="fsp-cols fsp-header" aria-hidden="true"><span>排名</span><span>店铺</span>
   <span>经营利润</span><span>经营利润率</span><span>扣退款后收入</span><span>经营成本</span></div>:
   <p className="fs-empty">没有符合条件的店铺</p>}
  {rows.slice(index*12,index*12+12).map(r=>{
   const gaps=gapsFor(r),hint=gapSummary(gaps)||r.issues[0];
   return <details className="fsp-shop" key={r.shopId}>
   <summary className="fsp-cols">
    <b className={r.rank==null?'fsp-pending':''}>{r.rank??'待核'}</b>
    <span><strong>{r.shop}</strong><small>{r.site} {r.channel}</small>
     {r.rank==null&&hint&&<small className="fsp-pending">{hint}</small>}</span>
    <strong className={loss(r.profitCnyMinor)}><span>经营利润 </span>{r.rank==null?'—':cny(r.profitCnyMinor)}</strong>
    <span><span>经营利润率 </span>{r.rank==null?'—':pct(r.profitRate)}</span>
    <span><span>扣退款后收入 </span>{cny(r.revenueCnyMinor)}</span>
    <span><span>经营成本 </span>{cny(r.costCnyMinor)}</span>
   </summary>
   <div className="fsp-breakdown">
    {r.issues.length>0&&<div className="fsp-pending">{r.issues.join('，')}</div>}
    {actions&&gaps.length>0&&<FeeActions actions={actions} gaps={gaps} shop={r.shop}/>}
    {r.rank!=null&&r.profitRate==null&&<p>扣退款后收入为零或负数，利润率不适用。</p>}
    <dl>{keys.map(k=><div key={k}><dt>{costLabels[k]}</dt><dd>{cny(r.costs[k])}</dd></div>)}</dl>
    <div className="fs-period-links"><span>千易店铺 ID {r.shopId}</span>
     {periods.map(part=><AccountLink key={part.month} part={part} shopId={r.shopId} actions={actions}/>)}
    </div>
   </div>
  </details>;})}
  {pages>1&&<div className="fs-pagination"><span>{index+1} / {pages} 页</span>
   <button className="btn" disabled={!index} onClick={()=>setPage(index-1)}>上一页</button>
   <button className="btn" disabled={index===pages-1} onClick={()=>setPage(index+1)}>下一页</button>
  </div>}
 </>;
}
export default function FinanceSalesProfit({profit,actions}:ProfitProps){
 const [open,setOpen]=useState(false);
 return <section className="fs-section fsp" aria-label="线上店铺经营利润">
  <ProfitHeading profit={profit} actions={actions}/>
  {profit.rows.length>0&&<>
   <button type="button" className="fsp-toggle" aria-expanded={open} onClick={()=>setOpen(!open)}>
    <strong>店铺盈利排名</strong><span>{profit.rows.length-profit.rankedCount} 家待核</span>
    <span>{open?'收起':'展开排名与待核原因'}</span>
   </button>
   {open&&<Ranking profit={profit} actions={actions}/>}
  </>}
 </section>;
}
