import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,historicalWholesaleOrder} from './fixtures.mjs';
import {indonesiaDate,mutateWholesale,readWholesale} from '../lib/wholesale.mjs';
import {expireWholesaleReservations} from '../lib/wholesale-workflow.mjs';
import {localOutbound} from '../server/qianyi-outbound.mjs';

const day=indonesiaDate(),month=day.slice(0,7);
const warehouse='TEST Jakarta 仓';
const location='TEST 雅加达交接点',custodian='TEST 保管人';
const tomorrow=()=>new Date(Date.now()+86_400_000).toISOString();
async function setup(t,{qty=4,modern=false}={}){
 const f=fixture({workflowVersion:2}),{sqlite,users,change,call,orderRow}=f;
 t.after(()=>sqlite.close());
 const one=(sql,...args)=>sqlite.prepare(sql).get(...args);
 const item=id=>one('SELECT * FROM wholesale_order_items WHERE order_id=?',id);
 const view=(actor=users.admin)=>readWholesale(f.db,actor,month);
 const order=async id=>(await view()).orders.find(o=>o.id===id);
 const balances=()=>sqlite.prepare("SELECT site,channel,sku,qty,reserved_qty,quarantine_qty FROM inventory_balances ORDER BY site,channel,sku").all();
 const sum=()=>one("SELECT SUM(qty) qty,SUM(reserved_qty) reserved FROM inventory_balances WHERE site='印尼' AND sku='BAG-A'");
 const moves=()=>sqlite.prepare('SELECT id,qty_delta,reference_id FROM inventory_movements ORDER BY rowid').all();
 const sale=async(n,{customerId,sku='BAG-A',price=100000}={})=>{
  const buyer=customerId||(await call(users.sales,'customerCreate',{name:'TEST '+crypto.randomUUID(),contact:'TEST',phone:crypto.randomUUID(),city:'Jakarta',address:'TEST ONLY'})).id;
  return (await call(users.sales,'orderCreate',{customerId:buyer,saleType:'cash',settlementMode:'prepaid',businessDate:day,items:[{sku,qty:n,unitPrice:price}]})).id;
 };
 const approval=(id,returnId,n,extra={})=>({
  supplyUserId:users.supply.id,logisticsUserId:users.supply.id,reservationExpiresAt:tomorrow(),reason:'TEST 审核来源、数量及单价',
  stockBasisConfirmed:!returnId||n<item(id).qty,
  ...(returnId?{transferSources:[{itemId:item(id).id,returnId,qty:n}],transferConfirmed:true}:{}),...extra,
 });
 const approve=(id,...args)=>change(users.supply,id,'orderApprove',approval(id,...args));
 const finance=(id,amount,kind='receipt')=>change(users.finance,id,'financeAdd',{kind,amount,reference:crypto.randomUUID(),businessDate:day,note:'TEST 核实实际银行往来'});
 const confirm=id=>change(users.sales,id,'orderCustomerConfirm',{proofRef:'TEST 客户确认数量、价格和条款'});
 const assign=id=>change(users.supply,id,'orderAssignWarehouse',{warehouseUserId:users.supply2.id,warehouse,reason:'TEST 确认交接执行人'});
 const release=async id=>{await confirm(id);await finance(id,orderRow(id).total_amount);await assign(id);};
 const pack=id=>{
  const photo=crypto.randomUUID();
  sqlite.prepare("INSERT INTO wholesale_files(id,order_id,object_key,name,content_type,size,actor_id,created_at,purpose) VALUES (?,?,?,?,?,?,?,?,'shipment')")
   .run(photo,id,'test/'+photo,'TEST.png','image/png',100,users.supply2.id,new Date().toISOString());
  return change(users.supply2,id,'orderPack',{proofIds:[photo]});
 };
 const dispatch=(id,n,transfer=true,extra={})=>({
  items:[{itemId:item(id).id,qty:n}],businessDate:day,carrier:'Lalamove',trackingNo:crypto.randomUUID(),handoverConfirmed:true,
  ...(transfer?{transfer:true}:{warehouse}),...extra,
 });
 const ship=(id,...args)=>change(users.supply2,id,'orderShip',dispatch(id,...args));
 const returns=(id,n,extra={})=>({itemId:item(id).id,qty:n,reason:'TEST 已验收可转售',proofRef:crypto.randomUUID(),businessDate:day,
  offsite:true,receivedConfirmed:false,checked:true,resellable:true,location,custodian,...extra});
 const back=async(id,n,extra={})=>{
  await change(users.admin,id,'orderReturn',returns(id,n,extra));
  return one('SELECT id FROM wholesale_returns WHERE order_id=? ORDER BY rowid DESC LIMIT 1',id).id;
 };
 const lot=async returnId=>(await view()).offsiteLots.find(l=>l.returnId===returnId);
 const a=await sale(qty);
 if(modern){
  await approve(a);await release(a);await pack(a);await ship(a,qty,false);
 }else{
  historicalWholesaleOrder(f,a);
  await f.approve(a);await finance(a,qty*100000);await f.ship(a,qty,day);
 }
 return {...f,a,one,item,view,order,balances,sum,moves,sale,approval,approve,finance,confirm,assign,release,pack,dispatch,ship,returns,back,lot};
}

