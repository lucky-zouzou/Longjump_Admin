import test from 'node:test';
import assert from 'node:assert/strict';
import {orderServices,orderFeeds} from '../server/qianyi-order-cost.mjs';
import {sanitizeQianyiOrder} from '../lib/qianyi-model.mjs';

const [cost,pickup]=orderFeeds;
const shops=[{id:'72',name:'ID test',active:1,currency:'IDR'}];
const part=(extra={})=>({type:'PURCHASE',businessNumber:'P-1',quantity:2,purchasePrice:'0.29',purchasePriceUnit:'CNY',...extra});
const line=(extra={})=>({sku:'ABC',quantity:'2',orderSkuId:11,sourceOrderList:[part()],...extra});
const order=(extra={})=>({orderNumber:'O1',onlineOrderNumber:'ON-123',shopId:72,shop:shops[0].name,
 currency:'IDR',status:'SHIPPED',skuList:[line()],...extra});
const clean=(extra={})=>sanitizeQianyiOrder(order(extra));
const load=(result,orders=[clean()])=>cost.load({orders,shops,c:{query:async()=>({result})}});

test('read-only source order and pickup service contracts use different batch shapes',async()=>{
 assert.deepEqual(orderServices,{QUERY_SKU_SOURCE_ORDER:'salesOrder',QUERY_ORDER_PICK_UP_STATUS:'salesOrder'});
 const orders=Array.from({length:105},(_,i)=>clean({orderNumber:'O'+i}));
 const queries=[];
 const c={query:async (type,p)=>{
  queries.push({type,p});
  assert.deepEqual(Object.keys(p),['orderNumbers']);
  return {result:[]};
 }};
 assert.deepEqual(await cost.load({shops,c,orders:[]}),[]);
 assert.deepEqual(await pickup.load({shops,c,orders:[clean({isDeleted:1})]}),[]);
 assert.equal(queries.length,0);
 const missing=await cost.load({shops,c,orders});
 assert.equal(missing.length,105);assert.ok(missing.every(r=>r.issue));
 assert.ok(queries.every(x=>x.type==='QUERY_SKU_SOURCE_ORDER'));
 assert.deepEqual(queries.map(x=>x.p.orderNumbers.split(',').length),[50,50,5]);
 assert.equal(queries.map(x=>x.p.orderNumbers).join(','),orders.map(x=>x.orderNumber).join(','));
 queries.length=0;
 await pickup.load({shops,c,orders});
 assert.ok(queries.every(x=>x.type==='QUERY_ORDER_PICK_UP_STATUS'));
 assert.deepEqual(queries.flatMap(x=>x.p.orderNumbers),orders.map(x=>x.orderNumber));
 const large=orders.map(o=>({...o,orderNumber:o.orderNumber.padStart(50,'A')}));
 queries.length=0;
 await cost.load({shops,c,orders:large});
 assert.ok(queries.every(x=>x.p.orderNumbers.length<=2000));
 assert.deepEqual(queries.map(x=>x.p.orderNumbers.split(',').length),[39,39,27]);
});

test('source allocations keep each charge in its own currency, ignoring personal and custom fields',async()=>{
 const a=part({quantity:1,firstLegPrice:14.5584,firstLegPriceUnit:'IDR',transferPrice:0,transferPriceUnit:'CNY',buyerMessage:'DO_NOT_COPY'});
 const b=part({businessNumber:'P-2',quantity:1,purchasePrice:'0.1755'});
 const data=order({shopId:undefined,buyer:{phone:'DO_NOT_COPY'},warehouseId:17,warehouse:'Test',
  sellerRemarks:'DO_NOT_COPY',skuList:[line({sourceOrderList:[a,b],buyerMessage:'DO_NOT_COPY'})]});
 const rows=await load([data]);
 assert.equal(rows.length,2);
 assert.ok(rows.every(x=>!x.issue&&x.shopId==='72'&&x.warehouseId==='17'&&x.orderSkuId==='11'&&x.lineQty===2&&x.quantity===1));
 assert.equal(rows[0].purchaseAmount,0.29);assert.equal(rows[0].firstLegAmount,14.5584);
 assert.equal(rows[0].transferAmount,0);
 assert.equal(rows[1].firstLegAmount,null);assert.equal(rows[1].purchaseAmount,0.1755);
 assert.equal(rows[0].firstLegPriceUnit,'IDR');assert.equal(rows[0].purchasePriceUnit,'CNY');
 assert.equal(JSON.stringify(rows).includes('DO_NOT_COPY'),false);
 assert.deepEqual(rows.map(r=>r.businessNumber),['P-1','P-2']);
 assert.ok(rows.every(r=>Object.keys(r).every(k=>k in cost.columns)));
});

