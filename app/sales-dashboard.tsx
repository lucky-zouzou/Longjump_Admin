"use client";
import ErpReconciliation from './erp-reconciliation';
import './sales-dashboard.css';
import {MobileFilters} from './mobile-sheet';
import {WorkspaceSkeleton,PendingStatus} from './interaction-feedback';
import ContextHelp from './context-help';
import QianyiConnection from './qianyi-connection';
import SkuLabel from './sku-label';

import {useEffect,useMemo,useState} from 'react';
import {SalesTrend,RankingBars} from './sales-charts';
import SalesCnySummary,{amountExportRows,amountExportSummary,type AmountRecord,type AmountSummary} from './sales-cny-summary';
import {salesWindow,last7Filters,salesPeriodLabel} from '../lib/sales-window.mjs';
import {SITE_CURRENCIES} from '../lib/sales-data.mjs';
type Row={
  qty:number; date?:string; site?:string; channel?:string; currency:string;
  revenue?:number|null; adCost?:number|null; revenueMissing?:number; costMissing?:number;
  averagePrice?:number|null; channelCostDays?:number; crossCurrencyCostDays?:number; salesComplete?:boolean;
  rank?:number; sku?:string; name?:string; siteCount?:number; share?:number|null; records?:number;
  cnyRate?:number|null; revenueCny?:number|null; adCostCny?:number|null;
};
export type Report={
  scopeNotice?:string;noPersonalData?:boolean;
  filters:{from:string;to:string;site:string;channel:string;windows?:{site:string;start:string;end:string}[]};
  generatedAt:string;totalQty:number;skuCount:number;currencies:Row[];scopes:Row[];daily:Row[];skuRanking:Row[];
  quality?:{zeroRevenue:number;foreign:Row[];repeatedCosts:Row[]};
  cny?:{mode:string;total:AmountSummary;method:string;
    amountIssues?:AmountRecord[];recoveries?:AmountRecord[];
    fx:{effectiveAt:string;status:string;source:string;rates:Record<string,number>};scopes:Row[];
    sites:(AmountSummary&{site:string;rows:Row[]})[];closedMonths:string[];
    rateVersions:{month:string;currency:string;id:string;rate:number;revision:number;frozen:boolean}[]};
};
const number=(n:unknown)=>Number(n||0).toLocaleString('zh-CN',{maximumFractionDigits:2});
const money=(n:unknown)=>n==null?'未填报':number(n);
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const ago=(n:number)=>new Date(Date.parse(today())-n*86400000).toISOString().slice(0,10);
const status=(r:Row)=>r.revenueMissing||r.costMissing?'资料不完整':r.crossCurrencyCostDays?'跨币种，见人民币汇总':r.adCost===0?'无投放':'已填报';
function Card({label,value,note}:{label:string;value:string;note:string}){return <div className="metric"><div className="label">{label}</div><div className="value">{value}</div><div className="foot">{note}</div></div>;}
function Panel({title,desc,children}:{title:string;desc:string;children:React.ReactNode}){return <section className="panel"><div className="panel-head"><div><h4>{title}</h4><p>{desc}</p></div></div>{children}</section>;}
type Column={label:string;render:(row:Row)=>React.ReactNode;numeric?:boolean};
function ReportTable({rows,columns,empty='所选范围暂无数据'}:{rows:Row[];columns:Column[];empty?:string}){
  const [page,setPage]=useState(0);const pages=Math.max(1,Math.ceil(rows.length/10)),current=Math.min(page,pages-1);
  return <><div className="table-wrap"><table><thead><tr>{columns.map(c=><th key={c.label} className={c.numeric?'num':''}>{c.label}</th>)}</tr></thead><tbody>{rows.slice(current*10,current*10+10).map((r,i)=><tr key={i}>{columns.map(c=><td key={c.label} className={c.numeric?'num':''}>{c.render(r)}</td>)}</tr>)}{!rows.length&&<tr><td colSpan={columns.length}><div className="empty">{empty}</div></td></tr>}</tbody></table></div>{rows.length>10&&<div className="report-pagination"><span>共 {number(rows.length)} 条 · 第 {current+1}/{pages} 页</span><button className="btn" disabled={!current} onClick={()=>setPage(current-1)}>上一页</button><button className="btn" disabled={current===pages-1} onClick={()=>setPage(current+1)}>下一页</button></div>}</>;
}
export default function SalesDashboard({actor,refreshToken,initialMonth='',initialFxMode=actor.role==='运营'?'reference':'financial',initialLast7=false}:{actor:Record<string,string>;refreshToken:unknown;initialMonth?:string;initialFxMode?:string;initialLast7?:boolean}){
  const validMonth=/^20\d{2}-(0[1-9]|1[0-2])$/.test(initialMonth),monthEnd=validMonth?new Date(Date.UTC(Number(initialMonth.slice(0,4)),Number(initialMonth.slice(5)),0)).toISOString().slice(0,10):today(),end=salesWindow(actor.site||'马来西亚').end;
  const [filters,setFilters]=useState(()=>{
    const site=actor.role==='运营'?actor.site:'';
    const dates=initialLast7&&!validMonth?last7Filters(site):{from:validMonth?initialMonth+'-01':ago(29),to:validMonth?(monthEnd<end?monthEnd:end):today(),range:''};
    return {...dates,site,channel:actor.role==='运营'?actor.channel:'',fxMode:initialFxMode};
  });
  const [retry,setRetry]=useState(0),[currency,setCurrency]=useState(''),[search,setSearch]=useState(''),[exporting,setExporting]=useState(false),[chartMode,setChartMode]=useState<'qty'|'money'>('qty'),[shopDetails,setShopDetails]=useState(false);
  const query=new URLSearchParams(filters).toString();
  const scope=JSON.stringify([actor.id,actor.role,actor.site,actor.channel,query]);
  const key=JSON.stringify([scope,refreshToken,retry]);
  const [result,setResult]=useState<{scope:string;key:string;report:Report|null;error:string}|null>(null);
  const [exportError,setExportError]=useState({key:'',message:''});
  // On refresh only retain figures from the same account, workspace and date filters.
  const report=result?.scope===scope?result.report:null;
  const loading=result?.key!==key;
  const error=(result?.key===key&&result.error)||(exportError.key===key&&exportError.message);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    fetch('/api/sales-dashboard?'+query,{signal,cache:'no-store'}).then(async response=>{
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'看板加载失败');
      if(!signal.aborted)setResult({scope,key,report:data,error:''});
    }).catch(e=>{if(!signal.aborted)setResult({scope,key,report:null,error:e.message||'看板加载失败'});});
    return ()=>controller.abort();
  },[query,key,scope]);
  const selected=report?.currencies.find((r:Row)=>r.currency===currency)?.currency||report?.currencies.find((r:Row)=>r.currency===SITE_CURRENCIES[filters.site as keyof typeof SITE_CURRENCIES])?.currency||report?.currencies.find((r:Row)=>r.currency!=='UNKNOWN')?.currency||'UNKNOWN';
  const financial=report?.currencies.find((r:Row)=>r.currency===selected);
  const rankings=useMemo(()=>report?.skuRanking.filter((r:Row)=>`${r.sku} ${r.name}`.toLowerCase().includes(search.toLowerCase()))||[],[report,search]);
  const daily=useMemo(()=>report?.daily.filter((r:Row)=>r.currency===selected)||[],[report,selected]);
  const scopes=useMemo(()=>report?.scopes.filter((r:Row)=>r.currency===selected)||[],[report,selected]);
  const channelVolumes=useMemo(()=>{const grouped=new Map<string,{label:string;qty:number}>();for(const r of report?.scopes||[]){const label=`${r.site} · ${r.channel}`,old=grouped.get(label);grouped.set(label,{label,qty:(old?.qty||0)+r.qty});}return [...grouped.values()].sort((a,b)=>b.qty-a.qty);},[report]);
  const exportReport=async()=>{if(!report||loading)return;setExportError({key,message:''});setExporting(true);try{const XLSX=await import('xlsx'),book=XLSX.utils.book_new();
    const add=(name:string,rows:object[])=>XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),name);
    const financialRows=(rows:Row[])=>rows.map(r=>({日期:r.date||'',站点:r.site||'',渠道:r.channel||'',SKU:r.sku||'',币种:r.currency,销量:r.qty,已填报销售额:r.revenue,已填报投放成本:r.adCost,缺销售额记录:r.revenueMissing,缺成本记录:r.costMissing,状态:status(r)}));
    if(report.filters.windows)add('各站统计日期',report.filters.windows.map(w=>({站点:w.site,开始日期:w.start,截止日期:w.end})));
    if(actor.role==='工厂'){
      add('统计范围',[{开始日期:report.filters.from,结束日期:report.filters.to,站点:report.filters.site||'全部可见站点',渠道:report.filters.channel||'全部可见渠道',销售件数:report.totalQty}]);
      add('SKU销量',report.skuRanking.map((r:Row)=>({排名:r.rank,SKU:r.sku,商品:r.name,销量:r.qty,站点数:r.siteCount})));
      add('站点渠道',report.scopes.map((r:Row)=>({站点:r.site,渠道:r.channel,销量:r.qty})));
      add('每日销量',report.daily.map((r:Row)=>({日期:r.date,销量:r.qty,日报已齐:r.salesComplete?'是':'待补齐'})));
    }else{
    add('统计口径',[{起始日期:report.filters.from,截止日期:report.filters.to,站点:report.filters.site||'全部可见站点',渠道:report.filters.channel||'全部可见渠道',总销量:report.totalQty,...(report.scopeNotice?{个人范围:report.scopeNotice}:{}),说明:'销量按SKU统计；广告费用按日期、站点、渠道归集，不推算SKU广告投入或投产比。原币分别统计，人民币汇总采用所选汇率口径；金额仅含已填报部分；旧估算价格不计销售额。渠道日总费用优先于同日SKU成本，不重复相加。'}]);
    add('全站SKU销量',report.skuRanking.map((r:Row)=>({排名:r.rank,SKU:r.sku,商品:r.name,销售总数量:r.qty,站点数:r.siteCount,销量占比:r.share})));
    if(report.cny){
      const c=report.cny;
      const coverage=c.mode==='financial'?{}:amountExportSummary(c.total);
      add('人民币汇总',[{开始日期:report.filters.from,结束日期:report.filters.to,销量:c.total.qty,销售额CNY:c.total.revenueCny,销售额完整:c.total.revenueComplete?'是':'仅已知部分',...coverage,广告费CNY:c.total.adCostCny,广告费完整:c.total.costComplete?'是':'仅已知部分',汇率更新时间:c.fx.effectiveAt||'不可用',汇率状态:c.fx.status,来源:c.fx.source,折算口径:c.method}]);
      if(c.mode!=='financial'){
        if(c.amountIssues?.length)add('销售金额待核',amountExportRows(c.amountIssues,false));
        if(c.recoveries?.length)add('销售金额自动补齐',amountExportRows(c.recoveries,true));
      }
      add('人民币折算明细',c.scopes.map((r:Row)=>({站点:r.site,渠道:r.channel,原币:r.currency,销量:r.qty,原币销售额:r.revenue,原币广告费:r.adCost,人民币兑换率:r.cnyRate,销售额CNY:r.revenueCny,广告费CNY:r.adCostCny,缺销售额记录:r.revenueMissing,缺成本记录:r.costMissing})));if(c.mode==='financial')add('核定汇率',c.rateVersions);else add('参考汇率',report.currencies.map((r:Row)=>({币种:r.currency,一原币折合人民币:c.fx.rates[r.currency]?1/c.fx.rates[r.currency]:null,更新时间:c.fx.effectiveAt||'',来源:c.fx.source,状态:c.fx.status})));
    }
    add('币种汇总',financialRows(report.currencies));add('站点渠道',financialRows(report.scopes));add('每日明细',financialRows(report.daily));
    }
    XLSX.writeFile(book,`销售看板_${report.filters.from}_${report.filters.to}.xlsx`);
  }catch(e){setExportError({key,message:e instanceof Error?e.message:'导出失败，请重试'});}finally{setExporting(false);}};
  const moneyColumns:Column[]=[{label:'销量',numeric:true,render:r=>number(r.qty)},{label:'销售额',numeric:true,render:r=><>{money(r.revenue)}{Boolean(r.revenueMissing)&&<small className="report-missing">部分未填报</small>}</>},{label:'投放成本',numeric:true,render:r=><>{money(r.adCost)}{Boolean(r.costMissing)&&<small className="report-missing">部分未填报</small>}</>}];
  return <section className="sales-dashboard" aria-label="销售经营看板">
    <Panel title="销售经营看板" desc={report?.scopeNotice||(actor.role==='工厂'?'按站点与渠道查看销量、趋势和SKU排名':'按站点与渠道查看销量、销售额和广告费用。')}>
      <MobileFilters title="销售看板筛选" summary={`${filters.range==='last7'&&!filters.site?'近7个完整日，按各站当地时间':filters.from+' — '+filters.to} · ${filters.site||'全部站点'} · ${filters.channel||'全部渠道'}`}><div className="report-filters"><label>开始日期<input type="date" value={filters.from} max={filters.to} onChange={e=>setFilters({...filters,from:e.target.value,range:''})}/></label><label>结束日期<input type="date" value={filters.to} min={filters.from} max={today()} onChange={e=>setFilters({...filters,to:e.target.value,range:''})}/></label><label>站点<select disabled={actor.role==='运营'} value={filters.site} onChange={e=>setFilters({...filters,site:e.target.value,...(filters.range==='last7'?last7Filters(e.target.value):{})})}><option value="">全部可见站点</option>{Object.keys(SITE_CURRENCIES).map(s=><option key={s}>{s}</option>)}</select></label><label>渠道<select disabled={actor.role==='运营'} value={filters.channel} onChange={e=>setFilters({...filters,channel:e.target.value})}><option value="">全部渠道</option>{['TikTok','Shopee','线下分销'].map(s=><option key={s}>{s}</option>)}</select></label></div>
      {report?.filters.windows&&report.filters.windows.length>1&&
       <details className="sales-site-days"><summary>各站统计日期</summary>
        {report.filters.windows.map(w=><div key={w.site}>{w.site} · {w.start} — {w.end}</div>)}
       </details>}<div className="report-actions">{actor.role!=='工厂'&&<label>人民币口径 <select value={filters.fxMode} onChange={e=>setFilters({...filters,fxMode:e.target.value})}><option value="financial">财务核定 / 已关账快照</option><option value="reference">最新参考汇率估算</option></select></label>}{[{label:'近7个完整日',...last7Filters(filters.site)},{label:'近30天',range:'',to:today(),from:ago(29)},{label:'本月',range:'',to:today(),from:`${today().slice(0,7)}-01`}].map(r=><button className="btn" key={r.label} aria-pressed={r.range?filters.range===r.range:undefined} onClick={()=>setFilters({...filters,from:r.from,to:r.to||today(),range:r.range})}>{r.label}</button>)}<button className="btn" disabled={loading} onClick={()=>setRetry(retry+1)}>刷新</button><button className="btn" disabled={loading||!report||report.noPersonalData||exporting} onClick={exportReport}>{exporting?'正在导出…':'导出完整看板'}</button></div></MobileFilters>
    </Panel>
    {['管理员','财务','运营','运营主管'].includes(actor.role)&&<QianyiConnection/>}
    {['管理员','财务','运营','运营主管'].includes(actor.role)&&<details onToggle={e=>setShopDetails(e.currentTarget.open)}><summary>店铺订单来源与销售归属</summary>{shopDetails&&<ErpReconciliation view="sales" from={filters.from} to={filters.to}/>}</details>}
    <PendingStatus active={loading&&!!report} label="正在更新，当前显示上次汇总结果…"/>{loading&&!report&&<WorkspaceSkeleton kind="dashboard" label="正在汇总销售数据…"/>}{error&&<p className="notice warn" role="alert">{error}</p>}
    {report?.noPersonalData&&<p className="notice" role="status">所选期间没有归属本人的有效发货记录或完整日报，暂不显示销量。可调整日期或核对店铺交接时间。</p>}
    {report&&!report.noPersonalData&&(actor.role==='工厂'?<FactorySalesReport report={report}/>:<>
      <SalesCnySummary report={report} period={salesPeriodLabel(report.filters)}/>
      {report.quality&&(report.quality.zeroRevenue>0||report.quality.foreign.length>0||report.quality.repeatedCosts.length>0)&&<details className="panel sales-quality"><summary>数据待核对：{report.quality.zeroRevenue} 条有销量零金额 · {report.quality.foreign.length} 组非站点本币 · {report.quality.repeatedCosts.length} 组相同广告费</summary><p>这些提示不自动判定数据错误，请对照平台报表核实后修订。</p>{report.quality.zeroRevenue>0&&<p>有销量但销售额为0：请确认赠品或补齐漏填金额。</p>}{report.quality.foreign.map((r:Row)=><p key={`${r.site}-${r.channel}-${r.currency}`}>{r.site} · {r.channel}：{r.records} 条记录标记为 {r.currency}，请确认原金额确实使用该币种；更改币种标签不会换算原始数据。</p>)}{report.quality.repeatedCosts.map((r:Row)=><p key={`${r.date}-${r.site}-${r.channel}-${r.currency}-${r.adCost}`}>{r.date} · {r.site} · {r.channel}：{r.records} 行广告费相同（每行 {money(r.adCost)} {r.currency}）。全店总费用只登记一次，未知 SKU 成本留空。</p>)}</details>}
      <div className="panel-head"><div><h3>原币明细</h3></div></div>
      <ContextHelp title="广告统计口径">广告费用口径：同日、同站点、同渠道优先使用店铺广告总费用，销售与广告币种可以不同。费用按原币各计一次，不与 SKU 成本重复相加；跨币种金额见上方人民币汇总。SKU 成本无法归属时留空，不强行分摊。</ContextHelp>
      <div className="report-currencies" aria-label="金额统计币种"><strong>原币筛选</strong>{report.currencies.map((r:Row)=><button key={r.currency} className={`btn ${selected===r.currency?'primary':''}`} aria-pressed={selected===r.currency} onClick={()=>setCurrency(r.currency)}>{r.currency==='UNKNOWN'?'历史未标币种':r.currency}</button>)}{!report.currencies.length&&<span>暂无销售数据</span>}</div>
      {report.currencies.some((r:Row)=>r.currency==="UNKNOWN")&&<p className="notice info">包含未标币种的历史记录：这些记录仅计入销量，不混入当前币种的金额统计。可切换“历史未标币种”查看。</p>}
      <div className="report-metrics sales-currency-metrics">
        <Card label={`原币销量 · ${selected}`} value={`${number(financial?.qty)} 件`} note="仅当前原币记录，与下方金额范围一致"/>
        <Card label={`销售额 · ${selected==='UNKNOWN'?'币种未标':selected}`} value={money(financial?.revenue)} note={financial?.revenueMissing?`有 ${number(financial.revenueMissing)} 条未填报；这里只计已填报金额`:'按实际成交金额统计'}/>
        <Card label={`投放成本 · ${selected==='UNKNOWN'?'币种未标':selected}`} value={money(financial?.adCost)} note={financial?.costMissing?`有 ${number(financial.costMissing)} 条未填报；这里只计已填报成本`:financial?.crossCurrencyCostDays?'含跨币种店铺广告费，此处仅列当前币种金额':financial?.channelCostDays?`已使用 ${number(financial.channelCostDays)} 个渠道日的总费用`:'明确填写0才视为无投放'}/>
        <Card label="成交均价" value={financial?.averagePrice!=null?`${money(financial.averagePrice)} ${selected}`:financial?.revenueMissing?'金额待核':'—'} note={financial?.revenueMissing?`${number(financial.revenueMissing)} 条记录缺有效销售额`:'该币种销售额 ÷ 该币种销量'}/>
      </div>
      {financial&&(Boolean(financial.revenueMissing)||Boolean(financial.costMissing))&&<p className="notice warn">当前金额只包含已填报部分。广告总费用可按日期、站点和平台统一登记，不要求拆到每个SKU；未填费用不当作0。</p>}
      <div className="sales-visual-grid">
        <Panel title="销售走势" desc={chartMode==='qty'?"全部可见站点净销量，按天比较":"当前币种的销售额与投放成本；金额不完整的日期不连线"}>
          <div className="chart-mode" role="group" aria-label="趋势指标"><button aria-pressed={chartMode==='qty'} onClick={()=>setChartMode('qty')}>销售数量</button><button aria-pressed={chartMode==='money'} onClick={()=>setChartMode('money')}>销售额 / 投放</button><span>{report.filters.from} — {report.filters.to}</span></div>
          <SalesTrend rows={chartMode==='qty'?report.daily:daily} from={report.filters.from} to={report.filters.to} mode={chartMode} currency={selected}/>
        </Panel>
        <Panel title="站点与渠道销量" desc="按净销售件数比较；与当前销量总数使用同一范围"><RankingBars rows={channelVolumes} labelKey="label" valueKey="qty" color="mixed" limit={6}/></Panel>
      </div>
      <Panel title="全站SKU销量排名" desc={`所选范围销售总数量 ${number(report.totalQty)} 件；同一SKU合并所有站点、渠道及币种，按销量从高到低排列。运营账号仅显示所负责范围。`}>
        <RankingBars rows={report.skuRanking} valueKey="qty" onSelect={sku=>setSearch(search===sku?"":sku)}/>
        <details className="chart-details" open={search?true:undefined}><summary>查看完整销量排名与商品明细</summary>
        <label className="report-search">搜索SKU或商品<input type="search" placeholder="输入SKU或商品名称" value={search} onChange={e=>setSearch(e.target.value)}/></label>
        <ReportTable rows={rankings} columns={[{label:'排名',render:r=><span className={r.rank!=null&&r.rank<=3?'rank-medal':''}>{r.rank}</span>},{label:'SKU / 商品',render:r=><><strong><SkuLabel sku={r.sku||''}/></strong><small className="report-secondary">{r.name}</small></>},{label:'销售总数量',numeric:true,render:r=><strong>{number(r.qty)}</strong>},{label:'销量占比',numeric:true,render:r=>r.share==null?'—':`${number(r.share*100)}%`},{label:'覆盖站点',numeric:true,render:r=>number(r.siteCount)}]}/></details>
      </Panel>
      <details className="panel chart-details"><summary>每日销售明细 · {selected}</summary><ReportTable rows={daily} columns={[{label:`日期 · ${selected}`,render:r=>r.date},...moneyColumns]}/></details>
      <Panel title={`站点 / 渠道表现 · ${selected}`} desc="同币种比较，销售额完整的渠道进入图形；全部数据可展开核对。"><RankingBars rows={scopes.filter((r:Row)=>!r.revenueMissing).map((r:Row)=>({...r,label:`${r.site} · ${r.channel}`})).sort((a:Row,b:Row)=>(b.revenue||0)-(a.revenue||0))} labelKey="label" valueKey="revenue" unit={selected} color="mixed"/><details className="chart-details"><summary>查看渠道金额与费用明细</summary><ReportTable rows={scopes} columns={[{label:'站点 / 渠道',render:r=>`${r.site} · ${r.channel}`},...moneyColumns]}/></details></Panel>
      <p className="report-timestamp">最近成功汇总：{new Date(report.generatedAt).toLocaleString('zh-CN')} · 销量为净件数</p>
    </>)}
  </section>;
}

