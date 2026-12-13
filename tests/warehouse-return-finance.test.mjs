import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {mutateWarehouseLedger,readWarehouseLedger,warehouseLedgerChecks} from '../lib/warehouse-ledger.mjs';
import {readWarehouseReturnFinance,mutateWarehouseReturnFinance,warehouseReturnFinanceSnapshot} from '../lib/warehouse-return-finance.mjs';
import {loadWholesaleExportSnapshot} from '../lib/wholesale-export.mjs';
import {orderFinancials} from '../lib/wholesale-finance.mjs';
import {afterRecord,mutateAfterSales} from '../lib/after-sales.mjs';
import {distributorFinanceChoices} from '../lib/distributor-service-staff.mjs';
import {createFinanceSnapshot} from '../lib/finance-ledger.mjs';
const today=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
const stock=f=>f.sqlite.prepare('SELECT site,channel,sku,qty,reserved_qty,pending_shelf_qty,quarantine_qty FROM inventory_balances ORDER BY site,channel,sku').all();
async function setup(t,saleType,receiveQty=2){const f=fixture();t.after(()=>f.sqlite.close());for(const ch of ['TikTok','Shopee'])f.sqlite.prepare('INSERT INTO warehouses(id,code,site,channel,name,active,created_at,updated_at) VALUES(?,?,?, ?,?,1,?,?)').run(ch,ch,'印尼',ch,ch,today(),today());
 const call=(a,p)=>mutateWarehouseLedger(f.db,a,{operationId:crypto.randomUUID(),...p});const owner=(await call(f.users.finance,{action:'ownerCreate',code:'LJ',name:'TEST COMPANY',kind:'company',evidence:'TEST ownership'})).id;
 f.order=await f.create({qty:5,saleType});await f.approve(f.order);await f.ship(f.order,5,today());let w=await readWarehouseLedger(f.db,f.users.admin);const source=w.origins.find(r=>r.kind==='wholesale'&&r.channel==='TikTok');f.itemId=source.id;
 f.receipt=(await call(f.users.supply,{action:'returnReceive',sourceKey:source.key,sourceVersion:source.version,qty:receiveQty,ownerId:owner,warehouseKey:'local:TikTok',lotCode:'RETURN',reference:'TEST RECEIPT',receivedConfirmed:true,evidence:'TEST actual goods received'})).id;
 f.read=()=>readWarehouseReturnFinance(f.db,f.users.finance);f.fin=async(a,p)=>mutateWarehouseReturnFinance(f.db,a,{operationId:crypto.randomUUID(),version:(await f.read()).version,receiptId:f.receipt,evidence:'TEST customer agreement and source proof',...p});f.submit=()=>f.fin(f.users.finance,{action:'submit',businessDate:today(),soldQty:0});f.review=async()=>f.fin(f.users.admin,{action:'review',reviewId:(await f.read()).items[0].review.id,decision:'approve'});return f;}

