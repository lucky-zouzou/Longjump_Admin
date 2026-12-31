import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogServices,catalogFeeds} from '../server/qianyi-catalog.mjs';

const feed=key=>catalogFeeds.find(x=>x.key===key);
const invalid={code:'INVALID_CATALOG'};
const badInput={code:'CATALOG_INPUT'};

test('商品只读白名单、自动同步与按需查询分开',()=>{
 assert.deepEqual(catalogServices,{
  QUERY_SYS_SKU_LIST_SKU:'sku',QUERY_SKU_CATEGORY_LIST:'sku_category',QUERY_SKU_PROPERTY_LIST:'skuProperty',
  QUERY_SPU_ATTRIBUTE_LIST:'spuAttribute',GET_SPU_ATTRIBUTE:'spuAttribute',QUERY_SPU_CODE:'spu',QUERY_SPU_INFO:'spu'
 });
 assert.deepEqual(catalogFeeds.filter(x=>x.lookup).map(x=>x.key),['catalogAttributeDetail','catalogOnlineSku']);
 assert.equal(new Set(catalogFeeds.map(x=>x.key)).size,6);
});

test('商品分类一次读取三层树，防止层级错挂与重复分类 ID',async()=>{
 const item={id:'1000000000000000001',parentId:'2',level:3,name:'大号',hsCode:'0003',other:'PRIVATE'};
 const branch={id:2,parentId:1,level:2,name:'双肩包',childList:[item]};
 const root={id:1,parentId:0,level:1,name:'箱包',childList:[branch]};
 const c={query:async(type,params)=>{
  assert.equal(type,'QUERY_SKU_CATEGORY_LIST');assert.deepEqual(params,{});return {result:[root]};
 }};
 const load=()=>feed('catalogCategories').load({c});
 const rows=await load();
 assert.equal(rows.length,3);
 assert.deepEqual(rows[2],{path:'箱包 / 双肩包 / 大号',name:'大号',id:item.id,level:3,hsCode:'0003'});
 item.parentId='1';await assert.rejects(load(),invalid);
 item.parentId='2';item.id='2';await assert.rejects(load(),invalid);
 item.id=1e18;await assert.rejects(load(),invalid);
});

test('四种普通属性串行查询，错误分组拒绝覆盖，不保存备注',async()=>{
 const calls=[];
 const c={list:async(type,params,limit,size)=>{
  assert.equal(type,'QUERY_SKU_PROPERTY_LIST');assert.equal(size,200);assert.ok(limit<=20);
  calls.push(params.type);
  return [{id:1,type:params.type,name:'属性',nameEN:'Property',remark:'PRIVATE'}];
 }};
 const result=await feed('catalogProperties').load({c});
 assert.deepEqual(calls,['UNIT','BRAND','SALE_STATUS','CUSTOM']);
 assert.deepEqual(result.map(r=>r.type),['单位','品牌','销售状态','自定义分类']);
 assert.ok(!JSON.stringify(result).includes('PRIVATE'));
 c.list=async()=>[{id:1,type:'BRAND',name:'品牌'}];
 await assert.rejects(feed('catalogProperties').load({c}),invalid);
});

test('SPU 按 200 个编码批量核对详情，支持乱序和空款，不把未知成本视作零',async()=>{
 const codes=Array.from({length:203},(_,i)=>({spu:'SPU-'+i}));
 const calls=[];
 const c={list:async(type,params,limit,size)=>{
  assert.equal(type,'QUERY_SPU_CODE');assert.deepEqual(params,{});assert.equal(size,200);assert.ok(limit<=50);
  return codes;
 },query:async(type,params)=>{
  assert.equal(type,'QUERY_SPU_INFO');assert.deepEqual(Object.keys(params),['spuList']);
  calls.push(params.spuList.length);
  return {result:params.spuList.map(spu=>({spu,title:'包',categoryName1:'箱包',details:'PRIVATE',skus:spu.endsWith('-0')?[]:[
   {sku:spu+'-BK',title:'黑色',attributeValues:[{name:'颜色',value:'黑色',note:'PRIVATE'}],price:0,priceUnit:'CNY'},
   {sku:spu+'-RD',title:'红色',attributeValues:[],purchaseCost:'0.0001',purchaseCostUnit:'USD',picUrl:'PRIVATE'}
  ]})).reverse()};
 }};
 const rows=await feed('catalogSpu').load({c});
 assert.deepEqual(calls,[200,3]);assert.equal(rows.length,405);
 assert.equal(rows.find(r=>r.spu==='SPU-0').sku,null);
 const black=rows.find(r=>r.sku==='SPU-202-BK');
 assert.equal(black.price,0);assert.equal(black.purchaseCost,null);assert.equal(black.category,'箱包');assert.equal(black.spec,'颜色 黑色');
 const red=rows.find(r=>r.sku==='SPU-202-RD');
 assert.equal(red.purchaseCost,'0.0001');assert.equal(red.purchaseCostUnit,'USD');
 assert.ok(!JSON.stringify(rows).includes('PRIVATE'));
});

