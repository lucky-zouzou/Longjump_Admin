import {financeRows} from './finance-periods.mjs';
import {SITE_MONEY} from './sales-money-quality.mjs';
import {qianyiDate} from './qianyi-model.mjs';

// QERP transaction DTOs https://open.qianyierp.com/zh-CN/erp/report.html
// Deliberately exclude logistics, taxes, affiliate/advertising commissions,
// subsidies and net payouts. These lines are for reference only.
const fees={
 Shopee:{commissionFee:'佣金',serviceFee:'服务费',sellerTransactionFee:'交易手续费',campaignFee:'活动费'},
 TikTok:{platformCommission:'平台佣金',transactionFee:'交易费',paymentFee:'支付手续费',
  flatFee:'固定费',salesFee:'销售费',smallOrderFee:'小额订单费',sfpServiceFee:'SFP 服务费',
  mallServiceFee:'商城服务费',bonusCashbackServiceFee:'返现服务费',referralFee:'推荐费',
  creditCardInstallmentHandlingFee:'信用卡服务费'}
};
const missing=issue=>({issue,amountUnits:null});
const hasValue=x=>x!=null&&x!=='';
function units(n){
 if(!Number.isFinite(n))return null;
 const v=Math.round(n*10000);
 return Number.isSafeInteger(v)&&v/10000===n?v:null;
}

function referenceFee(d,platform){
 if(d.refundsn||d.returnsn||d.adjustmentId||d.relatedOrderId||
  ['refund','refundAmount','transactionFeeRefund','refundSubtotalAfterSellerDiscounts',
   'adjustmentAmount','offlineAdjustment','otherAdjustment','promotionAdjustment','shippingFeeAdjustment']
   .some(k=>hasValue(d[k])&&d[k]!==0))return missing('退费或调整单，需单独核对');
 const net=platform==='TikTok'?d.settlementAmount:d.escrowAmount;
 if(!Number.isFinite(net)||net<=0)return missing('缺少正向结算净额，扣费方向待核');
 const parts=[],labels=[];
 if(platform==='TikTok'&&d.transactionFee&&d.paymentFee&&d.transactionFee!==d.paymentFee)
  return missing('交易费和支付手续费并存，需核对是否重叠');
 for(const [key,label] of Object.entries(fees[platform])){
  if(!hasValue(d[key]))continue;
  if(key==='paymentFee'&&d.transactionFee===d.paymentFee)continue;
  const value=units(d[key]);
  if(value==null)return missing('平台费明细数值或精度异常');
  parts.push(value);
  labels.push(label);
 }
 if(!parts.length)return missing('结算单未返回可识别的平台费分项');
 if(parts.some(v=>v<0)&&parts.some(v=>v>0))return missing('扣费正负混合，需核实退补');
 // A provider can express a deduction with either sign. Only normalize
 // the subtotal of an ordinary settlement with a single charge direction.
 const sum=Math.abs(parts.reduce((a,b)=>a+b,0));
 if(!Number.isSafeInteger(sum))return missing('平台费超出可核对范围');
 return {amountUnits:sum,labels};
}

const sameShop=(d,shopId)=>!d.data.shopId||String(d.data.shopId)===shopId;
const overlaps=(a,b)=>a.site===b.site&&a.channel===b.channel&&a.currency===b.currency&&
 (!a.data.shopId||sameShop(b,String(a.data.shopId)))&&a.data.from<=b.data.to&&a.data.to>=b.data.from;

function financeFee(d,shop,stale,overlap){
 const {fees:amountMinor,shopId,shopName,from:date,to}=d.data;
 const issue=stale?'已关联的千易来源有新版本，需复核原结算单':overlap?'同一范围存在重叠的财务结算单':
  !Number.isSafeInteger(amountMinor)||amountMinor<0?'平台及履约扣费金额待核':'';
 return {date,to,site:d.site,channel:d.channel,shop:shopName||shop?.name||'站点汇总',shopId:shopId?String(shopId):undefined,
  documentId:d.id,reference:d.business_key,source:'财务结算单 · 平台及履约扣费',basis:issue?'missing':'confirmed',
  currency:d.currency,amountMinor:issue?null:amountMinor,issue};
}

