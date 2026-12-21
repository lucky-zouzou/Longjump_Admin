"use client";
import {TransferSelection,TransferProgress,useTransferSelection,splitRemaining} from './wholesale-transfer';
import {DispatchWarehouseInput} from './outbound-fields';
import {workspaceResourceUrl} from '../lib/operator-workspace-client.mjs';
import {useState} from 'react';
import {useWholesaleLanguage} from './wholesale-language';
import {WholesaleProgress} from './distribution-order-progress';
import {wholesaleFollowup} from '../lib/distribution-workflow-view.mjs';
import {hasPermission} from '../lib/permissions.mjs';
type Row=Record<string,any>;
type Props={order:Row;data:Row;busy:boolean;mutate:(action:string,payload:Row)=>Promise<boolean>;refresh:()=>Promise<void>;notice:(s:string)=>void};
type ReviewLine={sku:string;qty:number;available:number|null;status:'available'|'short'|'unknown'};
type Review={reviewedAt:string;reviewerName:string;lines:ReviewLine[]};

function StockReview({review,pending,priced,busy,onReview,onReject}:{
 review:Review|null;pending:string[];priced:number;busy:boolean;onReview:()=>void;onReject:(reason:string)=>void;
}){
 const {language,fmt,stamp}=useWholesaleLanguage(),tr=(zh:string,id:string)=>language==='id'?id:zh;
 const [returnReason,setReturnReason]=useState('');
 const waiting=pending.length>0;
 const results={
  available:tr('库存足够','Stok cukup'),
  short:tr('库存不足','Stok kurang'),
  unknown:tr('库存未知','Stok tidak diketahui')
 };
 return <section className="wh-action-box wh-stock-review">
  {waiting&&<>
   <div className="wh-stock-review-head">
    <h5>{tr('可预审','Siap diperiksa')} · {fmt(priced)} SKU</h5>
    <button type="button" className="btn primary" disabled={busy||!priced} onClick={onReview}>
     {tr('库存预审（不锁库）','Cek stok tanpa reservasi')}
    </button>
   </div>
   <p>{tr('待财务核价','Menunggu harga dari keuangan')} · {pending.join(' / ')}</p>
   <p className="wh-copy">{priced>0&&tr('可先核对有价商品的库存。','Stok produk yang sudah memiliki harga dapat diperiksa sekarang. ')}
    {tr('财务发布报价后，系统会自动关联原单，无需销售重填。','Setelah keuangan menerbitkan harga, sistem akan menautkannya ke pesanan ini. Sales tidak perlu mengisi ulang.')}</p>
  </>}
  {review&&<div className="wh-stock-review-results">
   <p><strong>{tr('上次预审','Pemeriksaan awal terakhir')} · {fmt(review.lines.length)} SKU</strong> · {review.reviewerName} · {stamp(review.reviewedAt)}</p>
   <ul aria-label={tr('预审当时的共享库存','Stok bersama saat pemeriksaan awal')} tabIndex={0}>
    {review.lines.map(line=><li key={line.sku}>
     <strong>{line.sku}</strong>
     <span>{tr('申请','Pesanan')} {fmt(line.qty)} · {tr('可用','Tersedia')} {line.available==null||line.status==='unknown'?'—':fmt(line.available)}</span>
     <span className={'wh-review-'+line.status}>{results[line.status]}</span>
    </li>)}
   </ul>
  </div>}
  <p className="wh-copy">{tr('预审不占用库存。所有商品核价后，供应链须重新核对整单库存并审批，方可进入放货流程。','Pemeriksaan awal tidak mereservasi stok. Setelah semua harga tersedia, rantai pasok harus memeriksa ulang stok dan menyetujui seluruh pesanan sebelum proses izin kirim.')}</p>
  {waiting&&<details>
   <summary>{tr('退回销售确认','Kembalikan ke sales')}</summary>
   <label className="wh-field"><span>{tr('退回原因（至少 4 个字）','Alasan pengembalian (minimal 4 karakter)')}</span>
    <textarea value={returnReason} maxLength={600} onChange={e=>setReturnReason(e.target.value)}/>
   </label>
   <button className="btn" type="button" disabled={busy||returnReason.trim().length<4} onClick={()=>onReject(returnReason)}>{tr('确认退回','Konfirmasi pengembalian')}</button>
  </details>}
 </section>;
}

