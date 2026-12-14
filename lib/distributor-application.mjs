import {partnerHeader,partnerFooter} from './distributor-brand.mjs';
import { ConflictError } from './atomic.mjs';
import { InquiryError, inquiryHash } from './website-inquiry-auth.mjs';
import { distributorApplicationSource, receiveWebsiteInquiry } from './website-leads.mjs';

const path = '/distributor/apply';
const channels = ['TikTok', 'Instagram', 'Shopee', 'YouTube', 'Facebook', 'Lainnya'];
const headers = {
  'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store', 'Referrer-Policy':'same-origin',
  'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const paths = {
  person: '<circle cx="12" cy="7" r="3.6"/><path d="M4.5 21v-2a6 6 0 0 1 6-6h3a6 6 0 0 1 6 6v2"/>',
  phone: '<path d="M7.3 3H4.7A1.7 1.7 0 0 0 3 4.9 18.8 18.8 0 0 0 19.1 21a1.7 1.7 0 0 0 1.9-1.7v-2.6a1.7 1.7 0 0 0-1.3-1.7l-3.2-.8a2 2 0 0 0-1.9.5L13 16.1a15 15 0 0 1-5.1-5.2l1.5-1.5a2 2 0 0 0 .4-1.9L9 4.3A1.7 1.7 0 0 0 7.3 3Z"/>',
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.7"/>',
  store: '<path d="M3.5 11v9.5h17V11M9 20.5v-6h6v6M2 8l2.5-5h15L22 8v1a3.33 3.33 0 0 1-6.66 0 3.34 3.34 0 0 1-6.68 0A3.33 3.33 0 0 1 2 9V8Z"/>',
  account: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5.5a2.75 2.75 0 0 0 5.5 0V12a9.5 9.5 0 1 0-3.9 7.7"/>',
  home: '<path d="m2 10 10-8 10 8m-17-2v13h14V8M10 21v-7h4v7"/>',
  arrow: '<path d="M3 12h17m-7-7 7 7-7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  factory: '<path d="M2 21V3h4l.75 9L14 7v5l8-5v14H2Zm4-5h2m3 0h2m3 0h2"/>',
  medal: '<circle cx="12" cy="9" r="7"/><path d="m7 14-1.5 8 6.5-3 6.5 3-1.5-8M9.4 9l1.7 1.7L15 7"/>',
  bag: '<path d="M4 7h16l1 14H3L4 7Zm4 3V6a4 4 0 1 1 8 0v4"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>'
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}

const intro = `<div class="intro">
  <img src="/distributor-assets/mitra-1248.webp"
    srcset="/distributor-assets/mitra-720.webp 720w, /distributor-assets/mitra-1248.webp 1248w"
    sizes="(max-width: 800px) min(100vw, 510px), (min-width: 1640px) 820px, 50vw"
    width="1248" height="1248" alt="Tas LOONG JUMP warna cokelat dan krem" fetchpriority="high">
  <div class="intro-copy">
    <p class="kicker">Program kemitraan</p>
    <h1>Tumbuh <em>bersama</em><br>LOONG JUMP</h1>
    <p class="lead">Tas dari pabrik kami di Yogyakarta.<br>Harga grosir mulai 1&nbsp;pcs.</p>
  </div>
  <small>Ilustrasi AI</small>
</div>`;

const benefits = `<section class="benefits" aria-label="Keunggulan LOONG JUMP" id="keunggulan">
  <div>${icon('factory')}<p><strong>Pabrik sendiri 1.000 m²</strong>Sleman, Yogyakarta</p></div>
  <div>${icon('medal')}<p><strong>35 tahun pengalaman</strong>Tim teknis pembuat tas mewah</p></div>
  <div>${icon('store')}<p><strong>300+ toko</strong>Sudah kami layani</p></div>
  <div>${icon('bag')}<p><strong>Harga grosir</strong>Mulai dari 1 pcs</p></div>
</section>`;

const process = `<section class="process" id="cara-bergabung" aria-labelledby="steps-title">
  <div><p class="kicker">Ruang mitra</p><h2 id="steps-title">Cara bergabung</h2></div>
  <ol>
    <li><strong>Isi data usaha</strong>Masukkan nomor WhatsApp aktif dan nama akun jualan atau toko Anda.</li>
    <li><strong>Verifikasi via WhatsApp</strong>Tim kami akan mengonfirmasi profil usaha dan alamat pengiriman Anda.</li>
    <li><strong>Aktifkan akun toko</strong>Setelah disetujui, gunakan tautan aktivasi untuk membuat kata sandi, melihat stok, dan memesan dari katalog grosir.</li>
  </ol>
</section>`;

