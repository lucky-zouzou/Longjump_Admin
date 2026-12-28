import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
import { indonesiaDate, mutateWholesale, readWholesale } from '../lib/wholesale.mjs';

const items=(f,id)=>f.sqlite.prepare('SELECT * FROM wholesale_order_items WHERE order_id=? ORDER BY sku').all(id);
const workflow=(f,id)=>f.sqlite.prepare('SELECT * FROM wholesale_workflows WHERE order_id=?').get(id);
const revision=(f,id,quantities)=>({
  action:'orderRevise',operationId:crypto.randomUUID(),orderId:id,version:f.orderRow(id).version,
  reason:'缺货，按可售数量调整，待客户确认',
  items:items(f,id).map(i=>({itemId:i.id,qty:quantities[i.sku]??i.qty}))
});
const approve=(f,id,extra={})=>f.change(f.users.supply,id,'orderApprove',{
  logisticsUserId:f.users.supply2.id,stockBasisConfirmed:true,reason:'已核对客户账期和可售库存',
  reservationExpiresAt:new Date(Date.now()+86400000).toISOString(),...extra
});
async function setup(t,options={}){
  const f=fixture({workflowVersion:2,...options});
  t.after(()=>f.sqlite.close());
  const customer=await f.call(f.users.sales,'customerCreate',{name:'测试客户名称',contact:'TEST',phone:'08123456',city:'Jakarta',address:'TEST Warehouse'});
  const create=async(lines,extra={})=>(await f.call(f.users.sales,'orderCreate',{
    customerId:customer.id,businessDate:indonesiaDate(),businessCode:'TEST-001',saleType:'cash',
    settlementMode:'credit',contractReference:'TEST 账期合同',dueDate:'2099-01-01',invoiceRequired:true,
    note:'TEST 保留原单备注',items:lines??[{sku:'BAG-A',qty:12,unitPrice:100000}],...extra
  })).id;
  return {...f,create,customer};
}

test('供应链可按现货减量及移除零库存行，原单留痕，新单重新审核、确认和放货',async t=>{
  const f=await setup(t);
  const id=await f.create([{sku:'BAG-A',qty:12,unitPrice:100000},{sku:'BAG-B',qty:10,unitPrice:99500,productColor:'White',productSize:'L'}]);
  f.stock('BAG-A',0,0);f.stock('BAG-B',2,1);
  const before=f.orderRow(id),lines=items(f,id);
  const p=revision(f,id,{'BAG-A':0,'BAG-B':'3'});
  const next=await mutateWholesale(f.db,f.users.supply,p);
  const replay=await mutateWholesale(f.db,f.users.supply,p);
  assert.equal(replay.replayed,true);assert.equal(replay.id,next.id);
  assert.equal(f.orderRow(id).status,'cancelled');assert.deepEqual(items(f,id),lines);
  assert.equal(workflow(f,id).replacement_order_id,next.id);
  const after=f.orderRow(next.id),w=workflow(f,next.id);
  assert.equal(after.workflow_version,2);assert.equal(after.status,'pending');
  assert.equal(after.total_qty,3);assert.equal(after.total_amount,298500);
  for(const key of ['creator_id','sales_user_id','customer_id','customer_json','invoice_required','payment_terms','due_date','sale_type','business_date','business_code','note','pricing_policy_version'])
    assert.equal(after[key],before[key],key);
  assert.equal(w.original_order_id,id);assert.equal(w.contract_reference,'TEST 账期合同');
  assert.equal(w.settlement_mode,'credit');assert.equal(w.customer_confirmed_at,null);assert.equal(w.reservation_expires_at,null);
  const [item]=items(f,next.id);assert.equal(item.product_color,'White');assert.equal(item.product_size,'L');assert.equal(item.unit_price,99500);
  const log=f.sqlite.prepare("SELECT * FROM audit_logs WHERE entity_id=? AND action='wholesale.order.revised'").get(id);
  assert.equal(log.actor_id,f.users.supply.id);
  assert.deepEqual(JSON.parse(log.detail_json).changes.map(i=>i.afterQty),[0,3]);
  for(const actor of [f.users.sales,f.users.supply]){
    const data=await readWholesale(f.db,actor,indonesiaDate().slice(0,7));
    const revisions=data.orders.find(o=>o.id===next.id).revisions;
    assert.equal(revisions.length,1);assert.equal(revisions[0].originalOrderId,id);
    assert.equal(revisions[0].actorName,f.users.supply.name);assert.equal(revisions[0].reason,p.reason);
  }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_allocations').get().n,0);
  await assert.rejects(f.change(f.users.sales,next.id,'orderCustomerConfirm',{proofRef:'TEST 客户确认'}),/审核后/);
  await approve(f,next.id);
  assert.equal(f.sqlite.prepare('SELECT SUM(qty) n FROM wholesale_allocations').get().n,3);
  await assert.rejects(f.change(f.users.supply,next.id,'orderRelease'),/客户接受/);
  await f.change(f.users.sales,next.id,'orderCustomerConfirm',{proofRef:'TEST 确认只需三件'});
  await f.change(f.users.supply,next.id,'orderRelease');
  const held=JSON.parse(f.sqlite.prepare('SELECT items_json FROM wholesale_release_instructions WHERE order_id=?').get(next.id).items_json);
  assert.deepEqual(held.map(i=>[i.sku,i.qty,i.amount]),[['BAG-B',3,298500]]);
});

