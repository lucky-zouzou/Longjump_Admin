'use client';

import {useState,type ReactNode} from 'react';
import {ComparisonBars} from './dashboard-visuals';
import './shop-target-board.css';

export type Shop={
 shopId:string;name:string;site:string;channel:string;ownerId?:string;ownerName:string;ownerNames:string[];
 targetRowKey:string|null;readOnly:boolean;issue?:string;assigned:number;pendingHandover:number;
 revenueCny:number|null;targetRevenue:number|null;achievement:number|null;revenueGap:number|null;
 qty:number|null;targetQty:number|null;quantityAchievement:number|null;budgetCny:number|null;revenueShare:number|null;
 reviewDays:number;expectedDays:number;completeDays:number;revenueComplete:boolean;
};
const fmt=(v:number|null,unit='')=>v==null?'待核实':unit+v.toLocaleString('zh-CN',{maximumFractionDigits:2});
const pct=(v:number|null)=>v==null?'—':(v*100).toFixed(1)+'%';
export function shopTargetState(shop:Shop){
 if(shop.pendingHandover)return '交接待核对';
 if(shop.issue&&shop.readOnly)return shop.issue;
 return shop.assigned?'已下达':'待下达';
}
export function shopCostUrl(month:string,to:string|undefined,shopId:string){
 if(!shopId||!to?.startsWith(month+'-'))return '';
 return '/?'+new URLSearchParams({page:'operating-finance',month,to,shopId}).toString();
}

type Props={
 stores:Shop[];month:string;canManage:boolean;switcher:ReactNode;
 costLink:(shopId:string)=>string;open:(id:string,editKey?:string)=>void;
};
const empty={q:'',owner:'',site:'',channel:'',state:''};