test('实物退货独立核定冲回销售及应收，复用真实退款入口，完全不再增加库存',async t=>{
 const f=await setup(t);await f.change(f.users.finance,f.order,'financeAdd',{kind:'receipt',amount:500000,reference:'TEST PAID BANK',businessDate:today(),note:'TEST customer bank receipt'});
 const before=stock(f),moves=f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n;assert.equal(f.sqlite.prepare('SELECT count(*) n FROM wholesale_returns').get().n,0);assert.equal((await f.read()).items[0].financeStatus,'unreviewed');
 const snap=await createFinanceSnapshot(f.db,f.users.admin,today().slice(0,7));assert.equal(snap.quality.checks.find(c=>c.key==='实物退货财务待核').count,1);
 await f.submit();await assert.rejects(f.fin(f.users.finance,{action:'review',reviewId:(await f.read()).items[0].review.id,decision:'approve'}),/另一位/);await f.review();
 const row=(await f.read()).items[0];assert.equal(row.creditAmount,200000);assert.equal(row.financeStatus,'approved');assert.deepEqual(stock(f),before);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,moves);
 const original=(await loadWholesaleExportSnapshot(f.db,f.users.finance)).orders.find(o=>o.id===f.order);assert.equal(orderFinancials(original).netSales,300000);assert.equal(original.refundDue,200000);assert.equal(original.returns[0].warehouse_receipt_id,f.receipt);assert.equal(original.returns[0].allocations_json,'[]');
 await assert.rejects(f.change(f.users.admin,f.order,'orderReturn',{itemId:f.itemId,qty:1,businessDate:today(),receivedConfirmed:true,proofRef:'TEST DUPLICATE',reason:'TEST repeated stock'}),/仓库实收流程/);
 await f.change(f.users.finance,f.order,'financeAdd',{kind:'refund',amount:200000,reference:'TEST REFUND BANK',businessDate:today(),note:'TEST actual bank refund'});const entries=f.sqlite.prepare('SELECT * FROM wholesale_finance_entries WHERE order_id=?').all(f.order),refund=entries.find(e=>e.kind==='refund'),receipt=entries.find(e=>e.kind==='receipt');
 const p={action:'linkRefund',refundId:refund.id,originalReceiptId:receipt.id,amount:200000};await f.fin(f.users.finance,p);assert.equal((await f.read()).items[0].linkedRefundAmount,200000);await assert.rejects(f.fin(f.users.finance,p),/剩余额度/);assert.deepEqual(stock(f),before);
 const after=(await loadWholesaleExportSnapshot(f.db,f.users.finance)).orders.find(o=>o.id===f.order);assert.equal(after.refundDue,0);assert.equal(orderFinancials(after).netReceipts,300000);assert.equal((await warehouseLedgerChecks(f.db,f.users.admin)).filter(c=>c.kind==='finance_return').length,0);
 await f.change(f.users.finance,f.order,'financeReverse',{entryId:refund.id,businessDate:today(),reference:'TEST REFUND CORRECTION',note:'TEST mistaken bank refund'});assert.equal((await f.read()).items[0].financeStatus,'refund_changed');assert.equal((await f.read()).items[0].linkedRefundAmount,0);
 const replace=async(ref,n)=>{
  await f.change(f.users.finance,f.order,'financeAdd',{kind:'refund',amount:n,reference:ref,businessDate:today(),note:'TEST corrected bank refund'});
  const refundId=f.sqlite.prepare("SELECT id FROM wholesale_finance_entries WHERE reference=?").get(ref).id;
  await f.fin(f.users.finance,{...p,amount:n,refundId});return refundId;
 };
 const verify=async a=>f.fin(a,{action:'reviewRefundReplacement',linkHash:(await f.read()).items[0].replacementHash});
 const first=await replace('TEST REPLACEMENT 1',80000);
 await assert.rejects(verify(f.users.admin),/足额/);
 await replace('TEST REPLACEMENT 2',120000);
 await assert.rejects(verify(f.users.finance),/另一位/);
 await verify(f.users.admin);await assert.rejects(verify(f.users.admin),/已变化/);
 const corrected=(await f.read()).items[0];assert.equal(corrected.financeStatus,'approved');assert.equal(corrected.linkedRefundAmount,200000);
 assert.equal((await createFinanceSnapshot(f.db,f.users.admin,today().slice(0,7))).quality.checks.find(c=>c.key==='实物退货财务待核').count,0);
 assert.equal((await loadWholesaleExportSnapshot(f.db,f.users.finance)).orders.find(o=>o.id===f.order).refundDue,0);assert.deepEqual(stock(f),before);
 await f.change(f.users.finance,f.order,'financeReverse',{entryId:first,businessDate:today(),reference:'TEST REFUND CORRECTION 2',note:'TEST further correction'});
 assert.equal((await f.read()).items[0].financeStatus,'refund_changed');
});

