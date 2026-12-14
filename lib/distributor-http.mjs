import {materialConfig} from './material-storage.mjs';
import {readMerchantMaterials,issueMerchantMaterial} from './distributor-materials.mjs';
import {partnerHeader,partnerBenefits,partnerFooter,chatIcon,guestStyles,partnerIntro,guestBenefits,icon} from './distributor-brand.mjs';
import {authenticateDistributor,distributorSession,sessionCookie,cookieToken,distHash,DistributorError} from './distributor-accounts.mjs';
import {distributorPayments,submitDistributorPayment} from './distributor-payments.mjs';
import {distributorServiceDesk,submitDistributorService,serviceForm} from './distributor-service.mjs';
import {distributorIdentity,distributorImage,distributorWorkspace,submitDistributorOrder} from './distributor-ordering.mjs';
import {WholesaleError} from './wholesale.mjs';
import {ConflictError} from './atomic.mjs';

const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
const json=(value,status=200)=>Response.json(value,{headers,status});
const page=hasSessionCookie=>`<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ruang Mitra · LOONG JUMP</title><link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/distributor-assets/brand.css?v=3"><link rel="stylesheet" href="/distributor-assets/ordering.css?v=9"><script defer src="/distributor-assets/ordering.js?v=9"></script><script defer src="/distributor-assets/service.js?v=2"></script><script defer src="/distributor-assets/payment.js?v=2"></script><script defer src="/distributor-assets/materials.js?v=1"></script><link rel="stylesheet" href="/distributor-assets/materials.css?v=1">
${guestStyles}</head>
<body class="portal-guest" data-guest="${!hasSessionCookie}">${partnerHeader()}<main>
<div id="welcome-entry">
  <div class="application">
    ${partnerIntro(true)}
    <div id="portal-access" class="login-panel">
      <p id="login-progress" role="status" hidden>Menyiapkan ruang mitra Anda…</p>
      <noscript>Aktifkan JavaScript untuk masuk dan memesan.</noscript>
      <form id="store-login" method="post" aria-labelledby="login-title" hidden>
        <h2 id="login-title">Selamat datang</h2>
        <p id="login-intro" class="form-intro">Masuk dengan akun toko Anda.</p>
        <p id="login-notice" class="error" role="alert"></p>
        <div class="fields">
          <label for="store-username">Akun toko
            <span class="control">${icon('store')}<input id="store-username" name="username" placeholder="Masukkan akun toko" required autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="60"></span>
          </label>
          <div>
            <div class="password-row">
              <label id="password-label" for="store-password">Kata sandi</label>
              <button id="password-help" type="button" aria-controls="activation-note" aria-expanded="false">Lupa kata sandi?</button>
            </div>
            <div class="control">
              ${icon('lock')}
              <input id="store-password" name="password" placeholder="Masukkan kata sandi" type="password" required minlength="12" maxlength="128" autocomplete="current-password">
              <button id="password-toggle" type="button" aria-label="Tampilkan kata sandi" aria-controls="store-password" aria-pressed="false">${icon('eye')}</button>
            </div>
            <p id="activation-note" hidden>Hubungi tim penjualan yang mengirim undangan Anda untuk meminta tautan aktivasi baru.</p>
          </div>
        </div>
        <button class="primary" type="submit"><span id="login-action">Masuk ke toko</span> ${icon('arrow')}</button>
        <p class="join-note" id="join-note">Belum jadi mitra? <a href="/distributor/apply">Daftar sekarang <span aria-hidden="true">↗</span></a></p>
      </form>
    </div>
  </div>
  ${guestBenefits}
</div>
<p id="notice" role="status" aria-live="polite"></p>
${partnerBenefits}
<section id="materials-library" hidden aria-labelledby="materials-title"><p class="eyebrow">RUANG KREASI MITRA</p><h2 id="materials-title">Materi produk untuk toko Anda</h2><p>Foto dan video siap pakai, sesuai SKU dan warna yang diizinkan untuk toko Anda.</p><label>Cari SKU atau judul<input id="materials-search" type="search" maxlength="80"></label><button id="materials-refresh" type="button">Cari / muat ulang</button><p id="materials-status" role="status"></p><div id="materials-grid"></div><div class="materials-pagination"><button id="materials-prev" type="button">Sebelumnya</button><button id="materials-next" type="button">Berikutnya</button></div></section><div id="workspace" hidden><div class="workspace-welcome"><div><p class="eyebrow">PARTNER SPACE / TOKO ANDA</p><h1>Senang bertemu Anda lagi<span>!</span></h1><p>Pilih produk, kelola pesanan, dan tumbuhkan toko Anda bersama kami.</p></div><a href="#catalog" class="text-action">Lihat koleksi <span aria-hidden="true">↓</span></a></div>
<div class="partner-overview"><section class="identity"><div><small>MITRA LOONG JUMP</small><h2 id="customer"></h2><p id="sales"></p></div><div class="delivery-address"><small>Alamat pengiriman</small><p id="address"></p></div></section>
<aside class="sales-card" aria-labelledby="sales-card-title"><span class="sales-avatar" aria-hidden="true">${chatIcon}</span><div><small>ADA YANG BISA KAMI BANTU?</small><h2 id="sales-card-title">Sales partner Anda</h2><p id="sales-contact-note">Hubungi sales untuk bantuan produk dan pesanan.</p></div><a id="sales-whatsapp" class="whatsapp-button" hidden target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${chatIcon} Chat via WhatsApp <span aria-hidden="true">↗</span></a><p id="sales-unavailable" class="sales-unavailable" hidden>Kontak WhatsApp sedang dilengkapi. Silakan gunakan kontak sales yang mengirim undangan Anda.</p></aside></div>
<nav class="workspace-shortcuts" aria-label="Akses cepat"><a href="#materials-library">Materi produk</a><a href="#catalog"><span aria-hidden="true">▦</span>Katalog &amp; stok</a><button type="button" data-desk="payment-desk"><span aria-hidden="true">↗</span>Bukti pembayaran</button><button type="button" data-desk="service-desk"><span aria-hidden="true">♡</span>Retur &amp; bantuan</button><a href="#order-history"><span aria-hidden="true">◷</span>Pesanan saya</a></nav>
<details id="service-desk"><summary>Retur, tukar barang &amp; status pengajuan</summary>
<p>Pilih barang yang sudah dikirim. Anda dapat mengajukan pengembalian dana atau penukaran dengan SKU yang sama.</p>
<button type="button" id="service-refresh">Perbarui status</button><p id="service-message" role="status" aria-live="polite"></p>
<form id="service-form" hidden><fieldset><label>Pesanan dan barang<select name="item" required></select></label>
<label>Jenis pengajuan<select name="kind"><option value="return">Retur dan pengembalian dana</option><option value="exchange">Tukar dengan SKU yang sama</option></select></label>
<label>Jumlah unit<input name="qty" type="number" min="1" step="1" required value="1"></label>
<label>Alasan<select name="reason"><option value="quality">Masalah kualitas produk</option><option value="wrong">Salah kirim</option><option value="description">Tidak sesuai deskripsi</option><option value="unwanted">Tidak jadi digunakan</option><option value="other">Lainnya</option></select></label>
<label>Jelaskan masalah<textarea name="description" required minlength="4" maxlength="2000" rows="3"></textarea></label>
<label>Foto atau video produk<input name="evidence" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" multiple required></label>
<small>1–3 berkas JPG, PNG, WebP, MP4, MOV atau WebM. Maks. 18 MB per berkas, total 20 MB termasuk formulir.</small>
<button type="submit">Kirim pengajuan</button></fieldset></form><h3>Riwayat pengajuan</h3><div id="service-history"></div></details>
<details id="payment-desk"><summary>Pembayaran &amp; unggah bukti transfer</summary><p>Bukti yang Anda unggah akan diperiksa oleh tim keuangan. Unggahan bukan konfirmasi dana diterima.</p><p id="payment-message" role="status"></p><form id="payment-form"><label>Pesanan<select name="orderNo" required></select></label><label>Jumlah transfer (IDR)<input name="amount" type="number" min="1" step="1" required></label><label>Nomor referensi bank<input name="reference" maxlength="160" required></label><label>Tanggal transfer<input name="businessDate" type="date" required></label><label>Foto atau PDF bukti transfer (maks. 10 MB)<input name="evidence" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" required></label><button>Kirim bukti untuk diperiksa</button></form><div id="payment-history"></div></details>
<div class="columns"><section id="catalog"><div class="section-heading"><div><p class="eyebrow">PILIHAN UNTUK TOKO ANDA</p><h2>Katalog produk</h2></div><span class="catalog-tag">Harga grosir mulai 1 pcs</span></div><label for="search">Cari SKU, nama, atau bahan</label><input id="search" type="search" autocomplete="off"><div id="products"></div>
<nav id="catalog-pages" aria-label="Halaman katalog" hidden><button type="button" id="prev">Sebelumnya</button><span id="page-number"></span><button type="button" id="next">Berikutnya</button></nav></section>
<section class="cart"><h2>Pesanan Anda</h2><div id="selection"></div><div class="total"><strong>Total</strong><strong id="total">Rp0</strong></div>
<p>Pembayaran sebelum pengiriman. Tim keuangan akan memeriksa pesanan dan mengonfirmasi ketersediaan stok.</p>
<button id="submit" disabled>Kirim pesanan</button></section></div>
<section id="order-history"><div class="history-title"><h2>Pesanan terakhir</h2><button id="refresh">Muat ulang</button></div><div id="history"></div></section></div>
<dialog id="product-dialog" aria-labelledby="detail-title"><div class="detail-head"><div><small id="detail-sku"></small><h2 id="detail-title"></h2></div><button type="button" id="close-detail" aria-label="Tutup detail produk">Tutup</button></div>
<div class="detail-layout"><div><div id="detail-photo" class="photo-frame"></div><div id="photo-nav" hidden><button type="button" id="prev-photo" aria-label="Foto sebelumnya">‹</button><span id="photo-count"></span><button type="button" id="next-photo" aria-label="Foto berikutnya">›</button></div></div>
<div><div id="detail-price"></div><button type="button" id="download-photo">Unduh foto produk</button><dl id="detail-specs"></dl><p id="detail-points"></p></div></div></dialog>
</main>${partnerFooter}<a id="floating-sales" class="floating-sales" hidden target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${chatIcon}<span>Tanya sales Anda</span><span aria-hidden="true">↗</span></a></body></html>`;