test('已发 A 单仓外验收只记退货、保管地点和待退金额，幂等且不产生仓库或千易进出记录',async t=>{
 const f=await setup(t,{modern:true}),{a,users}=f;
 const balances=f.balances(),moves=f.moves();
 const payload={action:'orderReturn',orderId:a,version:f.orderRow(a).version,operationId:crypto.randomUUID(),...f.returns(a,3)};
 await mutateWholesale(f.db,users.supply2,payload);
 assert.equal((await mutateWholesale(f.db,users.supply2,payload)).replayed,true);
 const o=await f.order(a);
 assert.equal(o.returns.length,1);assert.ok(o.returns[0].offsite);
 assert.equal(o.items[0].returned_qty,3);assert.equal(o.payable,100000);assert.equal(o.paid,400000);assert.equal(o.refundDue,300000);
 const l=await f.lot(o.returns[0].id);
 assert.equal(l.qty,3);assert.equal(l.available,3);assert.equal(l.sku,'BAG-A');
 assert.equal(l.custodian,custodian);assert.equal(l.location,location);assert.equal(l.orderNo,o.order_no);assert.equal(l.customerId,o.customer_id);
 assert.equal((await f.view(users.supply)).offsiteLots.length,1);
 assert.equal((await f.view(users.sales2)).offsiteLots?.length||0,0);
 assert.deepEqual(f.balances(),balances);assert.deepEqual(f.moves(),moves);
 assert.equal(f.one('SELECT count(*) n FROM warehouse_return_receipts').n,0);
 await assert.rejects(f.back(a,2));
 await assert.rejects(f.finance(a,300001,'refund'));await f.finance(a,300000,'refund');
 assert.equal((await f.order(a)).refundDue,0);assert.equal((await f.order(a)).paid,100000);
});

