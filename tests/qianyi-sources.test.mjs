import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {fixture} from './fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {createQianyiClient,QIANYI_SERVICES} from '../server/qianyi-client.mjs';
import {createQianyiHandler} from '../server/qianyi-http.mjs';
import {readQprofit} from '../lib/qprofit-report.mjs';
import {mutateQprofit} from '../lib/qprofit-ledger.mjs';

const day='2026-12-20', origin='https://admin.example.test';
const shop={shopId:1,name:'示例店',siteCode:'ID',platform:'SHOPEE',currency:'IDR',status:'UNLOCK',authExpiredStatus:'NORMAL'};
const sh=(id,platform)=>({...shop,name:'店'+id,shopId:id,platform});
const makeOrder=(number='O1',time='2026-12-20T12:01:00+07:00')=>({
 orderNumber:number,shopId:1,shop:shop.name,onlineOrderNumber:'ON'+number,currency:'IDR',status:'SHIPPED',shippingTime:Date.parse(time),
 buyer:{phone:'DO_NOT_PERSIST'},skuList:[{orderSkuId:44,sku:'BAG-1',quantity:2,payAmount:120000,
 sourceOrderList:[{type:'PURCHASE',businessNumber:'P'+number,quantity:2,purchasePrice:28.1,purchasePriceUnit:'CNY',firstLegPrice:42,firstLegPriceUnit:'IDR'}]}]
});
function setup(t){
 const f=fixture(),calls=[];
 t.after(()=>f.sqlite.close());
 const client={
  orders:async p=>{calls.push(['orders',p]);return [makeOrder(),makeOrder('outside','2026-12-13T23:57:00+07:00')];},
  query:async (type,p)=>{
   calls.push([type,p]);
   if(type==='QUERY_SKU_SOURCE_ORDER')return {result:p.orderNumbers.split(',').map(x=>makeOrder(x))};
   if(type==='QUERY_ORDER_PICK_UP_STATUS')return {result:p.orderNumbers.map(orderNumber=>({orderNumber,status:'SHIPPED',isPicked:true}))};
   if(type==='QUERY_SKU_CATEGORY_LIST')return {result:[{id:1,name:'背包',level:1,parentId:0,remark:'DO_NOT_PERSIST'}]};
   return {result:[],hasMore:false};
  },
  list:async(type,p)=>{
   calls.push([type,p]);
   if(type==='QUERY_SHOP_LIST')return [shop,sh(2,'TIKTOK'),sh(3,'LAZADA')];
   if(type==='QUERY_WAREHOUSE_LIST')return [{name:'测试仓',id:1,status:'UNLOCK'}];
   if(type==='QUERY_SPU_ATTRIBUTE_LIST')return Array.from({length:36},(_,i)=>({name:'型号'+i,id:i+1,values:['XL']}));
   return [];
  }
 };
 const svc=createQianyiSync({db:f.sqlite,now:()=>new Date('2026-12-21T03:00:00Z'),client,credentials:()=>null});
 const refresh=(key,text)=>svc.sync(f.users.admin,{date:day,days:7,sourceOnly:true,request:{key,text}});
 const status=key=>svc.status(f.users.finance).sources.find(s=>s.key===key);
 const page=(key,params={})=>svc.sourceDetails(f.users.finance,{key,runId:status(key).last.run_id,...params});
 return {...f,calls,client,svc,refresh,page,status};
}