test('改量仅允许非申请人的审核岗，禁止修改分销单、已审批单或有预留的订单',async t=>{
  const f=await setup(t),id=await f.create(),p=revision(f,id,{'BAG-A':4});
  for(const actor of [f.users.sales,f.users.finance,f.users.indonesia])
    await assert.rejects(mutateWholesale(f.db,actor,p),e=>e.status===403);
  f.sqlite.prepare('UPDATE wholesale_orders SET creator_id=? WHERE id=?').run(f.users.admin.id,id);
  await assert.rejects(mutateWholesale(f.db,f.users.admin,p),/自己的订单/);
  f.sqlite.prepare('INSERT INTO distributor_orders(order_id,customer_id,request_id,fingerprint) VALUES (?,?,?,?)').run(id,f.customer.id,'TEST','test');
  await assert.rejects(mutateWholesale(f.db,f.users.supply,p),/退回销售/);
  const held=await f.create();
  f.sqlite.prepare("INSERT INTO wholesale_allocations(id,order_item_id,channel,qty) VALUES ('resv',?,'TikTok',1)").run(items(f,held)[0].id);
  await assert.rejects(mutateWholesale(f.db,f.users.supply,revision(f,held,{'BAG-A':4})),/库存预留/);
  const approved=await f.create();await approve(f,approved);
  await assert.rejects(mutateWholesale(f.db,f.users.supply,revision(f,approved,{'BAG-A':4})),/未审批/);
});

test('不可增量、改价、替换或清空商品，异常数字不得被转换为移除指令',async t=>{
  const f=await setup(t),id=await f.create([{sku:'BAG-A',qty:12,unitPrice:100000},{sku:'BAG-B',qty:1,unitPrice:100000}]);
  const p=revision(f,id,{'BAG-A':5});
  for(const qty of [false,true,null,[],{},'','  ','1e0','1.0','-1',-1,1.5,13,12])
    await assert.rejects(mutateWholesale(f.db,f.users.supply,{...p,items:[{...p.items[0],qty},p.items[1]]}),e=>e.status===400);
  for(const lines of [[null,p.items[1]],[p.items[0]],[p.items[0],p.items[0]],p.items.map(i=>({...i,qty:0})),[{...p.items[0],unitPrice:1},p.items[1]],[{...p.items[0],sku:'BAG-B'},p.items[1]]])
    await assert.rejects(mutateWholesale(f.db,f.users.supply,{...p,items:lines}),e=>e.status===400);
  await assert.rejects(mutateWholesale(f.db,f.users.supply,{...p,reason:' '}),/原因/);
  assert.equal(f.orderRow(id).status,'pending');
});

test('可用量降至三件时拦截超量；并发占用、收款凭据到达均不可产生半张新单',async t=>{
  const f=await setup(t),id=await f.create();
  f.stock('BAG-A',2,1);
  const revise=qty=>mutateWholesale(f.db,f.users.admin,revision(f,id,{'BAG-A':qty}));
  await assert.rejects(revise(4),e=>e.status===409);
  const batch=f.db.batch;
  f.db.batch=statements=>{f.stock('BAG-A',1,1);return batch(statements);};
  await assert.rejects(revise(3),/订单或库存已变化/);
  f.db.batch=statements=>{
    f.sqlite.prepare("INSERT INTO wholesale_files(id,order_id,object_key,name,content_type,size,actor_id,created_at,purpose) VALUES ('test-proof',?,'test/proof','test.pdf','application/pdf',100,'finance-1','2026-08-01','finance')").run(id);
    return batch(statements);
  };
  await assert.rejects(revise(2),/订单或库存已变化/);
  assert.equal(f.orderRow(id).status,'pending');assert.equal(workflow(f,id).replacement_order_id,null);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_orders').get().n,1);
});

test('管理员调整后低价例外仍须审核，未核价商品继续等待财务报价',async t=>{
  for(const catalogPrices of [true,false]){
    const f=await setup(t,{catalogPrices}),id=await f.create([{sku:'BAG-A',qty:4,unitPrice:80000}]);
    const {id:next}=await mutateWholesale(f.db,f.users.admin,revision(f,id,{'BAG-A':2}));
    const snap=f.sqlite.prepare("SELECT * FROM wholesale_price_snapshots WHERE order_id=? AND phase='request'").get(next);
    assert.equal(snap.status,catalogPrices?'exception':'pending_pricing');
    await assert.rejects(approve(f,next),catalogPrices?/确认价格例外/:/没有有效报价/);
    assert.equal(f.orderRow(next).status,'pending');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_allocations').get().n,0);
  }
});

test('客户指定特批价只跟随同一组减量后的商品，过期特批价不再有效',async t=>{
  const f=await setup(t);
  const request=await f.call(f.users.sales,'priceRequestCreate',{customerId:f.customer.id,sku:'BAG-A',qty:5,unitPrice:80000,reason:'TEST 客户特价'});
  await f.call(f.users.admin,'priceRequestDecide',{requestId:request.id,version:1,decision:'approve',priceVersion:1,unitPrice:80000,validUntil:'2099-01-01',reason:'TEST 审核客户特价',priceExceptionConfirmed:true});
  const original=await f.create([{sku:'BAG-A',qty:5,unitPrice:80000,priceRequestId:request.id}]);
  const {id:first}=await mutateWholesale(f.db,f.users.supply,revision(f,original,{'BAG-A':4}));
  const snap=f.sqlite.prepare("SELECT status FROM wholesale_price_snapshots WHERE order_id=? AND phase='request'");
  assert.equal(snap.get(first).status,'special_approved');
  assert.equal(f.sqlite.prepare('SELECT used_order_id FROM wholesale_price_requests WHERE id=?').get(request.id).used_order_id,first);
  f.sqlite.prepare("UPDATE wholesale_price_requests SET valid_until='2000-01-01' WHERE id=?").run(request.id);
  const {id:second}=await mutateWholesale(f.db,f.users.supply,revision(f,first,{'BAG-A':2}));
  assert.equal(snap.get(second).status,'exception');
  await assert.rejects(approve(f,second),/确认价格例外/);
});
