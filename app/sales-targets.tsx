"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {useDirtyGuard,useVisibleRefresh} from './workspace-hooks';
import {targetMonth} from '../lib/sales-target-model.mjs';
import './sales-targets.css';
import {ComparisonBars,ProgressRing,chartColors} from './dashboard-visuals';
import ShopSaleSources from './shop-sale-sources';
import ShopTargetBoard,{shopCostUrl,shopTargetState,type Shop} from './shop-target-board';
import ShopTargetAllocation from './shop-target-allocation';
import OnlineSalesCompass from './online-sales-compass';
// API rows vary by target, owner and aggregation level.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R=Record<string,any>;
const shopCutoff=(rows:R[])=>new Map<string,string>(rows.map(r=>[r.shopId,r.window.to]));
const n=(v:unknown)=>v==null?'待核实':Number(v).toLocaleString('zh-CN',{maximumFractionDigits:2});
const money=(v:unknown)=>v==null?'待核实':'¥'+n(v);
const units=(v:unknown)=>v==null?'待核实':n(v)+' 件';
const status=(r:R)=>r.targetHandoverPending?'交接待核对':r.historical?'历史归属':r.target?'已下达':'待下达';
const pct=(v:number|null|undefined)=>v==null?'—':(v*100).toFixed(1)+'%';
const roasText=(r:R)=>r.roas!=null?n(r.roas)+'×':r.revenueComplete&&r.costComplete&&r.adCostCny===0?'无投放':'待核实';
const monthNow=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,7);
const initial=(m:string)=>{try{return targetMonth(m);}catch{return monthNow();}};
async function api(month:string,p?:R,history?:string){const url=history?'/api/sales-targets?history='+encodeURIComponent(history):'/api/sales-targets?month='+encodeURIComponent(month),r=await fetch(url,p?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(p)}:{cache:'no-store'}),d=await r.json();if(!r.ok)throw Error(d.error||'读取失败');return d;}
function Bar({value,tone='blue'}:{value:number|null;tone?:string}){return <div className={`st-bar ${tone}`} aria-hidden="true"><i style={{width:`${Math.max(0,Math.min(100,(value||0)*100))}%`}}/></div>;}
function KpiValue({value,prefix=''}:{value:unknown;prefix?:string}){const text=value==null?'待核实':prefix+n(value);return <strong style={{'--st-digits':Math.max(9,text.length)} as React.CSSProperties}>{text}</strong>;}
function Quality({row}:{row:R}){
 if(row.sharedInventory)return <span className={'st-quality'+(row.revenueComplete?' good':'')}>
  {!row.expectedDays?'暂无应报日':row.revenueComplete?'销售已齐':row.qtyComplete?'金额待核实':'日报 '+row.completeDays+'/'+row.expectedDays}
 </span>;
 return <span className={`st-quality ${row.revenueComplete&&row.costComplete?'good':''}`}>{!row.expectedDays?'暂无应报日':row.revenueComplete&&row.costComplete?'数据已齐全':`日报 ${row.completeDays}/${row.expectedDays} · 费用 ${row.adDays}/${row.expectedDays}`}</span>;}
