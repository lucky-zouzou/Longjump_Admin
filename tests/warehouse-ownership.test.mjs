import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readWarehouseLedger,mutateWarehouseLedger,warehouseLedgerChecks} from '../lib/warehouse-ledger.mjs';
import {warehouseWorklist,warehouseTarget,warehouseCaseLink} from '../lib/warehouse-worklist.mjs';

function setup(t){
 const f=fixture();t.after(()=>f.sqlite.close());
 const {db,sqlite,users}=f;
 const read=()=>readWarehouseLedger(db,users.admin),checks=()=>warehouseLedgerChecks(db,users.admin);
 const post=(actor,p)=>mutateWarehouseLedger(db,actor,{operationId:crypto.randomUUID(),...p});
 const owner=async(code='CO',kind='company')=>(await post(users.finance,{action:'ownerCreate',code,name:'主体'+code,kind,evidence:'授权合同'})).id;
 const w={id:21,name:'真实海外仓',country:'ID',status:'UNLOCK'};
 let n=0;
 function sync({name=w.name,quantity=8,old=false}={}){
  const run='RULE-'+(++n),at=new Date(Date.now()-(old?38:0)*3600000).toISOString(),stock=['BAG-A','BAG-B'].map(sku=>({
   warehouseId:w.id,warehouse:name,sku,total:quantity+2,available:quantity,allocated:2,unavailable:0
  }));
  sqlite.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1").run(JSON.stringify([{id:String(w.id),name,site:'印尼',allocation:'shared'}]));
  sqlite.prepare("INSERT INTO qianyi_runs(id,status,started_at) VALUES(?,'success',?)").run(run,at);
  for(const [kind,payload]of [['warehouses',[{...w,name}]],['inventory',stock]])sqlite.prepare("INSERT INTO qianyi_snapshots VALUES(?,'all','2026-12-01','2026-12-01',?,?,?,?) ON CONFLICT(kind,scope) DO UPDATE SET payload_json=excluded.payload_json,count=excluded.count,fetched_at=excluded.fetched_at,run_id=excluded.run_id")
   .run(kind,JSON.stringify(payload),payload.length,at,run);
 }
 const slot=async(scope='exclusive')=>(await read()).rules.find(r=>r.scope===scope);
 const base=r=>({slotId:r.id,revision:r.revision,registry:r.registry});
 const propose=(r,ownerId,extras={})=>({action:'ruleSubmit',...base(r),ownerId,evidence:'原仓合同及适用清单',singleOwnerConfirmed:true,...extras});
 const review=(r,decision='approve')=>({action:'ruleReview',...base(r),id:r.pending.id,decision,reason:'核对原始依据'});
 return {...f,read,checks,post,sync,owner,slot,propose,review};
}

test('整仓核定与停用均需独立复核，保留原仓数量、真实批次缺口及操作轨迹',async t=>{
 const {read,checks,post,sync,owner,slot,propose,review,users,sqlite}=setup(t);sync();
 const co=await owner(),s=await slot();
 assert.equal((await checks()).filter(c=>c.kind==='warehouse'&&!c.scope.maintenance).length,0);
 await assert.rejects(post(users.supply,propose(s,co,{singleOwnerConfirmed:false})),/仅归/);
 await assert.rejects(post(users.sales,propose(s,co)),/无权/);
 const request=propose(s,co,{operationId:crypto.randomUUID()});
 const proposal=await post(users.admin,request);
 assert.equal((await post(users.admin,request)).replayed,true);
 await assert.rejects(post(users.supply,propose(s,co)),/变化/);
 const r=await slot(),check=(await checks()).find(c=>c.key.startsWith('warehouse-rule:'));
 assert.equal(check.scope.submitterId,users.admin.id);
 const target=warehouseTarget(new URL(warehouseCaseLink('closure:'+check.key),'https://example.test').search);
 assert.equal(warehouseWorklist(await read(),target).rows[0].id,r.id);
 await assert.rejects(post(users.admin,review(r)),/另一位/);
 await assert.rejects(post(users.supply,review(r)),/财务/);
 await post(users.finance,review(r));
 sync({quantity:4});
 const d=await read(),q=d.sources.filter(s=>s.kind==='qianyi');
 assert.equal(q.length,2);assert.equal(d.summary.counts.ownerOnly,2);
 assert.ok(q.every(s=>s.state==='ownerOnly'&&s.total===6&&s.ownerId===co&&s.maintenance));
 assert.equal(d.lots.length,0);assert.equal(d.summary.verifiedQty,0);
 assert.equal((await checks()).filter(c=>c.kind==='warehouse'&&!c.scope.maintenance).length,0);
 assert.throws(()=>sqlite.prepare("UPDATE warehouse_ownership_rules SET evidence='变更' WHERE id=?").run(proposal.id),/immutable/);
 await post(users.supply,propose(await slot(),'',{disable:true}));
 assert.equal((await read()).summary.counts.ownerOnly,2);
 await post(users.finance,review(await slot()));
 assert.equal((await read()).summary.counts.ownerOnly,0);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);
});

