'use client';
import {useEffect,useState,type FormEvent} from 'react';
import {useWholesaleLanguage} from './wholesale-language';
import './biteship.css';

type Route='warehouse'|'transfer'|'return';
type Item={id:string;sku:string;qty:number;unit_price:number;warehouse:number;back:number;transfer:number;location?:string};
type Order={id:string;version:number;day:string;no:string;name:string;contact:string;phone:string;address:string;city:string;warehouse:string;canBook:boolean;canReturn:boolean;items:Item[]};
type Option={id:string;price:number;name:string;duration:string};
type Booking={reference:string;environment:'test'|'live';orderId:string;no:string;month:string;route:Route;id:string|null;status:string;
  waybill:string|null;courier:string;service:string;estimate:number;cost:number|null;location:string;created:string;updated:string;
  registered:boolean;blocked:boolean;closed:boolean;priceChanged:boolean;pickup:string;employee:string;receipt:boolean;items:Item[]};
type Data={enabled:boolean;environment?:string;warning:string;booking:boolean;locations:{id:string;name:string;kind:string;postal:string}[];
  order:Order|null;orders:Order[];bookings:Booking[];more:boolean};
type Message=(zh:string,id:string)=>string;
type Props={month:string;orderId?:string};
const statuses:Record<string,[string,string]>={
  submitting:['待核对预约','Periksa pesanan'],unknown:['结果待核对，勿重复预约','Perlu verifikasi, jangan pesan ulang'],denied:['接口未授权','Izin API ditolak'],
  confirmed:['已生成订单','Pesanan dibuat'],scheduled:['已预约','Dijadwalkan'],allocated:['已分配快递员','Kurir ditugaskan'],
  picking_up:['前往取件','Menuju penjemputan'],picked:['已取件','Sudah dijemput'],in_transit:['运输中','Dalam perjalanan'],
  dropping_off:['派送中','Sedang diantar'],delivered:['承运商已妥投','Terkirim menurut kurir'],on_hold:['运输暂停','Pengiriman ditahan'],
  cancelled:['已取消','Dibatalkan'],rejected:['已拒绝','Ditolak'],disposed:['已处置','Dimusnahkan'],courier_not_found:['未分配到快递员','Kurir tidak ditemukan'],
  return_in_transit:['退回中','Dikembalikan'],returned:['退回寄件方','Kembali ke pengirim']
};
function useText(){
  const {language,money,stamp}=useWholesaleLanguage();
  const t:Message=(zh,id)=>language==='id'?id:zh;
  const labels={warehouse:t('仓库发货','Dari gudang'),transfer:t('仓外退货直转','Kirim langsung dari lokasi retur'),return:t('客户退货取件','Penjemputan retur')};
  return {t,labels,money,stamp};
}
async function api<T>(params:Record<string,string>,body?:object,signal?:AbortSignal):Promise<T>{
  const res=await fetch('/api/biteship?'+new URLSearchParams(params),{cache:'no-store',signal,
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const result=await res.json();
  if(!res.ok)throw new Error(result.error||'Biteship · '+res.status);
  return result;
}
const original=(orderId:string,month:string)=>'/?'+new URLSearchParams({page:'wholesale',view:'orders',entity:orderId,month});

export function BiteshipFill({orderId,transfer,onUse}:{orderId:string;transfer:boolean;onUse:(carrier:string,trackingNo:string,quantities:Record<string,string>)=>void}){
  const {t}=useText(),[note,setNote]=useState(''),[busy,setBusy]=useState(false);
  return <div className="bs-fill"><button className="btn" type="button" disabled={busy} onClick={async()=>{
    setBusy(true);setNote('');
    try{
      const data=await api<Data>({orderId});
      const matched=data.bookings.filter(b=>b.environment==='live'&&b.blocked&&b.waybill&&b.route===(transfer?'transfer':'warehouse')&&
        !['returned','return_in_transit','disposed','on_hold','courier_not_found'].includes(b.status));
      if(matched.length!==1||!data.order){setNote(t('没有唯一可用的正式运单，请核对预约记录。','Tidak ada satu resi aktif yang cocok. Periksa data Biteship.'));return}
      const [b]=matched;
      if(!b.items.every(i=>data.order?.items.some(r=>r.id===i.id&&i.qty<=(transfer?r.transfer:r.warehouse)))){
        setNote(t('数量已变化，请核对原订单和运单。','Jumlah berubah, periksa pesanan dan resi.'));return;
      }
      onUse(b.courier+' · '+b.service,b.waybill!,Object.fromEntries(data.order.items.map(i=>[i.id,String(b.items.find(v=>v.id===i.id)?.qty||0)])));
      setNote(t('已带入运单和数量，请核实实物交接后再提交。','Resi dan jumlah terisi. Periksa serah terima fisik sebelum menyimpan.'));
    }catch(e){setNote((e as Error).message)}finally{setBusy(false)}
  }}>{t('带入 Biteship 运单及数量','Isi resi dan jumlah dari Biteship')}</button>
  {note&&<small role="status">{note}</small>}</div>;
}
function Rates({data,reload}:{data:Data;reload:()=>void}){
  const {t,labels,money}=useText(),o=data.order;
  const [route,setRoute]=useState<Route>(o?.items.some(i=>i.warehouse>0)?'warehouse':o?.items.some(i=>i.transfer>0)?'transfer':'return');
  const [busy,setBusy]=useState(false),[result,setResult]=useState<{payload:object;rates:Option[]}|null>(null),[error,setError]=useState('');
  const [choice,setChoice]=useState('');
  const items=(o?.items||[]).map(i=>({...i,available:route==='return'?i.back:i[route]})).filter(i=>i.available>0);
  const points=data.locations.filter(l=>route==='return'?l.kind!=='handoff':route==='warehouse'?
    l.kind==='warehouse'&&(!o?.warehouse||o.warehouse===l.name):l.kind!=='warehouse'&&items.some(i=>i.location===l.name));
  const canBook=o&&data.booking&&(route==='return'?o.canReturn:o.canBook)&&
    !data.bookings.some(b=>b.route===route&&b.environment===data.environment&&b.blocked);
  const inquire=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    const payload={weight:Number(form.get('weight')),length:Number(form.get('length')),width:Number(form.get('width')),height:Number(form.get('height')),
      ...(o?{action:'quote',orderId:o.id,version:o.version,route,location:form.get('location'),postal:form.get('postal'),pickup:form.get('pickup'),
        items:items.map(i=>({id:i.id,qty:Number(form.get('qty-'+i.id))})).filter(i=>i.qty>0)}:
        {action:'estimate',origin:form.get('origin'),destination:form.get('destination'),value:Number(form.get('value'))})};
    setBusy(true);setError('');setResult(null);setChoice('');
    try{
      const {rates}=await api<{rates:Option[]}>({},payload);
      setResult({payload,rates});
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  };
  const selected=result?.rates.find(r=>r.id===choice);
  const book=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();if(!selected||!canBook||!result)return;
    setBusy(true);setError('');
    try{
      await api({},{...result.payload,action:'book',environment:data.environment,confirmed:true,choice:selected});
      reload();
    }catch(e){setResult(null);setError((e as Error).message+' · '+t('请刷新核对，勿重复预约','Muat ulang dahulu, jangan pesan ulang'))}
    finally{setBusy(false)}
  };
  return <section>
    <h4>{o?t('选择包裹及取件点','Paket dan lokasi penjemputan'):t('售前估算运费','Estimasi ongkir')}</h4>
    <form onSubmit={inquire} onChange={()=>{setResult(null);setChoice('');setError('')}}>
      <fieldset disabled={busy}>
        {o?<><label>{t('货物流向','Jenis pengiriman')}
          <select value={route} onChange={e=>setRoute(e.target.value as Route)}>
            {(Object.keys(labels) as Route[]).map(key=><option key={key} value={key}>{labels[key]}</option>)}
          </select></label>
          <div key={route}>
            <p>{o.contact} · {o.phone} · {o.address} · {o.city}</p>
            <div className="bs-fields">
              <label>{t('客户邮编','Kode pos pelanggan')}<input required name="postal" inputMode="numeric" pattern="[1-9][0-9]{4}" placeholder="12240"/></label>
              <label>{route==='return'?t('退回地点','Tujuan retur'):t('取件地点','Lokasi penjemputan')}
                <select name="location" required defaultValue={points.length===1?points[0].id:''}>
                  <option value="">{t('选择地点','Pilih lokasi')}</option>
                  {points.map(l=><option key={l.id} value={l.id}>{l.name} · {l.postal}</option>)}
                </select></label>
              <label>{t('预约时间（雅加达）','Jadwal (WIB)')}<input type="datetime-local" name="pickup"/></label>
            </div>
            {!points.length&&<p className="bs-warn">{t('没有匹配的核定收发地点，请核对仓库或仓外存放点。','Lokasi belum dipetakan. Periksa gudang atau lokasi penyimpanan retur.')}</p>}
            <p>{t('取件时间留空即尽快取件。填写一件包裹内的数量，不寄的商品填 0。','Kosongkan waktu untuk jemput segera. Masukkan jumlah per paket, isi 0 untuk SKU lainnya.')}</p>
            <div className="bs-fields">{items.map(i=><label key={i.id}>{i.sku} · {i.available} {route==='transfer'&&i.location}
              <input type="number" required name={'qty-'+i.id} min={0} max={i.available} defaultValue={route==='return'?0:i.available}/></label>)}</div>
            {!items.length&&<p className="bs-warn">{t('该流向暂无可寄商品。','Tidak ada produk untuk jenis pengiriman ini.')}</p>}
          </div>
        </>:<div className="bs-fields">
          <label>{t('发货邮编','Kode pos asal')}<input name="origin" inputMode="numeric" required pattern="[1-9][0-9]{4}"/></label>
          <label>{t('收货邮编','Kode pos tujuan')}<input name="destination" inputMode="numeric" required pattern="[1-9][0-9]{4}"/></label>
          <label>{t('包裹总货值','Total nilai paket')} · IDR<input type="number" required name="value" min={1}/></label>
        </div>}
        <div className="bs-fields">
          {[['weight',t('总重（克）','Berat (g)')],['length',t('长','Panjang')+' (cm)'],['width',t('宽','Lebar')+' (cm)'],['height',t('高','Tinggi')+' (cm)']].map(([name,label])=>
          <label key={name}>{label}<input type="number" name={name} min={1} required max={name==='weight'?1000000:1000}/></label>)}
        </div>
        <button className="btn" disabled={!data.enabled||!!o&&(!items.length||!points.length)}>{t('查询取件运费','Cek ongkir penjemputan')}</button>
      </fieldset>
    </form>
    {error&&<p role="alert" className="bs-warn">{error}</p>}
    {result&&<form onSubmit={book}>
      {!result.rates.length?<p>{t('当前邮编没有可用的取件服务。','Layanan penjemputan belum tersedia.')}</p>:<>
      <p>{t('预估运费按邮编及包装尺寸计算，最终按承运商回传核对。','Estimasi sesuai kode pos dan ukuran kemasan. Periksa biaya akhir dari kurir.')}</p>
      {result.rates.map(r=><label key={r.id} className="bs-option">{canBook&&<input type="radio" name="rate" disabled={busy} value={r.id} onChange={()=>setChoice(r.id)}/>}
        <b>{r.name}</b> <span>{r.duration}</span> <strong>{money(r.price)}</strong></label>)}
      {o&&!canBook&&<p>{t('仅查价。预约须开通服务，发货还需原单放行、派仓并完成打包。已有预约请在下方核对。','Hanya estimasi. Aktifkan layanan dan selesaikan izin keluar, penugasan gudang serta pengemasan. Periksa pesanan yang ada di bawah.')}</p>}
      {canBook&&selected&&<div key={selected.id}>
        <label className="bs-option"><input type="checkbox" required disabled={busy}/>
          {t('已核对收发地址、联系方式、包裹及取件时间，同意将必要资料交给承运商。','Alamat, kontak, paket dan jadwal sudah diperiksa. Data pengiriman dapat diteruskan ke kurir.')}</label>
        <button disabled={busy} className="btn primary">{data.environment==='live'?t('确认付费预约','Konfirmasi pemesanan berbayar'):t('提交测试预约','Kirim pesanan uji')} · {money(selected.price)}</button>
      </div>}</>}
    </form>}
  </section>;
}

function RecordCard({row:b,data,reload}:{row:Booking;data:Data;reload:()=>void}){
  const {t,labels,money,stamp}=useText();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const act=async(providerId?:string)=>{
    setBusy(true);setError('');
    try{
      await api({},{action:providerId?'recover':'refresh',reference:b.reference,providerId});
      reload();
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  };
  const enabled=data.enabled&&b.environment===data.environment;
  return <article className="bs-history">
    <div className="bs-line"><a href={original(b.orderId,b.month)}>{b.no} ↗</a><span>{labels[b.route]} · {b.location}</span>
      <strong>{b.environment==='test'&&t('测试 · ','Uji · ')}{statuses[b.status]?t(...statuses[b.status]):b.status}</strong></div>
    <p>{b.courier.toUpperCase()} · {b.service} · {t('运单号','Resi')} <b>{b.waybill||'—'}</b> · {t('取件','Jemput')} {b.pickup?b.pickup.replace('T',' ')+' WIB':t('尽快','Segera')}</p>
    <p>{b.items.map(i=>i.sku+' × '+i.qty).join(' / ')}</p>
    <p>{t('预估','Estimasi')} {money(b.estimate)} · {t('回传运费','Biaya dari kurir')} <b className={b.priceChanged?'bs-warn':''}>{b.cost===null?'—':money(b.cost)}</b>
      {b.priceChanged&&t(' · 差异待核',' · Periksa selisih')}</p>
    {b.closed&&b.blocked&&<p className="bs-warn">{t('原单已取消或驳回，请立即到承运商核实预约。','Pesanan asal dibatalkan atau ditolak. Segera periksa penjemputan dengan kurir.')}</p>}
    {b.environment==='live'&&b.blocked&&b.waybill&&<p>{b.route==='return'?
      t('实际收回后，在原单逐行验收，凭据填运单号。仓外留存与入仓要分开登记。','Setelah diterima, catat retur tiap baris di pesanan asal dengan nomor resi. Pisahkan stok luar dan masuk gudang.'):
      t('交接后，在原订单发货登记中带入运单和数量。','Setelah serah terima, isi resi dan jumlah saat mencatat pengiriman pada pesanan asal.')}</p>}
    {b.registered&&<p>{b.route==='return'?t('已关联退货实收','Retur diterima'):b.receipt?t('已登记客户收货','Penerimaan tercatat'):t('已关联发货，客户收货待确认','Pengiriman tercatat, konfirmasi penerimaan tertunda')}</p>}
    <small>{t('预约号','Referensi')} {b.reference} · {b.employee} · {stamp(b.created)}</small>
    <small>{t('外部订单','ID Biteship')} {b.id||'—'} · {t('最近核对','Terakhir dicek')} {b.updated?stamp(b.updated):'—'}</small>
    {enabled&&b.id&&<button type="button" className="btn" disabled={busy} onClick={()=>act()}>{t('查询承运商状态','Periksa status kurir')}</button>}
    {enabled&&!b.id&&b.blocked&&<form className="bs-line" onSubmit={e=>{e.preventDefault();void act(String(new FormData(e.currentTarget).get('providerId')||'').trim())}}>
      <label>{t('按预约号核对后补填 Biteship 订单 ID','Cocokkan referensi lalu isi ID Biteship')}<input name="providerId" required maxLength={120}/></label>
      <button disabled={busy} className="btn">{t('核对后关联','Verifikasi & tautkan')}</button>
    </form>}
    {error&&<p role="alert" className="bs-warn">{error}</p>}
  </article>;
}

export default function Biteship({month,orderId=''}:Props){
  const {t}=useText();
  const [selected,select]=useState(orderId),[q,search]=useState(''),[index,setIndex]=useState(0);
  const [state,setState]=useState<{key:string;data?:Data;error?:string}|null>(null);
  const key=JSON.stringify([month,selected,q,index]);
  const reload=()=>setIndex(x=>x+1);
  useEffect(()=>{
    const ctl=new AbortController();
    api<Data>({month,q,orderId:selected},undefined,ctl.signal)
      .then(data=>{if(!ctl.signal.aborted)setState({key,data})})
      .catch(err=>{if(!ctl.signal.aborted)setState({key,error:err.message})});
    return ()=>ctl.abort();
  },[month,q,key,selected]);
  const fresh=state?.key===key,data=fresh?state?.data:null;
  return <section className="panel bs-logistics">
    <div className="bs-line"><h3>{t('印尼物流','Pengiriman Indonesia')} · Biteship</h3>
      {selected&&<button type="button" className="btn" onClick={()=>select('')}>{t('返回列表','Kembali ke daftar')}</button>}
      <button type="button" className="btn" onClick={reload}>{t('刷新','Muat ulang')}</button></div>
    {!fresh&&<p role="status">{t('正在读取订单…','Memuat pesanan…')}</p>}
    {fresh&&state?.error&&<p role="alert" className="bs-warn">{state.error}</p>}
    {data&&<>
      <p>{data.warning||(!data.enabled?t('尚未启用 Biteship。请继续从原订单登记物流。','Biteship belum aktif. Catat pengiriman melalui pesanan asal.'):
        data.environment==='live'?t('正式环境，确认预约将向承运商下单并可能扣费。','Mode produksi. Konfirmasi akan memesan kurir dan dapat dikenai biaya.'):
        t('测试环境，测试运单不能作为真实交接依据。','Mode uji. Resi uji tidak berlaku untuk serah terima nyata.'))}</p>
      {data.order?<div className="bs-line"><strong>{data.order.no} · {data.order.name}</strong>
        <a href={original(data.order.id,data.order.day.slice(0,7))}>{t('查看原单','Lihat pesanan')} ↗</a>
      </div>:<>
        <form className="bs-line" onSubmit={e=>{e.preventDefault();search(String(new FormData(e.currentTarget).get('query')||'').trim())}}>
          <label>{month} · {t('订单或客户','Pesanan atau pelanggan')}<input name="query" maxLength={100} defaultValue={q}/></label>
          <button className="btn">{t('搜索','Cari')}</button>
        </form>
        <label>{t('选择订单查价、预约或办理退货','Pilih pesanan untuk cek ongkir, jemput atau retur')}
          <select defaultValue="" onChange={e=>select(e.target.value)}><option value="">{t('请选择订单','Pilih pesanan')}</option>
            {data.orders.map(r=><option key={r.id} value={r.id}>{r.no} · {r.name} · {r.day}</option>)}
          </select>
        </label>
      </>}
      {data.enabled&&<Rates data={data} key={key} reload={reload}/>}
      <h4>{t('运单与费用依据','Resi dan bukti biaya')} · {data.bookings.length}</h4>
      <p>{t('包含跨月未结束的预约。物流状态和费用供核对，交接、收货和入账仍在原业务办理。','Termasuk pengiriman aktif lintas bulan. Catat serah terima, penerimaan dan biaya pada dokumen asal.')}</p>
      {data.more&&<p>{t('每组最多展示 100 条，请按订单号筛选。','Maksimal 100 per daftar. Cari nomor pesanan.')}</p>}
      {data.bookings.map(b=><RecordCard key={b.reference} row={b} data={data} reload={reload}/>)}
    </>}
  </section>;
}
