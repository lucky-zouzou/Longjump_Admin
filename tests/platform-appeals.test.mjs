import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {storeErpFact} from '../server/erp-evidence.mjs';
import {mutateFinanceLedger} from '../lib/finance-ledger.mjs';
import {readPlatformAppeals,mutatePlatformAppeals,platformAppealSnapshot} from '../lib/platform-appeals.mjs';
const day='2026-12-02',at=day+'T09:00:00Z';
function setup(t){const f=fixture();t.after(()=>f.sqlite.close());
 f.sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)').run('shop1','TEST shop','马来西亚','TikTok','MYR',1,'NORMAL',at);
 f.sqlite.prepare("INSERT INTO qianyi_runs(id,status,started_at) VALUES('run','success',?)").run(at);
 f.source=(amount=30)=>storeErpFact(f.sqlite,{kind:'return',key:'refund1',shop:{id:'shop1',site:'马来西亚',channel:'TikTok'},day,order:'ORDER1',payload:{currency:'MYR',orderRefundAmount:amount},runId:'run',at});
 f.factId=f.source();
 f.change=(action,p={},actor=f.users.admin)=>mutatePlatformAppeals(f.db,actor,{action,businessDate:day,evidence:'TEST verified source evidence',...p});
 f.create=(p={})=>f.change('create',{factId:f.factId,reference:'APPEAL-1',outcome:'won',awardedAmount:'20',...p});
 f.receipt=(key,amount=20,businessDate=day)=>mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_receipt',businessKey:key,revision:0,businessDate,counterparty:'TikTok',site:'马来西亚',channel:'TikTok',currency:'MYR',shopId:'shop1',amount,evidence:'TEST bank proof',reason:'TEST verified cash',reference:key});
 return f;
}
test('appeal links refund and verified cash without posting revenue, refund or inventory twice',async t=>{
 const f=setup(t),before=f.sqlite.prepare('SELECT * FROM inventory_balances ORDER BY site,channel,sku').all();
 const {id}=await f.create();await assert.rejects(f.change('review',{id,version:1,confirmed:true}),/财务/);
 await f.change('review',{id,version:1,confirmed:true},f.users.finance);
 await f.receipt('BANK1');const d=f.sqlite.prepare("SELECT id FROM finance_documents WHERE business_key='BANK1'").get();
 await f.change('recover',{id,version:2,documentId:d.id,amount:'20',sourceRef:'BANK1/item1',confirmed:true},f.users.finance);
 let s=(await platformAppealSnapshot(f.db))[0];assert.equal(s.status,'recovered');assert.equal(s.receivedMinor,2000);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,1);assert.deepEqual(f.sqlite.prepare('SELECT * FROM inventory_balances ORDER BY site,channel,sku').all(),before);
 await f.change('reverseRecovery',{id,version:3,recoveryId:s.recoveries[0].id},f.users.finance);s=(await platformAppealSnapshot(f.db))[0];assert.equal(s.status,'recovery_pending');assert.equal(s.receivedMinor,0);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,1);
});
test('appeal rejects over-recovery, duplicate requests, self-review and outdated source; failed writes are atomic',async t=>{
 const f=setup(t);await assert.rejects(f.create({awardedAmount:31}),/超过/);assert.equal((await platformAppealSnapshot(f.db)).length,0);
 const {id}=await f.create();await assert.rejects(f.create(),/UNIQUE/);
 await f.change('review',{id,version:1,confirmed:true},f.users.finance);await f.receipt('BANK1');const d=f.sqlite.prepare("SELECT id FROM finance_documents WHERE business_key='BANK1'").get();
 await assert.rejects(f.change('recover',{id,version:2,documentId:d.id,amount:21,sourceRef:'BANK1/item1',confirmed:true},f.users.finance),/余额/);
 assert.equal((await platformAppealSnapshot(f.db))[0].version,2);f.source(25);assert.equal((await platformAppealSnapshot(f.db))[0].status,'source_changed');
 await assert.rejects(f.change('recover',{id,version:2,documentId:d.id,amount:20,sourceRef:'BANK1/item1',confirmed:true},f.users.finance),/最新版本/);
 await assert.rejects(f.change('amend',{id,version:1,factId:f.source(25),reference:'APPEAL-1',outcome:'won',awardedAmount:20}),/刷新/);
});
test('superseded bank document reopens recovery and requires explicit unlink/relink',async t=>{
 const f=setup(t),{id}=await f.create();await f.change('review',{id,version:1,confirmed:true},f.users.finance);await f.receipt('BANK1');const d=f.sqlite.prepare("SELECT id FROM finance_documents WHERE business_key='BANK1'").get();
 await f.change('recover',{id,version:2,documentId:d.id,amount:20,sourceRef:'BANK1/item1',confirmed:true},f.users.finance);
 await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_receipt',businessKey:'BANK1',revision:1,businessDate:day,counterparty:'TikTok',site:'马来西亚',channel:'TikTok',currency:'MYR',shopId:'shop1',amount:20,evidence:'TEST corrected proof',reason:'TEST replacement',reference:'BANK1'});
 const s=(await readPlatformAppeals(f.db,f.users.finance)).cases[0];assert.equal(s.status,'receipt_changed');assert.equal(s.receivedMinor,0);assert.equal(s.pendingMinor,2000);
 await assert.rejects(f.change('amend',{id,version:3,factId:f.factId,reference:'APPEAL-1',outcome:'lost'}),/撤销/);
});
test('appeal access is live and scoped finance cannot read company records',async t=>{
 const f=setup(t);await assert.rejects(readPlatformAppeals(f.db,f.users.sales),e=>e.status===403);
 f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,actor_id,reason,updated_at) VALUES(?,'scoped',?,'TEST',?)").run(f.users.finance.id,f.users.admin.id,at);
 await assert.rejects(readPlatformAppeals(f.db,f.users.finance),e=>e.status===403);
 f.sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(f.users.admin.id);await assert.rejects(f.create(),e=>e.status===403);
});

