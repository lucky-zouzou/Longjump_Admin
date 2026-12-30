import {test} from 'node:test';
import assert from 'node:assert/strict';
import {costFixture,seedSale,importRows,review,orderPayload} from './cost-fixture.mjs';
import {mutateCost} from '../lib/cost-profit.mjs';
import {mutateStoreCosts} from '../lib/store-cost-statements.mjs';
import {createFinanceSnapshot,mutateFinanceLedger} from '../lib/finance-ledger.mjs';
import {readFinanceSales} from '../lib/finance-sales-dashboard.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';

const day='2026-10-20',now='2026-12-01T08:00:00.000Z';
const product={sku:'BAG-A',purchaseCost:'12.25',purchaseCostUnit:'CNY',type:'SINGLE',enable:1};
function setup(t){
 const f=costFixture();
 t.after(()=>f.sqlite.close());
 f.read=(from=day,to=from)=>readFinanceSales(f.db,f.users.finance,{from,to});
 f.rate=(month,rate)=>f.sqlite.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)')
  .run('test-'+month,month,'MYR',1,rate,'TEST reviewed exchange',f.users.finance.id,day);
 f.catalog=(price=product)=>{
  f.sqlite.prepare("INSERT OR IGNORE INTO qianyi_runs(id,status,started_at) VALUES('test','success',?)").run(now);
  f.sqlite.prepare("INSERT OR REPLACE INTO qianyi_snapshots VALUES('products','all',?,?,?,1,?,'test')").run(day,day,JSON.stringify([price]),now);
 };
 f.shop=()=>{
  f.sqlite.prepare("INSERT INTO qianyi_shops VALUES('1','TEST STORE','马来西亚','TikTok','MYR',1,'NORMAL',?)").run(day);
  f.sqlite.prepare('UPDATE qianyi_settings SET import_enabled=1,start_date=? WHERE id=1').run(day);
 };
 f.enter=async(category,amount,to=day)=>mutateStoreCosts(f.db,f.users.finance,{action:'costStatementSave',shopId:'1',revision:0,category,
  from:day,to,currency:'CNY',amount,reference:'TEST-'+category,evidence:'TEST actual consumption',confirmed:true});
 f.verify=({key})=>mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key,revision:1,evidence:'TEST independent approval'});
 return f;
}

