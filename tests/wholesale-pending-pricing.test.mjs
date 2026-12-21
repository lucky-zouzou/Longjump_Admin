import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {indonesiaDate,mutateWholesale,readWholesale,wholesaleTasks} from '../lib/wholesale.mjs';
import {wholesalePricingQueue} from '../lib/wholesale-catalog.mjs';

const day=indonesiaDate(),month=day.slice(0,7);
const line=(sku,unitPrice=100000,qty=1)=>({sku,unitPrice,qty});
const approve=(f,id,patch={})=>f.change(f.users.supply,id,'orderApprove',{
  logisticsUserId:f.users.supply.id,reservationExpiresAt:new Date(Date.now()+86400000).toISOString(),
  stockBasisConfirmed:true,reason:'核对库存和价格',...patch
});
const publish=(f,sku,priceVersion=0)=>f.call(f.users.finance,'pricePublish',{
  sku,priceVersion,purchaseCost:'80000',freightCost:'0',taxCost:'0',inboundCost:'0',
  standardMarkup:'25',minimumMarkup:'20',rounding:'100',standardPrice:100000,minimumPrice:96000,
  costReference:'TEST-COST',costConfirmed:true,longTerm:true,reason:'已核对到仓成本'
});
const read=(f,actor=f.users.supply)=>readWholesale(f.db,actor,month);
const queue=async f=>(await wholesalePricingQueue(f.db)).filter(r=>r.needsPricing).map(r=>r.sku);
const totalHeld=f=>f.sqlite.prepare("SELECT SUM(reserved_qty) n FROM inventory_balances WHERE site='印尼'").get().n;
const fresh=(t,catalogPrices=false)=>{
  const f=fixture({workflowVersion:2,catalogPrices});t.after(()=>f.sqlite.close());return f;
};
async function mixed(t){
  const f=fresh(t);
  await publish(f,'BAG-A');
  const id=await f.create({saleType:'cash',terms:'prepaid',businessDate:day,items:[line('BAG-A'),line('BAG-B',98000,2)]});
  return {f,id};
}

