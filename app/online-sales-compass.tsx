"use client";
import {useState} from 'react';
import {targetGap} from '../lib/personal-sales-compass.mjs';
import {ProgressRing} from './dashboard-visuals';
import './personal-sales-compass.css';
// Joined records from the existing permission-scoped report API.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
const money=(value:number|null)=>value==null?'待核实':'¥'+value.toLocaleString('zh-CN',{maximumFractionDigits:2});
const quantity=(value:number|null)=>value==null?'待核实':value.toLocaleString('zh-CN')+' 件';
const label=(r:Row)=>[r.site,r.channel,r.shopName,r.historical&&r.ownerName].filter(Boolean).join(' · ');

export default function OnlineSalesCompass({data,month,details,navigate}:{data:Row;month:string;details:()=>void;navigate:(page:string,view:string,month:string)=>void}){
 const [selected,setSelected]=useState('');
 const rows:Row[]=data.shopRows||data.rows;
 if(!rows.length)return <p className="notice">当前工作区没有可查看的店铺。</p>;
 const picked=rows.find(r=>r.key===selected);
 const portfolio=!picked&&rows.length>1&&!!rows[0].shopId;
 const row:Row=portfolio?{...(data.shopSummary||data.total),window:rows[0].window}:picked||rows[0];
 const m=targetGap(row);
 const sameCutoff=!portfolio||rows.every(r=>r.window.to===row.window.to);
 const scope=portfolio?'全部授权店铺':label(row);
 const cutOff=!sameCutoff?'截至各站点当地昨日':row.window.to?'截至 '+row.window.to:'暂无完整日';
 return <section className="personal-compass" aria-label="我的目标与差距">
 <header className="pc-heading">
  <div><h3>{scope}</h3><p>{portfolio?row.ownerAssigned+'/'+row.scopeCount+' 项已落实':row.ownerName} · {cutOff}</p></div>
  {rows.length>1&&<label>负责范围
   <select value={portfolio?'':row.key} onChange={e=>setSelected(e.target.value)}>
    {rows[0].shopId&&<option value="">全部授权店铺</option>}
    {rows.map(r=><option key={r.key} value={r.key}>{label(r)}</option>)}
   </select>
  </label>}
 </header>
 {portfolio&&row.pendingHandover>0&&<p role="status">{row.pendingHandover} 家店铺正在交接，请管理员确认目标归属。</p>}
 {row.issue&&<p role="status">{row.issue}</p>}
 {row.reviews?.map((d:Row)=><p role="status" key={d.date}>{d.date} · 上次核定 {quantity(d.previousQty)} · 待复核 {quantity(d.pendingQty)} · 暂停计算达成率</p>)}
 <div className="pc-hero">
  <ProgressRing actual={m.paused?null:m.actual} target={m.target} empty={m.paused?'待复核':m.hasTarget?'待补数据':'未设目标'} label="销售目标完成" note={m.hasTarget?'月目标 '+money(m.target):'销售业绩照常记录'}/>
  <div className="pc-stats">
   <div><span>{m.partial?'已知销售额':'实际销售额'} · CNY</span><strong>{money(row.revenueCny)}</strong><small>{portfolio&&m.hasTarget?'计入完成率 '+money(m.actual):m.paused?'源单待复核':m.partial?'日报或金额待补齐':'日报与金额已齐'}</small></div>
   <div className="pc-gap"><span>{(m.exceeded??0)>0?'已超过目标':'距目标还差'}</span><strong>{m.paused?'待复核':m.hasTarget?money((m.exceeded??0)>0?m.exceeded:m.gap):'未设目标'}</strong><small>{!m.hasTarget?'目标下达后自动更新':m.paused?'复核后更新':m.partial?'按已知业绩计算，补报后更新':'仅比较设有销售目标的业绩'}</small></div>
   <div><span>{m.remainingDays?'剩余每日需完成':'本月已结束'}</span><strong>{sameCutoff&&m.dailyNeeded!==null?money(m.dailyNeeded):'—'}</strong><small>{!sameCutoff?'切换店铺查看当地进度':m.remainingDays?'剩余 '+m.remainingDays+' 天':'可查看历史差额与任务明细'}</small></div>
  </div>
 </div>
 <div className="pc-actions">
  {row.window.to&&<button className="btn primary" onClick={()=>navigate("sales","dashboard",month)}>查看工作区销售趋势 ↗</button>}
  <button className="btn" onClick={details}>任务与明细</button>
  {data.actor.role==='运营'&&!row.shopId&&!portfolio&&<button className="btn" onClick={()=>navigate("sales","","")}>更新销售日报</button>}
  {m.partial&&<span className="pc-status">日报完整 {row.completeDays}/{row.expectedDays} {portfolio?'店日':'天'}</span>}
 </div>
 <div className="pc-secondary">
  <div><span>已导入销量</span><strong>{quantity(row.qty)}</strong></div>
  <div><span>销量目标</span><strong>{portfolio?row.assigned?quantity(row.targetQty):'未下达':row.target?quantity(row.target.quantity):'未下达'}</strong></div>
  {row.sharedInventory?<div><span>广告预算 · CNY</span>
   <strong>{portfolio?row.assigned?money(row.budgetCny):'未下达':row.target?money(row.target.budget_cny):'未下达'}</strong>
  </div>:<div><span>实际广告费 · CNY</span><strong>{money(row.adCostCny)}</strong>{!row.costComplete&&<small className="pc-subtle">费用待核实</small>}</div>}
  <div><span>当前渠道可用份额</span><strong>{row.sharedInventory?'渠道共享':quantity(row.available)}</strong></div>
 </div>
 {portfolio&&<div className="st-table-wrap"><table aria-label="各店月度业绩"><thead><tr><th>店铺</th><th>销售额 · CNY</th><th>月目标 · CNY</th><th>完成率</th><th>距目标还差</th><th>销量</th></tr></thead><tbody>
  {rows.map(r=>{const gap=targetGap(r);return <tr key={r.key}>
   <td><button className="pc-order-link" onClick={()=>setSelected(r.key)}>{r.shopName||r.site+' · '+r.channel}</button><small>{r.site} · {r.channel} · {r.ownerName}</small></td>
   <td>{money(r.revenueCny)}{!r.revenueComplete&&<small>数据待齐</small>}</td>
   <td>{r.target?money(r.target.revenue_cny):r.assignmentConflict?'交接待核对':'未下达'}</td>
   <td>{r.achievement==null?'—':(r.achievement*100).toFixed(1)+'%'}</td>
   <td>{gap.paused?'待复核':gap.hasTarget?money(gap.gap):'—'}</td><td>{quantity(r.qty)}</td>
  </tr>;})}
 </tbody></table></div>}
 {row.inventoryHistory?.length>0&&<details><summary>库存待核对 · {row.inventoryHistory.length} 项</summary>{row.inventoryHistory.map((h:Row)=><p key={h.sku}>{h.sku} · {h.reason} · 历史份额 {h.qty??'—'} · {h.seenAt||'时间未知'}</p>)}</details>}
 </section>;
}