test('all scheduled reference feeds share core inputs, isolate platform scopes and keep existing ledgers unchanged',async t=>{
 const {refresh,sqlite,page,status,calls,svc,users}=setup(t);
 const state=await refresh();
 assert.deepEqual(state.runs[0].summary.errors,[]);
 assert.deepEqual(state.runs[0].summary.sources,{read:22,failed:0,skipped:0});
 assert.equal(state.sources.length,26);
 assert.deepEqual(calls.filter(x=>x[0]==='orders').map(([,p])=>p.shopIdList),[[1,2]]);
 assert.equal(calls.filter(x=>x[0]==='QUERY_SHOP_LIST').length,1);
 assert.equal(calls.find(x=>x[0]==='QUERY_SKU_SOURCE_ORDER')[1].orderNumbers,'O1');
 assert.deepEqual(calls.find(x=>x[0]==='QUERY_LAZADA_ACCOUNT_TRANSACTION_LIST')[1].shopIdList,[3]);
 assert.ok(!calls.some(([key])=>['QUERY_SYS_SKU_LIST_SKU','QUERY_FIRST_LRG_LOGISTICS','QUERY_STORAGE_LOCATION_INVENTORY_LIST','GET_SPU_ATTRIBUTE'].includes(key)));
 assert.deepEqual([page('orderCost').rows[0].purchaseAmount,page('orderCost').rows[0].firstLegAmount],[56.2,84]);
 assert.equal(page('orderPickup').rows[0].pickupStatus,'已揽收');
 assert.equal(status('orderCost').last.from_date,'2026-12-14');
 assert.equal(page('catalogAttributes',{page:'2'}).rows.length,6);
 assert.equal(page('catalogAttributes',{term:'型号31'}).rows[0].name,'型号31');
 assert.equal(page('catalogAttributes',{term:'id'}).total,0);
 assert.ok(!sqlite.prepare("SELECT 1 FROM qianyi_snapshots WHERE instr(payload_json,'DO_NOT_PERSIST')>0").get());
 for(const table of ['finance_documents','sales_imports','inventory_movements','qianyi_sales_batches','qprofit_records','qianyi_shops'])
  assert.equal(sqlite.prepare('SELECT count(*) n FROM '+table).get().n,0);
 assert.ok(!svc.status(users.admin,{summary:true}).sources);
 assert.ok(!svc.status(users.malaysia).sources);
 assert.ok(!JSON.stringify(svc.status(users.malaysia)).includes('extraCost'));
 assert.throws(()=>svc.sourceDetails(users.malaysia,{key:'orderCost'}),{status:403});
 await assert.rejects(svc.sync(users.finance,{sourceOnly:true}),{status:403});
});

test('mismatched order, permission error and empty reads keep snapshots honest, a retry replaces only the selected dataset',async t=>{
 const {refresh,client,page,status,sqlite,calls}=setup(t);
 await refresh('orderCost');
 const good=status('orderCost').last;
 assert.deepEqual(calls.map(x=>x[0]),['QUERY_SHOP_LIST','orders','QUERY_SKU_SOURCE_ORDER']);
 const query=client.query;
 client.query=async(key,p)=>{
  if(key==='QUERY_SKU_SOURCE_ORDER')return {result:[{...makeOrder(),shopId:3}]};
  if(key==='QUERY_SKU_CATEGORY_LIST')throw Object.assign(Error('NEVER_LOG_THIS'),{code:'SERVICE_TYPE_NOT_ALLOW',status:502});
  return query(key,p);
 };
 const state=await refresh();
 assert.equal(state.runs[0].summary.sources.failed,2);
 assert.equal(status('orderCost').attempt.code,'UNEXPECTED_SHOP');
 assert.equal(status('catalogCategories').attempt.status,'failed');
 assert.equal(status('orderPickup').attempt.status,'success');
 assert.equal(status('stockAge').last.count,0);
 assert.ok(!JSON.stringify(state).includes('NEVER_LOG_THIS'));
 assert.deepEqual(status('orderCost').last,good);
 assert.equal(page('orderCost').rows[0].purchaseAmount,56.2);
 client.query=query;
 await refresh('orderCost');
 assert.throws(()=>page('orderCost',{runId:good.run_id}),{status:409});
 assert.equal(sqlite.prepare("SELECT count(*) n FROM qianyi_snapshots WHERE kind='extraCost'").get().n,1);
 assert.throws(()=>page('orderCost',{page:'1.5'}),{status:400});
 await assert.rejects(refresh('catalogOnlineSku'),{status:400});
 await assert.rejects(refresh('CREATE_SALES_ORDER'),{status:400});
 assert.equal(status('catalogCategories').attempt.status,'failed');
});

