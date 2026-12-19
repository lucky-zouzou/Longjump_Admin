import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {mutatePromotion,readPromotions,refreshPromotions,campaignMetrics} from '../lib/promotions.mjs';
import {campaignStock} from '../lib/campaign-stock.mjs';
import {readClearanceZeroSales} from '../lib/clearance-zero-sales.mjs';
import {zeroSalesNotifications} from '../lib/zero-sales-notifications.mjs';
import {matchesZeroSales} from '../lib/zero-sales-dashboard.mjs';
import {readEvidenceWorkbench} from '../lib/evidence-workbench.mjs';

const now=new Date('2026-11-04T05:00:00Z'),scope={site:'印尼',channel:'TikTok',sku:'BAG-A'};
const promo={action:'create',sku:scope.sku,start:'2026-11-04',end:'2026-11-07',original:100,price:80,floor:75,qty:5,budget:150,lossCap:0,
 reason:'连续零销量去化库存',goal:'五天售出五件',method:'直接降价',url:'https://example.test/product'};
function setup(t){
 const f=fixture(),s=f.sqlite;t.after(()=>s.close());
 s.exec(`DELETE FROM promotion_stock_days;
   UPDATE qianyi_settings SET stock_source='qianyi',excluded_skus_json='["BAG-B"]';
   INSERT INTO qianyi_physical_stock VALUES('印尼','BAG-A',20,20,0,0,'2026-11-02T17:00:00Z','run','2026-11-02T17:00:00Z','run','current');
   INSERT INTO qianyi_quota_state VALUES('印尼','BAG-A','TikTok',10,0,'','run','2026-11-02T17:00:00Z');`);
 return {...f,op:f.users.indonesia,summary:date=>zeroSalesNotifications(f.db,f.users.indonesia,date)};
}
test('36 hour share expires even without writes. No new promotion or availability sample may rely on the old quantity',async t=>{
 const {db,sqlite:s,op,summary}=setup(t),later=new Date(+now+1);
 assert.equal((await campaignStock(db,scope,now)).available,10);
 assert.equal((await summary(now))[0].alert.available,10);
 assert.equal((await summary(later))[0].alert.unknownStocks,1);
 assert.equal(await campaignStock(db,scope,later),null);
 const data=await readPromotions(db,op,later);
 assert.equal(data.alerts.length,1);
 assert.equal(data.alerts[0].available,null);
 assert(matchesZeroSales(data.alerts[0],'unknown'));
 assert.equal(data.dashboard.total.stocked,0);
 await assert.rejects(mutatePromotion(db,op,promo,later),/可售库存/);
 await refreshPromotions(db,later);
 assert.equal(s.prepare('SELECT COUNT(*) n FROM promotion_stock_days').get().n,0);
 const metrics=await campaignMetrics(db,{...scope,data:promo},later);
 assert.equal(metrics.remaining,null);
 assert.match(metrics.stopReason,/待确认/);
});
test('missing ERP rows, mismatched share runs and excluded products do not establish sellable stock',async t=>{
 const {db,sqlite:s,op}=setup(t);
 for(const [sql,reason] of [["UPDATE qianyi_physical_stock SET state='missing'",/本次未返回/],
  ["UPDATE qianyi_physical_stock SET state='current';UPDATE qianyi_quota_state SET source_run='other'",/批次/]]){
  s.exec(sql);
  const list=await readClearanceZeroSales(db,op,'2026-11',now),row=list.items[0].channels[0];
  assert.equal(list.items.length,1);assert.equal(row.available,null);assert.equal(row.book,null);assert.equal(row.canApply,false);
  assert.match(row.stockNote,reason);
  assert.equal(await campaignStock(db,scope,now),null);
  s.exec("UPDATE inventory_balances SET updated_at='changed' WHERE site='印尼'");
  assert.equal(s.prepare('SELECT COUNT(*) n FROM promotion_stock_days').get().n,0);
 }
 s.exec("UPDATE qianyi_quota_state SET source_run='run'");
 await refreshPromotions(db,now);
 const observed=s.prepare('SELECT sku,min_available FROM promotion_stock_days').all();
 assert.equal(observed.length,1);assert.equal(observed[0].sku,'BAG-A');assert.equal(observed[0].min_available,10);
 assert.ok((await mutatePromotion(db,op,promo,now)).id);
});
test('expiry drops the amount from evidence tasks and changing exclusions invalidates the notification immediately',async t=>{
 const {db,sqlite:s,op,summary}=setup(t);
 s.exec("INSERT INTO product_cost_versions(id,sku,site,version,total,currency,basis,effective_date,source_json,import_id,reason,actor_id,actor_name,created_at) VALUES('cost1','BAG-A','印尼',1,100000,'CNY','landed','2026-09-01','{}','test','测试成本','finance-1','测试财务','2026-09-01')");
 const before=await readEvidenceWorkbench(db,op,now,{summary:true});
 assert(before.items.some(i=>i.valueCny===100));
 const after=await readEvidenceWorkbench(db,op,new Date(+now+1),{summary:true});
 assert.equal(after.count,before.count);
 assert(after.items.every(i=>i.valueCny===null&&i.unknown===i.skuCount));
 assert.equal((await summary(now))[0].alert.available,10);
 s.exec(`UPDATE qianyi_settings SET excluded_skus_json='["BAG-A","BAG-B"]'`);
 assert.deepEqual(await summary(now),[]);
});
test('change of stock authority between read and write aborts the whole campaign request',async t=>{
 const {db,sqlite:s,op}=setup(t),batch=db.batch;
 db.batch=async statements=>{
  s.exec("UPDATE qianyi_physical_stock SET state='missing'");return batch(statements);
 };
 await assert.rejects(mutatePromotion(db,op,promo,now),e=>e.status===409);
 assert.equal(s.prepare('SELECT COUNT(*) n FROM promotions').get().n,0);
});
