'use client';
import {useRef,useState} from 'react';
import './qianyi-stock.css';

type Movement={id:string;channel:string;type:string;qty:number;reference:string;shipmentNo?:string;warehouse?:string;bill?:string;at:string};
type Pool={
 site:string;sku:string;status:string;issue:string;missing?:boolean;history?:{at:string;total:number}|null;
 total:number;available:number;allocated:number;unavailable:number;quotaQty?:number[];pendingQty?:number[];
 pending:Movement[];raced?:boolean;quotaBlocked?:boolean;local:{channel:string;reserved:number}[];
};
type Outbound={shipmentKey:string;shipmentNo:string;date:string;kind:string;warehouse:string;bill:string;reason:string;status:string;site:string;skus:string[]};
type Model={
 source:string;logRead?:{fetched_at:string;from_date:string}|null;inventoryError?:string;logError?:string;logCode?:string;error?:string;
 plan?:{pools:Pool[];outbound:Outbound[];fetchedAt:string;token:string;stale:boolean;unmatched:{sourceSku:string;warehouse:string;total:number}[];excludedSkus:string[]};
};
type Selection={pool:Pool;movement:Movement;token:string};
type Props={data:Model;initialSku:string;initialSite:string;busy:boolean;configured:boolean;act:(p:Record<string,unknown>)=>Promise<boolean>};
const stamp=(value:string)=>new Date(value).toLocaleString('zh-CN',{hour12:false});
const fmt=(n:number)=>n.toLocaleString('zh-CN');
const hasQuotaIssue=(r:Pool)=>!r.missing&&/份额不足|调拨|已锁/.test(r.issue);
const filters=[
 {name:'待跟进',test:(r:Pool)=>r.status==='review'},
 {name:'本次未返回',test:(r:Pool)=>r.missing},
 {name:'单据待关联',test:(r:Pool)=>!r.missing&&(r.pending.length>0||r.raced)},
 {name:'份额不足',test:hasQuotaIssue},
 {name:'全部',test:()=>true},
];
const unmatched=(d:Outbound)=>!['matched','confirmed'].includes(d.status);
function statusText(data:Model){
 if(data.logError){
  if(/^(?:HTTP_40[13]|DENIED|NO_PERMISSION|UNAUTHORIZED|FORBIDDEN|ACCESS_DENIED)$/i.test(data.logCode||''))return '库存流水查询被拒绝，请管理员核对千易「库存流水列表」只读权限和授权范围。';
  if(/^(?:NETWORK|HTTP_408|HTTP_429|HTTP_5\d\d)$/.test(data.logCode||''))return '库存流水暂时不可用，请稍后重试。';
  return '流水读取未完成 · '+data.logError;
 }
 return '';
}
function StockConfirmation({selection,busy,act,dismiss}:{selection:Selection;busy:boolean;act:Props['act'];dismiss:()=>void}){
 const [evidence,setEvidence]=useState('');
 const {pool,movement:m,token}=selection;
 const group=pool.pending.filter(p=>p.id===m.id||m.shipmentNo&&p.reference===m.reference&&p.shipmentNo===m.shipmentNo);
 return <form className="qy-config qys-confirm" onSubmit={e=>{
  e.preventDefault();
  if(evidence.trim().length<5)return;
  void act({action:'confirmStock',site:pool.site,sku:pool.sku,movementId:m.id,token,evidence}).then(ok=>{if(ok)dismiss();});
 }}>
  <strong>{pool.site} · {pool.sku} · {m.shipmentNo||m.reference}</strong>
  <p>{m.warehouse} {m.bill} · {group.map(item=>item.channel+' '+item.qty+' 件').join(' / ')}</p>
  <label>千易单号及核对说明<input required minLength={5} maxLength={1000} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
  <p>确认后释放本单该 SKU 在各渠道的待关联占用，实物数量不变。</p>
  <div className="qy-actions"><button className="btn primary" disabled={busy||evidence.trim().length<5}>确认已计入千易</button><button type="button" className="btn" onClick={dismiss} disabled={busy}>取消</button></div>
 </form>;
}

