import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './fixtures.mjs';
import {saveSalesTarget} from '../lib/sales-targets.mjs';

async function setup(t){
 const f=fixture();t.after(()=>f.sqlite.close());
 const {admin,indonesia}=f.users;
 for(const shop of ['10','20','30']){
  f.sqlite.prepare("INSERT INTO qianyi_shops VALUES(?,?,'印尼','TikTok','IDR',1,'NORMAL','2026-12-01')").run(shop,'测试店'+shop);
  f.sqlite.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)').run(shop,indonesia.id,'TEST',admin.id,'2026-12-01');
 }
 const goal={month:'2026-12',site:'印尼',channel:'TikTok',revenueCny:'100.01',budgetCny:'12.03',quantity:10,ownerId:indonesia.id,reason:'按月度目标拆分',version:0};
 const save=p=>saveSalesTarget(f.db,admin,p);
 await save(goal);
 await save({...goal,shopId:'10',revenueCny:40,budgetCny:5,quantity:4});
 const request={month:goal.month,reason:goal.reason,allocations:[
  {...goal,shopId:'20',revenueCny:'30.01',budgetCny:'3.51',quantity:3},
  {...goal,shopId:'30',revenueCny:'30.00',budgetCny:'3.52',quantity:3}
 ],teamSnapshot:{site:goal.site,channel:goal.channel,version:1,allocated:[{shopId:'10',version:1}]}};
 return {save,request,goal,rows:()=>f.sqlite.prepare('SELECT * FROM sales_shop_targets ORDER BY shop_id').all(),
  events:()=>f.sqlite.prepare('SELECT COUNT(*) n FROM sales_shop_target_events').get().n};
}

test('自动拆分校验已有店铺、金额尾差、整件数和预算，保留原目标',async t=>{
 const {save,request,rows,events}=await setup(t);
 const prior=rows()[0];
 const r=await save(request);
 assert.equal(r.saved.length,2);
 assert.equal(events(),3);
 assert.deepEqual(rows()[0],prior);
 assert.equal(rows().reduce((n,r)=>n+Math.round(r.revenue_cny*100),0),10001);
});
test('自动拆分发现团队版本或店铺集合过期，全部拒绝',async t=>{
 const {save,request,goal,rows}=await setup(t);
 const stale=structuredClone(request);
 stale.teamSnapshot.allocated=[];
 await assert.rejects(save(stale),e=>e.status===409);
 await save({...goal,version:1});
 await assert.rejects(save(request),e=>e.status===409);
 request.teamSnapshot.version=2;
 await save({...goal,shopId:'10',version:1,revenueCny:40,budgetCny:5,quantity:4});
 await assert.rejects(save(request),e=>e.status===409);
 assert.equal(rows().length,1);
});
test('总额错一分、差一件或错一分广告费均回滚店铺及历史记录',async t=>{
 const {save,request,rows,events}=await setup(t);
 for(const change of [{revenueCny:30},{quantity:2},{budgetCny:3.52}]){
  const bad=structuredClone(request);Object.assign(bad.allocations[0],change);
  await assert.rejects(save(bad),e=>e.status===409);
  assert.equal(rows().length,1);assert.equal(events(),1);
 }
 await assert.rejects(save({...request,teamSnapshot:{...request.teamSnapshot,channel:'Shopee'}}),e=>e.status===400);
});
