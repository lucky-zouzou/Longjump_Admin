import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {workplaceFixture} from './workplace-fixture.mjs';
import {operatorShopRoster} from '../lib/operator-shop-roster.mjs';
import {previewOperatorShops,importOperatorShops} from '../lib/operator-shop-import.mjs';
import {operatorWorkspaceActor,operatorWorkspaces,operatorShopDirectory,personalActor,parseWorkspace} from '../lib/operator-workspace.mjs';
import {workspaceFetch,encodeWorkspace} from '../lib/operator-workspace-client.mjs';
import {atomicBatch,guardStatement} from '../lib/atomic.mjs';
import {readChannelTransfers} from '../lib/channel-stock-transfers.mjs';
import {mutateExpense,readExpenses,expenseRequest} from '../lib/finance-workbench.mjs';
import {creatorActor,canCreatorScope} from '../lib/creator-policy.mjs';
import {mutateCreator,readCreators} from '../lib/creators.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBackup,restoreBackup} from '../server/backup.mjs';
import {openDatabase,fileBucket} from '../server/storage.mjs';
function shop(f,id,name,site='印尼',channel='TikTok',active=1){f.sqlite.prepare('INSERT INTO qianyi_shops(id,name,site,channel,currency,active,auth_status,seen_at) VALUES(?,?,?,?,?,?,?,?)').run(id,name,site,channel,'CNY',active,'UNLOCK','2026-12-05');}
function assign(f,id,user){f.sqlite.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)').run(id,user,'TEST',f.users.admin.id,'2026-12-05');}
test('roster includes only the 15 operating Shopee/TikTok shops; latest user instructions take precedence',()=>{
 assert.equal(operatorShopRoster.length,15);assert.equal(new Set(operatorShopRoster.map(r=>r.name)).size,15);
 assert.deepEqual(operatorShopRoster.filter(r=>r.site==='印尼'&&r.owner==='郑少军').map(r=>r.name.split('-Shopee')[0]),['SHH-004','SHL-004','SH-008']);
 assert.ok(operatorShopRoster.filter(r=>r.site==='菲律宾'&&r.channel==='TikTok').every(r=>r.owner==='高源'));
 assert.equal(operatorShopRoster.filter(r=>r.owner==='陈莹').length,1);
});
test('import requires exact country/platform/name, skips stopped and ambiguous shops, never edits logins',async()=>{
 const f=fixture();try{
  f.sqlite.prepare("UPDATE users SET name='谭雪' WHERE id='id-ops'").run();
  const roster=operatorShopRoster.filter(r=>r.owner==='谭雪');
  shop(f,'A',roster[0].name);shop(f,'B',roster[1].name,'印尼','TikTok',0);
  shop(f,'C',roster[2].name,'马来西亚');shop(f,'D',roster[2].name,'马来西亚');
  shop(f,'E','NOT IN WORKBOOK');shop(f,'wrong',roster[0].name,'泰国');
  const before=f.sqlite.prepare('SELECT * FROM users ORDER BY id').all(),p=await previewOperatorShops(f.db,f.users.admin);
  assert.deepEqual(p.rows.filter(r=>r.status==='ready').map(r=>r.shopId),['A']);
  const result=await importOperatorShops(f.db,f.users.admin,p);assert.equal(result.imported,1);
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM users ORDER BY id').all(),before);
  assert.deepEqual(f.sqlite.prepare('SELECT shop_id,user_id FROM operator_shop_assignments').all().map(r=>({...r})),[{shop_id:'A',user_id:'id-ops'}]);
  assert.equal((await importOperatorShops(f.db,f.users.admin,await previewOperatorShops(f.db,f.users.admin))).imported,0);
  await assert.rejects(previewOperatorShops(f.db,f.users.indonesia),e=>e.status===403);
 }finally{f.sqlite.close();}
});
test('a shop stopped after preview cannot be imported; concurrent ownership changes invalidate token',async()=>{
 const f=fixture();try{
  f.sqlite.prepare("UPDATE users SET name='谭雪' WHERE id='id-ops'").run();shop(f,'A',operatorShopRoster.find(r=>r.owner==='谭雪').name);
  const p=await previewOperatorShops(f.db,f.users.admin);f.sqlite.prepare("UPDATE qianyi_shops SET active=0 WHERE id='A'").run();
  await assert.rejects(importOperatorShops(f.db,f.users.admin,p),e=>e.status===409);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM operator_shop_assignments').get().n,0);
 }finally{f.sqlite.close();}
});
test('workspace switch preserves identity and home organization; forged countries and live revocations fail',async()=>{
 const f=fixture();try{
  shop(f,'MY','MY store','马来西亚');assign(f,'MY','id-ops');
  const switched=await operatorWorkspaceActor(f.db,f.users.indonesia,{site:'马来西亚',channel:'TikTok'});
  assert.equal(switched.id,'id-ops');assert.equal(switched.homeSite,'印尼');assert.equal(personalActor(switched).site,'印尼');
  assert.equal((await operatorWorkspaces(f.db,f.users.indonesia)).workspaces.length,2);
  assert.equal((await readChannelTransfers(f.db,switched)).site,'马来西亚');
  await assert.rejects(operatorWorkspaceActor(f.db,f.users.indonesia,{site:'马来西亚',channel:'Shopee'}),e=>e.status===403);
  const pending=guardStatement(f.db,switched,'TEST scope','1=1');f.sqlite.prepare("UPDATE qianyi_shops SET active=0 WHERE id='MY'").run();
  await assert.rejects(atomicBatch(f.db,[pending]),e=>e.status===409);
  await assert.rejects(operatorWorkspaceActor(f.db,switched),e=>e.status===403);
  assert.equal((await operatorWorkspaceActor(f.db,f.users.indonesia,null)).site,'印尼');
  f.sqlite.prepare("UPDATE users SET active=0 WHERE id='id-ops'").run();await assert.rejects(operatorWorkspaces(f.db,f.users.indonesia),e=>e.status===403);
 }finally{f.sqlite.close();}
});
test('two operators share a country but see only their assigned active shop choices; unassigned legacy account still works',async()=>{
 const f=fixture();try{
  shop(f,'mine','MY','印尼');shop(f,'other','OTHER','印尼');shop(f,'stopped','STOPPED','印尼','TikTok',0);
  assign(f,'mine','id-ops');assign(f,'stopped','id-ops');assign(f,'other','my-ops');
  assert.deepEqual((await operatorShopDirectory(f.db,f.users.indonesia)).map(s=>s.id),['mine']);
  const other=await operatorWorkspaceActor(f.db,f.users.malaysia,{site:'印尼',channel:'TikTok'});
  assert.deepEqual((await operatorShopDirectory(f.db,other)).map(s=>s.id),['other']);
  assert.equal((await operatorWorkspaceActor(f.db,f.users.malaysia,null)).site,'马来西亚');
 }finally{f.sqlite.close();}
});
test('cross-country advertising keeps the same requester and home approval chain, with destination shop/country in finance',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-23T05:00:00Z')});
 const f=await workplaceFixture();try{
  shop(f,'MY','MY store','马来西亚');shop(f,'MY-OTHER','Another owner','马来西亚');assign(f,'MY','id-ops');
  const a=await operatorWorkspaceActor(f.db,f.users.indonesia,{site:'马来西亚',channel:'TikTok'});
  const p={action:'advertisingCreate',operationId:crypto.randomUUID(),site:'马来西亚',channel:'TikTok',shopId:'MY',startDate:'2026-11-24',endDate:'2026-11-30',currency:'CNY',amount:100,adAccount:'TEST',purpose:'TEST campaign'};
  const id=(await mutateExpense(f.db,a,p)).id,r=await expenseRequest(f.db,id);
  assert.equal(r.user_id,'id-ops');assert.equal(r.unit_id,'ID');assert.equal(r.data.unit.site,'印尼');assert.equal(r.data.site,'马来西亚');assert.equal(r.data.shopId,'MY');
  await assert.rejects(mutateExpense(f.db,a,{...p,operationId:crypto.randomUUID(),shopId:'MY-OTHER'}));
  await f.change(f.users.manager,id,'managerApprove');await f.change(f.users.finance,id,'advertisingApprove',{approvedAmount:80});
  assert.equal((await readExpenses(f.db,a,{month:'2026-11'})).requests.length,1);
  assert.equal((await readExpenses(f.db,f.users.indonesia,{month:'2026-11'})).requests.length,0);
  const finance=await readExpenses(f.db,f.users.finance,{month:'2026-11'});assert.equal(finance.budgetSummary[0].site,'马来西亚');
 }finally{f.sqlite.close();}
});
test('tab scope is captured per request; same-origin headers and Request properties survive, external requests untouched',async()=>{
 const sent=[],original=async(input,init)=>{sent.push({input,init});return new Response('{}');};
 const my={site:'马来西亚',channel:'TikTok'},id={site:'印尼',channel:'Shopee'};
 const tabA=workspaceFetch(original,'https://admin.example',my),tabB=workspaceFetch(original,'https://admin.example',id);
 const r=new Request('https://admin.example/api/system',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 await tabA(r);await tabB('/api/system');await tabA('https://outside.example/api/read');
 assert.equal(parseWorkspace(sent[0].init.headers.get('x-loongjump-workspace')).site,'马来西亚');assert.equal(sent[0].input.method,'POST');assert.equal(sent[0].init.headers.get('content-type'),'application/json');
 assert.deepEqual(parseWorkspace(sent[1].init.headers.get('x-loongjump-workspace')),id);assert.equal(sent[2].init,undefined);
 assert.throws(()=>parseWorkspace('%notjson'));assert.deepEqual(parseWorkspace(encodeWorkspace(my)),my);
});
test('managed creator access follows exact assigned shops; legacy collaborators retain explicit access',async()=>{
 const f=fixture();try{
  f.sqlite.prepare('INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('workspace-bd','workspace-bd@example.test','TEST BD','达人BD','2026-12-05','2026-12-05');
  const create=(id,site,shopName,operator)=>f.sqlite.prepare('INSERT INTO creator_scopes(id,site,platform,shop,operator_id,bd_id,version,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,site,'TikTok',shopName,operator,'workspace-bd',1,'2026-12-05');
  create('mine','印尼','MY STORE','my-ops');create('other','印尼','OTHER STORE','id-ops');create('country','马来西亚','MY STORE','id-ops');
  const scopes=f.sqlite.prepare('SELECT * FROM creator_scopes ORDER BY id').all();
  const legacy=await creatorActor(f.db,f.users.indonesia);
  assert.deepEqual(scopes.filter(s=>canCreatorScope(legacy,s)).map(s=>s.id),['country','other']);
  shop(f,'S','MY STORE');assign(f,'S','id-ops');
  const managed=await creatorActor(f.db,f.users.indonesia);
  assert.deepEqual(scopes.filter(s=>canCreatorScope(managed,s)).map(s=>s.id),['mine']);
  const p={action:'create',scopeId:'mine',platformId:'test-workspace-creator',name:'TEST creator',kind:'video',profileUrl:'https://www.tiktok.com/@test-workspace-creator',contact:'TEST',language:'印尼语',fit:'TEST audience',nextOwner:'id-ops',nextAt:new Date(Date.now()+86400000).toISOString(),nextAction:'TEST follow'};
  const created=await mutateCreator(f.db,f.users.indonesia,p);
  assert.equal(f.sqlite.prepare('SELECT source_user_id FROM creator_profiles WHERE id=?').get(created.id).source_user_id,'id-ops');
  const view=await readCreators(f.db,f.users.indonesia);assert.ok(view.users.some(u=>u.id==='id-ops'));assert.deepEqual(view.scopes[0].shop_operator_ids,['id-ops']);
  await assert.rejects(mutateCreator(f.db,f.users.indonesia,{...p,scopeId:'other',platformId:'denied-creator'}),e=>e.status===403);
  const pending=guardStatement(f.db,managed,'TEST creator revoke','1=1');
  f.sqlite.prepare("UPDATE qianyi_shops SET active=0 WHERE id='S'").run();
  await assert.rejects(atomicBatch(f.db,[pending]),e=>e.status===409);
  const stopped=await creatorActor(f.db,f.users.indonesia);
  assert.equal(scopes.some(s=>canCreatorScope(stopped,s)),false);
 }finally{f.sqlite.close();}
});
test('shop ownership and workspace clock survive full backup restore without changing legacy accounts',async()=>{
 const f=fixture(),root=mkdtempSync(join(tmpdir(),'TEST-operator-backup-'));let restored;
 try{
  shop(f,'MY','MY store','马来西亚');assign(f,'MY','id-ops');
  const archive=join(root,'backup.tar');await createBackup({DB:f.db,WHOLESALE_FILES:fileBucket(join(root,'files'))},archive);
  await restoreBackup(archive,join(root,'restored'));restored=openDatabase(join(root,'restored','business.sqlite'));
  for(const table of ['operator_shop_assignments','operator_workspace_clock','users'])assert.deepEqual(restored.sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all(),f.sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all(),table);
  assert.equal((await operatorWorkspaces(restored,f.users.indonesia)).workspaces.length,2);
 }finally{restored?.sqlite.close();f.sqlite.close();rmSync(root,{recursive:true,force:true});}
});
