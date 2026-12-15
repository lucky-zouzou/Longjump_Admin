"use client";
type ForecastCurve={date:string;demand:number;arrivalQty:number;closingQty:number;unmetDemand:number};
type Row=Partial<{
 sku:string;recommendationReady:boolean;alertLabel:string;suggestedProduction:number;horizonDays:number;
 targetQty:number;safetyStock:number;unknownProductionQty:number;reserved_qty:number;
 wholesaleDemand:{reason:string;netQty:number;orders:number;status:string;exposure:number;includedQty:number;daily:number;cappedQty:number};
 projection:{curve:ForecastCurve[];firstShortageDate:string|null};
 reportsReady:boolean;recentUsableDays:number;onlineBaseDaily:number;
 change:{delta:number|null;reasons:string[]};actions:{kind:string;label:string;qty?:number;reason:string;date?:string}[];
}>;
export default function ForecastEvidence({row:r}:{row:Row}){
 const wholesale=r.wholesaleDemand;
 const curve=r.projection?.curve||[];
 return <section className="panel"><h3>这款货怎么安排 · {r.sku}</h3>
 {wholesale&&<div className="notice">
   <strong>{wholesale.reason}</strong>
   <p>近 56 天批发净出库 {wholesale.netQty} 件，净出库为正的独立订单 {wholesale.orders} 张。{wholesale.status==='recurring'
     ?<>按 {wholesale.exposure} 天平摊 {wholesale.includedQty} 件，日均计入 {wholesale.daily.toFixed(2)} 件。{wholesale.cappedQty>0&&<>其中超出大单上限的 {wholesale.cappedQty} 件已排除。</>}</>
     :<>本次批发不增加日均需求。相隔至少 7 天的两张独立订单，且近 28 天有复购，才计入预测。</>}</p>
   <small>线上基础日销 {r.reportsReady&&r.recentUsableDays===7?r.onlineBaseDaily?.toFixed(2)+' 件':'待核实'} · 已预留 {r.reserved_qty??'待核实'} 件</small>
 </div>}
 <p>{r.alertLabel==='批发复购待核实'?'先确认下次订货需求，暂不建议排产数量。':r.recommendationReady===false?'资料还不齐，先核实再确定数量。':`建议净新增生产 ${r.suggestedProduction} 件；覆盖 ${r.horizonDays} 天，目标库存 ${r.targetQty} 件，其中安全库存 ${r.safetyStock} 件。`}</p>
 <p>预计缺货：{r.projection?(r.projection.firstShortageDate||'当前已知范围内未出现'):'资料不足，暂不能判断'}。{(r.unknownProductionQty??0)>0&&`另有 ${r.unknownProductionQty} 件在产缺有效交付承诺，已抵扣新增生产量，但未当作按时到仓。`}</p>
 <p>{r.change?.delta==null?'暂无同口径昨日数量可比较':`较昨日${r.change.delta>=0?'增加':'减少'} ${Math.abs(r.change.delta)} 件`} · {(r.change?.reasons||[]).join('；')}</p>
 <div className="table-wrap"><table><thead><tr><th>建议动作</th><th>依据</th></tr></thead><tbody>{(r.actions||[]).map(a=><tr key={a.kind}><td>{a.label}{a.qty!=null?` · ${a.qty} 件`:''}</td><td>{a.reason}{a.date?' · '+a.date:''}</td></tr>)}</tbody></table></div>
 <details><summary>查看每天需求、到仓与缺口</summary><p>活动只影响登记的起止日期；预计供应不等于仓库实收。缺口为可能损失的需求，不自动转成欠单。</p><div className="table-wrap" style={{maxHeight:360,overflow:'auto'}}><table><thead><tr><th>日期</th><th>预计需求</th><th>预计到仓</th><th>预计结余</th><th>当天缺口</th></tr></thead><tbody>{curve.map(d=><tr key={d.date}><td>{d.date}</td><td>{d.demand.toFixed(1)}</td><td>{d.arrivalQty}</td><td>{Math.floor(d.closingQty)}</td><td>{Math.ceil(d.unmetDemand)}</td></tr>)}</tbody></table></div>{!curve.length&&<p>请先补齐有效销量和库存。</p>}</details>
 </section>;
}