export default function ShopTargetBoard({stores,month,canManage,switcher,costLink,open}:Props){
 const [filters,setFilters]=useState(empty);
 const {q,owner,site,channel,state}=filters;
 const needle=q.trim().toLowerCase();
 const visible=stores.filter(s=>(!needle||[s.name,s.shopId,s.ownerName].some(value=>value?.toLowerCase().includes(needle)))&&
  (!owner||s.ownerId===owner)&&(!site||site===s.site)&&(!channel||channel===s.channel)&&
  (!state||(state==='pending'?!s.assigned&&!!s.targetRowKey&&!s.pendingHandover:state==='assigned'?!!s.assigned&&!s.pendingHandover:!!s.pendingHandover||!!s.issue)));
 const owners=new Map(stores.filter(s=>s.ownerId).map(s=>[s.ownerId!,s.ownerName]));
 const sites=[...new Set(stores.map(s=>s.site))],channels=[...new Set(stores.map(s=>s.channel))];
 return <section className="panel st-contribution stb" aria-label="店铺贡献明细">
  <div className="st-section-head">
   <div><h3>贡献明细</h3><p>{month} · 每家店铺只计一次。交接前后的业绩合并看全店，个人贡献按发货日归属。</p></div>
   {switcher}
  </div>
  <div className="stb-filters">
   <input type="search" aria-label="搜索店铺" placeholder="店名、千易店铺 ID 或负责人" value={q} onChange={e=>setFilters({...filters,q:e.target.value})}/>
   <select aria-label="店铺负责人" value={owner} onChange={e=>setFilters({...filters,owner:e.target.value})}><option value="">全部负责人</option>
    {[...owners].map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
   <select aria-label="店铺站点" value={site} onChange={e=>setFilters({...filters,site:e.target.value})}><option value="">全部站点</option>{sites.map(s=><option key={s}>{s}</option>)}</select>
   <select aria-label="店铺平台" value={channel} onChange={e=>setFilters({...filters,channel:e.target.value})}><option value="">全部平台</option>{channels.map(c=><option key={c}>{c}</option>)}</select>
   <select aria-label="目标状态" value={state} onChange={e=>setFilters({...filters,state:e.target.value})}>
    <option value="">全部状态</option><option value="pending">待下达</option><option value="assigned">已下达</option><option value="review">归属待核或历史</option>
   </select>
   {Object.values(filters).some(Boolean)&&<button type="button" className="pc-order-link" onClick={()=>setFilters(empty)}>清除筛选</button>}
  </div>
  <div className="stb-count"><span aria-live="polite">共 <b>{visible.length}</b> 家店铺 · 已下达 {visible.filter(s=>s.assigned).length} 家</span>
   <span>金额单位为人民币 · 贡献占比按全部可见店铺的已知销售额计算</span></div>
  {!visible.length?<p className="st-help">没有符合条件的店铺，请调整筛选条件。</p>:<>
   <div className="st-table-wrap"><table aria-label="逐店销售目标与贡献"><thead><tr>
    <th scope="col">店铺 / 负责人</th><th scope="col">销售额 / 目标</th><th scope="col">完成率 / 差额</th>
    <th scope="col">销量 / 目标（件）</th><th scope="col">广告预算</th><th scope="col">销售贡献</th><th scope="col">日报完整度</th><th scope="col">操作</th>
   </tr></thead><tbody>
   {visible.map(s=>{
    const link=costLink(s.shopId),label=shopTargetState(s);
    return <tr key={s.shopId}>
     <th scope="row"><button type="button" className="stb-name" onClick={()=>open(s.shopId)}>{s.name}</button>
      <small>{s.site} · {s.channel} · {s.ownerName}</small>
      <small>千易 {s.shopId}{s.ownerNames.length>1?' · 月内多人负责':''}</small>
      <span className={'st-tag'+(label==='已下达'?'':' pending')}>{label}</span>
     </th>
     <td data-label="销售额 / 目标"><b>{fmt(s.revenueCny,'¥')}</b>
      <small>目标 {s.assigned?fmt(s.targetRevenue,'¥'):'待下达'}</small></td>
     <td data-label="销售完成率">{pct(s.achievement)}
      {s.achievement!=null&&<div className="st-bar teal"><i style={{width:Math.max(0,Math.min(100,s.achievement*100))+'%'}}/></div>}
      {s.revenueGap!=null&&<small>{s.revenueGap?'还差 '+fmt(s.revenueGap,'¥'):'已达标'}</small>}
      {s.pendingHandover||s.reviewDays?<small className="st-warning">复核后计算</small>:s.achievement!=null&&!s.revenueComplete?<small>按已知销售暂计</small>:null}
     </td>
     <td data-label="销量 / 目标（件）">{fmt(s.qty)}<small>目标 {s.assigned?fmt(s.targetQty):'待下达'}</small>
      {s.quantityAchievement!=null&&<small>完成 {pct(s.quantityAchievement)}</small>}</td>
     <td data-label="广告预算">{s.assigned?fmt(s.budgetCny,'¥'):'待下达'}</td>
     <td data-label="销售贡献">{pct(s.revenueShare)}</td>
     <td data-label="日报完整度"><span className={'st-quality'+(s.revenueComplete?' good':'')}>
      {s.expectedDays?s.completeDays+' / '+s.expectedDays+' 天':'暂无应报日'}</span>
      {s.reviewDays>0?<small className="st-warning">{s.reviewDays} 批待复核</small>:s.expectedDays>0&&!s.revenueComplete&&<small>销售数据待齐</small>}
     </td>
     <td className="stb-actions">
      {canManage&&s.targetRowKey&&!s.readOnly?<button className="pc-order-link" type="button" onClick={()=>open(s.shopId,s.targetRowKey!)}>
       {s.pendingHandover?'核对交接':s.assigned?'调整目标':'下达目标'}</button>:
       <button type="button" className="pc-order-link" onClick={()=>open(s.shopId)}>查看明细</button>}
      {link&&<a className="pc-order-link" href={link} rel="noopener noreferrer" target="_blank">店铺核算 ↗</a>}
     </td>
    </tr>;
   })}
   </tbody></table></div>
   <details className="stb-chart"><summary>对比这 {visible.length} 家店铺的销售额与目标</summary>
    <ComparisonBars showTargets label="店铺销售目标与业绩对比" unit="CNY" items={visible.map(s=>({
     key:s.shopId,label:s.name,value:s.pendingHandover||s.reviewDays?null:s.revenueCny,target:s.targetRevenue,
     note:s.pendingHandover?'交接待核对':s.reviewDays?'日报待复核':!s.assigned?'目标待下达':s.revenueComplete?'销售已齐':'按已知销售暂计',
     onSelect:()=>open(s.shopId)
    }))}/>
   </details>
  </>}
 </section>;
}
