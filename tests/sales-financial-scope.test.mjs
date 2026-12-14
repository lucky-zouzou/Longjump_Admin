import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readSalesDashboard} from '../lib/sales-dashboard.mjs';
import {financialSalesSummary} from '../lib/finance-sales.mjs';

test('按店铺分配的运营不能借财务口径读取同平台其他店铺的关账汇总',async t=>{
 const {sqlite,db,users}=fixture();
 t.after(()=>sqlite.close());
 const date='2026-11-30',today='2026-12-14';
 const snapshot={
  salesDays:[{date,site:'印尼',channel:'TikTok',currency:'IDR',qty:100,revenue:2000000,adCost:0,revenueMissing:0,costMissing:0}],
  rates:{IDR:{id:'frozen-IDR',rate:0.0005,revision:1}},
 };
 const period=sqlite.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)');
 period.run('closed','2026-11',1,'closed',JSON.stringify(snapshot),'TEST',users.admin.id,date);
 const summary=async (actor,from=date,to=date)=>{
  const report=await readSalesDashboard(db,actor,{from,to,fxMode:'financial'},today,actor.role==='财务');
  return financialSalesSummary(db,actor,report);
 };
 // Legacy workspace with full channel access.
 assert.equal((await summary(users.indonesia)).total.revenueCny,1000);
 const shop=sqlite.prepare("INSERT INTO qianyi_shops VALUES(?,?,'印尼','TikTok','IDR',1,'NORMAL',?)");
 shop.run('shop-1','TEST-1',date);
 shop.run('shop-2','TEST-2',date);
 sqlite.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)').run('shop-1',users.indonesia.id,'TEST',users.admin.id,date);
 const denied=e=>e.status===403&&/关账/.test(e.message)&&/店铺/.test(e.message)&&/参考汇率/.test(e.message);
 await assert.rejects(summary(users.indonesia),denied);
 await assert.rejects(summary(users.indonesia,date,today),denied);
 assert.equal((await summary(users.admin)).total.revenueCny,1000);
 assert.equal((await summary(users.finance)).total.revenueCny,1000);
 assert.deepEqual((await summary(users.indonesia,'2026-12-01',today)).scopes,[]);
 sqlite.prepare("UPDATE qianyi_shops SET active=0 WHERE id='shop-1'").run();
 await assert.rejects(summary(users.indonesia),denied);
 period.run('reopened','2026-11',2,'open','{}','TEST',users.admin.id,today);
 assert.deepEqual((await summary(users.indonesia)).scopes,[]);
});
