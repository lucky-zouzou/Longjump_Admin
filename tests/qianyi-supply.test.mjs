import test from 'node:test';
import assert from 'node:assert/strict';
import {supplyFeeds,supplyServices} from '../server/qianyi-supply.mjs';

const from='2026-12-22',date='2026-12-28';
const dates={updateTimeFrom:from,updateTimeTo:date};
const times={updateTimeFrom:from+' 00:00:00',updateTimeTo:date+' 23:59:59'};
const feed=key=>supplyFeeds.find(f=>f.key===key);
const privateData={buyerTitle:'PRIVATE',forwarder:'PRIVATE',remark:'PRIVATE',phone:'PRIVATE',address:'PRIVATE',customFieldValueList:[{value:'PRIVATE'}]};
function read(key,rows,extra={}){
 const f=feed(key),calls=[];
 const c={list:async(...params)=>{calls.push(params);return rows;}};
 return f.load({c,from,date,...extra}).then(result=>{
  assert.equal(calls.length,1);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  for(const row of result){
   assert.deepEqual(Object.keys(row).sort(),Object.keys(f.columns).sort());
   assert.ok(Object.values(row).every(x=>x===null||typeof x==='string'||typeof x==='number'));
  }
  return {params:calls[0],result};
 });
}
test('supply adapters allow only documented read services on purchase and firstLeg',()=>{
 assert.deepEqual(supplyServices,{
  QUERY_PURCHASE_ORDER_LIST:'purchase',QUERY_PURCHASE_PLAN_LIST:'purchase',QUERY_FIRST_LEG_ORDER_LIST:'firstLeg',
  QUERY_FIRST_LRG_TRACKING_PACKAGE:'firstLeg',QUERY_FIRST_LRG_LOGISTICS:'firstLeg',
 });
 assert.deepEqual(supplyFeeds.filter(f=>f.lookup).map(f=>f.key),['supplyWarehouseLogistics']);
});
test('purchase keeps real zeroes and unknowns distinct, and order shipping only once',async()=>{
 const purchase={...privateData,purchaseNumber:'P1',status:'ORDERED',purchasePriceUnit:'CNY',shippingCost:'12.30',asnNumber:'ASN1',
  skuList:[{sku:'X',isDeleted:1},{sku:'A',purchaseQuantity:'2',purchasePrice:'9.8123',...privateData},{sku:'B',purchaseQuantity:0,purchasePrice:0},{sku:'C'}]};
 const {params,result}=await read('supplyPurchase',[purchase,{isDeleted:1,purchaseNumber:'P2'}]);
 assert.deepEqual(params,['QUERY_PURCHASE_ORDER_LIST',dates]);
 assert.deepEqual(result.map(r=>[r.sku,r.purchaseQuantity,r.purchasePrice,r.shippingCost,r.asnNumber,r.purchasePriceUnit]),
  [['A',2,9.8123,12.3,'ASN1','CNY'],['B',0,0,null,'ASN1','CNY'],['C',null,null,null,'ASN1','CNY']]);
});
test('purchase plans keep SKU quantities independent from document totals and references',async()=>{
 const {params,result}=await read('supplyPurchasePlan',[{
  planNumber:'PP1',status:'AUDIT',purchaseNumberList:['P1','P2'],...privateData,totalActualQuantity:7,
  purchasePlanSkuList:[{sku:'A',planQuantity:5,actualQuantity:4,warehouseId:9,planDate:'2027-01-02',...privateData},{sku:'B',planQuantity:3,actualQuantity:3}],
 }]);
 assert.deepEqual(params,['QUERY_PURCHASE_PLAN_LIST',times]);
 assert.deepEqual(result.map(r=>[r.purchaseNumbers,r.sku,r.planQuantity,r.actualQuantity,r.warehouseId]),[['P1、P2','A',5,4,'9'],['P1、P2','B',3,3,null]]);
});
test('first leg preserves separate inbound lots and unconverted allocation values',async()=>{
 const {params,result}=await read('supplyFirstLeg',[{
  firstLegNumber:'T1',status:'RECEIVING',asnNumber:'A1',trackNumber:'000573',...privateData,
  warehouseId:1,destWarehouseId:2,feeList:[{...privateData,amount:999}],
  skuList:[{sku:'A',originAsnNumber:'P1',expectedQuantity:10,receiveQuantity:8,singleCustomCost:'0.34',skuCustomCost:'3.4000',...privateData},
   {sku:'A',originAsnNumber:'P2',expectedQuantity:2,receiveQuantity:0}],
 }]);
 assert.deepEqual(params,['QUERY_FIRST_LEG_ORDER_LIST',dates]);
 assert.deepEqual(result.map(r=>[r.originAsnNumber,r.expectedQuantity,r.receiveQuantity,r.singleCustomCost,r.skuCustomCost]),
  [['P1',10,8,0.34,3.4],['P2',2,0,null,null]]);
 assert.equal(result[0].trackNumber,'000573');
 assert.equal(result[0].destWarehouseId,'2');
});
test('tracking queries the update window once and links only unambiguous known orders',async()=>{
 const orders=[
  {orderNumber:'S1',onlineOrderNumber:'001',shopId:9,shop:'MY'},
  {orderNumber:'S2',onlineOrderNumber:'002',shopId:8},
  {orderNumber:'S3',shopId:7},{orderNumber:'S3',shopId:6},
 ];
 const rows=['S1','S2','S3','S4'].map(orderNumber=>({
  orderNumber,onlineOrderId:'001',trackingNumber:'T'+orderNumber,carrier:'A',status:'NOT_FOUND',eventList:[{event:'PRIVATE'}],
 }));
 const {params,result}=await read('supplyTracking',rows,{orders});
 assert.deepEqual(params,['QUERY_FIRST_LRG_TRACKING_PACKAGE',{...times,returnDetails:false}]);
 assert.deepEqual(result.map(r=>r.shopId),['9',null,null,null]);
});
test('single warehouse lookup requires one exact active warehouse and does not page',async()=>{
 const w={name:'Jakarta',status:'UNLOCK'},warehouses=[w],calls=[];
 const load=feed('supplyWarehouseLogistics').load;
 const c={query:async (...params)=>{calls.push(params);return {result:[{id:123,logisticsName:'Route A',...privateData}]};}};
 for(const input of [{text:''},{text:'Jak'},{text:w.name,warehouses:[{...w,status:'LOCK'}]},{text:w.name,warehouses:[w,w]}]){
  await assert.rejects(load({c,warehouses,...input}),{code:'WAREHOUSE_REQUIRED'});
 }
 assert.deepEqual(calls,[]);
 const result=await load({c,warehouses,text:' Jakarta '});
 assert.deepEqual(calls,[['QUERY_FIRST_LRG_LOGISTICS',{warehouseName:'Jakarta'}]]);
 assert.deepEqual(result,[{warehouseName:'Jakarta',id:'123',logisticsName:'Route A'}]);
});
test('invalid data or repeated source identity prevents replacing a good snapshot',async()=>{
 const valid={purchaseNumber:'001',status:'NEW',skuList:[{sku:'A'}]};
 for(const rows of [[valid,valid],[{...valid,skuList:null}],[{...valid,warehouseId:Number.MAX_SAFE_INTEGER+1}],
  [{...valid,shippingCost:false}],[{...valid,skuList:[{sku:'A',purchaseQuantity:'2.1'}]}]]){
  await assert.rejects(read('supplyPurchase',rows),{code:'INVALID_SUPPLY'});
 }
 const p={orderNumber:'S1',trackingNumber:'0001',status:'CREATED'};
 await assert.rejects(read('supplyTracking',[p,p]),{code:'NO_VALID_TRACKING'});
});

