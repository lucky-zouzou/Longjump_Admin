import {readClosureCenter,mutateClosureCenter} from '../lib/closure-center.mjs';
import {reconciliationTasks} from '../lib/reconciliation-work.mjs';
import {mutateStoreCosts} from '../lib/store-cost-statements.mjs';
import {saveSalesTarget} from '../lib/sales-targets.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {readOperatingFinance,mutateOperatingFinance,operatingFinanceSnapshot} from '../lib/operating-finance.mjs';
import {metrics,aggregate,comparison,csvCell,normalizeValues} from '../lib/operating-finance-model.mjs';
import {mutateFinanceLedger} from '../lib/finance-ledger.mjs';
import {navigationForRole} from '../lib/permissions.mjs';
const month='2026-11',day=month+'-01',range={month,to:day},base={revenue:10000,product:2500,platform:1000,ads:500,sample:100,postage:100,warehouse:200,other:0,sampleQty:2};
async function setup(t){
 const f=fixture();t.after(()=>f.sqlite.close());
 const shop=id=>({shopId:id,name:'TEST SHOP '+id,siteCode:'MY',platform:'TIKTOK',currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'});
 let orders=[1,2].map(id=>({orderNumber:'ORDER-'+id,shopId:id,shop:shop(id).name,siteCode:'MY',platform:'TIKTOK',currency:'MYR',shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,tag:{},skuList:[{orderSkuId:id,sku:'BAG-A',quantity:2,payAmount:id*30,tag:{}}]}));
 const client={orders:async()=>orders,list:async type=>type==='QUERY_SHOP_LIST'?[shop(1),shop(2)]:[]};
 f.service=createQianyiSync({db:f.sqlite,client,credentials:()=>null,now:()=>new Date('2026-11-05T08:00:00Z')});
 f.service.configure(f.users.admin,{version:f.service.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});await f.service.sync(f.users.admin,{date:day});
 f.sqlite.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)').run('rate1',month,'MYR',1,1.5,'TEST exchange','finance-1',day);
 f.read=(actor=f.users.admin,p={})=>readOperatingFinance(f.db,actor,{...range,...p});
 f.save=async(basis,values=base,actor=f.users.finance,shopId='1')=>{const r=await f.read(actor),s=r.rows.find(r=>r.id===shopId);return mutateOperatingFinance(f.db,actor,{action:'save',...range,basis,values,shopId,evidence:'TEST period statement and source allocation',confirmed:true,version:r.version,sourceHash:s.sourceHash,revision:s[basis+'Version']});};
 return f;
}
test('real shop shipments retain amounts, counts and unknown costs; no channel split inferred',async t=>{const f=await setup(t),r=await f.read();assert.equal(r.rows.length,2);assert.deepEqual(r.rows.map(s=>s.estimate.revenue),[4500,9000]);assert.equal(r.rows[0].qty,2);assert.equal(r.rows[0].estimate.product,null);assert.equal(r.summary.estimate.profit.value,null);assert.equal(r.summary.estimate.revenue.value,13500);const incomplete=await f.read(f.users.admin,{to:'2026-11-02'});assert.equal(incomplete.rows[0].estimate.revenue,null);assert.equal(incomplete.rows[0].knownRevenue,4500);assert.deepEqual(incomplete.rows[0].missingDates,['2026-11-02']);assert.equal(incomplete.summary.estimate.qty.value,null);assert.equal(incomplete.summary.estimate.qty.known,4);assert.equal(incomplete.summary.estimate.revenue.value,null);assert.equal(incomplete.summary.estimate.revenue.known,13500);});
test('store-level estimates and actuals have immutable versions; no cash or source sale is inserted',async t=>{const f=await setup(t),sales=f.sqlite.prepare('SELECT COUNT(*) n FROM sales_records').get().n;await f.save('estimate',base,f.users.malaysia);await f.save('actual',{...base,ads:800});let r=await f.read();assert.equal(r.comparison.count,1);assert.equal(r.comparison.delta,-300);assert.equal(metrics(r.rows[0].actual).net,9000);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,0);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_records').get().n,sales);await f.save('actual',{...base,ads:900});r=await f.read();assert.equal(r.rows[0].actualVersion,2);assert.equal(r.rows[0].history.length,3);assert.throws(()=>f.sqlite.exec('DELETE FROM operating_finance_versions'),/immutable/);assert.throws(()=>f.sqlite.exec("UPDATE operating_finance_versions SET evidence='changed'"),/immutable/);});
test('source changes invalidate actual review, keep original estimate, reject stale submissions',async t=>{const f=await setup(t);await f.save('estimate');await f.save('actual');const before=await f.read(),s=before.rows[0];f.sqlite.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)').run('rate2',month,'MYR',2,1.6,'TEST new exchange','finance-1',day);const after=await f.read();assert.equal(after.rows[0].actualStale,true);assert.equal(after.rows[0].actual.ads,null);assert.equal(after.rows[0].estimate.ads,500);assert.equal(after.comparison.count,0);await assert.rejects(mutateOperatingFinance(f.db,f.users.finance,{action:'save',...range,basis:'actual',shopId:'1',values:base,evidence:'stale proof',confirmed:true,version:before.version,sourceHash:s.sourceHash,revision:1}),/变化/);await f.save('actual');assert.equal((await f.read()).rows[0].actualStale,false);});
test('operations can edit only assigned store estimates; cannot grant themselves financial access',async t=>{const f=await setup(t);f.sqlite.prepare('INSERT INTO operator_shop_assignments(shop_id,user_id,source,assigned_by,updated_at) VALUES(?,?,?,?,?)').run('1','my-ops','TEST','admin-1',day);const r=await f.read(f.users.malaysia);assert.deepEqual(r.rows.map(r=>r.id),['1']);await assert.rejects(f.save('actual',base,f.users.malaysia),/不能/);const admin=await f.read();await assert.rejects(mutateOperatingFinance(f.db,f.users.malaysia,{action:'save',...range,basis:'estimate',shopId:'2',values:base,evidence:'wrong store',confirmed:true,version:admin.version,sourceHash:admin.rows[1].sourceHash,revision:0}),/授权范围/);assert.equal((await f.read(f.users.indonesia)).rows.length,0);await assert.rejects(f.read(f.users.sales),/权限/);});
test('deactivated users and scoped finance are denied; CSV uses the same authorization scope',async t=>{const f=await setup(t);f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,reason,actor_id,updated_at) VALUES(?,'scoped','TEST',?,?)").run('finance-1','admin-1',day);await assert.rejects(f.read(f.users.finance),/权限/);f.sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run('my-ops');await assert.rejects(f.read(f.users.malaysia),/账号权限/);const out=await f.read(f.users.indonesia,{format:'csv'});assert(!out.csv.includes('TEST SHOP'));});
test('period close freezes report and prevents writes; legacy close never rebuilds from live data',async t=>{const f=await setup(t);await f.save('estimate');const frozen=await operatingFinanceSnapshot(f.db,{month,from:day,to:day});f.sqlite.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)').run('close1',month,1,'closed',JSON.stringify({operatingFinance:frozen}),'TEST close','admin-1',day);f.sqlite.prepare('UPDATE qianyi_shops SET name=? WHERE id=?').run('Renamed after close','1');const r=await f.read();assert(r.frozen);assert.equal(r.rows[0].name,'TEST SHOP 1');await assert.rejects(f.save('actual'),/关账/);f.sqlite.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)').run('old','2026-10',1,'closed','{}','legacy','admin-1',day);const legacy=await f.read(f.users.admin,{month:'2026-10',to:'2026-10-31'});assert(legacy.legacy);assert.equal(legacy.rows.length,0);});
test('platform fees counted once, refund and adjustment kept distinct, cross-period bills stay pending',async t=>{const f=await setup(t);await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_settlement',businessKey:'SETTLE1',revision:0,businessDate:day,counterparty:'TikTok',site:'马来西亚',channel:'TikTok',currency:'MYR',evidence:'TEST proof',reason:'TEST verify',reference:'REF',from:day,to:day,gross:30,refunds:5,fees:2,adjustment:1,amount:22,reconciliationNote:'TEST refund and adjustment',shopId:'1'});const r=await f.read(),s=r.rows[0];assert.equal(s.actual.revenue,3750);assert.equal(s.actual.platform,300);assert.equal(metrics(s.actual).net,3450);assert.equal(s.settlementAdjustment,150);const m=metrics({...s.actual,product:1000,ads:0,sample:0,postage:0,warehouse:0,other:0});assert.equal(m.profit,2450);
 await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_settlement',businessKey:'CROSS2',revision:0,businessDate:'2026-11-02',counterparty:'TikTok',site:'马来西亚',channel:'TikTok',currency:'MYR',evidence:'TEST cross-period statement',reason:'TEST verify',reference:'REF2',from:'2026-10-31',to:'2026-11-02',gross:60,refunds:0,fees:4,adjustment:0,amount:56,reconciliationNote:'TEST cross-period source reconciliation',shopId:'2'});
 const cross=(await f.read()).rows.find(r=>r.id==='2');assert.equal(cross.actual.revenue,null);assert.equal(cross.actual.platform,null);assert.equal(cross.sources.crossPeriod.length,1);
});
test('validation rejects fraction counts, unknown keys, missing confirmation and future dates',async t=>{const f=await setup(t);assert.throws(()=>normalizeValues({sampleQty:1.5}),/数量/);assert.throws(()=>normalizeValues({profit:999}),/无效/);assert.throws(()=>normalizeValues({ads:-1}),/非负/);assert.equal(normalizeValues({revenue:-100}).revenue,-100);await assert.rejects(f.read(f.users.admin,{to:'2099-01-01'}),/截止日期/);const r=await f.read();await assert.rejects(mutateOperatingFinance(f.db,f.users.finance,{action:'save',...range,basis:'actual',shopId:'1',values:base,evidence:'TEST',version:r.version,sourceHash:r.rows[0].sourceHash,revision:0}),/确认/);});
test('weighted totals, negative profits, ratio of sums and CSV formula protection',()=>{const a={estimate:base,actual:base,estimateVersion:1,qty:2,skus:['A']},b={...a,estimate:{...base,revenue:2000},actual:{...base,revenue:2000}};const t=aggregate([a,b],'actual');assert.equal(t.revenue.value,12000);assert.equal(t.profitRate,(12000-8800)/12000);assert.equal(comparison([a,b]).delta,0);assert.equal(metrics({...base,ads:null}).profit,null);assert.equal(metrics({...base,ads:0}).profit,6100);assert.equal(csvCell(' \t=HYPERLINK("x")'),'"\' \t=HYPERLINK(""x"")"');});
test('navigation is available to operations and headquarters only',()=>{for(const role of ['管理员','财务','运营','运营主管'])assert(navigationForRole(role).includes('operating-finance'));for(const role of ['员工','海运','工厂','达人BD','销售'])assert(!navigationForRole(role).includes('operating-finance'));});


test('manual financial follow-up records owner and review date, closes only after complete fresh verification',async t=>{
 const f=await setup(t),r=await f.read(),shop=r.rows[0];
 const p={action:'followup',...range,basis:'actual',shopId:'1',values:{},version:r.version,sourceHash:shop.sourceHash,revision:0,evidence:'TEST collect missing advertising statement',confirmed:true,ownerId:'finance-1',reviewDate:'2099-01-01'};
 await mutateOperatingFinance(f.db,f.users.finance,p);
 let current=await f.read();assert.equal(current.rows[0].followup.state,'working');assert.equal(current.rows[0].followup.owner,'财务');assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM operating_finance_versions').get().n,0);
 await f.save('actual',{...base,ads:null});assert.equal((await f.read()).rows[0].followup.state,'working');
 await f.save('actual');assert.equal((await f.read()).rows[0].followup.state,'working');
 assert.equal((await f.read()).rows[0].closingBasis.ready,false);
 assert.ok((await f.read()).rows[0].closingBasis.missing.length>0);
 f.sqlite.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)').run('rate2',month,'MYR',2,1.7,'TEST correction','finance-1',day);
 assert.equal((await f.read()).rows[0].followup.state,'recheck');
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM reconciliation_events WHERE case_key LIKE 'operating-finance:%'").get().n,1);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM agent_pilot_events').get().n,0);
});


test('经营核算只对照同月同店目标，预算不作广告费用且调整目标不改变财务核定',async t=>{
 const f=await setup(t),{admin,finance,malaysia}=f.users;
 f.sqlite.prepare('INSERT INTO operator_shop_assignments(shop_id,user_id,source,assigned_by,updated_at) VALUES(?,?,?,?,?)').run('1',malaysia.id,'TEST',admin.id,day);
 const set=(period,version,budgetCny)=>saveSalesTarget(f.db,admin,{month:period,site:malaysia.site,channel:malaysia.channel,
  shopId:'1',ownerId:malaysia.id,revenueCny:'120.10',quantity:8,budgetCny,version,note:'TEST PRIVATE NOTE',reason:'TEST allocation'});
 const read=async(actor=admin)=>f.read(actor,{targets:'shop'});
 await set('2026-10',0,'50');
 assert.equal((await read()).rows[0].monthlyTarget,null);
 await set(month,0,'0');
 const r=await read(finance);
 const target={revenueMinor:12010,quantity:8,budgetMinor:0};
 assert.deepEqual(r.rows[0].monthlyTarget,target);
 assert.equal(r.rows[0].automatic.actual.ads,null);
 assert.equal(r.rows[1].monthlyTarget,null);
 assert.deepEqual((await read(malaysia)).rows.map(s=>s.monthlyTarget),[target]);
 assert.equal((await read(f.users.indonesia)).rows.length,0);
 const p={action:'costStatementSave',revision:0,shopId:'1',category:'ads',from:day,to:day,currency:'MYR',amount:10,reference:'ADS-STMT',evidence:'TEST actual advertising',confirmed:true};
 const statement=await mutateStoreCosts(f.db,finance,p);
 assert.equal((await read()).rows[0].automatic.actual.ads,null);
 await mutateStoreCosts(f.db,admin,{action:'costStatementReview',key:statement.key,revision:1,evidence:'TEST independent review'});
 await f.save('actual');
 const before=await read();
 assert.equal(before.rows[0].automatic.actual.ads,1500);
 assert.equal(before.rows[0].actual.ads,base.ads);
 await set(month,1,'14.99');
 const after=await read();
 assert.equal(after.rows[0].monthlyTarget.budgetMinor,1499);
 assert.equal(after.rows[0].sourceHash,before.rows[0].sourceHash);
 assert.equal(after.rows[0].actualStale,false);
 assert.deepEqual(after.summary,before.summary);
 f.sqlite.prepare("UPDATE sales_shop_targets SET owner_id=? WHERE month=?").run(f.users.indonesia.id,month);
 assert.equal((await read(malaysia)).rows[0].monthlyTarget,null);
 const frozen=await operatingFinanceSnapshot(f.db,{month,from:day,to:day});
 assert.equal(frozen.rows[0].monthlyTarget,undefined);
 f.sqlite.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)').run('target-close',month,1,'closed',JSON.stringify({operatingFinance:frozen}),'TEST close',admin.id,day);
 assert.equal((await read()).rows[0].monthlyTarget,undefined);
});

