import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readOperatingFinance} from '../lib/operating-finance.mjs';
import {readSalesTargets,saveSalesTarget} from '../lib/sales-targets.mjs';
import {shopAttribution} from '../lib/shop-target-attribution.mjs';
import {buildTargetReport} from '../lib/sales-target-model.mjs';

const month='2026-11',now=new Date('2026-11-03T08:00:00Z'),fx={rates:{MYR:.5}};
const scope={site:'马来西亚',channel:'TikTok'};
const admin={role:'管理员'};
const owners=['a','b'].map(id=>({...scope,id,name:'运营'+id,role:'运营',active:1}));
const shop={...scope,id:'0017',name:'旗舰店',active:1,user_id:'b'};
const days=['01','02'].map(s=>({...scope,date:month+'-'+s,shopId:shop.id}));
const sales=['a','b'].map((originalOwner,i)=>({...days[0],originalOwner,qty:i+1,currency:'MYR',revenue:10*(i+1),costMissing:1,revenueMissing:0}));
const goal={shop_id:shop.id,owner_id:'b',revenue_cny:100,quantity:6,budget_cny:25};
const versions=[{effective_date:days[0].date,payload_json:JSON.stringify([{...shop,ownerId:'b',operating:true}])}];
const build=(overrides={})=>{
 const {result}=shopAttribution({month,now,actor:admin,shops:[shop],versions,users:owners,sales,days,targets:[goal],issues:[],...overrides});
 return buildTargetReport({...result,month,now,fx,users:owners,inventory:[{...scope,held:40,available:30}]});
};

test('同日两位运营各自保留原单，按整店比较一次月目标，同店同日只统计一次',()=>{
 const r=build();
 assert.equal(r.stores.length,1);
 const [s]=r.stores;
 assert.deepEqual([s.id,s.shopId,s.name,s.site,s.channel],[shop.id,shop.id,shop.name,scope.site,scope.channel]);
 assert.equal(s.ownerId,'b');
 assert.deepEqual(s.ownerNames,['运营b','运营a']);
 assert.equal(s.targetRowKey,r.rows.find(x=>x.ownerId==='b').key);
 assert.deepEqual(s.scopes,r.rows.map(x=>x.key));
 for(const row of [s,r.sites[0],r.groups[0],r.total]){
  assert.deepEqual([row.scopeCount,row.assigned,row.expectedDays,row.completeDays],[1,1,2,2]);
  assert.deepEqual([row.qty,row.targetQty,row.quantityAchievement,row.quantityGap],[3,6,.5,3]);
  assert.deepEqual([row.revenueCny,row.targetActual,row.targetRevenue,row.achievement,row.revenueGap],[60,60,100,.6,40]);
  assert.equal(row.budgetCny,25);assert.equal(row.revenueComplete,true);
 }
 assert.equal(s.revenueShare,1);assert.equal(s.quantityShare,1);
 assert.equal(r.total.held,40);assert.equal(s.inventoryShare,null);assert.equal(s.held,null);assert.equal(s.available,null);
 assert.equal(r.people.find(p=>p.id==='a').revenueCny,20);
 assert.equal(r.people.find(p=>p.id==='b').achievement,.4);
 const own=build({actor:owners[1]}).stores[0];
 assert.deepEqual([own.revenueCny,own.qty,own.ownerNames],[40,2,['运营b']]);
 assert.equal(build({actor:owners[0]}).stores.length,0);
});

