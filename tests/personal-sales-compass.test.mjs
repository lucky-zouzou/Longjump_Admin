import test from 'node:test';
import assert from 'node:assert/strict';
import {targetGap,offlineSalesCompass} from '../lib/personal-sales-compass.mjs';
import {personalWorkplaceEntries,workplaceSection} from '../lib/role-workplace.mjs';
import {navigationForActor} from '../lib/permissions.mjs';
import {readWholesale} from '../lib/wholesale.mjs';
import {fixture} from './fixtures.mjs';

test('运营与线下销售使用已授权的不同数据入口，不开放公司财务看板',()=>{
 for(const role of ['运营','运营主管','销售']){
  const actor={role,site:'印尼',channel:'TikTok'},entry=personalWorkplaceEntries(actor).find(r=>r.label==='我的数据罗盘');
  assert.ok(entry);assert.ok(navigationForActor(actor).includes(entry.page));
  assert.equal(workplaceSection(actor,entry.page,entry.view),entry.view);
  assert.equal(entry.page,role==='销售'?'wholesale':'sales-targets');
  assert.ok(!navigationForActor(actor).includes('finance-sales'));
 }
 assert.equal(personalWorkplaceEntries({role:'财务'}).some(r=>r.label==='我的数据罗盘'),false);
});

test('目标差额保留未知、明确零、超额与结束月份，不把待补数据当零',()=>{
 const row={target:{revenue_cny:1000},revenueCny:400,revenueComplete:true,window:{monthDays:30,expectedDays:10}};
 assert.equal(targetGap(row).gap,600);assert.equal(targetGap(row).dailyNeeded,30);
 assert.equal(targetGap({...row,revenueCny:null}).gap,null);
 assert.equal(targetGap({...row,revenueCny:0}).gap,1000);
 assert.equal(targetGap({...row,target:null}).hasTarget,false);
 assert.equal(targetGap({...row,target:{revenue_cny:0}}).gap,null);
 assert.equal(targetGap({...row,revenueComplete:false}).partial,true);
 assert.equal(targetGap({...row,revenueCny:1200}).exceeded,200);
 assert.equal(targetGap({...row,revenueCny:1200}).dailyNeeded,0);
 assert.equal(targetGap({...row,window:{monthDays:30,expectedDays:30}}).dailyNeeded,null);
});

test('多店铺差额只比较有目标的业绩，按当月日历剩余天数计算，复核期间暂停',()=>{
 const row={revenueCny:1400,targetRevenue:1000,targetActual:400,achievement:0.4,
  revenueComplete:true,expectedDays:20,window:{monthDays:30,to:'2026-11-10',expectedDays:4}};
 const result=targetGap(row);
 assert.equal(result.actual,400);
 assert.equal(result.gap,600);
 assert.equal(result.dailyNeeded,30);
 assert.equal(targetGap({...row,achievement:null}).dailyNeeded,null);
 assert.equal(targetGap({...row,targetActual:null}).gap,null);
 assert.equal(targetGap({...row,targetRevenue:0}).hasTarget,false);
 assert.equal(targetGap({target:{revenue_cny:1000},revenueCny:400,reviews:[{}]}).gap,null);
});

const order=(id,extra={})=>({id,order_no:id,business_date:'2026-01-01',sale_type:'cash',customer:{name:id},items:[],shipments:[],returns:[],entries:[],consignmentSales:[],...extra});
const shipment=(date,amount)=>({business_date:date,items:[{qty:10,amount}]});
test('线下寄卖发货不计收入，已售与退回分列；预收不抵消另一订单待收',()=>{
 const orders=[order('cash',{due_date:'2026-11-10',shipments:[shipment('2026-11-01',1000)],entries:[{business_date:'2026-11-02',kind:'receipt',amount:200}]}),
 order('advance',{entries:[{business_date:'2026-11-02',kind:'receipt',amount:900}]}),
 order('consign',{sale_type:'consignment',shipments:[shipment('2026-11-01',6000)],consignmentSales:[{business_date:'2026-11-03',amount:600,qty:2}],returns:[{business_date:'2026-11-04',qty:2,amount:600,consignment_sold_qty:1}]}),
 order('cancelled',{status:'cancelled',total_amount:99999})];
 const m=offlineSalesCompass(orders,'2026-11','2026-11-20');
 assert.equal(m.totals.netSales,1300);assert.equal(m.totals.netReceipts,1100);
 assert.equal(m.totals.closingReceivable,1100);assert.equal(m.totals.closingAdvance,900);
 assert.equal(m.overdue,800);assert.equal(m.receivables[0].id,'cash');
 assert.equal(m.days.find(r=>r.date==='2026-11-04').value,-300);
 assert.equal(m.days.find(r=>r.date==='2026-11-05').value,0);
 assert.equal(m.days.reduce((s,r)=>s+r.value,0),m.totals.netSales);
});
test('当前月按相同日期范围比较；历史月按整月比较，截止日后的款项不回写历史',()=>{
 const orders=[order('one',{shipments:[shipment('2026-01-31',100),shipment('2026-02-01',200)],entries:[{business_date:'2026-03-01',kind:'receipt',amount:300}]})];
 const active=offlineSalesCompass(orders,'2026-02','2026-02-10');
 assert.equal(active.previous.to,'2026-01-10');assert.equal(active.previous.netSales,0);assert.equal(active.change,null);
 const closed=offlineSalesCompass(orders,'2026-02','2026-03-10');
 assert.equal(closed.previous.to,'2026-01-31');assert.equal(closed.delta,100);
 assert.equal(closed.totals.closingReceivable,300);assert.equal(closed.days.length,28);
});
test('销售罗盘沿用后端负责人范围；交接前的原销售不再获得对方客户财务明细',async()=>{
 const f=fixture();try{
  const mine=await f.create({who:f.users.sales}),other=await f.create({who:f.users.sales2});
  await f.approve(mine);await f.ship(mine,5,'2026-11-01');
  await f.approve(other);await f.ship(other,5,'2026-11-02');
  let snapshot=await readWholesale(f.db,f.users.sales,'2026-11');
  assert.deepEqual(snapshot.orders.map(o=>o.id),[mine]);assert.deepEqual(snapshot.bankReceipts,[]);
  assert.equal(offlineSalesCompass(snapshot.orders,'2026-11','2026-12-02').totals.netSales,500000);
  f.sqlite.prepare('UPDATE wholesale_orders SET service_user_id=? WHERE id=?').run(f.users.sales2.id,mine);
  snapshot=await readWholesale(f.db,f.users.sales,'2026-11');assert.equal(snapshot.orders.length,0);
  const transferred=await readWholesale(f.db,f.users.sales2,'2026-11');
  assert.equal(transferred.orders.length,2);assert.equal(transferred.orders.find(o=>o.id===mine).sales_user_id,f.users.sales.id);
 }finally{f.sqlite.close();}
});
