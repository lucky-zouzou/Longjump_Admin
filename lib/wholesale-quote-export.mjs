// Browser-only. Load the spreadsheet and image encoders on demand.
import {zipSync} from 'fflate';
import {productImageUrl} from './product-images.mjs';
import {quoteWorkbook} from './wholesale-quote-workbook.mjs';
import {selectedQuote, withQuotePhotos} from './wholesale-quote.mjs';

function surface(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', {alpha:false});
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  return ctx;
}
async function jpeg(ctx) {
  const blob = await new Promise((resolve,reject) => ctx.canvas.toBlob(
    value => value ? resolve(value) : reject(new Error('jpeg')), 'image/jpeg', 0.91));
  return new Uint8Array(await blob.arrayBuffer());
}

// Same-origin, authenticated reads only. Normalize WebP, transparency, aspect ratio and EXIF for Excel.
async function loadPhoto(id, sku, signal, maxSize) {
  try {
    const response = await fetch(productImageUrl(id), {
      signal:AbortSignal.any([signal, AbortSignal.timeout(20000)]), redirect:'error'
    });
    if (!response.ok) throw new Error('photo');
    const file = await response.blob();
    if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('photo');
    const image = await createImageBitmap(file);
    try {
      const size = Math.min(maxSize, Math.max(image.width, image.height)), ctx = surface(size, size);
      const scale = size / Math.max(image.width, image.height);
      const w = image.width*scale, h = image.height*scale;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, (size-w)/2, (size-h)/2, w, h);
      return await jpeg(ctx);
    } finally { image.close(); }
  } catch {
    throw Object.assign(new Error('photo'), {sku});
  }
}

const humanName = (sku, i) => String(i+1).padStart(3,'0') + '-' +
  sku.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0,100) + '.jpg';

async function quoteImage(rows, {language, date}, page, pages, logo) {
  const id = language === 'id', width = 1200, rowHeight = 230;
  const ctx = surface(width, 188 + rowHeight*rows.length + 68);
  const text = (value, x, y, size, color, maxWidth, weight = 500, align = 'left') => {
    ctx.font = weight+' '+size+'px system-ui, sans-serif';
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(value, x, y, maxWidth);
  };
  // Wrap long variant codes and names without truncating the distinguishing suffix.
  const lines = (value, font, limit) => {
    ctx.font = font+' system-ui, sans-serif';
    const chunks = [''];
    for (const token of value.match(/[A-Za-z0-9]+|./gu) ?? []) {
      const last = chunks.length-1;
      if (chunks[last] && chunks.length<limit && ctx.measureText(chunks[last]+token).width>485)
        chunks.push(token.trimStart());
      else chunks[last]+=token;
    }
    return chunks;
  };
  ctx.fillStyle = '#163d36';
  ctx.fillRect(0, 0, width, 164);
  if (logo) ctx.drawImage(logo, 48, 33, 196, 98);
  else text('LOONG JUMP', 48, 94, 30, '#fff', 220, 700);
  text(id?'Penawaran Harga':'商品报价单', 1152, 77, 48, '#fff', 815, 700, 'right');
  text((id?'Tanggal  ':'报价日期  ')+date, 1152, 124, 28, '#c7e2dc', 760, 500, 'right');
  for (const [i, row] of rows.entries()) {
    const top = 188+i*rowHeight;
    if (row.photo) {
      const image = await createImageBitmap(new Blob([row.photo], {type:'image/jpeg'}));
      try { ctx.drawImage(image, 48, top+13, 200, 200); } finally { image.close(); }
    } else {
      ctx.fillStyle = '#f1f5f3';
      ctx.fillRect(48, top+13, 200, 200);
      text(id?'Foto belum tersedia':'暂无图片', 148, top+121, 24, '#526d64', 180, 500, 'center');
    }
    const skuLines = lines(row.sku, '700 36px', 2);
    const nameLines = lines(row.name || '—', '500 32px', 3);
    const first = top+94-(skuLines.length-1)*20-(nameLines.length-1)*17;
    skuLines.forEach((line,n)=>text(line,285,first+n*38,36,'#183832',485,700));
    nameLines.forEach((line,n)=>text(line,285,first+54+(skuLines.length-1)*38+n*34,32,'#526c65',485));
    const price = 'IDR '+row.standardPrice.toLocaleString(id?'id-ID':'zh-CN');
    text(price, 1152, top+94, 42, '#116958', 355, 700, 'right');
    const validity = row.validUntil ? (id?'Berlaku s.d. ':'有效至 ')+row.validUntil : (id?'Tanpa batas waktu':'长期有效');
    text(validity, 1152, top+148, 26, '#526c65', 350, 500, 'right');
    ctx.fillStyle = '#d9e6e1';
    ctx.fillRect(48, top+rowHeight-1, 1104, 2);
  }
  text(id?'Harga satuan dalam IDR':'单价以印尼盾计', 48, ctx.canvas.height-25, 24, '#536f66', 860);
  text(page+' / '+pages, 1152, ctx.canvas.height-25, 24, '#536f66', 200, 600, 'right');
  return jpeg(ctx);
}