test('寄售未售退回只冲数量，不虚构销售冲回；新实收与财务行不双占退货额度',async t=>{
 const f=await setup(t,'consignment');const before=stock(f);await f.submit();await f.review();const row=(await f.read()).items[0];assert.equal(row.creditAmount,0);const financial=orderFinancials((await loadWholesaleExportSnapshot(f.db,f.users.finance)).orders.find(o=>o.id===f.order));assert.equal(financial.netSales,0);assert.equal(financial.returnAmount,0);assert.deepEqual(stock(f),before);
 const w=await readWarehouseLedger(f.db,f.users.admin),source=w.origins.find(r=>r.kind==='wholesale'&&r.channel==='TikTok');assert.equal(source.remaining,1);const owner=f.sqlite.prepare('SELECT id FROM warehouse_owners').get();await mutateWarehouseLedger(f.db,f.users.supply,{operationId:crypto.randomUUID(),action:'returnReceive',sourceKey:source.key,sourceVersion:source.version,qty:1,ownerId:owner.id,warehouseKey:'local:TikTok',lotCode:'SECOND',reference:'SECOND RECEIPT',receivedConfirmed:true,evidence:'TEST second actual receipt'});assert.equal(f.sqlite.prepare('SELECT SUM(qty) n FROM warehouse_return_receipts').get().n,3);
});