test('finance cannot review own proposed outcome and a closed period leaves no partial appeal',async t=>{
 const f=setup(t);const {id}=await f.change('create',{factId:f.factId,reference:'SELF',outcome:'lost'},f.users.finance);
 await assert.rejects(f.change('review',{id,version:1,confirmed:true},f.users.finance),/另一位/);
 f.sqlite.prepare("INSERT INTO finance_period_events VALUES('CLOSED','2026-12',1,'closed','{}','TEST','admin-1',?)").run(at);
 await assert.rejects(f.change('amend',{id,version:1,factId:f.factId,reference:'SELF',outcome:'won',awardedAmount:20}),/关账/);
 assert.equal((await platformAppealSnapshot(f.db))[0].version,1);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM platform_appeal_events').get().n,1);
});

test('the first appeal advances the finance source clock even if the clock was empty',async t=>{
 const f=setup(t);f.sqlite.exec('DELETE FROM finance_clock');assert.equal(f.sqlite.prepare('SELECT * FROM finance_clock').all().length,0);await f.create();assert.ok(f.sqlite.prepare("SELECT version FROM finance_clock WHERE id='global'").get().version>0);
});


test('historical cash predating the refund or platform decision cannot close an appeal',async t=>{
 const f=setup(t),{id}=await f.create({businessDate:'2026-12-03'});
 await assert.rejects(f.change('review',{id,version:1,businessDate:'2026-12-02',confirmed:true},f.users.finance),/早于平台结果/);
 await f.change('review',{id,version:1,businessDate:'2026-12-03',confirmed:true},f.users.finance);
 for(const [key,date] of [['OLD','2026-11-01'],['BEFORE-DECISION','2026-12-02'],['ACTUAL','2026-12-04']])await f.receipt(key,20,date);
 const recover=async(key,businessDate='2026-12-04')=>f.change('recover',{id,version:2,documentId:f.sqlite.prepare('SELECT id FROM finance_documents WHERE business_key=?').get(key).id,businessDate,amount:20,sourceRef:key+'/1',confirmed:true},f.users.finance);
 await assert.rejects(recover('OLD'),/到账日期/);
 await assert.rejects(recover('BEFORE-DECISION'),/到账日期/);
 await assert.rejects(recover('ACTUAL','2026-12-02'),/早于平台结果/);
 await assert.rejects(recover('ACTUAL','2026-12-03'),/到账日期/);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM platform_appeal_recoveries').get().n,0);
 assert.equal((await platformAppealSnapshot(f.db))[0].status,'recovery_pending');
 await recover('ACTUAL');assert.equal((await platformAppealSnapshot(f.db))[0].status,'recovered');
});