test('component rows cross-check order line IDs and do not charge the combined parent',async()=>{
 const skuList=[line({sourceCombinedSku:'PARENT'}),line({orderSkuId:14,sku:'XYZ',quantity:3,sourceCombinedSku:'PARENT'})];
 const source=order({skuList:[line({sku:'PARENT',orderSkuId:10,subSkuList:[
  line({orderSkuId:14,sku:'XYZ',quantity:3,sourceOrderList:[part({quantity:3,purchasePrice:0.1})]}),line()]})]});
 const rows=await load([source],[clean({skuList})]);
 assert.equal(rows.length,2);
 assert.ok(rows.every(r=>r.sourceCombinedSku==='PARENT'&&!r.issue));
 assert.deepEqual(rows.map(r=>[r.sku,r.purchaseAmount]),[['ABC',0.58],['XYZ',0.3]]);
});

test('missing cost, duplicate documents and inconsistent line identities do not generate trusted costs',async()=>{
 for(const skuList of [[],[line({sourceOrderList:[]})],[line({sourceOrderList:[part({quantity:1}),part({quantity:1})]})],
  [line({sourceOrderList:[part({quantity:1})]})],[line({sku:'OTHER'})],[line({quantity:1})],
  [line({orderSkuId:7})],[line(),line()],[line(),line({orderSkuId:9})]]){
  const [row]=await load([order({skuList})]);
  assert.ok(row.issue);assert.equal(row.purchaseAmount,undefined);
 }
 for(const extra of [{purchasePrice:null},{purchasePrice:true},{purchasePrice:-0.1},{purchasePrice:'1.2.3'},{purchasePriceUnit:''},
  {purchasePrice:'9007199254740991'},{purchasePriceUnit:'cash'}]){
  const [row]=await load([order({skuList:[line({sourceOrderList:[part(extra)]})]})]);
  assert.ok(row.issue);assert.equal(row.purchaseAmount,null);
 }
});

test('out-of-scope or incomplete API results fail the feed before it can replace the last snapshot',async()=>{
 for(const sample of [[order({shop:'elsewhere'})],[order({shopId:16})],[order({onlineOrderNumber:'another'})],
  [order(),order()],[order({orderNumber:'BAD'})],null])await assert.rejects(load(sample),{status:502});
 await assert.rejects(cost.load({shops,orders:[clean()],c:{query:async()=>({result:[],total:1})}}),{code:'INCOMPLETE_ORDER_DETAIL'});
 for(const orders of [[clean(),clean()],[clean({orderNumber:'O1,O2'})],[clean({shopId:'unknown'})]]){
  await assert.rejects(cost.load({shops,orders,c:{query:async()=>assert.fail('invalid scope cannot be queried')}}),{status:502});
 }
});

test('missing identity, detail and price fields isolate only the affected orders',async()=>{
 const orders=['O1','O2','O3','O4','O5'].map(orderNumber=>clean({orderNumber}));
 const rows=await load([order({orderNumber:'O2',shop:undefined,shopId:undefined}),order({orderNumber:'O3',skuList:null}),
  order({orderNumber:'O4',skuList:[line({sourceOrderList:[part({purchasePrice:null})]})]}),order({orderNumber:'O5'}),{}],orders);
 assert.equal(rows.length,5);
 assert.deepEqual(rows.map(r=>Boolean(r.issue)),[true,true,true,true,false]);
 assert.equal(rows[4].purchaseAmount,0.58);
});

test('pickup preserves false versus unknown and correlates out-of-order results strictly by ERP number',async()=>{
 const orders=['O1','O2','O3','O4'].map(orderNumber=>clean({orderNumber}));
 const c={query:async()=>({result:[
  {orderNumber:'O2',trackingNumber:'TRACK',status:'SHIPPED',isPicked:true,buyer:'DO_NOT_COPY'},
  {orderNumber:'O3',status:'WAIT_SHIP'},{orderNumber:'O1',status:'SHIPPED',isPicked:false},
 ]})};
 const rows=await pickup.load({orders,c,shops});
 assert.deepEqual(rows.map(r=>r.isPicked),[false,true,null,null]);
 assert.deepEqual(rows.map(r=>r.pickupStatus),['未揽收','已揽收','待核实','待核实']);
 assert.deepEqual(rows.map(r=>Boolean(r.issue)),[false,false,true,true]);
 assert.equal(rows[1].trackingNumber,'TRACK');
 assert.equal(JSON.stringify(rows).includes('DO_NOT_COPY'),false);
});
