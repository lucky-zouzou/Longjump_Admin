'use client';
import {Fragment,useRef,useState} from 'react';
import {warehouseKey} from '../lib/qianyi-warehouse-map.mjs';
import './qianyi-stock.css';

type Movement={id:string;channel:string;type:string;qty:number;reference:string;shipmentNo?:string;warehouse?:string;bill?:string;at:string};
type Pool={
 site:string;sku:string;status:string;issue:string;missing?:boolean;history?:{at:string;total:number}|null;
 total:number;available:number;allocated:number;unavailable:number;quotaQty?:number[];pendingQty?:number[];
 pending:Movement[];raced?:boolean;quotaBlocked?:boolean;local:{channel:string;reserved:number}[];
};
type Directory={
 enabled:boolean;token:string;warehouses:{id:string;name:string}[];
 aliases:{alias:string;warehouseId:string;warehouse:string;stale?:boolean}[];
};
type Outbound={
 shipmentKey:string;shipmentNo:string;date:string;kind:string;warehouse:string;bill:string;reason:string;status:string;site:string;skus:string[];
 localWarehouse:string;warehouseId:string;erpBillNumber:string;logDate:string;localHash:string;canLink:boolean;
};
type Model={
 directory?:Directory;source:string;logRead?:{fetched_at:string;from_date:string}|null;inventoryError?:string;historyError?:string;logError?:string;logCode?:string;error?:string;
 plan?:{pools:Pool[];outbound:Outbound[];fetchedAt:string;token:string;stale:boolean;unmatched:{sourceSku:string;warehouse:string;total:number}[];excludedSkus:string[]};
};
type Selection={pool:Pool;movement:Movement;token:string};
type Props={data:Model;error?:string;initialSku:string;initialSite:string;busy:boolean;configured:boolean;act:(p:Record<string,unknown>)=>Promise<boolean>};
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
function outboundReason(doc:Outbound,data:Model){
 if(doc.status!=='unmatched'||!doc.warehouseId)return doc.reason;
 if(data.logError)return '等待流水恢复后自动匹配';
 if(data.historyError&&data.logRead&&(doc.logDate||doc.date)<data.logRead.from_date)return '历史流水待复查';
 return doc.reason;
}
function statusText(data:Model){
 if(data.logError){
  if(/^(?:HTTP_40[13]|SERVICE_TYPE_NOT_ALLOW|DENIED|NO_PERMISSION|UNAUTHORIZED|FORBIDDEN|ACCESS_DENIED)$/i.test(data.logCode||''))return '库存流水查询被拒绝，请管理员核对千易「库存流水列表」只读权限和授权范围。';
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

type EditorProps=Pick<Props,'act'|'busy'|'error'>&{directory:Directory};
function WarehouseSelect({directory,value,change}:{directory:Directory;value:string;change:(id:string)=>void}){
 return <label>千易仓库<select required value={value} onChange={e=>change(e.target.value)}>
  <option value="">{directory.warehouses.length?'选择印尼仓库':'暂无已核定的印尼仓库'}</option>
  {directory.warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
 </select></label>;
}
function WarehouseMapping({directory,outbound,busy,error,act}:EditorProps&{outbound:Outbound[]}){
 const [alias,setAlias]=useState(''),[warehouseId,setId]=useState(''),[remove,setRemove]=useState('');
 const [failed,setFailed]=useState(false),[message,setMessage]=useState('');
 const aliases=new Set(directory.aliases.map(a=>warehouseKey(a.alias)));
 const unknown=new Map<string,{value:string;n:number}>();
 for(const doc of outbound){
  const key=warehouseKey(doc.localWarehouse);
  if(!unmatched(doc)||!key||doc.warehouseId||aliases.has(key))continue;
  const entry=unknown.get(key);
  if(entry)entry.n++;else unknown.set(key,{value:doc.localWarehouse,n:1});
 }
 const name=alias.trim(),key=warehouseKey(name),duplicate=aliases.has(key)||directory.warehouses.some(w=>warehouseKey(w.name)===key);
 const canSave=!busy&&!!name&&!duplicate&&directory.warehouses.some(w=>w.id===warehouseId);
 async function save(value:string,id:string){
  setFailed(false);setMessage('');
  if(!await act({action:'mapWarehouse',alias:value,warehouseId:id,token:directory.token})){setFailed(true);return;}
  setAlias('');setId('');setRemove('');
  setMessage('已'+(id?'确认':'撤销')+'「'+value+'」的映射，下次同步时生效。');
 }
 return <details className="qys-mapping">
  <summary>仓库名称映射 · {unknown.size} 个待确认 · {directory.aliases.filter(a=>!a.stale).length} 个已确认{directory.aliases.some(a=>a.stale)&&' · 有失效映射'}</summary>
  {unknown.size>0&&<div className="qys-names">待确认
   {[...unknown.values()].map(({value,n})=><button className="qys-link" type="button" key={value} disabled={busy} onClick={()=>{setAlias(value);setId('');setRemove('');}}>{value} · {n} 单</button>)}
  </div>}
  <form className="qys-fields" onSubmit={e=>{e.preventDefault();if(canSave)void save(name,warehouseId);}}>
   <label>本地仓库名称<input value={alias} required maxLength={160} placeholder={unknown.size?'选择上方名称或输入别名':'输入本地仓库别名'} onChange={e=>{setAlias(e.target.value);setId('');setRemove('');}}/></label>
   <WarehouseSelect directory={directory} value={warehouseId} change={setId}/>
   <button className="btn" disabled={!canSave}>确认映射</button>
  </form>
  {duplicate&&<small role="status">此名称已匹配仓库。</small>}
  {directory.aliases.map(a=><div key={a.alias} className="qys-pair">
   <span>{a.alias} → {a.warehouse}{a.stale&&<strong> · 映射已失效</strong>}</span>
   {remove===a.alias?<><button className="qys-link" type="button" disabled={busy} onClick={()=>void save(a.alias,'')}>确认撤销</button>
    <button className="qys-link" type="button" disabled={busy} onClick={()=>setRemove('')}>取消</button></>:
    <button className="qys-link" type="button" aria-label={'撤销映射 '+a.alias} disabled={busy} onClick={()=>setRemove(a.alias)}>撤销</button>}
  </div>)}
  {failed&&<p className="qy-error" role="alert">{error||'仓库映射未保存，请重试。'}</p>}
  {message&&<p role="status">{message}</p>}
 </details>;
}

function OutboundLink({doc,directory,busy,error,act,close}:EditorProps&{doc:Outbound;close:(saved:boolean)=>void}){
 const [warehouseId,setId]=useState(doc.warehouseId||''),[bill,setBill]=useState(doc.erpBillNumber||'');
 const [logDate,setDate]=useState(doc.logDate||''),[failed,setFailed]=useState(false);
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jakarta'}).format(new Date());
 const canSave=!busy&&doc.canLink&&!!bill.trim()&&directory.warehouses.some(w=>w.id===warehouseId)&&(!logDate||logDate>=doc.date&&logDate<=today);
 return <form className="qys-link-form" onSubmit={e=>{
  e.preventDefault();
  if(!canSave)return;
  setFailed(false);
  void act({action:'linkOutbound',shipmentKey:doc.shipmentKey,localHash:doc.localHash,warehouseId,bill:bill.trim(),logDate,token:directory.token})
   .then(ok=>{if(ok)close(true);else setFailed(true);});
 }}>
  <div className="qys-fields">
   <WarehouseSelect directory={directory} value={warehouseId} change={setId}/>
   <label>千易出库单号<input required value={bill} maxLength={160} placeholder="粘贴千易原单号" onChange={e=>setBill(e.target.value)}/></label>
   <label>流水日期（选填）<input type="date" min={doc.date} max={today} value={logDate} onChange={e=>setDate(e.target.value)}/></label>
   <button className="btn primary" disabled={!canSave}>保存并回查</button>
   <button className="btn" type="button" disabled={busy} onClick={()=>close(false)}>取消</button>
  </div>
  <small>保留原发货记录，整单核对通过后自动关联。</small>
  {failed&&<p role="alert" className="qy-error">{error||'未能保存，原单未变更。'}</p>}
 </form>;
}

export default function QianyiStock({data,busy,error,configured,initialSite,initialSku,act}:Props){
 const [target,setTarget]=useState(initialSite&&initialSku?{site:initialSite,sku:initialSku}:null);
 const [search,setSearch]=useState(''),[filter,setFilter]=useState(target?filters.length-1:0);
 const [limit,setLimit]=useState(30),[documentLimit,setDocumentLimit]=useState(30);
 const [selected,setSelected]=useState<Selection|null>(null),[openOnly,setOpenOnly]=useState(true);
 const [editing,setEditing]=useState(''),[submitted,setSubmitted]=useState('');
 const table=useRef<HTMLDivElement>(null),documentsPanel=useRef<HTMLDetailsElement>(null);
 if(data.source!=='qianyi')return null;
 const plan=data.plan,pools=plan?.pools||[],outbound=plan?.outbound||[],term=search.trim().toLocaleLowerCase();
 const directory=data.directory?.enabled?data.directory:null,last=outbound.find(d=>d.shipmentKey===submitted);
 const documents=outbound.filter(d=>!openOnly||unmatched(d)).filter(d=>target?d.site===target.site&&d.skus.includes(target.sku):
  [d.site,d.localWarehouse,d.warehouse,d.shipmentNo,d.bill,...d.skus].some(x=>x?.toLocaleLowerCase().includes(term)));
 const scope=pools.filter(r=>target?r.site===target.site&&r.sku===target.sku:
  [r.site+' '+r.sku,...r.pending.map(m=>[m.shipmentNo,m.bill,m.reference].join(' '))].some(x=>x.toLocaleLowerCase().includes(term)));
 const rows=scope.filter(filters[filter].test),warning=statusText(data);
 const historyOnly=plan?.stale||!!data.inventoryError;
 function reset(){setLimit(30);setDocumentLimit(30);}
 function showPool(d:Outbound,sku:string){
  reset();setTarget({site:d.site,sku});setSearch('');setFilter(filters.length-1);
  if(documentsPanel.current)documentsPanel.current.open=false;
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
   <details className="qys-outbound" ref={documentsPanel}>
    <summary>寄样与线下出库 · 待关联 {outbound.filter(unmatched).length} · 自动匹配 {outbound.filter(d=>d.status==='matched').length} · 人工核对 {outbound.filter(d=>d.status==='confirmed').length}</summary>
    <div className="qys-heading"><small>{data.logRead?'流水最近读取于 '+stamp(data.logRead.fetched_at):'暂未成功读取出入库流水'}</small>
     <label><input type="checkbox" checked={openOnly} onChange={e=>{setOpenOnly(e.target.checked);setDocumentLimit(30);}}/> 只看待关联</label></div>
    {data.historyError&&<p className="qys-warn" role="status">历史回查 · {data.historyError}</p>}
    {directory&&<WarehouseMapping directory={directory} outbound={outbound} act={act} busy={busy||!!selected} error={error}/>}
    {last&&<p className="qys-receipt" role="status">{last.shipmentNo} · {busy?'已保存，正在回查流水…':data.inventoryError||outboundReason(last,data)}</p>}
    <div className="qy-table qys-docs"><table><thead><tr><th>发货单 / 原仓库</th><th>千易出库单 / 仓库</th><th>核对状态</th><th>处理</th></tr></thead>
     <tbody>{documents.slice(0,documentLimit).map(d=>{
      const active=editing===d.shipmentKey;
      return <Fragment key={d.shipmentKey}><tr>
       <td><strong>{d.shipmentNo}</strong><small>{d.kind==='sample'?'BD 寄样':'印尼批发'} · {d.date} · {d.localWarehouse||d.warehouse}</small>
        <details><summary>定位库存 · {d.skus.length} 个 SKU</summary>
         {d.skus.map(sku=><button key={sku} type="button" className="qys-link" onClick={()=>showPool(d,sku)}>{sku}</button>)}
        </details>
       </td>
       <td>{d.erpBillNumber||(!unmatched(d)?d.bill:'按发货单号查找')}
        <small>{d.warehouseId||!directory?d.warehouse:'仓库待确认'}{d.logDate&&' · '+d.logDate}</small>
       </td>
       <td>{outboundReason(d,data)}
        {d.status==='unmatched'&&data.logRead&&d.date<data.logRead.from_date&&!d.logDate&&<small>历史单按发货日回查，跨日可补填流水日期。</small>}</td>
       <td>{directory&&d.canLink?<button className="qys-link" type="button" aria-expanded={active} aria-label={(active?'收起补关联 ':'补关联 ')+d.shipmentNo}
        disabled={busy||!configured||!!selected} onClick={()=>{setEditing(active?'':d.shipmentKey);setSubmitted('');}}>{active?'收起':'补关联'}</button>:'—'}</td>
      </tr>
      {active&&directory&&d.canLink&&<tr><td colSpan={4}>
       <OutboundLink key={JSON.stringify([directory.token,d.localHash])} doc={d} directory={directory} act={act}
        busy={busy||!configured||!!selected} error={error} close={saved=>{setEditing('');if(saved)setSubmitted(d.shipmentKey);}}/>
      </td></tr>}
      </Fragment>;
     })}{!documents.length&&<tr><td colSpan={4}>当前筛选没有出库单</td></tr>}</tbody>
    </table></div>
    {documents.length>documentLimit&&<button className="btn" onClick={()=>setDocumentLimit(v=>v+30)}>查看更多发货单</button>}
   </details>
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
   {plan.unmatched.length>0&&<details><summary>有货但尚未匹配的编码 · {plan.unmatched.length} 组</summary>{plan.unmatched.map(r=><p key={r.warehouse+r.sourceSku}>{r.warehouse} · {r.sourceSku} · {fmt(r.total)} 件</p>)}</details>}
  </>}
 </details>;
}