test('旧单 A 直转给 B 允许双平台零可用，B 必须独立核价、到账、派人、验货交接、签收，二次退回可追溯',async t=>{
 const f=await setup(t),{a,users}=f;
 const rid=await f.back(a,4);f.stock('BAG-A',0,0);
 const balances=f.balances(),moves=f.moves();
 const b=await f.sale(4,{price:120000});
 await assert.rejects(f.ship(b,4));
 await assert.rejects(f.approve(b,rid,4,{priceVersions:{'BAG-A':99}}),/报价版本/);
 await f.approve(b,rid,4);assert.deepEqual(f.balances(),balances);
 await f.confirm(b);await f.finance(b,479999);
 await assert.rejects(f.assign(b),/净到账/);assert.equal(f.one('SELECT COUNT(*) n FROM wholesale_release_instructions WHERE order_id=?',b).n,0);
 await f.finance(b,1);await f.assign(b);
 await assert.rejects(f.ship(b,4),/打包/);await f.pack(b);
 await assert.rejects(f.ship(b,4,true,{handoverConfirmed:false}));
 await assert.rejects(f.ship(b,4,true,{erpBillNumber:'QY-OUT-1'}),/千易/);
 await assert.rejects(f.ship(b,4,true,{trackingNo:''}),/运单/);
 await assert.rejects(f.ship(b,4,false));
 const dispatch={action:'orderShip',orderId:b,version:f.orderRow(b).version,operationId:crypto.randomUUID(),...f.dispatch(b,4)};
 await mutateWholesale(f.db,users.supply2,dispatch);
 assert.equal((await mutateWholesale(f.db,users.supply2,dispatch)).replayed,true);
 await assert.rejects(f.ship(b,1));
 const o=await f.order(b);
 assert.equal(o.status,'completed');assert.equal(o.outstanding,0);assert.equal(o.paid,480000);
 assert.equal(o.shipments.length,1);assert.equal(o.shipments[0].transfer,true);
 assert.equal(o.transfers[0].returnId,rid);assert.equal(o.transfers[0].shipped,4);assert.equal(o.transfers[0].remaining,0);
 assert.equal(o.customerReceipt.status,'待客户收货');
 await f.change(users.sales,b,'customerReceiptConfirm',{shipmentId:o.shipments[0].id,businessDate:day,receiver:'TEST B 客户',proofRef:'TEST 确认直转签收',receivedConfirmed:true});
 assert.equal((await f.order(b)).customerReceipt.confirmed,1);
 const report=await f.view();
 assert.equal(report.dashboard.netAmount,480000);assert.equal(report.dashboard.netQty,4);assert.equal(report.dashboard.currentRefundDue,400000);
 assert.deepEqual(report.checks.issues.filter(i=>/分配|流水|预留/.test(i.type)),[]);
 assert.deepEqual(f.balances(),balances);assert.deepEqual(f.moves(),moves);
 assert.deepEqual(localOutbound(f.sqlite).map(s=>s.id),[(await f.order(a)).shipments[0].id]);
 const next=await f.back(b,1);
 assert.equal((await f.lot(next)).available,1);assert.equal((await f.order(b)).refundDue,120000);
 assert.equal((await f.view()).dashboard.netAmount,360000);assert.deepEqual(f.balances(),balances);
});

test('仓外直转与普通发货混合时分别扣减批次余额，仓库只预留和扣除不足部分',async t=>{
 const f=await setup(t),rid=await f.back(f.a,4),b=await f.sale(5);
 const before=f.sum().qty;
 await assert.rejects(f.approve(b,rid,3,{stockBasisConfirmed:false}));
 await f.approve(b,rid,3);
 assert.equal(f.sum().reserved,2);
 const reserved=await f.lot(rid);
 assert.equal(reserved.available,1);assert.equal(reserved.reserved,3);
 await f.release(b);await f.pack(b);
 await assert.rejects(f.ship(b,4));await assert.rejects(f.ship(b,3,false));
 await f.ship(b,3);
 assert.equal(f.orderRow(b).status,'partial');assert.equal(f.sum().qty,before);assert.equal(f.sum().reserved,2);
 const delivered=await f.lot(rid);assert.equal(delivered.available,1);assert.equal(delivered.shipped,3);assert.equal(delivered.reserved,0);
 await f.pack(b);await assert.rejects(f.ship(b,1));await f.ship(b,2,false);
 assert.equal(f.sum().qty,before-2);assert.equal(f.sum().reserved,0);
 const o=await f.order(b);
 assert.equal(o.status,'completed');assert.equal(o.shipments.length,2);
 const {dashboard}=await f.view();
 assert.equal(dashboard.transferQty,3);
 assert.equal(dashboard.warehouseQty,dashboard.quantity-3);
 assert.equal(o.shipments.filter(s=>s.transfer).length,1);
 const normal=o.shipments.find(s=>!s.transfer);
 assert.ok(localOutbound(f.sqlite).some(s=>s.id===normal.id));
 assert.equal(localOutbound(f.sqlite).length,2);
 assert.deepEqual((await f.view()).checks.issues.filter(i=>/分配|流水|预留/.test(i.type)),[]);
});

