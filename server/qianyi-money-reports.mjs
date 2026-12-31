import {QIANYI_SITES} from '../lib/qianyi-model.mjs';

// https://open.qianyierp.com/zh-CN/erp/report.html §§1.2, 1.4–1.7.
// Independent reconciliation evidence only. In particular, V2 overlaps the
// existing TikTok feed. Neither its totals nor its components are postings.
const services={
 shopeePayout:'QUERY_SHOPEE_PAYOUT_DETAIL_LIST',
 tiktokV2:'QUERY_TIKTOK_V2_TRANSACTION_DETAIL_LIST',
 tiktokWithdrawal:'QUERY_TIKTOK_WITHDRAWALS_DETAIL_LIST',
 lazadaTrade:'QUERY_LAZADA_TRANSACTION_DETAIL_LIST',
 lazadaBalance:'QUERY_LAZADA_ACCOUNT_TRANSACTION_LIST',
};
export const moneyServices=Object.freeze(Object.fromEntries(Object.values(services).map(k=>[k,'report'])));

// Only documented numeric fees. Do not copy arbitrary UDFs, buyer data,
// payee IDs, payment descriptions, remarks or serialized account details.
const tiktokFees={
 subtotalAfterDiscountAmount:'折后商品额',refundSubtotalAfterDiscountAmount:'折后退款',
 subtotalBeforeDiscountAmount:'折前商品额',refundSubtotalBeforeDiscountAmount:'折前退款',
 sellerDiscountAmount:'卖家折扣',sellerDiscountRefundAmount:'卖家折扣退回',
 codServiceFeeAmount:'货到付款服务费',refundCodServiceFeeAmount:'货到付款服务费退款',
 feePlatformCommissionAmount:'平台佣金',feeReferralFeeAmount:'推荐费',feeRefundAdministrationFeeAmount:'退货管理费',
 feeTransactionFeeAmount:'交易费',feeCreditCardHandlingFeeAmount:'信用卡手续费',
 feeAffiliateCommissionAmount:'达人佣金',feeAffiliateCommissionAmountBeforePit:'税前达人佣金',
 feeAffiliatePartnerCommissionAmount:'达人伙伴佣金',feeAffiliateAdsCommissionAmount:'达人广告佣金',
 feeSfpServiceFeeAmount:'SFP 服务费',feeLiveSpecialsFeeAmount:'直播服务费',
 feeBonusCashbackServiceFeeAmount:'返现服务费',feeMallServiceFeeAmount:'商城服务费',
 taxVatAmount:'增值税',taxImportVatAmount:'进口增值税',taxCustomsDutyAmount:'关税',
 taxCustomsClearanceAmount:'清关服务税',taxSstAmount:'SST',taxGstAmount:'GST',
 udf1:'Xtra 服务费',udf2:'闪购服务费',udf3:'联合促销费',udf4:'预购服务费',udf5:'TSP 佣金',
 udf6:'Ditayani Tokopedia 手续费',udf7:'Paylater 手续费',udf8:'动态佣金',udf9:'基础设施费',
 udf10:'PRO 环境贡献费',udf11:'单件销售费用',udf12:'合作推广费',udf13:'EAMSP 服务费',
 udf14:'支付后创作者佣金',udf15:'结算后创作者佣金退回',udf16:'客户退货运费',udf17:'平台退货运费补贴',
 udf18:'TAP 广告佣金',udf19:'活动资源费佣金',udf20:'安装服务费',udf21:'特殊服务费',
 udf22:'ISR',udf23:'IVA',udf24:'反倾销税',udf25:'PIT',udf26:'Smart 促销费',
 udf27:'GMV Max 广告充值',udf28:'半托管佣金',udf29:'CFP 活动费',udf30:'SP 活动费',
 udf31:'卖家增长费',udf32:'推荐费销售税',udf33:'Smart 促销销售税',udf34:'Cedular 税',
 udf40:'GMV Max 券支付',udf41:'保险费',udf42:'Article 22 所得税',
 udf43:'买家实付',udf44:'平台折扣',udf45:'平台折扣退回',udf46:'买家退款',
};
const shipping={
 actualShippingFeeAmount:'实际运费',shippingFeeDiscountAmount:'平台运费补贴',
 customerPaidShippingFeeAmount:'买家支付运费',returnShippingFeeAmount:'退货运费',
 replacementShippingFeeAmount:'换货运费',exchangeShippingFeeAmount:'印尼交付费用',
 signatureConfirmationFeeAmount:'签名包裹服务',shippingInsuranceFeeAmount:'运费保险',
};
const supplementary={
 platformShippingFeeDiscountAmount:'平台运费折扣',promoShippingIncentiveAmount:'免邮补贴',
 shippingFeeSubsidyAmount:'补充运费补贴',sellerShippingFeeDiscountAmount:'卖家运费折扣',
 customerShippingFeeOffsetAmount:'买家运费抵扣',fbmShippingCostAmount:'卖家配送运费',
 fbtShippingCostAmount:'FBT 运费',fbtFulfillmentFeeAmount:'FBT 履约费',
};
const definitions=[
 {key:'shopeePayout',label:'Shopee 回款',channel:'Shopee',
  timestamp:'transactionTime',identity:'transactionId',
  refs:{transactionId:'交易编号',orderSn:'订单号',refundSn:'退款单号',payoutStatus:'交易状态'},
  amounts:{amount:'回款金额',transactionFee:'交易费',currentBalance:'交易后余额'},
  detail:{type:'类型',transactionType:'交易类型',payType:'付款方式',withdrawalType:'提现类型',
   withdrawId:'提现编号',rootWithdrawalId:'根提现编号',payoutExchangeCurrency:'实际金额币种'},
  extra:{payoutExchangeAmount:'实际金额',payoutExchangeRate:'拨款汇率'}},
 {key:'tiktokV2',label:'TikTok V2 交易明细',channel:'TikTok',
  timestamp:'settlementTime',identity:'orderId',
  refs:{orderId:'订单号',commercePlatform:'订单平台',typeCode:'类型'},
  amounts:{settlementAmount:'结算金额',revenueAmount:'收入',shippingCostAmount:'运费',
   totalFees:'总费用',feeTaxAmount:'费用税费合计',adjustmentAmount:'调整额'},
  detail:{adjustmentId:'调整单号',adjustmentOrderId:'关联订单号'},extra:tiktokFees},
 {key:'tiktokWithdrawal',label:'TikTok 提现',channel:'TikTok',
  timestamp:'withdrawalsCreateTime',identity:'withdrawalsId',
  refs:{withdrawalsId:'提现编号',status:'提现状态',type:'交易类型'},amounts:{amount:'提现金额'}},
 {key:'lazadaTrade',label:'Lazada 交易明细',channel:'Lazada',
  timestamp:'transactionTimestamp',identity:'transactionNumber',
  refs:{transactionNumber:'交易号',orderNo:'订单号',feeName:'费用名称'},
  amounts:{amount:'交易金额',vatInAmount:'增值税',whtAmount:'预扣税'},
  detail:{transactionType:'交易类型',sellerSku:'卖家 SKU'}},
 {key:'lazadaBalance',label:'Lazada 余额流水',channel:'Lazada',
  timestamp:'transactionTime',identity:'transactionNumber',
  refs:{transactionNumber:'交易单号',type:'类型',subType:'子类型'},amounts:{amount:'余额变动'}},
];
const dateOk=s=>typeof s==='string'&&/^20\d\d-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const text=v=>typeof v==='string'&&v.length<=255&&v.trim()&&!/\p{Cc}/u.test(v)?v.trim():null;
const ref=v=>Number.isSafeInteger(v)?String(v):text(v);
const currency=v=>/^[A-Z]{3}$/.test(text(v))?text(v):null;
// Lazada reports decimal strings. Keep those unrounded and preserve explicit
// zero and negative fees. Null is distinct from zero on every platform.
const money=v=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=Number.MAX_SAFE_INTEGER?v:
 typeof v==='string'&&v.length<=48&&/^[+-]?\d+(?:\.\d+)?$/.test(v.trim())?v.trim():null;
