import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,historicalWholesaleOrder} from './fixtures.mjs';
import {indonesiaDate,mutateWholesale,readWholesale} from '../lib/wholesale.mjs';
import {expireWholesaleReservations} from '../lib/wholesale-workflow.mjs';
import {localOutbound} from '../server/qianyi-outbound.mjs';
import {parseImportGrid,matchImportItems} from '../lib/tabular-import.mjs';
import {translateWholesale} from '../lib/wholesale-i18n.mjs';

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

test('仓外退货凭证跨账号、刷新、手录与导入防重，只在真实不同行追加退货',async t=>{
 const f=await setup(t,{modern:true}),{a,users}=f;
 const item=f.item(a),balances=f.balances(),moves=f.moves();
 const initial={action:'orderReturn',orderId:a,version:f.orderRow(a).version,operationId:crypto.randomUUID(),
   ...f.returns(a,1,{proofRef:' ＲＴ－０１２３ '})};
 const run=(p,user=users.supply2)=>mutateWholesale(f.db,user,p);
 const retry=(changes={})=>({...initial,version:f.orderRow(a).version,operationId:crypto.randomUUID(),proofRef:'rt -0\u200b123',...changes});
 const first=await Promise.all([run(initial),run(initial)]);
 assert.equal(first.filter(r=>r.replayed).length,1);
 const conflict=err=>err.status===409&&/凭证号和行号已登记/.test(err.message)&&
    !/[\u3400-\u9fff]/.test(translateWholesale('id',err.message));
 await assert.rejects(run(retry({version:initial.version})),conflict);
 await assert.rejects(run(retry({proofLine:'01',reason:'TEST 重试'}),users.admin),conflict);
 await assert.rejects(run(retry({qty:2})),err=>conflict(err)&&/其他数量/.test(err.message));
 await assert.rejects(run(retry({offsite:false,receivedConfirmed:true})),conflict);
 await assert.rejects(run(retry(),users.sales),err=>err.status===403);
 await assert.rejects(run(retry({operationId:initial.operationId,qty:2})),/操作编号/);
 for(const proofLine of [0,-1,1.5,true,'2e1','1/2',1000000001])
   await assert.rejects(run(retry({proofLine})),err=>err.status===400&&/凭证行号/.test(err.message));
 for(const proofRef of ['\u200b ','a'.repeat(241)])
   await assert.rejects(run(retry({proofRef})),err=>err.status===400&&/退货凭证号/.test(err.message));
 const imported=(line=[])=>{
   const data=parseImportGrid('returns',[['SKU','Jumlah','Tanggal penerimaan retur','Nomor bukti penerimaan','Alasan retur',...(line.length?['Nomor baris bukti']:[])],
     [item.sku,1,day,'RT-0123','TEST penerimaan',...line]]);
   assert.deepEqual(data.errors,[]);
   return matchImportItems(data.rows,[{...item,remaining:3}])[0];
 };
 assert.equal(imported().proofLine,1);
 await assert.rejects(run(retry(imported())),conflict);
 const before=await f.order(a);
 assert.equal(before.returns.length,1);assert.equal(before.refundDue,100000);assert.equal(before.payable,300000);
 assert.equal((await f.lot(before.returns[0].id)).available,1);
 assert.equal(f.one('SELECT count(*) n FROM wholesale_operations WHERE action=?','orderReturn').n,1);
 const race=await Promise.allSettled([run(retry(imported(['２']))),run(retry({proofLine:2}),users.admin)]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 assert.ok(conflict(race.find(r=>r.status==='rejected').reason));
 const current=await f.order(a);
 assert.deepEqual(current.returns.map(r=>r.proof_line).sort(),[1,2]);
 assert.equal(current.refundDue,200000);assert.equal(current.items[0].returned_qty,2);
 assert.equal(f.one('SELECT SUM(available) n FROM wholesale_offsite_balance').n,2);
 assert.deepEqual(f.balances(),balances);assert.deepEqual(f.moves(),moves);
});

test('仓库实收按原单明细防重，历史凭证按第 1 行匹配，重复数量不二次冲减应收',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());
 const data=async()=>readWholesale(f.db,f.users.admin,month);
 const order=async()=>{
   const id=await f.create({qty:5,businessDate:day});await f.approve(id);await f.ship(id,5,day);
   const item=f.sqlite.prepare('SELECT id FROM wholesale_order_items WHERE order_id=?').get(id);
   return {orderId:id,itemId:item.id};
 };
 const a=await order(),b=await order();
 const receive=(source,extra={})=>f.change(f.users.supply,source.orderId,'orderReturn',{
   ...source,qty:1,reason:'TEST physical return',proofRef:'RET-11',receivedConfirmed:true,businessDate:day,resellable:false,...extra});
 const quarantine=()=>f.sqlite.prepare("SELECT SUM(quarantine_qty) qty FROM inventory_balances WHERE site='印尼' AND sku='BAG-A'").get().qty;
 const start=quarantine();
 await receive(a);await receive(b);
 await assert.rejects(receive(a,{proofRef:'ret-11',resellable:true}),/已登记退货/);
 await assert.rejects(receive(a,{qty:2}),/已登记其他数量/);
 assert.equal(quarantine(),start+2);
 assert.equal((await data()).orders.find(o=>o.id===a.orderId).outstanding,400000);
 const legacy=f.sqlite.prepare(`INSERT INTO wholesale_returns(id,order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,proof_ref,reason,actor_id,created_at)
   SELECT ?,order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,'历史 ＲＥＴ-１',reason,actor_id,created_at FROM wholesale_returns WHERE order_item_id=? AND proof_key IS NOT NULL LIMIT 1`);
 legacy.run('historical',a.itemId);
 await assert.rejects(receive(a,{proofRef:'历史RET-1'}),/已登记退货/);
 assert.throws(()=>f.sqlite.prepare(`INSERT INTO wholesale_returns(id,order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,proof_ref,reason,actor_id,created_at,proof_key,proof_line)
   SELECT 'duplicate',order_id,order_item_id,qty,amount,resellable,allocations_json,business_date,proof_ref,reason,actor_id,created_at,proof_key,proof_line FROM wholesale_returns WHERE order_item_id=? AND proof_key IS NOT NULL`).run(a.itemId),/UNIQUE/);
});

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