test('复核前仓名变化、整仓冲突及同步过期均不会套用旧货权',async t=>{
 const {read,checks,post,sync,owner,slot,propose,review,users}=setup(t);sync();
 const co=await owner(),other=await owner('SECOND');
 await post(users.supply,propose(await slot(),co));sync({name:'变更海外仓'});
 await assert.rejects(post(users.finance,review(await slot())),/仓库名称/);
 await post(users.finance,review(await slot(),'reject'));
 sync();await post(users.supply,propose(await slot(),co));await post(users.finance,review(await slot()));
 sync({old:true});
 const stale=await checks();
 assert.equal(stale.filter(c=>!c.scope.maintenance&&c.kind==='warehouse').length,1);
 assert.ok(stale.some(c=>c.key==='warehouse-snapshot'));
 assert.equal(stale.filter(c=>c.key.startsWith('warehouse-source:qianyi:')&&c.scope.maintenance).length,2);
 assert.equal((await read()).summary.counts.ownerOnly,0);
 sync();const s=(await read()).sources.find(x=>x.kind==='qianyi');
 const allocation={warehouseKey:s.warehouseKey,ownerId:other,lotCode:'已核实-002',available:s.available,reserved:s.reserved};
 const m=await post(users.supply,{action:'mappingSubmit',sourceKey:s.key,fingerprint:s.fingerprint,allocations:[allocation],evidence:'真实批次映射'});
 assert.equal((await read()).summary.counts.ownerOnly,0);
 await post(users.finance,{action:'mappingReview',id:m.id,decision:'approve',reason:'校验货权'});
 assert.match((await slot()).activeIssue,/冲突/);
 assert.equal((await checks()).filter(c=>c.key.startsWith('warehouse-rule:')).length,1);
 assert.equal((await read()).lots[0].ownerId,other);
});

test('真实生产批次自动沿用，历史库存及另一类货权不冒充已核定公司资产',async t=>{
 const {read,checks,post,owner,slot,propose,review,users,sqlite}=setup(t);
 sqlite.exec("INSERT INTO business_partners(id,type,code,name,created_at,updated_at) VALUES('F','factory','F','甲工厂','2026-01-01','2026-01-01')");
 const lot=sqlite.prepare("INSERT INTO factory_stock_lots(id,factory_id,sku,batch_no,owner,quality,qty,reserved_qty,source_ref,evidence,counted_at,created_at,updated_at) VALUES(?,'F','BAG-A',?,?,'passed',10,2,'物料单','已核实','2026-12-01','2026-12-01','2026-12-01')");
 lot.run('ZERO','U-000','unknown');lot.run('INCOMPLETE','IMPORTED-1','company');
 sqlite.exec("UPDATE factory_stock_lots SET reserved_qty=0,qty=0 WHERE id='ZERO';UPDATE factory_stock_lots SET evidence='' WHERE id='INCOMPLETE'");
 lot.run('REAL','P-123','company');lot.run('LEGACY','历史库存','company');lot.run('VENDOR','V-100','vendor');lot.run('UNKNOWN','U-100','unknown');
 const co=await owner(),scope=await slot('company');
 await assert.rejects(post(users.supply,propose(scope,await owner('OTHER','supplier'))),/类别/);
 await post(users.supply,propose(scope,co));await post(users.finance,review(await slot('company')));
 const d=await read();
 assert.equal(d.summary.verifiedQty,10);assert.equal(d.lots.length,1);
 assert.equal(d.lots[0].lotCode,'P-123');assert.equal(d.lots[0].reserved,2);
 const history=d.sources.find(s=>s.key==='factory:LEGACY');
 assert.equal(history.history,true);assert.equal(history.state,'ownerOnly');
 await assert.rejects(post(users.supply,{action:'mappingSubmit',sourceKey:history.key,fingerprint:history.fingerprint,
  allocations:[{warehouseKey:history.warehouseKey,ownerId:co,lotCode:'历史库存',available:8,reserved:2}],evidence:'无批次'}),/实际批次/);
 assert.equal(d.sources.find(s=>s.key==='factory:VENDOR').ownerId,undefined);
 assert.ok((await checks()).some(c=>c.key==='warehouse-source:factory:UNKNOWN'&&!c.maintenance&&c.scope.blocking));
 assert.equal(warehouseWorklist(d,{tab:'sources',filter:'history',warehouse:'factory:F'}).total,2);
 assert.equal(d.sources.find(s=>s.key==='factory:ZERO').state,'empty');
 assert.ok(!(await checks()).some(c=>c.key.endsWith('factory:ZERO')));
 sqlite.exec("UPDATE factory_stock_lots SET qty=6 WHERE id='REAL'");
 assert.equal((await read()).summary.verifiedQty,6);
});

