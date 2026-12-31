import {financeRows} from './finance-periods.mjs';
import {qianyiDate} from './qianyi-model.mjs';
import {SITE_MONEY} from './sales-money-quality.mjs';

// This is an independent control total by source business day. It is never
// posted to the ledger or added to the completion-day operating profit.
const validId=x=>typeof x==='string'?!!x.trim():Number.isSafeInteger(x)&&x>0;
function units(value){
 if(typeof value==='string'&&/^[+-]?\d+(?:\.\d+)?$/.test(value.trim()))value=Number(value);
 if(!Number.isFinite(value))return null;
 const n=Math.round(value*10000);
 return Number.isSafeInteger(n)&&n/10000===value?n:null;
}
function add(a,b){
 return a!==null&&b!==null&&Number.isSafeInteger(a+b)?a+b:null;
}

function makeGroup(s){
 const row={shopId:String(s.id),shop:s.name,site:s.site,channel:s.channel,currency:s.currency||SITE_MONEY[s.site]||'',
  sales:0,transactions:0,returns:0,lastSync:'',shippedQty:0,shippedAmount:null,settledAmount:null,orderCount:null,issues:0};
 return {row,orders:new Set(),seen:new Set(),saleUnits:0,netUnits:0,badOrder:false};
}

function sourceIssue(f,p,row,resource){
 if(f.site!==row.site||f.channel!==row.channel||p.identityIssue||p.conflictingRecords||
    (p.shopId!=null&&String(p.shopId)!==row.shopId)||!Number.isFinite(Date.parse(f.created_at)))return true;
 if(f.status==='success')return false;
 if(f.status!=='partial')return true;
 // A separate inventory or warehouse failure must not suppress a good feed.
 try{
  const errors=JSON.parse(f.errors);
  return !Array.isArray(errors)||!errors.length||errors.some(e=>!e?.resource||e.resource===resource||e.resource==='shops');
 }catch{return true;}
}

function alreadySeen(group,kind,key){
 const id=kind+':'+key;
 if(group.seen.has(id))return true;
 group.seen.add(id);
 return false;
}

// JSON multi-path extraction preserves false versus 0 and keeps all other
// properties (including the bodies of conflicting records) outside this read.
const fields=['shopId','currency','isDeleted','identityIssue','transactionId','publicId','id','adjustmentId',
 'refundsn','returnsn','payoutTime','settlementTime','escrowAmount','settlementAmount',
 'returnNumber','returnSn','orderRefundAmount'];
const paths=fields.map(key=>"'$."+key+"'").join(',');