const confirmation = `<section class="received" role="status" aria-labelledby="confirmation-title">
  <span class="check">${icon('check')}</span>
  <h2 id="confirmation-title">Pendaftaran diterima</h2>
  <p>Terima kasih sudah mendaftar. Tim LOONG JUMP akan menghubungi Anda melalui WhatsApp untuk memverifikasi profil usaha dan alamat pengiriman.</p>
  <p>Setelah disetujui, Anda akan menerima akun toko dan tautan aktivasi untuk membuat kata sandi.</p>
  <a class="primary" href="https://loongjump.com/#koleksi">Lihat koleksi tas ${icon('arrow')}</a>
</section>`;

function form(values, error) {
  const get = key => escape(values.get(key));
  const platforms = channels.map(c => `<option value="${c}"${values.get('channel')===c?' selected':''}>${c==='Lainnya'?'Toko fisik / lainnya':c}</option>`).join('');
  return `<form method="post" action="${path}" id="pendaftaran" aria-labelledby="form-title">
    <h2 id="form-title">Daftar sebagai mitra</h2>
    <p class="form-intro">Untuk pemilik toko, reseller, dan kreator di Indonesia.</p>
    ${error ? `<p class="error" role="alert" tabindex="-1" autofocus>${escape(error)}</p>` : ''}
    <div class="fields">
      <label class="wide">Nama lengkap
        <span class="control">${icon('person')}<input name="name" autocomplete="name" maxlength="100" required placeholder="Nama lengkap Anda" value="${get('name')}"></span>
      </label>
      <label>Nomor WhatsApp
        <span class="control">${icon('phone')}<input name="phone" type="tel" autocomplete="tel" placeholder="08… atau +62…" maxlength="30" required value="${get('phone')}"></span>
      </label>
      <label>Kota atau kabupaten
        <span class="control">${icon('pin')}<input name="city" autocomplete="address-level2" maxlength="100" required placeholder="Misalnya Bandung" value="${get('city')}"></span>
      </label>
      <label>Platform utama
        <span class="control">${icon('store')}<select required name="channel"><option value="">Pilih platform</option>${platforms}</select>${icon('down')}</span>
      </label>
      <label>Nama akun atau toko
        <span class="control">${icon('account')}<input name="account" maxlength="100" required placeholder="Akun atau toko" value="${get('account')}"></span>
      </label>
      <label class="wide">Alamat pengiriman
        <span class="control">${icon('home')}<input name="address" autocomplete="street-address" maxlength="600" required placeholder="Jalan, nomor, kecamatan, kode pos" value="${get('address')}"></span>
      </label>
    </div>
    <div hidden aria-hidden="true"><label>Situs Anda<input name="website" tabindex="-1" autocomplete="off"></label></div>
    <label class="consent"><input type="checkbox" name="consent" value="yes" required${values.get('consent')==='yes'?' checked':''}>Saya bersedia dihubungi melalui WhatsApp untuk verifikasi dan tindak lanjut pendaftaran.</label>
    <button class="primary" type="submit">Kirim pendaftaran ${icon('arrow')}</button>
  </form>`;
}

