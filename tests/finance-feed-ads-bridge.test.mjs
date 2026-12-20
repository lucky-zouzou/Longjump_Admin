import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {pullAds} from '../server/finance-ads-source.mjs';
import {createFeedSync} from '../server/finance-feed-sync.mjs';
import {importFeeds,ingestSync,readFinanceFeeds,decideFeed} from '../lib/finance-feeds.mjs';
import {applyBatchAds} from '../lib/finance-ads-batch.mjs';
import {mutateStoreCosts,storeCostSources,storeCostSummary} from '../lib/store-cost-statements.mjs';

const day='2026-11-02',second='2026-11-03',third='2026-11-04';
const row={accountId:'TEST_42',shopId:'A',amount:'20.40',date:day,currency:'MYR',evidence:'Test daily expense statement'};
const confirmation={reason:'核对整店当日全部广告实际消耗',confirmed:true};
const selection=r=>({id:r.id,revision:r.revision,targetId:r.shopId});
const apply=r=>({...selection(r),...confirmation,action:'applied'});

function setup(t){
 const f=fixture();t.after(()=>f.sqlite.close());
 for(const id of ['A','B'])f.sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)').run(id,'TEST '+id,'马来西亚','Shopee','MYR',1,'NORMAL',day);
 f.import=(rows,options={})=>importFeeds(f.db,f.users.finance,'ads',rows,{save:true,...options});
 f.inbox=(status='pending')=>readFinanceFeeds(f.db,f.users.finance,{kind:'ads',status});
 f.decide=p=>decideFeed(f.db,f.users.finance,p);
 f.batch=(records,options={})=>applyBatchAds(f.db,f.users.finance,{records,...confirmation,...options});
 f.costs=()=>storeCostSources(f.db,day,third);
 return f;
}

test('file → match → atomic pending statement → independent review → real period summary; replay has no effect',async t=>{
 const f=setup(t);
 assert.equal((await f.import([row])).summary.added,1);
 const [item]=(await f.inbox()).items;
 assert.equal(item.match.canApply,true);
 assert.equal(item.revision,0);
 assert.equal(item.match.candidates[0].id,'A');
 await assert.rejects(f.decide({...apply(item),confirmed:false}),/核对/);
 await assert.rejects(f.decide({...apply(item),targetId:'B'}),e=>e.status===409);
 assert.equal((await f.costs()).length,0);
 await f.decide(apply(item));
 const [statement]=await f.costs(),[done]=(await f.inbox('done')).items;
 assert.equal(statement.statement_key,done.ledgerId);assert.equal(statement.status,'pending');
 assert.match(done.followup.label,/待另一人复核/);assert.equal(done.action,'applied');assert.equal((await f.inbox()).counts.ads,0);
 const value=async()=>storeCostSummary(await f.costs(),'A','ads',day,day,[day],{MYR:{rate:1.5}}).value;
 assert.equal(await value(),null);
 const review={action:'costStatementReview',key:done.ledgerId,revision:1,evidence:'Test approved original report'};
 await assert.rejects(mutateStoreCosts(f.db,f.users.finance,review),/另一位/);
 await mutateStoreCosts(f.db,f.users.admin,review);
 assert.equal(await value(),3060);
 assert.match((await f.inbox('done')).items[0].followup.label,/已复核/);
 assert.equal((await f.import([row])).summary.duplicate,1);
 await assert.rejects(f.import([{...row,amount:'20.41'}]),e=>e.status===409);
 await assert.rejects(f.decide(apply(item)),e=>e.status===409);
 assert.equal((await f.costs()).length,1);
});

