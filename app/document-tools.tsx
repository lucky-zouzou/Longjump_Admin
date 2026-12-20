'use client';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {documentFields,extractDocument} from '../lib/document-fields.mjs';
import {useWholesaleLanguage} from './wholesale-language';
import './document-tools.css';

type Kind=keyof typeof documentFields;
type Fields=Record<string,string>;
type ModalProps={title:string;close:()=>void;children:React.ReactNode};
type Status={checked_at:string;status:string;version:string};
type Report={key:string;label:string;target:string;last?:Status};
type Settings={vision:boolean;reports:Report[];storage?:'R2'|'S3'|'disabled';probe?:Status};
const labels:Record<string,[string,string]>={
 amount:['金额','Jumlah'],businessDate:['日期','Tanggal'],reference:['银行流水号','Referensi bank'],
 currency:['币种','Mata uang'],sourceReference:['原单编号','No. dokumen'],vendor:['商家 / 供应商','Pemasok'],
 trackingNo:['运单号','No. resi'],carrier:['物流公司','Kurir'],recipient:['收件人','Penerima'],customer:['客户','Pelanggan'],
 sku:['SKU','SKU'],qty:['数量','Jumlah unit'],batchNo:['批次','Batch'], proofLine:['凭证行号（单行默认 1）','Baris bukti (standar 1)'],proofRef:['凭证编号','No. bukti'],reason:['退货原因','Alasan retur']
};
const translate=(id:boolean)=>(zh:string,bahasa:string)=>id?bahasa:zh;
const message=(e:unknown)=>e instanceof Error?e.message:'读取失败 / Gagal membaca';
const stamp=(s:string)=>new Date(s).toLocaleString();
const endpoint='/api/document-tools';
async function checked(r:Response){
 if(!r.ok)throw Error((await r.json().catch(()=>null))?.error||'资料暂不可用 / Tidak tersedia');
 return r;
}
function useSettings(){
 const [data,set]=useState<Settings>(),[error,fail]=useState('');
 useEffect(()=>{
  const ctl=new AbortController();
  fetch(endpoint,{cache:'no-store',signal:ctl.signal}).then(checked).then(r=>r.json()).then(v=>{if(!ctl.signal.aborted)set(v)})
   .catch(e=>{if(!ctl.signal.aborted)fail(message(e))});
  return ()=>ctl.abort();
 },[]);
 return {data,error};
}
function Modal({title,close,children}:ModalProps){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const el=ref.current!;el.showModal();return ()=>el.close()},[]);
 return createPortal(<dialog ref={ref} className="doc-reader" aria-label={title} onCancel={close} onKeyDown={e=>e.stopPropagation()}>
   <header><h3>{title}</h3><button type="button" onClick={close} aria-label="关闭 / Tutup">×</button></header>
   <div className="doc-view">{children}</div>
 </dialog>,document.body);
}
type ReadProps={kind:Kind;onApply:(values:Fields)=>void;busy?:boolean;hint?:string};
export function DocumentReader(props:ReadProps){
 const [open,set]=useState(false),{language}=useWholesaleLanguage();
 const title=language==='id'?'Baca dokumen':'识别单据';
 return <><button type="button" className="btn doc-trigger" aria-haspopup="dialog" disabled={props.busy} onClick={()=>set(true)}>{title}</button>
  {open&&<Modal title={title} close={()=>set(false)}><Reader {...props} close={()=>set(false)}/></Modal>}</>;
}
function Reader({kind,onApply,busy,close,hint}:ReadProps&{close:()=>void}){
 const {language}=useWholesaleLanguage(),t=translate(language==='id');
 const {data,error}=useSettings();
 const [raw,text]=useState(''),[values,edit]=useState<Fields>({}),[issues,warn]=useState<string[]>([]);
 const [file,pick]=useState<File>(),[loading,wait]=useState(false),[problem,fail]=useState(''),[reviewed,check]=useState(false);
 const [ready,setReady]=useState(false),[preview,view]=useState('');
 const name=(k:string)=>t(...labels[k]);
 function reset(){check(false);setReady(false);edit({});warn([]);fail('')}
 function parse(v:string){
  reset();
  try{
   const result=extractDocument(kind,v);edit(result.values as Fields);warn(result.uncertain);setReady(true);
   if(!Object.keys(result.values).length)fail(t('未识别到带标签的字段，请对照原件填写','Tidak ada kolom berlabel. Periksa dokumen asli.'));
  }catch(e){fail(message(e))}
 }
 useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview)},[preview]);
 async function recognize(){
  if(!file||loading)return;
  reset();wait(true);
  try{
   const r=await checked(await fetch(endpoint+'?mode=vision&kind='+kind,{method:'POST',headers:{'X-Confirm-Review':'1','Content-Type':file.type},body:file}));
   const v=await r.json();text(v.text);parse(v.text);
  }catch(e){fail(message(e))}finally{wait(false)}
 }
 return <>
  <p>{hint||t('只填写草稿。核对原件后仍需按原流程提交。','Hanya mengisi draf. Periksa dan kirim melalui alur biasa.')}</p>
  {kind==='payment'&&<p className="doc-alert">{t('付款截图不能证明到账。请到公司银行流水核实后再登记。','Bukti transfer bukan konfirmasi dana masuk. Periksa rekening perusahaan.')}</p>}
  {data?.vision?<div className="doc-capture">
    <p>{t('仅在确认后将本张图片发送至 Google Vision。请先遮盖无关隐私信息。','Foto dikirim ke Google Vision hanya setelah konfirmasi. Tutupi data pribadi yang tidak diperlukan.')}</p>
    <input type="file" accept="image/png,image/jpeg,image/webp" disabled={loading} aria-label={t('选择图片','Pilih gambar')} onChange={e=>{
      const f=e.target.files?.[0];e.currentTarget.value='';if(!f)return;
      reset();text('');view('');pick(undefined);
      if(f.size>4*1024*1024||!['image/jpeg','image/png','image/webp'].includes(f.type)){fail(t('请选择 4 MB 内的 JPG、PNG 或 WebP','Pilih JPG, PNG, atau WebP hingga 4 MB'));return}
      view(URL.createObjectURL(f));pick(f);
    }}/>
    {/* eslint-disable-next-line @next/next/no-img-element -- Only preview a local blob, never send it to an image optimizer. */}
    {file&&preview&&<img src={preview} alt={t('待核对单据','Pratinjau dokumen')}/>}
    <button className="btn" type="button" disabled={!file||loading} onClick={recognize}>{t('确认发送至 Google Vision 识别','Kirim ke Google Vision')}</button>
   </div>:<p>{error||(!data?t('正在检查权限…','Memeriksa akses…'):t('未开启图片识别。可从相册复制单据文字，在本机提取。','Pengenalan foto belum aktif. Tempel teks untuk diproses di perangkat ini.'))}</p>}
  <label>{t('单据原文','Teks dokumen')}<textarea rows={5} disabled={loading} maxLength={48000} value={raw} placeholder={t('每行填写一项，如 SKU、数量、日期和对应值','Satu label dan nilai per baris, misalnya SKU, Qty, Tanggal')} onChange={e=>{reset();text(e.target.value)}}/></label>
  <button type="button" className="btn" disabled={loading||!raw.trim()} onClick={()=>parse(raw)}>{t('从文字提取','Ambil dari teks')}</button>
  {loading&&<p role="status">{t('正在识别…','Memproses…')}</p>}
  {problem&&<p className="doc-alert" role="alert">{problem}</p>}
  {issues.length>0&&<p className="doc-alert">{t('以下字段有冲突或格式不明，请手动核实','Verifikasi kolom yang ambigu')} · {issues.map(name).join(' / ')}</p>}
  {ready&&<>
    <div className="doc-grid">{documentFields[kind].map(k=><label key={k}>{name(k)}
      <input value={values[k]||''} type={k==='businessDate'?'date':'text'} maxLength={160} onChange={e=>{check(false);edit({...values,[k]:e.target.value})}}/>
    </label>)}</div>
    <label className="doc-accept"><input type="checkbox" checked={reviewed} onChange={e=>check(e.target.checked)}/>{t('已核对原件，允许替换表单中的对应字段','Sudah diperiksa, ganti kolom terkait pada formulir')}</label>
    <button type="button" disabled={loading||busy||!reviewed||!Object.values(values).some(v=>v.trim())} className="btn primary" onClick={()=>{
     const v=Object.fromEntries(Object.entries(values).map(([k,x])=>[k,x.trim()]).filter(([,x])=>x));
     try{
      if(v.qty&&!/^[1-9]\d{0,7}$/.test(v.qty)||v.amount&&(!/^\d{1,12}(?:\.\d{1,2})?$/.test(v.amount)||Number(v.amount)<=0))throw Error(t('请核对数量和金额','Periksa jumlah dan nominal'));
      if(issues.includes('proofLine')&&!v.proofLine)throw Error(t('请先确认凭证行号','Periksa nomor baris bukti'));
      onApply(v);close();
     }catch(e){fail(message(e))}
    }}>{t('带入表单','Isi formulir')}</button>
  </>}
 </>;
}