test('缺少保管与质检信息、已退数量、仓内退件、同客户、跨 SKU 或重复来源均不能挪作直转',async t=>{
 const f=await setup(t),{a,users}=f;
 for(const values of [{receivedConfirmed:true},{location:''},{custodian:''},{checked:false},{proofRef:''},{resellable:false}]){
  await assert.rejects(f.back(a,1,values));
 }
 await assert.rejects(f.change(users.sales,a,'orderReturn',f.returns(a,1)));
 const normal=await f.back(a,1,{offsite:false,receivedConfirmed:true});
 const rid=await f.back(a,3);
 await assert.rejects(f.back(a,1));assert.equal(f.item(a).returned_qty,4);
 const same=await f.sale(1,{customerId:f.orderRow(a).customer_id}),other=await f.sale(1,{sku:'BAG-B'}),b=await f.sale(4);
 await assert.rejects(f.approve(same,rid,1));await assert.rejects(f.approve(other,rid,1));
 await assert.rejects(f.approve(b,normal,1));await assert.rejects(f.approve(b,rid,4));
 await assert.rejects(f.approve(b,rid,1,{transferConfirmed:false}));
 const source={itemId:f.item(b).id,returnId:rid,qty:1};
 await assert.rejects(f.approve(b,rid,1,{transferSources:[source,source]}));
 assert.equal(f.orderRow(b).status,'pending');assert.equal(f.sum().reserved,0);
 assert.equal((await f.lot(rid)).available,3);
});