test('server sync only stages rows, cross-store mapping and changed reports are blocked, no implicit missing-day zero',async t=>{
 const f=setup(t);
 const queryUrl='https://api.supermetrics.com/enterprise/v2/query/data/json?json='+encodeURIComponent(JSON.stringify({ds_id:'SPAD',ds_accounts:'TEST_42'}));
 const config={enabled:true,queryUrl,accountId:row.accountId,currency:row.currency,shopId:row.shopId,apiKey:'FAKE-TEST'};
 const data=await pullAds(config,{from:day,to:third,fetcher:async()=>Response.json({
  meta:{status_code:'SUCCESS'},data:[[day,row.accountId,'20.40'],[third,row.accountId,'0']]
 })});
 assert.equal((await ingestSync(f.db,'ads',data)).summary.added,2);
 assert.equal((await f.import([row])).summary.duplicate,1);
 const inbox=await f.inbox();assert.equal(inbox.total,2);
 assert.ok(inbox.items.every(r=>r.source==='sync'&&r.match.canApply));
 assert.ok(!inbox.items.some(r=>r.date===second));
 await assert.rejects(f.import([{...row,date:second,shopId:'B'}]),e=>e.status===409);
 await assert.rejects(f.import([{...row,date:second,accountId:'TEST_43'}]),e=>e.status===409);
 await assert.rejects(ingestSync(f.db,'ads',[{...row,amount:'500.00'}]),e=>e.status===409);
 assert.equal((await f.costs()).length,0);
});

test('an exact existing reference may only be linked; imported data never alters the existing approval',async t=>{
 const f=setup(t);
 const saved=await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementSave',revision:0,shopId:'A',category:'ads',
  from:day,to:day,currency:'MYR',amount:row.amount,confirmed:true,reference:'SPAD:'+row.accountId+':'+day,evidence:'manual Shopee daily expense'});
 await f.import([row]);
 const [item]=(await f.inbox()).items;
 assert.ok(item.match.canLink);assert.equal(item.match.existingId,saved.key);assert.equal(item.match.canApply,false);
 await assert.rejects(f.decide(apply(item)),e=>e.status===409);
 await f.decide({...apply(item),action:'linked',targetId:item.match.existingId});
 assert.equal((await f.inbox('done')).items[0].ledgerId,saved.key);
 const rows=await f.costs();assert.equal(rows.length,1);assert.equal(rows[0].revision,1);assert.equal(rows[0].status,'pending');
});

test('batch posts each eligible ad independently; rejects stale, non-ad and changed rows, never auto-approves',async t=>{
 const f=setup(t);
 await f.import([row,{...row,date:second},{...row,date:third}]);
 await importFeeds(f.db,f.users.finance,'bank',[{date:day,accountId:'TEST-BANK',currency:'IDR',amount:'112',externalId:'TEST-ID'}],{save:true});
 const bankId=f.sqlite.prepare("SELECT id FROM finance_feed_entries WHERE kind='bank'").get().id;
 const [a,b,c]=(await f.inbox()).items.map(selection);
 await assert.rejects(f.batch([a],{confirmed:false}),/确认/);
 await assert.rejects(f.batch([a,a]),/一次/);
 await assert.rejects(f.batch(Array(16).fill(a)),/15/);
 await assert.rejects(applyBatchAds(f.db,f.users.sales,{records:[a],...confirmation}),e=>e.status===403);
 assert.equal((await f.costs()).length,0);
 const first=await f.batch([a,{...b,targetId:'B'},{...a,id:bankId},c]);
 assert.equal(first.applied,2);assert.deepEqual(first.failed.map(s=>s.id),[b.id,bankId]);
 const secondTry=await f.batch([a,b,c]);
 assert.equal(secondTry.applied,1);assert.deepEqual(secondTry.failed.map(s=>s.id),[a.id,c.id]);
 assert.equal((await f.inbox('done')).total,3);
 assert.equal((await f.inbox()).counts.bank,1);
 const statements=await f.costs();assert.equal(statements.length,3);
 assert.ok(statements.every(s=>s.status==='pending'&&s.shop_id==='A'));
});

