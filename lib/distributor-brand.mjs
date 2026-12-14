export const partnerBenefits=`<div class="partner-benefits" aria-label="Keunggulan mitra">
 <div><span class="benefit-icon" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M5 26V13l8-7 8 7v13M13 6v20M21 14l6 4v8H5M9 17h1m7 0h1m6 4h1"/><path d="M9 26v-5h8v5"/></svg></span><p><strong>Pabrik lokal Indonesia</strong><small>Dekat dengan bisnis Anda.</small></p></div>
 <div><span class="benefit-number">35</span><p><strong>Tahun pengalaman</strong><small>Dalam pembuatan produk mewah.</small></p></div>
 <div><span class="benefit-number">1</span><p><strong>Harga grosir, mulai 1 pcs</strong><small>Mulai kecil. Tumbuh bersama.</small></p></div>
</div>`;
export function partnerHeader(application=false){return `<header class="partner-header"><a class="partner-brand" href="/distributor" aria-label="LOONG JUMP Mitra"><img src="/loong-jump-logo-black.png" alt="LOONG JUMP" width="126" height="55"><span>PARTNER SPACE</span></a><nav aria-label="Navigasi mitra"><span class="locale"><i aria-hidden="true"></i>Indonesia</span>${application?'<a class="header-link" href="/distributor">Sudah jadi mitra? <b>Masuk ↗</b></a>':'<a class="apply-link" href="/distributor/apply">Jadi mitra kami <span aria-hidden="true">↗</span></a><button id="logout" class="quiet-button" type="button" hidden>Keluar</button>'}</nav></header>`;}
export const partnerFooter='<footer class="partner-footer"><span>LOONG JUMP · Tumbuh bersama, melangkah lebih jauh.</span><span>Indonesia · Ruang mitra</span></footer>';
export const chatIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 11.5a8 8 0 0 1-8 8 9 9 0 0 1-3.5-.7L4 20l1.2-4.5A8 8 0 1 1 20 11.5Z"/><path d="M8 11h.01M12 11h.01M16 11h.01" stroke-width="2.8" stroke-linecap="round"/></svg>';


export const guestStyles = '<link rel="stylesheet" href="/distributor-assets/application.css?v=6">';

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
  lock: '<rect x="4.5" y="10" width="15" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 5v2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M3 3l18 18"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>'
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}

export const partnerIntro = (login = false) => `<div class="intro">
  <img src="/distributor-assets/mitra-1248.webp"
    srcset="/distributor-assets/mitra-720.webp 720w, /distributor-assets/mitra-1248.webp 1248w"
    sizes="(max-width: 800px) ${login ? 'min(64vw, 420px)' : 'min(100vw, 510px)'}, (min-width: 1640px) 820px, 50vw"
    width="1248" height="1248" alt="Tas LOONG JUMP warna cokelat dan krem" ${login ? 'loading="lazy"' : 'fetchpriority="high"'}>
  <div class="intro-copy">
    <p class="kicker">${login ? 'Ruang mitra' : 'Program kemitraan'}</p>
    <h1>Tumbuh <em>bersama</em><br>LOONG JUMP</h1>
    <p class="lead">Tas dari pabrik kami di Yogyakarta.<br>Harga grosir mulai 1&nbsp;pcs.</p>
  </div>
  <small>Ilustrasi AI</small>
</div>`;

export const guestBenefits = `<section class="benefits" aria-label="Keunggulan LOONG JUMP" id="keunggulan">
  <div>${icon('factory')}<p><strong>Pabrik sendiri 1.000 m²</strong>Sleman, Yogyakarta</p></div>
  <div>${icon('medal')}<p><strong>35 tahun pengalaman</strong>Tim teknis pembuat tas mewah</p></div>
  <div>${icon('store')}<p><strong>300+ toko</strong>Sudah kami layani</p></div>
  <div>${icon('bag')}<p><strong>Harga grosir</strong>Mulai dari 1 pcs</p></div>
</section>`;