test('返仓凭证按原退货批次、规范编号和明细行防重，不多扣办公室余量',async t=>{
 for(const erp of [true,false]){
  const f=await setup(t,{modern:true}),{a,users}=f,rid=await f.back(a,4);
  if(erp)f.sqlite.exec("UPDATE qianyi_settings SET stock_source='qianyi' WHERE id=1");
  const receive=(proofRef,proofLine)=>f.change(users.admin,a,'orderOffsiteReceive',{returnId:rid,qty:1,warehouse,businessDate:day,proofRef,proofLine,receivedConfirmed:true});
  const before=f.sum().qty;
  await receive('INV-00015');
  for(const ref of ['INV-\u200B00015','ｉｎｖ—０００１５',' INV-00015 '])await assert.rejects(receive(ref),/已登记/);
  await assert.rejects(receive('\u200B'),e=>e.status===400);
  await assert.rejects(receive('INV-00015',0),/行号/);
  assert.equal((await f.lot(rid)).available,3);
  assert.equal(f.sum().qty,before+(erp?0:1));
  await receive('INV-00015','２');
  assert.equal((await f.lot(rid)).available,2);
  assert.equal(f.sum().qty,before+(erp?0:2));
  const history=(await f.order(a)).returns[0].offsite.receipts;
  assert.deepEqual(history.map(h=>h.proof_line).sort(),[1,2]);
  assert.ok(history.every(h=>h.proof_ref==='INV-00015'));
 }
});

