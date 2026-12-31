import test from 'node:test';
import assert from 'node:assert/strict';
import {stockReportFeeds,stockReportServices} from '../server/qianyi-stock-reports.mjs';

const warehouses=[{name:'W1',id:1,status:'UNLOCK'},{name:'W2',id:2,status:'UNLOCK'},{name:'NO',id:3,status:'LOCK'}];
const from='2026-12-22',date='2026-12-28';
const w={warehouseId:1,warehouseName:'W1'};
const privateData={remark:'PRIVATE',sellerUsername:'PRIVATE',customFieldValueList:[{value:'PRIVATE'}],phone:'PRIVATE',address:'PRIVATE'};
async function load(key,c,extra={}){
 const feed=stockReportFeeds.find(f=>f.key===key);
 const result=await feed.load({warehouses,from,date,c,...extra});
 for(const r of result){
  assert.deepEqual(Object.keys(r).sort(),Object.keys(feed.columns).sort());
  assert.ok(Object.values(r).every(x=>x===null||typeof x==='string'||typeof x==='number'));
 }
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 return result;
}
const mock=(type,params,rows)=>({list:async (service,input)=>{
 assert.equal(service,type);assert.deepEqual(input,params);
 return rows;
}});
test('eight inventory reports use only query services, reusing the existing ASN route',()=>{
 assert.deepEqual(stockReportServices,{
  QUERY_INVENTORY_DAILY_REPORT:'report',QUERY_INVENTORY_AGE:'report',QUERY_BATCH_INVENTORY_LIST:'inventory',
  QUERY_INVENTORY_TRANSFER_LIST:'inventory',QUERY_STORAGE_LOCATION_INVENTORY_LIST:'inventory',
  QUERY_SHOPEE_SBS_WHS_ID_LIST:'inventory',QUERY_SHOPEE_SBS_INVENTORY_LIST:'inventory',
 });
 assert.equal(stockReportFeeds.length,8);
 assert.deepEqual(stockReportFeeds.filter(f=>f.lookup).map(f=>f.key),['stockLocation']);
});
const many=Array.from({length:200},(_,i)=>({...w,sku:String(i),...privateData}));
test('multiwarehouse daily pages use unique SKU count and retain each warehouse',async()=>{
 let calls=0;
 const data=await load('stockDaily',{query:async (service,params)=>{
  assert.equal(service,'QUERY_INVENTORY_DAILY_REPORT');
  assert.deepEqual(params,{warehouses:['W1','W2'],dateFrom:from,dateTo:date,page:++calls,pageSize:200});
  if(calls===1)return {result:[...many,{warehouseName:'W2',sku:'0',totalAfter:0,totalCostAfter:'8.31',currency:'CNY'}],hasMore:true};
  return {result:[{...w,sku:'new'}],hasMore:false};
 }});
 assert.equal(calls,2);
 assert.equal(data.length,202);
 assert.equal(data[0].totalAfter,null);
 assert.equal(data[200].totalAfter,0);
 assert.equal(data[200].warehouseId,'2');
 assert.equal(data[200].totalCostAfter,8.31);
});
test('daily rejects incomplete pagination, unknown scope, unsafe identifiers and repeated SKUs across pages',async()=>{
 for(const response of [{result:many,hasMore:false},{result:[],hasMore:true},{result:[many[0],many[0]],hasMore:false},
  {result:[{...w,warehouseName:'W2',sku:'A'}],hasMore:false},{result:[{warehouseId:'3',sku:'A'}],hasMore:false},
  {result:[{warehouseId:Number.MAX_SAFE_INTEGER+1,sku:'A'}],hasMore:false}]){
  await assert.rejects(load('stockDaily',{query:async()=>response}),{status:502});
 }
 await assert.rejects(load('stockDaily',{query:async(_s,{page})=>page===1?{result:many,hasMore:true}:
  {result:[{warehouseName:'W2',sku:'0'}],hasMore:false}}),{code:'DUPLICATE_STOCK_PAGE'});
 await assert.rejects(load('stockDaily',{},{warehouses:[]}),{code:'EMPTY_WAREHOUSES'});
});
test('age keeps missing sections unknown and excludes disabled warehouses and staff fields',async()=>{
 const raw={warehouseName:'W1',sku:'X',total:{total:9,cost:'5.34',goodTotal:8,defectiveTotal:1},sectionFive:{total:2,cost:0},...privateData};
 const rows=await load('stockAge',mock('QUERY_INVENTORY_AGE',{showEmpty:0},[raw,{...raw,warehouseName:'NO'}]));
 assert.equal(rows.length,1);
 const [r]=rows;
 assert.deepEqual([r.total,r.totalCost,r.sectionFive,r.sectionFiveCost,r.sectionThree,r.defectiveTotal],[9,5.34,2,0,null,1]);
 await assert.rejects(load('stockAge',{list:async()=>[{...raw,total:false}]}),{code:'INVALID_STOCK_REPORT'});
});
test('batch inventory keeps every lot and location without treating batch rows as receipts',async()=>{
 const raw={...w,sku:'B',asnReceiveNumber:'A_1',storageLocationCode:'L1',total:0,available:0,allocated:'0',
  inventoryAge:1,stockHoldingCost:'3.91',currency:'CNY',...privateData};
 const rows=await load('stockBatch',mock('QUERY_BATCH_INVENTORY_LIST',{receiveTimeFrom:from,receiveTimeTo:date,showEmpty:true},
  [raw,{...raw,storageLocationCode:'L2'},{...raw,asnReceiveNumber:'A_2'}]));
 assert.equal(rows.length,3);
 assert.deepEqual([rows[0].allocated,rows[0].stockHoldingCost,rows[0].currency],[0,3.91,'CNY']);
 await assert.rejects(load('stockBatch',{list:async()=>[raw,raw]}),{code:'DUPLICATE_STOCK_ROW'});
});
test('transfer requires both warehouse endpoints, unique document and detail IDs',async()=>{
 const item={id:10,sku:'sku',expectedQuantity:5,receiveQuantity:1};
 const raw={...w,transferNumber:'T',destWarehouseName:'W2',status:'NEW',skuVOList:[item],createTime:1702275432000,...privateData};
 const rows=await load('stockTransfer',mock('QUERY_INVENTORY_TRANSFER_LIST',{createTimeFrom:from+' 00:00:00',createTimeTo:date+' 23:59:59'},
  [raw,{...raw,destWarehouseName:'NO'}]));
 assert.equal(rows.length,1);
 assert.equal(rows[0].destWarehouseId,'2');
 assert.equal(rows[0].createTime,new Date(raw.createTime).toISOString());
 await assert.rejects(load('stockTransfer',{list:async()=>[{...raw,skuVOList:[item,item]}]}),{code:'DUPLICATE_STOCK_ROW'});
});
test('ASN scopes on most recent receipt date, keeping quantities and three currencies independent',async()=>{
 const item={sku:'A',purchasePrice:'1.4567',firstLegPrice:0,receiveQuantity:4,goodNum:3,damageNum:1,
  receiveInfoList:[{receiveQuantity:4}],...privateData};
 const raw={...w,asnNumber:'A1',businessNumber:'P9',status:'RECEIVING',purchasePriceCurrency:'CNY',firstLegPriceCurrency:'USD',
  transferPriceCurrency:'IDR',asnSkuVOList:[item],...privateData};
 const rows=await load('stockAsn',mock('QUERY_ASN_LIST',{timeType:'STOCK_IN_TIME',timeFrom:from,timeEnd:date},[raw]));
 assert.equal(rows.length,1);
 const [r]=rows;
 assert.deepEqual([r.purchasePrice,r.purchasePriceCurrency,r.firstLegPrice,r.firstLegPriceCurrency,r.transferPrice,r.transferPriceCurrency],
  [1.4567,'CNY',0,'USD',null,'IDR']);
 assert.deepEqual([r.receiveQuantity,r.goodNum,r.damageNum],[4,3,1]);
 await assert.rejects(load('stockAsn',{list:async()=>[raw,raw]}),{code:'DUPLICATE_STOCK_ROW'});
});
test('lookup splits at 50 authorized warehouses, accepts both documented location keys and checks SKU',async()=>{
 const manyWarehouses=Array.from({length:51},(_,i)=>({name:'L'+i,id:i+1,status:'UNLOCK'}));
 const calls=[];
 const data=await load('stockLocation',{list:async (type,params)=>{
  assert.equal(type,'QUERY_STORAGE_LOCATION_INVENTORY_LIST');
  assert.deepEqual(params.skuList,['sku']);calls.push(params.warehouses.length);
  return [{warehouse:params.warehouses[0],sku:'sku',locationCode:'L',total:2,available:1,...privateData}];
 }},{warehouses:manyWarehouses,text:'sku'});
 assert.deepEqual(calls,[50,1]);
 assert.deepEqual(data.map(x=>x.warehouseName),['L0','L50']);
 assert.equal(data[0].storageLocationCode,'L');
 await assert.rejects(load('stockLocation',{list:async()=>[{warehouse:'W1',sku:'wrong',storageLocationCode:'A'}]},{text:'sku'}),{status:502});
 await assert.rejects(load('stockLocation',{},{text:' '}),{code:'SKU_REQUIRED'});
});
test('SBS uses authorized whsId and exact active Shopee names, collapsing all listings for one item',async()=>{
 const shops=[{channel:'Shopee',active:1,name:'A',id:100,auth_status:'NORMAL'},
  {channel:'TikTok',active:1,name:'B'},{channel:'Shopee',active:0,name:'C'},{channel:'Shopee',active:1,name:'D',auth_status:'EXPIRED'}];
 const query=async(type,params)=>{
  assert.equal(type,'QUERY_SHOPEE_SBS_WHS_ID_LIST');
  assert.deepEqual(params,{});
  return {result:['SBS1']};
 };
 const r={shopName:'A',whsId:'SBS1',warehouseItemId:'0003',matchStatus:'NORMAL',systemSku:{sysSkuSku:'A'},
  shopSkuList:[{shopItemId:'001',shopSkuId:'X'},{shopItemId:'002',shopSkuId:'Y'}],sellingSpeed:3.4,sellableQty:11,...privateData};
 const data=await load('stockSbs',{query,...mock('QUERY_SHOPEE_SBS_INVENTORY_LIST',{shopNames:['A'],whsIds:['SBS1']},
  [r,{...r,matchStatus:'ERROR',warehouseItemId:'0004'}])},{shops});
 assert.equal(data.length,2);
 assert.equal(data[0].shopSkus,'001 / X、002 / Y');
 assert.equal(data[0].sellableQty,11);
 assert.equal(data[0].sku,'A');
 assert.equal(data[1].sku,null);
 assert.deepEqual(await load('stockSbsWarehouses',{query}),[{whsId:'SBS1'}]);
 assert.deepEqual(await load('stockSbs',{},{shops:[]}),[]);
 assert.deepEqual(await load('stockSbs',{query:async()=>({result:[]})},{shops}),[]);
 for(const item of [{...r,shopName:'B'},{...r,whsId:'SBS2'}]){
  await assert.rejects(load('stockSbs',{query,list:async()=>[item]},{shops}),{code:'UNEXPECTED_SBS_SCOPE'});
 }
});
