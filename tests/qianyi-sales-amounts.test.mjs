import test from 'node:test';
import assert from 'node:assert/strict';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {readSalesDashboard} from '../lib/sales-dashboard.mjs';
import {convertSalesSummary} from '../lib/sales-fx.mjs';
import {fixture} from './fixtures.mjs';

const day='2026-12-07',today='2026-12-08',now=()=>new Date(today+'T07:00:00Z');
const shop={shopId:1,name:'ID SHOP',siteCode:'ID',platform:'SHOPEE',currency:'IDR',status:'UNLOCK',authExpiredStatus:'NORMAL'};
const item=(n,extra={})=>({orderSkuId:n,sku:'BAG-A',quantity:1,payAmount:0,tag:{},...extra});
const sale=(n,extra={})=>({orderNumber:'erp'+n,onlineOrderNumber:'online'+n,salesRecordNumber:'ref'+n,
 shopId:1,shop:shop.name,platform:'SHOPEE',siteCode:'ID',status:'SHIPPED',isOriginalOrder:true,currency:'USD',
 totalAmount:0,tag:{},shippingTime:Date.parse(day+'T06:00:00Z'),skuList:[item(n)],...extra});
const payout=(n,extra={})=>({shopId:1,publicId:'tx'+n,ordersn:'ref'+n,currency:'IDR',buyerTotalAmount:100000,escrowAmount:70000,
 refundAmount:0,payoutTime:Date.parse(day+'T08:00:00Z'),...extra});

function setup(t,orders,settlements,shops=[shop]){
 const f=fixture(),db=f.sqlite,returns=[];
 t.after(()=>db.close());
 const client={orders:async()=>orders,list:async type=>({QUERY_SHOP_LIST:shops,
   QUERY_SHOPEE_TRANSACTION_DETAIL_LIST:settlements,QUERY_RETURN_ORDER_LIST:returns}[type]||[])};
 const service=createQianyiSync({db,client,credentials:()=>null,now});
 service.configure(f.users.admin,{version:0,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});
 async function sync(options={},expectedErrors=[]){
  const result=await service.sync(f.users.admin,{date:day,...options});
  const summary=result.runs[0].summary;
  assert.deepEqual(summary.errors.map(e=>e.resource),expectedErrors);
  return summary.counts;
 }
 async function read(financial=false,actor=f.users.admin){
  const report=await readSalesDashboard(f.db,actor,{from:day,to:day},today,financial);
  return convertSalesSummary(report,{status:'fresh',rates:{CNY:1,IDR:2000,USD:0.15}});
 }
 return {db,sync,read,returns,client,users:f.users};
}

test('同店销售记录号精确关联买家实付，部分匹配、迟到流水及重复同步不改原单和出库',async t=>{
 const settlements=[payout(1)];
 const {db,sync,read}=setup(t,[sale(1),sale(2)],settlements);
 const counts=await sync();
 assert.equal(counts.amountCheckedQty,2);
 assert.equal(counts.amountRecoveredQty,1);
 const first=await read();
 assert.equal(first.total.qty,2);
 assert.equal(first.total.knownQty,1);
 assert.equal(first.total.knownAveragePrice,50);
 assert.equal(first.total.averagePrice,null);
 assert.equal(first.total.amountCoverage,.5);
 assert.equal(first.amountIssues[0].qty,1);
 assert.equal(first.recoveries[0].shopName,shop.name);
 assert.match(first.recoveries[0].reason,/销售记录号/);
 const finance=await read(true);
 assert.equal(finance.total.revenueCny,null);
 const original=db.prepare('SELECT * FROM sales_records').all();
 assert.equal(original.length,1);
 assert.equal(original[0].reported_amount,0);
 assert.equal(original[0].currency,'USD');
 const movements=db.prepare('SELECT * FROM inventory_movements').all();
 assert.equal(movements.length,1);
 settlements.push(payout(2,{ordersn:'online2',buyerTotalAmount:120000}));
 for(let i=0;i<2;i++){
  await sync();
  const full=await read();
  assert.equal(full.total.qty,2);
  assert.equal(full.total.recoveredQty,2);
  assert.equal(full.total.revenueCny,110);
  assert.equal(full.total.averagePrice,55);
  assert.equal(full.amountIssues.length,0);
  assert.deepEqual(db.prepare('SELECT * FROM sales_records').all(),original);
  assert.deepEqual(db.prepare('SELECT * FROM inventory_movements').all(),movements);
 }
});

