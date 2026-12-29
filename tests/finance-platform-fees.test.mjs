import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {platformFeeRows} from '../lib/finance-platform-fees.mjs';
import {ledgerDocuments} from '../lib/finance-ledger.mjs';

const day='2026-12-02',at='2026-12-03T08:00:00.000Z';
const shopee=(id,props={})=>({shopId:2,ordersn:'S-'+id,publicId:id,payoutTime:day,currency:'MYR',escrowAmount:40,...props});
const tiktok=(id,props={})=>({shopId:1,orderId:'T-'+id,publicId:id,settlementTime:day,currency:'MYR',settlementAmount:40,...props});
function setup(t){
 const {sqlite,db,users}=fixture();
 t.after(()=>sqlite.close());
 const raw=['TIKTOK','SHOPEE'].map((platform,i)=>({platform,shopId:i+1,name:'SHOP '+(i+1),currency:'MYR',
  siteCode:'MY',status:'UNLOCK',authExpiredStatus:'NORMAL'}));
 let current=[];
 const client={orders:async()=>[],list:async type=>{
  if(type==='QUERY_SHOP_LIST')return raw;
  if(type==='QUERY_TIKTOK_TRANSACTION_DETAIL_LIST')return current.filter(d=>d.shopId===1);
  if(type==='QUERY_SHOPEE_TRANSACTION_DETAIL_LIST')return current.filter(d=>d.shopId===2);
  return [];
 }};
 const svc=createQianyiSync({db:sqlite,client,credentials:()=>null,now:()=>new Date(at)});
 async function sync(records){
  current=records;
  const state=await svc.sync(users.admin,{date:day});
  assert.deepEqual(state.runs[0].summary.errors.filter(e=>e.resource.endsWith('Settlement')),[]);
 }
 const rows=async(from=day,to=day)=>platformFeeRows(db,{from,to,documents:await ledgerDocuments(db),
  shops:sqlite.prepare('SELECT id,name,site,channel,currency FROM qianyi_shops').all()});
 function document({key='STATEMENT',revision=1,status='active',shopId='1',fees=401,from=day,to=day,link}={}){
  const id=key+revision;
  sqlite.prepare('INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .run(id,'platform_settlement',key,revision,to,'TikTok','马来西亚','TikTok','MYR',4000,status,
    JSON.stringify({from,to,shopId,fees}),'TEST','TEST',users.finance.id,at);
  if(link)sqlite.prepare('INSERT INTO erp_finance_links VALUES(?,?,?)').run(link,id,at);
 }
 const fact=()=>sqlite.prepare("SELECT * FROM erp_latest_facts WHERE kind='settlement'").get();
 return {sqlite,users,sync,rows,document,fact};
}

test('真实同步路径只汇总对应平台的收费分项，忽略实付、净额、广告、达人、物流和税项',async t=>{
 const f=setup(t);
 const records=[
  shopee('S1',{commissionFee:'1.20',serviceFee:'0.75',sellerTransactionFee:0.4,campaignFee:0.01,orderAmsCommissionFee:9,
   buyerTotalAmount:100,actualShippingFee:8,shippingSellerProtectionFeeAmount:5,escrowTax:9,platformCommission:12}),
  tiktok('T1',{platformCommission:-2.01,transactionFee:-0.1,paymentFee:-0.1,mallServiceFee:-1,flatFee:-0.01,
   vat:-11,shippingFee:-1,affiliateAdsCommission:-5,affiliateCommission:-21,affiliateCommissionBeforePit:-30,serviceFee:-4})];
 await f.sync(records);
 const rows=await f.rows();
 assert.deepEqual(rows.map(r=>[r.channel,r.shop,r.shopId,r.amountMinor,r.basis]),[
  ['Shopee','SHOP 2','2',236,'reference'],['TikTok','SHOP 1','1',312,'reference']]);
 assert.ok(rows.every(r=>r.date===day&&r.to===day&&r.syncedAt===at&&r.currency==='MYR'));
 assert.match(rows[0].issue,/佣金、服务费/);assert.match(rows[1].issue,/平台佣金、交易费/);
 await f.sync(records);
 assert.deepEqual(await f.rows(),rows);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM erp_facts WHERE kind='settlement'").get().n,2);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,0);
});

