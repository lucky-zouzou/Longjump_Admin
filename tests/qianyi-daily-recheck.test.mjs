import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {createQianyiSync,scheduleQianyi} from '../server/qianyi-sync.mjs';
import {erpShopSales} from '../lib/erp-sales-source.mjs';
import {createQianyiHandler} from '../server/qianyi-http.mjs';
import {Readable} from 'node:stream';

const date='2026-12-02',site='马来西亚',channel='TikTok';
const shop=shopId=>({shopId,name:'TEST '+shopId,siteCode:'MY',platform:shopId===3?'SHOPEE':'TIKTOK',
 currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'});
const order=(id,payAmount)=>({shopId:id,shop:shop(id).name,orderNumber:'ORDER-'+id,siteCode:'MY',platform:shop(id).platform,
 currency:'MYR',shippingTime:Date.parse(date+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,
 skuList:[{orderSkuId:id,sku:'BAG-A',quantity:2,payAmount}]});

async function setup(t,{manual=true,sibling=false}={}){
 const {sqlite:db,db:reader,users}=fixture(),{admin}=users;
 t.after(()=>db.close());
 const source={now:new Date('2026-12-03T08:00:00Z'),shops:[shop(1),shop(2)],orders:[order(1,30),order(2,50)]};
 if(sibling){source.shops.push(shop(3));source.orders.push(order(3,12));}
 const calls=[];
 const client={
  list:async type=>{calls.push(type);return type==='QUERY_SHOP_LIST'?source.shops:[];},
  orders:async query=>{calls.push(query);if(source.error)throw source.error;return source.orders;}
 };
 const service=createQianyiSync({db,client,credentials:()=>null,now:()=>source.now});
 service.configure(admin,{version:service.settings().version,syncEnabled:true,importEnabled:true,startDate:date,confirmed:true});
 db.exec("UPDATE qianyi_settings SET stock_source='qianyi'");
 if(manual){
  db.prepare(`INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind)
   VALUES('manual','manual',?,?,?,1,4,?,?,'complete')`).run(date,site,channel,admin.id,date);
  db.prepare(`INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,unit_price,amount,reported_amount,currency,actor_id,created_at)
   VALUES('line','manual',?,?,?,'BAG-A',4,20,80,80,'MYR',?,?)`).run(date,site,channel,admin.id,date);
 }
 const sync=async()=>{const state=await service.sync(admin,{date});calls.length=0;return state;};
 await sync();
 const batch=()=>db.prepare('SELECT * FROM qianyi_sales_batches WHERE business_date=? AND site=? AND channel=?').get(date,site,channel);
 assert.equal(batch().status,manual?'review':'imported');
 const tables=(...names)=>names.map(name=>db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all());
 const books=()=>tables('sales_imports','sales_records','inventory_balances','inventory_movements','finance_documents');
 const evidence=()=>tables('erp_sales_acceptances','erp_sale_links','erp_facts','qianyi_daily_replacements');
 const shops=()=>erpShopSales(reader,date,date);
 const check=async()=>(await service.recheckDaily(admin)).dailyRecheck;
 return {db,users,admin,service,source,calls,sync,batch,books,evidence,shops,check};
}

test('重读历史发货日只查店铺和订单，关联原手工日报，保留同日其他渠道，不计销、不扣库存且可重跑',async t=>{
 const f=await setup(t,{sibling:true}),before=f.books(),existing=await f.shops();
 assert.deepEqual(existing.map(s=>s.shopId),['3']);
 f.source.now=new Date('2026-12-29T08:00:00Z');
 assert.equal(f.service.status(f.admin).reviewCandidates[0].next,'refresh');
 const result=await f.check();
 assert.deepEqual(result.dates,[date]);
 assert.deepEqual([result.checked,result.linked,result.remaining,result.errors],[1,1,0,0]);
 assert.deepEqual(result.details.map(d=>[d.date,d.site,d.channel,d.linked]),[[date,site,channel,true]]);
 assert.deepEqual(f.calls.filter(c=>typeof c==='string'),['QUERY_SHOP_LIST']);
 const requests=f.calls.filter(c=>typeof c==='object');
 assert.equal(requests.length,1);
 assert.ok(requests[0].shopIdList.includes(1)&&requests[0].shopIdList.includes(2));
 assert.ok(requests[0].shippingTimeFrom<=date+' 00:00:00'&&requests[0].shippingTimeTo>=date+' 23:59:59');
 assert.equal(f.batch().status,'imported');assert.equal(f.batch().import_id,'manual');
 const sales=await f.shops();
 assert.deepEqual(sales.filter(s=>s.channel==='Shopee'),existing);
 assert.deepEqual(sales.filter(s=>s.channel===channel).map(s=>[s.shopId,s.importId,s.lines[0].salesRecordId,s.lines[0].amount]),
  [['1','manual','line',30],['2','manual','line',50]]);
 const state=f.service.status(f.admin);
 assert.deepEqual(state.dailyRecheck,result);
 assert.equal(state.reviewCandidates.length,0);
 assert.equal(f.db.prepare("SELECT state FROM reconciliation_cases WHERE kind='daily'").get().state,'resolved');
 assert.equal(f.service.status(f.users.malaysia).dailyRecheck,undefined);
 const evidence=f.evidence();f.calls.length=0;
 await f.check();
 assert.equal(f.calls.length,0);
 assert.deepEqual(f.evidence(),evidence);
 assert.deepEqual(f.books(),before);
});

test('旧快照相同但重读实付金额已变化，保留差异，千易修正后可重新关联',async t=>{
 const f=await setup(t),before=f.books();
 f.source.orders=[order(1,30),order(2,50.01)];
 const r=await f.check();
 assert.deepEqual([r.checked,r.linked,r.remaining],[1,0,1]);
 assert.ok(r.details[0].reason);assert.equal(r.details[0].linked,false);
 assert.equal(f.batch().status,'review');
 assert.deepEqual(await f.shops(),[]);
 assert.equal(f.db.prepare('SELECT count(*) n FROM erp_sale_links').get().n,0);
 f.source.orders=[order(1,30),order(2,50)];
 assert.equal((await f.check()).linked,1);
 assert.equal((await f.shops()).length,2);
 assert.deepEqual(f.books(),before);
});

test('同日总额相同但原单在两店间变化时不自动通过，恢复原明细才可关联',async t=>{
 const f=await setup(t,{manual:false}),before=f.books();
 f.source.orders=[order(1,50),order(2,30)];await f.sync();
 assert.equal(f.batch().status,'review');
 assert.equal((await f.check()).linked,0);
 assert.equal(f.db.prepare('SELECT count(*) n FROM erp_sales_acceptances').get().n,1);
 f.source.orders=[order(1,30),order(2,50)];
 assert.equal((await f.check()).linked,1);
 assert.deepEqual((await f.shops()).map(s=>s.lines[0].amount),[30,50]);
 assert.deepEqual(f.books(),before);
});

test('已关账月份及其以前、接管前、超 90 天的日报均不可自动关联',async t=>{
 const f=await setup(t),before=f.books(),evidence=f.evidence();
 f.db.prepare("INSERT INTO finance_period_events VALUES('period','2027-01',1,'closed','{}','TEST',?,?)").run(f.admin.id,date);
 await f.check();
 f.db.prepare("INSERT INTO finance_period_events VALUES('reopen','2027-01',2,'open','{}','TEST',?,?)").run(f.admin.id,date);
 f.db.exec("UPDATE qianyi_settings SET start_date='2026-12-03'");
 await f.check();
 f.db.exec("UPDATE qianyi_settings SET start_date='2026-12-02'");
 f.source.now=new Date('2027-03-04T08:00:00Z');
 await f.check();
 assert.equal(f.calls.filter(c=>typeof c==='object').length,0);
 assert.equal(f.batch().status,'review');
 assert.deepEqual(f.evidence(),evidence);
 assert.deepEqual(f.books(),before);
});

test('等待财务审批时即使原单恢复也不绕过审批，也不产生重复申请',async t=>{
 const f=await setup(t,{manual:false});
 f.source.orders=[order(1,35),order(2,50)];
 const state=await f.sync(),p={...state.reviewCandidates[0],action:'previewDaily'};
 const preview=f.service.dailyReview(f.admin,p);
 f.service.dailyReview(f.admin,{...p,action:'requestDaily',token:preview.token,evidence:'请复核新旧订单差异',confirmed:true});
 const before=f.books(),pending=f.evidence();
 f.source.orders=[order(1,30),order(2,50)];
 await f.check();
 assert.equal(f.batch().status,'review');
 assert.equal(f.service.status(f.admin).pendingReplacements,1);
 assert.deepEqual(f.evidence(),pending);
 assert.deepEqual(f.books(),before);
});

test('重读返回空明细不能把已有销量当成零销售',async t=>{
 const f=await setup(t),before=f.books();
 f.source.orders=[];
 const result=await f.check();
 assert.equal(result.linked,0);
 assert.equal(result.remaining,1);
 assert.ok(result.details[0].reason);
 assert.equal(f.batch().status,'review');
 assert.equal(f.db.prepare('SELECT count(*) n FROM erp_sales_acceptances').get().n,0);
 assert.deepEqual(f.books(),before);
});

test('订单接口异常保留旧快照与证据，释放同步占位，恢复后可以再次核对',async t=>{
 const f=await setup(t),before=f.books(),evidence=f.evidence();
 const daily=()=>f.db.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily'").all(),snapshot=daily();
 f.source.error=new Error('PRIVATE_RAW_PAYLOAD');
 const result=await f.check();
 assert.equal(result.errors,1);assert.equal(result.linked,0);
 assert.ok(result.details[0].reason);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_RAW_PAYLOAD/);
 assert.deepEqual(daily(),snapshot);
 assert.deepEqual(f.evidence(),evidence);
 assert.equal(f.db.prepare("SELECT COUNT(*) n FROM qianyi_runs WHERE status='running'").get().n,0);
 delete f.source.error;
 assert.equal((await f.check()).linked,1);
 assert.deepEqual(f.books(),before);
});

test('同日两组仅重读一次，金额差异只阻止对应渠道，另一组仍能完成关联',async t=>{
 const f=await setup(t,{sibling:true}),before=f.books();
 f.source.orders[2]=order(3,13);
 assert.equal((await f.sync()).reviewCandidates.length,2);
 const result=await f.check();
 assert.deepEqual([result.checked,result.linked,result.remaining],[2,1,1]);
 assert.equal(f.calls.filter(c=>typeof c==='object').length,1);
 assert.equal(result.details.find(d=>d.channel==='Shopee').linked,false);
 assert.equal(result.details.find(d=>d.channel===channel).linked,true);
 assert.deepEqual((await f.shops()).map(s=>s.shopId),['1','2']);
 assert.deepEqual(f.books(),before);
});

test('店铺目录少一店，即使剩余店铺总额总件数吻合也不可自动归属',async t=>{
 const f=await setup(t),before=f.books();
 f.source.shops=[shop(1)];
 f.source.orders=[order(1,80)];
 f.source.orders[0].skuList[0].quantity=4;
 const r=await f.check();
 assert.equal(r.linked,0);assert.ok(r.details[0].reason);
 assert.equal(f.batch().status,'review');
 assert.deepEqual(await f.shops(),[]);
 assert.deepEqual(f.books(),before);
});

test('写入验收记录失败时关联整体回滚，保留原销售与库存，重试只有一份验收记录',async t=>{
 const f=await setup(t),before=f.books(),evidence=f.evidence();
 f.db.exec(`CREATE TEMP TRIGGER fail_accept BEFORE INSERT ON erp_sales_acceptances
  BEGIN SELECT RAISE(ABORT,'TEST_FAILURE'); END`);
 const result=await f.check();
 assert.equal(result.errors,1);assert.equal(result.linked,0);
 assert.deepEqual(f.evidence(),evidence);assert.equal(f.batch().status,'review');
 f.db.exec('DROP TRIGGER fail_accept');
 assert.equal((await f.check()).linked,1);
 assert.equal(f.db.prepare('SELECT count(*) n FROM erp_sales_acceptances').get().n,1);
 assert.deepEqual(f.books(),before);
});

test('自动核对遵守同步开关与重试间隔，手动重读限管理员',async t=>{
 const f=await setup(t),scheduled=()=>f.service.recheckDaily(f.admin,true);
 await assert.rejects(f.service.recheckDaily(f.users.finance),/岗位/);
 f.db.exec('UPDATE qianyi_settings SET sync_enabled=0');
 assert.equal(await scheduled(),null);assert.equal(f.calls.length,0);
 f.source.orders=[order(1,30),order(2,51)];
 assert.equal((await f.check()).remaining,1);
 f.db.exec('UPDATE qianyi_settings SET sync_enabled=1');
 f.calls.length=0;
 assert.equal(await scheduled(),null);assert.equal(f.calls.length,0);
 f.source.now=new Date('2026-12-03T14:00:00Z');
 f.source.orders=[order(1,30),order(2,50)];
 const result=await scheduled();
 assert.equal(result.linked,1);assert.equal(f.batch().status,'imported');
 assert.deepEqual(f.service.status(f.admin).dailyRecheck,result);
});

test('重读期间关账时再次校验，当天不写入关联',async t=>{
 const f=await setup(t),before=f.books(),evidence=f.evidence();
 const running=f.check();
 f.db.prepare("INSERT INTO finance_period_events VALUES('period','2026-12',1,'closed','{}','TEST',?,?)").run(f.admin.id,date);
 const result=await running;
 assert.equal(result.linked,0);assert.equal(result.errors,1);
 assert.equal(f.batch().status,'review');
 assert.deepEqual(f.evidence(),evidence);
 assert.deepEqual(f.books(),before);
});

test('后台重读须管理员同源发起，并发点击只执行一次，不清除库存错误',async t=>{
 const f=await setup(t),origin='https://test.example',handler=createQianyiHandler(f.service,origin);
 f.db.prepare("UPDATE qianyi_runs SET summary_json=?").run(JSON.stringify({errors:[{resource:'inventoryLogs',message:'上次流水未读全'}]}));
 async function post(user,source=origin){
  const req=Readable.from([JSON.stringify({action:'recheckDaily',date:'2026-11-26',automatic:true})]);
  req.method='POST';req.headers={origin:source};
  let status,body;
  await handler(req,{setHeader(){},writeHead(code){status=code;},end(s){body=JSON.parse(s);}},user);
  return {status,body};
 }
 assert.equal((await post(f.users.finance)).status,403);
 assert.equal((await post(f.admin,'https://other.example')).status,403);
 const pending=Promise.withResolvers();f.source.orders=pending.promise;
 const response=await post(f.admin);
 assert.equal(response.status,202);assert.equal(response.body.runs[0].summary.recheckOnly,true);
 assert.equal((await post(f.admin)).status,409);
 pending.resolve([order(1,30),order(2,50)]);
 await new Promise(resolve=>setImmediate(resolve));
 const state=f.service.status(f.admin);
 assert.equal(state.running,false);assert.equal(state.dailyRecheck.linked,1);
 assert.deepEqual(state.dailyRecheck.dates,[date]);assert.equal(state.runs[0].summary.automatic,false);
 assert.equal(state.stock.logError,'上次流水未读全');
 assert.equal((await post(f.admin)).status,200);
});

test('同日待审批渠道保留原证据日期，另一个渠道仍可关联',async t=>{
 const f=await setup(t,{sibling:true});
 f.source.orders[2]=order(3,13);
 const state=await f.sync(),p={...state.reviewCandidates.find(c=>c.channel==='Shopee'),action:'previewDaily'};
 const preview=f.service.dailyReview(f.admin,p);
 f.service.dailyReview(f.admin,{...p,action:'requestDaily',token:preview.token,evidence:'请复核新旧订单差异',confirmed:true});
 f.source.now=new Date('2026-12-06T08:00:00Z');
 assert.equal((await f.check()).linked,1);
 const after=f.service.status(f.admin);
 assert.equal(after.pendingReplacements,1);assert.equal(after.reviewCandidates.length,1);
 assert.equal(after.reviewCandidates[0].channel,'Shopee');assert.equal(after.reviewCandidates[0].next,'refresh');
});

test('每轮最多 7 天，轮转优先未重读日期，失效配置不会落账',async t=>{
 const f=await setup(t);f.source.now=new Date('2026-12-20T08:00:00Z');
 for(let n=3;n<=10;n++){
  const day='2026-12-'+String(n).padStart(2,'0');
  f.db.prepare("INSERT INTO qianyi_sales_batches VALUES(?,?,?,NULL,'','review','',?)").run(day,site,channel,day);
 }
 const run=f.check();
 f.db.exec('UPDATE qianyi_settings SET version=version+1');
 const r=await run;assert.equal(r.errors,7);assert.equal(r.linked,0);
 assert.equal(f.calls.filter(x=>typeof x==='object').length,1);
 const second=await f.service.recheckDaily(f.admin,true);
 assert.deepEqual(second.dates,['2026-12-09','2026-12-10']);
 assert.equal(f.batch().status,'review');
});

test('定时重读单独执行，失败不影响常规同步，停用立即停止',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const config={sync_enabled:1,import_enabled:1,stock_source:'qianyi',actor_id:'manager'},calls=[];
 const timer=scheduleQianyi({settings:()=>config,
  async recheckDaily(a,automatic){calls.push(['daily',a.id,automatic]);throw Error('read failed');},
  async sync(a,p){calls.push(['sync',a.id,p.days]);}});
 t.after(()=>timer.stop());
 t.mock.timers.tick(60000);await Promise.resolve();
 assert.deepEqual(calls,[['daily','manager',true],['sync','manager',7]]);
 config.sync_enabled=0;t.mock.timers.tick(21600000);await Promise.resolve();
 assert.equal(calls.length,2);
});
