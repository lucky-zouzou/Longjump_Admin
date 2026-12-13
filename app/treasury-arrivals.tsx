'use client';
import {useState} from 'react';
import {arrivalBook,readArrivalFile} from '../lib/treasury-import.mjs';

type Request=Record<string,unknown>;
type Row=Record<string,string>;
type Preview={row:number,accountVariance:boolean,shopName:string,withdrawalReference:string,reference:string,amount:string,currency:string,requestedAccountName:string,actualAccountName:string,accountVarianceReason:string};
type Props={
 requests:Request[],accounts:unknown[],outsideScope:Set<string>,busy:boolean,
 onSave:(payload:{action:string,rows:Row[],operationId:string})=>Promise<void>
};

export default function ArrivalImport({requests,accounts,outsideScope,busy,onSave}:Props){
 const [file,setFile]=useState<{rows:Row[],name:string,operationId:string}|null>(null);
 const [preview,setPreview]=useState<Preview[]>([]),[error,setError]=useState(''),[reading,setReading]=useState(false);
 const disabled=busy||reading;
 const download=async(start:number)=>{
  setError('');setReading(true);
  try{
   const XLSX=await import('xlsx');
   const batch=requests.slice(start,start+100);
   XLSX.writeFile(arrivalBook(XLSX,batch,accounts),`开时到账-${start+1}-${start+batch.length}.xlsx`);
  }catch(e){setError((e as Error).message);}finally{setReading(false);}
 };
 const read=async(input:File)=>{
  setFile(null);setPreview([]);setError('');setReading(true);
  try{
   if(input.size>2_000_000)throw Error('文件请控制在 2 MB 以内');
   const rows:Row[]=readArrivalFile(await import('xlsx'),await input.arrayBuffer());
   const mismatch=rows.findIndex(r=>outsideScope.has(r.withdrawalReference));
   if(mismatch>=0)throw Error(`第${mismatch+2}行归集申请不在当前筛选范围，请核对店铺或切换筛选后重新导入`);
   setFile({rows,name:input.name,operationId:crypto.randomUUID()});
  }catch(e){setError((e as Error).message);}finally{setReading(false);}
 };
 const check=async()=>{
  if(!file)return;
  setPreview([]);setError('');setReading(true);
  try{
   const res=await fetch('/api/treasury',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'importPreview',rows:file.rows,operationId:crypto.randomUUID()})});
   const d=await res.json();
   if(!res.ok)throw Error(d.error||'暂时无法匹配，请重试');
   if(d.rows?.length!==file.rows.length)throw Error('匹配结果不全，请重新检查');
   setPreview(d.rows);
  }catch(e){setError((e as Error).message);}finally{setReading(false);}
 };
 const save=async()=>{
  if(!file||file.rows.length!==preview.length)return;
  setPreview([]);setError('');setReading(true);
  try{await onSave({action:'importCollections',rows:file.rows,operationId:file.operationId});}
  catch(e){setError((e as Error).message);}finally{setReading(false);}
 };
 return <details className="treasury-details">
  <summary>批量导入开时到账 · {requests.length} 笔原单可报告</summary>
  <p>已填归集编号、原申请账户识别号和币种。请核对实际账户，填入流水、到账日期（YYYY-MM-DD）、金额、手续费和凭据，删掉本次不报告的行。</p>
  <div className="treasury-actions">
   {Array.from({length:Math.ceil(requests.length/100)},(_,i)=><button key={i} className="btn" disabled={disabled} onClick={()=>void download(i*100)}>下载预填模板{requests.length>100?` · ${100*i+1}–${Math.min(requests.length,100*(i+1))}`:''}</button>)}
   <label>选择 CSV / Excel<input aria-label="导入开时到账文件" type="file" accept=".csv,.xlsx" disabled={disabled} onChange={e=>{const input=e.target.files?.[0];e.target.value='';if(input)void read(input);}}/></label>
   <button className="btn" disabled={disabled||!file} onClick={()=>void check()}>匹配检查</button>
   <button className="btn primary" disabled={disabled||!preview.length} onClick={()=>void save()}>{preview.length?`提交 ${preview.length} 条给财务核实`:'提交给财务核实'}</button>
  </div>
  {error&&<p role="alert" className="exec-error treasury-import-errors">{error}</p>}
  {file&&<p role="status">{file.name} · {file.rows.length} 条{preview.length?'均已匹配，请核对后提交':''}</p>}
  {preview.map(r=><p key={r.row}>第 {r.row} 行 · {r.shopName} · 归集 {r.withdrawalReference} · 流水 {r.reference} · 实收 {r.amount} {r.currency} · {r.accountVariance?<strong className="exec-error">申请 {r.requestedAccountName} → 实收 {r.actualAccountName} · {r.accountVarianceReason}</strong>:r.actualAccountName}</p>)}
 </details>;
}