const allocationBalance=(target:number|undefined,allocated:number|undefined)=>target==null||allocated==null?null:Math.round((target-allocated)*100)/100;
function TeamAllocation({row}:{row:R}){
 const a=row.shopAllocation;
 const fields=[
  ['销售额',a.revenue,row.target?.revenue_cny,money],
  ['销量',a.quantity,row.target?.quantity,units],
  ['预算',a.budget,row.target?.budget_cny,money],
 ] as const;
 return <div className="st-allocation"><b>店铺已分配</b>{fields.map(([name,allocated,target,format])=>{
  const rest=allocationBalance(target,allocated);
  return <small key={name}>{name} {format(allocated)}{rest!=null&&<span className={rest<0?'st-warning':''}>{rest<0?'超出 '+format(-rest):rest>0?'待分配 '+format(rest):'已分齐'}</span>}</small>;
 })}</div>;
}
function ShopDifferences({rows,delta}:{rows:R[];delta?:R}){
 const net=delta&&(!!delta.revenueDelta||!!delta.qtyDelta)
  ?'已知合计差（团队减店铺） '+money(delta.revenueDelta)+' · '+units(delta.qtyDelta):'';
 if(!rows.length)return net?<p className="st-help">{net}。请核对原币金额缺失项和分组折算尾差。</p>:null;
 const amount=(qty:number|null,value:number|null,currency:string)=>qty==null?'未见明细':
  units(qty)+' · '+(value==null?'金额待核实':n(value)+' '+(currency==='UNKNOWN'?'币种待核实':currency));
 return <details className="st-reconciliation">
  <summary>团队与店铺有 {n(rows.length)} 组明细待核对{net&&<span>{net}</span>}</summary>
  <p className="st-help">按发货日、站点、平台和原币逐组比对。先复核有变更的千易日报，再核对原单和店铺明细。差异不自动分给个人，可导出 Excel 查看。</p>
  <ul>{rows.map(r=><li key={[r.date,r.site,r.channel,r.currency].join('|')}>
   <div><b>{r.site} · {r.channel}</b><small>{r.date} · {r.currency==='UNKNOWN'?'币种待核实':r.currency}</small></div>
   <div><b>{r.issue}</b>{r.review&&<small className="st-warning">日报待复核</small>}</div>
   <div>团队<small>{amount(r.teamQty,r.teamAmount,r.currency)}</small></div>
   <div>店铺<small>{amount(r.shopQty,r.shopAmount,r.currency)}</small></div>
  </li>)}</ul>
 </details>;
}
function Detail({row,month}:{row:R;month:string}){
 const [history,setHistory]=useState<R[]|null>(null),[error,setError]=useState('');
 return <details className="st-detail"><summary>销售来源、库存与调整记录</summary>
 {row.shopId&&row.qty>0&&<ShopSaleSources month={month} row={row}/>}<p>销售期间 {row.window.from} — {row.window.to||'尚未开始'}；{row.revenueMissing}条金额缺失，{row.repeatedDays}天广告费疑似重复，{row.unconverted}项未完成换算。</p>
 {row.original.map((o:R)=><p key={o.currency}><b>{o.currency}</b> · 销量 {n(o.qty)} · 销售额 {n(o.revenue)}{!row.shopId&&<> · 广告费 {n(o.adCost)}</>}{o.revenueMissing||!row.shopId&&o.costMissing?'（部分未填报）':''}</p>)}
 <p>{row.sharedInventory?'共享渠道库存':'当前库存'} · 可售 {n(row.available)} · 已预留 {n(row.reserved)} · 待上架 {n(row.pending)} · 隔离 {n(row.quarantine)} · 异常 SKU {n(row.inventoryAnomalies)}。</p>
 {row.inventoryHistory?.map((h:R)=><p key={h.sku}>{h.sku} · {h.reason} · 历史份额 {h.qty??'—'} · {h.seenAt||'时间未知'}</p>)}
 {row.target?.note&&<p>任务备注：{row.target.note}</p>}
 {row.target&&<button className="btn" onClick={()=>void api(month,undefined,row.target.id).then(setHistory).catch(e=>setError(e.message))}>查看任务调整记录</button>}{error&&<p role="alert">{error}</p>}
 {history?.map((h:R,i:number)=><article className="st-event" key={i}><b>{h.actor} · {new Date(h.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</b><p>{h.reason}</p><p>负责人：{h.before?.owner_name||'未分配'} → {h.after.owner_name}；销售目标 {h.before?money(h.before.revenue_cny):'未下达'} → {money(h.after.revenue_cny)}；销量 {n(h.before?.quantity)} → {n(h.after.quantity)}；广告预算 {h.before?money(h.before.budget_cny):'未下达'} → {money(h.after.budget_cny)}。</p></article>)}
 </details>;
}
function TargetEditor({row,users,month,onClose,onSaved}:{row:R;users:R[];month:string;onClose:()=>void;onSaved:()=>Promise<void>}){
 const old=row.target||row.previousTarget,[v,setV]=useState({ownerId:row.ownerId||old?.owner_id||'',revenueCny:String(old?.revenue_cny??''),quantity:String(old?.quantity??''),budgetCny:String(old?.budget_cny??''),note:row.target?.note||'',reason:''}),[busy,setBusy]=useState(false),[error,setError]=useState(''),[dirty,setDirty]=useState(false);
 const confirm=useDirtyGuard(dirty),focus=useRef<HTMLInputElement>(null);useEffect(()=>focus.current?.focus(),[]);
 const change=(k:string,value:string)=>{setDirty(true);setV({...v,[k]:value});};
 const owners=users.filter(u=>u.site===row.site&&u.channel===row.channel&&(!row.shopId||u.id===row.ownerId));
 async function save(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');try{await api(month,{...v,month,site:row.site,channel:row.channel,shopId:row.shopId,transferFrom:row.previousTarget?.owner_id,version:old?.version||0});setDirty(false);await onSaved();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <section className="st-editor" aria-label="月度任务分配表单"><div className="st-section-head"><div><small>{month} / 月度任务分配</small><h3>{row.site} · {row.channel} {row.shopName||'团队'}</h3></div><button className="btn" disabled={busy} onClick={()=>{if(confirm())onClose();}}>取消</button></div>
 {row.previousTarget&&<p className="notice warn">月目标当前归 {old.owner_name}。确认后本月目标转交给 {row.ownerName}，历史业绩保留在原负责人名下。</p>}
 <form onSubmit={save}><div className="st-form-grid"><label>主责运营<select disabled={!!row.shopId} value={v.ownerId} required onChange={e=>change('ownerId',e.target.value)}><option value="">请选择负责人</option>{owners.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label><label>销售额目标 · CNY<input ref={focus} type="number" min="0" max="10000000000" step="0.01" required value={v.revenueCny} onChange={e=>change('revenueCny',e.target.value)}/></label><label>销量目标 · 件<input type="number" min="0" max="1000000000" step="1" required value={v.quantity} onChange={e=>change('quantity',e.target.value)}/></label><label>广告预算 · CNY<input type="number" min="0" max="10000000000" step="0.01" required value={v.budgetCny} onChange={e=>change('budgetCny',e.target.value)}/></label></div>
 {!owners.length&&<p className="notice warn">该站点／平台暂无有效运营账号，请先在用户管理中建立或调整账号归属。</p>}
 <div className="st-form-notes"><label>任务说明<textarea rows={2} maxLength={2000} value={v.note} onChange={e=>change('note',e.target.value)} placeholder="例如重点产品、渠道策略、每周复盘要求"/></label><label>本次分配 / 调整依据（必填）<textarea rows={2} minLength={4} maxLength={1000} required value={v.reason} onChange={e=>change('reason',e.target.value)} placeholder="说明目标与预算的分配依据；调整会保留前后记录"/></label></div>
 <p className="st-help">{row.shopId?'按本月店铺任务核对个人业绩。':'团队目标与分店目标分别统计。'}目标为 0 时不计算完成率。</p>
 {error&&<div className="notice error" role="alert">{error}</div>}<button className="btn primary" disabled={busy||!owners.length}>{busy?'保存中…':row.previousTarget?'确认转交本月目标':old?'保存任务调整':'分配月度任务'}</button></form></section>;
}

export default function SalesTargets({initialMonth='',personal=false,onNavigate}:{initialMonth?:string;personal?:boolean;onNavigate:(page:string,view:string,month:string)=>void}){
 const [month,setMonth]=useState(()=>initial(initialMonth)),[data,setData]=useState<R|null>(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[tab,setTab]=useState('board'),[dimension,setDimension]=useState('stores'),[edit,setEdit]=useState<R|null>(null),[channel,setChannel]=useState(''),[site,setSite]=useState(''),[owner,setOwner]=useState(''),[teams,setTeams]=useState(false),[pending,setPending]=useState(false),[handover,setHandover]=useState(false);
 const [shopFocus,setShopFocus]=useState(''),[launch,setLaunch]=useState<{site:string;channel:string;nonce:number}>();
 const request=useRef(0),panel=useRef<HTMLDivElement>(null),guard=useDirtyGuard(false);
 const changeMonth=(next:string)=>{if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(next)||next===month||!guard())return;setData(null);setEdit(null);setHandover(false);setLaunch(undefined);setShopFocus('');setError('');setMonth(next);setMessage('');onNavigate('sales-targets',personal?'compass':'',next);};
 const moveMonth=(delta:number)=>{const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+delta);changeMonth(date.toISOString().slice(0,7));};
 const load=useCallback(async()=>{const seq=++request.current;try{const d=await api(month);if(seq===request.current){setData(d);setError('');}return d;}catch(e){if(seq===request.current)setError((e as Error).message);throw e;}},[month]);
 const invalidate=useCallback(()=>{request.current++;},[]);
 useEffect(()=>{void load().catch(()=>{});return invalidate;},[load,invalidate]);useVisibleRefresh(load,60000,true,true);
 async function refresh(){if(!guard())return;setEdit(null);setBusy(true);try{await load();setMessage('已重新读取销售日报、实际广告费及当前库存。');}catch{/* load displays the API error */}finally{setBusy(false);}}
 const select=(r:R)=>{if(!guard())return;setLaunch(undefined);setEdit(r);setMessage('');requestAnimationFrame(()=>panel.current?.scrollIntoView({behavior:'smooth',block:'start'}));};
 async function exportReport(){if(!data)return;setBusy(true);try{const X=await import('xlsx'),book=X.utils.book_new(),add=(name:string,rows:R[])=>{const sheet=X.utils.json_to_sheet(rows);sheet['!cols']=Object.keys(rows[0]||{}).map(()=>({wch:22}));X.utils.book_append_sheet(book,sheet,name);};
 const groupRows=(rows:R[])=>rows.map(r=>({'月份':month,'名称':r.name,'范围':r.scopeLabels?.join('、'),
  '完成率对应销售额CNY':r.targetActual,'销售额差距CNY':r.revenueGap,'未设销售额目标业绩CNY':r.untargetedRevenue,
  '完成率对应销量':r.targetActualQty,'销量差距':r.quantityGap,'未设销量目标销量':r.untargetedQty,
  '销量完成率':pct(r.quantityAchievement),'库存口径':r.sharedInventory?'渠道共享':'当前份额','已设目标':`${r.assigned}/${r.scopeCount}`,'已落实负责人':r.ownerAssigned,'待交接':r.pendingHandover,'销售目标CNY':r.assigned?r.targetRevenue:null,'已导入销售额CNY':r.revenueCny,'销量目标':r.assigned?r.targetQty:null,'已导入销量':r.qty,'已分配任务完成率':pct(r.achievement),'广告预算CNY':r.assigned?r.budgetCny:null,'已知实际广告费CNY':r.adCostCny,'预算使用率':pct(r.budgetUse),'整体ROAS':r.roas,'销售额贡献占比':pct(r.revenueShare),'销量贡献占比':pct(r.quantityShare),'当前占用库存件数':r.sharedInventory?null:r.held,'当前库存占比':r.sharedInventory?null:pct(r.inventoryShare),'当前可售件数':r.sharedInventory?null:r.available,'当前预留件数':r.sharedInventory?null:r.reserved,'当前待上架件数':r.sharedInventory?null:r.pending,'当前隔离件数':r.sharedInventory?null:r.quarantine,'日报完整度':`${r.completeDays}/${r.expectedDays}`,'费用完整天数':r.sharedInventory?null:`${r.adDays}/${r.expectedDays}`,'销售额完整':r.revenueComplete?'是':'否','广告费完整':r.sharedInventory?'渠道费用未分摊':r.costComplete?'是':'否'}));
 const taskRows=(rows:R[])=>rows.map(r=>({'月份':month,'任务状态':status(r),'归属备注':r.issue||'','库存口径':r.sharedInventory?'渠道共享':'当前份额','站点':r.site,'平台':r.channel,'店铺':r.shopName||'团队','千易店铺ID':r.shopId,'待复核天数':r.reviews.length,'主责运营':r.ownerName,'目标版本':r.target?.version,'销售目标CNY':r.target?.revenue_cny,'实际销售CNY':r.revenueCny,'销售完成率':pct(r.achievement),'销量目标':r.target?.quantity,'实际销量':r.qty,'销量完成率':pct(r.quantityAchievement),'广告预算CNY':r.target?.budget_cny,'实际消耗CNY':r.adCostCny,'预算使用率':pct(r.budgetUse),'超预算CNY':r.overBudget,'ROAS':r.roas,'销售贡献':pct(r.revenueShare),'库存数量':r.sharedInventory?null:r.held,'库存占比':r.sharedInventory?null:pct(r.inventoryShare),'可售':r.sharedInventory?null:r.available,'预留':r.sharedInventory?null:r.reserved,'待上架':r.sharedInventory?null:r.pending,'隔离':r.sharedInventory?null:r.quarantine,'库存异常SKU':r.sharedInventory?null:r.inventoryAnomalies,'数据截至当地日期':r.window.to,'完整日报天数':r.completeDays,'应报天数':r.expectedDays,'费用完整天数':r.adDays,'疑似重复广告费天数':r.repeatedDays,'销售额完整':r.revenueComplete?'是':'否','广告费完整':r.sharedInventory?'渠道费用未分摊':r.costComplete?'是':'否','备注':r.target?.note||''}));
 const byShop=data.shopRows||(data.rows[0]?.shopId?data.rows:[]);
 if(data.stores?.length){
  const cutoff=shopCutoff(byShop);
  add('逐店目标与贡献',data.stores.map((s:Shop)=>({
   '月份':month,'千易店铺ID':s.shopId,'店铺':s.name,'站点':s.site,'平台':s.channel,'主责运营':s.ownerName,
   '月内负责人':s.ownerNames.join('、'),'任务状态':shopTargetState(s),'销售额目标CNY':s.targetRevenue,
   '已知销售额CNY':s.revenueCny,'销售完成率':pct(s.achievement),'销售差额CNY':s.revenueGap,
   '销量目标':s.targetQty,'实际销量':s.qty,'销量完成率':pct(s.quantityAchievement),
   '广告预算CNY':s.budgetCny,'销售贡献':pct(s.revenueShare),'日报完整度':s.completeDays+'/'+s.expectedDays,
   '待复核批次':s.reviewDays,'销售额完整':s.revenueComplete?'是':'否','数据截至当地日期':cutoff.get(s.shopId)
  })));
 }
 if(byShop.length)add('店铺任务',taskRows(byShop));
 if(data.rows.length&&!data.rows[0].shopId)add('团队任务',taskRows(data.rows));
 if(data.shopDifferences?.length)add('团队店铺差异',data.shopDifferences.map((r:R)=>({
  '发货日':r.date,'站点':r.site,'平台':r.channel,'原币':r.currency==='UNKNOWN'?'待核实':r.currency,'差异类型':r.issue,
  '团队销量':r.teamQty,'店铺销量':r.shopQty,'团队原币金额':r.teamAmount,'店铺原币金额':r.shopAmount,
  '日报待复核':r.review?'是':'否','说明':'空白为缺记录或金额不全，差异不自动分给个人'
 })));
 if(data.shopRows?.length){
  add('团队目标分配',data.rows.map((r:R)=>({'月份':month,'站点':r.site,'平台':r.channel,
   '销售目标CNY':r.target?.revenue_cny,'店铺目标CNY':r.shopAllocation?.revenue,'未分配金额CNY':allocationBalance(r.target?.revenue_cny,r.shopAllocation?.revenue),
   '销量目标':r.target?.quantity,'店铺销量目标':r.shopAllocation?.quantity,'未分配销量':allocationBalance(r.target?.quantity,r.shopAllocation?.quantity),
   '预算CNY':r.target?.budget_cny,'店铺预算CNY':r.shopAllocation?.budget,'未分配预算CNY':allocationBalance(r.target?.budget_cny,r.shopAllocation?.budget),
   '备注':'未分配值为负表示超出团队目标'})));
  add('店铺按站点',groupRows(data.shopSites));add('店铺按平台',groupRows(data.shopGroups));}
 add('个人贡献',groupRows(data.people));add('站点贡献',groupRows(data.sites));add('小组贡献',groupRows(data.groups));const originalRows=(rows:R[])=>rows.flatMap(r=>r.original.map((o:R)=>({'月份':month,'店铺':r.shopName||'团队','主责运营':r.ownerName,'站点':r.site,'平台':r.channel,'币种':o.currency,'销售额':o.revenue,'实际广告费':o.adCost,'销量':o.qty,'销售额缺失行数':o.revenueMissing,'广告费缺失行数':o.costMissing})));
 if(byShop.length)add('店铺原币明细',originalRows(byShop));
 if(data.rows.length&&!data.rows[0].shopId)add('团队原币明细',originalRows(data.rows));
 add('统计口径',[{'项目':'逐店目标','说明':'逐店目标与贡献每个千易店铺每月一行。店铺任务按发货日归属列出负责人分段。交接待核或日报待复核时暂停完成率。两表不可相加。'},...(data.scopeNotice?[{'项目':'个人范围','说明':data.scopeNotice}]:[]),{'项目':'销售期间','说明':`${month} 各站点当地昨日截止；排除撤销和线下订单；缺报不作零。`},{'项目':'汇率','说明':`最新参考汇率 ${data.fx.effectiveAt||'不可用'}；历史月份也使用此汇率，不是结算汇率。`},{'项目':'库存','说明':`当前快照 ${data.inventoryAt}，不是历史月末库存。占用=非负账面库存+待上架+隔离，预留已在账面内；负库存单列异常。`},{'项目':'贡献','说明':'已知人民币销售额占比，不代表利润贡献；资料不齐时比例仅为已知部分。按店铺归属计入业绩，完成率仅比较设有正目标的部分。团队与店铺分别核算，切勿相加。'},{'项目':'广告与产出','说明':'整店广告费优先覆盖同日同站同渠道的SKU费用，销售与广告币种可以不同，各币种广告费只计一次；ROAS为整体销售额/广告费，不是广告归因产出。'},{'项目':'数据完整性','说明':'空值代表待核实；目标0无完成率；财务费用缺失、疑似重复或汇率缺失时不生成ROAS。'}]);X.writeFile(book,`月度任务与销售贡献_${month}.xlsx`);
 }catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 const split=!!data?.shopRows?.length,team=split&&teams;
 const shopMode=split?!team:!!data?.rows[0]?.shopId;
 const report:R|null=data&&split&&!team?{...data,rows:data.shopRows,total:data.shopSummary,sites:data.shopSites,groups:data.shopGroups}:data;
 const t=report?.total,delta=data?.reconciliation;
 const filterRows:R[]=report?.rows.filter((r:R)=>(!shopFocus||r.shopId===shopFocus)&&(!site||r.site===site)&&(!channel||r.channel===channel)
  &&(!owner||(r.ownerId||'unassigned')===owner)&&(!pending||!r.target&&!r.readOnly&&!r.assignmentConflict)&&(!handover||r.assignmentConflict))||[];
 const storeView=shopMode&&!!report?.stores?.length;
 const dims=[['stores','店铺'],['people','个人'],['sites','站点'],['groups','平台小组']].filter(([k])=>k==='stores'?storeView:k!=='people'||!team);
 const dim=dims.some(([k])=>k===dimension)?dimension:team?'sites':'people';
 const switcher=<div className="st-switch" role="group" aria-label="贡献维度">{dims.map(([v,label])=><button type="button" className={dim===v?'active':''} aria-pressed={dim===v} key={v} onClick={()=>setDimension(v)}>{label}</button>)}</div>;
 const cutoffs=storeView?shopCutoff(report?.rows||[]):null;
 const costLink=(id:string)=>data?.canViewShopCost?shopCostUrl(month,cutoffs?.get(id),id):'';
 const groups:R[]=report?.[dim]||[];
 const switchScope=(isTeam:boolean)=>{
  if(team===isTeam||!guard())return;
  setTeams(isTeam);setShopFocus('');setLaunch(undefined);setEdit(null);setOwner('');setPending(false);setHandover(false);setMessage('');
 };
 const openTasks=(id='',shopId='',editKey?:string)=>{
  if(!guard())return;
  setShopFocus(shopId);setLaunch(undefined);
  const selected=editKey&&data?.canManage&&report?.rows.find((r:R)=>r.shopId===shopId&&r.key===editKey&&!r.readOnly);
  setEdit(selected||null);setSite('');setChannel('');setOwner(id);setPending(false);setHandover(false);setTab('tasks');
  requestAnimationFrame(()=>panel.current?.scrollIntoView({behavior:'smooth',block:'start'}));
 };
 return <div className="sales-targets"><header className="st-heading"><div><h2>{personal?'我的数据罗盘':'月度任务与销售贡献'}</h2></div><div className="st-toolbar"><button className="btn" aria-label="上个月" onClick={()=>moveMonth(-1)}>‹</button><label>任务月份<input type="month" value={month} onChange={e=>changeMonth(e.target.value)}/></label><button className="btn" aria-label="下个月" onClick={()=>moveMonth(1)}>›</button><button className="btn" disabled={busy} onClick={()=>void refresh()}>刷新</button><button className="btn" disabled={!data||busy} onClick={()=>void exportReport()}>导出 Excel</button></div></header>
 {error&&<div className="notice error" role="alert">{error}</div>}{message&&<div className="notice success" role="status">{message}</div>}
 {!data||!report?<section className="panel">{error?'请刷新后重试。':'正在读取月度任务与经营数据…'}</section>:<>
 {data.scopeNotice&&<small>{data.scopeNotice}</small>}
 <div className="st-tabs" role="tablist" aria-label="月度管理"><button role="tab" aria-selected={tab==='board'} className={tab==='board'?'active':''} onClick={()=>{if(guard()){setEdit(null);setShopFocus('');setLaunch(undefined);setTab('board');}}}>销售贡献看板</button><button role="tab" aria-selected={tab==='tasks'} className={tab==='tasks'?'active':''} onClick={()=>{if(tab!=='tasks')openTasks();}}>{data.canManage?'月度任务分配':data.actor.role==='运营'?'我的任务明细':'任务明细'}<span>{t.assigned}/{t.scopeCount}</span></button><span>统计至各站点当地昨日</span></div>
 {split&&!(personal&&tab==='board')&&<div className="st-section-head st-mode">
  <div className="st-switch" role="group" aria-label="目标范围">
   <button aria-pressed={!team} className={!team?'active':''} onClick={()=>switchScope(false)}>店铺与个人</button>
   <button aria-pressed={team} className={team?'active':''} onClick={()=>switchScope(true)}>站点团队</button>
  </div>
  {data.canManage&&!edit&&(tab==='board'||(!handover&&!shopFocus))&&<ShopTargetAllocation data={data} launch={launch} filters={tab==='tasks'?{owner,site,channel,pending:!team&&pending}:{owner:'',site:'',channel:'',pending:false}} onSaved={async count=>{setMessage('已保存 '+count+' 家店铺的月度目标。');await load();}}/>}
 </div>}
 {!(personal&&tab==='board')&&<ShopDifferences rows={data.shopDifferences||[]} delta={delta}/>}
 {personal&&tab==='board'&&<OnlineSalesCompass data={data} month={month} details={()=>{setTeams(false);openTasks();}} navigate={onNavigate}/>}
 {!(personal&&tab==='board')&&<>
 <div className="st-kpis">
  <article className="st-kpi featured"><span>{t.revenueComplete?'实际':'已知'}销售额 · CNY</span><KpiValue value={t.revenueCny} prefix="¥"/>
   <small>计入完成率 {t.targetRevenue>0?money(t.targetActual):'—'}</small>
   <div>月目标 {t.assigned?money(t.targetRevenue):'待下达'}<b>完成 {pct(t.achievement)}</b></div><Bar value={t.achievement}/>
  </article>
  <article className="st-kpi"><span>销量 · 件</span><KpiValue value={t.qty}/>
   <small>计入完成率 {t.targetQty>0?units(t.targetActualQty):'—'}</small>
   <div>月目标 {t.assigned?units(t.targetQty):'待下达'}<b>完成 {pct(t.quantityAchievement)}</b></div><Bar value={t.quantityAchievement} tone="teal"/>
  </article>
  {shopMode?<article className="st-kpi"><span>销售目标差额 · CNY</span>
   {t.targetRevenue>0?<KpiValue value={t.revenueGap} prefix="¥"/>:<strong>未设目标</strong>}
   <small>{t.reviewDays?'存在待复核日报':t.untargetedRevenue!=null?'未设销售目标的业绩 '+money(t.untargetedRevenue):'仅计算设有销售目标的部分'}</small>
   <div>负责人已落实 {t.ownerAssigned}/{t.scopeCount}<b>{t.quantityGap!=null?'销量还差 '+units(t.quantityGap):''}</b></div>
  </article>:<article className="st-kpi"><span>当前占用库存 · 件</span><KpiValue value={t.held}/><small>可售 {n(t.available)} · 已预留 {n(t.reserved)}</small><div>待上架 {n(t.pending)}<b>隔离 {n(t.quarantine)}</b></div></article>}
  {shopMode?<article className="st-kpi"><span>已下达广告预算 · CNY</span>
   {t.assigned?<KpiValue value={t.budgetCny} prefix="¥"/>:<strong>待下达</strong>}
   <small>已设目标 {t.assigned}/{t.scopeCount} 家店铺</small>
   <div>预算按店下达，实际费用见店铺核算</div>
  </article>:<article className="st-kpi"><span>实际广告消耗 · CNY</span><KpiValue value={t.adCostCny} prefix="¥"/>
   <small>{t.costComplete?'费用数据已完整':'费用待核实'}</small>
   <div>预算 {t.assigned?money(t.budgetCny):'待下达'}<b>{pct(t.budgetUse)}</b></div><Bar value={t.budgetUse} tone={t.budgetUse>1?'red':'teal'}/>
  </article>}
 </div>
 <div className="st-summary-note">
  <span>日报 <b>{t.completeDays}/{t.expectedDays}</b>{!shopMode&&<> · 费用 <b>{t.adDays}/{t.expectedDays}</b></>}</span>
  <span>{data.fx.status==='unavailable'?'外币暂未折算':(data.fx.effectiveAt?.slice(0,10)||'')+(data.fx.status==='stale'?' 缓存汇率':' 参考汇率')}</span>
  {t.inventoryAnomalies>0&&<span className="st-warning">{t.inventoryAnomalies} 条库存异常待核对</span>}
  {t.reviewDays>0&&<span className="st-warning">{t.reviewDays} 批日报待复核{shopMode?' · 同日同站同平台计一批':''}</span>}
  {shopMode&&t.pendingHandover>0&&<span className="st-warning">{t.pendingHandover} 家店铺目标待交接，相关完成率暂停计算
   {data.canManage&&tab==='board'&&<button className="pc-order-link" onClick={()=>{openTasks();setHandover(true);}}>核对交接 →</button>}</span>}
  {tab==='board'&&data.canManage&&report.rows.some((r:R)=>!r.readOnly&&!r.target&&!r.assignmentConflict)&&<button className="pc-order-link" onClick={()=>{openTasks();setPending(true);}}>查看待下达目标 →</button>}
 </div>
 </>}
 {tab==='board'?(personal?null:<>
 { !shopMode&&<>
 <section className="st-groups" aria-label="平台小组表现">{data.groups.map((g:R,i:number)=><article key={g.name} className={`st-group ${i?'shopee':'tiktok'}`}><div className="st-section-head"><h3>{g.name} 小组</h3><span>{g.assigned}/{g.scopeCount} 项任务</span></div><div className="st-group-main"><strong>{money(g.revenueCny)}</strong><span>销售贡献 {pct(g.revenueShare)}</span></div><ProgressRing actual={g.achievement==null?null:g.targetActual} target={g.targetRevenue??null} label="已分配任务完成" empty={g.targetRevenue>0?'待复核':'未设目标'} note={!g.assigned?'目标待下达':g.revenueComplete?`目标 ¥${n(g.targetRevenue)}`:`已知业绩 ${money(g.targetActual)} · 数据待齐`} color={i?chartColors[3]:chartColors[0]}/><div className="st-group-metrics"><div><small>已分配目标 / 完成</small><b>{g.assigned?money(g.targetRevenue):'待下达'} / {pct(g.achievement)}</b><small>对应业绩 {money(g.targetActual)}</small></div><div><small>已分配消耗 / 预算</small><b>{money(g.targetSpend)} / {g.assigned?money(g.budgetCny):'待下达'}</b><small>含未分配总消耗 {money(g.adCostCny)}</small></div><div><small>库存占用 / 占比</small><b>{units(g.held)} / {pct(g.inventoryShare)}</b></div><div><small>整体 ROAS</small><b>{roasText(g)}</b></div></div><Quality row={g}/></article>)}</section>
 <section className="panel st-sites"><div className="st-section-head"><div><h3>站点贡献与库存占比</h3><p>比较销售贡献与当前库存占用，识别需要跟进的站点</p></div><div className="st-legend"><span>● 销售额贡献</span><span>● 库存数量占比</span></div></div><div className="st-site-grid">{data.sites.map((s:R)=><article key={s.name}><h4>{s.name}</h4><strong>{money(s.revenueCny)}</strong><div className="st-bar-label"><span>销售贡献</span><b>{pct(s.revenueShare)}</b></div><Bar value={s.revenueShare}/><div className="st-bar-label"><span>库存占比</span><b>{pct(s.inventoryShare)}</b></div><Bar value={s.inventoryShare} tone="teal"/><small>库存 {units(s.held)} · {pct(s.achievement)} 目标完成</small></article>)}</div></section>
 </>}
 {dim==='stores'?<ShopTargetBoard key={month} month={month} stores={report.stores} switcher={switcher}
  canManage={data.canManage} costLink={costLink} open={(id,key)=>openTasks('',id,key)}/>:<>
 <section className="dv-panel st-visual-board">
  <header className="dv-panel-head"><div><h3>目标与实际</h3><p>有销售目标时对比对应业绩，未设目标时展示全部已知销售额</p></div>
   <div className="dv-toggle" role="group" aria-label="目标比较维度">{dims.map(([key,label])=><button key={key} aria-pressed={dim===key} onClick={()=>setDimension(key)}>{label}</button>)}</div>
  </header>
  <ComparisonBars showTargets label="销售目标与业绩对比" unit="CNY" items={groups.map(r=>({
   key:r.id||r.name,label:r.name,value:r.targetRevenue>0?r.achievement==null?null:r.targetActual:r.revenueCny,
   target:r.targetRevenue>0?r.targetRevenue:null,color:chartColors[0],
   note:r.pendingHandover?'目标交接待核对':r.reviewDays?'日报待复核':!r.assigned?'目标待下达':!r.revenueComplete?'数据待齐':r.ownerAssigned+'/'+r.scopeCount+' 项已落实',
   onSelect:shopMode&&dim==='people'?()=>openTasks(r.id):undefined
  }))}/>
 </section>
 <section className="panel st-contribution">
  <div className="st-section-head">
   <div><h3>贡献明细</h3><p>贡献占比按全部已知销售额计算，完成率仅比较设有正目标的部分。{split&&!team&&'店铺交接保留发货日归属，未归属销售单列待核。'}</p></div>
   {switcher}
  </div>
  <div className="st-table-wrap"><table>
   <thead><tr><th>{dim==='people'?'负责人':dim==='sites'?'站点':'平台'} / 范围</th><th>实际销售 / 目标 CNY</th><th>完成率 / 差额</th><th>销量 / 目标</th><th>{shopMode?'广告预算 CNY':'广告预算 / 消耗 CNY'}</th><th>销售贡献</th><th>库存数量 / 占比</th><th>数据质量</th></tr></thead>
   <tbody>{groups.map(r=><tr key={r.id||r.name}>
    <td><b>{r.name}</b>
     {r.scopeLabels?.length>0&&<details className="st-scopes">
      <summary>{r.ownerAssigned}/{r.scopeCount} 项已落实{r.pendingHandover>0&&' · 交接待核对'}</summary>
      {r.scopeLabels.map((label:string,i:number)=><small key={i}>{label}</small>)}
     </details>}
     {shopMode&&dim==='people'&&<button className="pc-order-link" onClick={()=>openTasks(r.id)}>{data.canManage?'管理店铺目标':'店铺明细'} →</button>}
    </td>
    <td><b>{money(r.revenueCny)}</b><small>目标 {r.assigned?money(r.targetRevenue):'待下达'}</small>
     {r.targetRevenue>0&&r.untargetedRevenue!=null&&<small>计入完成率 {money(r.targetActual)}</small>}
    </td>
    <td>{pct(r.achievement)}{r.achievement!=null&&<Bar value={r.achievement}/>}
     {r.revenueGap!=null&&<small>{r.revenueGap>0?'还差 '+money(r.revenueGap):'已达标'}</small>}
    </td>
    <td>{units(r.qty)}<small>目标 {r.assigned?units(r.targetQty):'待下达'}</small>
     {r.targetQty>0&&<small>完成 {pct(r.quantityAchievement)}</small>}
    </td>
    <td>{r.assigned?money(r.budgetCny):'待下达'}{!shopMode&&<small>消耗 {money(r.adCostCny)}</small>}
     {r.budgetUse!=null&&<small className={r.overBudget>0?'st-warning':''}>{r.overBudget>0?'超预算 '+money(r.overBudget):'预算使用 '+pct(r.budgetUse)}</small>}
    </td>
    <td><b>{pct(r.revenueShare)}</b><small>销量 {pct(r.quantityShare)}</small></td>
    <td>{r.sharedInventory?'渠道共享':<><b>{units(r.held)}</b><small>{pct(r.inventoryShare)} · 可售 {n(r.available)}</small></>}</td>
    <td><Quality row={r}/>{r.reviewDays>0&&<small className="st-warning">{r.reviewDays} 批日报待复核</small>}</td>
   </tr>)}</tbody>
  </table></div>
 </section>
 </>}
 </>):<><div ref={panel} style={{scrollMarginTop:100}}>{edit&&<TargetEditor key={edit.key+'|'+month+'|'+edit.target?.version} row={edit} users={data.users} month={month} onClose={()=>setEdit(null)} onSaved={async()=>{setEdit(null);setMessage('任务已保存，调整历史已记录。');await load();}}/>}</div>
 <section className="panel st-task-panel">
  <div className="st-section-head">
   <div><h3>{month} {shopMode?'店铺目标':'站点团队目标'}</h3>
    <p>{shopMode?'按店铺下达销售额、销量与广告预算，个人目标自动汇总。':'可将团队目标的剩余额度拆给未下达店铺。'} 金额单位为人民币</p>
   </div>
   {shopFocus?<div className="st-focus"><span>{filterRows[0]?.shopName} · 千易 {shopFocus}</span><button className="btn" onClick={()=>openTasks()}>全部店铺</button>
    <button className="btn" onClick={()=>{if(guard()){setShopFocus('');setTab('board');setEdit(null);setDimension('stores');}}}>返回店铺贡献</button>
   </div>:<div className="st-filter">
    {shopMode&&(owner||report.people.length>1)&&<label>负责人<select value={owner} onChange={e=>setOwner(e.target.value)}>
     <option value="">全部负责人</option>{report.people.map((r:R)=><option key={r.id} value={r.id}>{r.name}</option>)}
    </select></label>}
    <label>站点<select value={site} onChange={e=>setSite(e.target.value)}><option value="">全部站点</option>{report.sites.map((s:R)=><option key={s.name}>{s.name}</option>)}</select></label>
    <label>平台<select value={channel} onChange={e=>setChannel(e.target.value)}><option value="">全部平台</option>{report.groups.map((g:R)=><option key={g.name}>{g.name}</option>)}</select></label>
    {data.canManage&&<button className="btn" aria-pressed={pending} onClick={()=>{setHandover(false);setPending(!pending);}}>只看待下达</button>}
    {shopMode&&data.canManage&&(t.pendingHandover>0||handover)&&<button className="btn" aria-pressed={handover} onClick={()=>{setPending(false);setHandover(!handover);}}>只看待交接</button>}
   </div>}
  </div>
  {!filterRows.length&&<p className="st-help">当前筛选下没有任务。{(owner||site||channel||pending||handover)&&<button className="pc-order-link" onClick={()=>openTasks()}>清除筛选</button>}</p>}
  <div className="st-task-grid">{filterRows.map(r=><article key={r.key} className="st-task">
   <div className="st-section-head"><h4>{r.shopName||'团队'} · {r.site} <span>{r.channel}</span></h4><span className={r.target?'st-tag':'st-tag pending'}>{status(r)}</span></div>
   <div className="st-owner">主责运营 <b>{r.ownerName}</b>
    {r.issue?<span className="st-warning">{r.issue}</span>:r.target&&!r.ownerValid&&!r.historical&&<span className="st-warning">账号岗位已变化，请管理员重新核对</span>}
   </div>
   <div className="st-task-numbers">
    <div><small>销售额目标 CNY</small><b>{r.target?money(r.target.revenue_cny):'未下达'}</b><span>实际 {money(r.revenueCny)}</span></div>
    <div><small>销量目标</small><b>{r.target?units(r.target.quantity):'未下达'}</b><span>实际 {units(r.qty)}</span></div>
    <div><small>广告预算 CNY</small><b>{r.target?money(r.target.budget_cny):'未下达'}</b>{!shopMode&&<span>消耗 {money(r.adCostCny)}</span>}</div>
   </div>
   {r.shopAllocation&&<TeamAllocation row={r}/>}
   {team&&r.target&&data.canManage&&data.shopRows.some((s:R)=>s.site===r.site&&s.channel===r.channel&&!s.readOnly&&!s.target&&!s.assignmentConflict&&s.ownerId)&&
    <button className="btn" type="button" onClick={()=>{if(guard()){setEdit(null);setLaunch({site:r.site,channel:r.channel,nonce:Date.now()});}}}>拆分到店铺</button>}
   {r.shopId&&costLink(r.shopId)&&<a className="pc-order-link" href={costLink(r.shopId)} target="_blank" rel="noopener noreferrer">查看本店经营核算 ↗</a>}
   <div className="st-task-progress"><span>销售完成 {pct(r.achievement)}</span><span>销量完成 {pct(r.quantityAchievement)}</span>{!shopMode&&<span>预算使用 {pct(r.budgetUse)}</span>}</div>
   <Bar value={r.achievement}/><Quality row={r}/>
   {r.reviews?.map((d:R)=><p className="st-warning" key={d.date}>{d.date} · 上次核定 {units(d.previousQty)} · 待复核 {units(d.pendingQty)}</p>)}
   {r.overBudget>0&&<p className="st-warning">已知消耗超出预算 {money(r.overBudget)}</p>}
   {data.canManage&&!r.readOnly&&<button className="btn primary" onClick={()=>select(r)}>{r.previousTarget?'核对并转交目标':r.target?'调整任务':'分配任务'}</button>}
   <Detail row={r} month={month}/>
  </article>)}</div>
 </section></>}
 <details className="st-method"><summary>统计口径、汇率与数据完整性</summary><p>销售统计：{month} 月初至各站点当地昨日（马来西亚／菲律宾 UTC+8，其余 UTC+7）。包含有效的 TikTok、Shopee 日报；撤销批次和印尼线下订单不计入。今天未完结的数据在次日进入统计。缺少日报不是零销售。</p><p>金额统一按最新可用参考汇率折算 CNY，历史月份也使用该参考汇率。汇率日期：{data.fx.effectiveAt?new Date(data.fx.effectiveAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'暂不可用'}；状态：{data.fx.status==='fresh'?'有效':data.fx.status==='stale'?'缓存，结果仅供参考':'外币暂不折算'}。<a href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">汇率来源 ExchangeRate-API</a>。不是财务结算金额。</p><p>广告实际消耗取每日已登记费用，同日、同站、同平台优先取店铺总额，覆盖 SKU 费用；销售与广告币种可以不同，各币种费用分别折算后只计一次。整体 ROAS＝同范围销售额÷实际广告费，包含自然销售，不是广告归因销售额或利润。缺费用、漏报或疑似重复时暂不计算。</p><p>贡献占比按当前可见范围的已知销售额计算，数据不齐时为暂定占比。个人业绩按店铺归属统计，未设目标的销售照常计入贡献。销售额、销量各按正目标及对应业绩算完成率，团队与店铺分别核算。预算不会自动调整广告账户。</p><p>库存为 {new Date(data.inventoryAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} 的当前快照，不是所选月月末库存。占用数量＝非负账面库存＋待上架＋隔离，预留包含在账面内，不重复相加；可售＝账面扣预留后取非负。负库存、超额预留另标异常。占比反映件数，不代表库存资金占比。</p></details>
 </>}
 </div>;
}