async function smallJson(request){
  const max=96*1024;
  if(Number(request.headers.get('content-length')||0)>max)throw new WholesaleError(413,'Pesanan terlalu besar.');
  const reader=request.body?.getReader();
  if(!reader)throw new WholesaleError(400,'Data pesanan kosong.');
  const decoder=new TextDecoder();let size=0,body='';
  for(;;){
    const {done,value}=await reader.read();if(done)break;
    size+=value.byteLength;
    if(size>max){await reader.cancel();throw new WholesaleError(413,'Pesanan terlalu besar.');}
    body+=decoder.decode(value,{stream:true});
  }
  try{return JSON.parse(body+decoder.decode());}catch{throw new WholesaleError(400,'Format pesanan tidak valid.');}
}

/** @param {Request} request @param {D1Database} db
 * @param {{get(key:string):Promise<{body:ReadableStream}|null>}} [bucket] */
export async function handleDistributor(request,db,bucket,materialsEnv={}){
  const url=new URL(request.url);
  if(url.pathname==='/distributor'&&['GET','HEAD'].includes(request.method)){
    let materialOrigin='';try{materialOrigin=materialConfig(materialsEnv).endpoint;}catch{}
    return new Response(request.method==='HEAD'?null:page(Boolean(cookieToken(request))),{headers:{...headers,'Content-Type':'text/html; charset=utf-8',
      'Content-Security-Policy':`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: ${materialOrigin}; media-src ${materialOrigin||"'none'"}; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`}});
  }
  if(url.pathname!=='/api/distributor'||!['GET','POST'].includes(request.method))return json({error:'Metode tidak tersedia.'},405);
  try{
    if(request.method==='POST'&&(request.headers.get('origin')!==url.origin||request.headers.get('content-type')?.split(';')[0]!== ((url.searchParams.has('service')||url.searchParams.has('payment'))?'multipart/form-data':'application/json')))return json({error:'Permintaan tidak valid.'},403);
    if(request.method==='POST'&&url.searchParams.get('auth')==='login'){
      const auth=await authenticateDistributor(db,await smallJson(request));
      return Response.json({store:auth.store,username:auth.username},{headers:{...headers,'Set-Cookie':sessionCookie(request,auth.token)}});
    }
    if(request.method==='POST'&&url.searchParams.get('auth')==='logout'){
      const token=cookieToken(request);if(token)await db.prepare('DELETE FROM distributor_sessions WHERE token_hash=?').bind(await distHash(token)).run();
      return Response.json({ok:true},{headers:{...headers,'Set-Cookie':sessionCookie(request)}});
    }
    const identity=request.headers.get('authorization')?await distributorIdentity(db,request.headers.get('authorization')):await distributorSession(db,request);
    if(url.searchParams.has('materials'))return json(request.method==='GET'?await readMerchantMaterials(db,request,materialsEnv):await issueMerchantMaterial(db,request,await smallJson(request),materialsEnv));
    if(identity.customer.access_mode==='materials'){
      if(request.method==='GET'&&![...url.searchParams.keys()].some(k=>k!=='store'))return json({accessMode:'materials',customer:{name:identity.customer.name},products:[],orders:[]});
      throw new DistributorError(403,'Akun ini hanya dapat mengakses materi produk.');
    }
    if(url.searchParams.has('payment'))return json(request.method==='GET'?await distributorPayments(db,identity):await submitDistributorPayment(db,bucket,identity,await serviceForm(request)));
    if(url.searchParams.has('service'))return json(request.method==='GET'?await distributorServiceDesk(db,identity):await submitDistributorService(db,bucket,identity,await serviceForm(request)));
    if(request.method==='GET'&&url.searchParams.has('photo')){
      const image=await distributorImage(db,bucket,url.searchParams.get('photo'));
      return new Response(image.body,{headers:{...headers,'Content-Type':image.type,'Content-Security-Policy':"default-src 'none'; sandbox"}});
    }
    if(request.method==='GET')return json(await distributorWorkspace(db,identity));
    return json(await submitDistributorOrder(db,identity,await smallJson(request)));
  }catch(error){
    if(error instanceof WholesaleError||error instanceof DistributorError){
      const message=/[\u3400-\u9fff]/u.test(error.message)?(error.status===400?'Periksa jumlah pesanan dan nilai total.':'Data berubah. Muat ulang dan periksa pesanan.'):error.message;
      return json({error:message},error.status);
    }
    if(error instanceof ConflictError && url.searchParams.has('service'))return json({error:'Data berubah atau layanan sedang sibuk. Muat ulang dan coba lagi.'},409);
    if(error instanceof ConflictError)return json({error:'Sistem sedang dalam pemeliharaan. Coba lagi nanti.'},503);
    console.error('Distributor request failed',error.name);
    return json({error:'Layanan belum tersedia. Coba lagi dengan pesanan yang sama.'},500);
  }
}
