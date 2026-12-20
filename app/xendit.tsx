'use client';
import {useEffect,useState} from 'react';
import {useWholesaleLanguage} from './wholesale-language';
import './xendit.css';

type Link={id:string;status:string;revision:number;mode:string;amount:number;expiresAt:string;paidAt?:string;createdAt:string;
  canShare:boolean;canReview:boolean;canRecover:boolean;verifying:boolean;paymentId?:string;reason?:string;
  receipts:{id:string;reference:string;date:string}[]};
type Order={orderId:string;version:number;orderNo:string;customer:string;customerCode:string;blocked:string;outstanding:number;link?:Link};
type List={rows:Order[];pageSize:number;total:number;current:number;mode:string;enabled:boolean;misconfigured?:boolean};
type Action=(row:Order,action:string,extra?:Record<string,unknown>)=>Promise<void>;
const states:Record<string,[string,string]>={
  creating:['创建结果待查','Periksa hasil pembuatan'],active:['待客户付款','Menunggu pembayaran'],
  expired:['已过期','Kedaluwarsa'],canceled:['已取消','Dibatalkan'],unissued:['已核实未生成','Tidak terbit'],
  verified:['平台已收，待核对','Dibayar, perlu dicocokkan'],matched:['已关联实收','Sudah dicocokkan'],
  refunded:['已核实原路退款','Pengembalian dana diperiksa'],approval:['请先审核原订单','Tinjau pesanan dahulu'],
  confirmation:['销售需先确认客户接受订单','Konfirmasi pesanan pelanggan dahulu'],
  proof:['有付款凭证待核对','Bukti bayar belum diperiksa'],reservation:['锁库即将到期，请先核对','Periksa masa reservasi stok'],
  paid:['本单无待收金额','Tidak ada tagihan']
};
function PaymentRow({row,busy,run,mode}:{row:Order;busy:boolean;run:Action;mode:string}){
  const {language,money,stamp}=useWholesaleLanguage();
  const t=(zh:string,id:string)=>language==='id'?id:zh;
  const l=row.link,enabled=mode!=='off',live=l?.mode==='live',active=l?.status==='active',creating=l?.status==='creating';
  const [action,setAction]=useState('');
  const label=(key:string)=>states[key]?.[language==='id'?1:0]||key;
  const confirm=(operation:string)=>setAction(action===operation?'':operation);
  const actions:Record<string,string>={
    create:t('生成本单链接','Buat tautan tagihan'),cancel:t('取消链接','Batalkan tautan'),
    match:t('关联实收','Cocokkan penerimaan'),unissued:t('已核实未生成','Konfirmasi tidak terbit'),
    refunded:t('核实原路退款','Periksa dana dikembalikan')
  };
  return <article className="xnd-order">
    <div><strong>{row.orderNo} · {row.customer}</strong><small>{row.customerCode}</small>
      {l&&<><small>{t('付款参考号','Referensi')} {l.id}</small>
        {l.paymentId&&<small>{l.paymentId}</small>}
        {l.reason&&language==='zh'&&<small>{l.reason}</small>}</>}
    </div>
    <div><strong>{money(l?.amount??row.outstanding)}</strong>
      {l&&<><small>{t('本单待收','Tagihan tersisa')} {money(row.outstanding)}</small>
        <small>{l.paidAt?t('付款','Dibayar'):t('链接有效至','Berlaku hingga')} {stamp(l.paidAt||l.expiresAt)}</small></>}
    </div>
    <div><b>{l?(live?'':'TEST · ')+(l.verifying?t('付款通知核验中','Memeriksa pembayaran'):
      !live&&l.status==='verified'?t('测试付款已核验，未入账','Simulasi terverifikasi, tidak dibukukan'):label(l.status)):row.blocked?label(row.blocked):t('可生成链接','Siap ditagih')}</b>
      {l?.verifying&&<small>{t('系统正向 Xendit 复查，请勿重复收款。','Verifikasi ke Xendit sedang berjalan. Jangan tagih ulang.')}</small>}
      {active&&!l.verifying&&!l.canShare&&<small>{t('请先查询链接状态，金额变化时请取消旧链接。','Periksa status. Batalkan tautan lama jika jumlah berubah.')}</small>}
      {creating&&!l.verifying&&<small>{t('请按参考号查询 Xendit，补填会话编号。请勿重复创建。','Cari referensi di Xendit dan masukkan ID sesi. Jangan membuat ulang.')}</small>}
      {l?.status==='verified'&&live&&<small>{t('请财务按实际流水核销后关联。平台付款不自动登记银行到账。','Cocokkan dengan penerimaan bank yang sudah dialokasikan ke pesanan ini.')}</small>}
      <div className="xnd-tools">
        {!l&&!row.blocked&&<button type="button" disabled={!enabled||busy} className="btn primary" onClick={()=>confirm('create')}>{actions.create}</button>}
        {active&&<><button type="button" className="btn" disabled={!enabled||busy} onClick={()=>void run(row,'refresh')}>{t('查询状态与链接','Cek status & tautan')}</button>
          <button type="button" disabled={!enabled||busy||l.verifying} className="btn" onClick={()=>confirm('cancel')}>{actions.cancel}</button></>}
        {l?.canReview&&l.status==='verified'&&<>
          <a href={'/?page=wholesale&view=orders&entity='+encodeURIComponent(row.orderId)}>{t('批发核销','Buka rekonsiliasi')} →</a>
          {l.receipts.length>0&&<button className="btn" type="button" disabled={busy} onClick={()=>confirm('match')}>{actions.match}</button>}
          <button className="btn" type="button" disabled={busy} onClick={()=>confirm('refunded')}>{actions.refunded}</button>
        </>}
        {creating&&l.canRecover&&l.canReview&&!l.verifying&&<button className="btn" type="button" disabled={busy} onClick={()=>confirm('unissued')}>{actions.unissued}</button>}
      </div>
      {creating&&!l.verifying&&<form className="xnd-tools" onSubmit={e=>{e.preventDefault();void run(row,'refresh',{sessionId:new FormData(e.currentTarget).get('sessionId')})}}>
        <input name="sessionId" placeholder="ps-…" aria-label="Xendit session ID" maxLength={96} required/>
        <button className="btn" disabled={!enabled||busy}>{t('核验会话','Periksa sesi')}</button>
      </form>}
    </div>
    {action&&<form className="xnd-confirm" key={action} onSubmit={e=>{
      e.preventDefault();void run(row,action,{...Object.fromEntries(new FormData(e.currentTarget)),confirmed:true});
    }}>
      <label><input required type="checkbox"/>{action==='create'?
        t('确认客户、订单和未收金额无误。链接只供此次支付，不会自动发送给客户。','Konfirmasikan pelanggan, pesanan dan tagihan. Tautan tidak dikirim otomatis.'):
        action==='cancel'?t('确认撤销该支付链接，保留订单。','Batalkan tautan ini saja. Pesanan tetap ada.'):
        action==='match'?t('已核对平台支付编号和本单实际到账，未重复收款。','ID pembayaran sesuai penerimaan pesanan ini, tanpa duplikasi.'):
        action==='unissued'?t('已在商户后台核实此参考号未生成会话、没有扣款。','Referensi ini tidak menghasilkan sesi atau tagihan di dasbor Xendit.'):
        t('已核实平台全额原路退款。仅记录复核结果，不发起退款或改账。','Pengembalian penuh sudah diperiksa. Tindakan ini hanya mencatat hasil pemeriksaan.')}</label>
      {action==='match'&&<select name="entryId" required aria-label={t('选择对应实收','Pilih penerimaan')}>
        <option value="">{t('选择本单未冲正的同额实收','Pilih penerimaan terkait')}</option>
        {l?.receipts.map(r=><option key={r.id} value={r.id}>{r.date} · {r.reference}</option>)}</select>}
      {!['create','cancel'].includes(action)&&<input name="reason" required minLength={6} maxLength={240}
        placeholder={t('凭据编号与核对依据，至少 6 字','Nomor bukti dan alasan, min. 6 karakter')}/>}
      <button className="btn primary" disabled={busy}>{t('确认','Konfirmasi')} · {actions[action]}</button>
    </form>}
  </article>;
}
export default function Xendit({orderId}:{orderId?:string}){
  const {language,money,stamp}=useWholesaleLanguage();
  const t=(zh:string,id:string)=>language==='id'?id:zh;
  const [view,setView]=useState('orders'),[page,setPage]=useState(1),[q,setQ]=useState(''),[revision,refresh]=useState(0);
  const [data,setData]=useState<{key:string;value:List}>();
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [payment,setPayment]=useState<{url:string;expiresAt:string;row:Order;mode:string}>();
  const key=JSON.stringify([view,q,page,revision,orderId]);
  const result=data?.key===key?data.value:null;
  useEffect(()=>{
    const controller=new AbortController();
    fetch('/api/xendit?'+new URLSearchParams({view,q,page:String(page),orderId:orderId||''}),{signal:controller.signal,cache:'no-store'})
      .then(async r=>{const value=await r.json();if(!r.ok)throw Error(value.error);
        if(!controller.signal.aborted)setData({key,value})})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[key,view,q,page,orderId]);
  useEffect(()=>{
    if(!payment)return;
    const timeout=setTimeout(()=>setPayment(undefined),Math.max(Date.parse(payment.expiresAt)-Date.now(),0));
    return ()=>clearTimeout(timeout);
  },[payment]);
  function clear(){setPayment(undefined);setNotice('');setError('')}
  const run:Action=async(row,action,extra={})=>{
    if(!result||busy)return;
    setBusy(true);clear();
    try{
      const res=await fetch('/api/xendit',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({orderId:row.orderId,version:row.version,amount:row.outstanding,mode:result.mode,
          id:row.link?.id,revision:row.link?.revision,action,...extra})});
      const v=await res.json();
      if(!res.ok)throw Error(v.error);
      if(v.url)setPayment({row,url:v.url,expiresAt:v.expiresAt,mode:result.mode});
      else setNotice(row.orderNo+' · '+(states[v.status]?.[language==='id'?1:0]||t('状态已更新','Status diperbarui')));
      if(action==='create'){setView('current');setPage(1)}
    }catch(e){
      setError((e as Error).message);
      if(action==='create'){setView('current');setPage(1)}
    }finally{refresh(n=>n+1);setBusy(false)}
  };
  return <section className="xnd-panel" aria-busy={busy}>
    <header><h3>{t('订单在线收款','Tautan pembayaran')} · Xendit</h3>
      <p>{t('已审批订单按实际未收金额生成一次性链接。财务核对银行实收后再核销。','Buat tautan sekali bayar sesuai sisa tagihan yang disetujui. Keuangan memeriksa dana masuk sebelum rekonsiliasi.')}</p>
    </header>
    {result&&!result.enabled&&<p className="xnd-note">{result.misconfigured?t('请管理员检查商户配置','Periksa konfigurasi Xendit'):
      t('尚未启用 Xendit。可以查看订单，线下收款照常使用。','Xendit belum aktif. Penerimaan bank tetap tersedia.')}</p>}
    {result?.mode==='test'&&<p className="xnd-note">{t('测试环境 · 请勿发送给客户，模拟付款不记入账本。','Mode uji · Jangan kirim kepada pelanggan. Pembayaran uji tidak dibukukan.')}</p>}
    {orderId&&<p>{t('仅当前订单','Pesanan ini saja')} · <a href="?page=wholesale&view=xendit">{t('查看全部订单','Lihat semua pesanan')}</a></p>}
    <form className="xnd-tools" onSubmit={e=>{e.preventDefault();clear();setPage(1);setQ(String(new FormData(e.currentTarget).get('q')||'').trim());refresh(n=>n+1)}}>
      {[['orders',t('待收订单','Tagihan')],['current',t('待处理','Perlu dicek')+' '+(result?.current??'')],['history',t('全部链接','Semua tautan')]].map(([v,title])=>
        <button key={v} type="button" aria-pressed={v===view} disabled={busy} onClick={()=>{clear();setView(v);setPage(1)}}>{title}</button>)}
      <input name="q" aria-label={t('搜索订单','Cari pesanan')} defaultValue={q} placeholder={t('订单号、客户','Pesanan, pelanggan')} maxLength={80}/>
      <button className="btn" disabled={busy}>{t('查询','Cari')}</button>
    </form>
    {error&&<p role="alert" className="xnd-note">{language==='zh'?error:'Periksa izin, pesanan dan status tautan sebelum mencoba lagi. Jangan tagih ulang.'}</p>}
    {notice&&<p role="status">{notice}</p>}
    {payment&&<div className="xnd-confirm" role="status">
      <strong>{payment.mode==='test'?'TEST · ':''}{payment.row.orderNo} · {payment.row.customer} · {money(payment.row.outstanding)}</strong>
      <span>{t('有效至','Berlaku hingga')} {stamp(payment.expiresAt)}</span>
      <input aria-label={t('支付链接','Tautan pembayaran')} readOnly value={payment.url} onFocus={e=>e.target.select()}/>
      <button type="button" className="btn" onClick={async()=>{try{await navigator.clipboard.writeText(payment.url);
        setNotice(t('已复制，请确认客户后再发送','Disalin. Periksa pelanggan sebelum mengirim.'))}
        catch{setNotice(t('请选中链接手动复制','Pilih tautan dan salin secara manual.'))}}}>{t('复制链接','Salin tautan')}</button>
    </div>}
    {!result&&!error&&<p role="status">{t('正在查询订单…','Memuat pesanan…')}</p>}
    {result&&!result.rows.length&&(orderId&&view==='orders'&&result.current?
      <button type="button" className="btn" onClick={()=>{clear();setView('current');setPage(1)}}>{t('查看本单待处理链接','Lihat tautan pesanan ini')}</button>
      :<p>{t('没有符合条件的记录','Tidak ada hasil')}</p>)}
    {result?.rows.map(row=><PaymentRow key={key+(row.link?.id||row.orderId)} row={row} busy={busy} mode={result.mode} run={run}/>)}
    {result&&(result.total>result.pageSize||page>1)&&<div className="xnd-tools">
      <button type="button" className="btn" disabled={page===1||busy} onClick={()=>{clear();setPage(page-1)}}>{t('上一页','Sebelumnya')}</button>
      <span>{page} / {Math.max(page,Math.ceil(result.total/result.pageSize))}</span>
      <button type="button" className="btn" disabled={busy||page*result.pageSize>=result.total} onClick={()=>{clear();setPage(page+1)}}>{t('下一页','Berikutnya')}</button>
    </div>}
  </section>;
}