function collect(group,f){
 let p;
 try{
  const data=JSON.parse(f.payload_json);
  if(f.kind==='sale')p=data;
  else if(Array.isArray(data)){
   p={conflictingRecords:f.conflict};
   for(let i=0;i<fields.length;i++)p[fields[i]]=data[i];
  }
 }catch{p=null;}
 const badPayload=!p||typeof p!=='object'||Array.isArray(p);
 if(badPayload)p={};
 if(p.isDeleted===true||p.isDeleted===1||['true','1'].includes(p.isDeleted))return;
 const {row}=group;
 if(Number.isFinite(Date.parse(f.created_at))&&f.created_at>row.lastSync)row.lastSync=f.created_at;
 const currencyOk=!!row.currency&&p.currency===row.currency;
 const resource=f.kind==='sale'?'orders':f.kind==='return'?'returns':row.channel+'Settlement';
 const invalid=badPayload||sourceIssue(f,p,row,resource);
 let issue=invalid||!currencyOk;
 if(f.kind==='sale'){
  row.sales++;
  const idOk=!invalid&&validId(f.order_id)&&validId(f.line_id)&&
   (p.orderNumber==null||String(p.orderNumber)===f.order_id)&&(p.lineId==null||String(p.lineId)===f.line_id)&&
   !alreadySeen(group,'sale',JSON.stringify([f.order_id,f.line_id]));
  if(idOk)group.orders.add(f.order_id);
  else group.badOrder=true;
  const qtyOk=idOk&&Number.isSafeInteger(p.qty)&&p.qty>0;
  const nextQty=add(row.shippedQty,qtyOk?p.qty:null);
  const amount=units(p.amount);
  const ok=qtyOk&&currencyOk&&amount!==null&&amount>=0;
  const overflow=row.shippedQty!==null&&nextQty===null;
  row.shippedQty=nextQty;
  const sum=add(group.saleUnits,ok?amount:null);
  issue||=!ok||overflow||(group.saleUnits!==null&&sum===null);
  group.saleUnits=sum;
 }else if(f.kind==='settlement'){
  row.transactions++;
  const key=p.transactionId||p.publicId||p.id||p.adjustmentId||p.refundsn||p.returnsn;
  const time=p.payoutTime||p.settlementTime;
  const day=typeof time==='number'?qianyiDate(time,row.site):String(time||'').slice(0,10);
  // Net is already signed, including refunds and adjustments. Never take
  // buyer-paid, order revenue, or an application for refund as a payout.
  const net=units(row.channel==='TikTok'?p.settlementAmount:row.channel==='Shopee'?p.escrowAmount:null);
  issue||=!validId(key)||alreadySeen(group,'settlement',key)||day!==f.business_date||net===null;
  const sum=add(group.netUnits,issue?null:net);
  if(group.netUnits!==null&&sum===null)issue=true;
  group.netUnits=sum;
 }else{
  row.returns++;
  const key=p.returnNumber||p.returnSn;
  const refund=units(p.orderRefundAmount);
  issue||=!validId(key)||alreadySeen(group,'return',key)||refund===null||refund<0;
 }
 if(issue)row.issues++;
 return issue?null:p;
}

// Order badges and historic SKU / owner attribution use the same validation
// as the all-shop feed, even when the order was shipped in a different month.
export function validatedProfitFact(f,order){
 return collect(makeGroup({id:order.shopId,site:order.site,channel:order.channel,currency:order.currency}),f);
}

export const profitFactColumns=`f.shop_id,f.kind,f.site,f.channel,f.business_date,
  f.order_id,f.line_id,f.created_at,r.status,
  CASE WHEN r.status='partial' AND json_valid(r.summary_json) THEN json_extract(r.summary_json,'$.errors') END errors,
  CASE WHEN f.kind<>'sale' AND json_valid(f.payload_json)
    THEN json_type(f.payload_json,'$.conflictingRecords') IN ('array','object') END conflict,
  CASE WHEN f.kind='sale' THEN f.payload_json
    WHEN json_valid(f.payload_json) THEN json_extract(f.payload_json,${paths}) END payload_json`;

export async function profitSource(db,shops,from,to){
 const groups=new Map(shops.map(s=>[String(s.id),makeGroup(s)]));
 if(!groups.size)return [];
 // One indexed scope query for all shops. Cut the large settlement/return
 // DTOs to just the matching fields before crossing the database boundary.
 const facts=await financeRows(db,`SELECT ${profitFactColumns}
  FROM erp_latest_facts f JOIN qianyi_runs r ON r.id=f.run_id
  WHERE f.shop_id IN (SELECT value FROM json_each(?)) AND f.business_date BETWEEN ? AND ?
  AND (f.kind='sale' OR coalesce((SELECT disposition FROM erp_source_decisions d
    WHERE d.fact_id=f.id ORDER BY revision DESC LIMIT 1),'reopen')<>'not_financial')`,
  [JSON.stringify([...groups.keys()]),from,to]);
 for(const f of facts)collect(groups.get(f.shop_id),f);
 return Array.from(groups.values(),({row,netUnits,saleUnits,orders,badOrder})=>{
  row.orderCount=row.sales&&!badOrder?orders.size:null;
  if(!row.sales)row.shippedQty=null;
  if(row.sales&&saleUnits!==null)row.shippedAmount=saleUnits/10000;
  if(row.transactions&&netUnits!==null)row.settledAmount=netUnits/10000;
  return row;
 });
}