function page(request, {values=new URLSearchParams(), error='', received=false, status=200}={}) {
  const title = received ? 'Pendaftaran diterima' : 'Daftar mitra penjualan';
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · LOONG JUMP</title>
    <meta name="description" content="Bergabung sebagai mitra LOONG JUMP. Dapatkan harga grosir mulai 1 pcs langsung dari pabrik kami di Sleman, Yogyakarta.">
    <link rel="icon" href="/favicon.png">
    <link rel="stylesheet" href="/distributor-assets/brand.css?v=3">
    <link rel="stylesheet" href="/distributor-assets/application.css?v=5">
  </head><body>
    ${partnerHeader(true)}
    <main>
      <div class="application${received||error?' feedback':''}">${intro}${received ? confirmation : form(values,error)}</div>
      ${benefits}
      ${received ? '' : process}
    </main>
    ${partnerFooter}
  </body></html>`;
  return new Response(request.method==='HEAD'?null:html,{status,headers});
}

async function readForm(request) {
  const limit=8*1024;
  if(Number(request.headers.get('content-length'))>limit) throw new InquiryError(413,'Formulir terlalu besar.');
  const reader=request.body?.getReader(), decoder=new TextDecoder();
  if(!reader) throw new InquiryError(400,'Lengkapi formulir terlebih dahulu.');
  let raw='',size=0;
  for (;;) {
    const {done,value}=await reader.read();
    if(done) break;
    size+=value.byteLength;
    if(size>limit){await reader.cancel();throw new InquiryError(413,'Formulir terlalu besar.');}
    raw+=decoder.decode(value,{stream:true});
  }
  return new URLSearchParams(raw+decoder.decode());
}

function input(values,key,max,label) {
  const v=(values.get(key)||'').trim();
  if(!v || v.length>max || /[\x00-\x1f\x7f]/u.test(v)) throw new InquiryError(400,`Periksa isian ${label}.`);
  return v;
}

async function submit(db,values) {
  const name=input(values,'name',100,'nama lengkap'), city=input(values,'city',100,'kota');
  const rawPhone=input(values,'phone',30,'WhatsApp').replace(/[\s()-]/g,'');
  const phone=rawPhone.replace(/^(?:\+?62|0)/,'+62');
  if(!/^\+628\d{7,11}$/.test(phone)) throw new InquiryError(400,'Masukkan nomor WhatsApp Indonesia yang aktif (08… atau +62…).');
  const channel=values.get('channel'), account=input(values,'account',100,'nama akun atau toko');
  if(!channels.includes(channel)) throw new InquiryError(400,'Pilih platform utama.');
  if(values.get('consent')!=='yes') throw new InquiryError(400,'Konfirmasikan bahwa Anda bersedia dihubungi.');
  const address=values.has('address')?input(values,'address',600,'alamat pengiriman'):'';
  const normalizedAccount=account.normalize('NFKC').replace(/^@+/,'').trim().toLowerCase().replace(/\s+/g,' ');
  if(!normalizedAccount) throw new InquiryError(400,'Isi nama akun atau toko.');
  const externalId='MITRA-'+(await inquiryHash(JSON.stringify([phone,channel,normalizedAccount]))).slice(0,32);
  const find=()=>db.prepare('SELECT id FROM website_leads WHERE source=? AND external_id=?').bind(distributorApplicationSource,externalId).first();
  // A public retry may acknowledge the application, but cannot overwrite a profile under review.
  if(await find()) return;
  const now=new Date().toISOString();
  try {
    await receiveWebsiteInquiry(db,{
      schemaVersion:1, source:distributorApplicationSource, externalId, revision:1, createdAt:now, updatedAt:now,
      details:{topic:'Grosir',name,company:account,address,contactType:'WhatsApp',contact:phone,country:'ID',city,buyerType:'Mitra penjualan',
        customFields:{Platform:channel,Akun:account,'Persetujuan WhatsApp':'Ya'}}
    },distributorApplicationSource);
  } catch (err) {
    if(await find()) return;
    if(String(err).includes('distributor_application_limit')) throw new InquiryError(429,'Banyak pendaftaran sedang diproses. Coba lagi nanti.');
    throw err;
  }
}

export async function handleDistributorApplication(request,db) {
  const url=new URL(request.url);
  if(['GET','HEAD'].includes(request.method)) return page(request,{received:url.searchParams.get('received')==='1'});
  if(request.method!=='POST') return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD, POST'}});
  if(request.headers.get('origin')!==url.origin) return page(request,{status:403,error:'Buka halaman pendaftaran dan kirim kembali.'});
  if(request.headers.get('content-type')?.split(';')[0]!=='application/x-www-form-urlencoded') return page(request,{status:415,error:'Gunakan formulir pendaftaran.'});
  let values=new URLSearchParams();
  try {
    values=await readForm(request);
    if(!values.get('website')) await submit(db,values);
    return new Response(null,{status:303,headers:{...headers,Location:path+'?received=1'}});
  } catch(err) {
    if(err instanceof InquiryError) return page(request,{values,status:err.status,error:err.message});
    if(!(err instanceof ConflictError)) console.error('Distributor registration failed',err.name);
    return page(request,{values,status:503,error:'Pendaftaran belum tersimpan. Silakan coba lagi nanti.'});
  }
}
