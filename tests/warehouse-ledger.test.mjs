import test from 'node:test';
import assert from 'node:assert/strict';
import {warehouseWorklist,warehouseTarget,warehouseCaseLink,warehouseLink,reviewBlock} from '../lib/warehouse-worklist.mjs';
import {fixture} from './fixtures.mjs';
import {readWarehouseLedger,mutateWarehouseLedger,warehouseLedgerSources,warehouseLedgerChecks} from '../lib/warehouse-ledger.mjs';
const call=(f,a,p)=>mutateWarehouseLedger(f.db,a,{operationId:crypto.randomUUID(),...p});
function warehouses(f){for(const [code,site,channel] of [['ID-TK','印尼','TikTok'],['ID-SP','印尼','Shopee']])f.sqlite.prepare('INSERT INTO warehouses(id,code,site,channel,name,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)').run(code,code,site,channel,code+'主仓','2026-01-01','2026-01-01');}
async function owner(f){return (await call(f,f.users.finance,{action:'ownerCreate',code:'LJ',name:'测试公司',kind:'company',evidence:'测试货权合同'})).id;}
const balance=(f,channel='TikTok')=>f.sqlite.prepare("SELECT * FROM inventory_balances WHERE site='印尼' AND channel=? AND sku='BAG-A'").get(channel);
test('同一批发明细不能把已在办公室登记的退货凭证再提交到仓库台账',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());warehouses(f);
 const ownerId=await owner(f),order=await f.create({qty:6});
 await f.approve(order);await f.ship(order,6);
 const itemId=f.sqlite.prepare('SELECT id FROM wholesale_order_items WHERE order_id=?').get(order).id;
 await f.change(f.users.admin,order,'orderReturn',{itemId,qty:1,reason:'TEST office',proofRef:'LJ-011',businessDate:new Date(Date.now()+7*3600000).toISOString().slice(0,10),
   offsite:true,checked:true,resellable:true,location:'TEST office',custodian:'TEST'});
 const source=(await readWarehouseLedger(f.db,f.users.admin)).origins.find(o=>o.kind==='wholesale'&&o.channel==='TikTok');
 const payload={action:'returnReceive',sourceKey:source.key,sourceVersion:source.version,ownerId,warehouseKey:'local:ID-TK',lotCode:'RETURN-23',qty:1,evidence:'实收清点签收单',receivedConfirmed:true};
 const prior=balance(f);
 await assert.rejects(call(f,f.users.supply,{...payload,reference:'ｌｊ - 011'}),/已登记退货/);
 assert.deepEqual(balance(f),prior);
 await call(f,f.users.supply,{...payload,reference:'LJ-012'});
 await assert.rejects(call(f,f.users.supply,{...payload,reference:'lj- 012'}),/已登记退货/);
 assert.equal(balance(f).quarantine_qty,prior.quarantine_qty+1);
});
async function source(f){return (await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='local'&&s.site==='印尼'&&s.channel==='TikTok'&&s.sku==='BAG-A');}
const allocation=(s,o)=>({ownerId:o,warehouseKey:'local:ID-TK',lotCode:'LOT-001',available:s.available,reserved:s.reserved,pending:s.pending,quarantine:s.quarantine,unclassified:s.unclassified});
async function receiveLocal(f,n=2){warehouses(f);const oid=await owner(f),order=await f.create({qty:5});await f.approve(order);await f.ship(order,5);const data=await readWarehouseLedger(f.db,f.users.admin),origin=data.origins.find(o=>o.kind==='wholesale'&&o.channel==='TikTok');const payload={action:'returnReceive',sourceKey:origin.key,sourceVersion:origin.version,ownerId:oid,warehouseKey:'local:ID-TK',lotCode:'RETURN-01',qty:n,reference:'RECEIPT-01',evidence:'实收清点签收单',receivedConfirmed:true};const before=balance(f);const result=await call(f,f.users.supply,payload);return {id:result.id,payload,origin,before,order};}
function qianyi(f){const w={id:1,name:'印尼实体仓',country:'ID',status:'UNLOCK'};f.sqlite.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1").run(JSON.stringify([{id:'1',name:w.name,site:'印尼',allocation:'shared'}]));let rev=0;return (extra={})=>{const run='RUN-'+ ++rev,timestamp=new Date().toISOString(),stock={warehouseId:1,warehouse:w.name,sku:'BAG-A',total:12,available:8,allocated:3,unavailable:1,...extra};f.sqlite.prepare('INSERT INTO qianyi_runs(id,status,started_at) VALUES(?,?,?)').run(run,'success',timestamp);for(const[kind,payload]of [['warehouses',[w]],['inventory',[stock]]])f.sqlite.prepare('INSERT INTO qianyi_snapshots VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(kind,scope) DO UPDATE SET payload_json=excluded.payload_json,count=excluded.count,fetched_at=excluded.fetched_at,run_id=excluded.run_id').run(kind,'all','2026-12-01','2026-12-01',JSON.stringify(payload),payload.length,timestamp,run);return {run,timestamp};};}
function erpReturn(f,run){f.sqlite.prepare("INSERT INTO erp_facts(id,kind,source_key,revision,fingerprint,site,channel,business_date,order_id,payload_json,run_id,created_at) VALUES('RETURN-FACT','return','RETURN-EXT',1,'FP','印尼','TikTok','2026-12-01','EXT-ORDER',?,?,?)").run(JSON.stringify({returnNumber:'QY-RETURN-01',returnSkuList:[{sku:'BAG-A',quantity:3}]}),run,new Date().toISOString());}

test('ledger mapping conserves every stock state, requires a separate reviewer, and never posts stock',async()=>{const f=fixture();try{warehouses(f);f.sqlite.exec("UPDATE inventory_balances SET reserved_qty=2,pending_shelf_qty=3,quarantine_qty=1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");const o=await owner(f),s=await source(f),before=balance(f);const payload={action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,allocations:[allocation(s,o)],evidence:'签字盘点与货权批次清单'};await assert.rejects(call(f,f.users.supply,{...payload,allocations:[{...allocation(s,o),available:10}]}),/合计/);const m=await call(f,f.users.admin,payload);await assert.rejects(call(f,f.users.admin,{action:'mappingReview',id:m.id,decision:'approve',reason:'核对'}),/另一位/);await call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'盘点与合同一致'});const d=await readWarehouseLedger(f.db,f.users.admin);assert.equal(d.lots.length,1);assert.equal(d.lots[0].total,14);assert.deepEqual(balance(f),before);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,0);assert.throws(()=>f.sqlite.prepare("UPDATE warehouse_ledger_mappings SET source_json='{}' WHERE id=?").run(m.id),/immutable/);}finally{f.sqlite.close();}});

