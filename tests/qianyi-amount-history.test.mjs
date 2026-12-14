import test from 'node:test';
import assert from 'node:assert/strict';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {readSalesDashboard} from '../lib/sales-dashboard.mjs';
import {convertSalesSummary} from '../lib/sales-fx.mjs';
import {fixture} from './fixtures.mjs';
import {amountHistory} from '../server/qianyi-amount-history.mjs';
import {qianyiSkuMatcher} from '../lib/qianyi-matching.mjs';

const today=new Date('2026-12-14T06:00:00Z');
const shop={id:'1',site:'印尼',name:'ID1',channel:'Shopee',active:1,currency:'IDR',auth_status:'NORMAL'};
const order=(overrides={})=>({orderNumber:'ERP',onlineOrderNumber:'SHOP',buyerName:'PRIVATE',shopId:1,currency:'USD',
 shippingTime:'2026-12-02T06:00:00Z',status:'SHIPPED',skuList:[{orderSkuId:1,sku:'BAG-A',quantity:1,payAmount:0}],...overrides});

function setup(t){
 const f=fixture(),db=f.sqlite,admin=f.users.admin.id;
 t.after(()=>db.close());
 db.prepare("UPDATE qianyi_settings SET import_enabled=1,sync_enabled=1,start_date='2026-09-01',actor_id=?,excluded_skus_json='[\"EXCLUDED\"]'").run(admin);
 db.prepare("INSERT INTO qianyi_runs(id,status,actor_id,started_at) VALUES('run','success',?,'2026-12-14')").run(admin);
 const settings=db.prepare('SELECT * FROM qianyi_settings').get(),requests=[];
 function add(date,{site='印尼',currency='USD',amount=0,reversed=null,manual=false,status='imported'}={}){
  const id=date+site,source=(manual?'MANUAL:':'QIANYI:')+date+':'+site+':Shopee';
  db.prepare(`INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,source_batch_ref,report_kind,reversed_at,inventory_effect)
   VALUES(?,?,?,?,'Shopee',1,1,?,'2026-12-14',?,'complete',?,'external')`).run(id,source,date,site,admin,source,reversed);
  db.prepare("INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,reported_amount,source_ref,actor_id,created_at) VALUES(?,?,?,?,'Shopee','BAG-A',1,?,?,?,?,'2026-12-14')")
   .run(id,id,date,site,currency,amount,source,admin);
  db.prepare("INSERT INTO qianyi_sales_batches VALUES(?,?,'Shopee',?,'old',?,'','2026-12-14')").run(date,site,id,status);
 }
 const mark=(date,when)=>db.prepare("INSERT OR REPLACE INTO qianyi_snapshots VALUES('amount_scan',?,?,?,'[]',0,?,'run')").run(date,date,date,when);
 const close=()=>db.prepare("INSERT INTO finance_period_events VALUES('month','2026-12',1,'closed','{}','TEST',?,'2026-12-14')").run(admin);
 const run=(orders=[order()],params={})=>amountHistory({db,c:{orders:async query=>{requests.push(query);return orders;}},shops:[shop],settings,fromDay:'2026-12-07',today,match:qianyiSkuMatcher([{sku:'BAG-A'}]),...params});
 return {db,add,mark,run,requests,settings,close,admin,reader:f.db,actor:f.users.admin};
}

test('历史补查按最早未检查日轮换、冷却 24 小时，日期取接管与 90 天的交集',async t=>{
 const {db,add,mark,run,requests}=setup(t);
 add('2026-09-14');add('2026-12-01');add('2026-12-02',{currency:'IDR',amount:null});add('2026-12-07');
 const before=db.prepare('SELECT total_changes() n').get().n;
 assert.equal((await run()).date,'2026-12-01');
 assert.equal(db.prepare('SELECT total_changes() n').get().n,before);
 mark('2026-12-01','2026-12-10T06:00:00Z');
 assert.equal((await run()).date,'2026-12-02');
 mark('2026-12-02','2026-12-13T06:00:00Z');
 assert.equal((await run()).date,'2026-12-01');
 mark('2026-12-01','2026-12-13T06:00:01Z');
 assert.equal((await run()).date,'2026-12-02');
 mark('2026-12-02','2026-12-13T06:00:01Z');
 assert.equal(await run(),null);
 assert.equal(requests.length,4);
});

