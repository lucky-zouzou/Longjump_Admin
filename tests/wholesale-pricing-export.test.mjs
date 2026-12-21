import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {loadWholesaleExportSnapshot} from '../lib/wholesale-export.mjs';
import {wholesaleExportSheets} from '../lib/wholesale-finance.mjs';
import {translateWholesale} from '../lib/wholesale-i18n.mjs';

const period={month:'2026-08',asOfDate:'2026-08-31',exportedAt:'2026-08-31T12:00:00Z'};
const price=sku=>({sku,priceVersion:0,purchaseCost:'80000',freightCost:'0',taxCost:'0',inboundCost:'0',
 standardMarkup:'25',minimumMarkup:'20',rounding:'100',longTerm:true,costReference:'TEST-EXPORT',reason:'核价测试',costConfirmed:true});
const setup=async t=>{
 const f=fixture({catalogPrices:false,workflowVersion:2});
 t.after(()=>f.sqlite.close());
 await f.call(f.users.finance,'pricePublish',price('BAG-A'));
 const id=await f.create({saleType:'cash',terms:'prepaid',items:[
  {sku:'BAG-A',qty:2,unitPrice:100000},{sku:'BAG-B',qty:3,unitPrice:98765}
 ]});
 return {...f,id};
};
test('待核价混合单整单不计应收，单次只读批次按订单归属与系列取价，双语导出区分拟价和成交价',async t=>{
 const f=await setup(t);
 await f.create({saleType:'cash',terms:'prepaid',who:f.users.sales2,items:[{sku:'BAG-B',qty:1,unitPrice:11111}]});
 f.sqlite.prepare("UPDATE sku_settings SET product_series='S1' WHERE sku='BAG-A'").run();
 const batch=f.db.batch;
 let batches=0;
 f.db.batch=statements=>{batches++;return batch(statements);};
 const snapshot=await loadWholesaleExportSnapshot(f.db,f.users.sales,'S1');
 assert.equal(batches,1);
 assert.equal(snapshot.orders.length,1);
 const [o]=snapshot.orders;
 assert.equal(o.id,f.id);assert.equal(o.outstanding,0);assert.equal(o.payable,0);assert.equal(o.invoiceRemaining,0);
 assert.deepEqual(o.pendingPriceSkus,['BAG-B']);assert.equal(o.paymentStatus,'待核价');
 assert.doesNotMatch(JSON.stringify(snapshot),/TEST-EXPORT|"unit_price":11111|minimumPrice/);
 for(const mode of ['all','month','filtered'])for(const language of ['zh','id']){
  const sheets=wholesaleExportSheets(snapshot,{mode,language,...period});
  const col=(sheet,row,name)=>sheet.rows[row][sheet.headers.indexOf(translateWholesale(language,name))];
  const order=sheets[mode==='month'?1:0],lines=sheets[mode==='month'?2:1];
  assert.equal(col(order,0,'当前原订单金额IDR'),'');
  assert.equal(order.rows[0].at(-1),496295);
  for(const header of ['当前合同待收款IDR','已出库待收款IDR','确认销售额IDR'])assert.equal(col(order,0,header),0);
  for(const header of ['当前履约状态','开票记录状态','当前合同回款状态'])assert.equal(col(order,0,header),translateWholesale(language,'待核价'));
  assert.equal(col(lines,0,'成交单价IDR'),100000);assert.equal(col(lines,1,'成交单价IDR'),'');
  assert.deepEqual(lines.rows[1].slice(-3),[translateWholesale(language,'待核价'),98765,296295]);
  assert.equal(lines.headers.length,lines.rows[1].length);
  assert.equal(order.headers.length,order.rows[0].length);
  if(mode==='month')assert.equal(col(sheets[0],0,'期末应收IDR'),0);
  if(language==='id')assert.doesNotMatch(JSON.stringify([lines.headers,order.headers,lines.rows[1].slice(-3)]),/[\u3400-\u9fff]/);
 }
 assert.equal((await loadWholesaleExportSnapshot(f.db,f.users.sales2,'S1')).orders.length,0);
 assert.equal((await loadWholesaleExportSnapshot(f.db,f.users.sales)).orders.length,1);
});
test('新价关联原单后保留拟价直至审批，已审批订单正常计收，停用目录价不追溯修改',async t=>{
 const f=await setup(t);
 const read=async()=>loadWholesaleExportSnapshot(f.db,f.users.finance);
 await f.call(f.users.finance,'pricePublish',price('BAG-B'));
 const linked=await read(),[pending]=linked.orders;
 assert.deepEqual(pending.pendingPriceSkus,[]);
 assert.deepEqual(pending.priceResolvedSkus,['BAG-B']);
 assert.equal(pending.outstanding,0);assert.equal(pending.paymentStatus,'待审批');
 const lines=wholesaleExportSheets(linked,period)[1];
 assert.deepEqual(lines.rows[1].slice(-3),['已核价，待审批',98765,296295]);
 await f.change(f.users.supply,f.id,'orderApprove',{
  supplyUserId:f.users.supply.id,logisticsUserId:f.users.supply.id,stockBasisConfirmed:true,
  priceVersions:{'BAG-A':1,'BAG-B':1},contractReference:'TEST',reason:'库存已复核',reservationExpiresAt:new Date(Date.now()+3600000).toISOString()
 });
 await f.call(f.users.finance,'priceWithdraw',{sku:'BAG-B',priceVersion:1,reason:'暂停该商品报价'});
 const approved=await read(),[order]=approved.orders;
 assert.equal(order.id,f.id);assert.equal(order.outstanding,496295);
 const [summary,items]=wholesaleExportSheets(approved,period);
 assert.equal(summary.rows[0][summary.headers.indexOf('当前原订单金额IDR')],496295);
 assert.equal(items.rows[1][items.headers.indexOf('成交单价IDR')],98765);
 assert.ok(!items.headers.includes('拟成交单价 IDR'));
});