test('结算日按店铺时区，先合并四位精度，明确的零费与未返回分开',async t=>{
 const f=setup(t);
 const payoutTime=Date.parse('2026-12-01T16:30:00Z');
 await f.sync([shopee('A',{payoutTime,commissionFee:0.0045}),shopee('B',{payoutTime,serviceFee:0.0045}),
  tiktok('T1',{platformCommission:0,transactionFee:0}),tiktok('T2',{buyerTotalAmount:40})]);
 const rows=await f.rows();
 assert.equal(rows.length,3);assert.equal(rows[0].amountMinor,1);assert.match(rows[0].reference,/2 笔/);
 assert.match(rows[0].issue,/佣金、服务费/);
 assert.equal(rows.find(r=>r.reference==='T1').amountMinor,0);
 assert.equal(rows.find(r=>r.reference==='T2').basis,'missing');
 assert.deepEqual(await f.rows('2026-12-01','2026-12-01'),[]);
});

test('退补、方向、重叠、币种或交易身份不明确时不推算平台费用，已删除记录不重现',async t=>{
 const f=setup(t);
 await f.sync([tiktok('F1',{settlementAmount:-5,platformCommission:-2}),
  tiktok('F2',{platformCommission:-0.5,transactionFee:2}),tiktok('F3',{platformCommission:-2,transactionFeeRefund:1}),
  tiktok('F4',{transactionFee:2,paymentFee:3}),tiktok('F5',{currency:'USD',platformCommission:5}),
  tiktok('F6',{platformCommission:true}),tiktok('F7',{platformCommission:10,adjustmentId:'ADJ'}),
  tiktok('F8',{platformCommission:3,isDeleted:true}),tiktok('F9',{platformCommission:1,settlementTime:null,updateTime:day}),
  shopee('F10',{refundsn:'R',serviceFee:7}),shopee('F11',{serviceFee:1}),shopee('F11',{serviceFee:2}),
  shopee('F12',{publicId:null,commissionFee:2}),shopee('F13',{publicId:true,serviceFee:1}),
  shopee('F14',{refundAmount:3,commissionFee:1}),tiktok('F15',{refund:-5,transactionFee:0.5}),
  shopee('F16',{offlineAdjustment:1,commissionFee:0.2})]);
 const rows=await f.rows();
 assert.ok(rows.length>6);
 assert.ok(rows.every(r=>r.amountMinor===null&&r.basis==='missing'&&r.issue));
 assert.ok(!rows.some(r=>r.reference==='F8'));
});

test('财务最新有效结算单取原币分，站点单覆盖同账期千易，不截断跨月费用',async t=>{
 const f=setup(t);
 await f.sync([tiktok('T1',{platformCommission:5}),shopee('S1',{serviceFee:3})]);
 f.document({shopId:null,from:'2026-11-30'});
 f.document({shopId:null,from:'2026-11-30',revision:2,fees:1234});
 f.document({key:'VOID',fees:123});f.document({key:'VOID',fees:123,status:'void',revision:2});
 const rows=await f.rows();
 assert.equal(rows.length,2);
 assert.deepEqual(rows.map(r=>[r.reference,r.amountMinor,r.basis,r.date,r.to]),[
  ['STATEMENT',1234,'confirmed','2026-11-30',day],['S1',300,'reference',day,day]]);
});

test('已关联的千易来源跨期不再计入，来源更新后旧财务单及重复来源均不计金额',async t=>{
 const f=setup(t);
 await f.sync([tiktok('T1',{platformCommission:5})]);
 f.document({from:'2026-11-01',to:'2026-11-30',link:f.fact().id});
 assert.deepEqual(await f.rows(),[]);
 assert.equal((await f.rows('2026-11-01','2026-11-30'))[0].amountMinor,401);
 await f.sync([tiktok('T1',{platformCommission:6})]);
 const rows=await f.rows('2026-11-01',day);
 assert.equal(rows.length,1);assert.equal(rows[0].basis,'missing');assert.equal(rows[0].amountMinor,null);
 assert.match(rows[0].issue,/新版本/);
});

test('非财务来源排除，重新打开后只读最新版本，重叠财务期间不计两份费用',async t=>{
 const f=setup(t);
 const decide=(rev,action)=>f.sqlite.prepare('INSERT INTO erp_source_decisions VALUES(?,?,?,?,?,?,?,?)')
  .run('DECISION-'+rev,f.fact().id,rev,action,'test','test',f.users.finance.id,at);
 await f.sync([shopee('S1',{serviceFee:2})]);
 await f.sync([shopee('S1',{serviceFee:5})]);
 decide(1,'not_financial');assert.deepEqual(await f.rows(),[]);
 decide(2,'reopen');assert.equal((await f.rows())[0].amountMinor,500);
 f.document({key:'A'});f.document({key:'B'});
 const confirmed=(await f.rows()).filter(r=>r.channel==='TikTok');
 assert.equal(confirmed.length,2);assert.ok(confirmed.every(r=>r.basis==='missing'&&r.amountMinor==null));
});
