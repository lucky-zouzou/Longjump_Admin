import test from 'node:test';import assert from 'node:assert/strict';
import {createQianyiClient,signQianyi,QIANYI_SERVICES} from '../server/qianyi-client.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {createQianyiHandler} from '../server/qianyi-http.mjs';
import {sanitizeQianyiOrder,sanitizeQianyiReturn,sanitizeQianyiSettlement,qianyiDayGroups,qianyiShops} from '../lib/qianyi-model.mjs';
import {fixture} from './fixtures.mjs';
import {Readable} from 'node:stream';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase,fileBucket} from '../server/storage.mjs';
import {createBackup,restoreBackup} from '../server/backup.mjs';
const cfg={appId:'TEST',appSecret:'TEST_ONLY_SECRET',baseUrl:'https://www.qianyierp.com'};
const shop={shopId:1,name:'TEST MY SHOP',siteCode:'MY',platform:'TIKTOK',currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'};
const day='2026-12-02',clock=()=>new Date('2026-12-03T08:00:00Z');
const order=()=>({orderNumber:'TEST-ORDER',onlineOrderNumber:'TEST-ONLINE',shopId:1,shop:shop.name,siteCode:'MY',platform:'TIKTOK',currency:'MYR',shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,tag:{},skuList:[{orderSkuId:1,sku:'BAG-A',quantity:2,payAmount:30,tag:{}}]});

test('connector settings and source snapshots survive backup restore, and maintenance blocks writes',async()=>{
 const f=setup(),root=mkdtempSync(join(tmpdir(),'lj-qianyi-backup-'));let wrapped,restored;
 try{f.enable();await f.svc.sync(f.users.admin,{date:day});
  const before=f.sqlite.prepare('SELECT * FROM qianyi_settings').get(),snapshot=f.sqlite.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily'").get();
  f.sqlite.prepare("INSERT INTO system_maintenance(id,mode,token_hash,actor_id,expires_at,updated_at) VALUES('global','backup','TEST',?,'2099-01-01','2026-12-03')").run(f.users.admin.id);
  assert.throws(()=>f.svc.configure(f.users.admin,{version:before.version,syncEnabled:false,importEnabled:false}),/guard_maintenance/);
  assert.throws(()=>f.sqlite.exec("DELETE FROM qianyi_snapshots"),/guard_maintenance/);
  f.sqlite.exec("UPDATE system_maintenance SET mode='normal'");
  const path=join(root,'source.sqlite');f.sqlite.exec("VACUUM INTO '"+path.replaceAll("'","''")+"'");wrapped=openDatabase(path,{migrations:false});
  const archive=join(root,'backup.tar');await createBackup({DB:wrapped,WHOLESALE_FILES:fileBucket(join(root,'files'))},archive);await restoreBackup(archive,join(root,'restored'));
  restored=openDatabase(join(root,'restored/business.sqlite'));assert.deepEqual(restored.sqlite.prepare('SELECT * FROM qianyi_settings').get(),before);assert.deepEqual(restored.sqlite.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily'").get(),snapshot);assert.equal(restored.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,1);
 }finally{restored?.sqlite.close();wrapped?.sqlite.close();f.sqlite.close();rmSync(root,{recursive:true,force:true});}
});
const response=d=>new Response(JSON.stringify({state:'success',errorCode:'',bizContent:JSON.stringify({state:'success',...d})}));
function client(fetchImpl){return createQianyiClient(cfg,{fetchImpl,now:()=>1796258106000,pause:async()=>{}});}
function setup({records=[order()],fail={},set=[]}={}){const f=fixture();let rows=records;const remote={orders:async()=>{if(fail.orders)throw Object.assign(Error('retry'),{status:503,code:'NETWORK'});return rows;},list:async(type)=>{
 if(fail[type])throw Object.assign(Error('retry'),{status:503,code:'NETWORK'});
 if(type==='QUERY_SHOP_LIST')return [shop];if(type==='QUERY_SIMPLE_LIST_SKU')return [{sku:'BAG-A',title:'TEST'}];if(type==='QUERY_WAREHOUSE_LIST')return [];
 if(type.includes('TRANSACTION'))return set;return [];
 }};const svc=createQianyiSync({db:f.sqlite,client:remote,credentials:()=>null,now:clock});return {...f,svc,remote,fail,setRows:r=>{rows=r;},enable:()=>svc.configure(f.users.admin,{version:svc.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true})};}

test('collapsed ERP cards read metadata only and preserve current account scope',async t=>{
 const f=setup({set:[{shopId:1,currency:'MYR',settlementAmount:100}]});t.after(()=>f.sqlite.close());
 await f.svc.sync(f.users.admin,{date:day});
 const queries=[],prepare=f.sqlite.prepare.bind(f.sqlite);f.sqlite.prepare=sql=>{queries.push(sql);return prepare(sql);};
 const summary=f.svc.status(f.users.admin,{summary:true});
 assert.equal(summary.summary,true);assert.equal(summary.shops.length,1);assert.equal(summary.daily[0].scope,day);
 assert.ok(queries.every(sql=>!sql.includes('payload_json')&&!/SELECT \* FROM qianyi_snapshots/.test(sql)));
 for(const key of ['stock','matching','settlements','runs','settings','batches'])assert.equal(summary[key],undefined);
 assert.equal(f.svc.status(f.users.malaysia,{summary:true}).shops.length,1);
 assert.equal(f.svc.status(f.users.indonesia,{summary:true}).shops.length,0);
 f.sqlite.prepare("UPDATE users SET active=0 WHERE id=?").run(f.users.malaysia.id);
 assert.throws(()=>f.svc.status(f.users.malaysia,{summary:true}),e=>e.status===403);
 assert.throws(()=>f.svc.status(f.users.sales,{summary:true}),e=>e.status===403);
 const full=f.svc.status(f.users.admin);assert.ok(full.daily[0].groups.length);assert.ok(full.settlements.length);
 const h=createQianyiHandler(f.svc,'https://admin.example.test');let code,body;
 await h({method:'GET',url:'/api/qianyi?summary=1',headers:{}},{setHeader(){},writeHead(s){code=s;},end(s){body=JSON.parse(s);}},f.users.admin);
 assert.equal(code,200);assert.deepEqual(body,JSON.parse(JSON.stringify(summary)));
});

test('client sends official multipart signature to allowlisted HTTPS origin',async()=>{let observed;const c=client(async(url,init)=>{observed={url,fields:Object.fromEntries(init.body),redirect:init.redirect};return response({result:[],total:0});});await c.list('QUERY_SHOP_LIST');assert.equal(observed.url,'https://www.qianyierp.com/api/v1/shop');assert.equal(observed.redirect,'error');assert.equal(observed.fields.sign,signQianyi(observed.fields,cfg.appSecret));assert.equal(observed.fields.appSecret,undefined);assert.equal(Object.keys(QIANYI_SERVICES).length,37);assert.ok(Object.keys(QIANYI_SERVICES).every(key=>/^(QUERY_|GET_SPU_ATTRIBUTE$)/.test(key)));assert.equal(QIANYI_SERVICES.QUERY_ASN_LIST,'asn');});
test('client rejects mutation and nonapproved hosts before network',async()=>{let n=0;const fetchImpl=async()=>{n++;return response({result:[]});};await assert.rejects(client(fetchImpl).query('CREATE_SALES_ORDER',{}),e=>e.code==='SERVICE_NOT_ALLOWED');await assert.rejects(createQianyiClient({...cfg,baseUrl:'https://example.test'},{fetchImpl}).query('QUERY_SHOP_LIST',{}));assert.equal(n,0);});
test('inner errors never become successful empty reports or echo remote sensitive messages',async()=>{const c=client(async()=>response({state:'failure',errorCode:'DENIED',errorMsg:'PRIVATE_SECRET'}));await assert.rejects(c.query('QUERY_SHOP_LIST',{}),e=>e.code==='DENIED'&&!e.message.includes('PRIVATE'));});
test('pagination rejects short and changing totals',async()=>{await assert.rejects(client(async()=>response({result:[{}],total:2})).list('QUERY_SHOP_LIST'),e=>e.code==='INCOMPLETE_PAGE');let n=0;await assert.rejects(client(async()=>response({result:Array.from({length:200},(_,i)=>({i:i+n*200})),total:++n===1?400:401})).list('QUERY_SHOP_LIST'),e=>e.code==='CHANGING_PAGE_TOTAL');});
test('order detail batches must cover all frozen IDs exactly',async()=>{const c=client(async(_,init)=>{const f=Object.fromEntries(init.body);return f.serviceType==='QUERY_SALES_ORDER_NUMBER_LIST'?response({result:['A','B']}):response({result:[{orderNumber:'A'}],total:1});});await assert.rejects(c.orders({shippingTimeFrom:day}),e=>e.code==='MISSING_ORDER');});
test('order batches pack efficiently within both official ID and character limits',async()=>{const ids=Array.from({length:501},(_,i)=>'TEST'+String(i).padStart(45,'0')),requests=[];const c=client(async(_,init)=>{const f=Object.fromEntries(init.body);if(f.serviceType==='QUERY_SALES_ORDER_NUMBER_LIST')return response({result:ids});const p=JSON.parse(f.bizParam),numbers=p.orderNumbers.split(',');assert.ok(p.orderNumbers.length<=2000&&numbers.length<=200);requests.push(numbers);return response({result:numbers.map(orderNumber=>({orderNumber})),total:numbers.length});});assert.equal((await c.orders({orderTag:0})).length,ids.length);assert.ok(requests.length<17);});
test('sanitizers omit buyer, phone, addresses and free-text UDFs',()=>{const r=sanitizeQianyiOrder({...order(),buyer:{phone:'PRIVATE'},buyerMessage:'PRIVATE'});assert.equal(r.buyer,undefined);assert.equal(r.buyerMessage,undefined);assert.equal(sanitizeQianyiReturn({returnNumber:'x',buyerId:'PRIVATE',reason:'PRIVATE'}).buyerId,undefined);assert.deepEqual(sanitizeQianyiSettlement({shopId:1,escrowAmount:'12.34',udf1:'PRIVATE',receiverName:'PRIVATE'}),{shopId:1,escrowAmount:12.34});});
test('site timezone and line-total semantics are preserved, missing amount is not zero',()=>{const o=order();o.shippingTime=Date.parse('2026-12-01T16:10:00Z');const g=qianyiDayGroups([sanitizeQianyiOrder(o)],qianyiShops([shop]),day)[0];assert.equal(g.rows[0].amount,30);assert.equal(g.rows[0].qty,2);delete o.skuList[0].payAmount;assert.equal(qianyiDayGroups([sanitizeQianyiOrder(o)],qianyiShops([shop]),day)[0].rows[0].amount,null);});
test('sample and reship orders do not create another sale; missing SKU blocks group',()=>{const a=order(),b=order();a.tag.sampleOrder=1;b.tag.reShip=1;assert.equal(qianyiDayGroups([sanitizeQianyiOrder(a),sanitizeQianyiOrder(b)],qianyiShops([shop]),day)[0].rows.length,0);delete b.tag.reShip;delete b.skuList[0].sku;assert.ok(qianyiDayGroups([sanitizeQianyiOrder(b)],qianyiShops([shop]),day)[0].issues.length);});
test('preview reads sources without changing sales or stock',async()=>{const f=setup();try{await f.svc.sync(f.users.admin,{date:day});assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_records').get().n,0);assert.equal(f.sqlite.prepare("SELECT qty FROM inventory_balances WHERE site='马来西亚' AND channel='TikTok' AND sku='BAG-A'").get().qty,77);assert.equal(f.svc.status(f.users.admin).batches[0].status,'preview');}finally{f.sqlite.close();}});
test('automatic complete day inserts exactly once and missing ad cost remains null',async()=>{const f=setup();try{f.enable();await f.svc.sync(f.users.admin,{date:day});await f.svc.sync(f.users.admin,{date:day});assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_imports').get().n,1);assert.equal(f.sqlite.prepare('SELECT ad_cost FROM sales_records').get().ad_cost,null);assert.equal(f.sqlite.prepare("SELECT qty FROM inventory_balances WHERE site='马来西亚' AND channel='TikTok' AND sku='BAG-A'").get().qty,75);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,1);}finally{f.sqlite.close();}});
test('manual-day overlap stops both automatic sales and stock changes',async()=>{const f=setup();try{f.sqlite.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at) VALUES('manual','manual',?,'马来西亚','TikTok',0,0,?,'2026-12-02')").run(day,f.users.admin.id);f.enable();await f.svc.sync(f.users.admin,{date:day});assert.equal(f.svc.status(f.users.admin).batches[0].status,'review');assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);}finally{f.sqlite.close();}});
test('changed source stays in review across retries and never automatically restocks',async()=>{const f=setup();try{f.enable();await f.svc.sync(f.users.admin,{date:day});const o=order();o.skuList[0].quantity=1;f.setRows([o]);await f.svc.sync(f.users.admin,{date:day});await f.svc.sync(f.users.admin,{date:day});assert.equal(f.svc.status(f.users.admin).batches[0].status,'review');assert.equal(f.sqlite.prepare('SELECT qty FROM sales_records').get().qty,2);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,1);}finally{f.sqlite.close();}});
test('failed refresh preserves last good snapshot; no failure becomes zero sales',async()=>{const f=setup();try{await f.svc.sync(f.users.admin,{date:day});const before=f.sqlite.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily'").get();f.fail.orders=true;await f.svc.sync(f.users.admin,{date:day});assert.deepEqual(f.sqlite.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily'").get(),before);assert.equal(f.svc.status(f.users.admin).runs[0].status,'partial');}finally{f.sqlite.close();}});
test('unknown SKU and insufficient stock are held without partial writes',async()=>{for(const unknown of [true,false]){const o=order();if(unknown)o.skuList[0].sku='NOT-MATCHED';else o.skuList[0].quantity=999;const f=setup({records:[o]});try{f.enable();await f.svc.sync(f.users.admin,{date:day});assert.equal(f.svc.status(f.users.admin).batches[0].status,'review');assert.equal(f.svc.status(f.users.admin).stockIssues.length,unknown?0:1);assert.deepEqual(f.svc.status(f.users.malaysia).stockIssues,[]);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_imports').get().n,0);}finally{f.sqlite.close();}}});
test('closed financial month cannot be changed by automatic ingestion',async()=>{const f=setup();try{f.sqlite.prepare("INSERT INTO finance_period_events VALUES('closed','2026-12',1,'closed','{}','TEST',?,'2026-12-03')").run(f.users.admin.id);f.enable();await f.svc.sync(f.users.admin,{date:day});assert.match(f.svc.status(f.users.admin).batches[0].issue,/关账/);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_records').get().n,0);}finally{f.sqlite.close();}});
test('operator is scoped and cannot see finance sources or run/configure connection',async()=>{const f=setup({set:[{shopId:1,currency:'MYR',settlementAmount:100}]});try{await f.svc.sync(f.users.admin,{date:day});const my=f.svc.status(f.users.malaysia),id=f.svc.status(f.users.indonesia);assert.equal(my.shops.length,1);assert.equal(my.settlements.length,0);assert.equal(id.shops.length,0);assert.equal(id.daily[0].groups.length,0);assert.throws(()=>f.svc.configure(f.users.malaysia,{}));await assert.rejects(f.svc.sync(f.users.malaysia,{date:day}));assert.throws(()=>f.svc.status(f.users.sales));}finally{f.sqlite.close();}});
test('HTTP mutations require same origin and admin; public response never has credentials',async()=>{const f=setup();try{const h=createQianyiHandler(f.svc,'https://admin.example.test');async function call(origin,user){const req=Readable.from([JSON.stringify({action:'sync',date:day})]);req.method='POST';req.headers={origin};let code,body;const res={setHeader(){},writeHead(s){code=s;},end(s){body=s;}};await h(req,res,user);return {code,body};}assert.equal((await call('https://evil.example',f.users.admin)).code,403);assert.equal((await call('https://admin.example.test',f.users.malaysia)).code,403);assert.ok(!JSON.stringify(f.svc.status(f.users.admin)).includes(cfg.appSecret));}finally{f.sqlite.close();}});

test('unique case-only codes are canonicalized and audited without double deduction',async()=>{
 const o=order();o.skuList=[{...o.skuList[0],sku:'bag-a'},{...o.skuList[0],orderSkuId:2,sku:'BAG-A',quantity:3,payAmount:45}];
 const f=setup({records:[o]});try{f.enable();await f.svc.sync(f.users.admin,{date:day});await f.svc.sync(f.users.admin,{date:day});
 assert.deepEqual(f.sqlite.prepare('SELECT sku,qty,reported_amount FROM sales_records').all().map(r=>({...r})),[{sku:'BAG-A',qty:5,reported_amount:75}]);
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,1);
 assert.equal(f.sqlite.prepare("SELECT qty FROM inventory_balances WHERE site='马来西亚' AND channel='TikTok' AND sku='BAG-A'").get().qty,72);
 const audit=JSON.parse(f.sqlite.prepare("SELECT detail_json FROM audit_logs WHERE action='千易销售日报入账'").get().detail_json);assert.equal(audit.skuMappings[0].sourceSku,'bag-a');assert.equal(audit.skuMappings[0].sku,'BAG-A');
 assert.equal(f.svc.status(f.users.admin).matching.case,1);assert.equal(f.svc.status(f.users.malaysia).matching,null);
 }finally{f.sqlite.close();}
});

test('near-seven-day sync applies stock movements in chronological order',async()=>{
 const newer=order(),older=order();older.orderNumber='OLDER';older.shippingTime=Date.parse('2026-12-01T08:00:00+08:00');
 const f=setup({records:[newer,older]});try{f.svc.configure(f.users.admin,{version:0,syncEnabled:true,importEnabled:true,startDate:'2026-12-01',confirmed:true});await f.svc.sync(f.users.admin,{date:day,days:7});
 assert.deepEqual(f.sqlite.prepare('SELECT business_date FROM sales_imports ORDER BY rowid').all().map(r=>r.business_date),['2026-12-01','2026-12-02']);
 }finally{f.sqlite.close();}
});

test('仓库只读查询仅自动重试一次临时故障，权限拒绝和不完整分页不重试',async()=>{
 for(const [status,attempts] of [[503,2],[429,2],[403,1],[401,1]]){
  let n=0;
  await assert.rejects(client(async()=>{n++;return new Response('Unavailable',{status});}).list('QUERY_INVENTORY_LOG_LIST'),e=>e.code==='HTTP_'+status);
  assert.equal(n,attempts);
 }
 let attempts=0;
 const c=client(async()=>{if(!attempts++)throw Error('timeout');return response({result:[{id:3}],total:1});});
 assert.deepEqual(await c.list('QUERY_WAREHOUSE_LIST'),[{id:3}]);assert.equal(attempts,2);
 attempts=0;
 await assert.rejects(client(async()=>{attempts++;return response({result:[{}],total:2});}).list('QUERY_SIMPLE_LIST_INVENTORY_V2'),e=>e.code==='INCOMPLETE_PAGE');
 assert.equal(attempts,1);
});

test('退货只读查询仅在临时故障时重试原页一次，拒绝授权或分页异常不重试',async()=>{
 const service='QUERY_RETURN_ORDER_LIST',pages=[];
 const rows=Array.from({length:201},(_,id)=>({id}));
 const c=client(async(_,{body})=>{
  const {page}=JSON.parse(body.get('bizParam'));pages.push(page);
  if(pages.length===2)throw Error('timeout');
  return response({result:rows.slice((page-1)*200,page*200),total:rows.length});
 });
 assert.deepEqual(await c.list(service),rows);
 assert.deepEqual(pages,[1,2,2]);
 for(const [reply,code,expected] of [
  [()=>new Response(null,{status:503}),'HTTP_503',2],
  [()=>new Response(null,{status:429}),'HTTP_429',2],
  [()=>new Response(null,{status:403}),'HTTP_403',1],
  [()=>response({state:'failure',errorCode:'NO_PERMISSION'}),'NO_PERMISSION',1],
  [()=>response({result:[],total:1}),'INCOMPLETE_PAGE',1],
 ]){
  let attempts=0;
  await assert.rejects(client(async()=>{attempts++;return reply();}).list(service),{code});
  assert.equal(attempts,expected);
 }
});

test('库存流水完整多页不丢行，跨页重复按同仓编号拦截，保留整页和数量校验',async()=>{
 const service='QUERY_INVENTORY_LOG_LIST',rows=Array.from({length:601},(_,uniqueId)=>({uniqueId,warehouseId:10}));
 const pages=(pageResult,total=rows.length)=>client(async(_,{body})=>{
  const {page}=JSON.parse(body.get('bizParam'));
  const result=pageResult(page,rows.slice((page-1)*200,page*200));
  return response({total:typeof total==='function'?total(page):total,result});
 });
 const c=pages((_,result)=>result);
 assert.deepEqual(await c.list(service,{warehouseName:'A'}),rows);
 assert.deepEqual(await c.list(service,{warehouseName:'A'}),rows);
 const lastRow=warehouseId=>pages((page,result)=>page===4?[{uniqueId:'0',warehouseId,sku:'changed'}]:result);
 await assert.rejects(lastRow('10').list(service),{code:'DUPLICATE_LOG_ID'});
 assert.equal((await lastRow(11).list(service)).length,601);
 await assert.rejects(pages(()=>rows.slice(0,200)).list(service),{code:'REPEATED_PAGE'});
 await assert.rejects(pages(()=>rows.slice(0,200),page=>page===1?601:602).list(service),{code:'CHANGING_PAGE_TOTAL'});
 await assert.rejects(pages((_,result)=>result,602).list(service),{code:'INCOMPLETE_PAGE'});
});

test('库存流水跨页重叠保留完整旧快照和发货占用，下一次完整同步后只释放一次',async t=>{
 t.mock.timers.enable({apis:['Date'],now:clock()});
 const f=fixture(),db=f.sqlite;t.after(()=>db.close());
 const w={id:10,name:'TEST WAREHOUSE',country:'ID',status:'UNLOCK'};
 db.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1")
  .run(JSON.stringify([{id:String(w.id),site:'印尼',name:w.name,allocation:'shared'}]));
 const log=(uniqueId,billNumber)=>({warehouseName:w.name,warehouseId:w.id,uniqueId,sku:'BAG-A',billNumber,
  inventoryBefore:100,inventoryAfter:96,inventoryDiff:-4,operateTime:day+' 12:00:00'});
 let available=100,logs=[log(999,'OLD')];
 const c=client(async(_,{body})=>{
  const {page,pageSize}=JSON.parse(body.get('bizParam'));
  const rows={
   QUERY_WAREHOUSE_LIST:[w],QUERY_INVENTORY_LOG_LIST:logs,
   QUERY_SIMPLE_LIST_INVENTORY_V2:[{warehouseId:w.id,warehouse:w.name,sku:'BAG-A',total:available,available,allocated:0,unavailable:0}],
  }[body.get('serviceType')];
  return response({result:rows.slice((page-1)*pageSize,page*pageSize),total:rows.length});
 });
 const svc=createQianyiSync({db,client:c,credentials:()=>null,now:clock});
 const sync=async()=>(await svc.sync(f.users.admin,{stockOnly:true})).stock;
 const pending=()=>db.prepare('SELECT SUM(pending_outbound_qty) n FROM qianyi_quota_state').get().n;
 const claims=()=>db.prepare('SELECT COUNT(*) n FROM qianyi_outbound_claims').get().n;
 const previous=await sync();assert.ok(previous.logRead?.run_id);
 const id=await f.create({qty:4,businessDate:day});await f.approve(id);
 await f.ship(id,4,day,{warehouse:w.name,erpBillNumber:'00087'});
 available=96;
 logs=[...Array.from({length:199},(_,i)=>log(i+1,'OTHER-'+i)),log(500,'00087'),log('500','00087')];
 const failed=await sync();
 assert.equal(failed.logCode,'DUPLICATE_LOG_ID');
 assert.deepEqual(failed.logRead,previous.logRead);
 assert.deepEqual(db.prepare('SELECT bill_number FROM qianyi_inventory_logs').all().map(r=>r.bill_number),['OLD']);
 assert.equal(failed.plan.outbound[0].status,'unmatched');
 assert.equal(pending(),4);assert.equal(claims(),0);
 logs=[log(500,'00087')];
 for(let i=0;i<2;i++){
  const complete=await sync();
  assert.equal(complete.logCode,'');assert.equal(complete.plan.outbound[0].status,'matched');
  assert.equal(pending(),0);assert.equal(claims(),1);
 }
});
