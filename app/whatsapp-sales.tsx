'use client';
import {useEffect,useMemo,useState} from 'react';
import {useWholesaleLanguage} from './wholesale-language';
import {useVisibleRefresh} from './workspace-hooks';
import {priorities} from '../lib/whatsapp-priorities.mjs';
import {productImageUrl} from '../lib/product-images.mjs';
import {workspaceUrl} from '../lib/workspace-model.mjs';
import './whatsapp-sales.css';

type Row=Record<string,unknown>;
type Props={data:Row;startOrder:(seed:Row)=>void};
type Product={sku:string;name:string;available:number;stockStatus:string;price:{status:string;version:number;standardPrice:number}};
type Order={id:string;order_no:string;status:string};
type Contact={key:string;peer:string;name:string;customerId?:string;code?:string;leadId?:string;blocked?:string};
type ContactView=Contact&{receivable:number;purchases:number;last:string;days:number|null;bought:string[];available:string[];reason:string;tags:string[];lastQuote?:{at:number|null;source:string};script:string;orders:Order[]};
type Directory={today:string;contacts:Contact[];connected:boolean;canSend:boolean;template:string};
type Item={sku:string;qty:number;version:number;photoId:string;standardPrice:number};
type Packet={type:string;text:string;items?:Item[]};
type Event={kind:string;id:string;text:string;at:number;type?:string;status?:string;items?:Item[]};
type Thread={contact:Contact;consent:boolean;windowOpen:boolean;until:number;timeline:Event[]};
type Preview={packet:Packet;id:string;peer:string;canSend:boolean};
type Tr=(zh:string,id:string)=>string;
const trFor=(id:boolean):Tr=>(zh,bahasa)=>id?bahasa:zh;
const idr=(x:number)=>'Rp'+x.toLocaleString('id-ID');
const stamp=(at:number)=>new Date(at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'})+' WIB';
const reasonLabels=(t:Tr):Record<string,string>=>({
 waiting:t('待回复','Perlu balasan'),quoted:t('已报价未下单','Sudah ditawari, belum memesan'),due:t('有应收','Piutang'),
 lead:t('普通询盘','Prospek baru'),repeat:t('30 天未复购','≥30 hari'),stock:t('常购款有货','Stok tersedia'),blocked:t('待核对','Periksa'),other:t('其他','Lainnya')
});
async function load(path:string,options:RequestInit={}){
 const r=await fetch('/api/whatsapp'+path,{cache:'no-store',...options});
 const body=await r.json();
 if(!r.ok)throw Error(body.error||'WhatsApp 暂不可用 / Tidak tersedia');
 return body;
}
function useLoad<T>(path:string,version:number){
 const [state,setState]=useState<{path:string;version:number;data?:T;error?:string}>();
 useEffect(()=>{
  const ctrl=new AbortController();
  load(path,{signal:ctrl.signal}).then(data=>{if(!ctrl.signal.aborted)setState({path,version,data})})
   .catch(e=>{if(!ctrl.signal.aborted)setState({path,version,error:e.message})});
  return ()=>ctrl.abort();
 },[path,version]);
 return state?.path===path?state:undefined;
}

export default function WhatsAppSales({data,startOrder}:Props){
 const {language}=useWholesaleLanguage(),t=trFor(language==='id');
 const [version,refresh]=useState(0),[active,choose]=useState(''),[query,search]=useState(''),[filter,select]=useState('');
 const [saving,block]=useState(false);
 const result=useLoad<Directory>('',version),dir=result?.data;
 const products=(data.catalog as {products:Product[]}).products;
 const labels=reasonLabels(t);
 const contacts=useMemo<ContactView[]>(()=>dir?priorities(dir.contacts,data.orders,products,dir.today):[],[dir,data.orders,products]);
 const q=query.trim().toLowerCase();
 const shown=contacts.filter(c=>(!filter||c.tags.includes(filter))&&[c.name,c.code,c.peer].some(v=>v?.toLowerCase().includes(q)));
 const picked=shown.find(c=>c.key===active)||shown[0];
 return <section className="wa-sales panel">
  <header><div><h3>WhatsApp · {t('客户跟进','Tindak lanjut pelanggan')}</h3>
   {dir&&<p>{dir.canSend?t('每次发送前须核对收件人和内容','Periksa penerima dan isi sebelum mengirim'):
    dir.connected?t('仅接收消息，发送未启用','Hanya menerima pesan'):
     t('企业号码未接入，可整理客户和预览报价','Nomor bisnis belum terhubung. Pratinjau penawaran tersedia.')}</p>}</div>
   <button type="button" className="btn" disabled={saving} onClick={()=>refresh(v=>v+1)}>{t('刷新','Muat ulang')}</button></header>
  {result?.error?<p role="alert">{result.error}</p>:!dir?<p role="status">{t('正在读取…','Memuat…')}</p>:
   <div className="wa-layout">
    <aside><input type="search" aria-label={t('查找客户','Cari pelanggan')} placeholder={t('姓名、客户编号、电话','Nama, kode, nomor')} disabled={saving} value={query} onChange={e=>search(e.target.value)}/>
     <select aria-label={t('跟进优先级','Prioritas')} value={filter} disabled={saving} onChange={e=>select(e.target.value)}>
      <option value="">{t('全部客户与线索','Semua kontak')} · {contacts.length}</option>
      {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label} · {contacts.filter(c=>c.tags.includes(key)).length}</option>)}
     </select>
     <div className="wa-contacts">{shown.map(c=><button type="button" key={c.key} disabled={saving} aria-pressed={picked?.key===c.key} onClick={()=>choose(c.key)}>
      <strong>{c.name||'+'+c.peer}</strong><small>{c.code||'WhatsApp'} · {labels[filter||c.reason]}</small>
      {c.tags.includes('quoted')&&c.lastQuote?.at&&<small>{stamp(c.lastQuote.at)}</small>}</button>)}</div>
    </aside>
    {picked?<Conversation key={picked.key+':'+picked.peer} c={picked} products={products} t={t} startOrder={startOrder} dir={dir} saving={saving} block={block}
     directoryVersion={version} pin={()=>choose(picked.key)}/>:
     <p>{t('没有符合条件的印尼号码，请核对客户档案或询盘分配。','Periksa nomor Indonesia dan penugasan prospek.')}</p>}
   </div>}
 </section>
}