test('29 款整单提交 → 28 款库存预审 → 原单补价 → 复核、收款、派仓、发货仅一次',async t=>{
  const f=fresh(t,true),{sales,finance,supply,supply2,sales2}=f.users;
  const missing='CQS-51-COFFEE-M',items=[line('BAG-A'),line('BAG-B')];
  for(let n=0;n<27;n++){
    const sku=n===26?missing:'TEST-'+n;
    f.sqlite.prepare('INSERT INTO sku_settings(sku,name,updated_at) VALUES(?,?,?)').run(sku,sku,day);
    f.stock(sku,4,6);
    if(sku!==missing)await publish(f,sku);
    items.push(line(sku,sku===missing?98000:100000));
  }
  const id=await f.create({saleType:'cash',terms:'prepaid',businessDate:day,items});
  const no=f.orderRow(id).order_no;
  const before=await read(f,sales),o=before.orders[0];
  assert.equal(o.items.length,29);assert.equal(o.total_amount,2898000);
  assert.deepEqual(o.pendingPriceSkus,[missing]);assert.equal(o.outstanding,0);
  assert.equal(before.dashboard.currentOutstanding,0);assert.equal(before.dashboard.netAmount,0);
  assert.equal((await read(f,sales2)).orders.length,0);
  assert.deepEqual(await queue(f),[missing]);
  assert.ok((await wholesaleTasks(f.db,finance)).some(x=>x.entity==='@pricing'));
  assert.ok((await wholesaleTasks(f.db,supply)).some(x=>x.entity===id&&x.title.includes('预审')));
  const action={action:'orderStockReview',orderId:id,version:o.version,operationId:crypto.randomUUID(),lines:[{sku:missing,status:'available'}]};
  await assert.rejects(mutateWholesale(f.db,sales,action),e=>e.status===403);
  await assert.rejects(mutateWholesale(f.db,finance,action),e=>e.status===403);
  await mutateWholesale(f.db,supply,action);
  assert.equal((await mutateWholesale(f.db,supply,action)).replayed,true);
  const reviewed=(await read(f)).orders[0].stockReview;
  assert.equal(f.orderRow(id).version,o.version);
  assert.equal(reviewed.reviewerName,supply.name);assert.equal(reviewed.lines.length,28);
  assert.ok(reviewed.lines.every(l=>l.sku!==missing&&l.status==='available'));
  assert.ok(!(await wholesaleTasks(f.db,supply)).some(x=>x.entity===id));
  const confirm=()=>f.change(sales,id,'orderCustomerConfirm',{proofRef:'TEST 客户确认合同与数量'});
  const receipt=()=>f.change(finance,id,'financeAdd',{kind:'receipt',amount:2898000,reference:'TEST-PAY',businessDate:day,note:'测试确认收款'});
  const assign=()=>f.change(supply,id,'orderAssignWarehouse',{warehouseUserId:supply2.id,warehouse:'TEST Jakarta',reason:'TEST 指定仓库'});
  const ship=()=>f.change(supply2,id,'orderShip',{items:o.items.map(i=>({itemId:i.id,qty:i.qty})),businessDate:day,warehouse:'TEST Jakarta',carrier:'TEST',trackingNo:'TEST-29',handoverConfirmed:true});
  await assert.rejects(approve(f,id,{priceExceptionConfirmed:true}),/没有有效报价/);
  for(const run of [confirm,receipt,assign,ship,()=>f.change(finance,id,'orderRelease')])await assert.rejects(run);
  assert.equal(totalHeld(f),0);assert.equal(f.orderRow(id).status,'pending');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_release_instructions').get().n,0);
  await publish(f,missing);
  const freshOrder=(await read(f)).orders[0];
  assert.deepEqual(await queue(f),[]);
  assert.equal(freshOrder.order_no,no);assert.equal(freshOrder.id,id);
  assert.equal(freshOrder.stockReview.lines.length,28);assert.deepEqual(freshOrder.pendingPriceSkus,[]);
  assert.deepEqual(freshOrder.priceResolvedSkus,[missing]);assert.equal(freshOrder.outstanding,0);
  assert.ok((await wholesaleTasks(f.db,supply)).some(x=>x.entity===id&&x.title.includes('审核')));
  assert.ok(!(await wholesaleTasks(f.db,finance)).some(x=>x.entity==='@pricing'));
  assert.equal(freshOrder.items.find(i=>i.sku===missing).unit_price,98000);
  assert.equal(freshOrder.pricingReview.find(i=>i.sku===missing).standardPrice,100000);
  await assert.rejects(approve(f,id),/报价版本/);
  const priceVersions=Object.fromEntries(freshOrder.pricingReview.map(r=>[r.sku,r.version]));
  await approve(f,id,{priceVersions});
  assert.equal(totalHeld(f),29);assert.equal(f.orderRow(id).total_amount,2898000);
  const history=f.sqlite.prepare('SELECT status,unit_price,price_version FROM wholesale_price_snapshots WHERE order_id=? AND sku=? ORDER BY phase DESC').all(id,missing);
  assert.deepEqual(history.map(r=>[r.status,r.unit_price,r.price_version]),[['pending_pricing',98000,0],['within_range',98000,1]]);
  await confirm();await assert.rejects(assign(),/净到账/);await receipt();await assign();
  f.sqlite.prepare("INSERT INTO wholesale_files(id,order_id,object_key,name,content_type,size,actor_id,created_at,purpose) VALUES ('photo',?,'test/photo','photo.png','image/png',100,?,?,'shipment')").run(id,supply2.id,new Date().toISOString());
  await f.change(supply2,id,'orderPack',{proofIds:['photo']});await ship();await assert.rejects(ship());
  assert.equal(totalHeld(f),0);assert.equal(f.orderRow(id).status,'completed');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_orders').get().n,1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_shipments').get().n,1);
  assert.equal((await read(f,finance)).dashboard.netAmount,2898000);
});

