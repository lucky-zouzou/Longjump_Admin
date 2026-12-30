'use client';
import {useMemo,useRef,useState} from 'react';
import {adsImportBook,previewAdsImport,readAdsImport} from '../lib/store-ads-import.mjs';
import './store-ads-import.css';

type Item={shopId:string;from:string;to:string;currency:string;amount:string;reference:string;evidence:string};
type Shop={id:string;name:string;site:string;currency:string};
type Statement={shop_id:string;category:string;from_date:string;to_date:string;status:string;source_reference:string};
type Props={from:string;to:string;shops:Shop[];rows:Statement[];busy:boolean;onSubmit:(items:Item[])=>Promise<void>;onCancel:()=>void};
type Preview={line:number;item:Item;shop:Shop|null;errors:string[];crossCurrency:boolean};

export default function StoreAdsImport({from,to,shops,rows,busy,onSubmit,onCancel}:Props){
 const [entries,setEntries]=useState<{line:number;item:Item}[]>([]),[name,setName]=useState(''),[error,setError]=useState('');
 const [reading,setReading]=useState(false),[confirmed,setConfirmed]=useState(''),[saving,setSaving]=useState(false);
 const generation=useRef(0),submitting=useRef(false);
 const preview:Preview[]=useMemo(()=>previewAdsImport(entries,{from,to,shops,rows}),[entries,from,to,shops,rows]);
 const failed=preview.filter(r=>r.errors.length).length;
 const valid=preview.length>0&&!failed;
 const key=valid?JSON.stringify([from,to,preview]):'';
 const locked=busy||saving;
 const totals=new Map<string,number>();
 if(valid)for(const {item} of preview)totals.set(item.currency,(totals.get(item.currency)||0)+Math.round(Number(item.amount)*100));

 async function download(){
  setError('');
  try{
   const X=await import('xlsx');
   X.writeFile(adsImportBook(X,{shops,from,to}),'LOONG-JUMP-广告实际消耗-'+from+'-'+to+'.xlsx');
  }catch{setError('模板下载失败，请重试');}
 }
 async function read(file:File){
  const id=++generation.current;
  setReading(true);setError('');setEntries([]);setName(file.name);setConfirmed('');
  try{
   if(file.size>10*1024*1024)throw Error('文件不能超过 10 MB，请拆分后导入');
   const [X,buffer]=await Promise.all([import('xlsx'),file.arrayBuffer()]);
   if(id===generation.current)setEntries(readAdsImport(X,file.name,buffer));
  }catch(e){if(id===generation.current)setError(e instanceof Error?e.message:'读取失败，请按模板填写');}
  finally{if(id===generation.current)setReading(false);}
 }
 async function submit(){
  if(locked||submitting.current||!valid||confirmed!==key)return;
  submitting.current=true;setSaving(true);setConfirmed('');setError('');
  try{await onSubmit(preview.map(r=>r.item));}
  catch(e){setError(e instanceof Error?e.message:'提交失败，请核对后重试');}
  finally{submitting.current=false;setSaving(false);}
 }
 return <section className="store-ads-import" aria-label="批量导入广告实际消耗">
  <p><strong>{from} 至 {to}</strong> · 每行填写一家店铺在所选范围内一段完整日期的广告实际消耗。请按模板「店铺清单」复制店铺 ID，同店日期不可重叠。</p>
  <div className="sai-actions">
   <button type="button" className="btn" disabled={locked} onClick={download}>下载模板（含店铺清单）</button>
   <label>选择 CSV / XLSX<input type="file" accept=".csv,.xlsx" disabled={locked} onChange={e=>{
    const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void read(file);
   }}/></label>
   <button type="button" className="btn" disabled={locked} onClick={()=>{generation.current++;onCancel();}}>取消</button>
  </div>
  <p>最多 50 行，10 MB。填写原币消耗合计及报表编号、凭证依据。无消耗填 0，未知金额留待核实，充值金额请勿导入。</p>
  {reading&&<p role="status">正在读取 {name}…</p>}
  {error&&<p role="alert">{error}</p>}
  {preview.length>0&&<>
   <p role="status"><strong>{name} · {preview.length} 行</strong> · {failed
    ?<span className="sai-warning">{failed} 行需修正，请修改原文件后重新选择。整批尚未提交。</span>
    :<>全部匹配 · {Array.from(totals,([currency,total])=>currency+' '+(total/100).toLocaleString('zh-CN',{maximumFractionDigits:2})).join(' / ')}</>}</p>
   <div className="table-wrap" role="region" aria-label="广告消耗匹配预览">
    <table><thead><tr><th>行号</th><th>店铺 / ID</th><th>消耗期间</th><th>原币消耗</th><th>报表编号 / 凭证依据</th><th>核对结果</th></tr></thead>
     <tbody>{preview.map(({line,item,shop,errors,crossCurrency})=><tr key={line} className={errors.length?'sai-issue':''}>
      <td data-label="行号">{line}</td><td data-label="店铺 / ID">{shop?shop.name:'未匹配'}<small>{shop&&shop.site+' · '}{item.shopId||'缺店铺 ID'}</small></td>
      <td data-label="消耗期间">{item.from||'缺开始日期'}<small>至 {item.to||'缺结束日期'}</small></td>
      <td data-label="原币消耗">{item.currency||'缺币种'} {item.amount||'缺金额'}{crossCurrency&&<small className="sai-warning">与店铺币种 {shop?.currency} 不同，请核实</small>}</td>
      <td data-label="编号 / 依据">{item.reference||'缺报表编号'}<small>{item.evidence||'缺凭证依据'}</small></td>
      <td data-label="核对结果">{errors.length?<span className="sai-warning">{errors.join('；')}</span>:'匹配通过'}</td>
     </tr>)}</tbody>
    </table>
   </div>
   <label className="of-confirm"><input type="checkbox" disabled={!valid||locked} checked={valid&&confirmed===key}
    onChange={e=>setConfirmed(e.currentTarget.checked?key:'')}/>已逐行核对店铺、期间、币种、实际消耗和凭证，确认每行是该店同期完整消耗合计。</label>
   <div className="sai-actions">
    <button type="button" className="btn primary" disabled={!valid||locked||confirmed!==key} onClick={submit}>提交 {preview.length} 行待复核</button>
    <span>由另一位财务或管理员复核后计入。</span>
   </div>
  </>}
 </section>;
}