test('交接和复核均阻止完成率，目标仍只统计一次，前任目标对接手人不可见',()=>{
 const old={...goal,owner_id:'a',note:'历史任务'};
 const [s]=build({targets:[old]}).stores;
 assert.deepEqual([s.assigned,s.ownerAssigned,s.pendingHandover,s.targetRevenue],[1,0,1,100]);
 assert.equal(s.achievement,null);assert.equal(s.quantityAchievement,null);
 assert.equal(JSON.parse(s.targetRowKey)[3],'b');
 const mine=build({actor:owners[1],targets:[old]});
 assert.equal(mine.stores[0].targetRevenue,null);assert.equal(mine.stores[0].budgetCny,null);
 assert.ok(!JSON.stringify(mine).includes('历史任务'));
 const [review]=build({issues:[{...days[0],pendingQty:8}]}).stores;
 assert.equal(review.reviewDays,1);assert.equal(review.achievement,null);assert.equal(review.quantityGap,null);
 const restricted=build({shops:[{...shop,user_id:'a'}]}).stores[0];
 assert.equal(restricted.readOnly,true);assert.equal(restricted.targetRowKey,null);
 const stale=build({targets:[{...goal,...scope,channel:'Shopee'}]}).stores[0];
 assert.equal(stale.readOnly,true);assert.equal(stale.targetRowKey,null);assert.equal(stale.targetRevenue,null);
 assert.match(stale.issue,/站点或平台/);
});

test('在营未分配保留待处理店铺，确认的零销量和零目标与未填报区分',()=>{
 const unowned={shops:[{...shop,user_id:null}],versions:[],sales:[],targets:[]};
 const [s]=build({...unowned,days:[]}).stores;
 assert.equal(s.ownerId,null);assert.equal(s.targetRowKey,null);assert.match(s.issue,/分配店铺负责人/);
 assert.deepEqual([s.expectedDays,s.completeDays,s.revenueCny,s.qty,s.targetRevenue,s.targetQty,s.budgetCny],[2,0,null,null,null,null,null]);
 const [zero]=build(unowned).stores;
 assert.deepEqual([zero.expectedDays,zero.completeDays,zero.revenueCny,zero.qty],[2,2,0,0]);
 assert.equal(build({...unowned,actor:owners[0]}).stores.length,0);
 const withheld=build({...unowned,actor:{role:'运营主管'},sales:[{...sales[0],originalOwner:null}],days:[days[0]]});
 assert.equal(withheld.stores[0].revenueCny,null);assert.equal(withheld.stores[0].completeDays,0);
 const [qtyOnly]=build({targets:[{...goal,revenue_cny:0,budget_cny:0}]}).stores;
 assert.deepEqual([qtyOnly.assigned,qtyOnly.targetRevenue,qtyOnly.achievement,qtyOnly.quantityAchievement,qtyOnly.budgetCny],[1,0,null,.5,0]);
});

test('目标和成本核算按千易 ID 对齐，同名店铺独立，团队目标不叠加，运营不可见其他店铺',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());
 const {admin,malaysia}=f.users;
 for(const id of ['0017','17'])f.sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)')
  .run(id,shop.name,scope.site,scope.channel,'MYR',1,'NORMAL',days[0].date);
 f.sqlite.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)').run('0017',malaysia.id,'TEST',admin.id,days[0].date);
 const target={...scope,month,ownerId:malaysia.id,reason:'核对店铺目标',version:0,quantity:10,budgetCny:20};
 await saveSalesTarget(f.db,admin,{...target,revenueCny:800},now);
 await saveSalesTarget(f.db,admin,{...target,revenueCny:120,shopId:'0017'},now);
 const report=await readSalesTargets(f.db,admin,month,{fx,now});
 const finance=await readOperatingFinance(f.db,admin,{month,to:days[1].date,targets:'shop'});
 assert.deepEqual(report.stores.map(s=>s.shopId).sort(),finance.rows.map(s=>s.id).sort());
 assert.equal(report.stores.length,2);assert.equal(report.stores.find(s=>s.id==='17').targetRevenue,null);
 const linked=finance.rows.find(s=>s.id==='0017').monthlyTarget;
 assert.deepEqual(linked,{revenueMinor:12000,quantity:10,budgetMinor:2000});
 assert.equal(finance.rows.find(s=>s.id==='17').monthlyTarget,null);
 assert.equal(report.shopSummary.targetRevenue,120);assert.equal(report.total.targetRevenue,800);
 const personal=await readSalesTargets(f.db,malaysia,month,{fx,now});
 assert.deepEqual(personal.stores.map(s=>s.id),['0017']);
});