test('竞争同一批仓外货不得超发，取消、退回销售、无人付款到期均归还原批次',async t=>{
 const f=await setup(t),rid=await f.back(f.a,4),b=await f.sale(4),c=await f.sale(4);
 const results=await Promise.allSettled([f.approve(b,rid,3),f.approve(c,rid,3)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const [won,lost]=f.orderRow(b).status==='approved'?[b,c]:[c,b];
 assert.equal(f.orderRow(lost).status,'pending');assert.equal(f.sum().reserved,1);assert.equal((await f.lot(rid)).available,1);
 await f.change(f.users.admin,won,'orderCancel',{reason:'TEST 客户取消'});
 assert.equal(f.sum().reserved,0);assert.equal((await f.lot(rid)).available,4);
 await f.approve(lost,rid,4);await f.change(f.users.supply,lost,'orderReturnToSales',{reason:'TEST 销售需重新调整'});
 assert.equal((await f.lot(rid)).available,4);
 const later=await f.sale(4);await f.approve(later,rid,4);
 await expireWholesaleReservations(f.db,{now:new Date(Date.now()+2*86_400_000).toISOString()});
 assert.equal(f.orderRow(later).status,'cancelled');assert.equal((await f.lot(rid)).available,4);
 assert.equal(f.sum().reserved,0);
});

test('部分直转后关闭余量只释放未发件，B 后续真退回仓才增加可售量',async t=>{
 const f=await setup(t),rid=await f.back(f.a,4),b=await f.sale(5);
 const before=f.sum().qty;
 await f.approve(b,rid,3);await f.release(b);await f.pack(b);await f.ship(b,2);
 assert.equal(f.sum().reserved,2);assert.equal((await f.lot(rid)).reserved,1);
 await f.change(f.users.finance,b,'orderCloseRemainder',{reason:'TEST B 仅需两件，取消余量'});
 assert.equal(f.sum().reserved,0);assert.equal(f.sum().qty,before);
 const l=await f.lot(rid);
 assert.equal(l.shipped,2);assert.equal(l.available,2);assert.equal(l.reserved,0);
 assert.equal((await f.order(b)).refundDue,300000);
 await f.back(b,1,{offsite:false,receivedConfirmed:true});
 assert.equal(f.sum().qty,before+1);assert.equal((await f.order(b)).refundDue,400000);
 assert.equal((await f.lot(rid)).available,2);
 assert.equal((await f.view()).dashboard.netQty,1);
});

for(const erp of [false,true])test((erp?'千易':'本地')+'余货返仓只处理未预留部分，验收幂等、不重复退款或冲减销售',async t=>{
 const f=await setup(t),{a,users}=f;
 const rid=await f.back(a,4),b=await f.sale(2);
 await f.approve(b,rid,2);
 if(erp)f.sqlite.exec("UPDATE qianyi_settings SET stock_source='qianyi' WHERE id=1");
 const before=f.sum().qty;
 const receive={returnId:rid,qty:1,warehouse,businessDate:day,proofRef:'TEST-REF-001',receivedConfirmed:true};
 const apply=(extra={},who=users.admin,orderId=a)=>f.change(who,orderId,'orderOffsiteReceive',{...receive,...extra});
 for(const bad of [{qty:3},{qty:0},{receivedConfirmed:false},{proofRef:''},{warehouse:''},{businessDate:'2099-01-01'}]){
  await assert.rejects(apply(bad));
 }
 await assert.rejects(apply({},users.sales));
 await assert.rejects(apply({},users.admin,b));
 assert.equal(f.sum().qty,before);assert.equal((await f.lot(rid)).available,2);
 const p={action:'orderOffsiteReceive',orderId:a,version:f.orderRow(a).version,operationId:crypto.randomUUID(),...receive};
 await mutateWholesale(f.db,users.admin,p);
 assert.equal((await mutateWholesale(f.db,users.admin,p)).replayed,true);
 await assert.rejects(apply());
 await assert.rejects(apply({qty:2,proofRef:'TEST-REF-002'}));
 assert.equal(f.sum().qty,before+(erp?0:1));
 const l=await f.lot(rid);assert.equal(l.available,1);assert.equal(l.received,1);assert.equal(l.reserved,2);
 const o=await f.order(a);
 assert.equal(o.returns.length,1);assert.equal(o.returns[0].offsite.received,1);
 assert.equal(o.refundDue,400000);assert.equal(o.items[0].returned_qty,4);
 assert.equal((await f.view()).dashboard.returnQty,4);
 await f.change(users.admin,b,'orderCancel',{reason:'TEST B 撤单，余货全部返仓'});
 await apply({qty:3,proofRef:'TEST-REF-003'});
 assert.equal(f.sum().qty,before+(erp?0:4));
 assert.equal((await f.order(a)).returns[0].offsite.received,4);
 await assert.rejects(apply({proofRef:'TEST-REF-004'}));
});

test('仓外在手含已预留，不列为可售，交接与余货返仓各只转出一次，月末能追溯',async t=>{
 const {inventoryValuation}=await import('../lib/finance-inventory.mjs');
 const {monthEndStock}=await import('../lib/month-end-stock.mjs');
 const f=await setup(t),rid=await f.back(f.a,4),b=await f.sale(2);
 const original=f.sum().qty;
 const asset=async()=> (await inventoryValuation(f.db)).rows.find(r=>r.site==='印尼'&&r.channel==='线下分销'&&r.sku==='BAG-A');
 assert.equal((await asset()).offsite,4);
 await f.approve(b,rid,2);
 const reserved=await asset();
 assert.equal(reserved.available,0);assert.equal(reserved.totalQty,4);
 assert.equal(reserved.buckets.find(r=>r.bucket==='offsite').qty,4);
 assert.equal((await f.lot(rid)).destinations[0].remaining,2);
 await f.release(b);await f.pack(b);await f.ship(b,2);
 assert.equal((await asset()).totalQty,2);
 assert.equal((await f.lot(rid)).destinations[0].shipped,2);
 const other=await f.view(f.users.sales);
 assert.equal(other.orders.find(o=>o.id===b).transfers[0].location,undefined);
 await f.change(f.users.admin,f.a,'orderOffsiteReceive',{returnId:rid,qty:1,warehouse,businessDate:day,proofRef:'LOT-01',receivedConfirmed:true});
 assert.equal(f.sum().qty,original+1);
 assert.equal((await asset()).totalQty,1);
 const at=f.one('SELECT MAX(at) at FROM finance_stock_history').at;
 const cutoff=new Date(Date.parse(at)+7*3600000).toISOString().slice(0,7);
 t.mock.timers.enable({apis:['Date'],now:Date.parse(at)+40*86400000});
 const history=await monthEndStock(f.db,cutoff,{products:[]},[]);
 const lot=history.rows.find(r=>r.site==='印尼'&&r.sku==='BAG-A'&&r.channel==='线下分销');
 assert.equal(lot.offsite,1);assert.equal(lot.totalQty,1);
});