test('changing a source prevents approval and invalidates prior accepted mapping instead of silently reallocating',async()=>{const f=fixture();try{warehouses(f);const o=await owner(f),s=await source(f);const m=await call(f,f.users.supply,{action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,allocations:[allocation(s,o)],evidence:'盘点清单'});f.sqlite.exec("UPDATE inventory_balances SET qty=qty+1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");await assert.rejects(call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'核对'}),/已变化/);await call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'reject',reason:'来源有新出入库，退回重新核对'});const n=await source(f),m2=await call(f,f.users.supply,{action:'mappingSubmit',sourceKey:n.key,fingerprint:n.fingerprint,allocations:[allocation(n,o)],evidence:'最新盘点清单'});await call(f,f.users.finance,{action:'mappingReview',id:m2.id,decision:'approve',reason:'符合最新实物'});f.sqlite.exec("UPDATE inventory_balances SET qty=qty+1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");assert.equal((await readWarehouseLedger(f.db,f.users.admin)).lots.length,0);assert.ok((await warehouseLedgerChecks(f.db,f.users.admin)).some(c=>c.key.includes(n.key)&&/变化/.test(c.issue)));}finally{f.sqlite.close();}});

test('physical receipt goes to inspection; QC releases only passed units; quarantine/writeoff stay auditable',async()=>{const f=fixture();try{const r=await receiveLocal(f);assert.equal(balance(f).qty,r.before.qty);assert.equal(balance(f).quarantine_qty,r.before.quarantine_qty+2);await assert.rejects(call(f,f.users.supply,{action:'returnInspect',id:r.id,version:1,passed:2,evidence:'检验单'}),/另一位/);await call(f,f.users.supply2,{action:'returnInspect',id:r.id,version:1,passed:1,quarantine:1,evidence:'一件合格，一件待处理'});assert.equal(balance(f).qty,r.before.qty+1);assert.equal(balance(f).quarantine_qty,r.before.quarantine_qty+1);await assert.rejects(call(f,f.users.supply2,{action:'returnInspect',id:r.id,version:2,passed:1,evidence:'重复'}),/超过/);await call(f,f.users.supply2,{action:'returnResolve',id:r.id,version:2,writtenOff:1,evidence:'质检确认无法修复报损'});const receipt=f.sqlite.prepare('SELECT * FROM warehouse_return_receipts WHERE id=?').get(r.id);assert.equal(receipt.status,'completed');assert.equal(receipt.local_hold_qty,0);assert.equal(receipt.qty,receipt.released_qty+receipt.written_off_qty);assert.equal(balance(f).quarantine_qty,r.before.quarantine_qty);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM wholesale_returns').get().n,0,'physical return does not invent a refund/financial return');assert.equal(f.sqlite.prepare('SELECT count(*) n FROM warehouse_return_events').get().n,3);const visible=(await readWarehouseLedger(f.db,f.users.supply)).returns[0];assert.equal(visible.financeStatus,'unreviewed');assert.equal(visible.creditAmount,undefined);assert.ok((await warehouseLedgerChecks(f.db,f.users.admin)).some(c=>c.kind==='finance_return'&&c.key.includes(r.id)));assert.throws(()=>f.sqlite.prepare('DELETE FROM warehouse_return_receipts WHERE id=?').run(r.id),/immutable/);}finally{f.sqlite.close();}});

test('receipt idempotency, evidence and shipped limits protect against duplicate local or legacy returns',async()=>{const f=fixture();try{const r=await receiveLocal(f,1);const p={...r.payload,operationId:crypto.randomUUID(),reference:'RECEIPT-02',qty:1};await mutateWarehouseLedger(f.db,f.users.supply,p);const before=balance(f);assert.equal((await mutateWarehouseLedger(f.db,f.users.supply,p)).replayed,true);assert.deepEqual(balance(f),before);await assert.rejects(call(f,f.users.supply,{...r.payload,reference:'RECEIPT-03',qty:10}),/超量/);await assert.rejects(call(f,f.users.supply,{...r.payload,reference:'RECEIPT-03',qty:1,receivedConfirmed:false}),/实收超量|实际收货/);assert.throws(()=>f.sqlite.prepare("INSERT INTO wholesale_returns(id,order_id,order_item_id,qty,amount,resellable,business_date,allocations_json,proof_ref,reason,actor_id,created_at) VALUES('BAD',?,?,5,0,0,'2026-12-01','[]','PROOF','test',?,'2026-12-01')").run(r.order,r.origin.id,f.users.supply.id),/guard_warehouse_return_exceeds_shipped/);}finally{f.sqlite.close();}});

test('Qianyi physical source uses real warehouse and excludes projection duplicates without classifying unknown stock',async()=>{const f=fixture();try{const snap=qianyi(f);snap();const d=await warehouseLedgerSources(f.db),q=d.sources.find(s=>s.kind==='qianyi');assert.equal(q.available,8);assert.equal(q.reserved,3);assert.equal(q.unclassified,1);assert.equal(q.quarantine,0);assert.equal(q.total,12);assert.ok(!d.sources.some(s=>s.kind==='local'&&s.site==='印尼'));snap({total:99});assert.equal((await warehouseLedgerSources(f.db)).sources.filter(s=>s.kind==='qianyi').length,0);assert.match((await warehouseLedgerSources(f.db)).issues.join(''),/数量需核对/);}finally{f.sqlite.close();}});

test('ERP return receipt and QC never increment Qianyi inventory; separate verifier must confirm a newer snapshot',async()=>{const f=fixture();try{const snap=qianyi(f),first=snap();erpReturn(f,first.run);const o=await owner(f),d=await readWarehouseLedger(f.db,f.users.admin),origin=d.origins.find(o=>o.kind==='erp'),before=balance(f);const r=await call(f,f.users.supply,{action:'returnReceive',sourceKey:origin.key,sourceVersion:origin.version,qty:3,ownerId:o,warehouseKey:'qianyi:1',lotCode:'QY-RETURN-LOT',reference:'REC-QY',receivedConfirmed:true,evidence:'仓库实收清点单'});await call(f,f.users.supply2,{action:'returnInspect',id:r.id,version:1,passed:3,evidence:'质检全数合格'});assert.deepEqual(balance(f),before);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,0);let current=(await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='qianyi');const confirm={action:'returnExternalConfirm',id:r.id,version:2,externalReference:'QY-IN-001',externalRecorded:true,evidence:'千易退货入库单已逐项对账',snapshotFingerprint:current.fingerprint};
 const block=async actor=>(await readWarehouseLedger(f.db,actor)).returns.find(row=>row.id===r.id).externalBlock;
 assert.match(await block(f.users.admin),/同步后/);
 await assert.rejects(call(f,f.users.admin,confirm),/同步后/);
 snap({available:11,total:15});
 assert.match(await block(f.users.supply2),/另一位/);
 assert.match(await block(f.users.supply),/另一位/);
 assert.equal(await block(f.users.admin),'');
 current=(await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='qianyi');await assert.rejects(call(f,f.users.supply2,{...confirm,snapshotFingerprint:current.fingerprint}),/另一位/);await call(f,f.users.admin,{...confirm,snapshotFingerprint:current.fingerprint});assert.equal(f.sqlite.prepare('SELECT status FROM warehouse_return_receipts WHERE id=?').get(r.id).status,'completed');assert.deepEqual(balance(f),before);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,0);}finally{f.sqlite.close();}});

test('roles, unverified receipt, finance closure and maintenance cannot bypass ledger guards',async()=>{const f=fixture();try{warehouses(f);await assert.rejects(readWarehouseLedger(f.db,f.users.sales),/无权/);f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,actor_id,reason,updated_at) VALUES(?,'scoped','admin-1','TEST',?)").run(f.users.finance.id,new Date().toISOString());await assert.rejects(readWarehouseLedger(f.db,f.users.finance),/总部/);f.sqlite.exec("INSERT INTO system_maintenance(id,mode,expires_at,updated_at) VALUES('global','backup','2099-01-01T00:00:00.000Z','2026-12-01') ON CONFLICT(id) DO UPDATE SET mode='backup',expires_at=excluded.expires_at");await assert.rejects(call(f,f.users.admin,{action:'ownerCreate',code:'X',name:'X',kind:'company',evidence:'合同'}),/维护|备份|操作|guard/i);}finally{f.sqlite.close();}});

test('identical Qianyi re-sync preserves accepted mapping; freshness expiry is separate from content changes',async()=>{const f=fixture();try{const snap=qianyi(f);snap();const o=await owner(f),s=(await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='qianyi');const m=await call(f,f.users.supply,{action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,allocations:[{...allocation(s,o),warehouseKey:'qianyi:1'}],evidence:'盘点货权批次明细'});await call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'千易仓实物盘点与合同一致'});snap();let d=await readWarehouseLedger(f.db,f.users.admin);assert.equal(d.sources.find(r=>r.key===s.key).state,'mapped');assert.equal(d.lots.length,1);f.sqlite.prepare("UPDATE qianyi_snapshots SET fetched_at=?").run(new Date(Date.now()-40*3600000).toISOString());d=await readWarehouseLedger(f.db,f.users.admin);assert.equal(d.sources.find(r=>r.key===s.key).state,'expired');assert.equal(d.mappings[0].stale,false);assert.equal(d.lots.length,0);snap();assert.equal((await readWarehouseLedger(f.db,f.users.admin)).lots.length,1);snap({available:7,total:11});d=await readWarehouseLedger(f.db,f.users.admin);assert.equal(d.mappings[0].stale,true);assert.equal(d.lots.length,0);}finally{f.sqlite.close();}});

test('mapping and physical return changes advance finance versions, and closed receipt periods reject all writes',async()=>{const f=fixture();try{const v=()=>f.sqlite.prepare("SELECT version FROM finance_clock WHERE id='global'").get()?.version||0;const before=v();await owner(f);assert.ok(v()>before);const now=new Date().toISOString(),month=now.slice(0,7);f.sqlite.prepare("INSERT INTO finance_period_events VALUES('CLOSED',?,1,'closed','{}','test','admin-1',?)").run(month,now);await assert.rejects(call(f,f.users.admin,{action:'ownerCreate',code:'BLOCKED',name:'blocked',kind:'company',evidence:'合同'}),/关账/);assert.equal(f.sqlite.prepare("SELECT count(*) n FROM warehouse_owners WHERE code='BLOCKED'").get().n,0);}finally{f.sqlite.close();}});

test('stale role, changed source during atomic commit, and missing warehouse never grant guessed ownership',async()=>{const f=fixture();try{warehouses(f);const o=await owner(f),s=await source(f);await assert.rejects(readWarehouseLedger(f.db,{...f.users.sales,role:'管理员'}),/无权/);const base={action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,allocations:[{...allocation(s,o),warehouseKey:'local:UNKNOWN'}],evidence:'清单'};await assert.rejects(call(f,f.users.supply,base),/货权或仓库/);const batch=f.db.batch;let raced=false;f.db.batch=async statements=>{if(!raced){raced=true;f.sqlite.exec("UPDATE inventory_balances SET qty=qty+1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");}return batch(statements);};await assert.rejects(call(f,f.users.supply,{...base,allocations:[allocation(s,o)]}),/变化|guard/i);assert.equal(f.sqlite.prepare('SELECT count(*) n FROM warehouse_ledger_mappings').get().n,0);}finally{f.sqlite.close();}});

test('factory source keeps true batch and warehouse; unknown ownership cannot be mapped as company assets',async()=>{const f=fixture();try{f.sqlite.prepare("INSERT INTO business_partners(id,type,code,name,created_at,updated_at) VALUES('FACTORY','factory','FACTORY','真实工厂','2026-01-01','2026-01-01')").run();const lot=f.sqlite.prepare("INSERT INTO factory_stock_lots(id,factory_id,sku,batch_no,owner,quality,qty,reserved_qty,source_ref,evidence,counted_at,created_at,updated_at) VALUES(?,'FACTORY','BAG-A',?,?,'passed',10,2,'COUNT-001','签字盘点','2026-12-01','2026-12-01','2026-12-01')");lot.run('KNOWN','REAL-BATCH','company');lot.run('UNKNOWN','UNKNOWN-BATCH','unknown');const o=await owner(f),d=await warehouseLedgerSources(f.db),known=d.sources.find(s=>s.key==='factory:KNOWN'),unknown=d.sources.find(s=>s.key==='factory:UNKNOWN');assert.equal(known.available,8);assert.equal(known.reserved,2);assert.equal(known.reference,'REAL-BATCH');assert.equal(unknown.valid,false);await assert.rejects(call(f,f.users.supply,{action:'mappingSubmit',sourceKey:unknown.key,fingerprint:unknown.fingerprint,allocations:[],evidence:'不得猜货权'}),/来源缺失/);const m=await call(f,f.users.supply,{action:'mappingSubmit',sourceKey:known.key,fingerprint:known.fingerprint,allocations:[{...allocation(known,o),warehouseKey:'factory:FACTORY',lotCode:'REAL-BATCH'}],evidence:'公司货权证明'});await call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'对照采购合同与工厂盘点'});assert.equal((await readWarehouseLedger(f.db,f.users.admin)).lots[0].warehouseKey,'factory:FACTORY');assert.equal(f.sqlite.prepare('SELECT qty FROM factory_stock_lots WHERE id=?').get('KNOWN').qty,10);}finally{f.sqlite.close();}});