test('已分仓的混合货权按实际批次保留，其他未分配商品只生成一个仓库提醒',async t=>{
 const {read,checks,post,sync,owner,propose,slot,users}=setup(t);sync();
 const co=await owner(),supplier=await owner('SECOND','supplier');
 const source=(await read()).sources.find(s=>s.kind==='qianyi');
 const allocation={warehouseKey:source.warehouseKey,available:4,reserved:1};
 const {id}=await post(users.supply,{action:'mappingSubmit',sourceKey:source.key,fingerprint:source.fingerprint,
  allocations:[{...allocation,lotCode:'A1',ownerId:co},{...allocation,lotCode:'B1',ownerId:supplier}],evidence:'实际仓单及分户凭据'});
 await post(users.finance,{action:'mappingReview',id,decision:'approve',reason:'核验仓单'});
 const r=await slot(),q=(await checks()).filter(c=>c.kind==='warehouse'&&!c.maintenance);
 assert.equal(q.length,1);assert.match(q[0].issue,/混合货权.*1 项/);
 await assert.rejects(post(users.supply,propose(r,co)),/多个货权主体/);
 assert.equal((await read()).summary.verifiedQty,10);
});

function storedCase(f,key,kind,scope,state,review='2026-12-01'){
 f.sqlite.prepare(`INSERT INTO reconciliation_cases(case_key,kind,scope_json,source_version,issue,state,owner_id,review_date,created_at,updated_at)
  VALUES (?,?,?,'1','核对原单',?,?,?,?,?)`).run(key,kind,JSON.stringify(scope),state,f.users.supply.id,review,review,review);
}

test('实收、待检、千易复核按人隔离，旧版无人员信息的任务动态识别并提醒转派',async t=>{
 const f=setup(t),{sqlite,owner,users,checks,db}=f;
 const {caseCoverage,assignCases,readAssignedCase,reconciliationTasks,reconciliationToday}=await import('../lib/reconciliation-work.mjs');
 const co=await owner(),scope={site:'印尼',channel:'TikTok',sku:'BAG-A'};
 const receipt=(id,actor,status)=>sqlite.prepare(`INSERT INTO warehouse_return_receipts(id,reference,source_key,source_json,source_kind,source_id,
  site,channel,sku,owner_id,warehouse_key,lot_code,mode,qty,business_date,evidence,actor_id,created_at,updated_at,status)
  VALUES(?,?,?,'{}','erp',?,'印尼','TikTok','BAG-A',?,'qianyi:21','LOT-1','qianyi',1,'2026-12-01','实收单',?,'2026-12-01','2026-12-01',?)`).run(id,id,id,id,co,actor,status);
 receipt('A',users.supply.id,'inspection');receipt('B',users.supply2.id,'external_pending');
 sqlite.prepare("INSERT INTO warehouse_return_events VALUES('e','B','inspect','2026-12-01','{}',?,'2026-12-01')").run(users.supply.id);
 const ka='closure:warehouse-return:A',kb='closure:warehouse-return:B';
 storedCase(f,ka,'warehouse',scope,'working');storedCase(f,kb,'warehouse',scope,'working');
 const old=sqlite.prepare('SELECT * FROM reconciliation_cases').all();
 const {candidates,invalid}=await caseCoverage(db,old);
 assert.deepEqual([...invalid].sort(),[ka,kb]);
 const returns=(await checks()).filter(c=>c.key.startsWith('warehouse-return:'));
 assert.equal(returns.length,2);
 const ids=key=>candidates('warehouse',returns.find(c=>'closure:'+c.key===key).scope,key);
 assert.deepEqual((await ids(ka)).sort(),[users.admin.id,users.supply2.id].sort());
 assert.deepEqual(await ids(kb),[users.admin.id]);
 await assert.rejects(readAssignedCase(db,users.supply,kb),/授权/);
 assert.ok((await reconciliationTasks(db,users.admin)).some(c=>c.entity==='handoff'));
 await assert.rejects(assignCases(db,users.admin,{items:[{key:kb,version:1}],ownerId:users.finance.id,reviewDate:reconciliationToday(),evidence:'核对实际入库'}),/岗位/);
 await assignCases(db,users.admin,{items:[{key:kb,version:1}],ownerId:users.admin.id,reviewDate:reconciliationToday(),evidence:'核对实际入库'});
 assert.equal((await readAssignedCase(db,users.admin,kb)).key,kb);
});

test('同组库存已复发的历史记录不会占用尚可继续跟进的当前任务入口',async t=>{
 const f=setup(t),{sqlite,users,db}=f;
 const {reconciliationTasks,readAssignedCase}=await import('../lib/reconciliation-work.mjs');
 const scope={site:'印尼',sku:'BAG-A'};
 const old='closure:balance:'+JSON.stringify(['印尼','TikTok','BAG-A']);
 storedCase(f,old,'stock',{...scope,channel:'TikTok'},'resolved');
 storedCase(f,'LIVE','stock',scope,'working','2026-12-03');
 sqlite.exec("UPDATE inventory_balances SET qty=-1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");
 const tasks=await reconciliationTasks(db,users.supply);
 assert.equal(tasks.length,1);assert.equal(tasks[0].reconciliationKey,'LIVE');
 assert.deepEqual((await readAssignedCase(db,users.supply,'LIVE')).related.map(r=>r.key),[old]);
});
