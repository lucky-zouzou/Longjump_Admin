import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {saveBusinessDirectory,syncDirectoryAssignments,directoryAt,directoryContext} from '../lib/business-directory.mjs';
import {readErpReconciliation} from '../lib/erp-reconciliation.mjs';
import {qianyiShopDirectory,shopGuard} from '../lib/qianyi-shops.mjs';

const day='2026-11-01';
function setup(t){const f=fixture();t.after(()=>f.sqlite.close());
 f.add=(id,active=1)=>f.sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)').run(id,'TEST '+id,'马来西亚','Shopee','MYR',active,'NORMAL',day);
 f.add('A');f.add('B');f.add('C');f.add('D',0);
 f.assign=(id,user)=>f.sqlite.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)').run(id,user,'TEST',f.users.admin.id,day);
 f.save=(version,shops,extra={})=>saveBusinessDirectory(f.db,f.users.admin,{version,effectiveDate:day,evidence:'TEST reviewed shops; others remain pending',shops,...extra});
 f.read=()=>readErpReconciliation(f.db,f.users.admin,{view:'directory',from:day,to:day});
 f.snapshot=()=>JSON.parse(f.sqlite.prepare('SELECT payload_json FROM business_directory_versions ORDER BY revision DESC LIMIT 1').get().payload_json);
 return f;
}
test('confirmed shops save alongside pending shops without changing their effective state or access',async t=>{
 const f=setup(t);f.assign('B',f.users.malaysia.id);
 const assignments=()=>f.sqlite.prepare('SELECT * FROM operator_shop_assignments ORDER BY shop_id').all(),before=assignments();
 await f.save(0,[{id:'A',operating:true,ownerId:f.users.indonesia.id},{id:'B',operating:null,ownerId:f.users.indonesia.id},{id:'C',operating:null},{id:'D',operating:false}]);
 assert.deepEqual(assignments(),before);
 assert.equal(f.snapshot().find(s=>s.id==='B').ownerId,f.users.malaysia.id);
 assert.equal(f.snapshot().find(s=>s.id==='C').ownerId,null);
 const ui=await f.read();assert.equal(ui.version,1);assert.equal(ui.approved.find(s=>s.id==='A').operating,true);assert.equal(ui.approved.find(s=>s.id==='B').operating,null);assert.equal(ui.current.find(s=>s.id==='C').operating,null);
 const scope=directoryAt(await directoryContext(f.db,day),day);assert.equal(scope.verified,false);assert.equal(scope.pending,2);assert.deepEqual(scope.shops.map(s=>s.id),['A','B','C']);
 const shops=await qianyiShopDirectory(f.db,{day});assert.deepEqual(shops.filter(s=>s.active).map(s=>s.id),['A','B','C']);
 for(const s of shops){const g=shopGuard(s);assert.equal((await f.db.prepare('SELECT '+g.sql+' ok').bind(...g.args).first()).ok,s.active);}
 const synced=await syncDirectoryAssignments(f.db,f.users.admin,{version:1,evidence:'TEST only approved owners'});assert.equal(synced.count,1);
 assert.equal(assignments().find(a=>a.shop_id==='B').user_id,f.users.malaysia.id);assert.equal(assignments().some(a=>a.shop_id==='C'),false);
 assert.equal(assignments().find(a=>a.shop_id==='A').user_id,f.users.indonesia.id);
});
test('pending keeps a previously excluded shop excluded and never enables a newly discovered shop',async t=>{
 const f=setup(t);await f.save(0,['A','B','C','D'].map(id=>({id,operating:false})));
 f.add('E');await f.save(1,[{id:'A',operating:true,ownerId:f.users.malaysia.id},...['B','C','D','E'].map(id=>({id,operating:null,ownerId:f.users.indonesia.id}))]);
 assert.deepEqual((await qianyiShopDirectory(f.db,{day,activeOnly:true})).map(s=>s.id),['A']);
 assert.equal(f.snapshot().find(s=>s.id==='E').operating,false);assert.equal(f.snapshot().find(s=>s.id==='B').operating,false);
 const ui=await f.read();assert(ui.approved.filter(s=>s.id!=='A').every(s=>s.operating===null));
});
test('pending uses the version effective on the requested date and keeps prior confirmed owner',async t=>{
 const f=setup(t),closed=['B','C','D'].map(id=>({id,operating:false}));
 await f.save(0,[{id:'A',operating:true,ownerId:f.users.malaysia.id},...closed]);
 await f.save(1,[{id:'A',operating:false},...closed],{effectiveDate:'2099-01-01'});
 await f.save(2,[{id:'A',operating:null,ownerId:f.users.indonesia.id},...closed],{effectiveDate:'2026-11-02'});
 assert.equal(f.snapshot().find(s=>s.id==='A').operating,true);assert.equal(f.snapshot().find(s=>s.id==='A').ownerId,f.users.malaysia.id);
 assert.equal((await f.read()).approved.find(s=>s.id==='A').operating,null);
 await f.save(3,[{id:'A',operating:true,ownerId:f.users.indonesia.id},...closed],{effectiveDate:'2026-11-03'});
 assert.equal(f.snapshot().find(s=>s.id==='A').reviewStatus,undefined);
 assert.equal(directoryAt(await directoryContext(f.db,'2026-11-03'),'2026-11-03').verified,true);
});
test('missing owners, malformed states, blank evidence and stale versions still reject atomically',async t=>{
 const f=setup(t),pending=['B','C','D'].map(id=>({id,operating:null}));
 await assert.rejects(f.save(0,[{id:'A',operating:true},...pending]),/TEST A.*负责人/);
 await assert.rejects(f.save(0,[{id:'A',operating:'yes'},...pending]),/经营状态/);
 await assert.rejects(f.save(0,[{id:'A',operating:null},...pending],{evidence:'   '}),/依据/);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM business_directory_versions').get().n,0);
 await f.save(0,[{id:'A',operating:true,ownerId:f.users.malaysia.id},...pending]);
 await assert.rejects(f.save(0,[{id:'A',operating:false},...pending]),e=>e.status===409);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM business_directory_versions').get().n,1);
});