test('duplicate remote stock rows and missing snapshots never become a second physical balance',async()=>{const f=fixture();try{const snap=qianyi(f);snap();const snapshot=f.sqlite.prepare("SELECT payload_json FROM qianyi_snapshots WHERE kind='inventory'").get(),r=JSON.parse(snapshot.payload_json)[0];f.sqlite.prepare("UPDATE qianyi_snapshots SET payload_json=? WHERE kind='inventory'").run(JSON.stringify([r,r]));let d=await warehouseLedgerSources(f.db);assert.equal(d.sources.filter(s=>s.kind==='qianyi').length,0);assert.ok(d.issues.length);f.sqlite.exec("DELETE FROM qianyi_snapshots WHERE kind='warehouses'");d=await warehouseLedgerSources(f.db);assert.equal(d.sources.filter(s=>s.site==='印尼').length,0);assert.match(d.issues.join(''),/不完整/);}finally{f.sqlite.close();}});

test('empty Qianyi catalog rows do not create work, while malformed or nonempty rows remain actionable',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());
 const snap=qianyi(f);snap();
 const empty={warehouseId:1,warehouse:'印尼实体仓',total:0,available:0,allocated:0,unavailable:0};
 const write=rows=>f.sqlite.prepare("UPDATE qianyi_snapshots SET payload_json=?,count=? WHERE kind='inventory'").run(JSON.stringify(rows),rows.length);
 const zeroRows=Array.from({length:706},(_,i)=>({...empty,sku:'OLD-'+i}));
 write([...zeroRows,{...empty,sku:'BAG-A'}]);
 let d=await readWarehouseLedger(f.db,f.users.admin);
 assert.equal(d.physical.ignoredEmpty,706);
 assert.deepEqual(d.issueGroups,[]);
 assert.equal(d.sources.find(s=>s.kind==='qianyi').state,'empty');
 assert.equal(d.summary.counts.empty,1);
 assert.ok(!(await warehouseLedgerChecks(f.db,f.users.admin)).some(c=>c.key.includes('qianyi')||c.key.includes('source-issue')));
 write([...zeroRows,{...empty,sku:'NEW',allocated:2,total:2},{...empty,sku:'BAD',available:1},
  {...empty,sku:'NULL',unavailable:null},{...empty,sku:'BAD-WH',warehouse:'别的仓'},
  {...empty,sku:'BAG-A',total:1,available:1},{...empty,sku:'bag-a'}]);
 d=await readWarehouseLedger(f.db,f.users.admin);
 const groups=Object.fromEntries(d.issueGroups.map(g=>[g.code,g.details]));
 assert.match(groups.unmatched[0],/NEW.*2 件/);
 assert.match(groups.imbalance[0],/BAD.*可用 1/);
 assert.match(groups.invalid[0],/NULL.*缺失/);
 assert.match(groups.warehouse[0],/BAD-WH/);
 assert.equal(groups.duplicate.length,2);
 assert.equal(d.sources.filter(s=>s.kind==='qianyi').length,0);
 const checks=(await warehouseLedgerChecks(f.db,f.users.admin)).filter(c=>c.key.startsWith('warehouse-source-issue:'));
 assert.equal(checks.length,6);
 assert.equal(new Set(checks.map(c=>c.key)).size,6);
 assert.ok(checks.every(c=>!c.issue.includes('OLD-')));
 assert.equal(f.sqlite.prepare('SELECT count(*) n FROM inventory_movements').get().n,0);
});

