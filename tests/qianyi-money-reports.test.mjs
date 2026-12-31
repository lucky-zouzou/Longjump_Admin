import test from 'node:test';
import assert from 'node:assert/strict';
import {moneyFeeds,moneyServices} from '../server/qianyi-money-reports.mjs';

const feed=Object.fromEntries(moneyFeeds.map(f=>[f.key,f]));
const shop=(id,channel)=>({id:String(id),name:channel+' '+id,channel,site:'印尼',currency:'IDR',active:1});
const shops=[shop(1,'Shopee'),shop(2,'TikTok'),{...shop(3,'Shopee'),active:0}];
const extraShops=[shop(4,'Lazada')];
const period={from:'2026-12-25',date:'2026-12-31'};
const time='2026-12-30 11:12:10';
const one=(key,row)=>feed[key].load({shops,extraShops,...period,c:{list:async()=>[row]}}).then(([r])=>{
 assert.ok(Object.keys(r).every(k=>Object.hasOwn(feed[key].columns,k)));
 assert.ok(!JSON.stringify(r).includes('PRIVATE'));
 return r;
});

test('five platform reports query only their own active shops using the payout window',async()=>{
 const calls=[];
 const c={list:async(type,params)=>{calls.push([type,params]);return [];}};
 for(const item of moneyFeeds)assert.deepEqual(await item.load({c,shops,extraShops,...period}),[]);
 const expected={
  QUERY_SHOPEE_PAYOUT_DETAIL_LIST:1,QUERY_TIKTOK_V2_TRANSACTION_DETAIL_LIST:2,
  QUERY_TIKTOK_WITHDRAWALS_DETAIL_LIST:2,QUERY_LAZADA_TRANSACTION_DETAIL_LIST:4,QUERY_LAZADA_ACCOUNT_TRANSACTION_LIST:4,
 };
 assert.equal(calls.length,5);
 assert.deepEqual(moneyServices,Object.fromEntries(Object.keys(expected).map(k=>[k,'report'])));
 for(const [type,p] of calls)assert.deepEqual(p,{shopIdList:[expected[type]],payoutTimeFrom:period.from,payoutTimeTo:period.date});
 for(const f of moneyFeeds)assert.deepEqual(await f.load({c,shops:[],...period}),[]);
 assert.deepEqual(await feed.lazadaTrade.load({c,shops:extraShops,...period}),[]);
 assert.equal(calls.length,5);
});

test('chunks of 100 never accept a row from a different chunk or silently keep partial results',async()=>{
 const directory=Array.from({length:204},(_,i)=>shop(i+1,'Shopee'));
 const groups=[];
 const c={list:async(type,p)=>{
  groups.push(p.shopIdList.length);
  return p.shopIdList.map(shopId=>({shopId,publicId:'same-across-shops',currency:'IDR',amount:0}));
 }};
 const r=await feed.shopeePayout.load({c,shops:directory,...period});
 assert.deepEqual(groups,[100,100,4]);assert.equal(r.length,204);
 c.list=async()=>[{shopId:1}];
 await assert.rejects(feed.shopeePayout.load({c,shops:directory,...period}),{code:'UNEXPECTED_SHOP'});
 c.list=async(type,p)=>{
  if(p.shopIdList[0]===101)throw Error('second batch failed');
  return [];
 };
 await assert.rejects(feed.shopeePayout.load({c,shops:directory,...period}),/second batch failed/);
});

test('Shopee payout preserves amounts and exchange denominations separately, omitting payee and buyer data',async()=>{
 const row=await one('shopeePayout',{shopId:1,currency:'IDR',platform:'SHOPEE',siteCode:'ID',
  orderSn:'order',refundSn:'refund',transactionId:'001234567890123456789',transactionTimeFormatted:time,
  payoutExchangeAmount:'0.012300',payoutExchangeRate:'0.00034589',payoutExchangeCurrency:'USD',
  currentBalance:54,transactionFee:0,amount:-91,withdrawId:'withdrawal',rootWithdrawalId:'root',
  payoutPayeeId:'PRIVATE',description:'PRIVATE',reason:'PRIVATE',buyerName:'PRIVATE',paymentAccount:'PRIVATE'});
 assert.equal(row.transactionId,'001234567890123456789');assert.equal(row.time,time);
 assert.equal(row.currency,'IDR');assert.equal(row.amount,-91);assert.equal(row.transactionFee,0);
 assert.equal(row.payoutExchangeCurrency,'USD');assert.equal(row.payoutExchangeAmount,'0.012300');
 assert.equal(row.payoutExchangeRate,'0.00034589');assert.equal(row.currentBalance,54);
 assert.equal(row.refundSn,'refund');assert.equal(row.withdrawId,'withdrawal');assert.equal(row.rootWithdrawalId,'root');
 assert.equal(row.issue,'');
});

