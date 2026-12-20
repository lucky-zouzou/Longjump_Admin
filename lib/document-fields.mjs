// Conservative suggestions. Never infer payment approval or quantities from an unlabeled number.
export const documentKinds=['payment','invoice','shipping','purchase','receipt','returns'];
const rules={
  amount:/^(?:实付金额|实收金额|到账金额|付款金额|转账金额|总金额|金额|价税合计(?:[（(]小写[）)])?|合计|nominal(?: transfer)?|jumlah transfer|grand total|total(?: pembayaran| bayar)?|amount|total amount)$/i,
  businessDate:/^(?:付款日期|交易日期|到账日期|开票日期|出库日期|收货日期|退货日期|日期|tanggal(?: transaksi| transfer| pembayaran| faktur)?|date|transaction date)$/i,
  reference:/^(?:银行流水号|交易流水号|流水号|交易编号|转账单号|no\.? (?:ref(?:erensi)?|transaksi)|id transaksi|reference(?: no)?|transaction id)$/i,
  sourceReference:/^(?:发票号码?|账单编号|合同编号|订单编号|采购单号|采购订单号|收据编号|invoice(?: no)?|no\.? (?:invoice|faktur|po)|po number)$/i,
  vendor:/^(?:销售方(?:名称)?|商家|商户名称|供应商|penjual|nama merchant|merchant|supplier|vendor)$/i,
  trackingNo:/^(?:运单号|快递单号|物流单号|提单号|no\.? resi|nomor resi|awb(?: number)?|tracking(?: no| number)?)$/i,
  carrier:/^(?:承运商|物流公司|快递公司|快递|kurir|ekspedisi|courier|carrier)$/i,
  recipient:/^(?:收件人|收货人|penerima|recipient|nama penerima)$/i,
  customer:/^(?:客户|客户名称|退货人|pelanggan|customer|nama pelanggan)$/i,
  sku:/^(?:货号|商品编码|SKU(?: ID)?|产品编号|kode barang|kode produk)$/i,
  qty:/^(?:数量|实收数量|件数|退货数量|收货数量|qty|quantity|jumlah barang|jumlah pcs)$/i,
  batchNo:/^(?:批次|批次号|批号|生产批次|工厂批次|no\.? batch|batch(?: no)?)$/i,
  proofLine:/^(?:凭证行号|明细行号|行号|no\.? baris|line(?: no)?)$/i,
  proofRef:/^(?:凭证编号|退货单号|验收单号|收货单号|入库单号|no\.? (?:retur|bukti|penerimaan)|return no)$/i,
  reason:/^(?:退货原因|alasan retur|reason)$/i
};
export const documentFields={
  payment:['amount','currency','businessDate','reference'],
  invoice:['vendor','businessDate','amount','currency','sourceReference'],
  shipping:['trackingNo','carrier','recipient','businessDate'],
  purchase:['sourceReference','vendor','sku','qty','amount','currency','businessDate'],
  receipt:['proofRef','sku','qty','batchNo','businessDate'],
  returns:['proofRef','proofLine','customer','sku','qty','reason','businessDate']
};
function day(value){
 const m=value.match(/^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?(?:$|\s)/)||
   value.match(/^(\d{2})[./-](\d{2})[./-](\d{4})(?:$|\s)/);
 if(!m)return '';
 const [y,month,d]=m[1].length===4?m.slice(1):m.slice(1).reverse();
 const iso=[y,month.padStart(2,'0'),d.padStart(2,'0')].join('-');
 return Number.isFinite(Date.parse(iso))&&new Date(iso).toISOString().startsWith(iso)?iso:'';
}
function amount(value,cur){
 let s=value.replace(/^(?:Rp\.?|IDR|CNY|RMB|¥|￥|USD|MYR|THB|VND|PHP)\s*/i,'').replace(/\s*(?:元|IDR|CNY|USD|MYR|THB|VND|PHP)$/i,'').trim();
 if(/^\d{1,3}([.,])\d{3}(?:\1\d{3})*(?:[.,]\d{2})?$/.test(s)){
   const sep=s.match(/[.,]/)[0];
   if(!cur||s.at(-3)===sep)return '';
   s=s.split(sep).join('');
 }
 if(!/^\d{1,12}(?:[.,]\d{1,2})?$/.test(s))return '';
 s=s.replace(',','.');
 if(cur==='IDR'&&Number(s)%1)return '';
 return Number(s)>0?s:'';
}
function currency(value){
 const v=value.toUpperCase().match(/^(RP\.?|IDR|CNY|RMB|¥|￥|USD|MYR|THB|VND|PHP)|(?:IDR|CNY|元|USD|MYR|THB|VND|PHP)$/)?.[0];
 if(!v)return '';
 return /^RP/.test(v)?'IDR':/RMB|¥|￥|元/.test(v)?'CNY':v;
}
export function extractDocument(kind,text){
 if(!documentKinds.includes(kind)||typeof text!=='string'||text.length>48000)throw Error('无法解析单据，请缩短到一张清晰的单据');
 const lines=text.normalize('NFKC').split(/\r?\n/).map(x=>x.trim().replace(/\s+/g,' ')).filter(Boolean);
 const allowed=documentFields[kind],values={},uncertain=new Set();
 const add=(k,v)=>{
  if(!allowed.includes(k))return;
  if(!v||v.length>160||values[k]&&values[k]!==v){uncertain.add(k);return}
  values[k]=v;
 };
 const pair=line=>{
  const m=line.match(/^([^:]{1,32}):\s*(.*)$/);
  if(m&&Object.values(rules).some(p=>p.test(m[1].trim())))return [m[1].trim(),m[2]];
  for(let i=Math.min(32,line.length);i>0;i--){
    if(i<line.length&&line[i]!==' ')continue;
    if(Object.values(rules).some(p=>p.test(line.slice(0,i))))return [line.slice(0,i),line.slice(i).trim()];
  }
  return [];
 };
 for(let i=0;i<lines.length;i++){
   const [label,inline]=pair(lines[i]);
   if(!label)continue;
   const key=Object.keys(rules).find(k=>rules[k].test(label));
   const v=inline||(lines[i+1]&&!pair(lines[i+1]).length?lines[++i]:'');
   if(key==='amount'){
     const cur=currency(v);if(cur)add('currency',cur);
     add(key,amount(v,cur));
   }else if(key==='businessDate')add(key,day(v));
   else if(key==='qty')add(key,/^[1-9]\d{0,7}(?:\s*(件|PCS?|buah))?$/i.test(v)?v.match(/^\d+/)[0]:'');
   else if(key==='proofLine')add(key,/^\d{1,10}$/.test(v)&&Number(v)>0&&Number(v)<=1000000000?String(Number(v)):'');
   else if(['sku','reference','sourceReference','proofRef','trackingNo','batchNo'].includes(key))add(key,/^[\p{L}\d][\p{L}\d./_-]{0,119}$/u.test(v)?v:'');
   else add(key,v);
 }
 for(const key of uncertain)delete values[key];
 if(uncertain.has('sku')||uncertain.has('qty')){
   delete values.sku;delete values.qty;uncertain.add('sku');uncertain.add('qty');
 }
 if(uncertain.has('currency')){delete values.amount;uncertain.add('amount')}
 return {values,uncertain:[...uncertain]};
}
