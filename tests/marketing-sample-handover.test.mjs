import test from 'node:test';
import assert from 'node:assert/strict';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {marketingSampleTasks,readMarketingSamples} from '../lib/marketing-samples.mjs';
import {svc} from './system-fixture.mjs';

async function setup(t){
 const f=marketingSamplesFixture();
 t.after(()=>f.sqlite.close());
 const {id}=await f.create();
 await f.approve(id);
 svc.setDb(f.db);
 svc.setActor(f.users.admin);
 const update=(user,patch={})=>svc.POST(new Request('http://localhost/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'assignUser',userId:user.id,role:user.role,active:false,...patch})}));
 const tasks=async actor=>(await marketingSampleTasks(f.db,actor)).filter(t=>t.entity===id).map(t=>t.kind);
 const order=async actor=>(await readMarketingSamples(f.db,actor)).orders.find(o=>o.id===id);
 return {...f,id,update,tasks,order};
}

test('停用、调岗前先交接待派仓寄样，原单留痕、锁库不变，新物流继续派仓',async t=>{
 const f=await setup(t),{id}=f,{admin,supply,supply2}=f.users;
 assert.deepEqual(await f.tasks(supply),['assign']);
 for(const patch of [{},{active:true,role:'财务'}]){
  const r=await f.update(supply,patch);
  assert.equal(r.status,409);
  assert.ok((await r.json()).error.includes(f.row(id).order_no));
 }
 const p={logisticsUserId:supply2.id,reason:'本周交接',operationId:crypto.randomUUID(),orderId:id,version:f.row(id).version};
 await assert.rejects(f.call(supply,'handover',p),/管理员/);
 await assert.rejects(f.call(admin,'handover',{...p,reason:''}),/交接原因/);
 await assert.rejects(f.call(admin,'handover',{...p,logisticsUserId:admin.id}),/供应链/);
 await f.call(admin,'handover',p);
 assert.equal((await f.call(admin,'handover',p)).replayed,true);
 const changes=(await f.order(admin)).events.filter(e=>e.action==='handover');
 assert.equal(changes.length,1);
 assert.equal(changes[0].detail.changes[0].from,supply.id);
 assert.equal(changes[0].detail.changes[0].to,supply2.id);
 assert.equal(changes[0].detail.reason,p.reason);
 assert.equal(changes[0].actor_id,admin.id);
 assert.equal((await f.update(supply)).status,200);
 assert.deepEqual(await f.tasks(supply2),['assign']);
 assert.equal(f.stock().reserved_qty,4);
 await f.change(supply2,id,'assign',{warehouseId:f.warehouseId,warehouseUserId:supply2.id,reason:'继续发货'});
 await f.ship(id);
 assert.equal(f.stock().reserved_qty,0);
 assert.equal(f.stock().qty,6);
 assert.equal((await f.update(supply2)).status,200);
});

test('历史失联物流进入管理员待办，部分出库改派只交接余量，保留原批和费用',async t=>{
 const f=await setup(t),{id}=f,{admin,supply,supply2}=f.users;
 await f.assign(id);await f.ship(id,2);await f.cost(id);
 const original=f.shipment(id);
 assert.equal((await f.update(supply2)).status,409);
 f.sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(supply.id);
 assert.deepEqual(await f.tasks(admin),['handover']);
 assert.deepEqual((await f.order(admin)).workKinds,['handover']);
 await f.change(admin,id,'handover',{reason:'历史失联补交接',logisticsUserId:supply2.id,warehouseUserId:supply2.id});
 assert.deepEqual(await f.tasks(admin),[]);
 assert.deepEqual(await f.tasks(supply2),['ship']);
 assert.equal(f.stock().reserved_qty,2);
 assert.deepEqual(f.shipment(id),original);
 assert.equal((await f.order(admin)).shipments[0].costs.length,1);
 await f.ship(id,2,{trackingNo:'LALA-2'});
 assert.equal(f.stock().qty,6);
 await assert.rejects(f.change(admin,id,'handover',{reason:'发完不可改'}),/仍待/);
});

test('未发货改派仓库执行人后，原执行人可停用，新执行人接续出库',async t=>{
 const f=await setup(t),{id}=f,{admin,supply,supply2}=f.users;
 await f.assign(id);
 assert.equal((await f.update(supply2)).status,409);
 await f.change(admin,id,'handover',{reason:'交接仓库执行人',logisticsUserId:supply.id,warehouseUserId:supply.id});
 assert.deepEqual(await f.tasks(supply),['ship']);
 assert.deepEqual(await f.tasks(supply2),[]);
 assert.equal((await f.update(supply2)).status,200);
 const order=await f.order(admin);
 const [{role,from,to}]=order.events.find(e=>e.action==='handover').detail.changes;
 assert.deepEqual({role,from,to},{role:'warehouse',from:supply2.id,to:supply.id});
 await f.change(supply,id,'ship',{shippedAt:new Date().toISOString(),carrier:'Lalamove',trackingNo:'LALA-3',items:[{itemId:order.items[0].id,qty:4}],photos:[{name:'package.png',base64:Buffer.from('\x89PNG\r\n\x1a\nTEST','binary').toString('base64')}]});
 assert.equal(f.stock().qty,6);
 assert.equal(f.stock().reserved_qty,0);
});