async function refundSetup(t){
 const f=await setup(t,{modern:true}),{a,users}=f;
 const customerId=f.orderRow(a).customer_id;
 const bankId=(await f.call(users.finance,'bankReceiptCreate',{customerId,amount:100000,reference:'BANK-OVERPAYMENT',businessDate:day,bankAccount:'BCA',note:'TEST bank receipt'})).id;
 await f.back(a,1);
 const shared={amount:100000,reference:'RF-12345',businessDate:day,note:'TEST bank refund'};
 const bankVersion=f.one('SELECT version FROM wholesale_bank_receipts WHERE id=?',bankId).version;
 const order=(ref=shared.reference)=>f.change(users.finance,a,'financeAdd',{kind:'refund',...shared,reference:ref});
 const bank=(ref=shared.reference)=>f.call(users.finance,'bankReceiptRefund',{receiptId:bankId,version:bankVersion,...shared,reference:ref});
 const parts=[{orderId:a,version:f.orderRow(a).version,amount:60000},{receiptId:bankId,version:bankVersion,amount:40000}];
 const split=(extra={})=>f.call(users.finance,'refundAllocate',{customerId,...shared,parts,confirmed:true,...extra});
 return {...f,refundOrder:order,bank,split,parts};
}
test('退款凭据跨台账、跨提交顺序与并发防重，只记一次银行流出',async t=>{
 for(const mode of ['order','bank','race']){
  const f=await refundSetup(t);
  const left=()=>f.refundOrder(),right=()=>f.bank('ＲＦ—１２３\u200B４５');
  if(mode==='race'){
   const r=await Promise.allSettled([left(),right()]);
   assert.equal(r.filter(x=>x.status==='fulfilled').length,1);
   assert.equal(r.find(x=>x.status==='rejected').reason.status,409);
  }else{
   await (mode==='order'?left():right());
   await assert.rejects(mode==='order'?right():left(),/退款流水已登记/);
  }
  assert.equal((await f.view(f.users.finance)).dashboard.cashRefunded,100000);
  assert.equal(f.one('SELECT count(*) n FROM wholesale_refund_claims').n,1);
 }
});
test('同一客户跨订单和余额分摊真实退款，分摊守恒、失败不部分入账、流水原号只用一次',async t=>{
 const f=await refundSetup(t),[o,b]=f.parts;
 await assert.rejects(f.split({confirmed:false}),e=>e.status===400);
 await assert.rejects(f.split({customerId:'another'}),e=>e.status===409);
 await assert.rejects(f.split({amount:90000}),/分摊合计/);
 await assert.rejects(f.split({parts:[o,o]}),/分摊明细/);
 await assert.rejects(f.split({parts:[o,{...b,amount:110000}]}),/可退余额/);
 assert.equal(f.one('SELECT count(*) n FROM wholesale_refund_claims').n,0);
 await f.split();
 const r=await f.view(f.users.finance);
 assert.equal(r.dashboard.cashRefunded,100000);
 assert.equal((await f.order(f.a)).refundDue,40000);
 assert.equal(r.bankReceipts.find(x=>x.id===b.receiptId).refunded_amount,40000);
 await assert.rejects(f.change(f.users.finance,f.a,'financeAdd',{kind:'refund',amount:1,reference:'rf-12345',businessDate:day,note:'TEST duplicate'}),/退款流水已登记/);
});

