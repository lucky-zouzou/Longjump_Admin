import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readClosureCenter,mutateClosureCenter} from '../lib/closure-center.mjs';
import {updateAssignedCase,readAssignedCase,reconciliationTasks} from '../lib/reconciliation-work.mjs';
const future=()=>new Date(Date.now()+86400000).toISOString().slice(0,10);
function setup(t){const f=fixture();t.after(()=>f.sqlite.close());return f;}
const key='closure:balance:'+JSON.stringify(['印尼','TikTok','BAG-A']);
test('diagnosis reads do not write; owned followup is closed only by rechecking corrected source',async t=>{
 const f=setup(t);f.sqlite.prepare("UPDATE inventory_balances SET qty=-2 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();
 let r=await readClosureCenter(f.db,f.users.admin,{kind:'stock'});assert.equal(r.items.find(c=>c.key===key).version,0);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM reconciliation_cases').get().n,0);
 await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[key],version:r.version});r=await readClosureCenter(f.db,f.users.admin,{kind:'stock'});let c=r.items.find(c=>c.key===key);
 await mutateClosureCenter(f.db,f.users.admin,{action:'assign',items:[{key,version:c.version}],ownerId:f.users.supply.id,reviewDate:future(),evidence:'TEST check physical stock and original shipments'});
 let assigned=await readAssignedCase(f.db,f.users.supply,key);assert.equal(assigned.scope.sourceUrl,'/?page=inventory');await assert.rejects(updateAssignedCase(f.db,f.users.supply,{key,version:assigned.version,state:'resolved',reviewDate:future(),evidence:'TEST'}),/完成状态/);
 await updateAssignedCase(f.db,f.users.supply,{key,version:assigned.version,state:'recheck',reviewDate:future(),evidence:'TEST actual record corrected'});
 const old=await readClosureCenter(f.db,f.users.admin,{kind:'stock'});f.sqlite.prepare("UPDATE inventory_balances SET qty=10 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();
 await assert.rejects(mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[key],version:old.version}),/变化/);
 r=await readClosureCenter(f.db,f.users.admin,{kind:'stock'});assert.equal(r.items.find(c=>c.key===key).awaitingRecheck,true);
 await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[key],version:r.version});assigned=await readAssignedCase(f.db,f.users.supply,key);assert.equal(assigned.state,'resolved');assert.ok(assigned.events.some(e=>e.detail.sourceRecheck));assert.ok(assigned.events.some(e=>e.detail.evidence==='TEST actual record corrected'));
 // A later real discrepancy reopens the same task and keeps its accountable owner.
 f.sqlite.prepare("UPDATE inventory_balances SET qty=-3 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();r=await readClosureCenter(f.db,f.users.admin,{kind:'stock'});assert.equal(r.items.find(c=>c.key===key).sourceChanged,true);
 assert.equal((await reconciliationTasks(f.db,f.users.supply)).filter(t=>t.reconciliationKey===key).length,1);
 await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:[key],version:r.version});assigned=await readAssignedCase(f.db,f.users.supply,key);assert.equal(assigned.state,'open');
 f.sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(f.users.supply.id);
 const handoff=await readClosureCenter(f.db,f.users.admin,{kind:'handoff'});
 assert.equal(handoff.items.find(c=>c.key===key).ownerId,null);
 assert.ok(handoff.summary.handoff>0);
 assert.ok((await reconciliationTasks(f.db,f.users.admin)).some(t=>t.entity==='handoff'));
 await assert.rejects(readAssignedCase(f.db,f.users.supply,key),/授权/);
});
test('recheck only touches selected owned keys, cannot close unrelated ERP cases or hide read failure',async t=>{
 const f=setup(t);const r=await readClosureCenter(f.db,f.users.finance,{tier:'maintenance'});assert.ok(r.items.some(c=>c.kind==='warehouse'));
 await assert.rejects(mutateClosureCenter(f.db,f.users.finance,{action:'refresh',version:r.version,keys:['source:unknown']}),/来源/);
 await assert.rejects(mutateClosureCenter(f.db,f.users.finance,{action:'refresh',version:r.version,keys:['closure:invented']}),/变化/);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM reconciliation_cases').get().n,0);
 const one=r.items[0];await mutateClosureCenter(f.db,f.users.finance,{action:'refresh',version:r.version,keys:[one.key]});assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM reconciliation_cases').get().n,1);
 const before=f.sqlite.prepare('SELECT * FROM reconciliation_cases').all();await assert.rejects(mutateClosureCenter(f.db,f.users.finance,{action:'refresh',version:r.version,keys:[one.key]}),/变化/);assert.deepEqual(f.sqlite.prepare('SELECT * FROM reconciliation_cases').all(),before);
});
test('company diagnosis and assignment respect live role and finance scope',async t=>{
 const f=setup(t);await assert.rejects(readClosureCenter(f.db,f.users.supply),e=>e.status===403);
 f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,actor_id,reason,updated_at) VALUES(?,'scoped',?,'TEST',?)").run(f.users.finance.id,f.users.admin.id,new Date().toISOString());await assert.rejects(readClosureCenter(f.db,f.users.finance),e=>e.status===403);
 const r=await readClosureCenter(f.db,f.users.admin),c=r.items.find(c=>c.kind==='treasury');await mutateClosureCenter(f.db,f.users.admin,{action:'refresh',version:r.version,keys:[c.key]});
 await assert.rejects(mutateClosureCenter(f.db,f.users.admin,{action:'assign',items:[{key:c.key,version:1}],ownerId:f.users.supply.id,reviewDate:future(),evidence:'TEST'}),/岗位/);
});

test('failed source query never resolves a stored followup as an empty result',async t=>{
 const f=setup(t),at=new Date().toISOString();f.sqlite.prepare("INSERT INTO reconciliation_cases(case_key,kind,scope_json,source_version,issue,state,version,created_at,updated_at) VALUES('closure:appeal:old','appeal','{}','1','TEST awaiting proof','open',1,?,?)").run(at,at);
 const r=await readClosureCenter(f.db,f.users.admin),prepare=f.db.prepare;f.db.prepare=q=>q==='SELECT * FROM platform_appeals ORDER BY updated_at DESC'?{bind(){return this;},async all(){return {success:false,error:'test source failure'};}}:prepare(q);
 await assert.rejects(mutateClosureCenter(f.db,f.users.admin,{action:'refresh',keys:['closure:appeal:old'],version:r.version}),/读取失败/);
 assert.equal(f.sqlite.prepare("SELECT state FROM reconciliation_cases WHERE case_key='closure:appeal:old'").get().state,'open');
});