type Picker={target:string;busy?:boolean;onFile:(file:File)=>Promise<void>};
export function DrivePicker(props:Picker){
 const [open,set]=useState(false);
 return <><button type="button" className="btn doc-trigger" disabled={props.busy} aria-haspopup="dialog" onClick={()=>set(true)}>Google Drive</button>
  {open&&<Modal title="Google Drive" close={()=>set(false)}><ReportList {...props} close={()=>set(false)}/></Modal>}</>;
}
function ReportList({target,onFile,close,busy}:Picker&{close:()=>void}){
 const {data,error}=useSettings(),{language}=useWholesaleLanguage(),t=translate(language==='id');
 const [problem,fail]=useState(''),[loading,wait]=useState(''),alive=useRef(true);
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[]);
 const reports=data?.reports.filter(r=>r.target===target)||[];
 async function open(r:Report){
  if(loading)return;
  wait(r.key);fail('');
  try{
   const result=await checked(await fetch(endpoint+'?'+new URLSearchParams({mode:'report',key:r.key,target}),{method:'POST'}));
   const ext=result.headers.get('x-report-format'),bytes=await result.arrayBuffer();
   if(!ext||!['xlsx','csv','xls'].includes(ext))throw Error('格式无效 / Format salah');
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
   if(hash!==result.headers.get('x-report-digest'))throw Error('文件不完整 / Berkas tidak lengkap');
   if(!alive.current)return;
   await onFile(new File([bytes],r.key+'.'+ext));if(alive.current)close();
  }catch(e){fail(message(e))}finally{wait('')}
 }
 return <>
  <p>{t('只读当前表单已授权的共享报表。读取后先预览，确认后再导入。','Hanya laporan yang diizinkan. Pratinjau sebelum impor.')}</p>
  {(problem||error)&&<p role="alert" className="doc-alert">{problem||error}</p>}
  {!data&&!error&&<p>{t('检查授权中…','Memeriksa akses…')}</p>}
  {data&&!reports.length&&<p>{t('当前没有可用于此表单的共享报表，请管理员核对文件授权。也可以继续用本机文件。','Tidak ada laporan untuk formulir ini. Periksa akses atau pilih berkas lokal.')}</p>}
  {reports.map(r=><div className="doc-report" key={r.key}>
   <div><b>{r.label}</b><p>{r.last?(r.last.status==='ready'?t('最近读取成功','Terakhir berhasil'):t('上次读取失败','Terakhir gagal'))+' · '+stamp(r.last.checked_at):t('尚未读取','Belum dibaca')}</p></div>
   <button className="btn primary" type="button" disabled={!!loading||busy} onClick={()=>open(r)}>{loading===r.key?t('读取中…','Memuat…'):t('读取最新版本','Baca versi terbaru')}</button>
  </div>)}
 </>;
}
export function StorageCheck(){
 const [result,set]=useState(''),[busy,wait]=useState(false);
 const {language}=useWholesaleLanguage(),t=translate(language==='id');
 return <div className="doc-storage"><button className="btn" type="button" disabled={busy} onClick={async()=>{
  wait(true);
  try{await checked(await fetch(endpoint+'?mode=storage',{method:'POST'}));set(t('私有桶可访问。请另行验证草稿上传、店铺授权和下载。','Bucket dapat diakses. Uji unggah, izin dan unduh secara terpisah.'))}
  catch(e){set(message(e))}finally{wait(false)}
 }}>{t('检查私有桶连接','Periksa koneksi bucket')}</button><span role="status">{result}</span></div>;
}