export default function WholesaleWorkflow({order:o,data,busy,mutate,refresh,notice}:Props){
 const {language,t,stamp}=useWholesaleLanguage(),tr=(zh:string,id:string)=>language==='id'?id:zh;
 const w=o.workflow,c=o.capabilities||{},staff=data.users.filter((u:Row)=>['供应链','海运'].includes(u.role)),base={orderId:o.id,version:o.version};
 const pendingPrices:string[]=o.pendingPriceSkus||[];
 const pendingSet=new Set(pendingPrices);
 const quoted=o.items.filter((i:Row)=>!pendingSet.has(i.sku)).length;
 const prices:Row[]=o.pricingReview||[];
 const noQuote=pendingPrices.length>0||prices.some(r=>r.exception&&r.status!=='published');
 const priceException=prices.some(r=>r.exception&&r.status==='published');
 // A refresh may replace catalog prices while the approval form stays mounted.
 const reviewKey=JSON.stringify([o.id,o.version,pendingPrices,prices.map(r=>[r.sku,r.version,r.status,r.unitPrice,r.exception])]);
 const [stockKey,setStockKey]=useState(''),[priceKey,setPriceKey]=useState('');
 const stock=stockKey===reviewKey,price=priceKey===reviewKey;
 const shippingEnded=['completed','closed','cancelled','rejected'].includes(o.status);
 const canCloseRemainder=o.status==='partial'&&hasPermission(data.actor.role,'wholesale.approve');
 const canCancel=(hasPermission(data.actor.role,'wholesale.create')||hasPermission(data.actor.role,'wholesale.approve'))&&!o.items.some((i:Row)=>i.shipped_qty>0)&&(o.status==='pending'||data.actor.role==='管理员'&&['approved','packing'].includes(o.status));
 const usedProofs=new Set((o.shipments||[]).flatMap((s:Row)=>(s.proofs||[]).map((f:Row)=>f.id)));
 const [reason,setReason]=useState(''),[logistics,setLogistics]=useState(w.logisticsUserId||''),[supply,setSupply]=useState(o.supply_user_id||(data.actor.role==='供应链'?data.actor.id:'')),[warehouseUser,setWarehouseUser]=useState(w.warehouseUserId||''),[warehouse,setWarehouse]=useState(w.warehouse||''),[contract,setContract]=useState(w.contractReference||''),[due,setDue]=useState(w.dueDate||''),[expires,setExpires]=useState(''),[confirmation,setConfirmation]=useState(''),[proofIds,setProofIds]=useState<string[]>((o.files||[]).filter((f:Row)=>f.content_type?.startsWith('image/')&&!usedProofs.has(f.id)).map((f:Row)=>f.id)),[uploading,setUploading]=useState(false),[edit,setEdit]=useState(false);
 const [mode,setMode]=useState(w.mode||'prepaid'),[items,setItems]=useState<Row[]>(o.items.map((i:Row)=>({sku:i.sku,qty:String(i.qty),unitPrice:String(i.unit_price),productColor:i.product_color||'',productSize:i.product_size||'',priceRequestId:''})));
 const selection=useTransferSelection(o.items,o.customer_id,data.offsiteLots,()=>setStockKey(''));
 const {hasDirect,hasWarehouse}=splitRemaining(o.items,o.transfers);
 const allDirect=hasDirect&&!hasWarehouse;
 const names=(id:string)=>data.users.find((u:Row)=>u.id===id)?.name||tr('待分配','Belum ditugaskan');

 const field=(label:string,child:React.ReactNode)=><label className="wh-field"><span>{label}</span>{child}</label>;
 const person=(label:string,value:string,set:(s:string)=>void,supplyOnly=false)=>field(label,<select required value={value} onChange={e=>set(e.target.value)}><option value="">{tr('选择负责人','Pilih penanggung jawab')}</option>{staff.filter((u:Row)=>!supplyOnly||u.role==='供应链').map((u:Row)=><option key={u.id} value={u.id}>{u.name}</option>)}</select>);
 const documentLink=(kind:string,label:string)=><a className="btn" href={workspaceResourceUrl(`/api/wholesale/export?mode=${kind}&orderId=${encodeURIComponent(o.id)}&version=${o.version}&lang=${language}`)}>{label}</a>;
 const upload=async(file?:File)=>{if(!file)return;setUploading(true);try{const form=new FormData();form.append('orderId',o.id);form.append('file',file);const response=await fetch(`/api/wholesale/files?lang=${language}`,{method:'POST',body:form});const result=await response.json();if(!response.ok)throw Error(result.errorKey||result.error);setProofIds(v=>[...v,result.id]);await refresh();notice(tr('打包照片已保存，核对后确认打包。','Foto tersimpan. Periksa lalu konfirmasi pengemasan.'));}catch(e){notice(e instanceof Error?t(e.message):tr('上传失败，请重试','Unggah gagal. Coba lagi.'));}finally{setUploading(false);}};
 const patch=(index:number,key:string,value:string)=>setItems(v=>v.map((row,i)=>i===index?{...row,[key]:value,...(['sku','unitPrice'].includes(key)?{priceRequestId:''}:{})}:row));
 return <section className="wh-flow" aria-label={tr('订单履约流程','Alur pemenuhan pesanan')}>
  <WholesaleProgress o={o} data={data} tr={tr}/>
  <p>{tr('结算方式','Pembayaran')}：{mode==='credit'?tr('赊销','Tempo'):mode==='consignment'?tr('寄卖','Konsinyasi'):tr('先款后货','Prabayar')} · {tr('合同 / 确认依据','Referensi kesepakatan')}：{w.contractReference||'—'}{w.dueDate&&<> · {tr('到期日','Jatuh tempo')}：{w.dueDate}</>}</p>
  {wholesaleFollowup(o).overdue&&<p className="wh-warning">{tr('已超过约定日期，请销售跟进回款或寄卖对账。','Sudah melewati tanggal kesepakatan. Sales perlu menindaklanjuti pelunasan atau rekonsiliasi konsinyasi.')}</p>}
  <p>{tr('物流负责人','Penanggung jawab logistik')}：{names(w.logisticsUserId)} · {allDirect?t('交接执行人'):tr('仓库执行人','Pelaksana gudang')}：{names(w.warehouseUserId)}{w.warehouse&&` · ${w.warehouse==='仓外直转'?t('仓外退货直转'):w.warehouse}`}</p>
  {w.reservationExpiresAt&&<p>{tr('库存预留到期','Reservasi stok berakhir')}：{stamp(w.reservationExpiresAt)}</p>}
  {w.expiredReviewReason&&<p className="wh-warning">{t(w.expiredReviewReason)}</p>}{w.returnedReason&&<p className="wh-warning">{tr('退回原因','Alasan pengembalian')}：{w.returnedReason}</p>}
  {w.releaseInstruction?<p><strong>{tr('正式出库指令','Instruksi keluar resmi')}：{w.releaseInstruction.no}</strong> · {shippingEnded?<span className="wh-copy">{tr('本单不再发货，原指令保留追溯。','Tidak ada pengiriman lanjutan; instruksi disimpan sebagai riwayat.')}</span>:w.releaseValid!==false?documentLink('instruction',tr('下载出库指令','Unduh instruksi keluar')):<span className="wh-warning">{tr('放货条件已变化，须重新核验；原指令仅保留追溯。','Syarat pelepasan berubah dan perlu diperiksa kembali. Instruksi lama hanya untuk riwayat.')}{w.releaseReason&&` · ${t(w.releaseReason)}`}</span>}</p>:<p className="wh-copy">{shippingEnded?tr('本单不再发货，原记录保留追溯。','Tidak ada pengiriman lanjutan; riwayat disimpan.'):o.status==='pending'?tr('审核及客户确认后，再核验正式放货条件。','Syarat pengiriman diperiksa setelah persetujuan dan konfirmasi pelanggan.'):t(w.releaseReason)||tr('尚未签发出库指令。付款截图仅作待核实凭据。','Instruksi keluar belum terbit. Bukti transfer masih harus diverifikasi.')}</p>}
  <div className="wh-actions">{o.approved_at&&documentLink('confirmation',tr('下载客户确认 / 付款单','Unduh konfirmasi / permintaan pembayaran'))}</div>
  <TransferProgress rows={o.transfers}/>
  {c.review&&(pendingPrices.length>0||o.stockReview)&&<StockReview key={o.id} review={o.stockReview} pending={pendingPrices} priced={quoted} busy={busy}
   onReview={()=>void mutate('orderStockReview',base)} onReject={reason=>void mutate('orderReject',{...base,reason})}/>}
  {c.review&&!pendingPrices.length&&<form className="wh-action-box" onSubmit={e=>{e.preventDefault();if(busy||noQuote||priceException&&!price||selection.blocked||selection.needsStock&&!stock)return;void mutate('orderApprove',{...base,...selection.payload,supplyUserId:supply,logisticsUserId:logistics,reservationExpiresAt:new Date(expires).toISOString(),contractReference:contract,dueDate:due,stockBasisConfirmed:stock,priceExceptionConfirmed:price,priceVersions:Object.fromEntries((o.pricingReview||[]).map((r:Row)=>[r.sku,r.version])),reason});}}>
   <h5>{tr('核对库存、价格与结算条件','Periksa stok, harga, dan syarat pembayaran')}</h5><div className="wh-grid">{person(tr('供应链负责人','Penanggung jawab rantai pasok'),supply,setSupply,true)}{person(tr('物流负责人','Penanggung jawab logistik'),logistics,setLogistics)}{field(tr('合同 / 确认依据','Referensi kesepakatan'),<input required value={contract} onChange={e=>setContract(e.target.value)}/>)}{field(tr('预留到期时间','Batas waktu reservasi'),<input required type="datetime-local" value={expires} onChange={e=>setExpires(e.target.value)}/>)}{mode!=='prepaid'&&field(tr('约定回款 / 对账日期','Tanggal pelunasan / rekonsiliasi'),<input required type="date" value={due} onChange={e=>setDue(e.target.value)}/>)}{field(tr('审核依据 / 退回原因','Dasar pemeriksaan / alasan pengembalian'),<textarea required minLength={4} value={reason} onChange={e=>setReason(e.target.value)}/>)}</div>
   <TransferSelection selection={selection}/>
   {selection.needsStock&&<label className="wh-check"><input type="checkbox" checked={stock} onChange={e=>setStockKey(e.target.checked?reviewKey:'')}/>{tr('已核实商品、数量、独立库存份额与成交价格','Produk, jumlah, alokasi stok terpisah, dan harga telah diperiksa')}</label>}
   {noQuote?<p className="wh-warning">{tr('报价失效，请先联系财务核价，再刷新订单。','Harga tidak berlaku. Hubungi keuangan untuk menetapkan harga, lalu muat ulang pesanan.')}</p>:priceException&&<label className="wh-check"><input type="checkbox" checked={price} onChange={e=>setPriceKey(e.target.checked?reviewKey:'')}/>{tr('已核实价格例外，并在审核依据中说明','Pengecualian harga telah diperiksa dan dijelaskan')}</label>}
   <div className="wh-actions"><button className="btn primary" disabled={busy||noQuote||priceException&&!price||selection.blocked||selection.needsStock&&!stock||!expires||!logistics||reason.trim().length<4}>{selection.payload.transferSources?t('通过审核并预留货源'):tr('通过审核并预留库存','Setujui dan reservasi stok')}</button><button className="btn" type="button" disabled={busy||reason.trim().length<4} onClick={()=>void mutate('orderReject',{...base,reason})}>{tr('退回销售确认','Kembalikan ke sales')}</button></div>
  </form>}
  {c.customerConfirm&&<form className="wh-action-box" onSubmit={e=>{e.preventDefault();void mutate('orderCustomerConfirm',{...base,proofRef:confirmation,reason});}}><h5>{tr('登记客户确认','Catat konfirmasi pelanggan')}</h5><p>{tr('核对商品、数量、价格及结算条件；此操作不确认到账。','Periksa produk, jumlah, harga, dan syarat pembayaran. Ini bukan konfirmasi dana diterima.')}</p><div className="wh-grid">{field(tr('客户确认依据 / 文件编号','Referensi konfirmasi pelanggan'),<input required value={confirmation} onChange={e=>setConfirmation(e.target.value)}/>)}{field(tr('说明','Catatan'),<input value={reason} onChange={e=>setReason(e.target.value)}/>)}</div><button className="btn primary" disabled={busy||!confirmation}>{tr('客户已确认','Pelanggan sudah menyetujui')}</button></form>}
  {c.release&&<div className="wh-action-box"><p>{tr('按当前合同和财务已确认到账重新核验，满足条件才会签发。','Syarat perjanjian dan dana terverifikasi akan diperiksa kembali sebelum instruksi diterbitkan.')}</p><button className="btn primary" disabled={busy} onClick={()=>void mutate('orderRelease',base)}>{tr('核验并签发出库指令','Periksa dan terbitkan instruksi')}</button></div>}
  {c.assignWarehouse&&<form className="wh-action-box" onSubmit={e=>{e.preventDefault();void mutate('orderAssignWarehouse',{...base,warehouseUserId:warehouseUser,warehouse:allDirect?"仓外直转":warehouse,reason});}}><h5>{allDirect?t('安排仓外交接'):tr('物流安排仓库','Penugasan gudang oleh logistik')}</h5><div className="wh-grid">{person(allDirect?t('交接执行人'):tr('仓库执行人','Pelaksana gudang'),warehouseUser,setWarehouseUser)}{!allDirect&&field(tr('实际发货仓库','Gudang pengiriman'),<DispatchWarehouseInput directory={data.outboundDirectory} value={warehouse} onChange={setWarehouse}/>)}{field(tr('安排说明','Catatan penugasan'),<input required minLength={4} value={reason} onChange={e=>setReason(e.target.value)}/>)}</div><button className="btn primary" disabled={busy||!warehouseUser||!allDirect&&!warehouse||reason.trim().length<4}>{allDirect?t('保存交接安排'):tr('保存仓库安排','Simpan penugasan gudang')}</button></form>}
  {c.pack&&<div className="wh-action-box"><h5>{tr('上传打包照片','Unggah foto pengemasan')}</h5><label className="wh-field"><span>{tr('货物与装箱实拍照片','Foto barang dan kemasan')}</span><input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||uploading} onChange={e=>void upload(e.target.files?.[0])}/></label>{(o.files||[]).filter((f:Row)=>f.content_type?.startsWith('image/')&&!usedProofs.has(f.id)).map((f:Row)=><label className="wh-check" key={f.id}><input type="checkbox" checked={proofIds.includes(f.id)} onChange={e=>setProofIds(e.target.checked?[...proofIds,f.id]:proofIds.filter(id=>id!==f.id))}/>{f.name}</label>)}<button className="btn primary" disabled={busy||uploading||!proofIds.length} onClick={()=>void mutate('orderPack',{...base,proofIds})}>{tr('确认打包照片与货物一致','Konfirmasi foto sesuai barang')}</button></div>}
  {(canCancel||canCloseRemainder)&&<details className="wh-action-box"><summary>{canCloseRemainder?tr('客户不再需要未发商品','Pelanggan tidak lagi memerlukan sisa barang'):tr('不再履行此订单','Batalkan pemenuhan pesanan')}</summary><form onSubmit={e=>{e.preventDefault();void mutate(canCloseRemainder?'orderCloseRemainder':'orderCancel',{...base,reason});}}>
   <p>{canCloseRemainder?tr('仅取消未发余量并释放对应预留；已经发货、签收和结算的记录继续保留。','Hanya sisa yang belum dikirim dibatalkan dan reservasinya dilepas. Riwayat pengiriman, penerimaan, dan penyelesaian tetap disimpan.'):tr('取消后释放尚未发货的库存预留，原订单和凭据继续保留。','Reservasi barang yang belum dikirim akan dilepas. Pesanan asli dan buktinya tetap disimpan.')}</p>
   <p className={o.paid>0?'wh-warning':'wh-copy'}>{tr('此操作不会自动退款；已有收款须由财务核对退款差额，再按实际退款流水登记。','Tindakan ini tidak mengembalikan dana secara otomatis. Keuangan harus memeriksa selisih dana yang telah diterima dan mencatat pengembalian sesuai transaksi nyata.')}</p>
   {field(tr('取消原因','Alasan pembatalan'),<textarea required minLength={4} maxLength={600} value={reason} onChange={e=>setReason(e.target.value)}/>)}
   <button className="btn danger" disabled={busy||reason.trim().length<4}>{canCloseRemainder?tr('取消未发余量并结单','Batalkan sisa dan tutup pesanan'):tr('取消整单并释放预留','Batalkan pesanan dan lepas reservasi')}</button>
  </form></details>}
  {(c.returnToSales||c.resubmit)&&<details className="wh-action-box"><summary>{tr('客户加单、缺货或价格需要调整','Tambahan pesanan, stok kurang, atau perubahan harga')}</summary><p>{tr('另开新单，或退回销售后生成关联的新版本重新审核。原出库指令不能直接改数量。','Buat pesanan baru atau kembalikan ke sales untuk revisi dan pemeriksaan ulang. Jumlah pada instruksi keluar tidak boleh langsung diubah.')}</p>{field(tr('调整原因','Alasan perubahan'),<textarea required minLength={4} value={reason} onChange={e=>setReason(e.target.value)}/>)}{c.returnToSales&&<button className="btn" disabled={busy||reason.trim().length<4} onClick={()=>void mutate('orderReturnToSales',{...base,reason})}>{tr('退回销售并释放预留','Kembalikan ke sales dan lepas reservasi')}</button>}{c.resubmit&&<><p className="wh-copy">{tr('原特批仅适用于原单，重提按当前报价重新审核；价格例外须供应链说明。','Harga khusus lama hanya berlaku untuk pesanan asal. Pengajuan ulang diperiksa dengan harga terkini; pengecualian harga harus dijelaskan oleh rantai pasok.')}</p><button className="btn" onClick={()=>setEdit(!edit)}>{tr('编辑后重新送审','Revisi dan ajukan ulang')}</button>{edit&&<form onSubmit={e=>{e.preventDefault();void mutate('orderResubmit',{...base,reason,items,settlementMode:mode,contractReference:contract,dueDate:due});}}><div className="wh-grid">{field(tr('结算方式','Pembayaran'),<select value={mode} onChange={e=>setMode(e.target.value)}><option value="prepaid">{tr('先款后货','Prabayar')}</option><option value="credit">{tr('赊销','Tempo')}</option><option value="consignment">{tr('寄卖','Konsinyasi')}</option></select>)}{field(tr('合同 / 确认依据','Referensi kesepakatan'),<input required value={contract} onChange={e=>setContract(e.target.value)}/>)}{mode!=='prepaid'&&field(tr('约定日期','Tanggal kesepakatan'),<input type="date" required value={due} onChange={e=>setDue(e.target.value)}/>)}</div>{items.map((i:Row,index:number)=><div className="wh-grid" key={index}>{field('SKU',<select required value={i.sku} onChange={e=>patch(index,'sku',e.target.value)}><option value="">SKU</option>{data.skus.map((s:Row)=><option key={s.sku} value={s.sku}>{s.sku}</option>)}</select>)}{field(tr('数量','Jumlah'),<input required type="number" min="1" step="1" value={i.qty} onChange={e=>patch(index,'qty',e.target.value)}/>)}{field(tr('单价 IDR','Harga IDR'),<input required type="number" min="1" step="1" value={i.unitPrice} onChange={e=>patch(index,'unitPrice',e.target.value)}/>)}<button type="button" className="btn" disabled={items.length===1} onClick={()=>setItems(v=>v.filter((_,n)=>n!==index))}>{tr('移除','Hapus')}</button></div>)}<button type="button" className="btn" onClick={()=>setItems(v=>[...v,{sku:'',qty:'1',unitPrice:''}])}>＋ SKU</button><button className="btn primary" disabled={busy||reason.trim().length<4}>{tr('生成新单并重新送审','Buat pesanan revisi dan ajukan')}</button></form>}</>}</details>}
 </section>;
}
