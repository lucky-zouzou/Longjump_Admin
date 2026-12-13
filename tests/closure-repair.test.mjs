import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {refreshCase} from '../server/erp-evidence.mjs';
import {assignCases,readAssignedCase,updateAssignedCase,reconciliationTasks} from '../lib/reconciliation-work.mjs';
import {mutateStoreCosts,readStoreCosts,storeCostSources,storeCostSummary} from '../lib/store-cost-statements.mjs';
import {saveBusinessDirectory,syncDirectoryAssignments} from '../lib/business-directory.mjs';
import {operatorWorkspaces,operatorWorkspaceActor} from '../lib/operator-workspace.mjs';
import {previewOperatorShops,importOperatorShops} from '../lib/operator-shop-import.mjs';
import {createFinanceSnapshot} from '../lib/finance-ledger.mjs';
const tomorrow=()=>new Date(Date.now()+86400000).toISOString().slice(0,10);
function setup(t){const f=fixture();t.after(()=>f.sqlite.close());return f;}
function shop(f,id='A',site='马来西亚',name='TEST shop'){f.sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)').run(id,name,site,'Shopee','MYR',1,'NORMAL','2026-12-01');}
function issue(f,key='STOCK',kind='stock',scope={site:'印尼',sku:'BAG-A'}){refreshCase(f.sqlite,{key,kind,scope,sourceVersion:'v1',issue:'TEST source discrepancy',at:new Date().toISOString()});}
const assignment=(f,keys,owner=f.users.supply)=>({items:keys.map(key=>({key,version:1})),ownerId:owner.id,reviewDate:tomorrow(),evidence:'TEST cross-check original source'});
test('batch assignment enters only owner tasks, independent owner followup cannot force-close and source recheck closes',async t=>{
 const f=setup(t);issue(f);issue(f,'STOCK2');const p=assignment(f,['STOCK','STOCK2']);await assignCases(f.db,f.users.finance,p);
 const assigned=await reconciliationTasks(f.db,f.users.supply);
 assert.equal(assigned.length,1);assert.match(assigned[0].title,/2 条关联记录/);
 assert.deepEqual((await readAssignedCase(f.db,f.users.supply,'STOCK')).related.map(r=>r.key),['STOCK2']);
 assert.equal((await reconciliationTasks(f.db,f.users.supply2)).length,0);
 await assert.rejects(readAssignedCase(f.db,f.users.supply2,'STOCK'),e=>e.status===403);
 await updateAssignedCase(f.db,f.users.supply,{key:'STOCK',version:2,state:'recheck',reviewDate:tomorrow(),evidence:'TEST matched ERP outbound REF-1'});
 assert.equal((await readAssignedCase(f.db,f.users.supply,'STOCK')).state,'recheck');
 await assert.rejects(updateAssignedCase(f.db,f.users.supply,{key:'STOCK',version:3,state:'resolved'}),/源数据/);
 refreshCase(f.sqlite,{key:'STOCK',kind:'stock',scope:{site:'印尼',sku:'BAG-A'},sourceVersion:'v2',issue:'',at:new Date().toISOString()});
 assert.equal((await reconciliationTasks(f.db,f.users.supply)).length,1);
});
test('batch validation rejects whole selection if stale, cross-role, scoped finance, or cross-workspace',async t=>{
 const f=setup(t);issue(f);issue(f,'OTHER');await assert.rejects(assignCases(f.db,f.users.finance,{...assignment(f,['STOCK','OTHER']),items:[{key:'STOCK',version:1},{key:'OTHER',version:5}]}),e=>e.status===409);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM reconciliation_cases WHERE owner_id IS NOT NULL").get().n,0);
 issue(f,'DAY','daily',{site:'马来西亚',channel:'TikTok'});await assert.rejects(assignCases(f.db,f.users.finance,assignment(f,['DAY'],f.users.indonesia)),/工作区/);
 await assert.rejects(assignCases(f.db,f.users.finance,assignment(f,['DAY'])),/岗位/);
 f.sqlite.prepare("INSERT INTO finance_access_modes VALUES(?,'scoped',?,'TEST',?)").run(f.users.finance.id,f.users.admin.id,new Date().toISOString());
 await assert.rejects(assignCases(f.db,f.users.finance,assignment(f,['STOCK'])),e=>e.status===403);
 await assert.rejects(assignCases(f.db,f.users.admin,assignment(f,['STOCK'],f.users.finance)),/岗位/);
});
const cost=(extra={})=>({action:'costStatementSave',revision:0,shopId:'A',category:'ads',from:'2026-11-01',to:'2026-11-02',currency:'MYR',amount:12.34,reference:'ADS-TEST-1',evidence:'TEST complete consumption, no top-up',confirmed:true,...extra});
test('actual expense statements need independent review, exact coverage and FX; zero stays explicit and no cash is created',async t=>{
 const f=setup(t);shop(f);const r=await mutateStoreCosts(f.db,f.users.finance,cost()),days=['2026-11-01','2026-11-02'],rates={MYR:{rate:1.5}};
 const summary=async(a='A',cat='ads',from=days[0],to=days[1],expected=days,fx=rates)=>storeCostSummary(await storeCostSources(f.db,from,to),a,cat,from,to,expected,fx);
 assert.equal((await summary()).value,null);
 await assert.rejects(mutateStoreCosts(f.db,f.users.finance,{action:'costStatementReview',key:r.key,revision:1,evidence:'TEST self review'}),/另一位/);
 await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:r.key,revision:1,evidence:'TEST reviewed source'});
 assert.equal((await summary()).value,1851);assert.equal((await summary('A','ads',days[0],days[1],days,{})).value,null);
 assert.equal((await summary('A','ads',days[0],days[0],[days[0]])).value,null);assert.equal((await summary('A','ads',days[0],'2026-11-03',[...days,'2026-11-03'])).value,null);
 assert.equal((await summary('other')).value,null);
 const zero=await mutateStoreCosts(f.db,f.users.finance,cost({category:'warehouse',amount:0}));await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:zero.key,revision:1,evidence:'TEST zero invoice confirmed'});assert.equal((await summary('A','warehouse')).value,0);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,0);
});
test('expense overlaps and replay are rejected; correction withdraws prior review and retains append-only history',async t=>{
 const f=setup(t);shop(f);const r=await mutateStoreCosts(f.db,f.users.finance,cost());
 await assert.rejects(mutateStoreCosts(f.db,f.users.finance,cost({to:'2026-11-03'})),/重叠/);
 await assert.rejects(mutateStoreCosts(f.db,f.users.finance,cost({amount:''})),/缺失/);
 await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:r.key,revision:1,evidence:'TEST verified'});
 await assert.rejects(mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:r.key,revision:1,evidence:'TEST replay'}),e=>e.status===409);
 await mutateStoreCosts(f.db,f.users.finance,cost({key:r.key,revision:2,amount:15}));
 const rows=await storeCostSources(f.db,'2026-11-01','2026-11-02');assert.equal(rows.length,1);assert.equal(rows[0].status,'pending');assert.equal(rows[0].amount_minor,1500);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM store_cost_statements').get().n,3);assert.throws(()=>f.sqlite.prepare('DELETE FROM store_cost_statements').run(),/immutable/);
});
test('operating cost source cannot be written/read by operators or scoped finance; closed periods block changes',async t=>{
 const f=setup(t);shop(f);await assert.rejects(mutateStoreCosts(f.db,f.users.malaysia,cost()),e=>e.status===403);await assert.rejects(readStoreCosts(f.db,f.users.malaysia,{from:'2026-11-01',to:'2026-11-02'}),e=>e.status===403);
 f.sqlite.prepare("INSERT INTO finance_period_events VALUES('closed','2026-11',1,'closed','{}','TEST',?,'2026-12-01')").run(f.users.admin.id);
 await assert.rejects(mutateStoreCosts(f.db,f.users.finance,cost()),e=>e.status===409);
});
test('competing overlapping statements and revoked case owner cannot partially commit',async t=>{
 const f=setup(t);shop(f);const realBatch=f.db.batch;let injected=false;
 f.db.batch=async statements=>{if(!injected){injected=true;f.db.batch=realBatch;await mutateStoreCosts(f.db,f.users.admin,cost({amount:20,reference:'TEST competing statement'}));}return realBatch(statements);};
 await assert.rejects(mutateStoreCosts(f.db,f.users.finance,cost()),e=>e.status===409);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM store_cost_statements').get().n,1);
 issue(f);f.db.batch=async statements=>{f.sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(f.users.supply.id);return realBatch(statements);};
 await assert.rejects(assignCases(f.db,f.users.admin,assignment(f,['STOCK'])),e=>e.status===409);
 assert.equal(f.sqlite.prepare("SELECT owner_id FROM reconciliation_cases WHERE case_key='STOCK'").get().owner_id,null);
});
test('central close snapshot includes pending store expense review and the immutable evidence',async t=>{
 const f=setup(t);shop(f);await mutateStoreCosts(f.db,f.users.finance,cost());
 const snapshot=await createFinanceSnapshot(f.db,f.users.finance,'2026-11');
 assert.equal(snapshot.quality.checks.find(c=>c.key==='店铺实际费用待独立复核').count,1);
 assert.equal(snapshot.storeCosts[0].source_reference,'ADS-TEST-1');
});
test('directory access sync uses effective version, leaves account identities intact, and stopped business shop revokes added workspace',async t=>{
 const f=setup(t);shop(f,'A','马来西亚');shop(f,'B','印尼');const before=f.sqlite.prepare('SELECT * FROM users ORDER BY id').all();
 await saveBusinessDirectory(f.db,f.users.admin,{version:0,effectiveDate:'2026-11-01',evidence:'TEST known operating shops',shops:[{id:'A',operating:true,ownerId:f.users.indonesia.id},{id:'B',operating:false}]});
 await syncDirectoryAssignments(f.db,f.users.admin,{version:1,evidence:'TEST approved access'});
 assert.ok((await operatorWorkspaces(f.db,f.users.indonesia)).workspaces.some(w=>w.site==='马来西亚'&&w.channel==='Shopee'));
 await saveBusinessDirectory(f.db,f.users.admin,{version:1,effectiveDate:'2026-11-02',evidence:'TEST pause store',shops:[{id:'A',operating:false},{id:'B',operating:false}]});
 assert.equal((await operatorWorkspaces(f.db,f.users.indonesia)).workspaces.length,1);
 await assert.rejects(operatorWorkspaceActor(f.db,f.users.indonesia,{site:'马来西亚',channel:'Shopee'}),e=>e.status===403);
 assert.deepEqual(f.sqlite.prepare('SELECT * FROM users ORDER BY id').all(),before);
 await saveBusinessDirectory(f.db,f.users.admin,{version:2,effectiveDate:'2099-01-01',evidence:'TEST future handover',shops:[{id:'A',operating:true,ownerId:f.users.malaysia.id},{id:'B',operating:false}]});
 await assert.rejects(syncDirectoryAssignments(f.db,f.users.admin,{version:3,evidence:'TEST too early'}),e=>e.status===409);
});
test('confirmed MH-SH002 maps only unique active Malaysia Shopee, no MH-SH004 or fuzzy matches',async t=>{
 const f=setup(t);f.sqlite.prepare("UPDATE users SET name='刘清' WHERE id='my-ops'").run();shop(f,'A','马来西亚','MH-SH002-Shopee-马来本土店&');shop(f,'B','马来西亚','MH-SH004-Shopee-马来');f.sqlite.prepare("UPDATE qianyi_shops SET active=0 WHERE id='B'").run();
 let p=await previewOperatorShops(f.db,f.users.admin);assert.equal(p.rows.find(r=>r.erpShopCode==='MH-SH002').shopId,'A');await importOperatorShops(f.db,f.users.admin,p);
 assert.equal(f.sqlite.prepare("SELECT user_id FROM operator_shop_assignments WHERE shop_id='A'").get().user_id,'my-ops');
 shop(f,'C','马来西亚','MH-SH002-duplicate');p=await previewOperatorShops(f.db,f.users.admin);assert.equal(p.rows.find(r=>r.erpShopCode==='MH-SH002').status,'unmatched');
});
