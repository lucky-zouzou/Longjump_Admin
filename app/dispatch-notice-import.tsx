"use client";
import {useEffect,useRef,useState} from 'react';
import TableImport,{type ImportRow} from './table-import';
import {useDirtyGuard} from './workspace-hooks';
type Props={orders:ImportRow[];warehouses:ImportRow[];selectedOrder?:ImportRow|null;onDone:(message:string)=>Promise<void>;onClose:()=>void};
type Preview={ok:boolean;sourceKey?:string;rowCount?:number;totalQty?:number;errors:{row:number;message:string}[];notices:ImportRow[]};
const number=(n:unknown)=>Number(n||0).toLocaleString('zh-CN');
async function request(payload:ImportRow){const response=await fetch('/api/factory-documents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const data=await response.json();if(!response.ok)throw Error(data.error||'请求失败');return data;}
export default function DispatchNoticeImport({orders,warehouses,selectedOrder,onDone,onClose}:Props){
 const [preview,setPreview]=useState<Preview|null>(null),[source,setSource]=useState<{rows:ImportRow[];fileName:string}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const lock=useRef(false),root=useRef<HTMLElement>(null),problems=useRef<HTMLDivElement>(null);useDirtyGuard(Boolean(preview?.ok));
 useEffect(()=>{if(preview)(preview.ok?root.current:problems.current)?.scrollIntoView({behavior:'smooth',block:'start'});},[preview]);
 const templateRows=(selectedOrder?.available||[]).filter((i:ImportRow)=>i.available>0).map((i:ImportRow)=>({orderRef:selectedOrder?.orderRef||selectedOrder?.document?.number||'',sku:i.sku}));
 const reset=()=>{setPreview(null);setSource(null);setError('');};
 const match=async(rows:ImportRow[],fileName:string)=>{
  setError('');setPreview(null);setBusy(true);try{const next=await request({action:'previewNoticeImport',rows});setPreview(next);setSource({rows,fileName});return next.ok;}finally{setBusy(false);}
 };
 const submit=async()=>{
  if(lock.current||!source||!preview?.ok)return;lock.current=true;setBusy(true);setError('');
  try{const result=await request({action:'importNotices',...source,sourceKey:preview.sourceKey});reset();await onDone(`已导入 ${result.count} 张发货通知、${result.rowCount} 行，共 ${number(result.totalQty)} 件，等待管理员审核`);}
  catch(e){setError(e instanceof Error?e.message:'导入失败');setPreview(null);}
  finally{lock.current=false;setBusy(false);}
 };
 const reference=async()=>{
  try{const X=await import('xlsx'),book=X.utils.book_new();
   const grid=[['采购订单号','工厂','SKU','站点','渠道','目的地剩余份额','订单总可发']];
   for(const o of orders)for(const i of o.available||[])for(const a of i.allocations||[])grid.push([o.orderRef||o.document?.number||'',o.factoryName,i.sku,a.site,a.channel,a.qty,i.available]);
   X.utils.book_append_sheet(book,X.utils.aoa_to_sheet(grid),'系统可发明细');
   X.utils.book_append_sheet(book,X.utils.aoa_to_sheet([['站点','渠道','目的仓'],...warehouses.map(w=>[w.site,w.channel,w.name])]),'目的仓');
   X.utils.book_append_sheet(book,X.utils.aoa_to_sheet([['填写规则'],['订单号、SKU、站点、渠道、目的仓须与系统唯一匹配；不能仅凭商品名称匹配。'],['同一通知单号可以有多行SKU，订单及收货资料必须一致；不同采购订单使用不同通知单号。'],['数量不得超出已质检产量和剩余可发量。超过目的地份额时填写调出来源，例如：印尼/Shopee:30;泰国/TikTok:20，管理员批准后生效。'],['参考数据仅用于填表，提交时按最新系统数据重新校验。请先选择采购订单下载预填SKU的导入模板。']]),'匹配规则');
   X.writeFile(book,'发货导入-订单与仓库匹配参考.xlsx');
  }catch(e){setError(e instanceof Error?e.message:'下载失败');}
 };
 const exportErrors=()=>{const csv='\uFEFF行号,匹配问题\r\n'+(preview?.errors||[]).map(e=>`${e.row},"${e.message.replaceAll('"','""')}"`).join('\r\n'),url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='发货通知-匹配问题.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 return <section className="fd-import" ref={root} aria-label="一键导入发货通知">
  <header className="fd-import-heading"><div><h4>一键导入发货通知</h4><p>选择文件 → 匹配订单 → 整批提交审核</p></div><div className="fd-actions"><button className="btn" type="button" onClick={reference} disabled={busy}>下载订单与仓库参考</button><button className="btn" type="button" onClick={onClose} disabled={busy}>关闭导入</button></div></header>
  {error&&<p className="notice warn" role="alert">{error}</p>}
  {!preview?.ok&&<TableImport kind="dispatchNotice" busy={busy} templateRows={templateRows} description="按采购订单号、SKU、站点和目的仓匹配。任一行不符合要求，整批不提交。日期填写 YYYY-MM-DD。" confirmLabel="匹配系统订单" successMessage="匹配完成，尚未提交审核。" onApply={(rows,meta)=>match(rows,meta.fileName)}/>}
  {preview&&!preview.ok&&<div className="fd-import-errors" ref={problems} role="alert"><strong>{preview.errors.length} 处问题，整批未导入</strong><ul>{preview.errors.slice(0,12).map((e,i)=><li key={i}>第 {e.row} 行：{e.message}</li>)}</ul><button type="button" className="btn" onClick={exportErrors}>下载全部问题</button></div>}
  {preview?.ok&&source&&<><div className="fd-import-summary" role="status"><span><strong>{preview.notices.length}</strong> 张通知</span><span><strong>{preview.rowCount}</strong> 行明细</span><span><strong>{number(preview.totalQty)}</strong> 件</span><span className="fd-import-status">全部匹配通过 · 尚未提交</span></div>
   <p className="fd-import-file">{source.fileName}</p><div className="fd-import-preview">{preview.notices.map(n=><details key={n.noticeNo} open={preview.notices.length===1}><summary><strong>{n.noticeNo}</strong><span>{n.orderRef} · {n.factoryName}</span><span>{n.site} / {n.channel} · {number(n.totalQty)} 件</span></summary><div className="fd-import-destination"><p>{n.warehouseName} · {n.shippingDate}</p><p>{n.receiver} · {n.phone} · {n.address}</p><p>数量依据：{n.demandBasis}</p>{n.instructions&&<p>发货要求：{n.instructions}</p>}</div><div className="table-wrap"><table><thead><tr><th>SKU</th><th>通知数量</th><th>箱规 / 箱数</th><th>调出来源</th><th>标识 / 备注</th></tr></thead><tbody>{n.items.map((i:ImportRow)=><tr key={i.itemId}><td>{i.sku}</td><td>{number(i.qty)}</td><td>{i.cartonSpec||'—'} / {i.cartons??'—'}</td><td>{i.reallocation.length?i.reallocation.map((a:ImportRow)=>`${a.site} ${a.channel} ${number(a.qty)}件`).join('；'):'本站份额'}</td><td>{i.qrCode||'—'}<small>{i.remark}</small></td></tr>)}</tbody></table></div></details>)}</div>
   <div className="fd-import-footer"><span>提交后进入管理员审核，工厂按批准通知装箱。</span><div className="fd-actions"><button className="btn" type="button" disabled={busy} onClick={reset}>更换文件</button><button className="btn primary" type="button" disabled={busy} onClick={submit}>{busy?'正在提交…':`确认导入 ${preview.notices.length} 张并提交审核`}</button></div></div>
  </>}
 </section>;
}