test('TikTok V2 preserves independent signed totals, refunds, commissions, and known nested shipping fees',async()=>{
 const row=await one('tiktokV2',{shopId:2,currency:'IDR',platform:'TikTok',commercePlatform:'TOKOPEDIA',
  typeCode:'ORDER',orderId:'1234567890123456789',settlementTimeFormatted:'2026-12-30',
  revenueAmount:200,totalFees:-12,feePlatformCommissionAmount:-4,feeAffiliateCommissionAmount:-6,
  taxGstAmount:-2,shippingCostAmount:-31,settlementAmount:157,sellerDiscountRefundAmount:3,udf35:3333,
  udf27:90,udf42:-8,udf43:241,udf44:3,udf45:-3,udf46:-2,udf47:'PRIVATE',udf100:7,
  shippingCostBreakDown:{actualShippingFeeAmount:-37,shippingFeeDiscountAmount:6,returnShippingFeeAmount:0,
   buyer:'PRIVATE',shippingCostSupplementaryComponent:{sellerShippingFeeDiscountAmount:2,bank:'PRIVATE'}}});
 assert.equal(row.issue,'');
 assert.equal(row.commercePlatform,'TOKOPEDIA');assert.equal(row.orderId,'1234567890123456789');
 assert.equal(row.settlementAmount,157);assert.equal(row.revenueAmount,200);assert.equal(row.totalFees,-12);
 assert.equal(row.feeAffiliateCommissionAmount,-6);assert.equal(row.taxGstAmount,-2);assert.equal(row.shippingCostAmount,-31);
 assert.equal(row.actualShippingFeeAmount,-37);assert.equal(row.shippingFeeDiscountAmount,6);
 assert.equal(row.returnShippingFeeAmount,0);assert.equal(row.sellerShippingFeeDiscountAmount,2);
 assert.equal(row.udf35,undefined);assert.equal(row.udf100,undefined);assert.equal(row.udf43,241);assert.equal(row.udf46,-2);
 assert.equal(row.udf27,90);assert.equal(row.udf42,-8);
 assert.equal(row.sellerDiscountAmount,undefined);assert.equal(row.adjustmentAmount,null);
});

test('TikTok withdrawals keep explicit zero, unknown currency and malformed amount distinct',async()=>{
 const row=await one('tiktokWithdrawal',{shopId:'2',withdrawalsId:'W01',status:'COMPLETED',amount:0,
  type:'withdrawal',withdrawalsCreateTimestamp:Date.parse('2026-12-30T06:00:00Z'),bankAccount:'PRIVATE'});
 assert.equal(row.amount,0);assert.equal(row.currency,null);assert.match(row.issue,/原币种/);
 assert.equal(row.withdrawalsId,'W01');assert.equal(row.time,'2026-12-30T06:00:00.000Z');
 for(const amount of [false,[],{},null,undefined,'','1e-2','+','PRIVATE',Number.POSITIVE_INFINITY]){
  const bad=await one('tiktokWithdrawal',{shopId:2,amount,currency:'IDR'});
  assert.equal(bad.amount,null);assert.match(bad.issue,/缺少金额/);
 }
});

test('Lazada separates fee transactions from balance movements and strips account metadata',async()=>{
 const fee=await one('lazadaTrade',{shopId:4,orderNo:'ORDER',transactionNumber:'L1',transactionDate:'2026-12-26',
  transactionType:'Fee',feeName:'Commission',amount:'-120.4600',vatInAmount:'-5.0',whtAmount:'0',
  sellerSku:'A1',currency:'IDR',details:'PRIVATE',comment:'PRIVATE'});
 assert.equal(fee.amount,'-120.4600');assert.equal(fee.vatInAmount,'-5.0');
 assert.equal(fee.sellerSku,'A1');assert.equal(fee.time,'2026-12-26');assert.equal(fee.issue,'');
 const b=await one('lazadaBalance',{shopName:extraShops[0].name,transactionNumber:'L2',transactionTimeFormatted:time,
  type:'Withdrawal',amount:42,currency:'IDR',remarks:'PRIVATE',payeeAccount:'PRIVATE',payeeDescription:'PRIVATE',
  payeeJson:'PRIVATE',customerId:'PRIVATE',trackingListJson:'PRIVATE'});
 assert.equal(b.shopId,'4');assert.equal(b.amount,42);assert.equal(b.issue,'');
 assert.equal(b.transactionNumber,'L2');
 await assert.rejects(feed.lazadaBalance.load({extraShops:[...extraShops,{...extraShops[0],id:'5'}],...period,
  c:{list:async()=>[{shopName:extraShops[0].name}]}}),{code:'UNEXPECTED_SHOP'});
});

test('invalid scopes fail safely, and legitimate adjustments to one order are not deduplicated by order',async()=>{
 for(const row of [{shopId:1},{shopId:2,siteCode:'TH'},{shopId:2,platform:'Shopee'},{}])
  await assert.rejects(one('tiktokV2',row),{code:'UNEXPECTED_SHOP'});
 const a={shopId:2,orderId:'same',publicId:'a'},b={...a,publicId:'b',adjustmentId:'ADJ'};
 const c={list:async()=>[a,b]};
 assert.equal((await feed.tiktokV2.load({c,shops,...period})).length,2);
 c.list=async()=>[a,a];
 await assert.rejects(feed.tiktokV2.load({c,shops,...period}),{code:'DUPLICATE_REPORT_ID'});
 c.list=async()=>assert.fail('invalid input must fail before request');
 await assert.rejects(feed.shopeePayout.load({c,shops,...period,from:'2026-12-24'}),{code:'INVALID_REPORT_PERIOD'});
 await assert.rejects(feed.tiktokV2.load({c,shops:[...shops,shops[1]],...period}),{code:'INVALID_REPORT_SHOP'});
});