async function quotePictures(rows, options, signal) {
  const perPage = 8, pages = Math.ceil(rows.length/perPage), files = {};
  const logo = await fetch('/loong-jump-logo-white.png',{signal:AbortSignal.any([signal,AbortSignal.timeout(4000)])})
    .then(r=>r.blob()).then(blob=>createImageBitmap(blob)).catch(()=>null);
  try {
    for (let i = 0; i < pages; i++) {
      signal.throwIfAborted();
      const page = await quoteImage(rows.slice(i*perPage, (i+1)*perPage), options, i+1, pages, logo);
      if (pages === 1) return {extension:'jpg', bytes:page};
      files['LOONG-JUMP-'+String(i+1).padStart(3,'0')+'.jpg'] = page;
    }
    return {extension:'zip', bytes:zipSync(files,{level:0})};
  } finally { logo?.close(); }
}

export function quotePackage(rows, options, name) {
  const files = {[name+'.xlsx']:quoteWorkbook(rows, options)};
  rows.forEach(({sku,photo},i)=>{ if (photo) files['SKU/'+humanName(sku,i)] = photo; });
  return zipSync(files,{level:0});
}

async function snapshotFor(selected, actorId, signal) {
  const response = await fetch('/api/wholesale?view=quote', {
    cache:'no-store', signal:AbortSignal.any([signal, AbortSignal.timeout(15000)])
  });
  if (!response.ok) throw new Error('quote_unavailable');
  const snapshot = await response.json();
  return {date:snapshot.date, ...selectedQuote(snapshot, selected, actorId)};
}

export async function exportCustomerQuote({actorId, selected, language, format, signal, confirmMissing, progress}) {
  const start = Date.now();
  const {date, rows, changed} = await snapshotFor(selected, actorId, signal);
  if (changed.length) return {changed};
  const missing = rows.filter(row=>!row.photoId).map(row=>row.sku);
  if (missing.length && !confirmMissing(missing)) return null;
  const items = await withQuotePhotos(rows, (id,sku)=>loadPhoto(id,sku,signal,format==='bundle'?1200:480), progress, signal);
  signal.throwIfAborted();
  const name = 'LOONG-JUMP_'+(language==='id'?'Penawaran-Harga':'商品报价单')+'_'+date;
  const options = {date,language};
  const {extension, bytes} = format==='jpg' ? await quotePictures(items,options,signal) :
    format==='bundle' ? {extension:'zip',bytes:quotePackage(items,options,name)} :
    {extension:'xlsx',bytes:quoteWorkbook(items,options)};
  // For slow downloads, catch changes (including a replaced photo) before handing off the file.
  if (Date.now()-start>15000) {
    const now = await snapshotFor(selected, actorId, signal);
    if (now.changed.length) return {changed:now.changed};
    if (now.date!==date || now.rows.some((p,i)=>p.photoId!==rows[i].photoId || p.name!==rows[i].name))
      throw new Error('quote_unavailable');
  }
  signal.throwIfAborted();
  const type = {xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', jpg:'image/jpeg', zip:'application/zip'}[extension];
  const url = URL.createObjectURL(new Blob([bytes], {type}));
  const a = document.createElement('a');
  a.href = url;
  a.download = name+'.'+extension;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
  return {count:items.length, missing:missing.length, extension};
}
