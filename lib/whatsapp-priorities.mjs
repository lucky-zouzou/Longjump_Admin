function matchesQuote(order,quote){
 // Only scoped, non-cancelled orders for this customer reach this point.
 const direct=quote.id&&order.note?.startsWith('WhatsApp · '+quote.id+' · ');
 if(direct)return true;
 const linked=quote.leadId&&order.website_lead_id===quote.leadId;
 if(!quote.at)return Boolean(linked);
 if(!(Date.parse(order.created_at)>=quote.at))return false;
 if(linked)return true;
 // An order explicitly attributed to a different quote or inquiry cannot
 // close this one. Manual orders need matching SKUs and a subsequent date.
 if(order.note?.startsWith('WhatsApp · ')||quote.leadId&&order.website_lead_id)return false;
 const day=new Date(quote.at+25200000).toISOString().slice(0,10);
 return order.business_date>=day&&order.items.some(item=>quote.skus?.includes(item.sku));
}

// Rank only data already visible to this salesperson. A fully returned line is not a purchase.
export function priorities(contacts,orders,products,today){
 const byCustomer=new Map(),inStock=new Set(products.filter(p=>p.stockStatus==='ready'&&p.available>0&&p.price.status==='published').map(p=>p.sku));
 for(const o of orders){
  if(o.site!=='印尼'||['cancelled','rejected'].includes(o.status))continue;
  if(!byCustomer.has(o.customer_id))byCustomer.set(o.customer_id,[]);
  byCustomer.get(o.customer_id).push(o);
 }
 return contacts.map(c=>{
  const history=byCustomer.get(c.customerId)||[],skus=new Map();
  let receivable=0,last='',purchases=0;
  for(const order of history){
   receivable+=order.financial?.receivable||0;
   if(!(order.financial?.netSoldQty>0))continue;
   purchases++;
   const consigned=order.sale_type==='consignment';
   for(const item of order.items){
    const sales=consigned?order.consignmentSales.filter(x=>x.order_item_id===item.id):
     order.shipments.flatMap(x=>x.items.filter(r=>r.order_item_id===item.id).map(r=>({...r,business_date:x.business_date})));
    const net=sales.reduce((n,s)=>n+s.qty,0)-order.returns.filter(r=>r.order_item_id===item.id)
     .reduce((n,r)=>n+(consigned?r.consignment_sold_qty:r.qty),0);
    if(net<=0)continue;
    skus.set(item.sku,(skus.get(item.sku)||0)+net);
    for(const sale of sales)if(sale.qty>0&&sale.business_date>last)last=sale.business_date;
   }
  }
  const bought=[...skus].sort((a,b)=>b[1]-a[1]).map(([sku])=>sku);
  const available=bought.filter(sku=>inStock.has(sku));
  const days=last?Math.floor((Date.parse(today)-Date.parse(last))/86400000):null;
  const openQuote=c.lastQuote&&!history.some(o=>matchesQuote(o,c.lastQuote));
  const tags=c.blocked?['blocked']:[
   openQuote&&'quoted',c.incoming>(c.handled||0)&&'waiting',receivable>0&&'due',
   !c.customerId&&c.leadId&&!c.lastQuote&&'lead',days!==null&&days>=30&&'repeat',available.length>0&&'stock'
  ].filter(Boolean);
  if(!tags.length)tags.push('other');
  const reason=tags[0];
  const script=reason==='quoted'?'Halo Kak, apakah penawaran LOONG JUMP sebelumnya sudah sesuai? Kami bisa bantu cek kembali harga dan stok atau menyesuaikan jumlah pesanan.':
   reason==='due'?'Halo Kak, kami dari LOONG JUMP. Boleh kami bantu mencocokkan pembayaran pesanan sebelumnya?':
   reason==='waiting'||reason==='lead'?'Halo Kak, terima kasih sudah menghubungi LOONG JUMP. Model dan jumlah berapa yang Kakak perlukan?':
   available.length?'Halo Kak, produk '+available.slice(0,3).join(', ')+' tersedia saat ini. Apakah Kakak ingin kami kirim penawaran terbaru?':
   'Halo Kak, apakah ada model atau warna yang ingin dipesan dari LOONG JUMP? Kami siap membantu.';
  const rank={blocked:6,quoted:1,waiting:0,due:2,lead:3,repeat:4,stock:5,other:7}[reason];
  return {...c,receivable,purchases,last,days,bought,available,reason,tags,rank,script,orders:history};
 }).sort((a,b)=>a.rank-b.rank||(b.incoming||0)-(a.incoming||0)||b.receivable-a.receivable||(b.days||0)-(a.days||0));
}