test('预审期间财务补价时不记录过期结论，停用报价也会重回核价队列',async t=>{
  const {f,id}=await mixed(t);
  const batch=f.db.batch;
  f.db.batch=async statements=>{
    f.db.batch=batch;
    await publish(f,'BAG-B');
    return batch(statements);
  };
  await assert.rejects(f.change(f.users.supply,id,'orderStockReview'),e=>e.status===409);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='orderStockReview'").get().n,0);
  assert.deepEqual((await read(f)).orders[0].priceResolvedSkus,['BAG-B']);
  await f.call(f.users.finance,'priceWithdraw',{sku:'BAG-A',priceVersion:1,reason:'暂停并重新核对'});
  assert.deepEqual(await queue(f),['BAG-A']);
  await assert.rejects(approve(f,id,{priceExceptionConfirmed:true}),/没有有效报价/);
  assert.equal(totalHeld(f),0);
});

test('缺失库存不当零，不足不锁库，补价后按最新库存复核',async t=>{
  const {f,id}=await mixed(t);
  f.sqlite.exec("DELETE FROM inventory_balances WHERE site='印尼' AND channel='Shopee' AND sku='BAG-A'");
  await f.change(f.users.supply,id,'orderStockReview');
  const review=async()=> (await read(f)).orders[0].stockReview.lines[0];
  assert.deepEqual(await review(),{sku:'BAG-A',qty:1,available:null,status:'unknown'});
  f.stock('BAG-A',0,0);
  await f.change(f.users.supply,id,'orderStockReview');
  assert.equal((await review()).status,'short');
  f.stock('BAG-A',2,3);
  await f.change(f.users.supply,id,'orderStockReview');
  assert.equal((await review()).available,5);
  f.stock('BAG-A',0,0);
  await publish(f,'BAG-B');
  await assert.rejects(f.change(f.users.supply,id,'orderStockReview'),/财务核价期间/);
  await assert.rejects(approve(f,id,{priceVersions:{'BAG-B':1}}),/库存不足/);
  assert.equal(totalHeld(f),0);assert.equal(f.orderRow(id).status,'pending');
});

test('缺价订单按 SKU 汇总，取消或退回不留下幽灵待办，成交价低于新底价仍需复核',async t=>{
  const f=fresh(t);
  const create=()=>f.create({saleType:'cash',terms:'prepaid',businessDate:day,items:[line('BAG-B',88888)]});
  const a=await create(),b=await create();
  assert.deepEqual(await queue(f),['BAG-B']);
  await assert.rejects(f.change(f.users.supply,a,'orderStockReview'),/尚无可预审/);
  await f.change(f.users.sales,a,'orderCancel',{reason:'客户取消订单'});
  assert.deepEqual(await queue(f),['BAG-B']);
  await f.change(f.users.supply,b,'orderReject',{reason:'客户信息不全'});
  assert.deepEqual(await queue(f),[]);
  const c=await create();await publish(f,'BAG-B');
  await assert.rejects(approve(f,c,{priceVersions:{'BAG-B':1}}),/价格例外/);
  await approve(f,c,{priceVersions:{'BAG-B':1},priceExceptionConfirmed:true});
  assert.equal(f.orderRow(c).total_amount,88888);
});

test('已批准且匹配本单的客户特批在供应链端有效，无需公开其他特批资料',async t=>{
  const f=fresh(t),{sales,admin,supply}=f.users;
  const {id:customerId}=await f.call(sales,'customerCreate',{name:'TEST',contact:'TEST',phone:'08123',address:'TEST',city:'Jakarta'});
  const req=await f.call(sales,'priceRequestCreate',{customerId,sku:'BAG-B',qty:1,unitPrice:80000,reason:'TEST 客户协商'});
  await f.call(admin,'priceRequestDecide',{requestId:req.id,priceVersion:0,version:1,decision:'approve',unitPrice:80000,validUntil:'2099-01-01',reason:'TEST 已核实',priceExceptionConfirmed:true});
  const {id}=await f.call(sales,'orderCreate',{customerId,saleType:'cash',businessDate:day,items:[{...line('BAG-B',80000),priceRequestId:req.id}]});
  const snapshot=await read(f);
  assert.deepEqual(snapshot.catalog.requests,[]);
  assert.equal(snapshot.orders[0].pricingReview[0].specialApproved,true);
  assert.deepEqual(snapshot.orders[0].pendingPriceSkus,[]);assert.deepEqual(await queue(f),[]);
  await approve(f,id);
});
