import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {erpShopSales} from '../lib/erp-sales-source.mjs';
import {mutateFinanceLedger,ledgerDocuments,compactLedgerResponse,readFinanceLedger} from '../lib/finance-ledger.mjs';
import {readErpReconciliation,mutateErpReconciliation} from '../lib/erp-reconciliation.mjs';
import {saveBusinessDirectory,businessScopes,businessDailyScopes,directoryContext,directoryAt} from '../lib/business-directory.mjs';
import {erpFinanceQuality} from '../lib/erp-finance-bridge.mjs';
import {qianyiShopDirectory,requireQianyiShop,shopGuard} from '../lib/qianyi-shops.mjs';
import {storeErpFact,persistFinancialEvidence,refreshCase} from '../server/erp-evidence.mjs';
import {settlementSources} from '../lib/settlement-source.mjs';
import {saveSupplyFollowup,supplyFollowups} from '../lib/supply-followup.mjs';
import {readSupplyTimeline} from '../lib/supply-timeline.mjs';
const day='2026-12-02',now=()=>new Date('2026-12-03T08:00:00Z');
const shop=id=>({shopId:id,name:'TEST SHOP '+id,siteCode:'MY',platform:'TIKTOK',currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'});
const order=(id,amount=30)=>({orderNumber:'ORDER-'+id,shopId:id,shop:shop(id).name,siteCode:'MY',platform:'TIKTOK',currency:'MYR',shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,tag:{},skuList:[{orderSkuId:id,sku:'BAG-A',quantity:2,payAmount:amount,tag:{}}]});
function setup(t){const f=fixture();t.after(()=>f.sqlite.close());let orders=[order(1),order(2,50)],settlements=[],returns=[];
 const client={orders:async()=>orders,list:async type=>type==='QUERY_SHOP_LIST'?[shop(1),shop(2)]:type.includes('TRANSACTION')?settlements:type==='QUERY_RETURN_ORDER_LIST'?returns:[]};
 f.service=createQianyiSync({db:f.sqlite,client,credentials:()=>null,now});f.service.configure(f.users.admin,{version:f.service.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});
 f.orders=x=>orders=x;f.settlements=x=>settlements=x;f.returns=x=>returns=x;f.sync=()=>f.service.sync(f.users.admin,{date:day});
 f.doc=p=>mutateFinanceLedger(f.db,f.users.finance,{action:'document',revision:0,businessDate:day,counterparty:'TikTok',site:'马来西亚',channel:'TikTok',currency:'MYR',evidence:'TEST source proof',reason:'TEST verified',reference:'REF-'+(p.businessKey||''),from:day,to:day,gross:30,refunds:0,fees:0,adjustment:0,reconciliationNote:'TEST checked',...p});
 return f;}

test('store and line lineage survives aggregate, replay and same-total reassignment; review never duplicates stock',async t=>{
 const f=setup(t);await f.sync();let s=await erpShopSales(f.db,day,day);assert.equal(s.length,2);assert.deepEqual(s.map(x=>x.lines[0].amount),[30,50]);
 const original=f.sqlite.prepare('SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?').get('马来西亚','TikTok','BAG-A').qty;
 await f.sync();assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM erp_facts').get().n,2);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_imports').get().n,1);
 f.orders([order(1,50),order(2,30)]);await f.sync();assert.equal(f.sqlite.prepare('SELECT status FROM qianyi_sales_batches').get().status,'review');assert.equal((await erpShopSales(f.db,day,day)).length,0);
 const c=f.service.status(f.users.admin).reviewCandidates[0];f.service.reconcileDaily(f.users.admin,{...c,confirmed:true,evidence:'Verified both shop source lines'});
 assert.deepEqual((await erpShopSales(f.db,day,day)).map(x=>x.lines[0].amount),[50,30]);assert.equal(f.sqlite.prepare('SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?').get('马来西亚','TikTok','BAG-A').qty,original);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM erp_sales_acceptances').get().n,2);
});
test('source replacement can be accepted without resurrecting removed lines; mismatched amounts and stale versions blocked',async t=>{
 const f=setup(t);await f.sync();const replacement=order(1);replacement.orderNumber='REPLACED';replacement.skuList[0].orderSkuId=33;f.orders([replacement,order(2,50)]);await f.sync();
 let c=f.service.status(f.users.admin).reviewCandidates[0];assert.throws(()=>f.service.reconcileDaily(f.users.admin,{...c,fingerprint:'old',confirmed:true,evidence:'TEST verified'}),/版本/);
 f.service.reconcileDaily(f.users.admin,{...c,confirmed:true,evidence:'TEST verified replacement'});const s=await erpShopSales(f.db,day,day);assert.equal(s[0].lines[0].orderId,'REPLACED');assert.equal(s[0].lines.length,1);
 f.orders([order(1,35),order(2,50)]);await f.sync();c=f.service.status(f.users.admin).reviewCandidates[0];assert.throws(()=>f.service.reconcileDaily(f.users.admin,{...c,confirmed:true,evidence:'TEST wrong amount'}),/不一致/);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_imports').get().n,1);
});
test('financial shop identity rejects cross-shop allocation and missing identities; same-shop preserves identity',async t=>{
 const f=setup(t);await f.sync();await f.doc({kind:'platform_settlement',businessKey:'S1',shopId:'1',amount:30});await f.doc({kind:'platform_receipt',businessKey:'C2',shopId:'2',amount:30});
 await assert.rejects(f.doc({kind:'platform_allocation',businessKey:'A',cashKey:'C2',debtKey:'S1',amount:30}),/同一.*店铺/);
 await assert.rejects(f.doc({kind:'platform_receipt',businessKey:'MISSING',amount:30}),/店铺/);
 await f.doc({kind:'platform_receipt',businessKey:'C1',shopId:'1',amount:30});await f.doc({kind:'platform_allocation',businessKey:'A',cashKey:'C1',debtKey:'S1',amount:30});
 assert.equal((await ledgerDocuments(f.db)).find(d=>d.business_key==='A').data.shopId,'1');
});
test('settlement reconciliation uses each store amount, never the national sum; absent lineage stays unknown',async t=>{
 const f=setup(t);await f.sync();const d={business_key:'X',site:'马来西亚',channel:'TikTok',currency:'MYR',data:{shopId:'1',from:day,to:day,gross:3000}};
 assert.equal((await settlementSources(f.db,[d]))[0].differenceMinor,0);d.data.shopId='2';assert.equal((await settlementSources(f.db,[d]))[0].sourceRevenueMinor,5000);
 d.data.shopId='absent';assert.equal((await settlementSources(f.db,[d]))[0].sourceRevenueMinor,null);
});
test('source finance acceptance is atomic, versioned, does not create cash and rejects reuse/revisions without review',async t=>{
 const f=setup(t);f.settlements([{shopId:1,transactionId:'TX1',currency:'MYR',settlementAmount:28,payoutTime:day}]);await f.sync();
 const source=(await readErpReconciliation(f.db,f.users.finance,{from:day,to:day})).rows[0];assert.equal((await erpFinanceQuality(f.db,day,day)).pending[0].count,1);
 const p={kind:'platform_settlement',businessKey:'S',shopId:'1',amount:28,gross:30,fees:2,erpSourceIds:[source.id],sourceEvidence:'TEST final payout statement',sourceConfirmed:true};
 await assert.rejects(f.doc({...p,sourceConfirmed:false}),/核对/);await assert.rejects(f.doc({...p,amount:27,fees:3}),/净额合计/);
 await f.doc(p);assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM finance_documents WHERE kind='platform_receipt'").get().n,0);assert.equal((await erpFinanceQuality(f.db,day,day)).pending.length,0);
 await assert.rejects(f.doc({...p,businessKey:'DUP',from:'2026-12-03',to:'2026-12-03',businessDate:'2026-12-03'}),/重复入账/);
 f.settlements([{shopId:1,transactionId:'TX1',currency:'MYR',settlementAmount:27,payoutTime:day}]);await f.sync();assert.equal((await erpFinanceQuality(f.db,day,day)).pending[0].count,1);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM erp_facts WHERE kind=\'settlement\'').get().n,2);await assert.rejects(f.doc({...p,revision:1,amount:27,fees:3}),/最新版本/);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM reconciliation_cases WHERE kind='source_revision'").get().n,1);
 await assert.rejects(f.doc({...p,revision:1,erpSourceIds:[]}),/保留原来源/);
 const latest=(await readErpReconciliation(f.db,f.users.finance,{from:day,to:day})).rows[0];
 await assert.rejects(mutateErpReconciliation(f.db,f.users.finance,{action:'classify',factId:latest.id,disposition:'not_financial',category:'non_transaction',confirmed:true,evidence:'TEST cannot hide posted history'}),/旧版本已入账/);
 await f.doc({...p,revision:1,amount:27,fees:3,erpSourceIds:[latest.id]});
 assert.equal((await erpFinanceQuality(f.db,day,day)).pending.length,0);
 assert.equal(f.sqlite.prepare("SELECT state FROM reconciliation_cases WHERE kind='source_revision'").get().state,'resolved');

});
test('missing or conflicting source identity is quarantined, financial missing amount is not zero',async t=>{
 const f=setup(t);f.settlements([{shopId:1,currency:'MYR',settlementAmount:0,payoutTime:day}]);await f.sync();const source=(await readErpReconciliation(f.db,f.users.finance,{from:day,to:day})).rows[0];assert.ok(source.data.identityIssue);await assert.rejects(f.doc({kind:'platform_settlement',businessKey:'BAD',shopId:'1',amount:0,gross:0,erpSourceIds:[source.id],sourceConfirmed:true,sourceEvidence:'TEST'}),/编号/);
 const run=f.sqlite.prepare('SELECT id FROM qianyi_runs LIMIT 1').get().id;persistFinancialEvidence(f.sqlite,'settlement',[{shopId:1,transactionId:'C',currency:'MYR',settlementAmount:1,payoutTime:day},{shopId:1,transactionId:'C',currency:'MYR',settlementAmount:2,payoutTime:day}],[{id:'1',site:'马来西亚',channel:'TikTok'}],run,now().toISOString());assert.match(JSON.parse(f.sqlite.prepare("SELECT payload_json FROM erp_latest_facts WHERE source_key=?").get(JSON.stringify(['1','C'])).payload_json).identityIssue,/冲突/);
 const count=f.sqlite.prepare('SELECT COUNT(*) n FROM erp_facts').get().n;
 persistFinancialEvidence(f.sqlite,'settlement',[{shopId:1,transactionId:'C',currency:'MYR',settlementAmount:2,payoutTime:day},{shopId:1,transactionId:'C',currency:'MYR',settlementAmount:1,payoutTime:day}],[{id:'1',site:'马来西亚',channel:'TikTok'}],run,now().toISOString());
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM erp_facts').get().n,count);

});
test('dated operating directory changes reporting requirements and future source selection without disabling accounts',async t=>{
 const f=setup(t);await f.sync();const usersBefore=f.sqlite.prepare('SELECT id,active FROM users ORDER BY id').all();
 await saveBusinessDirectory(f.db,f.users.admin,{version:0,effectiveDate:'2026-12-03',evidence:'TEST approved roster',shops:[{id:'1',operating:true,ownerId:f.users.malaysia.id},{id:'2',operating:false}]});
 const context=await directoryContext(f.db,'2026-12-04',day);assert.equal(directoryAt(context,day).shops.length,2);assert.equal(directoryAt(context,'2026-12-03').shops.length,1);
 assert.equal((await businessScopes(f.db,day)).length,1);
 assert.equal((await qianyiShopDirectory(f.db,{day,activeOnly:true})).length,2);
 const current=await qianyiShopDirectory(f.db,{day:'2026-12-03'});assert.equal(current.find(s=>s.id==='2').active,0);assert.throws(()=>requireQianyiShop(current,'2'),/正在使用/);
 const before=(await qianyiShopDirectory(f.db,{day:'2026-12-03'})).find(s=>s.id==='1'),guard=shopGuard({...before,id:'2'});assert.equal((await f.db.prepare('SELECT '+guard.sql+' allowed').bind(...guard.args).first()).allowed,0);
assert.deepEqual(f.sqlite.prepare('SELECT id,active FROM users ORDER BY id').all(),usersBefore);
 await assert.rejects(saveBusinessDirectory(f.db,f.users.admin,{version:0,effectiveDate:'2026-12-03',evidence:'old',shops:[]}),/版本/);
 await assert.rejects(saveBusinessDirectory(f.db,f.users.admin,{version:1,effectiveDate:'2026-12-03',evidence:'omit',shops:[{id:'1',operating:true,ownerId:f.users.malaysia.id}]}),/不能默默遗漏/);
 await assert.rejects(saveBusinessDirectory(f.db,f.users.finance,{version:1}),/管理员/);
});
test('difference followup requires owner/date/evidence and closes only after verified source recheck',async t=>{
 const f=setup(t);await f.sync();refreshCase(f.sqlite,{key:'TEST',kind:'stock',scope:{site:'马来西亚',sku:'BAG-A'},sourceVersion:'v1',issue:'TEST discrepancy',at:now().toISOString()});
 await assert.rejects(mutateErpReconciliation(f.db,f.users.finance,{action:'case',caseKey:'TEST',version:1,state:'resolved'}),/不能手工/);
 await mutateErpReconciliation(f.db,f.users.finance,{action:'case',caseKey:'TEST',version:1,state:'waiting_source',ownerId:f.users.supply.id,reviewDate:new Date(Date.now()+86400000).toISOString().slice(0,10),evidence:'Waiting for factory source evidence'});
 refreshCase(f.sqlite,{key:'TEST',kind:'stock',scope:{site:'马来西亚',sku:'BAG-A'},sourceVersion:'v1',issue:'TEST discrepancy',at:now().toISOString()});assert.equal(f.sqlite.prepare("SELECT state FROM reconciliation_cases WHERE case_key='TEST'").get().state,'waiting_source');
 refreshCase(f.sqlite,{key:'TEST',kind:'stock',scope:{site:'马来西亚',sku:'BAG-A'},sourceVersion:'v2',issue:'',at:now().toISOString()});assert.equal(f.sqlite.prepare("SELECT state FROM reconciliation_cases WHERE case_key='TEST'").get().state,'resolved');assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM reconciliation_events').get().n,2);
});
test('case and source endpoints enforce finance scope and shop visibility',async t=>{
 const f=setup(t);await f.sync();await assert.rejects(readErpReconciliation(f.db,f.users.sales,{from:day,to:day}),e=>e.status===403);
 f.sqlite.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?)').run('1',f.users.malaysia.id,'TEST','admin-1',day);
 const s=await readErpReconciliation(f.db,f.users.malaysia,{view:'sales',from:day,to:day});assert.equal(s.shops.length,1);assert.equal(s.shops[0].id,'1');
 f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,actor_id,reason,updated_at) VALUES(?,'scoped',?,'TEST scope',?)").run(f.users.finance.id,f.users.admin.id,day);
 await assert.rejects(readErpReconciliation(f.db,f.users.finance,{view:'sales',from:day,to:day}),e=>e.status===403);
});
test('supply followup preserves commitments and history, all users see safe progress and no one can force complete',async t=>{
 const f=setup(t);f.sqlite.prepare('INSERT INTO monthly_submissions(id,month,site,channel,items_json,total_qty,actor_id,submitted_at) VALUES(?,?,?,?,?,?,?,?)').run('SUB','2026-11','马来西亚','TikTok','[]',0,f.users.malaysia.id,'2026-11-01T00:00:00Z');
 let r=await readSupplyTimeline(f.db,f.users.admin,{month:'2026-11'}),s=r.rows[0].stages[0];const p={month:'2026-11',stageKey:s.key,version:0,ownerId:f.users.supply.id,reviewDate:'2026-12-07',evidence:'TEST private followup proof'};
 await assert.rejects(saveSupplyFollowup(f.db,f.users.sales,p),e=>e.status===403);await saveSupplyFollowup(f.db,f.users.admin,p);await assert.rejects(saveSupplyFollowup(f.db,f.users.admin,p),e=>e.status===409);
 await saveSupplyFollowup(f.db,f.users.supply,{...p,version:1,reviewDate:'2026-12-08',evidence:'TEST deferral reason'});
 r=await supplyFollowups(f.db,f.users.sales,await readSupplyTimeline(f.db,f.users.sales,{month:'2026-11'}));assert.equal(r.rows[0].stages[0].followup.reviewDate,'2026-12-08');assert.equal(r.followupEditable,false);assert.equal(JSON.stringify(r).includes('private'),false);assert.equal(r.rows[0].stages[0].state,'active');assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM reconciliation_events WHERE case_key LIKE 'supply:%'").get().n,2);
});
test('compact month response retains totals and counts while evidence pages retain full data',async t=>{
 const f=setup(t);await f.sync();const full=await readFinanceLedger(f.db,f.users.finance,{month:'2026-12',view:'period'}),compact=compactLedgerResponse(full,'period');assert.deepEqual(compact.inventory.totals,full.inventory.totals);assert.deepEqual(compact.preview.quality.checks,full.preview.quality.checks);assert.equal(compact.preview.profit.lines.length,0);assert.equal(compact.preview.profit.lineCount,full.preview.profit.lines.length);
 const page=await readFinanceLedger(f.db,f.users.finance,{month:'2026-12',view:'period-detail',version:full.version});assert.equal(page.total,full.preview.profit.lines.length);assert.ok(page.items.length<=40);
 await assert.rejects(readFinanceLedger(f.db,f.users.finance,{month:'2026-12',view:'period-detail',version:'stale'}),/变化/);
});