test('千易同步后经营看板取发货数与结算收费，录入结算单后替换参考值，财务补录复核才计入',async t=>{
 const f=setup(t);
 const shop={shopId:1,name:'TEST',siteCode:'MY',platform:'TIKTOK',currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'};
 const order={orderNumber:'ORDER-1',shopId:1,shop:'TEST',siteCode:'MY',platform:'TIKTOK',currency:'MYR',
  shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,tag:{},
  skuList:[{orderSkuId:1,sku:'BAG-A',quantity:2,payAmount:60,tag:{}}]};
 const settlement={shopId:1,orderId:'ORDER-1',publicId:'TX-1',settlementTime:day,currency:'MYR',settlementAmount:55,platformCommission:-2,paymentFee:-1};
 const sources={QUERY_SHOP_LIST:[shop],QUERY_SIMPLE_LIST_SKU:[product],QUERY_TIKTOK_TRANSACTION_DETAIL_LIST:[settlement]};
 const service=createQianyiSync({db:f.sqlite,client:{orders:async()=>[order],list:async key=>sources[key]||[]},credentials:()=>null,now:()=>new Date(now)});
 service.configure(f.users.admin,{version:service.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});
 await service.sync(f.users.admin,{date:day});
 f.rate('2026-10',1.5);
 const initial=await f.read(),c=initial.costs;
 assert.equal(c.product.knownCnyMinor,2450);
 assert.equal(c.product.referenceCnyMinor,2450);
 assert.equal(c.product.confirmedCnyMinor,null);
 assert.equal(c.product.complete,false);
 assert.ok(c.product.syncedAt);
 assert.equal(c.platform.referenceCnyMinor,450);
 assert.equal(c.platform.confirmedCnyMinor,null);
 assert.equal(c.platform.rows[0].shop,'TEST');
 assert.equal(c.ads.knownCnyMinor,null);
 assert.equal(c.warehouse.knownCnyMinor,null);
 assert.equal(c.warehouse.rows[0].shopId,'1');
 assert.equal(c.warehouse.rows[0].entry,'create');
 assert.equal(c.ads.rows[0].entry,'create');
 const ads=await f.enter('ads',10),warehouse=await f.enter('warehouse',0);
 const pending=await f.read();
 assert.equal(pending.costs.ads.knownCnyMinor,null);
 assert.match(pending.costs.ads.rows[0].issue,/复核/);
 assert.equal(pending.costs.ads.rows[0].entry,'review');
 await f.verify(ads);
 await f.verify(warehouse);
 await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_settlement',businessKey:'SETTLEMENT-1',revision:0,businessDate:day,
  counterparty:'TikTok',site:'马来西亚',channel:'TikTok',currency:'MYR',evidence:'TEST actual platform statement',reason:'TEST source checked',
  reference:'STATEMENT-1',from:day,to:day,gross:60,refunds:0,fees:5,adjustment:0,amount:55,reconciliationNote:'TEST full charges',shopId:'1'});
 const revised=await f.read();
 assert.equal(revised.costs.ads.confirmedCnyMinor,1000);
 assert.equal(revised.costs.warehouse.confirmedCnyMinor,0);
 assert.equal(revised.costs.warehouse.rows[0].entry,'view');
 assert.equal(revised.costs.platform.confirmedCnyMinor,750);
 assert.equal(revised.costs.platform.referenceCnyMinor,null);
 assert.equal(revised.costs.platform.knownCnyMinor,750);
 assert.equal(revised.sales.knownCnyMinor,initial.sales.knownCnyMinor);
 assert.equal(revised.cash.knownCnyMinor,initial.cash.knownCnyMinor);
 await assert.rejects(readFinanceSales(f.db,f.users.supply,{from:day,to:day}),e=>e.status===403);
});

test('完整批次复核优先于采购价，同一销售不会追加第二份成本，仓储广告不取订单分摊值',async t=>{
 const f=setup(t);
 f.catalog();
 seedSale(f);
 const ticket=await importRows(f);
 await review(f,ticket.ids[0]);
 await mutateCost(f.db,f.users.finance,orderPayload());
 const {product:p,warehouse,ads}= (await f.read()).costs;
 assert.equal(p.knownCnyMinor,20000);
 assert.equal(p.confirmedCnyMinor,20000);
 assert.equal(p.referenceCnyMinor,null);
 assert.equal(warehouse.knownCnyMinor,null);
 assert.equal(ads.knownCnyMinor,null);
});

test('跨月按各月汇率折算，缺汇率、缺档和未登记均留空',async t=>{
 const f=setup(t);
 f.catalog({...product,purchaseCostUnit:'MYR'});
 f.rate('2026-10',1.5);
 seedSale(f,{qty:2});
 seedSale(f,{id:'unknown',sku:'NO-PRODUCT',qty:1});
 seedSale(f,{id:'second',businessDate:'2026-11-01',qty:4});
 let c=(await f.read(day,'2026-11-01')).costs;
 assert.equal(c.product.knownCnyMinor,3675);
 assert.equal(c.product.missingRateCount,1);
 assert.ok(c.product.rows.some(r=>r.sku==='NO-PRODUCT'&&r.amountMinor==null));
 assert.equal(c.platform.knownCnyMinor,null);
 f.rate('2026-11',1.6);
 c=(await f.read(day,'2026-11-01')).costs;
 assert.equal(c.product.knownCnyMinor,3675+7840);
 assert.equal(c.product.missingRateCount,0);
 assert.equal(c.product.complete,false);
 assert.deepEqual(c.product.rows.filter(r=>r.cnyMinor!=null).map(r=>r.rateMonth),['2026-10','2026-11']);
});

