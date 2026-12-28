import {executionActor} from './execution-access.mjs';
import {financeMode} from './finance-scope.mjs';
import {localDay} from './promotion-model.mjs';
import {currentInventory,planningInventory} from './qianyi-inventory-view.mjs';
import {canWholesale} from './wholesale.mjs';
import {publicPrice,stockForSku} from './wholesale-catalog.mjs';
import {wholesaleMoney} from './wholesale-i18n.mjs';
import {canQuote} from './wholesale-quote.mjs';

// The client can carry a SKU across turns, never a price, version or access decision.
export const validWholesaleSku=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9 _./-]{0,99}$/i.test(value)&&value.trim()===value;
const pricing=/批发价|价格|报价|标准价|最低价|底价|核价|多少钱|能报|报多少|有价|没价|无价|有效期|到期|过期|\bharga(?:nya)?\b|berlaku|kedaluwarsa/i;
const salesMetric=/销售额|销量|业绩|销售收入|回款|卖了|卖出|卖掉|卖得|成交额|利润|广告费|成本|(?:本月|上月|今天|昨天|本周|上周|最近).{0,20}卖|penjualan|terjual|omzet/i;
const stocked=/有货|有库存|可接单|现货|\bstok(?:nya)?\b/i;
const missing=/未核价|待核价|未报价|无价|没价|(?:无|没|缺|未|看不到|没有).{0,5}(?:报价|价格|批发价)|(?:报价|价格).{0,2}(?:未核实|失效|过期|停用)|(?:belum|tanpa|tidak|nggak ada).{0,18}harga|harga(?:nya)?\s+(?:tidak|belum)/i;
const followUp=/^(?:那?(?:这款|这个|它|这件)?(?:现在|的)?(?:还有效|有报价|为什么没价|什么时候到期|过期|有效期|有效到什么时候|标准价|批发价|报价|价格|多少钱)(?:是多少|多久|多少|多少钱)?[呢吗]?|(?:berapa )?harga(?:nya| ini)?|(?:masih )?berlaku(?: sampai kapan)?|sampai kapan)$/i;
function requestedSkus(q){
  // Quoting a SKU allows embedded spaces. Never select the closest colour/size.
  const codes=[];
  const rest=q.replace(/["“「]([a-z0-9][a-z0-9 _./-]{0,99})["”」]/gi,(_,sku)=>{codes.push(sku);return ' ';});
  for(const [code] of rest.matchAll(/\b[a-z0-9]+(?:[-_./][a-z0-9]+)+\b/gi)){
    if(!/^\d{4}-\d\d-\d\d$/.test(code))codes.push(code);
  }
  if(!codes.length){
    const sku=q.match(/\bsku\s*[:#]?\s*([a-z0-9]*\d[a-z0-9]*)\b/i)?.[1];
    if(sku)codes.push(sku);
  }
  return [...new Set(codes)];
}

// Only project customer-facing price fields. Avoid loading costs, floor prices,
// customer-specific exceptions, orders or previous versions into an answer.
async function quotes(db,sku,date){
  const rows=await db.prepare('SELECT s.sku,p.status,p.version,p.standard_price,p.valid_until FROM sku_settings s '+
    'LEFT JOIN wholesale_prices p ON p.sku=s.sku AND p.version=(SELECT MAX(v.version) FROM wholesale_prices v WHERE v.sku=s.sku) '+
    (sku?'WHERE s.sku=? COLLATE NOCASE':'ORDER BY s.sku')).bind(...(sku?[sku]:[])).all();
  if(rows.success===false)throw Error('wholesale_price_unavailable');
  return rows.results.map(row=>({sku:row.sku,price:publicPrice(row.version?row:null,date)}));
}

async function stockGaps(db,date,id,time){
  const [products,balances]=await Promise.all([quotes(db,'',date),db.prepare(
    "SELECT site,channel,sku,qty,reserved_qty FROM inventory_balances WHERE site='印尼' AND channel IN ('TikTok','Shopee')"
  ).all()]);
  if(balances.success===false)throw Error('wholesale_stock_unavailable');
  const bySku=new Map();
  for(const row of await currentInventory(db,balances.results)){
    if(!bySku.has(row.sku))bySku.set(row.sku,[]);
    bySku.get(row.sku).push(planningInventory(row,time));
  }
  const gaps=[];
  let unknown=0,stale=0;
  for(const product of products){
    if(canQuote(product,date))continue;
    const rows=bySku.get(product.sku)||[];
    if(rows.some(r=>r.quotaStale))stale++;
    const stock=stockForSku(rows,product.sku,time);
    if(stock.available==null)unknown++;
    else if(stock.available>0)gaps.push(product.sku);
  }
  const list=gaps.slice(0,10).join(', ')+(gaps.length>10?' …':'');
  const uncertain=!gaps.length&&unknown>0;
  const answer=id?[
    uncertain?'Jumlah SKU dengan stok tanpa harga grosir aktif belum dapat dipastikan.':
      'Dari stok terverifikasi di Indonesia, '+gaps.length+' SKU siap dipesan tanpa harga grosir yang berlaku.',
    list,unknown?'Stok '+unknown+' SKU lain tanpa harga belum terverifikasi dan tidak dihitung.':'',
    stale?'Data alokasi Qianyi untuk '+stale+' SKU sudah kedaluwarsa. Periksa sinkronisasi.':'',
    'Di katalog, pilih “Semua produk” lalu filter “Stok ada, harga belum aktif”.'
  ]:[
    uncertain?'印尼有货无有效报价的 SKU 数量暂时无法确认。':
      '按印尼已核实库存，有 '+gaps.length+' 个 SKU 有可接单库存，但没有有效批发报价。',
    list,unknown?(uncertain?'有 ':'另有 ')+unknown+' 个无有效报价的 SKU 库存待核实，未计入。':'',
    stale?'其中 '+stale+' 个 SKU 的千易份额已过期，请先核对同步时间。':'',
    '在「全部商品」筛选「有货无有效报价」可查看完整清单。'
  ];
  const questions=gaps.filter(validWholesaleSku).slice(0,3).map(sku=>id?'Cek harga SKU “'+sku+'”':'查 SKU “'+sku+'” 批发价');
  return {answer:answer.filter(Boolean).join('\n'),questions};
}

export async function answerWholesale(db,actor,question,now=new Date().toISOString(),previousSku=''){
  const q=question.normalize('NFKC').trim().replace(/[‐‑–]/g,'-');
  if(salesMetric.test(q)&&!/(?:报价|批发价|核价|harga)/i.test(q))return null;
  const id=!/[\u4e00-\u9fff]/.test(q);
  const codes=requestedSkus(q);
  const short=q.replace(/[,、。?!.]/g,'').trim();
  const follow=!codes.length&&validWholesaleSku(previousSku)&&followUp.test(id?short:short.replace(/\s/g,''));
  const aggregate=!codes.length&&stocked.test(q)&&missing.test(q)&&!/为什么|怎么|如何|kenapa|bagaimana/i.test(q);
  if(!aggregate&&!follow&&!(codes.length&&(pricing.test(q)||missing.test(q))))return null;
  const base={source:'ledger',intent:'live',guide:null,notice:''};
  const denied={...base,ledger:null,answer:id?'Akun ini tidak dapat melihat harga grosir Indonesia.':'当前账号没有印尼线下批发报价读取权限。'};
  if(!actor?.id||actor.financeMode==='scoped'||(actor.role!=='海运'&&!canWholesale(actor)))return denied;
  try{
    const current=await executionActor(db,actor);
    if(!canWholesale(current)||await financeMode(db,current)==='scoped')return denied;
  }catch(error){if(error.status===403)return denied;throw error;}
  const ledger={page:'wholesale',view:'catalog',label:id?'Buka katalog grosir':'查看库存与批发报价'};
  const reply={...base,ledger};
  if(/马来|泰国|越南|菲律宾|国内|零售|线上|虾皮|TikTok|Shopee|\bTK\b|Malaysia|Vietnam|Filipina|Thailand|昨天|上月|历史|上周|kemarin|minggu lalu|\d{4}-\d\d-\d\d/i.test(q))
    return {...reply,answer:id?'Saya hanya dapat memeriksa harga grosir Indonesia yang berlaku sekarang.':'这里仅能核对印尼线下批发的当前有效报价，请确认业务范围和日期。'};
  const date=localDay(new Date(now),'印尼');
  if(aggregate)return {...reply,...await stockGaps(db,date,id,+new Date(now))};
  const sku=follow?previousSku:codes[0];
  if(codes.length>1||!validWholesaleSku(sku))return {...reply,answer:id?'Kirim satu SKU lengkap per pertanyaan.':'请一次提供一个完整 SKU，以免混用不同规格的报价。'};
  const rows=await quotes(db,sku,date);
  const item=rows.find(p=>p.sku===sku)||(rows.length===1?rows[0]:null);
  if(!item)return {...reply,answer:id?'SKU tidak cocok. Periksa kode, warna dan ukuran di katalog.':'未匹配到唯一 SKU。请到「全部商品」核对完整编码、颜色和尺码。'};
  const {price}=item;
  const prefix=item.sku+' · ';
  const detail={...base,ledger:{...ledger,entity:item.sku},wholesaleSku:item.sku};
  if(!canQuote(item,date)){
    const reason=price.status==='expired'?(id?'Harga grosir sudah kedaluwarsa pada ':'批发报价已过期，原有效期至 ')+price.validUntil:
      price.status==='withdrawn'?(id?'Harga grosir dinonaktifkan':'批发报价已停用'):(id?'Harga grosir belum diterbitkan':'尚未发布批发价');
    return {...detail,answer:prefix+reason+(id?'. Hubungi bagian keuangan. Jangan gunakan harga varian lain.':'。请联系财务核价，不能套用其他颜色或尺码的价格。')};
  }
  const until=price.longTerm?(id?'Tanpa batas waktu':'长期有效'):(id?'Berlaku hingga ':'有效至 ')+price.validUntil+' (WIB)';
  const standard=wholesaleMoney(id?'id':'zh',price.standardPrice);
  const floor=/底价|最低|特批|minimum|terendah|khusus/i.test(q);
  const note=floor?(id?'. Harga khusus memerlukan persetujuan tersendiri.':'。如需特批价，请在目录申请审批。'):'';
  return {...detail,answer:prefix+(id?'Harga grosir standar ':'标准批发价 ')+standard+' · '+until+note};
}