test('a reviewed balance falling to zero remains a change, and missing or old observations cannot inflate current totals',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());
 const snap=qianyi(f);snap();
 const o=await owner(f),s=(await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='qianyi');
 const m=await call(f,f.users.supply,{action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,
  allocations:[{...allocation(s,o),warehouseKey:s.warehouseKey}],evidence:'真实批次凭据'});
 const read=()=>readWarehouseLedger(f.db,f.users.admin);
 assert.equal((await read()).sources.find(r=>r.key===s.key).state,'pending');
 await call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'已核对'});
 const {run,timestamp}=snap({total:0,available:0,allocated:0,unavailable:0});
 const insert=f.sqlite.prepare('INSERT INTO qianyi_physical_stock VALUES(?,?,?,?,?,?,?,?,?,?,?)');
 insert.run('印尼','BAG-A',0,0,0,0,timestamp,run,timestamp,run,'current');
 insert.run('印尼','BAG-B',30,30,0,0,timestamp,'RUN-1',timestamp,run,'missing');
 let d=await read();
 assert.equal(d.physical.total,0);
 assert.equal(d.physical.missing,1);
 assert.match(d.issueGroups.find(g=>g.code==='missing').details[0],/BAG-B.*历史在库 30/);
 assert.equal(d.sources.find(r=>r.key===s.key).state,'stale');
 assert.equal(d.lots.length,0);
 assert.ok((await warehouseLedgerChecks(f.db,f.users.admin)).some(c=>c.key.includes(s.key)&&/变化/.test(c.issue)));
 snap();
 d=await read();assert.equal(d.physical.total,null);
 assert.ok(d.issueGroups.some(g=>g.code==='awaiting'));
 f.sqlite.prepare("UPDATE qianyi_snapshots SET fetched_at=?").run(new Date(Date.now()-40*3600000).toISOString());
 d=await read();assert.equal(d.physical.total,null);
 assert.equal(d.sources.find(r=>r.key===s.key).state,'expired');
});

