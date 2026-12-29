import assert from 'node:assert/strict';
import test from 'node:test';
import {productCostRows} from '../lib/finance-product-costs.mjs';
import {reviewedLandedEvidence} from '../lib/shop-finance-bridge.mjs';

const syncedAt='2026-12-29T02:00:00.000Z';
const sale={id:'sale-1',date:'2026-12-26',site:'印尼',channel:'Shopee',sku:'BAG-A',qty:3,reference:'发货日报 12-26'};
const product={sku:'BAG-A',enable:1,type:'SINGLE',purchaseCost:'1.0050',purchaseCostUnit:'CNY'};
const rows=overrides=>productCostRows({sales:[sale],products:[product],landed:new Map(),syncedAt,...overrides});

test('采购估算按原币单价乘发货件数后才取分，保持销售依据和日期，不重复计算',()=>{
 const sales=[sale,{...sale,id:'sale-2',qty:1,sku:'bag-B'}];
 const products=[product,{...product,sku:'BAG-B',purchaseCost:1.005,purchaseCostUnit:'USD'}];
 const before=structuredClone({sales,products});
 const costs=rows({sales,products});
 assert.deepEqual(costs.map(c=>[c.sku,c.qty,c.basis,c.currency,c.amountMinor]),[
  ['BAG-A',3,'reference','CNY',302],['bag-B',1,'reference','USD',101]
 ]);
 assert.equal(costs[0].reference,sale.reference);
 assert.equal(costs[0].date,sale.date);assert.equal(costs[0].to,sale.date);
 assert.match(costs[0].source,/千易.*采购/);
 assert.deepEqual({sales,products},before);
 assert.deepEqual(rows({sales:[]}),[]);
});

test('财务核定到岸成本按销售 ID 优先，跨批次相加，广告及平台费不计入商品成本',()=>{
 const line={salesRecordId:sale.id,sku:sale.sku,ticketKey:'T',costRecordId:'cost',costs:{product:1000,sea:120,tax:12,inbound:3,platform:500}};
 const evidence=[{...line,lineKey:'A',qty:1},{...line,lineKey:'B',qty:2}];
 const ctx={sales:[{...sale,business_date:sale.date}],state:{
  orders:[{evidence,data:{salesBasis:{[sale.id]:JSON.stringify([sale.id,sale.qty,null,null,null,sale.date])}}}],
  lots:evidence.map(e=>({ticket:{business_key:'T',id:'cost',reviewed_at:syncedAt},lineKey:e.lineKey,qty:e.qty,used:e.qty,missing:[]})),
  usedSales:new Map([[sale.id,sale.qty]])
 }};
 const landed=reviewedLandedEvidence(ctx);
 const [actual,other]=rows({sales:[sale,{...sale,id:'other'}],landed});
 assert.equal(actual.basis,'confirmed');assert.equal(actual.amountMinor,2270);assert.equal(actual.currency,'CNY');
 assert.match(actual.source,/海运.*税费.*入仓/);
 assert.equal(other.basis,'reference');assert.equal(other.amountMinor,302);
 assert.equal(rows({landed,products:[],syncedAt:null})[0].amountMinor,2270);
 ctx.state.lots[0].ticket.reviewed_at=null;
 assert.equal(rows({landed:reviewedLandedEvidence(ctx)})[0].basis,'reference');
 assert.equal(rows({landed:new Map([[sale.id,[evidence[0]]]])})[0].amountMinor,302);
});

test('SKU 首选精确值，非唯一的大小写匹配、重复原值和不同规格不自动估算',()=>{
 const other={...product,sku:'bag-a',purchaseCost:99};
 assert.equal(rows({products:[other,product]})[0].amountMinor,302);
 for(const input of [
  {products:[other,{...product,sku:'Bag-A'}]},
  {products:[product,{...product,sku:' BAG-A '}]},
  {products:[{...product,sku:'BAG-A-S'}]},
  {products:[]},{products:null},{syncedAt:null},{syncedAt:'bad'},
  {sales:[{...sale,qty:0}]},{sales:[{...sale,qty:1.2}]},{sales:[{...sale,sku:''}]}
 ]){
  const [row]=rows(input);assert.equal(row.basis,'missing');assert.equal(row.amountMinor,null);assert.ok(row.issue);
 }
});

test('禁用、无币种、未知采购价、精度溢出均不以售价、零或默认人民币补齐',()=>{
 for(const change of [
  {enable:0},{enable:'0'},{enable:undefined},{type:'COMBINATION'},
  ...['',undefined,'件','XXX'].map(purchaseCostUnit=>({purchaseCostUnit})),
  ...[0,-1,NaN,null,undefined,' ','1,200','1.00001','0.0001',true,[],1e20].map(purchaseCost=>({purchaseCost}))
 ]){
  const [row]=rows({products:[{...product,price:99,priceUnit:'CNY',...change}]});
  assert.equal(row.basis,'missing');assert.equal(row.amountMinor,null);assert.ok(row.issue);
 }
});