test('SPU 缺行、越界、重复编码或商品信息结构异常时放弃本轮',async()=>{
 const spu={spu:'A',title:'包',skus:[]};
 const c={list:async()=>[{spu:'A'}]};
 for(const result of [[],[spu,spu],[{...spu,spu:'B'}],[{...spu,skus:null}]]){
  c.query=async()=>({result});
  await assert.rejects(feed('catalogSpu').load({c}),invalid);
 }
 c.list=async()=>[{spu:'A'},{spu:'A'}];c.query=async()=>assert.fail();
 await assert.rejects(feed('catalogSpu').load({c}),invalid);
});

test('SPU 属性分页不逐项取详情，指定 ID 后核对值与引用情况',async()=>{
 const item={id:88,name:'颜色',values:['黑','白']};
 const c={list:async(type,params,limit,size)=>{
  assert.equal(type,'QUERY_SPU_ATTRIBUTE_LIST');assert.deepEqual(params,{});assert.equal(size,200);assert.ok(limit<=20);
  return [item];
 }};
 assert.deepEqual(await feed('catalogAttributes').load({c}),[{name:'颜色',id:'88',values:'黑、白'}]);
 const load=text=>feed('catalogAttributeDetail').load({c,text});
 for(const v of ['abc','-1','0','9007199254740999','1,2'])await assert.rejects(load(v),badInput);
 const detail={...item,attributeValues:[{value:'黑',related:true},{value:'白',related:false}]};
 c.query=async(type,params)=>{
  assert.equal(type,'GET_SPU_ATTRIBUTE');assert.deepEqual(params,{id:88});
  return detail;
 };
 assert.deepEqual((await load(' 88 ')).map(x=>x.related),['已引用','未引用']);
 detail.id=89;await assert.rejects(load('88'),invalid);
 detail.id=88;detail.attributeValues.pop();await assert.rejects(load('88'),invalid);
});

test('线上 SKU 映射锁定启用店铺，区分未命中与组合品，拒绝跨店与越界返回',async()=>{
 const shops=[{id:'100',name:'本店',channel:'Shopee',active:1},{id:'101',name:'旧店',channel:'TikTok',active:0}];
 const c={};
 const load=text=>feed('catalogOnlineSku').load({c,text,shops});
 for(const query of ['','101 5','110 5','100','100 5 5','100 1 2 3 4 5 6','100 a/b'])await assert.rejects(load(query),badInput);
 shops.push({...shops[0],id:'102'});await assert.rejects(load('100 8'),badInput);shops.pop();
 const item={onlineSkuId:'1200000000000000003',sku:'PACK',skuName:'组合',singleSkuList:[{sku:'A',quantity:'3'}],note:'PRIVATE'};
 const data={platform:'SHOPEE',shopName:'本店',skuExtDTOList:[item]};
 c.query=async(type,p)=>{
  assert.equal(type,'QUERY_SYS_SKU_LIST_SKU');
  assert.deepEqual(p,{platform:'SHOPEE',shopName:'本店',skuExtDTOList:[{onlineSkuId:'1'},{onlineSkuId:'1200000000000000003'}]});
  return data;
 };
 const text='100 1,1200000000000000003';
 const rows=await load(text);
 assert.equal(rows[0].status,'未返回映射');assert.equal(rows[1].parts,'A × 3');
 assert.ok(!JSON.stringify(rows).includes('PRIVATE'));
 data.shopName='旧店';await assert.rejects(load(text),invalid);
 data.shopName='本店';item.onlineSkuId='998';await assert.rejects(load(text),invalid);
});