test('incomplete package records do not erase valid tracking or attach suspect rows to stores',async()=>{
 const p={orderNumber:'S1',trackingNumber:'0001',onlineOrderId:'0002',carrier:'ABC',status:'CREATED',...privateData};
 const orders=[{orderNumber:'S1',onlineOrderNumber:'0002',shopId:9,shop:'MY'}];
 const {result}=await read('supplyTracking',[p,{...p,trackingNumber:''},{...p,trackingNumber:'0002',status:null},
  {...p,trackingNumber:'0003',onlineOrderId:Number.MAX_SAFE_INTEGER+1},{...p,trackingNumber:'0004',onlineOrderId:'123'},
  {...p,trackingNumber:'0005',carrier:{phone:'PRIVATE'}},{...p,orderNumber:''}],{orders});
 assert.equal(result.length,7);
 assert.equal(result[0].shopId,'9');
 assert.equal(result[0].issue,null);
 assert.ok(result.slice(1).every(r=>r.issue.startsWith('待核')&&r.shopId===null&&r.shop===null));
 assert.equal(result[1].trackingNumber,null);
 assert.equal(result[2].status,null);
 assert.equal(result[3].onlineOrderId,null);
 assert.match(result[4].issue,/不一致/);
 assert.equal(result[5].carrier,null);
 assert.equal(result[6].orderNumber,null);
 await assert.rejects(read('supplyTracking',[{eventList:[]},{}]),{code:'NO_VALID_TRACKING'});
});
test('repeated packages never become two shipments and conflicting statuses are withheld',async()=>{
 const p={orderNumber:'S1',trackingNumber:'0001',onlineOrderId:'0002',carrier:'ABC',status:'CREATED'};
 const orders=[{orderNumber:'S1',onlineOrderNumber:'0002',shopId:9,shop:'MY'}];
 const {result}=await read('supplyTracking',[p,{...p,trackingNumber:'0002'},p,{...p,status:'DELIVERED'}],{orders});
 assert.equal(result.length,2);
 assert.equal(result[0].occurrences,3);
 assert.equal(result[0].status,null);
 assert.equal(result[0].shopId,null);
 assert.match(result[0].issue,/重复/);
 assert.equal(result[1].shopId,'9');
 assert.equal(result[1].occurrences,1);
});