function providerFee(f,d,shop){
 const currency=typeof d.currency==='string'?d.currency:'';
 const external=d.transactionId||d.publicId||d.id||d.adjustmentId||d.refundsn||d.returnsn;
 const validId=typeof external==='string'?!!external.trim():Number.isSafeInteger(external)&&external>0;
 const row={date:f.business_date,to:f.business_date,site:f.site,channel:f.channel,shop:shop?.name||'店铺待核',
  shopId:f.shop_id||undefined,reference:validId?String(external):f.id,
  source:'千易交易明细 · 按结算日',currency,syncedAt:f.created_at};
 let value;
 const time=d.payoutTime||d.settlementTime;
 const day=typeof time==='number'?qianyiDate(time,f.site):String(time||'').slice(0,10);
 if(!shop||shop.site!==f.site||shop.channel!==f.channel||d.identityIssue||d.conflictingRecords||
    (d.shopId!=null&&String(d.shopId)!==f.shop_id)||!validId)
  value=missing('店铺或交易标识无法唯一核对');
 else if(!currency||currency!==(shop.currency||SITE_MONEY[f.site]))value=missing('结算币种与店铺不符或缺失');
 else if(!day||day!==f.business_date)value=missing('缺少有效结算日期');
 else value=referenceFee(d,f.channel);
 return {...row,...value,basis:value.amountUnits==null?'missing':'reference'};
}

function appendGroup(groups,row){
 const key=JSON.stringify([row.date,row.site,row.channel,row.shopId,row.currency,row.basis,row.issue]);
 const existing=groups.get(key);
 if(!existing){groups.set(key,{...row,labels:new Set(row.labels),count:1});return;}
 existing.count++;
 if(existing.amountUnits!=null){
  existing.amountUnits+=row.amountUnits;
  for(const label of row.labels)existing.labels.add(label);
 }
 if(row.syncedAt>existing.syncedAt)existing.syncedAt=row.syncedAt;
}

// Link changes invalidate the financial clock. Cache this read for the
// duration of one authorized request, including multi-month reports.
export function platformFeeLinks(db){
 return financeRows(db,`SELECT l.document_id, f.kind, f.source_key,
  NOT EXISTS(SELECT 1 FROM erp_latest_facts x WHERE x.id=f.id) stale
  FROM erp_finance_links l JOIN erp_facts f ON f.id=l.fact_id
  JOIN finance_documents d ON d.id=l.document_id WHERE d.kind='platform_settlement'`);
}

export async function platformFeeRows(db,{from,to,documents,shops,readLinks}){
 const byShop=new Map(shops.map(s=>[String(s.id),s])),latest=new Map();
 for(const d of documents){
  if(d.kind!=='platform_settlement')continue;
  const old=latest.get(d.business_key);
  if(!old||d.revision>old.revision)latest.set(d.business_key,d);
 }
 const active=[...latest.values()].filter(d=>d.status==='active'&&Object.hasOwn(fees,d.channel));
 const covered=active.filter(d=>d.data.from<=to&&d.data.to>=from);
 const facts=await financeRows(db,`SELECT f.id,f.shop_id,f.source_key,f.site,f.channel,f.business_date,f.payload_json,f.created_at
   FROM erp_latest_facts f WHERE f.kind='settlement' AND f.business_date BETWEEN ? AND ?
   AND COALESCE((SELECT disposition FROM erp_source_decisions e WHERE e.fact_id=f.id
    ORDER BY revision DESC LIMIT 1),'reopen')<>'not_financial'
   ORDER BY f.business_date,f.site,f.channel,f.shop_id,f.source_key`,[from,to]);
 // A linked settlement may be posted in a different month. Suppress all
 // revisions of the same ERP source, even if the latest one has moved dates.
 const live=new Set(active.map(d=>d.id)),used=new Set(),stale=new Set();
 const links=active.length?await (readLinks?readLinks():platformFeeLinks(db)):[];
 for(const link of links){
  if(!live.has(link.document_id))continue;
  if(link.kind==='settlement')used.add(link.source_key);
  if(link.stale)stale.add(link.document_id);
 }
 const rows=covered.map(d=>financeFee(d,byShop.get(String(d.data.shopId)),stale.has(d.id),
  covered.some(other=>other!==d&&overlaps(d,other))));
 const groups=new Map();
 for(const f of facts){
  if(!Object.hasOwn(fees,f.channel)||used.has(f.source_key))continue;
  if(covered.some(d=>d.site===f.site&&d.channel===f.channel&&sameShop(d,f.shop_id)&&
    d.data.from<=f.business_date&&d.data.to>=f.business_date))continue;
  const d=JSON.parse(f.payload_json);
  if(!d.isDeleted)appendGroup(groups,providerFee(f,d,byShop.get(f.shop_id)));
 }
 // Round once per shop and day, retaining four decimal
 // places through collection. Do not turn missing entries into zero.
 for(const {count,amountUnits,labels,...row} of groups.values()){
  if(count>1)row.reference='千易结算明细 · '+count+' 笔';
  if(labels.size)row.issue='仅已返回的'+[...labels].join('、')+'，以财务结算单为准';
  const amountMinor=Number.isSafeInteger(amountUnits)?Math.round(amountUnits/100):null;
  if(amountMinor==null&&row.basis==='reference'){
   row.basis='missing';row.issue='平台费汇总超出可核对范围';
  }
  rows.push({...row,amountMinor});
 }
 return rows;
}
