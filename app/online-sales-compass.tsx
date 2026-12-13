"use client";
import {useState} from 'react';
import {targetGap} from '../lib/personal-sales-compass.mjs';
import {ProgressRing} from './dashboard-visuals';
import './personal-sales-compass.css';
// Joined records from the existing permission-scoped report API.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row=Record<string,any>;
const money=(value:number|null)=>value===null?'待核实':'¥'+value.toLocaleString('zh-CN',{maximumFractionDigits:2});
export default function OnlineSalesCompass({data,month,details,navigate}:{data:Row;month:string;details:()=>void;navigate:(page:string,view:string,month:string)=>void}){
 const [selected,setSelected]=useState(''),row=data.rows.find((r:Row)=>r.key===selected)||data.rows[0];
 if(!row)return <p className="notice">当前账号还没有可查看的站点／平台。</p>;
 const m=targetGap(row),scope=[row.site,row.channel,row.shopName].filter(Boolean).join(' · ');
 return <section className="personal-compass" aria-label="我的目标与差距"><header className="pc-heading"><div><h3>{scope}</h3><p>{row.ownerName} · {row.window.to?`截至 ${row.window.to}`:'月份尚未开始'}</p></div>{data.rows.length>1&&<label>负责范围 <select value={row.key} onChange={e=>setSelected(e.target.value)}>{data.rows.map((r:Row)=><option key={r.key} value={r.key}>{r.site} · {r.channel} {r.shopName}</option>)}</select></label>}</header>
 {row.reviews?.map((d:Row)=><p role="status" key={d.date}>{d.date} · 上次核定 {d.previousQty??'—'} 件 · 待复核 {d.pendingQty??'—'} 件 · 暂停计算达成率</p>)}
 <div className="pc-hero"><ProgressRing actual={row.reviews?.length?null:m.actual} target={m.target} empty={m.hasTarget?'待补数据':'未设目标'} label="销售目标完成" note={m.hasTarget?`月目标 ${money(m.target)}`:'由管理员分配月度目标'}/><div className="pc-stats"><div><span>{m.partial?'已知销售额':'实际销售额'} · CNY</span><strong>{money(m.actual)}</strong><small>{row.reviews?.length?'源单待复核':m.partial?'日报或金额待补齐':'日报与金额已齐 · 财务另核'}</small></div><div className="pc-gap"><span>{(m.exceeded??0)>0?'已超过目标':'距目标还差'}</span><strong>{m.hasTarget?money((m.exceeded??0)>0?m.exceeded:m.gap):'未设目标'}</strong><small>{m.partial?'按已知业绩计算，补报后更新':'与该站点／平台的月目标比较'}</small></div><div><span>{m.remainingDays?'剩余每日需完成':'本月已结束'}</span><strong>{m.dailyNeeded!==null?money(m.dailyNeeded):'—'}</strong><small>{m.remainingDays?`剩余 ${m.remainingDays} 天，按剩余目标均摊`:'可查看历史差额与任务明细'}</small></div></div></div>
 <div className="pc-actions">{row.window.to&&<button className="btn primary" onClick={()=>navigate("sales","dashboard",month)}>查看销售趋势 ↗</button>}<button className="btn" onClick={details}>任务与明细</button>{data.actor.role==='运营'&&<button className="btn" onClick={()=>navigate("sales","","")}>更新销售日报</button>}{m.partial&&<span className="pc-status">日报完整 {row.completeDays}/{row.expectedDays} 天</span>}</div>
 <div className="pc-secondary"><div><span>已导入销量</span><strong>{row.qty==null?'待核实':row.qty.toLocaleString('zh-CN')} 件</strong></div><div><span>实际广告费 · CNY</span><strong>{money(row.adCostCny)}</strong>{!row.costComplete&&<small className="pc-subtle">费用待核实</small>}</div><div><span>当前渠道可用份额</span><strong>{row.available==null?'待核对':row.available.toLocaleString('zh-CN')+' 件'}</strong></div></div>
 {row.inventoryHistory?.length>0&&<details><summary>库存待核对 · {row.inventoryHistory.length} 项</summary>{row.inventoryHistory.map((h:Row)=><p key={h.sku}>{h.sku} · {h.reason} · 历史份额 {h.qty??'—'} · {h.seenAt||'时间未知'}</p>)}</details>}
 </section>;
}