test('退款、退货、币种和关联编号冲突、缺少实付、拆单与重复匹配均不认作销售额',async t=>{
 const orders=[sale(1),sale(2),sale(3),sale(4,{tag:{split:true}}),sale(5),sale(6,{salesRecordNumber:'ref5'}),
  sale(7),sale(8),sale(9)];
 const {sync,read,returns}=setup(t,orders,[payout(1,{refundAmount:1}),payout(2,{currency:'PHP'}),
  payout(3,{buyerTotalAmount:null}),payout(4),payout(5),payout(7),payout(7,{publicId:'other'}),payout(8),
  payout(9,{shopId:2})],[shop,{...shop,shopId:2,name:'ID SHOP 2'}]);
 returns.push({returnNumber:'R8',orderNumber:'erp8',shopId:1,updateTime:Date.parse(day+'T08:00:00Z')});
 const counts=await sync();
 assert.equal(counts.amountCheckedQty,9);
 assert.equal(counts.amountRecoveredQty,0);
 const {total,amountIssues}=await read();
 assert.equal(total.knownAveragePrice,null);
 assert.equal(total.missingQty,9);
 assert.equal(amountIssues.reduce((n,x)=>n+x.qty,0),9);
});

test('平台流水修订退款，已恢复金额撤回，销量仍保留',async t=>{
 const settlements=[payout(1)];
 const {sync,read}=setup(t,[sale(1)],settlements);
 await sync();
 assert.equal((await read()).total.averagePrice,50);
 settlements[0]=payout(1,{refundAmount:100000});
 await sync();
 const {total,amountIssues}=await read();
 assert.equal(total.averagePrice,null);
 assert.equal(total.missingQty,1);
 assert.match(amountIssues[0].reason,/退款/);
});

test('千易本币单行总额只取一次，和平台金额冲突的订单继续待核',async t=>{
 const native=n=>sale(n,{currency:'IDR',totalAmount:200000,waitCollection:0,skuList:[item(n,{quantity:2,payAmount:null})]});
 const {sync,read}=setup(t,[native(1),native(2),{...native(3),waitCollection:200000},native(4)],[payout(2),payout(4,{buyerTotalAmount:0})]);
 await sync();
 const {total,amountIssues}=await read();
 assert.equal(total.qty,8);
 assert.equal(total.revenueCny,100);
 assert.equal(total.knownAveragePrice,50);
 assert.equal(total.missingQty,6);
 assert.equal(amountIssues.find(x=>x.reason.includes('不一致')).qty,4);
 assert.equal(amountIssues.find(x=>x.reason.includes('足额收款')).qty,2);
});


test('分店运营的均价和补齐明细不含同平台其他店铺，收回分配后不可查看',async t=>{
 const {db,sync,read,users}=setup(t,[sale(1),sale(2,{shopId:2})],[payout(1),payout(2,{shopId:2,buyerTotalAmount:200000})],
  [shop,{...shop,shopId:2,name:'OTHER SHOP'}]);
 await sync();
 const operator={...users.indonesia,channel:'Shopee'};
 const assign=db.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)');
 assign.run('1',operator.id,'TEST',users.admin.id,day);
 assign.run('2',users.malaysia.id,'TEST',users.admin.id,day);
 assert.equal((await read()).total.averagePrice,75);
 const scoped=await read(false,operator);
 assert.equal(scoped.total.averagePrice,50);
 assert.equal(scoped.total.qty,1);
 assert.equal(scoped.recoveries.length,1);
 assert.equal(scoped.recoveries[0].shopName,shop.name);
 assert.doesNotMatch(JSON.stringify(scoped),/OTHER SHOP/);
 db.prepare("DELETE FROM operator_shop_assignments WHERE shop_id='1'").run();
 assert.equal((await read(false,operator)).total.qty,0);
});

test('其他平台失败不阻塞 Shopee，退货接口不可用时不采信新增支付，库存同步不触发核价',async t=>{
 const {client,read,sync,db}=setup(t,[sale(1)],[payout(1)],[shop,{...shop,shopId:2,platform:'TIKTOK',name:'TK'}]);
 const list=client.list;
 let failed='QUERY_RETURN_ORDER_LIST';
 client.list=async type=>{if(type===failed)throw Error('source not available');return list(type);};
 assert.equal((await sync({},['returns'])).amountRecoveredQty,undefined);
 assert.equal((await read()).total.knownQty,0);
 failed='QUERY_TIKTOK_TRANSACTION_DETAIL_LIST';
 assert.equal((await sync({},['TikTokSettlement'])).amountRecoveredQty,1);
 db.exec("UPDATE qianyi_settings SET stock_source='qianyi' WHERE id=1");
 // Empty warehouse response is still an inventory-only retry.
 assert.equal((await sync({stockOnly:true},['inventory'])).amountCheckedQty,undefined);
 assert.equal((await read()).total.averagePrice,50);
});

test('其他日期同步发现新的退货凭证时，旧金额立即失效',async t=>{
 const orders=[sale(1)],{db,read,sync,returns}=setup(t,orders,[payout(1)]);
 await sync();
 assert.equal((await read()).total.averagePrice,50);
 // Sync a different day with a late return outside its regular order window.
 orders.length=0;
 returns.push({returnNumber:'r',onlineOrderNumber:'ref1',shopId:1,updateTime:Date.parse(day+'T08:00:00Z')});
 await sync({date:'2026-12-06'});
 assert.equal(db.prepare('SELECT amount FROM qianyi_amount_lines').get().amount,null);
 assert.equal((await read()).total.missingQty,1);
});