test('warehouse registry changes during mapping approval cannot attach stock to a disabled warehouse',async()=>{const f=fixture();try{warehouses(f);const o=await owner(f),s=await source(f),m=await call(f,f.users.supply,{action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,allocations:[allocation(s,o)],evidence:'清点实物与仓库一致'});const batch=f.db.batch;f.db.batch=async statements=>{f.sqlite.exec("UPDATE warehouses SET active=0 WHERE id='ID-TK'");return batch(statements);};await assert.rejects(call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'签字核定'}),/变化|guard/);assert.equal(f.sqlite.prepare('SELECT status FROM warehouse_ledger_mappings WHERE id=?').get(m.id).status,'pending');assert.equal((await readWarehouseLedger(f.db,f.users.admin)).lots.length,0);}finally{f.sqlite.close();}});

test('missing inventory with a pending mapping stays open before first approval',async()=>{
 const f=fixture();try{
  qianyi(f)();const who=await owner(f),s=(await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='qianyi');
  await call(f,f.users.admin,{action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,allocations:[{...allocation(s,who),warehouseKey:s.warehouseKey}],evidence:'模拟货权凭据'});
  f.sqlite.exec("UPDATE qianyi_snapshots SET payload_json='[]',count=0 WHERE kind='inventory'");
  assert.ok((await warehouseLedgerChecks(f.db,f.users.admin)).some(c=>c.key==='warehouse-source:'+s.key&&c.sourceVersion.startsWith('missing:pending:')));
 }finally{f.sqlite.close();}
});