export default function QianyiStock({data,busy,configured,initialSite,initialSku,act}:Props){
 const [target,setTarget]=useState(initialSite&&initialSku?{site:initialSite,sku:initialSku}:null);
 const [search,setSearch]=useState(''),[filter,setFilter]=useState(target?filters.length-1:0);
 const [limit,setLimit]=useState(30),[documentLimit,setDocumentLimit]=useState(30);
 const [selected,setSelected]=useState<Selection|null>(null),[openOnly,setOpenOnly]=useState(true);
 const table=useRef<HTMLDivElement>(null);
 if(data.source!=='qianyi')return null;
 const plan=data.plan,pools=plan?.pools||[],outbound=plan?.outbound||[],term=search.trim().toLocaleLowerCase();
 const documents=outbound.filter(d=>!openOnly||unmatched(d)).filter(d=>target?d.site===target.site&&d.skus.includes(target.sku):
  [d.site,d.warehouse,d.shipmentNo,d.bill,...d.skus].some(x=>x.toLocaleLowerCase().includes(term)));
 const scope=pools.filter(r=>target?r.site===target.site&&r.sku===target.sku:
  [r.site+' '+r.sku,...r.pending.map(m=>[m.shipmentNo,m.bill,m.reference].join(' '))].some(x=>x.toLocaleLowerCase().includes(term)));
 const rows=scope.filter(filters[filter].test),warning=statusText(data);
 const historyOnly=plan?.stale||!!data.inventoryError;
 function reset(){setLimit(30);setDocumentLimit(30);}
 function showPool(d:Outbound,sku:string){
  reset();setTarget({site:d.site,sku});setSearch('');setFilter(filters.length-1);
  table.current?.scrollIntoView({block:'center'});
 }
 return <details className="qy-matching qys" open>
  <summary>千易实物库存 · 渠道份额</summary>
  <div className="qys-heading">
   <div>{plan&&<><strong>{historyOnly?'上次快照':'实物已返回'} · {fmt(pools.filter(r=>!r.missing).length)} 组</strong>
    <small>{stamp(plan.fetchedAt)}{plan.excludedSkus.length?' · 已排除 '+plan.excludedSkus.length+' 个指定编码':''}</small></>}</div>
   <button type="button" className="btn" disabled={busy||!configured||!!selected} onClick={()=>void act({action:'syncStock'})}>刷新库存与出库</button>
  </div>
  {data.inventoryError&&<p role="alert" className="qy-error">库存更新未完成 · {data.inventoryError}</p>}
  {data.error&&data.error!==data.inventoryError&&<p role="alert" className="qy-error">{data.error}</p>}
  {plan?.stale&&<p className="qys-warn">库存快照已超过 1 小时，请刷新后核对。</p>}
  {warning&&<p className="qys-warn" role="status">{warning} 待关联占用保留，实物独立同步。{data.logCode&&<small>QUERY_INVENTORY_LOG_LIST · {data.logCode}</small>}</p>}
  {plan&&<>
   <div className="qys-toolbar" data-entity-id={target?.sku} tabIndex={-1} ref={table}>
    <div role="group" aria-label="库存筛选">{filters.map(({name,test},i)=><button key={name} type="button" aria-pressed={filter===i} onClick={()=>{reset();setFilter(i);}}>{name} <b>{scope.filter(test).length}</b></button>)}</div>
    {target?<button type="button" className="btn" onClick={()=>{reset();setTarget(null);setFilter(0);}}>{target.site} · {target.sku} × 清除</button>
     :<input aria-label="搜索库存与出库" type="search" value={search} onChange={e=>{setSearch(e.target.value);reset();}} placeholder="国家、SKU、发货单或千易单号"/>}
   </div>
   {selected&&(plan.token!==selected.token||historyOnly?<p role="status" className="qys-warn">库存或来源已更新，请重选单据。 <button type="button" className="btn" onClick={()=>setSelected(null)}>关闭</button></p>:
    <StockConfirmation key={selected.movement.id} act={act} busy={busy} selection={selected} dismiss={()=>setSelected(null)}/>)}
   <div className="qy-table"><table><thead><tr><th>国家 / SKU</th><th>千易在库 / 可用</th><th>占用 / 不可用</th><th>TK / Shopee 份额</th><th>状态与处理</th></tr></thead>
    <tbody>{rows.slice(0,limit).map(r=><tr key={JSON.stringify([r.site,r.sku])}>
     <td><strong>{r.sku}</strong><div>{r.site}</div></td>
     <td>{r.missing?<><strong>本次未返回</strong>{r.history&&<small>历史在库 {fmt(r.history.total)} 件 · {stamp(r.history.at)}</small>}</>:<>{fmt(r.total)} / {fmt(r.available)}{historyOnly&&<small>历史快照</small>}</>}</td>
     <td>{r.missing?'—':fmt(r.allocated)+' / '+fmt(r.unavailable)}</td>
     <td>{r.missing||r.quotaBlocked||!r.quotaQty?'—':<>
      {r.quotaQty.map(fmt).join(' / ')}
      {r.pendingQty?.some(Boolean)&&<small>已扣待关联占用 {r.pendingQty.map(fmt).join(' / ')}</small>}
      {hasQuotaIssue(r)&&<small>已锁 {r.local.map(b=>fmt(b.reserved)).join(' / ')}</small>}
     </>}</td>
     <td>{r.missing?'等待千易重新返回，期间不可用':r.issue||(historyOnly?'待刷新':'已同步')}
      {r.pending.length>0&&<details><summary>{r.pending.length} 条本地出入库</summary>{r.pending.map(m=><p key={m.id}>{m.channel} · {m.type} · {m.qty} 件 · {m.shipmentNo||m.reference} · {m.warehouse} {m.bill} · {stamp(m.at)} <button className="btn" disabled={busy||historyOnly||r.raced||r.quotaBlocked||!!selected} onClick={()=>{setSelected({pool:r,movement:m,token:plan.token});table.current?.scrollIntoView({block:'center'});}}>核对本单</button></p>)}</details>}
     </td>
    </tr>)}
    {!rows.length&&<tr><td colSpan={5}>{target||term?'没有匹配的库存记录':'当前筛选没有待处理记录'}</td></tr>}</tbody>
   </table></div>
   {rows.length>limit&&<button className="btn" onClick={()=>setLimit(n=>n+30)}>继续显示 · 剩余 {rows.length-limit} 组</button>}
   <details>
    <summary>寄样与线下出库 · 待关联 {outbound.filter(unmatched).length} · 自动匹配 {outbound.filter(d=>d.status==='matched').length} · 人工核对 {outbound.filter(d=>d.status==='confirmed').length}</summary>
    <div className="qys-heading"><small>{data.logRead?'流水最近读取于 '+stamp(data.logRead.fetched_at):'暂未成功读取出入库流水'}</small>
     <label><input type="checkbox" checked={openOnly} onChange={e=>{setOpenOnly(e.target.checked);setDocumentLimit(30);}}/> 只看待关联</label></div>
    <div className="qy-table"><table><thead><tr><th>发货单</th><th>千易单号 / 仓库</th><th>核对状态</th><th>定位库存</th></tr></thead>
     <tbody>{documents.slice(0,documentLimit).map(d=><tr key={d.shipmentKey}>
      <td>{d.shipmentNo}<div>{d.kind==='sample'?'BD 寄样':'印尼批发'} · {d.date}</div></td>
      <td>{d.bill}<div>{d.warehouse}</div></td>
      <td>{d.status==='unmatched'&&data.logError?'等待流水恢复后自动匹配':d.reason}
       {d.status==='unmatched'&&data.logRead&&d.date<data.logRead.from_date&&<small>发货日早于最近的流水查询起点 {data.logRead.from_date}</small>}</td>
      <td>{d.skus.map(sku=><button key={sku} type="button" className="qys-link" onClick={()=>showPool(d,sku)}>{sku}</button>)}</td>
     </tr>)}{!documents.length&&<tr><td colSpan={4}>当前筛选没有出库单</td></tr>}</tbody>
    </table></div>
    {documents.length>documentLimit&&<button className="btn" onClick={()=>setDocumentLimit(v=>v+30)}>查看更多发货单</button>}
   </details>
   {plan.unmatched.length>0&&<details><summary>有货但尚未匹配的编码 · {plan.unmatched.length} 组</summary>{plan.unmatched.map(r=><p key={r.warehouse+r.sourceSku}>{r.warehouse} · {r.sourceSku} · {fmt(r.total)} 件</p>)}</details>}
  </>}
 </details>;
}
