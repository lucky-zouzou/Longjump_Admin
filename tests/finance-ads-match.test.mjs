import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {adsMatch,applyAdsMatch} from '../lib/finance-ads-match.mjs';
import {mutateStoreCosts,storeCostSources,storeCostSummary} from '../lib/store-cost-statements.mjs';

const day='2026-11-02';
const feed={id:'entry-test',kind:'ads',accountId:'42',date:day,currency:'MYR',amount:'104.20',
 externalId:'SPAD:42:'+day,shopId:'A',reference:'test-receipt',evidence:'test-original-proof'};
const input={operationId:'test-op',reason:'核对全天整店广告账单',targetId:'A'};

function setup(t){
 const f=fixture();t.after(()=>f.sqlite.close());
 for(const [id,channel,currency,active] of [['A','Shopee','MYR',1],['B','Shopee','MYR',1],['C','TikTok','MYR',1],
  ['D','Shopee','MYR',0],['E','Shopee','IDR',1]]){
  f.sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)').run(id,'TEST '+id,'马来西亚',channel,currency,active,'NORMAL',day);
 }
 f.match=(changes={},actor=f.users.finance)=>adsMatch(f.db,actor,{...feed,...changes});
 f.apply=(changes={},p={})=>applyAdsMatch(f.db,f.users.finance,{...feed,...changes},{...input,...p});
 f.count=()=>f.sqlite.prepare('SELECT COUNT(*) n FROM store_cost_statements').get().n;
 f.summary=async(to=day)=>storeCostSummary(await storeCostSources(f.db,day,to),'A','ads',day,to,[day,to],{MYR:{rate:1.5}});
 return f;
}

test('one atomic write creates a pending normal expense, not cash; independent review is required to appear in operating costs',async t=>{
 const f=setup(t),match=await f.match();assert.equal(match.status,'matched');
 assert.deepEqual(match.candidates.map(s=>s.id),['A']);
 assert.equal(f.count(),0);
 const batch=f.db.batch;let calls=0;
 f.db.batch=async statements=>{calls++;return batch(statements);};
 const saved=await f.apply();assert.equal(calls,1);assert.equal(saved.key,input.operationId);
 const [row]=await storeCostSources(f.db,day,day);
 assert.equal(row.status,'pending');assert.equal(row.amount_minor,10420);
 assert.equal(row.source_reference,feed.externalId);assert.equal(row.shop_id,'A');
 assert.ok(row.evidence.includes(feed.reference)&&row.evidence.includes(feed.evidence)&&row.evidence.includes(input.reason));
 assert.equal((await f.summary()).value,null);
 const review={action:'costStatementReview',key:saved.key,revision:1,evidence:'TEST day total confirmed'};
 await assert.rejects(mutateStoreCosts(f.db,f.users.finance,review),/另一位/);
 await mutateStoreCosts(f.db,f.users.admin,review);
 assert.equal((await f.summary()).value,15630);
 assert.equal((await f.summary('2026-11-03')).value,null);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,0);
 const duplicate=await f.match();assert.equal(duplicate.status,'duplicate');assert.equal(duplicate.canLink,true);
 assert.equal(duplicate.existingId,saved.key);
});

test('explicit zero expense survives independent review; missing expense and non-Shopee/non-operating shops stay unresolved',async t=>{
 const f=setup(t);
 for(const changes of [{amount:''},{amount:null},{amount:undefined},{amount:'0.001'},{amount:'-1'},{currency:'IDR'},
  {shopId:'C'},{shopId:'D'},{shopId:'E',currency:'IDR'},{shopId:'missing'},{accountId:''},{kind:'bank'},
  {date:'2099-01-01'},{date:'2026-02-30'}]){
  const m=await f.match(changes);assert.equal(m.status,'review');assert.deepEqual(m.candidates,[]);
  await assert.rejects(f.apply(changes));
 }
 await assert.rejects(f.apply({},{targetId:'B'}),e=>e.status===409);
 assert.equal(f.count(),0);
 const r=await f.apply({amount:'0.00'});
 await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:r.key,revision:1,evidence:'TEST explicit zero checked'});
 assert.equal((await f.summary()).value,0);
});

test('exact duplicate can link, but remapped source, overlapping manual period, amount change or different account cannot link',async t=>{
 const f=setup(t);
 await f.apply();assert.equal((await f.match()).canLink,true);
 await assert.rejects(f.apply(),e=>e.status===409);
 for(const change of [{shopId:'B'},{amount:'100.00'},{accountId:'43'},{date:'2099-12-01'}]){
  const match=await f.match(change);
  assert.equal(match.status,'review');assert.ok(!match.canLink);assert.equal(match.existingId,undefined);
 }
 await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementVoid',key:input.operationId,revision:1,evidence:'TEST wrong account'});
 assert.equal((await f.match()).status,'matched');
 await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementSave',revision:0,confirmed:true,category:'ads',shopId:'A',
  from:'2026-11-01',to:'2026-11-05',amount:104.20,currency:'MYR',reference:'manual',evidence:'weekly invoice'});
 assert.equal((await f.match()).status,'review');
 await assert.rejects(f.apply(),e=>e.status===409);
 assert.equal(f.count(),3);
});

test('access, historical operating directory, closing and atomic revalidation protect the ledger',async t=>{
 const f=setup(t);
 await assert.rejects(f.match({},f.users.sales),e=>e.status===403);
 f.sqlite.prepare("INSERT INTO finance_access_modes VALUES(?,'scoped',?,'TEST',?)").run(f.users.finance.id,f.users.admin.id,day);
 await assert.rejects(f.apply(),e=>e.status===403);
 f.sqlite.prepare("INSERT INTO business_directory_versions VALUES('dir',1,?,?,'TEST',?,?)").run(day,
  JSON.stringify([{id:'A',operating:false}]),f.users.admin.id,day);
 assert.equal((await f.match({},f.users.admin)).status,'review');
 const earlier={date:'2026-11-01'};
 assert.equal((await f.match(earlier,f.users.admin)).status,'matched');
 f.sqlite.prepare("INSERT INTO finance_period_events VALUES('closed','2026-11',1,'closed','{}','TEST',?,'2026-12-01')").run(f.users.admin.id);
 assert.match((await f.match(earlier,f.users.admin)).message,/关账/);
 await assert.rejects(applyAdsMatch(f.db,f.users.admin,{...feed,...earlier},input),e=>e.status===409);
 assert.equal(f.count(),0);
});

test('concurrent shop changes or failure of the appended matching decision roll back the whole batch',async t=>{
 const f=setup(t),batch=f.db.batch;
 f.db.batch=async statements=>{
  f.sqlite.prepare("UPDATE qianyi_shops SET currency='IDR' WHERE id='A'").run();
  return batch(statements);
 };
 await assert.rejects(f.apply(),e=>e.status===409);
 f.sqlite.prepare("UPDATE qianyi_shops SET currency='MYR' WHERE id='A'").run();
 f.db.batch=async statements=>batch([...statements,f.db.prepare('INSERT INTO store_cost_statements DEFAULT VALUES')]);
 await assert.rejects(f.apply());
 assert.equal(f.count(),0);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM system_operations WHERE action='store.cost.statement'").get().n,0);
});