test('warehouse queues page all lots, distinguish identical SKUs and never broaden a missing target',()=>{
 const sources=Array.from({length:1002},(_,i)=>({key:'QY:'+i,warehouseKey:'WH'+(i%2),state:'unmapped',sku:'SKU'+Math.floor(i/2)}));
 const data={sources,lots:sources.map((r,i)=>({...r,id:String(i),lotCode:'Lot '+i})),owners:[],warehouses:[]};
 const list=p=>warehouseWorklist(data,p);
 assert.equal(list({tab:'sources',warehouse:'WH0',filter:'unmapped'}).total,501);
 assert.equal(list({tab:'sources',warehouse:'WH1',filter:'unmapped',search:' sku500 '}).rows[0].key,'QY:1001');
 assert.equal(list({tab:'lots',page:25}).rows[1].lotCode,'Lot 1001');
 assert.equal(list({tab:'lots',page:30,search:'lot 1001'}).current,0);
 const target=url=>warehouseTarget(new URL(url,'https://example.test').search);
 assert.deepEqual(warehouseTarget('?page=warehouse-ledger&search='+encodeURIComponent('蓝&A+B #2')),{tab:'sources',entity:'',search:'蓝&A+B #2'});
 const key='qianyi:["9","蓝&A+B #2"]';
 assert.deepEqual(target(warehouseCaseLink('closure:warehouse-source:'+key)),{tab:'sources',entity:key});
 assert.deepEqual(target(warehouseCaseLink('closure:warehouse-source:'+key,'missing:pending:V1')),{tab:'reviews',entity:'V1'});
 assert.equal(warehouseCaseLink('closure:warehouse-source-issue:hash'),'');
 assert.equal(list(target(warehouseLink('sources','missing'))).total,0);
 assert.deepEqual(list(target(warehouseLink('sources','QY:988'))).rows,[sources[988]]);
});