test('non-financial source classification is evidence based, reversible and expires on a new source revision',async t=>{
 const f=setup(t);f.settlements([{shopId:1,transactionId:'CANCELLED',currency:'MYR',settlementAmount:0,payoutTime:day}]);await f.sync();let src=(await readErpReconciliation(f.db,f.users.finance,{from:day,to:day})).rows[0];
 await assert.rejects(mutateErpReconciliation(f.db,f.users.finance,{action:'classify',factId:src.id,disposition:'not_financial',confirmed:false}),/核对/);
 await mutateErpReconciliation(f.db,f.users.finance,{action:'classify',factId:src.id,disposition:'not_financial',category:'non_transaction',confirmed:true,evidence:'TEST zero state row verified no amount'});assert.equal((await erpFinanceQuality(f.db,day,day)).pending.length,0);
 await mutateErpReconciliation(f.db,f.users.finance,{action:'classify',factId:src.id,disposition:'reopen',confirmed:true,evidence:'TEST needs recheck'});assert.equal((await erpFinanceQuality(f.db,day,day)).pending[0].count,1);
 await mutateErpReconciliation(f.db,f.users.finance,{action:'classify',factId:src.id,disposition:'not_financial',category:'non_transaction',confirmed:true,evidence:'TEST checked again'});
 f.settlements([{shopId:1,transactionId:'CANCELLED',currency:'MYR',settlementAmount:30,payoutTime:day}]);await f.sync();assert.equal((await erpFinanceQuality(f.db,day,day)).pending[0].count,1);
});

test('required daily scopes use each country local yesterday across midnight and preserve dated ownership',async t=>{
 const f=setup(t);await f.sync();
 await saveBusinessDirectory(f.db,f.users.admin,{version:0,effectiveDate:'2026-12-02',evidence:'TEST effective shops',shops:[{id:'1',operating:true,ownerId:f.users.malaysia.id},{id:'2',operating:false}]});
 await saveBusinessDirectory(f.db,f.users.admin,{version:1,effectiveDate:'2026-12-03',evidence:'TEST pause all MY',shops:[{id:'1',operating:false},{id:'2',operating:false}]});
 const scopes=await businessDailyScopes(f.db,[{site:'印尼',end:'2026-12-02'},{site:'马来西亚',end:'2026-12-03'}]);assert.deepEqual(scopes,[]);
 assert.deepEqual(await businessDailyScopes(f.db,[{site:'马来西亚',end:'2026-12-02'}]),[{site:'马来西亚',channel:'TikTok'}]);
});