test('reviewed expense statements feed real store report, corrections invalidate previous financial approval',async t=>{
 const f=await setup(t);let r=await f.read(),row=r.rows.find(s=>s.id==='1');assert.equal(row.automatic.actual.ads,null);
 const p={action:'costStatementSave',revision:0,shopId:'1',category:'ads',from:day,to:day,currency:'MYR',amount:10,reference:'ADS-REAL-SOURCE',evidence:'TEST whole store period actual consumption',confirmed:true};
 const statement=await mutateStoreCosts(f.db,f.users.finance,p);await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:statement.key,revision:1,evidence:'TEST independently checked'});
 r=await f.read();assert.equal(r.rows.find(s=>s.id==='1').automatic.actual.ads,1500);assert.equal(r.rows.find(s=>s.id==='2').automatic.actual.ads,null);
 await f.save('actual');assert.equal((await f.read()).rows.find(s=>s.id==='1').actualStale,false);
 await mutateStoreCosts(f.db,f.users.finance,{...p,key:statement.key,revision:2,amount:11});row=(await f.read()).rows.find(s=>s.id==='1');assert.equal(row.actualStale,true);assert.equal(row.actual.ads,null);
});

test('店铺核算只派给能处理原单的财务，权限收窄保留转派记录，同月延长截止日沿用原任务',async t=>{
 const f=await setup(t),{admin,finance}=f.users;
 const assign=async(ownerId,to=day)=>{
  const r=await f.read(admin,{to}),shop=r.rows[0];
  return mutateOperatingFinance(f.db,admin,{action:'followup',month,to,basis:'actual',shopId:shop.id,values:{},version:r.version,sourceHash:shop.sourceHash,revision:0,evidence:'TEST verify settlement',confirmed:true,ownerId,reviewDate:'2099-01-01'});
 };
 await assign(finance.id);
 const before=(await f.read()).rows[0].followup;
 assert.equal((await f.read(admin,{to:'2026-11-02'})).rows[0].followup.caseKey,before.caseKey);
 f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,actor_id,reason,updated_at) VALUES(?,'scoped',?,'TEST',?)").run(finance.id,admin.id,new Date().toISOString());
 assert.ok(!(await f.read()).reviewers.some(u=>u.id===finance.id));
 await assert.rejects(assign(finance.id),/总部核算权限/);
 assert.equal((await reconciliationTasks(f.db,finance)).length,0);
 const pending=await readClosureCenter(f.db,admin,{kind:'operating_finance',queue:'handoff'});
 assert.ok(pending.items.some(c=>c.key===before.caseKey&&c.needsTransfer));
 await assign(admin.id,'2026-11-02');
 const after=(await f.read(admin,{to:'2026-11-03'})).rows[0].followup;
 assert.equal(after.caseKey,before.caseKey);assert.equal(after.owner,admin.name);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM reconciliation_cases WHERE kind='operating_finance'").get().n,1);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM reconciliation_events WHERE case_key=?').get(after.caseKey).n,2);
 await assert.rejects(assign(admin.id),/较早/);
});
test('跨日缺日报按店铺和来源合并，补齐后必须重查来源才能结案',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-03T08:00:00Z')});
 const f=await setup(t),{admin,finance}=f.users;
 const work=()=>readClosureCenter(f.db,admin,{kind:'operating_finance'});
 let r=await work();
 assert.equal(r.items.length,2);assert.ok(r.items.every(x=>x.scope.source==='salesDays'&&x.state==='unregistered'));
 const {key}=r.items.find(c=>c.scope.shopId==='1');
 await mutateClosureCenter(f.db,admin,{action:'assign',items:[{key,version:0}],version:r.version,ownerId:finance.id,reviewDate:'2099-01-01',evidence:'TEST check daily sync'});
 t.mock.timers.tick(86400000);
 r=await work();assert.equal(r.items.length,2);
 const c=r.items.find(i=>i.key===key);
 assert.equal(c.ownerId,finance.id);assert.equal(c.reviewDate,'2099-01-01');assert.match(c.issue,/2 天/);assert.ok(c.sourceChanged);
 assert.match(c.action.href,/to=2026-11-03/);
 const s=(await f.read(finance,{to:'2026-11-03'})).rows[0].sourceReviews;
 assert.equal(s.length,1);assert.equal(s[0].owner,finance.name);
 for(const d of ['2026-11-02','2026-11-03'])await f.service.sync(admin,{date:d});
 r=await work();assert.ok(r.items.find(i=>i.key===key)?.awaitingRecheck);
 assert.equal(f.sqlite.prepare('SELECT state FROM reconciliation_cases WHERE case_key=?').get(key).state,'working');
 const done=await mutateClosureCenter(f.db,admin,{action:'refresh',keys:[key],version:r.version});
 assert.equal(done.resolved,1);assert.equal((await work()).items.length,0);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM reconciliation_cases').get().n,1);
});