test('closure links follow a warehouse source into independent review and block duplicate or out-of-date submissions',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());warehouses(f);
 const o=await owner(f),s=await source(f),before=balance(f),read=()=>readWarehouseLedger(f.db,f.users.finance);
 const target=async()=>{
  const c=(await warehouseLedgerChecks(f.db,f.users.admin)).find(r=>r.key==='warehouse-source:'+s.key);
  return c?warehouseTarget(new URL(c.sourceUrl,'https://example.test').search):null;
 };
 const first=warehouseWorklist(await read(),await target()).rows;
 assert.equal(first.length,1);assert.equal(first[0].key,s.key);
 const input={action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,mappingRevision:first[0].mappingRevision,
  allocations:[allocation(s,o)],evidence:'核对合同及实物'};
 const m=await call(f,f.users.admin,input);
 assert.deepEqual(await target(),{tab:'reviews',entity:m.id});
 await assert.rejects(call(f,f.users.supply,input),/已有待复核/);
 const pending=await read();
 assert.equal(warehouseWorklist(pending,{tab:'reviews',filter:'ready',search:'测试公司'}).rows[0].id,m.id);
 assert.equal(warehouseWorklist(await readWarehouseLedger(f.db,f.users.admin),{tab:'reviews',filter:'ready'}).total,0);
 await call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'独立核验凭据'});
 assert.equal(await target(),null);
 await assert.rejects(call(f,f.users.supply,input),/归属版本已更新/);
 const approved=await read();
 assert.equal(warehouseWorklist(approved,{tab:'reviews',filter:'pending'}).total,0);
 assert.equal(approved.lots.length,1);assert.equal(approved.sources.find(r=>r.key===s.key).mappingRevision,1);
 assert.deepEqual(balance(f),before);
});

