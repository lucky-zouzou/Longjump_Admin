import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {indonesiaDate,mutateWholesale,readWholesale} from '../lib/wholesale.mjs';
import {translateWholesale} from '../lib/wholesale-i18n.mjs';

async function setup(t){
  const f=fixture({workflowVersion:2}),{sqlite,users,call,db}=f;
  t.after(()=>sqlite.close());
  const customer=await call(users.sales,'customerCreate',{name:'TEST-Stock',contact:'TEST',phone:'0811234567',city:'Jakarta',address:'TEST only'});
  const request=(qty,extra={})=>({action:'orderCreate',operationId:crypto.randomUUID(),customerId:customer.id,
    businessDate:indonesiaDate(),saleType:'cash',settlementMode:'prepaid',
    items:[{sku:'BAG-B',qty:1,unitPrice:100000},{sku:'BAG-A',qty,unitPrice:100000}],...extra});
  const send=p=>mutateWholesale(db,users.sales,p);
  const view=async()=> (await readWholesale(db,users.sales,indonesiaDate().slice(0,7))).catalog.products.find(p=>p.sku==='BAG-A');
  const count=table=>sqlite.prepare('SELECT count(*) n FROM '+table).get().n;
  return {...f,request,send,view,count};
}
test('申请阶段拦截零库存及超量，不留下半单、价格快照或错误预留',async t=>{
  const f=await setup(t);
  for(const [tk,sh,limit] of [[0,0,0],[1,2,3]]){
    f.stock('BAG-A',tk,sh);
    assert.equal((await f.view()).available,limit);
    await assert.rejects(f.send(f.request(12,{available:12,transferConfirmed:true})),e=>
      e.status===409&&e.message.includes('BAG-A 库存不足')&&e.message.includes('仓库可用'+limit+'件')&&
      !/[\u3400-\u9fff]/.test(translateWholesale('id',e.message)));
    for(const table of ['wholesale_orders','wholesale_order_items','wholesale_price_snapshots','wholesale_allocations','wholesale_workflows'])
      assert.equal(f.count(table),0,table);
  }
  const request=f.request(3),result=await f.send(request);
  assert.equal(f.orderRow(result.id).total_qty,4);
  assert.equal(f.orderRow(result.id).status,'pending');
  assert.equal(f.count('wholesale_allocations'),0);
  f.stock('BAG-A',0,0);
  assert.equal((await f.send(request)).replayed,true);
  assert.equal(f.count('wholesale_orders'),1);
});
test('提交时按已扣预留的量校验，写入前发生占用时原子拦截，不占用操作号',async t=>{
  const f=await setup(t),{sqlite,db}=f;
  f.stock('BAG-A',3,2);
  sqlite.exec("UPDATE inventory_balances SET reserved_qty=2 WHERE site='印尼' AND sku='BAG-A' AND channel='TikTok'");
  await assert.rejects(f.send(f.request(4)),/仓库可用3件/);
  const request=f.request(3),batch=db.batch;
  db.batch=async stmts=>{
    sqlite.exec("UPDATE inventory_balances SET reserved_qty=3 WHERE site='印尼' AND sku='BAG-A' AND channel='TikTok'");
    return batch(stmts);
  };
  await assert.rejects(f.send(request),/订单或库存已变化/);
  assert.equal(f.count('wholesale_orders'),0);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM wholesale_operations WHERE id=?').get(request.operationId).n,0);
  assert.equal((await f.view()).available,2);
});
test('退回重新申请同样受可用量约束，失败保留原单，减量后重提',async t=>{
  const f=await setup(t);
  const original=await f.send(f.request(10));
  await f.change(f.users.supply,original.id,'orderReject',{reason:'请调整缺货数量'});
  f.stock('BAG-A',2,1);
  const resubmit=qty=>f.change(f.users.sales,original.id,'orderResubmit',{reason:'调整到现货量',items:f.request(qty).items});
  await assert.rejects(resubmit(4),/库存不足/);
  assert.equal(f.orderRow(original.id).status,'rejected');
  assert.equal(f.count('wholesale_orders'),1);
  const result=await resubmit(3);
  assert.equal(f.orderRow(original.id).status,'cancelled');
  assert.equal(f.orderRow(result.id).total_amount,400000);
  assert.equal(f.count('wholesale_allocations'),0);
});
test('千易库存缺行、过期、批次不符、排除项均不沿用历史份额，已确认实物可用量是上限',async t=>{
  const f=await setup(t),{sqlite}=f;
  const time=new Date().toISOString();
  sqlite.exec("UPDATE qianyi_settings SET stock_source='qianyi' WHERE id=1");
  for(const sku of ['BAG-A','BAG-B']){
    sqlite.prepare("INSERT INTO qianyi_physical_stock VALUES('印尼',?,8,3,0,5,?,'now',?,'now','current')").run(sku,time,time);
    for(const channel of ['TikTok','Shopee'])sqlite.prepare("INSERT INTO qianyi_quota_state VALUES('印尼',?,?,10,0,'','now',?)").run(sku,channel,time);
  }
  assert.equal((await f.view()).available,3);
  await assert.rejects(f.send(f.request(4)),/仓库可用3件/);
  const {id}=await f.send(f.request(3));
  for(const change of [
    "UPDATE qianyi_physical_stock SET state='missing' WHERE sku='BAG-A'",
    "UPDATE qianyi_physical_stock SET last_seen_at='2001-01-01' WHERE sku='BAG-A'",
    "UPDATE qianyi_quota_state SET source_run='other' WHERE sku='BAG-A' AND channel='Shopee'",
    "UPDATE qianyi_settings SET excluded_skus_json='[\"BAG-A\"]' WHERE id=1"
  ]){
    sqlite.exec('SAVEPOINT sample;'+change);
    assert.equal((await f.view()).available,null);
    await assert.rejects(f.send(f.request(1)),e=>e.status===409&&/BAG-A.*待核实/.test(e.message)&&!/[\u3400-\u9fff]/.test(translateWholesale('id',e.message)));
    await assert.rejects(f.change(f.users.supply,id,'orderApprove',{logisticsUserId:f.users.supply.id,stockBasisConfirmed:true,
      reservationExpiresAt:new Date(Date.now()+86400000).toISOString()}),/BAG-A.*待核实/);
    assert.equal(f.count('wholesale_allocations'),0);
    sqlite.exec('ROLLBACK TO sample;RELEASE sample');
  }
});