test('the completion-day report links earlier source costs by shop and ERP number without changing a cent',async t=>{
 const {refresh,sqlite,db,users}=setup(t);
 await refresh('orderCost');
 const save=p=>mutateQprofit(db,users.finance,p);
 const batchId=crypto.randomUUID();
 const item={shopId:'1',erpNo:'O1',platformNos:['ONO1'],kind:'match',date:day,currency:'IDR',income:120000,cost:0,group:'组',details:{},sku:'BAG-1'};
 for(const id of ['1','2'])sqlite.prepare("INSERT INTO qianyi_shops VALUES(?,?,?,?,?,1,'NORMAL',?)").run(id,'店'+id,'印尼','Shopee','IDR',day);
 await save({action:'stage',index:0,total:1,batchId,rows:[item]});
 await save({action:'preview',batchId});
 await save({action:'commit',batchId});
 const q={from:day,to:day};
 const report=await readQprofit(db,users.finance,q),r=report.rows[0];
 assert.equal(r.costSources[0].items[0].businessNumber,'PO1');
 assert.equal(r.costSources[0].items[0].firstLegPriceUnit,'IDR');
 assert.equal(r.effectiveCost,null);assert.equal(r.profit,null);
 assert.equal(report.totals[0].profit,null);
 sqlite.prepare("UPDATE qianyi_snapshots SET scope=? WHERE kind='extraCost'").run(JSON.stringify(['2','O1']));
 assert.equal((await readQprofit(db,users.finance,q)).rows[0].costSources,undefined);
});

test('HTTP reads use role and run checks, lookups cannot select a service URL and admin jobs require same origin',async t=>{
 const {svc,users,status,refresh,calls}=setup(t);
 const handler=createQianyiHandler(svc,origin);
 const call=async(user,input,from=origin)=>{
  const get=typeof input==='string',req=Readable.from(get?[]:[JSON.stringify(input)]);
  req.method=get?'GET':'POST';req.headers={origin:from};req.url='/api/qianyi'+(get?input:'');
  let code,body;
  await handler(req,{setHeader(){},writeHead(c){code=c;},end(b){body=JSON.parse(b);}},user);
  return {code,body};
 };
 const input={action:'syncSources',date:day,key:'catalogCategories'};
 assert.equal((await call(users.finance,input)).code,403);
 assert.equal((await call(users.admin,input,'https://not-admin.example.test')).code,403);
 assert.equal((await call(users.admin,{...input,key:'__proto__'})).code,400);
 assert.equal(calls.length,0);
 await refresh('catalogCategories');
 const get='?key=catalogCategories&runId='+status('catalogCategories').last.run_id;
 assert.equal((await call(users.malaysia,get)).code,403);
 assert.equal((await call(users.finance,get)).body.rows[0].name,'背包');
 assert.equal((await call(users.admin,input)).code,202);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal((await call(users.admin,get)).code,409);
});

test('hasMore supports sparse pages, rejects inconsistent flags, and inherited method names are not services',async()=>{
 const config={baseUrl:'https://www.qianyierp.com',appId:'demo',appSecret:'demo'};
 const pages=[{result:[{id:1}],hasMore:true},{result:[{id:2}],hasMore:false},{result:[],hasMore:true}];
 const client=createQianyiClient(config,{pause:async()=>{},fetchImpl:async()=>Response.json({state:'success',bizContent:pages.shift()})});
 assert.ok(Object.values(QIANYI_SERVICES).every(v=>/^\w+$/.test(v)));
 await assert.rejects(client.query('toString',{}),{code:'SERVICE_NOT_ALLOWED'});
 assert.deepEqual(await client.list('QUERY_SPU_CODE'),[{id:1},{id:2}]);
 await assert.rejects(client.list('QUERY_SPU_CODE'),{code:'INCOMPLETE_PAGE'});
});