test('过期来源、权限、关闭期间、失败读取和并发重复不能绕过独立核定',async t=>{
 const f=await setup(t);await assert.rejects(readWarehouseReturnFinance(f.db,f.users.supply),/总部/);await f.submit();f.sqlite.prepare('UPDATE wholesale_orders SET version=version+1 WHERE id=?').run(f.order);assert.equal((await f.read()).items[0].financeStatus,'source_changed');await assert.rejects(f.review(),/变化/);
 await f.fin(f.users.admin,{action:'review',reviewId:(await f.read()).items[0].review.id,decision:'reject'});await f.submit();const payload={action:'review',reviewId:(await f.read()).items[0].review.id,decision:'approve'},p={...payload,operationId:crypto.randomUUID(),version:(await f.read()).version,receiptId:f.receipt,evidence:'TEST final independent verification'};const results=await Promise.allSettled([mutateWarehouseReturnFinance(f.db,f.users.admin,p),mutateWarehouseReturnFinance(f.db,f.users.admin,{...p,operationId:crypto.randomUUID()})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM wholesale_returns').get().n,1);
 f.sqlite.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)').run('CLOSED',today().slice(0,7),1,'closed','{}','TEST closed','admin-1',today());await assert.rejects(f.fin(f.users.finance,{action:'linkRefund',refundId:'none',originalReceiptId:'none',amount:1}),/有效的原收款/);
 const failing={prepare:()=>({bind:()=>({all:async()=>({success:false,results:[]})})})};await assert.rejects(warehouseReturnFinanceSnapshot(failing),/读取失败/);
});


async function twoRefundPaths(t){
 const f=await setup(t,undefined,1);await f.change(f.users.finance,f.order,'financeAdd',{kind:'receipt',amount:500000,reference:'TEST ORIGINAL BANK',businessDate:today(),note:'TEST actual original bank receipt'});
 await f.submit();await f.review();const a=f.receipt,warehouse=await readWarehouseLedger(f.db,f.users.admin),source=warehouse.origins.find(r=>r.kind==='wholesale'&&r.channel==='TikTok'),owner=f.sqlite.prepare('SELECT id FROM warehouse_owners').get();
 const b=(await mutateWarehouseLedger(f.db,f.users.supply,{operationId:crypto.randomUUID(),action:'returnReceive',sourceKey:source.key,sourceVersion:source.version,qty:1,ownerId:owner.id,warehouseKey:'local:TikTok',lotCode:'SECOND',reference:'SECOND REAL RECEIPT',receivedConfirmed:true,evidence:'TEST independent second physical return'})).id;
 await f.fin(f.users.finance,{action:'submit',receiptId:b,businessDate:today(),soldQty:0});await f.fin(f.users.admin,{action:'review',receiptId:b,reviewId:(await f.read()).items.find(r=>r.id===b).review.id,decision:'approve'});
 await f.change(f.users.finance,f.order,'financeAdd',{kind:'refund',amount:100000,reference:'TEST ONLY BANK REFUND',businessDate:today(),note:'TEST bank paid once for one returned unit'});
 const entries=f.sqlite.prepare('SELECT * FROM wholesale_finance_entries WHERE order_id=?').all(f.order),refund=entries.find(e=>e.kind==='refund'),original=entries.find(e=>e.kind==='receipt'),creditA=f.sqlite.prepare('SELECT id FROM wholesale_returns WHERE warehouse_receipt_id=?').get(a);
 const caseId='case-'+crypto.randomUUID(),data={qty:1,dist:{kind:'return',state:'approved',item:f.itemId,orderId:f.order,approvedAmount:100000}};
 f.sqlite.prepare("INSERT INTO after_sales(id,owner_id,owner_name,site,channel,business_date,case_no,sku,status,data_json,created_at,updated_at) VALUES(?,?,?,'印尼','线下分销',?,?,'BAG-A','submitted',?,?,?)").run(caseId,f.users.sales.id,f.users.sales.name,today(),caseId,JSON.stringify(data),today(),today());
 const dist=async()=>mutateAfterSales(f.db,f.users.finance,{action:'distFinish',id:caseId,version:(await afterRecord(f.db,f.users.finance,caseId)).version,note:'TEST actual financial evidence',returnIds:[creditA.id],refundIds:[refund.id]});
 const link=()=>f.fin(f.users.finance,{action:'linkRefund',receiptId:b,refundId:refund.id,originalReceiptId:original.id,amount:100000});
 return {f,a,b,refund,original,caseId,dist,link};
}

for(const first of ['distributor','warehouse'])test(`同一银行退款不跨售后与仓库重复核销：先 ${first} 后另一链路`,async t=>{
 const {f,b,refund,original,caseId,dist,link}=await twoRefundPaths(t),before=stock(f);
 if(first==='distributor'){
  await dist();await assert.rejects(link(),/分销售后核销/);assert.equal((await f.read()).items.find(r=>r.id===b).refundOptions.some(r=>r.id===refund.id),false);
  assert.throws(()=>f.sqlite.prepare('INSERT INTO warehouse_return_refund_links VALUES(?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),b,refund.id,original.id,100000,'TEST stale caller',f.users.finance.id,today()),/guard_refund_already_allocated_to_distributor/);
 }else{
  await link();await assert.rejects(dist(),/凭据已变更/);assert.equal((await distributorFinanceChoices(f.db,f.users.finance,await afterRecord(f.db,f.users.finance,caseId))).refunds.some(r=>r.id===refund.id),false);
  assert.throws(()=>f.sqlite.prepare("INSERT INTO distributor_refund_allocations VALUES(?,?,'refund',100000)").run(caseId,refund.id),/guard_refund_already_linked_to_warehouse/);
  const returnId=f.sqlite.prepare('SELECT id FROM wholesale_returns LIMIT 1').get().id;f.sqlite.prepare("INSERT INTO distributor_refund_allocations VALUES(?,?,'return',1)").run(caseId,returnId);
  assert.throws(()=>f.sqlite.prepare("UPDATE distributor_refund_allocations SET kind='refund',source_id=?,amount=100000 WHERE case_id=?").run(refund.id,caseId),/guard_refund_already_linked_to_warehouse/);
 }
 const occupied=f.sqlite.prepare("SELECT COALESCE((SELECT SUM(amount) FROM distributor_refund_allocations WHERE kind='refund' AND source_id=?),0)+COALESCE((SELECT SUM(amount) FROM warehouse_return_refund_links WHERE refund_id=?),0) n").get(refund.id,refund.id);assert.equal(occupied.n,100000);assert.deepEqual(stock(f),before);
});