test('分摊退款只允许整笔冲正，关联订单和银行预收并发时只恢复一次',async t=>{
 const f=await refundSetup(t),[,b]=f.parts;
 await f.split();
 const read=()=>f.view(f.users.finance),before=await read();
 const g=before.refundGroups[0],entry=g.parts[0].entryId;
 assert.equal(before.orders.find(o=>o.id===f.a).entries.find(e=>e.id===entry).groupRefund,true);
 const correction={reference:'TEST-CORRECTION',businessDate:day,note:'TEST 核对退款并冲正'};
 await assert.rejects(f.change(f.users.finance,f.a,'financeReverse',{entryId:entry,...correction}),/整笔冲正/);
 const versions=[f.orderRow(f.a).version,before.bankReceipts.find(r=>r.id===b.receiptId).version];
 const reverse=(extra={},actor=f.users.finance)=>f.call(actor,'refundGroupReverse',{...correction,customerId:g.customer_id,originalReference:g.reference,amount:g.amount,versions,confirmed:true,...extra});
 await assert.rejects(reverse({},f.users.sales),e=>e.status===403);
 await assert.rejects(reverse({versions:[versions[0],versions[1]-1]}),/分摊明细/);
 await assert.rejects(reverse({confirmed:false}),e=>e.status===400);
 assert.equal((await read()).dashboard.cashRefunded,100000);
 const results=await Promise.allSettled([reverse(),reverse({reference:'SECOND'})]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const after=await read(),order=after.orders.find(o=>o.id===f.a),bank=after.bankReceipts.find(r=>r.id===b.receiptId);
 assert.equal(after.dashboard.cashRefunded,0);
 assert.equal(after.refundGroups.length,0);
 assert.equal(order.refundDue,100000);
 assert.equal(order.version,versions[0]+1);
 assert.equal(bank.version,versions[1]+1);
 assert.equal(bank.refunded_amount,0);
 assert.equal(after.bankEvents.find(e=>e.reverses_id===g.parts[1].eventId).amount,40000);
 assert.equal(order.entries.find(e=>e.reverses_id===entry).amount,60000);
 await assert.rejects(reverse({versions:[order.version,bank.version]}),/分摊明细/);
 await assert.rejects(f.refundOrder('rf—12345'),/退款流水已登记/);
 const {wholesaleExportSheets}=await import('../lib/wholesale-finance.mjs');
 const {wholesaleBankSnapshot}=await import('../lib/finance-bank-snapshot.mjs');
 const snapshot=wholesaleBankSnapshot(after,month,day);
 assert.equal(snapshot.totals.refunded,0);
 assert.equal(snapshot.totals.unallocated,100000);
 const sheets=wholesaleExportSheets(after,{mode:'all',month,asOfDate:day,exportedAt:new Date().toISOString()});
 assert.equal(sheets.find(s=>s.name==='银行收支流水').rows.reduce((n,r)=>n+r[6],0),0);
 assert.equal(sheets.find(s=>s.name==='银行收款余额').rows.find(r=>r[0]===bank.reference)[8],100000);
});

test('分摊和单单退款不能动用次日退货形成的余额，当日确有余额仍可退',async t=>{
 const f=await refundSetup(t),[o,b]=f.parts;
 const now=Date.now;
 t.after(()=>{Date.now=now;});
 Date.now=()=>now()+86400000;
 await f.back(f.a,1,{businessDate:indonesiaDate()});
 const version=f.orderRow(f.a).version;
 await assert.rejects(f.split({parts:[{...o,amount:160000,version},b],amount:200000}),/业务日期对应/);
 await assert.rejects(f.change(f.users.finance,f.a,'financeAdd',{kind:'refund',businessDate:day,amount:100001,reference:'EARLY',note:'TEST 错用次日余额'}),/业务日期对应/);
 await f.split({parts:[{...o,version},b]});
 assert.equal((await f.order(f.a)).refundDue,140000);
});

test('销售申请只计其他客户单批可转上限，不叠加批次，不外泄其他销售的退货资料',async t=>{
 const f=await setup(t,{qty:5}),buyer=f.orderRow(f.a).customer_id;
 await f.back(f.a,3);
 await f.back(f.a,2);
 f.stock('BAG-A',0,0);
 const limit=async actor=>(await f.view(actor)).catalog.products.find(p=>p.sku==='BAG-A');
 const own=await limit(f.users.sales),other=await limit(f.users.sales2);
 assert.equal(own.offsiteAvailable,3);
 assert.equal(own.offsiteExcludedCustomerId,buyer);
 assert.equal(own.offsiteAlternateAvailable,0);
 assert.equal(other.offsiteAvailable,3);
 assert.ok(!JSON.stringify(other).includes(buyer));
 assert.deepEqual((await f.view(f.users.sales2)).offsiteLots,[]);
 await assert.rejects(f.sale(1,{customerId:buyer}),/仓外可直转0件/);
 await assert.rejects(f.sale(4),/仓外可直转3件/);
 const next=await f.sale(3);
 assert.equal(f.orderRow(next).status,'pending');
 assert.equal(f.one('SELECT count(*) n FROM wholesale_transfer_reservations').n,0);
 const lot=(await f.view()).offsiteLots.find(l=>l.available===3);
 await f.approve(next,lot.returnId,3);
 assert.equal((await limit(f.users.sales)).offsiteAvailable,2);
 assert.equal(f.sum().reserved,0);
});
