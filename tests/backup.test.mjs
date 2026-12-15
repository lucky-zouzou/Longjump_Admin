import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync,readFileSync,writeFileSync,utimesSync,readdirSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {fixture} from './fixtures.mjs';import {fileBucket,openDatabase} from '../server/storage.mjs';import {createBackup,restoreBackup,verifyArchive,pruneBackups} from '../server/backup.mjs';import {backupStream} from '../lib/full-backup.mjs';import {releaseMigrations} from '../lib/backup-version.mjs';
import {mutateWholesale,indonesiaDate} from '../lib/wholesale.mjs';
test('备份恢复保留退货凭证行、唯一索引与可直转余量，原操作可重试但新编号不能重复冲账',async()=>{
 const root=mkdtempSync(join(tmpdir(),'lj-proof-restore-')),f=fixture();let restored;
 try{
  const orderId=await f.create({qty:4});await f.approve(orderId);await f.ship(orderId,4);
  const itemId=f.sqlite.prepare('SELECT id FROM wholesale_order_items WHERE order_id=?').get(orderId).id;
  const payload={action:'orderReturn',orderId,itemId,qty:1,proofRef:'TEST-０３',proofLine:2,businessDate:indonesiaDate(),
   reason:'TEST backup',offsite:true,resellable:true,checked:true,custodian:'TEST',location:'TEST',version:f.orderRow(orderId).version,operationId:crypto.randomUUID()};
  await mutateWholesale(f.db,f.users.admin,payload);
  const path=join(root,'proof.tar'),target=join(root,'restored');
  await createBackup({DB:f.db,WHOLESALE_FILES:fileBucket(join(root,'files'))},path);
  await restoreBackup(path,target);restored=openDatabase(join(target,'business.sqlite'));
  assert.equal((await mutateWholesale(restored,f.users.admin,payload)).replayed,true);
  await assert.rejects(mutateWholesale(restored,f.users.admin,{...payload,version:f.orderRow(orderId).version,
   proofRef:'test-03',operationId:crypto.randomUUID()}),/已登记退货/);
  assert.equal(restored.sqlite.prepare('SELECT SUM(available) n FROM wholesale_offsite_balance').get().n,1);
  const line=restored.sqlite.prepare("SELECT proof_line FROM wholesale_returns INDEXED BY uq_wh_return_proof WHERE proof_key='TEST-03'").get();
  assert.equal(line.proof_line,2);
 }finally{restored?.sqlite.close();f.sqlite.close();rmSync(root,{recursive:true,force:true});}
});
test('全量备份恢复数据库及凭证原文件，验证哈希并拒绝破损包和覆盖已有目录',async()=>{const root=mkdtempSync(join(tmpdir(),'lj-backup-'));try{const f=fixture(),id=await f.create(),bucket=fileBucket(join(root,'files')),bytes=new Uint8Array([137,80,78,71,1,2,3]);await bucket.put('wholesale/proof',bytes);f.sqlite.prepare('INSERT INTO wholesale_files(id,order_id,object_key,name,content_type,size,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?)').run('proof',id,'wholesale/proof','evidence.png','image/png',bytes.length,f.users.supply.id,'2026-09-01');const path=join(root,'backup.tar');await createBackup({DB:f.db,WHOLESALE_FILES:bucket},path);const verified=await verifyArchive(path);assert.equal(verified.files.length,1);assert.equal(f.sqlite.prepare("SELECT mode FROM system_maintenance WHERE id='global'").get().mode,'normal');const out=join(root,'restored');await restoreBackup(path,out);const db=openDatabase(join(out,'business.sqlite'));assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_orders').get().n,1);db.sqlite.close();const object=await fileBucket(join(out,'files')).get('wholesale/proof');assert.deepEqual(new Uint8Array(await new Response(object.body).arrayBuffer()),bytes);await assert.rejects(restoreBackup(path,out),/new directory/);const corrupt=readFileSync(path);corrupt[520]^=1;writeFileSync(join(root,'bad.tar'),corrupt);await assert.rejects(verifyArchive(join(root,'bad.tar'))); }finally{rmSync(root,{recursive:true,force:true})}});
test('备份期间数据库写入受锁保护，取消下载后释放锁',async()=>{const f=fixture(),stream=await backupStream(f.db,{get:async()=>null},f.users.admin,releaseMigrations);assert.throws(()=>f.sqlite.prepare("UPDATE inventory_balances SET qty=qty+1").run(),/maintenance/);await stream.cancel();assert.equal(f.sqlite.prepare("SELECT mode FROM system_maintenance WHERE id='global'").get().mode,'normal');});

test('外勤照片和合同附件随全量备份恢复，维护锁同时保护新表',async()=>{const root=mkdtempSync(join(tmpdir(),'lj-field-backup-'));try{const f=fixture(),bucket=fileBucket(join(root,'files')),bytes=new Uint8Array([1,2,3]),now=new Date().toISOString();f.sqlite.prepare('INSERT INTO field_records(id,kind,sales_user_id,business_date,end_date,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run('field-backup','visit',f.users.sales.id,'2026-09-01','2026-09-01','{}',now,now);f.sqlite.prepare('INSERT INTO field_files(id,record_id,object_key,name,content_type,size,sha256,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run('ff-backup','field-backup','field/proof','shop.png','image/png',3,'test',f.users.sales.id,now);await bucket.put('field/proof',bytes);const stream=await backupStream(f.db,bucket,f.users.admin,releaseMigrations);assert.throws(()=>f.sqlite.prepare("UPDATE field_records SET status='valid'").run(),/maintenance/);await stream.cancel();const path=join(root,'backup.tar');await createBackup({DB:f.db,WHOLESALE_FILES:bucket},path);assert.equal((await verifyArchive(path)).files.length,1);const target=join(root,'restore');await restoreBackup(path,target);const db=openDatabase(join(target,'business.sqlite'));assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM field_records').get().n,1);db.sqlite.close();const object=await fileBucket(join(target,'files')).get('field/proof');assert.deepEqual(new Uint8Array(await new Response(object.body).arrayBuffer()),bytes);}finally{rmSync(root,{recursive:true,force:true})}});


test('售后证据与台账随备份恢复，新表受维护锁保护',async()=>{
 const {mutateAfterSales}=await import('../lib/after-sales.mjs');const {uploadAfterEvidence}=await import('../lib/after-sales-files.mjs');
 const root=mkdtempSync(join(tmpdir(),'lj-after-backup-'));try{
  const f=fixture(),bucket=fileBucket(join(root,'files'));
  const {id}=await mutateAfterSales(f.db,f.users.indonesia,{action:'create',businessDate:'2026-09-01',caseNo:'BACKUP-AFTER',orderNo:'ORDER',sku:'BAG-A',qty:1,reason:'商品质量问题',description:'拉链损坏申请售后',refundAmount:10});
  const bytes=new Uint8Array([255,216,255,1]);await uploadAfterEvidence(f.db,bucket,f.users.indonesia,id,new File([bytes],'proof.jpg'));
  const stream=await backupStream(f.db,bucket,f.users.admin,releaseMigrations);assert.throws(()=>f.sqlite.prepare("UPDATE after_sales SET status='submitted'").run(),/maintenance/);await stream.cancel();
  const path=join(root,'backup.tar');await createBackup({DB:f.db,WHOLESALE_FILES:bucket},path);assert.equal((await verifyArchive(path)).files.length,1);
  const target=join(root,'restore');await restoreBackup(path,target);const db=openDatabase(join(target,'business.sqlite'));const file=db.sqlite.prepare('SELECT * FROM after_sales_files').get();assert.equal(db.sqlite.prepare('SELECT count(*) n FROM after_sales').get().n,1);db.sqlite.close();
  const object=await fileBucket(join(target,'files')).get(file.object_key);assert.deepEqual(new Uint8Array(await new Response(object.body).arrayBuffer()),bytes);
 }finally{rmSync(root,{recursive:true,force:true})}
});


test('财务凭证原文件、上传人及回款关联随备份恢复',async()=>{
 const {uploadWholesaleFile}=await import('../lib/wholesale-files.mjs');
 const {indonesiaDate}=await import('../lib/wholesale.mjs');
 const root=mkdtempSync(join(tmpdir(),'lj-finance-proof-backup-'));try{
  const f=fixture(),id=await f.create(),bucket=fileBucket(join(root,'files'));await f.approve(id);
  const file=await uploadWholesaleFile(f.db,bucket,f.users.finance,{orderId:id,purpose:'finance',file:new File(['%PDF-1.7\nBank receipt'],'payment.pdf',{type:'application/pdf'})});
  await f.change(f.users.finance,id,'financeAdd',{kind:'receipt',amount:100000,reference:'BACKUP-PAY',businessDate:indonesiaDate(),note:'核实公司账户到账',proofIds:[file.id]});
  const path=join(root,'backup.tar');await createBackup({DB:f.db,WHOLESALE_FILES:bucket},path);assert.equal((await verifyArchive(path)).files.length,1);
  const target=join(root,'restore');await restoreBackup(path,target);const db=openDatabase(join(target,'business.sqlite'));
  const restored=db.sqlite.prepare('SELECT f.*,e.reference FROM wholesale_files f JOIN wholesale_finance_entries e ON e.id=f.finance_entry_id WHERE f.id=?').get(file.id);assert.equal(restored.reference,'BACKUP-PAY');assert.equal(restored.actor_name,'财务');assert.equal(restored.purpose,'finance');db.sqlite.close();
  const object=await fileBucket(join(target,'files')).get(restored.object_key);assert.equal(await new Response(object.body).text(),'%PDF-1.7\nBank receipt');
 }finally{rmSync(root,{recursive:true,force:true})}
});

test('客户收货确认及撤销记录随备份恢复，原批次关联和历史依据保留',async()=>{
 const root=mkdtempSync(join(tmpdir(),'lj-customer-receipt-'));try{
  const f=fixture(),id=await f.create();await f.approve(id);await f.ship(id,5);
  const shipment=f.sqlite.prepare('SELECT * FROM wholesale_shipments WHERE order_id=?').get(id);
  const payload={shipmentId:shipment.id,businessDate:shipment.business_date,receiver:'客户签收人',proofRef:'已核对物流签收记录',receivedConfirmed:true};
  await f.change(f.users.sales,id,'customerReceiptConfirm',payload);const receipt=f.sqlite.prepare('SELECT * FROM wholesale_customer_receipts').get();
  await f.change(f.users.sales,id,'customerReceiptRevoke',{receiptId:receipt.id,reason:'选错签收日期需更正'});
  await f.change(f.users.finance,id,'customerReceiptConfirm',payload);
  const expected=f.sqlite.prepare('SELECT * FROM wholesale_customer_receipts ORDER BY id').all();
  const path=join(root,'backup.tar');await createBackup({DB:f.db,WHOLESALE_FILES:fileBucket(join(root,'files'))},path);const out=join(root,'restore');await restoreBackup(path,out);
  const db=openDatabase(join(out,'business.sqlite'));assert.deepEqual(db.sqlite.prepare('SELECT * FROM wholesale_customer_receipts ORDER BY id').all(),expected);db.sqlite.close();
 }finally{rmSync(root,{recursive:true,force:true})}
});
test('备份保留策略：日常7天、每月1号保留12个月、其余文件不动',()=>{const root=mkdtempSync(join(tmpdir(),'lj-prune-'));try{const now=Date.parse('2026-11-06T12:00:00Z'),mk=(name,day)=>{writeFileSync(join(root,name),'x');utimesSync(join(root,name),day/1000,day/1000)};mk('LOONGJUMP-2026-10-01.tar',Date.parse('2026-10-01T08:00:00Z'));mk('LOONGJUMP-2026-11-01.tar',Date.parse('2026-11-01T08:00:00Z'));mk('LOONGJUMP-2026-10-30.tar',Date.parse('2026-10-30T08:00:00Z'));mk('LOONGJUMP-2026-11-05.tar',Date.parse('2026-11-05T08:00:00Z'));mk('LOONGJUMP-2025-10-01.tar',Date.parse('2025-10-01T08:00:00Z'));mk('pre-abc123-1.tar',Date.parse('2026-01-01T08:00:00Z'));const removed=pruneBackups(root,{now,retentionDays:7,monthlyKeepMonths:12}).sort();assert.deepEqual(removed,['LOONGJUMP-2025-10-01.tar','LOONGJUMP-2026-10-30.tar']);assert.deepEqual(readdirSync(root).sort(),['LOONGJUMP-2026-10-01.tar','LOONGJUMP-2026-11-01.tar','LOONGJUMP-2026-11-05.tar','pre-abc123-1.tar']);}finally{rmSync(root,{recursive:true,force:true})}});

test('恢复以归档精确替换迁移默认行，空时钟、新仓库底账与触发器完整保留',async()=>{
 const {mutateWarehouseLedger,warehouseLedgerSources}=await import('../lib/warehouse-ledger.mjs');
 const root=mkdtempSync(join(tmpdir(),'lj-seeded-restore-')),f=fixture();let restored;
 try{
  const at=new Date().toISOString(),call=(actor,p)=>mutateWarehouseLedger(f.db,actor,{operationId:crypto.randomUUID(),...p});
  f.sqlite.prepare("INSERT INTO warehouses(id,code,site,channel,name,created_at,updated_at) VALUES('ID-TK','ID-TK','印尼','TikTok','测试实体仓',?,?)").run(at,at);
  const owner=await call(f.users.finance,{action:'ownerCreate',code:'RESTORE-OWNER',name:'测试货权主体',kind:'company',evidence:'测试合同与盘点清单'}),source=(await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='local'&&s.site==='印尼'&&s.channel==='TikTok'&&s.sku==='BAG-A');
  const mapped=await call(f.users.supply,{action:'mappingSubmit',sourceKey:source.key,fingerprint:source.fingerprint,evidence:'测试真实仓库批次清点',allocations:[{ownerId:owner.id,warehouseKey:'local:ID-TK',lotCode:'RESTORE-LOT',available:source.available,reserved:source.reserved,pending:source.pending,quarantine:source.quarantine,unclassified:source.unclassified}]});
  // Empty source clocks are valid older-state archives. A newly seeded target
  // row must not survive when the archived table has no rows.
  f.sqlite.exec("DELETE FROM finance_clock; UPDATE closure_source_clock SET version=501 WHERE id='global'; UPDATE factory_stock_epoch SET version=41 WHERE id=1");
  const owners=f.sqlite.prepare('SELECT * FROM warehouse_owners ORDER BY id').all(),mappings=f.sqlite.prepare('SELECT * FROM warehouse_ledger_mappings ORDER BY id').all(),operations=f.sqlite.prepare('SELECT * FROM warehouse_ledger_operations ORDER BY id').all();
  const path=join(root,'backup.tar'),target=join(root,'restored');await createBackup({DB:f.db,WHOLESALE_FILES:fileBucket(join(root,'files'))},path);await restoreBackup(path,target);restored=openDatabase(join(target,'business.sqlite'));
  assert.deepEqual(restored.sqlite.prepare('SELECT * FROM finance_clock').all(),[]);
  assert.equal(restored.sqlite.prepare("SELECT version FROM closure_source_clock WHERE id='global'").get().version,501);
  assert.equal(restored.sqlite.prepare('SELECT version FROM factory_stock_epoch WHERE id=1').get().version,41);
  assert.deepEqual(restored.sqlite.prepare('SELECT * FROM warehouse_owners ORDER BY id').all(),owners);
  assert.deepEqual(restored.sqlite.prepare('SELECT * FROM warehouse_ledger_mappings ORDER BY id').all(),mappings);
  assert.deepEqual(restored.sqlite.prepare('SELECT * FROM warehouse_ledger_operations ORDER BY id').all(),operations);
  assert.equal(restored.sqlite.prepare('SELECT status FROM warehouse_ledger_mappings WHERE id=?').get(mapped.id).status,'pending');
  assert.throws(()=>restored.sqlite.prepare("UPDATE warehouse_owners SET name='wrong' WHERE id=?").run(owner.id),/immutable/);
  restored.sqlite.prepare("INSERT INTO warehouse_owners VALUES('AFTER-RESTORE','AFTER-RESTORE','测试新主体','company','测试合同','admin-1',?)").run(at);
  assert.equal(restored.sqlite.prepare("SELECT version FROM finance_clock WHERE id='global'").get().version,1,'restored upsert trigger fires exactly once');
  assert.equal(restored.sqlite.prepare("SELECT version FROM closure_source_clock WHERE id='global'").get().version,502);
  assert.deepEqual(restored.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{restored?.sqlite.close();f.sqlite.close();rmSync(root,{recursive:true,force:true});}
});
