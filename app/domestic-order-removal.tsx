'use client';
import {useEffect,useRef,useState} from 'react';
type Row=Record<string,any>;
type Translate=(zh:string,id:string)=>string;
const money=(v:unknown)=>new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'}).format(Number(v||0)/100);
export function removalLabel(action:string,l:Translate){return action==='orderVoid'?l('删除订单','Hapus pesanan'):action==='orderCancelRequest'?l('申请取消','Ajukan pembatalan'):action==='orderCancelDecide'?l('审核取消','Tinjau pembatalan'):l('取消订单','Batalkan pesanan');}
export default function DomesticOrderRemoval({order:o,action,l,submit,close,apiError=''}:{apiError?:string;order:Row;action:string;l:Translate;submit:(a:string,p:Row)=>Promise<boolean>;close:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),inFlight=useRef(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[reason,setReason]=useState(''),[checked,setChecked]=useState(false),[approved,setApproved]=useState('no');
 const review=action==='orderCancelDecide',deleting=action==='orderVoid',request=action==='orderCancelRequest';
 useEffect(()=>{const d=dialog.current;d?.showModal();return()=>d?.close();},[]);
 const run=async(e:React.FormEvent)=>{e.preventDefault();if(inFlight.current)return;inFlight.current=true;setBusy(true);setError('');try{if(await submit(action,{orderId:o.id,version:o.version,reason,...(review?{approved:approved==='yes'}:{})}))close();else setError(l('未完成，请查看提示；若单据已更新，请关闭此窗口并刷新核对。','Belum selesai. Periksa pesan; jika pesanan berubah, tutup dan segarkan.'));}catch{setError(l('暂未确认结果，请刷新核对原单后再操作。','Hasil belum terkonfirmasi. Segarkan dan periksa pesanan sebelum mencoba lagi.'));}finally{inFlight.current=false;setBusy(false);}};
 const pending=(o.paymentSubmissions||[]).filter((p:Row)=>p.status==='pending').length;
 return <dialog ref={dialog} className="domestic-removal-dialog" aria-labelledby="domestic-removal-title" onCancel={e=>{e.preventDefault();if(!inFlight.current)close();}}>
  <form onSubmit={run}>
   <header><div><p>{o.order_no}</p><h3 id="domestic-removal-title">{removalLabel(action,l)}</h3></div><button type="button" className="btn" disabled={busy} onClick={close} aria-label={l('关闭确认窗口','Tutup konfirmasi')}>×</button></header>
   <p><strong>{o.customer.company_short_name}</strong> · {o.total_qty} {l('件','unit')} · {money(o.total_minor)}</p>
   <p>{deleting?l('这笔订单会移出进行中的列表，原单和操作记录保留在「已删除 / 取消」，方便以后查账。','Pesanan dihapus dari daftar aktif. Dokumen dan riwayat tetap tersedia di "Dihapus / dibatalkan" untuk audit.'):request?l('提交后暂停这笔订单的备货、放货和发货，由另一位管理员或财务审核取消。','Pengajuan menghentikan persiapan, izin kirim, dan pengiriman. Admin atau keuangan lain meninjau pembatalan.'):l('取消仅终止后续履约，合同、凭证和财务流水继续保留。','Pembatalan menghentikan pemenuhan berikutnya. Kontrak, bukti, dan transaksi keuangan tetap tersimpan.')}</p>
   {(Number(o.fulfillment?.packed)>0||Number(o.financial?.paidMinor)>0||pending>0)&&<div className="domestic-removal-facts">
    {Number(o.fulfillment?.packed)>0&&<p>{l('已备货','Telah disiapkan')} {o.fulfillment.packed} {l('件：请供应链另行协调工厂，不会自动冲销实物记录。','unit: koordinasikan dengan pabrik; riwayat barang tidak dibalik otomatis.')}</p>}
    {Number(o.financial?.paidMinor)>0&&<p>{l('已核销净回款','Penerimaan bersih teralokasi')} <strong>{money(o.financial.paidMinor)}</strong> · {l('取消后继续交财务核对退款或解除分配，不会自动退钱。','Keuangan tetap meninjau pengembalian atau pelepasan alokasi; dana tidak dikembalikan otomatis.')}</p>}
    {pending>0&&<p>{pending} {l('份付款凭证待核：取消后仍会提醒财务核对。','bukti pembayaran belum diverifikasi: tetap masuk tindak lanjut keuangan.')}</p>}
   </div>}
   {review&&<><p>{l('申请取消原因','Alasan permohonan')}: {(o.cancellations||[]).find((r:Row)=>r.status==='pending')?.reason}</p><label>{l('审核结果','Hasil peninjauan')}<select value={approved} onChange={e=>setApproved(e.target.value)} disabled={busy}><option value="no">{l('退回取消申请','Tolak pembatalan')}</option><option value="yes">{l('批准取消，款项另行处理','Setujui; dana ditangani terpisah')}</option></select></label></>}
   <label>{l('删除 / 取消原因或审核意见','Alasan penghapusan / pembatalan atau keputusan')}<textarea required minLength={4} maxLength={600} rows={3} value={reason} onChange={e=>setReason(e.target.value)} disabled={busy} placeholder={l('例如：重复录单，或客户已确认取消','Contoh: pesanan duplikat atau pelanggan membatalkan')}/></label>
   <label className="domestic-removal-check"><input required type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)} disabled={busy}/>{l('已核对订单号及处理范围，原始记录保留。','Nomor pesanan dan cakupan telah diperiksa; riwayat tetap disimpan.')}</label>
   {(apiError||error)&&<p role="alert" className="domestic-notice error">{apiError||error}</p>}
   <footer><button type="button" className="btn" disabled={busy} onClick={close}>{l('先不处理','Kembali')}</button><button className="btn domestic-remove-button" disabled={busy||!checked||reason.trim().length<4}>{busy?l('正在处理…','Memproses…'):review?l('提交审核结果','Simpan hasil'):request?l('提交取消申请','Ajukan pembatalan'):deleting?l('确认删除并留档','Hapus dan arsipkan'):l('确认取消订单','Konfirmasi pembatalan')}</button></footer>
  </form>
 </dialog>;
}