test('expired Qianyi mapping cannot be approved or counted ready until snapshot refresh; missing source keeps original link',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());
 const snap=qianyi(f);snap();
 const o=await owner(f),s=(await warehouseLedgerSources(f.db)).sources.find(s=>s.kind==='qianyi');
 const m=await call(f,f.users.supply,{action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,
  allocations:[{...allocation(s,o),warehouseKey:s.warehouseKey}],evidence:'仓单与合同'});
 const read=()=>readWarehouseLedger(f.db,f.users.finance),approve=()=>call(f,f.users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'已核验'});
 f.sqlite.prepare('UPDATE qianyi_snapshots SET fetched_at=?').run(new Date(Date.now()-40*3600000).toISOString());
 const d=await read();
 assert.match(reviewBlock(d.mappings[0],d.actor),/快照已过期/);
 assert.equal(warehouseWorklist(d,{tab:'reviews',filter:'pending'}).total,1);
 assert.equal(warehouseWorklist(d,{tab:'reviews',filter:'ready'}).total,0);
 await assert.rejects(approve(),/快照已过期/);
 f.sqlite.exec("UPDATE qianyi_snapshots SET payload_json='[]',count=0 WHERE kind='inventory'");
 const c=(await warehouseLedgerChecks(f.db,f.users.admin)).find(r=>r.key==='warehouse-source:'+s.key);
 assert.equal(c.sourceUrl,warehouseLink('reviews',m.id));
 assert.match(reviewBlock((await read()).mappings[0],d.actor),/未返回/);
 await assert.rejects(approve(),/未返回/);
 snap();
 assert.equal(warehouseWorklist(await read(),{tab:'reviews',filter:'ready'}).total,1);
 await approve();assert.equal((await read()).lots.length,1);
});

test('return handoff opens the exact receipt and leaves the inspection queue after QC',async t=>{
 const f=fixture();t.after(()=>f.sqlite.close());const receipt=await receiveLocal(f);
 const c=(await warehouseLedgerChecks(f.db,f.users.admin)).find(r=>r.key==='warehouse-return:'+receipt.id);
 assert.equal(c.sourceUrl,warehouseCaseLink('closure:'+c.key));
 const d=await readWarehouseLedger(f.db,f.users.admin);
 const target=warehouseTarget(new URL(c.sourceUrl,'https://example.test').search);
 const [r]=warehouseWorklist(d,target).rows;
 assert.equal(r.id,receipt.id);assert.equal(warehouseWorklist(d,{tab:'returns',filter:'inspection',search:'ID-TK主仓'}).total,1);
 await call(f,f.users.admin,{action:'returnInspect',id:r.id,version:r.version,passed:r.qty,evidence:'签收验货'});
 const after=await readWarehouseLedger(f.db,f.users.admin);
 assert.equal(warehouseWorklist(after,target).rows[0].status,'completed');
 assert.equal(warehouseWorklist(after,{tab:'returns',filter:'inspection'}).total,0);
 assert.ok(!(await warehouseLedgerChecks(f.db,f.users.admin)).some(item=>item.key===c.key));
});
