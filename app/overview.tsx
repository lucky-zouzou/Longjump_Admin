"use client";
import ContextHelp from './context-help';
import {ProgressRing} from './dashboard-visuals';
import {createElement,useState} from "react";
import PerformanceSummary from './performance-summary';
import Icon from "./workspace-icons";
import StyleOperations from "./style-operations";
import EvidenceSummary from "./evidence-summary";
import SupplyChain from "./supply-chain";
import ZeroSalesNotifications from "./zero-sales-notifications";

// These rows are already filtered by the server's role and site boundaries.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
type Props={reminder:React.ReactNode;allowed:string[];data:{metrics:Row;actor:Row;currentMonth:string;myTasks:Row[];monthlyStatus:Row[];issues:Row[]};go:(tab:string,task?:Row)=>void};
const number=(value:unknown)=>Number(value||0).toLocaleString("zh-CN");


export default function Overview({data,go,allowed,reminder}:Props){
  const [allIssues,setAllIssues]=useState(false);
  const m=data.metrics;
  const sites=[...new Set(data.monthlyStatus.map(r=>String(r.site)))];
  const issues=[...data.issues].sort((a,b)=>Number(b.level==="critical")-Number(a.level==="critical"));
  const actionLink=(page:string,label:string)=>allowed.includes(page)?<button className="overview-link" onClick={()=>go(page)}>{label}<Icon name="arrow"/></button>:null;
  return <div className="overview-workspace">
    <div className="overview-heading">
      <div><h1>经营协同总览</h1>{createElement('workplace-welcome',{'employee-name':data.actor.name||''},'很高兴见到你！')}<script async type="module" src="/workplace-welcome.js"/></div>
      <div className="overview-period"><Icon name="monthly"/><span>经营月份<strong>{data.currentMonth}</strong></span></div>
    </div>
    {reminder}
    <section className="overview-kpis" aria-label="经营关键数据">
      {[
        {label:m.inventorySource==='qianyi'?'可安排渠道份额':'当前可售库存',value:m.inventoryQty,icon:'inventory',target:'inventory',note:m.inventorySource==='qianyi'?`千易实物另列 · ${number(m.inventoryUnknown)} 项当前份额待同步`:`待上架 ${number(m.pendingShelfQty)} · 隔离 ${number(m.quarantineQty)}`,tone:'stock'},
        {label:'近7个完整日销量',value:m.sales7Qty,icon:'sales',target:'sales',note:new Set((m.salesWindows||[]).map((w:Row)=>w.end)).size>1?'各站截至当地昨日':`${m.salesWindowFrom||'—'} — ${m.salesWindowTo||'—'}`,extra:'仅计已导入销量，缺报待补',tone:'sales'},
        {label:'海运在途',value:m.seaTransitQty,icon:'batches',target:'batches',note:'只统计已进入海运的数量',tone:'transit'},
        {label:'建议启动生产',value:m.suggestedProductionQty,icon:'fulfillment',target:'suggestions',note:m.forecastPendingCount?`已核实部分；${m.forecastPendingCount}项待补数据`:'已扣库存、海运在途和生产中',tone:'production'},
      ].map(k=><article className={`overview-kpi ${k.tone}`} key={k.label}><div className="kpi-caption"><span>{k.label}</span><Icon name={k.icon}/></div><div className="kpi-number">{k.tone==='stock'&&m.inventorySource==='qianyi'&&!m.inventoryKnown?'待同步':k.value==null?'—':number(k.value)}{k.value!=null&&!(k.tone==='stock'&&m.inventorySource==='qianyi'&&!m.inventoryKnown)&&<small>件</small>}</div><p>{k.note}{k.extra&&<small>{k.extra}</small>}</p>{allowed.includes(k.target)&&<button type="button" aria-label={'查看'+k.label+'明细'} className="kpi-open" onClick={()=>go(k.target,k.target==='sales'?{view:'dashboard',range:'last7'}:{})}><Icon name="arrow"/></button>}</article>)}
    </section>
    <section className="overview-card"><header><div><h2>生产建议变化</h2><p>{m.forecastChange?.delta==null?'昨日尚无可比快照，开始留存后可查看变化依据。':`与昨日可比范围相比${m.forecastChange.delta>=0?'增加':'减少'} ${number(Math.abs(m.forecastChange.delta))} 件，涉及 ${number(m.forecastChange.comparable)} 项。`}</p></div>{actionLink('suggestions','查看逐日依据')}</header><ContextHelp title="变化依据">建议随销量、库存、活动和交期更新；已批准订单保持原样。{number(m.forecastChange?.pending)} 项因缺快照、资料不足或规则变化不能直接比较，不表示需求归零。</ContextHelp></section>
    {allowed.includes('business-actions')&&<EvidenceSummary key={JSON.stringify([data.actor.id,data.actor.role,data.actor.site,data.actor.channel,data.actor.responsibility_unit])} go={go}/>}
    <ZeroSalesNotifications tasks={data.myTasks} actor={data.actor} go={go}/>
    <div className="overview-columns">
      <div className="overview-primary">
        <section className="overview-card overview-submissions">
          <header><div><h2>月度需求提交</h2><ContextHelp title="送审条件">全部站点与渠道提交后可送审。</ContextHelp></div>{actionLink('monthly','查看明细')}</header>
          <div className="dv-overview-progress"><ProgressRing actual={m.monthlySubmitted??null} target={m.monthlyRequired??null} label="需求已提交" note={`${number(m.monthlySubmitted)} / ${number(m.monthlyRequired)} 项`} empty="暂无任务"/>
          {sites.length?<div className="overview-site-grid">{sites.map(site=><article key={site}><strong>{site}</strong><div>{data.monthlyStatus.filter(r=>r.site===site).map(r=><span className={r.submitted?'submitted':'pending'} key={r.channel}><i aria-hidden="true">{r.submitted?'✓':'·'}</i>{r.channel}<span className="sr-only">{r.submitted?'已提交':'未提交'}</span></span>)}</div></article>)}</div>:<p className="overview-note">当前没有可展示的提交记录。</p>}</div>
        </section>
      </div>
      <section className="overview-card overview-risks">
        <header><div><h2><Icon name="quality-incidents"/>动态预警</h2></div><span className={`overview-risk-count ${m.actionAlertCount?'has-risk':''}`}>{number(m.actionAlertCount)} 项供应风险</span></header>
        {data.issues.length?<><div className="overview-risk-list">{(allIssues?issues:issues.slice(0,4)).map((issue,i)=><article className={issue.level==='critical'?'critical':'warning'} key={`${issue.type}-${i}`}><div><span className="risk-dot"/><strong>{issue.type}</strong><small>{issue.level==='critical'?'优先':'关注'}</small></div><p>{issue.detail}</p></article>)}</div><footer>{data.issues.length>4&&<button className="overview-link" aria-expanded={allIssues} onClick={()=>setAllIssues(!allIssues)}>{allIssues?'收起预警':`展开本页 ${data.issues.length} 条预警`}</button>}{actionLink('suggestions','进入驾驶舱')}</footer></>:<div className="overview-empty"><Icon name="approval"/><strong>暂无高优先级供应风险</strong><span>持续关注销售与库存变化。</span></div>}
      </section>
    </div>
    <StyleOperations role={data.actor.role} allowed={allowed} go={go}/>
    <SupplyChain metrics={m} allowed={allowed} go={go}/>
    {data.actor.role==='管理员'&&<PerformanceSummary/>}
  </div>;
}