function reportTime(def,r){
 const fmt=def.key==='lazadaTrade'?r.transactionDate:r[def.timestamp+'Formatted'];
 if(typeof fmt==='string'&&dateOk(fmt.slice(0,10))&&/^\d{4}-\d{2}-\d{2}(?: (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/.test(fmt))return fmt;
 // No assumptions about the time zone of an absent provider display value.
 const ms=r[def.timestamp]??(def.key==='tiktokWithdrawal'?r.withdrawalsCreateTimestamp:null);
 return Number.isSafeInteger(ms)&&ms>=1e12&&ms<1e13?new Date(ms).toISOString():null;
}

function project(def,r,shop){
 const row={shopId:String(shop.id),shop:shop.name,site:shop.site,time:reportTime(def,r),currency:currency(r.currency),publicId:ref(r.publicId)};
 const issues=[];
 for(const key of [...Object.keys(def.refs),...Object.keys(def.detail||{})]){
  row[key]=key==='payoutExchangeCurrency'?currency(r[key]):ref(r[key]);
 }
 function amounts(data,fields,required=false){
  for(const key of Object.keys(fields)){
   const value=data?.[key];
   if(!required&&(value==null||value===''))continue;
   row[key]=money(value);
   if(value!=null&&value!==''&&row[key]==null)issues.push('金额格式异常');
  }
 }
 amounts(r,def.amounts,true);
 if(def.extra)amounts(r,def.extra);
 if(def.key==='tiktokV2'){
  amounts(r.shippingCostBreakDown,shipping);
  amounts(r.shippingCostBreakDown?.shippingCostSupplementaryComponent,supplementary);
 }
 if(!row[def.identity]&&!row.publicId&&!row.adjustmentId)issues.push('缺少交易参考号');
 if(!row.time)issues.push('缺少日期');
 if(!row.currency)issues.push('缺少原币种');
 if(row[def.key==='tiktokV2'?'settlementAmount':'amount']==null)issues.push('缺少金额');
 if(row.payoutExchangeAmount!=null&&!row.payoutExchangeCurrency)issues.push('缺少实际金额币种');
 row.issue=[...new Set(issues)].join('、');
 return row;
}

const fail=(message,code)=>{throw Object.assign(Error(message),{code,status:502});};
async function load(def,{c,shops=[],extraShops=[],from,date}){
 const directory=def.channel==='Lazada'?extraShops:shops;
 const selected=directory.filter(s=>s.channel===def.channel&&s.active!==0&&s.active!==false);
 if(!selected.length)return [];
 if(!dateOk(from)||!dateOk(date)||from>date||Date.parse(date)-Date.parse(from)>6*86400000)
  fail('千易资金查询须使用连续 1 至 7 天的日期范围','INVALID_REPORT_PERIOD');
 const ids=new Set(),names=new Map(),result=[];
 for(const s of selected){
  const id=ref(s.id);
  if(!id||!/^\d+$/.test(id)||String(Number(id))!==id||!Number.isSafeInteger(Number(id))||Number(id)<=0||ids.has(id))
   fail('千易报表店铺编号不合法或重复','INVALID_REPORT_SHOP');
  ids.add(id);
  names.set(s.name,names.has(s.name)?null:id);
 }
 const seen=new Set();
 for(let i=0;i<selected.length;i+=100){
  const scope=new Map(selected.slice(i,i+100).map(s=>[String(s.id),s]));
  const rows=await c.list(services[def.key],{shopIdList:[...scope.keys()].map(Number),payoutTimeFrom:from,payoutTimeTo:date});
  if(!Array.isArray(rows))fail('千易资金明细返回格式异常','INVALID_REPORT');
  for(const r of rows){
   // Only the Lazada balance DTO makes shopId optional. An ambiguous name
   // cannot substitute for an ID, even if just one name is in this chunk.
   const shopId=def.key==='lazadaBalance'&&r?.shopId==null?names.get(text(r?.shopName)):ref(r?.shopId);
   const shop=scope.get(shopId);
   if(!shop||r.platform&&text(r.platform)?.toLowerCase()!==def.channel.toLowerCase()||
    r.siteCode&&QIANYI_SITES[r.siteCode]!==shop.site)fail('千易资金明细返回了范围外的店铺或站点','UNEXPECTED_SHOP');
   const row=project(def,r,shop);
   // A single order can have several fees and adjustments. Never deduplicate
   // by order ID, date or amount. Repeated provider row IDs need a fresh read.
   if(row.publicId){
    const key=JSON.stringify([row.shopId,row.publicId]);
    if(seen.has(key))fail('千易同店资金明细编号重复，请重读该期间','DUPLICATE_REPORT_ID');
    seen.add(key);
   }
   result.push(row);
  }
 }
 return result;
}

export const moneyFeeds=definitions.map(def=>({
 key:def.key,label:def.label,load:ctx=>load(def,ctx),
 columns:{shop:'店铺',time:'交易时间',...def.refs,currency:'原币种',...def.amounts,issue:'待核原因',
  site:'站点',shopId:'店铺 ID',publicId:'千易公共编号',...def.detail,...def.extra,
  ...(def.key==='tiktokV2'?{...shipping,...supplementary}:{})},
}));