test('不拆分跨日账单，完整覆盖才标为已齐，连续缺日合并提示',async t=>{
 const f=setup(t);
 f.shop();
 await f.verify(await f.enter('warehouse',100,'2026-10-21'));
 const partial=(await f.read()).costs.warehouse;
 assert.equal(partial.knownCnyMinor,null);
 assert.match(partial.rows[0].issue,/不按天分摊/);
 assert.equal(partial.rows[0].entry,'view');
 const full=(await f.read(day,'2026-10-21')).costs.warehouse;
 assert.equal(full.complete,true);
 assert.equal(full.knownCnyMinor,10000);
 const extra=(await f.read(day,'2026-10-24')).costs.warehouse;
 assert.equal(extra.complete,false);
 assert.equal(extra.missingAmountCount,1);
 assert.equal(extra.rows[1].date,'2026-10-22');
 assert.equal(extra.rows[1].to,'2026-10-24');
});

test('跨月平台账单在覆盖全部日期时只算一次，按结束月折算，截短账期和版本不一致不计入',async t=>{
 const f=setup(t);
 f.shop();
 f.rate('2026-10',1.5);
 f.rate('2026-11',1.6);
 const from='2026-10-31',to='2026-11-02';
 const enter=revision=>f.sqlite.prepare('INSERT INTO finance_documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run('doc-'+revision,'platform_settlement','SPAN',revision,to,'TikTok','马来西亚','TikTok','MYR',5000,'active',
   JSON.stringify({from,to,shopId:'1',fees:100*revision}),'TEST','TEST',f.users.finance.id,now);
 enter(1);
 const full=(await f.read(from,to)).costs.platform;
 assert.equal(full.knownCnyMinor,160);
 assert.equal(full.rows.length,1);
 assert.equal(full.rows[0].rateMonth,'2026-11');
 assert.equal((await f.read(from,'2026-11-01')).costs.platform.knownCnyMinor,null);
 const snapshot=await createFinanceSnapshot(f.db,f.users.admin,'2026-10');
 f.sqlite.prepare("INSERT INTO finance_period_events(id,month,revision,status,snapshot_json,evidence,actor_id,created_at) VALUES('oct','2026-10',1,'closed',?,'TEST',?,?)")
  .run(JSON.stringify(snapshot),f.users.admin.id,now);
 assert.equal((await f.read(from,to)).costs.platform.knownCnyMinor,160);
 enter(2);
 const conflict=(await f.read(from,to)).costs.platform;
 assert.equal(conflict.knownCnyMinor,null);
 assert.ok(conflict.rows.every(r=>r.issue.includes('不一致')));
});

test('已关账整月及区间只使用封存成本，旧快照不追填实时商品价',async t=>{
 const f=setup(t);
 f.catalog();
 seedSale(f,{qty:3});
 seedSale(f,{qty:5,id:'other',businessDate:'2026-10-21'});
 const snapshot=await createFinanceSnapshot(f.db,f.users.admin,'2026-10');
 const freeze=revision=>f.sqlite.prepare("INSERT INTO finance_period_events(id,month,revision,status,snapshot_json,evidence,actor_id,created_at) VALUES(?,'2026-10',?,'closed',?,'TEST',?,?)")
  .run('snapshot-'+revision,revision,JSON.stringify(snapshot),f.users.admin.id,now);
 freeze(1);
 f.catalog({...product,purchaseCost:99});
 assert.equal((await f.read()).costs.product.referenceCnyMinor,3675);
 assert.equal((await f.read('2026-10-01','2026-10-31')).costs.product.referenceCnyMinor,9800);
 delete snapshot.financeSalesEvidence.costs;
 freeze(2);
 const legacy=(await f.read()).costs.product;
 assert.equal(legacy.available,false);
 assert.equal(legacy.knownCnyMinor,null);
});