function Conversation({c,products,t,startOrder,dir,saving,block,directoryVersion,pin}:{c:ContactView;products:Product[];t:Tr;startOrder:Props['startOrder'];dir:Directory;saving:boolean;block:(b:boolean)=>void;directoryVersion:number;pin:()=>void}){
 const [version,refresh]=useState(0),[preview,setPreview]=useState<Preview|null>(null),[notice,say]=useState(''),[problem,report]=useState('');
 const [mode,change]=useState('message'),[message,write]=useState(c.script),[orderId,selectOrder]=useState('');
 const [search,query]=useState(''),[lines,select]=useState<Item[]>([]);
 const state=useLoad<Thread>('?key='+encodeURIComponent(c.key),version+directoryVersion);
 const h=state?.data?.contact.peer===c.peer?state.data:undefined;
 useVisibleRefresh(async()=>refresh(v=>v+1),30000,dir.connected&&!saving);
 const labels:Record<string,string>={
  inbound:t('客户','Pelanggan'),note:t('跟进记录','Catatan'),consent:t('已同意联系','Izin diberikan'),revoke:t('已退订','Berhenti'),
  draft:t('已交给订单草稿','Draf pesanan'),sending:t('发送中','Mengirim'),accepted:t('已受理','Diterima Meta'),
  sent:t('已发出','Terkirim'),delivered:t('已送达','Tersampaikan'),read:t('已读','Dibaca'),failed:t('发送失败','Gagal'),
  unknown:t('结果待查，勿重发','Periksa status, jangan kirim ulang')
 };
 const q=search.trim().toLowerCase();
 const available=products.filter(p=>p.stockStatus==='ready'&&p.available>0&&p.price.status==='published'&&
  !lines.some(l=>l.sku===p.sku)&&(p.sku+' '+p.name).toLowerCase().includes(q)).slice(0,30);
 async function act(payload:Row){
  if(saving)return;
  say('');report('');block(true);
  try{
   const response=await load('',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:c.key,peer:c.peer,...payload})});
   if(payload.action==='preview'){setPreview(response);return}
   if(response.seed){startOrder(response.seed);return}
   say(payload.action==='send'?t('已由 Meta 受理，请查看回执','Diterima Meta. Periksa status.') : t('已记录','Tersimpan'));
   setPreview(null);
   refresh(v=>v+1);
  }catch(error){
   report((error as Error).message);
   if(payload.action==='send'){setPreview(null);refresh(v=>v+1)}
  }finally{block(false)}
 }
 const draft=(id:string)=><form className="wa-inline" onSubmit={e=>{
  e.preventDefault();void act({action:'draft',id,text:new FormData(e.currentTarget).get('basis'),confirmed:true});
 }}>
  <input aria-label={t('客户确认依据','Bukti konfirmasi')} name="basis" required minLength={4} maxLength={250} placeholder={t('客户确认购买依据','Bukti persetujuan pembelian')}/>
  <button className="btn" disabled={saving}>{t('带入订单草稿','Buat draf pesanan')}</button>
 </form>;
 const orders=c.orders.filter(o=>['approved','packing','partial','completed'].includes(o.status));
 return <section className="wa-thread" onFocusCapture={pin}>
  <strong>{c.name||t('待核对','Periksa')} · +{c.peer}</strong>
  {c.lastQuote&&<p>{t('最近报价','Penawaran terakhir')} · {c.lastQuote.at?stamp(c.lastQuote.at):t('时间待核实','Waktu belum diketahui')} · {c.lastQuote.source==='lead'?t('询盘记录','Catatan prospek'):'WhatsApp'}
    {c.tags.includes('quoted')&&<> · <strong>{t('已报价未下单','Belum memesan')}</strong></>}</p>}
  {c.leadId&&<p><a href={workspaceUrl({page:'wholesale',view:'leads',entity:c.leadId})}>{t('查看询盘、分配负责人或转客户','Lihat prospek, tugaskan atau ubah ke pelanggan')} →</a></p>}
  {c.customerId&&<><p>{t('已成交','Pembelian')} {c.purchases} · {t('上次成交','Terakhir')} {c.last||'—'} · {t('已出库应收','Piutang')} {idr(c.receivable)}</p>
    {c.bought.length>0&&<p>{t('常购 SKU','SKU favorit')} · {c.bought.slice(0,4).join('、')}<br/>{t('目前可报价','Tersedia')} · {c.available.slice(0,4).join('、')||'—'}</p>}
    {!!c.orders.length&&<details><summary>{t('查看历史订单','Riwayat pesanan')}</summary>{c.orders.slice(0,10).map(o=><p key={o.id}><a href={workspaceUrl({page:'wholesale',view:'orders',entity:o.id})}>{o.order_no}</a></p>)}</details>}</>}
  {(state?.error||problem)&&<p role="alert">{state?.error||problem}</p>}{notice&&<p role="status">{notice}</p>}
  {state?.data&&!h&&<p role="alert">{t('联系号码已变化，请刷新客户列表','Nomor telah berubah. Muat ulang daftar pelanggan.')}</p>}
  {c.blocked&&<p role="alert">{c.blocked==='ambiguous'?t('多个客户共用号码，核对档案后再联系','Nomor bersama, periksa profil dahulu'):
   c.blocked==='closed'?t('询盘已关闭，如要继续跟进，请先在询盘中恢复','Prospek ditutup. Buka kembali untuk melanjutkan.'):
   c.blocked==='changed'?t('询盘号码与来信号码不同，需核对','Nomor prospek berbeda. Harap periksa.'):
   t('请管理员先分配询盘','Administrator perlu menugaskan prospek')}</p>}
  {h&&<>
   <div className="wa-timeline">{h.timeline.length===0?<p>{t('暂无沟通记录','Belum ada percakapan')}</p>:h.timeline.slice().reverse().map(e=>
     <div className="wa-event" key={e.id}>
      <small>{labels[e.status||e.kind]} · {stamp(e.at)}</small>
      <p>{e.text||'['+e.type+']'}</p>
      {e.items&&c.customerId&&!c.blocked&&<details><summary>{t('客户已确认购买','Pelanggan mengonfirmasi pesanan')}</summary>{draft(e.id)}</details>}
     </div>)}</div>
   {!c.blocked&&<fieldset disabled={saving}>
    <p>{h.consent?t('已记录授权','Izin tercatat'):t('尚未取得授权','Belum ada izin')} · {h.windowOpen?t('客服窗口截至','Layanan sampai')+' '+stamp(h.until):t('窗口外仅可发送核准模板','Di luar 24 jam, gunakan templat disetujui')}</p>
    <details><summary>{t('记录跟进或客户授权','Catat tindak lanjut atau persetujuan')}</summary>
     <form className="wa-inline" onSubmit={e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      void act({action:f.get('action'),text:f.get('basis'),confirmed:true});
     }}>
      <select name="action" aria-label={t('记录类型','Jenis catatan')}><option value="note">{t('跟进备注','Catatan')}</option>
       {dir.connected&&<><option value="consent">{t('客户已同意联系','Pelanggan mengizinkan kontak')}</option><option value="revoke">{t('客户已退订','Berhenti berlangganan')}</option></>}
      </select>
      <input name="basis" aria-label={t('跟进或授权依据','Bukti persetujuan')} placeholder={t('记录或授权凭据','Catatan atau bukti')} minLength={4} maxLength={500} required/>
      <button className="btn">{t('确认记录','Simpan')}</button>
     </form>
    </details>
    {!preview?<form onSubmit={e=>{e.preventDefault();void act({action:'preview',type:mode,text:message,items:lines,orderId})}}>
     <label>{t('发送内容','Isi pesan')}<select value={mode} onChange={e=>change(e.target.value)}>
      <option value="message">{t('印尼语跟进','Tindak lanjut')}</option><option value="quote">{t('带图报价','Penawaran dengan foto')}</option>
      {orders.length>0&&<option value="order">{t('订单通知','Status pesanan')}</option>}{dir.template&&<option value="template">{t('核准模板','Templat disetujui')}</option>}
     </select></label>
     {mode==='message'?<textarea lang="id" required maxLength={1000} aria-label={t('消息','Pesan')} rows={3} value={message} onChange={e=>write(e.target.value)}/>:
      mode==='template'?<p>{dir.template}</p>:mode==='order'?<select required value={orderId} onChange={e=>selectOrder(e.target.value)} aria-label={t('订单','Pesanan')}>
       <option value="">{t('请选择','Pilih')}</option>{orders.map(o=><option value={o.id} key={o.id}>{o.order_no}</option>)}</select>:
       <><input type="search" value={search} onChange={e=>query(e.target.value)} placeholder={t('查找有货且已核价 SKU','Cari SKU dengan harga dan stok')} aria-label="SKU"/>
        <select value="" disabled={lines.length>=15} aria-label={t('添加商品','Tambah produk')} onChange={e=>{
         const p=products.find(v=>v.sku===e.target.value);
         if(p){select([...lines,{sku:p.sku,qty:1,version:p.price.version,standardPrice:p.price.standardPrice,photoId:''}]);query('')}
        }}><option value="">{t('添加商品 · 最多 15 款','Tambah produk · maks. 15 SKU')}</option>
         {available.map(p=><option key={p.sku} value={p.sku}>{p.sku} · {idr(p.price.standardPrice)} · {p.available}</option>)}</select>
        {lines.map(l=><div className="wa-inline" key={l.sku}><span>{l.sku} · {idr(l.standardPrice)}</span>
         <input type="number" aria-label={l.sku} style={{maxWidth:88}} min={1} max={products.find(p=>p.sku===l.sku)?.available||0} required value={l.qty||''}
          onChange={e=>select(lines.map(v=>v===l?{...v,qty:Number(e.target.value)}:v))}/>
         <button type="button" className="btn" onClick={()=>select(lines.filter(v=>v!==l))}>{t('移除','Hapus')}</button></div>)}</>}
     <button className="btn primary" disabled={mode==='quote'&&!lines.length}>{t('预览','Pratinjau')}</button>
    </form>:<section className="wa-preview">
     <strong>{t('收件人','Penerima')} +{preview.peer}</strong>
     <p lang="id">{preview.packet.text}</p>
     {preview.packet.items?.map(r=><div key={r.sku} className="wa-inline">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img alt={r.sku} width="58" height="58" src={productImageUrl(r.photoId)}/>{r.sku} × {r.qty} · {idr(r.standardPrice)}
     </div>)}
     <button type="button" className="btn" onClick={()=>setPreview(null)}>{t('返回编辑','Ubah')}</button>
     {preview.canSend&&h.consent&&(h.windowOpen||preview.packet.type==='template')?<form onSubmit={e=>{e.preventDefault();void act({action:'send',id:preview.id,confirmed:true})}}>
      <label><input type="checkbox" required/> {t('已核对收件人、授权范围与内容','Penerima, izin dan isi sudah diperiksa')}</label>
      <button className="btn primary">{t('确认发送 WhatsApp','Kirim WhatsApp')}</button></form>:
      <p>{t('仅预览。请核对连接、授权和 24 小时窗口。','Pratinjau saja. Periksa koneksi, izin dan jendela 24 jam.')}</p>}
     {!!preview.packet.items&&c.customerId&&draft(preview.id)}
    </section>}
   </fieldset>}
  </>}
 </section>;
}