test('disabled monitor is inert; successful sync is throttled and late rows are inserted without overwriting changed reports',async t=>{
 const f=setup(t);
 const queryUrl='https://api.supermetrics.com/enterprise/v2/query/data/json?json='+encodeURIComponent(JSON.stringify({ds_id:'SPAD',ds_accounts:row.accountId}));
 const ad={enabled:true,queryUrl,accountId:row.accountId,currency:row.currency,shopId:row.shopId,apiKey:'FAKE-TEST'};
 const config={automatic:false,ads:[ad]};
 let at=Date.parse('2026-11-05T00:30:00+07:00'),calls=0,spend='20.40',late=false;
 const fetcher=async(url)=>{
  const q=JSON.parse(new URL(url).searchParams.get('json'));
  assert.equal(q.start_date,day);assert.equal(q.end_date,third);
  calls++;
  if(spend===null)throw Error(ad.apiKey);
  const data=[[day,row.accountId,spend],[third,row.accountId,'0.00']];
  if(late)data.push([second,row.accountId,'100.00']);
  return Response.json({meta:{status_code:'SUCCESS'},data});
 };
 const sync=createFeedSync(f.db,{getConfig:()=>config,now:()=>at,fetcher});
 await sync.tick();assert.equal(calls,0);
 config.automatic=true;
 await sync.tick();assert.equal(calls,1);
 const partial=await f.inbox();
 assert.equal(partial.total,2);assert.equal(partial.last.status,'empty');assert.equal(partial.last.empty,0);assert.equal(partial.last.missingDays,1);
 assert.equal(partial.last.issues[0].accountId,ad.accountId);
 assert.ok(partial.last.issues[0].message.includes(second));
 await sync.tick();assert.equal(calls,1);
 at+=3600000;late=true;
 await sync.tick();
 const inbox=await f.inbox();assert.equal(inbox.total,3);assert.equal(inbox.last.added,1);assert.equal(inbox.last.duplicate,2);
 assert.equal(inbox.last.missingDays,0);assert.equal(inbox.last.status,'ok');
 assert.deepEqual(inbox.last.issues,[]);
 at+=3600000;await sync.tick();assert.equal(calls,2);
 spend='21.40';
 const correction=await sync.sync('ads',f.users.finance);
 assert.equal(correction.status,'conflict');
 assert.match(correction.issues[0].message,/冲突/);
 assert.equal((await f.inbox()).items.find(r=>r.date===day).amount,row.amount);
 spend=null;
 const failure=await sync.sync('ads',f.users.finance);
 assert.equal(failure.status,'failed');
 assert.ok(!JSON.stringify([failure,sync.settings('ads'),await f.inbox()]).includes(ad.apiKey));
 assert.equal((await f.costs()).length,0);
});

test('manual sync respects role and disabled account flags; duplicate account or shop bindings fail before network access',async t=>{
 const f=setup(t),ad={enabled:false,apiKey:'FAKE-SECRET',shopId:'A',accountId:'TEST_42',currency:'MYR',
  queryUrl:'https://api.supermetrics.com/enterprise/v2/query/data/json?json='+encodeURIComponent(JSON.stringify({ds_id:'SPAD',ds_accounts:'TEST_42'}))};
 let calls=0;
 const config={ads:[ad]};
 const sync=createFeedSync(f.db,{getConfig:()=>config,fetcher:async()=>{
  calls++;return Response.json({meta:{status_code:'SUCCESS'},data:[]});
 }});
 assert.equal(sync.settings('ads').enabled,false);
 await assert.rejects(sync.sync('ads',f.users.finance),e=>e.status===409);
 ad.enabled=true;
 await assert.rejects(sync.sync('ads',f.users.sales),e=>e.status===403);
 await assert.rejects(sync.sync('ads',null),e=>e.status===409);
 for(const other of [{shopId:'B'},{accountId:'TEST_43'}]){
  config.ads=[ad,{...ad,...other}];
  await assert.rejects(sync.sync('ads',f.users.finance),e=>e.status===503&&!e.message.includes(ad.apiKey));
 }
 assert.equal(calls,0);
 config.ads=[ad];
 const empty=await sync.sync('ads',f.users.finance);
 assert.equal(calls,1);assert.equal(empty.status,'empty');assert.equal(empty.empty,1);assert.equal(empty.missingDays,3);
 assert.equal((await f.inbox()).total,0);
});