test('按发货地午夜划分，限定生效且在用并已授权的站点店铺，排除 SKU 和敏感信息',async t=>{
 const {db,add,run,requests,admin}=setup(t);
 add('2026-12-02');add('2026-12-02',{site:'菲律宾'});
 const philippines={...shop,id:'2',name:'PH',site:'菲律宾',currency:'PHP'};
 const shops=[shop,philippines,{...shop,id:'3',active:0},{...shop,id:'4',auth_status:'EXPIRED'},{...shop,id:'5'},{...shop,id:'6'},{...shop,id:'7'}];
 for(const [revision,day,disabled] of [[1,'2026-11-02','5'],[2,'2026-12-06','6']]){
  db.prepare("INSERT INTO business_directory_versions VALUES(?,?,?,?,?,?,?)").run('v'+revision,revision,day,JSON.stringify(shops.map(s=>({...s,operating:s.id!==disabled}))),'TEST',admin,day);
 }
 const shippingTime='2026-12-01T16:30:00Z';
 const result=await run([order(),order({orderNumber:'yesterday',shippingTime}),order({shopId:2,orderNumber:'PH',shippingTime}),
  order({orderNumber:'excluded',skuList:[{sku:'EXCLUDED'}]}),order({orderNumber:'sample',tag:{sampleOrder:true}})],{shops});
 assert.deepEqual(requests,[{shopIdList:[1,2,7],shippingTimeFrom:'2026-12-01 00:00:00',shippingTimeTo:'2026-12-03 23:59:59',orderTag:0}]);
 assert.deepEqual(result.importIds,['2026-12-02印尼','2026-12-02菲律宾']);
 assert.deepEqual(result.orders.map(o=>o.orderNumber),['ERP','PH']);
 assert.equal(result.groups.length,2);assert.equal(result.groups[0].lines.length,1);
 assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('手工、冲销、非缺失、未接管、关账和维护锁均不补查，无效来源不会返回行',async t=>{
 const {db,add,run,requests,settings,close}=setup(t);
 add('2026-12-01',{manual:true});add('2026-12-02',{reversed:'2026-12-10'});add('2026-12-03',{currency:'IDR'});
 add('2026-12-04',{amount:5});add('2026-12-05',{status:'preview'});
 assert.equal(await run(),null);
 add('2026-12-06');
 assert.equal(await run([],{settings:{...settings,start_date:'2026-12-07'}}),null);
 assert.equal(await run([],{settings:{...settings,import_enabled:0}}),null);
 assert.equal(await run([],{settings:{...settings,actor_id:'invalid'}}),null);
 db.exec("INSERT INTO system_maintenance(id,mode,token_hash,actor_id,expires_at,updated_at) VALUES('global','backup','TEST','admin-1','2099-01-01','2026-12-14')");
 assert.equal(await run(),null);
 db.exec("UPDATE system_maintenance SET mode='normal'");
 assert.equal(requests.length,0);
 const original=order({shippingTime:'2026-12-06T11:00:00Z'});
 for(const bad of [order({shopId:99}),original,{...original,orderNumber:'BAD',skuList:[{orderSkuId:2,sku:'UNKNOWN',quantity:1,payAmount:0}]}]){
  const r=await run([original,bad]);
  assert.deepEqual(r,{date:'2026-12-06',importIds:['2026-12-06印尼'],orders:[],groups:[]});
 }
 assert.equal(await run([],{c:{orders:async()=>{close();return [original];}}}),null);
 assert.equal(await run(),null);
 assert.equal(requests.length,3);
});

test('真实美元店的已关联零金额不误判，读取期间接管设置变化就丢弃结果',async t=>{
 const {db,add,run,requests}=setup(t);
 add('2026-12-02');
 db.exec(`INSERT INTO qianyi_shops VALUES('1','TEST','印尼','Shopee','USD',1,'NORMAL','2026-12-02');
  INSERT INTO erp_facts VALUES('f','sale','key',1,'hash','1','印尼','Shopee','2026-12-02','ERP','1','{}','run','2026-12-02');
  INSERT INTO erp_sale_links VALUES('f','2026-12-02印尼','2026-12-02')`);
 assert.equal(await run([],{shops:[{...shop,currency:'USD'}]}),null);
 assert.equal(requests.length,0);
 db.exec("UPDATE qianyi_shops SET currency='IDR'");
 let reads=0;
 assert.equal(await run([],{c:{orders:async()=>{reads++;db.exec('UPDATE qianyi_settings SET version=version+1,import_enabled=0');return [order()];}}}),null);
 assert.equal(reads,1);
});

test('七天同步补查未绑定历史单，只按买家实付补齐经营均价，再次同步不重复计销和扣库',async t=>{
 const {db,add,reader,actor}=setup(t),date='2026-12-02';
 add(date);
 db.exec('UPDATE sales_records SET qty=2; UPDATE sales_imports SET total_qty=2');
 const historical=()=>[
  ...['sales_imports','sales_records','qianyi_sales_batches','erp_sales_acceptances'].map(table=>db.prepare('SELECT * FROM '+table+' WHERE business_date=?').all(date)),
  db.prepare('SELECT * FROM erp_sale_links').all(),
  db.prepare('SELECT * FROM inventory_balances ORDER BY site,channel,sku').all(),
  db.prepare('SELECT * FROM inventory_movements').all(),
 ];
 const original=historical();
 let clock=today,historyReads=0;
 const client={
  async list(type){
   if(type==='QUERY_SHOP_LIST')return [{shopId:1,name:'ID1',siteCode:'ID',platform:'SHOPEE',currency:'IDR',status:'UNLOCK',authExpiredStatus:'NORMAL'}];
   if(type==='QUERY_SHOPEE_TRANSACTION_DETAIL_LIST')return [100000,160000].map((buyerTotalAmount,i)=>({
    shopId:1,transactionId:'T-'+i,ordersn:'SHOP'+i,currency:'IDR',buyerTotalAmount,escrowAmount:78000,payoutTime:'2026-12-09'
   }));
   return [];
  },
  async orders(query){
   if(query.shippingTimeFrom!=='2026-12-01 00:00:00')return [];
   historyReads++;
   if(historyReads===3)return [];
   return [0,1].map(i=>order({orderNumber:'ERP'+i,onlineOrderNumber:'SHOP'+i}));
  }
 };
 const svc=createQianyiSync({db,client,credentials:()=>null,now:()=>clock});
 const opts={from:date,to:date},report=async()=>convertSalesSummary(await readSalesDashboard(reader,actor,opts,date),{rates:{IDR:2000,USD:0.15,CNY:1}});
 assert.equal((await report()).total.averagePrice,null);
 for(const [hours,reads] of [[0,1],[1,1],[25,2]]){
  clock=new Date(today.getTime()+hours*3600000);
  const status=await svc.sync(actor,{days:7});
  assert.equal(status.runs[0].status,'success',JSON.stringify(status.runs[0].summary.errors));
  assert.equal(historyReads,reads);
  const view=await report();
  assert.equal(view.total.revenueCny,130);
  assert.equal(view.total.qty,2);
  assert.equal(view.total.recoveredQty,2);
  assert.equal(view.total.averagePrice,65);
  assert.equal(view.total.amountCoverage,1);
  assert.equal(view.amountIssues.length,0);
  assert.deepEqual(historical(),original);
  const lines=db.prepare('SELECT fact_id,qty,currency,amount FROM qianyi_amount_lines ORDER BY order_id').all();
  assert.deepEqual(lines.map(r=>Object.values(r)),[[null,1,'IDR',100000],[null,1,'IDR',160000]]);
  const finance=await readSalesDashboard(reader,actor,opts,date,true);
  assert.equal(finance.scopes[0].revenue,null);
 }
 // A successful re-read returning no source orders must withdraw the
 // operating evidence. The original quantity and finance records stay intact.
 clock=new Date(today.getTime()+50*3600000);
 const status=await svc.sync(actor,{days:7});
 assert.equal(status.runs[0].status,'success');
 assert.equal(historyReads,3);
 const {total}=await report();
 assert.equal(total.qty,2);
 assert.equal(total.recoveredQty,0);
 assert.equal(total.averagePrice,null);
 assert.equal(total.amountCoverage,0);
 assert.deepEqual(historical(),original);
});