function FactorySalesReport({report}:{report:Report}){return <>
  <div className="report-metrics"><Card label="销售总数量" value={`${number(report.totalQty)} 件`} note="当前日期和站点范围"/><Card label="产生销量的SKU" value={number(report.skuCount)} note="同一SKU合并去重"/></div>
  <div className="sales-visual-grid"><Panel title="销量趋势" desc={`${salesPeriodLabel(report.filters)} · 缺报待补`}><SalesTrend rows={report.daily} from={report.filters.from} to={report.filters.to} mode="qty" currency=""/></Panel><Panel title="站点与渠道销量" desc="按销售件数比较"><RankingBars rows={report.scopes.map((r:Row)=>({...r,label:`${r.site} · ${r.channel}`}))} labelKey="label" valueKey="qty" color="mixed"/></Panel></div>
  <Panel title="SKU销量排名" desc="按所选范围的销售件数排序"><RankingBars rows={report.skuRanking} valueKey="qty"/><ReportTable rows={report.skuRanking} columns={[{label:'排名',render:r=>r.rank},{label:'SKU',render:r=><SkuLabel sku={r.sku||''}/>},{label:'商品',render:r=>r.name},{label:'销售数量',numeric:true,render:r=>number(r.qty)}]}/></Panel>
  <details className="panel"><summary>每日销量明细</summary><ReportTable rows={report.daily} columns={[{label:'日期',render:r=>r.date},{label:'销量',numeric:true,render:r=>number(r.qty)},{label:'日报完整度',render:r=>r.salesComplete?'已齐':'待补齐'}]}/></details>
  <p className="report-timestamp">最近成功读取：{new Date(report.generatedAt).toLocaleString('zh-CN')}</p>
</>;}
