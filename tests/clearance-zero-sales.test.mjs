import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {systemFixture,svc} from './system-fixture.mjs';
import {readClearanceZeroSales} from '../lib/clearance-zero-sales.mjs';
import {zeroSalesCandidateExport} from '../lib/clearance-zero-export.mjs';
import {mutateClearance,readClearance} from '../lib/clearance.mjs';
import {shiftDay} from '../lib/promotion-model.mjs';
import {zeroSalesNotifications} from '../lib/zero-sales-notifications.mjs';
import {readPromotions,campaignMetrics} from '../lib/promotions.mjs';
import {zeroSalesAlert,zeroSalesAlertSite} from '../lib/zero-sales-alert-model.mjs';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';
import {readWorkspaceRoute,workspaceUrl} from '../lib/workspace-model.mjs';
const now=new Date('2026-11-04T05:00:00Z');
mock.timers.enable({apis:['Date'],now});
const sites=['印尼','马来西亚','泰国','越南','菲律宾'];
const dates=Array.from({length:30},(_,i)=>shiftDay('2026-11-03',-i));
function setup(t){const f=systemFixture();t.after(()=>f.sqlite.close());
 f.read=(a=f.users.admin,at=now,detail=null)=>readClearanceZeroSales(f.db,a,'2026-11',at,detail);
 f.zero=(site='印尼',channel='TikTok',days=dates)=>{for(const date of days){const id=crypto.randomUUID();f.sqlite.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) VALUES(?,?,?,?,?,0,0,'admin-1',?,'zero')").run(id,id,date,site,channel,date);}};
 f.cost=(site='印尼',version=1,date='2026-10-01',total=250000)=>f.sqlite.prepare("INSERT INTO product_cost_versions(id,sku,site,version,total,currency,basis,effective_date,source_json,import_id,reason,actor_id,actor_name,created_at) VALUES(?,'BAG-A',?,?,?,'CNY','landed',?,'{}','TEST','TEST成本','finance-1','财务',?)").run(crypto.randomUUID(),site,version,total,date,date);
 f.verify=(site='印尼',channel='TikTok')=>f.sqlite.prepare("INSERT INTO promotion_availability VALUES(?,?,'BAG-A','2026-10-01','2026-10-01','2026-11-03','TEST-WAREHOUSE','测试连续在售有货','admin-1','2026-11-04')").run(site,channel);
 f.item=async(site='印尼',sku='BAG-A')=>(await f.read()).items.find(r=>r.site===site&&r.sku===sku);
 f.apply=(extra={},actor=f.users.indonesia)=>mutateClearance(f.db,actor,{action:'create',operationId:crypto.randomUUID(),month:'2026-11',site:'印尼',channel:'TikTok',sku:'BAG-A',ownerId:'id-ops',start:'2026-11-04',end:'2026-11-30',targetQty:5,proposedPrice:100000,reason:'完整日报零销量，连续有货待核实',strategy:'核查流量后调整素材并申请优惠',sourceZeroSales:true,...extra},now);
 return f;
}
const sale=(extra={})=>({site:'印尼',channel:'TikTok',businessDate:'2026-11-04',sourceBatchRef:crypto.randomUUID(),importKey:crypto.randomUUID(),fileName:'TEST零动销日报.xlsx',rows:[{sku:'BAG-A',qty:3,amount:300000}],reportKind:'complete',fullDayConfirmed:true,...extra});
test('five sites discover inventory without a plan; country SKU counts once and costs use effective site version',async t=>{const f=setup(t);for(const [i,site] of sites.entries()){f.stock('BAG-A',10,20,site);f.zero(site,'TikTok');f.zero(site,'Shopee');f.cost(site,1,'2026-10-01',(i+1)*100000);f.cost(site,2,'2026-11-10',9990000);}
 const result=await f.read();for(const [i,site] of sites.entries()){const r=result.items.find(r=>r.site===site&&r.sku==='BAG-A'),card=result.sites.find(s=>s.site===site);assert.equal(r.status,'verify');assert.equal(r.available,30);assert.equal(r.recentQty,0);assert.equal(r.referenceCost.unitCny,(i+1)*10);assert.equal(r.referenceCost.version,1);assert(r.channels.every(c=>c.canApply));assert.equal(card.zeroSkus,site==='印尼'?2:1);}
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM clearance_lines').get().n,0);assert.equal(result.scope,'site');
});
test('historical continuous availability separates confirmed zero from zero volume awaiting verification',async t=>{const f=setup(t);f.zero();f.zero('印尼','Shopee');f.verify();f.verify('印尼','Shopee');assert.equal((await f.item()).status,'zero');f.sqlite.prepare("INSERT INTO promotion_stock_days VALUES('印尼','TikTok','BAG-A','2026-11-02',0,'2026-11-02T01:00:00Z','2026-11-02T02:00:00Z')").run();assert.equal((await f.item()).status,'verify');});
test('missing, partial and cost-only reports stay pending, never zero; absent cost stays null',async t=>{const f=setup(t);f.zero('印尼','Shopee');f.zero('印尼','TikTok',dates.slice(1));for(const kind of [null,'partial','cost']){if(kind){f.sqlite.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) VALUES(?,?,'2026-11-03','印尼','TikTok',0,0,'id-ops','2026-11-03',?)").run(kind,kind,kind);}const r=await f.item();assert.equal(r.status,'pending');assert.equal(r.recentQty,null);assert.equal(r.referenceCost,null);assert.equal(r.channels[0].canApply,false);assert(r.channels[0].missing.includes('2026-11-03'));}await assert.rejects(f.apply(),e=>e.status===409);});
test('other platform sales cannot be labelled country zero; current positive sales mark recovery and deduct only once',async t=>{const f=setup(t);f.zero();f.zero('印尼','Shopee');const p=sale();await svc.salesImport(f.users.indonesia,p);for(let i=0;i<2;i++){const r=await f.item();assert.equal(r.status,'recovering');assert.equal(r.available,17);assert.equal(r.todayQty,3);assert.equal(r.channels[0].canApply,false);}assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,1);await assert.rejects(svc.salesImport(f.users.indonesia,p),e=>e.status===409);await assert.rejects(f.apply(),e=>e.status===409);
 const next=await f.read(f.users.admin,new Date('2026-11-05T05:00:00Z'));const r=next.items.find(r=>r.site==='印尼'&&r.sku==='BAG-A');assert.notEqual(r.status,'zero');assert.notEqual(r.status,'verify');assert.equal(r.knownRecentQty,3);
});
test('full other-SKU reports make missing SKU rows zero, platform sale keeps country classified separately',async t=>{const f=setup(t);f.zero('印尼','Shopee');f.zero('印尼','TikTok',dates.slice(1));await svc.salesImport(f.users.indonesia,sale({businessDate:'2026-11-03',rows:[{sku:'BAG-B',qty:1}]}));let r=await f.item();assert.equal(r.status,'verify');assert.equal(r.channels[0].recentQty,0);const rb=await f.item('印尼','BAG-B');assert.equal(rb.status,'channel_zero');assert.equal(rb.knownRecentQty,1);});
test('operator can only read own site/platform; finance sees all; factory cannot read costs',async t=>{const f=setup(t);const own=await f.read(f.users.indonesia);assert.equal(own.scope,'channel');assert(own.items.every(r=>r.site==='印尼'&&r.channels.length===1&&r.channels[0].channel==='TikTok'));assert((await f.read(f.users.finance)).items.some(r=>r.site==='马来西亚'));await assert.rejects(f.read({role:'工厂'}),e=>e.status===403);await assert.rejects(f.read(f.users.indonesia,now,{site:'马来西亚',channel:'TikTok',sku:'BAG-A'}),e=>e.status===404);await assert.rejects(f.apply({site:'马来西亚'}),e=>e.status===403);});
test('one-click proposal preserves verified source, is idempotent, and returns existing plan for followup',async t=>{const f=setup(t);f.zero();f.cost();const op=crypto.randomUUID(),a=await f.apply({operationId:op}),again=await f.apply({operationId:op});assert.deepEqual(a,again);const line=f.sqlite.prepare('SELECT * FROM clearance_lines WHERE id=?').get(a.id),d=JSON.parse(line.data_json);assert.equal(line.status,'draft');assert.equal((await readClearance(f.db,f.users.indonesia,'2026-11',now)).items[0].currency,'IDR');assert.equal(d.zeroSalesSource.qty,0);assert.equal(d.zeroSalesSource.costRef.unitCny,25);assert.equal(d.zeroSalesSource.available,10);assert.equal(d.zeroSalesSource.historyVerified,false);assert.equal((await f.read(f.users.indonesia)).items[0].channels[0].plan.id,a.id);await assert.rejects(f.apply(),/已有计划/);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);});
test('all five countries can self-apply in their local currency without overriding ownership',async t=>{const f=setup(t);for(const [i,site] of sites.entries()){f.stock('BAG-A',10,20,site);f.zero(site,'TikTok');const actor={id:'TEST-'+i,role:'运营',site,channel:'TikTok'};f.sqlite.prepare("INSERT INTO users(id,email,name,role,site,channel,created_at,updated_at) VALUES(?,?,?,'运营',?,'TikTok','2026-11-01','2026-11-01')").run(actor.id,actor.id+'@test.invalid',actor.id,site);const x=await f.apply({site,ownerId:'admin-1'},actor),line=f.sqlite.prepare('SELECT * FROM clearance_lines WHERE id=?').get(x.id);assert.equal(line.owner_id,actor.id);assert.equal((await readClearance(f.db,actor,'2026-11',now)).items[0].currency,['IDR','MYR','THB','VND','PHP'][i]);}});
test('changed stock, missing stock, invalid reservation and cost incompleteness are explicit',async t=>{const f=setup(t);f.zero();await assert.rejects(f.apply({targetQty:11}),/可售库存/);f.sqlite.prepare("UPDATE inventory_balances SET reserved_qty=11 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();let r=await f.item();assert.equal(r.available,null);assert.equal(r.channels[0].stockValid,false);await assert.rejects(f.apply(),e=>e.status===409);f.sqlite.prepare("DELETE FROM inventory_balances WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();r=await f.item();assert.equal(r.available,null);assert.equal(r.knownAvailable,10);});
test('ongoing previous-month plan and legacy promotion route to original record instead of duplicate campaign',async t=>{const f=setup(t);f.zero();f.sqlite.prepare("INSERT INTO clearance_lines(id,month,site,channel,sku,owner_id,status,data_json,created_by,created_at,updated_at) VALUES('old','2026-10','印尼','TikTok','BAG-A','id-ops','active','{}','admin-1','2026-10-01','2026-10-01')").run();assert.equal((await f.item()).channels[0].plan.id,'old');await assert.rejects(f.apply(),e=>e.status===409);f.zero('印尼','Shopee');f.sqlite.prepare("INSERT INTO promotions(id,site,channel,sku,owner_id,owner_name,status,data_json,created_at,updated_at) VALUES('p','印尼','Shopee','BAG-A','id-ops','TEST','active','{}','2026-10-01','2026-10-01')").run();assert.equal((await f.item()).channels[1].promotion.id,'p');assert.equal((await f.item()).channels[1].canApply,false);});
test('corrections and reversal reflect live stock and trace originals; missing ledger is never repaired by reading',async t=>{const f=setup(t);f.zero();const p=sale(),first=await (await svc.salesImport(f.users.indonesia,p)).json();const second=await (await svc.correctSalesImport(f.users.indonesia,{...p,importId:first.importId,reason:'测试日报数量核实修订',rows:[{sku:'BAG-A',qty:1}]})).json();let d=await f.read(f.users.indonesia,now,{site:'印尼',channel:'TikTok',sku:'BAG-A'});assert.equal(d.available,9);assert.equal(d.progress.netDeductedQty,1);assert.equal(d.progress.batches.length,2);assert(d.stockMatched);await svc.reverseSalesImport(f.users.indonesia,{importId:second.importId,reason:'核对后冲销错误批次'});d=await f.read(f.users.indonesia,now,{site:'印尼',channel:'TikTok',sku:'BAG-A'});assert.equal(d.available,10);assert.equal(d.progress.netDeductedQty,0);assert(d.canApply);
 f.sqlite.exec('CREATE TRIGGER test_skip_move BEFORE INSERT ON inventory_movements BEGIN SELECT RAISE(IGNORE); END');await svc.salesImport(f.users.indonesia,sale());d=await f.read(f.users.indonesia,now,{site:'印尼',channel:'TikTok',sku:'BAG-A'});assert.equal(d.stockMatched,false);assert.equal(d.available,7);assert(!d.canApply);
});
test('read snapshot rejects concurrent stock revision; export preserves missing values',async t=>{const f=setup(t),result=await f.read(),exported=zeroSalesCandidateExport(result);assert.equal(exported[1][6],null);assert.equal(exported[1][12],null);const prepare=f.db.prepare;let changed=false;f.db.prepare=sql=>{if(!changed&&sql.includes('FROM inventory_balances WHERE')){changed=true;f.sqlite.prepare("UPDATE inventory_balances SET qty=qty+1 WHERE site='印尼' AND sku='BAG-A'").run();}return prepare(sql);};await assert.rejects(f.read(),e=>e.status===409);});
test('proposal transaction rejects a concurrent newly imported sale',async t=>{const f=setup(t);f.zero();const batch=f.db.batch;let changed=false;f.db.batch=async stmts=>{if(!changed){changed=true;await svc.salesImport(f.users.indonesia,sale());}return batch(stmts);};await assert.rejects(f.apply(),e=>e.status===409);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM clearance_lines').get().n,0);});
test('legacy overlapping other-SKU sales invalidate zero-day completeness for this SKU',async t=>{const f=setup(t);f.zero();f.zero('印尼','Shopee');for(const tr of f.sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='sales_records'").all().filter(t=>t.sql.includes('sales_summary_overlap')))f.sqlite.exec('DROP TRIGGER '+tr.name);
 for(const i of [1,2]){const id='TEST-overlap-'+i;f.sqlite.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind) VALUES(?,?,'2026-11-03','印尼','TikTok',1,1,'id-ops','2026-11-03','partial')").run(id,id);f.sqlite.prepare("INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,actor_id,created_at) VALUES(?,?,'2026-11-03','印尼','TikTok','BAG-B',1,'IDR','id-ops','2026-11-03')").run(id,id);}
 const r=await f.item();assert.equal(r.status,'pending');assert.equal(r.channels[0].coverage,29);assert.equal(r.channels[0].recentQty,null);assert.equal(r.channels[0].canApply,false);const d=await f.read(f.users.indonesia,now,{site:'印尼',channel:'TikTok',sku:'BAG-A'});assert.equal(d.progress.daily.find(d=>d.date==='2026-11-03').status,'overlap');
 const alerts=await zeroSalesNotifications(f.db,f.users.indonesia,now);
 assert.equal(alerts[0].alert.total,1);
 assert.equal(alerts[0].alert.pending,1);
 assert.equal(alerts[0].alert.confirmed,0);
 const promo=await readPromotions(f.db,f.users.indonesia,now);
 assert.equal(promo.alerts.find(r=>r.sku==='BAG-A').coverage,29);
 const scope={site:'印尼',channel:'TikTok',sku:'BAG-A',data:{start:'2026-11-03',stop:{date:'2026-11-03'},end:'2026-11-03',price:1,original:2,qty:5,budget:10}};
 assert.equal((await campaignMetrics(f.db,scope,now)).coverage,0);
 assert.equal((await campaignMetrics(f.db,{...scope,channel:'Shopee'},now)).coverage,1);
});

function notificationsFixture(t){const f=setup(t);f.sqlite.exec('UPDATE inventory_balances SET qty=0');f.stock('BAG-A',10,10);return f;}
test('daily notices reach finance, admin and leads across five sites, operators only own scope',async t=>{const f=notificationsFixture(t);for(const site of sites){f.stock('BAG-A',10,20,site);for(const ch of ['TikTok','Shopee']){f.zero(site,ch);f.verify(site,ch);}f.cost(site);}
 for(const actor of [f.users.admin,f.users.finance,{role:'运营主管'}]){const tasks=await zeroSalesNotifications(f.db,actor,now);assert.equal(tasks.length,5);assert(tasks.every(t=>t.alert.confirmed===1&&t.alert.available===30&&t.alert.knownValueCny===750));assert.equal(new Set(tasks.map(t=>t.id)).size,5);}
 const own=await zeroSalesNotifications(f.db,f.users.indonesia,now);assert.equal(own.length,1);assert.equal(own[0].alert.site,'印尼');assert.equal(own[0].alert.channel,'TikTok');assert.equal(own[0].alert.available,10);assert.equal(own[0].alert.knownValueCny,250);
 for(const role of ['工厂','海运','销售','供应链','达人BD'])assert.deepEqual(await zeroSalesNotifications(f.db,{role},now),[]);
 assert.deepEqual(await zeroSalesNotifications(f.db,{role:'运营',site:'印尼'},now),[]);
});
test('confirmed notices require complete reports AND verified stock history; missing fees remain unknown',async t=>{const f=notificationsFixture(t);f.zero();let a=(await zeroSalesNotifications(f.db,f.users.indonesia,now))[0].alert;assert.equal(a.confirmed,0);assert.equal(a.verify,1);assert.equal(a.pending,0);assert.equal(a.missingCosts,1);f.verify();a=(await zeroSalesNotifications(f.db,f.users.indonesia,now))[0].alert;assert.equal(a.confirmed,1);
 f.sqlite.prepare("UPDATE sales_imports SET report_kind='partial' WHERE business_date='2026-11-03'").run();a=(await zeroSalesNotifications(f.db,f.users.indonesia,now))[0].alert;assert.equal(a.pending,1);assert.equal(a.confirmed,0);assert.equal(a.verify,0);
});
test('one platform recovery removes its reminder without hiding idle stock on the other platform',async t=>{const f=notificationsFixture(t);f.zero();f.zero('印尼','Shopee');f.verify();f.verify('印尼','Shopee');f.cost();await svc.salesImport(f.users.indonesia,sale());assert.deepEqual(await zeroSalesNotifications(f.db,f.users.indonesia,now),[]);
 const a=(await zeroSalesNotifications(f.db,f.users.finance,now))[0].alert;assert.equal(a.confirmed,1);assert.equal(a.available,10);assert.equal(a.knownValueCny,250);const row=await f.item();assert.equal(row.status,'recovering');assert.equal(zeroSalesAlert(row).channels[0].channel,'Shopee');
 f.stock('BAG-A',7,0);assert.deepEqual(await zeroSalesNotifications(f.db,f.users.finance,now),[]);
});
test('repeated notice refresh and same problem on next day reuse identity, never create plans or deduct stock',async t=>{const f=notificationsFixture(t);f.zero();f.verify();const first=await zeroSalesNotifications(f.db,f.users.indonesia,now),again=await zeroSalesNotifications(f.db,f.users.indonesia,now);assert.deepEqual(first,again);f.zero('印尼','TikTok',['2026-11-04']);f.sqlite.prepare("UPDATE promotion_availability SET verified_through='2026-11-04'").run();const next=await zeroSalesNotifications(f.db,f.users.indonesia,new Date('2026-11-05T05:00Z'));assert.equal(next[0].id,first[0].id);assert.equal(next[0].alert.start,'2026-10-06');assert.equal(next[0].alert.cutoff,'2026-11-04');
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM clearance_lines').get().n,0);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,0);assert.equal(f.sqlite.prepare("SELECT qty FROM inventory_balances WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").get().qty,10);
});
test('daily notice links roundtrip into the exact site and shared candidate filter, including partial-platform zero',async t=>{const f=notificationsFixture(t);f.zero();f.zero('印尼','Shopee');await svc.salesImport(f.users.indonesia,sale({businessDate:'2026-11-03'}));const tasks=await zeroSalesNotifications(f.db,f.users.admin,now),pool=await f.read();const route=readWorkspaceRoute(workspaceUrl({page:tasks[0].tab,view:tasks[0].view,month:tasks[0].month}).slice(1));const site=zeroSalesAlertSite(route.view);assert.equal(site,'印尼');assert.equal(route.page,'clearance');assert.equal(pool.items.filter(r=>r.site===site&&zeroSalesAlert(r)).length,tasks[0].alert.total);assert.equal(pool.items.find(r=>r.site===site).status,'channel_zero');assert.equal(zeroSalesAlertSite('zero-alerts:invalid'),'');
});
test('workspace badge and overview share one notice per site, without duplicate legacy zero task',async t=>{const f=notificationsFixture(t);f.zero();f.verify();const tasks=await workspaceTasks(f.db,f.users.finance);assert.equal(tasks.filter(t=>t.kind==='zero-sales-alert').length,1);assert(!tasks.some(t=>t.title==='跟进零销量SKU'));assert(tasks.find(t=>t.kind==='zero-sales-alert').alert.next.includes('核对成本'));
 svc.setActor(f.users.finance);const response=await svc.GET(new Request('http://localhost/api/system?module=overview'));assert.equal(response.status,200);const body=await response.json();assert.equal(body.myTasks.find(t=>t.kind==='zero-sales-alert').alert.site,'印尼');
});
test('existing clearance followup stays visible and links to its plan instead of creating a daily duplicate',async t=>{const f=notificationsFixture(t);f.zero();const created=await f.apply();const a=(await zeroSalesNotifications(f.db,f.users.indonesia,now))[0].alert;assert.equal(a.following,1);assert.equal((await f.read(f.users.indonesia)).items[0].channels[0].plan.id,created.id);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM clearance_lines').get().n,1);});
test('local midnight changes each site window independently, including month-boundary plan lookup',async t=>{const f=notificationsFixture(t);f.stock('BAG-A',10,10,'马来西亚');const at=new Date('2026-10-31T16:30Z');f.sqlite.prepare("INSERT INTO clearance_lines(id,month,site,channel,sku,owner_id,status,data_json,created_by,created_at,updated_at) VALUES('new-month','2026-11','马来西亚','TikTok','BAG-A','my-ops','draft','{}','admin-1','2026-10-31','2026-10-31')").run();const tasks=await zeroSalesNotifications(f.db,f.users.finance,at),id=tasks.find(t=>t.alert.site==='印尼'),my=tasks.find(t=>t.alert.site==='马来西亚');assert.equal(id.month,'2026-10');assert.equal(id.alert.cutoff,'2026-10-30');assert.equal(my.month,'2026-11');assert.equal(my.alert.cutoff,'2026-10-31');assert.equal(my.alert.following,1);});


test('known new products stay observing, cannot auto-propose clearance and do not notify finance or operators',async t=>{
 const f=notificationsFixture(t);f.zero();f.zero('印尼','Shopee');f.verify();f.verify('印尼','Shopee');
 f.sqlite.prepare("UPDATE promotion_availability SET listed_since='2026-10-06' WHERE site='印尼'").run();
 const r=await f.item();assert.equal(r.status,'observing');assert(r.channels.every(c=>c.newProduct&&!c.canApply));
 const exported=zeroSalesCandidateExport({items:[r],generatedAt:now.toISOString(),windowDays:30});assert.equal(exported[1][21],'新品未满30天，观察中');assert.equal(exported[1][22],30);
 for(const actor of [f.users.indonesia,f.users.finance,f.users.admin])assert.deepEqual(await zeroSalesNotifications(f.db,actor,now),[]);
 await assert.rejects(f.apply(),e=>e.status===409);
 f.sqlite.prepare("UPDATE promotion_availability SET listed_since='2026-10-05' WHERE site='印尼'").run();
 assert.equal((await f.item()).status,'zero');assert.equal((await zeroSalesNotifications(f.db,f.users.finance,now))[0].alert.confirmed,1);
});

test('零动销列表与完整流水在销售、冲销、漏记扣库后给出相同结论',async t=>{
 const f=setup(t);f.zero();
 const check=async(matched,net)=>{
  const detail=await f.read(f.users.indonesia,now,{site:'印尼',channel:'TikTok',sku:'BAG-A'});
  const list=(await f.item()).channels.find(c=>c.channel==='TikTok');
  assert.equal(list.stockMatched,matched);
  assert.equal(list.netDeductedQty,net);
  assert.equal(list.stockMatched,detail.progress.stockMatched);
  assert.equal(list.netDeductedQty,detail.progress.netDeductedQty);
  assert.equal(list.canApply,detail.canApply);
 };
 const batch=await (await svc.salesImport(f.users.indonesia,sale())).json();
 await check(true,3);
 await svc.reverseSalesImport(f.users.indonesia,{importId:batch.importId,reason:'核对后冲销错误批次'});
 await check(true,0);
 f.sqlite.exec('CREATE TRIGGER skip_sale_move BEFORE INSERT ON inventory_movements BEGIN SELECT RAISE(IGNORE); END');
 await svc.salesImport(f.users.indonesia,sale());
 await check(false,0);
});

test('legacy sales without import headers remain unmatched evidence and cannot break the 30-day pool',async t=>{
 const f=setup(t);f.zero();
 for(const [i,date] of [dates[29],dates[7]].entries())f.sqlite.prepare("INSERT INTO sales_records(id,import_id,site,channel,sku,business_date,qty,currency,actor_id,created_at) VALUES(?,?,'印尼','TikTok','BAG-A',?,1,'IDR','id-ops',?)").run('orphan-'+i,'missing-header-'+i,date,date);
 const detail=await f.read(f.users.indonesia,now,{site:'印尼',channel:'TikTok',sku:'BAG-A'});
 assert.equal(detail.stockMatched,false);assert.equal(detail.canApply,false);assert.equal(detail.recentQty,2);
 assert.deepEqual(detail.progress.batches.map(b=>b.date),[dates[29],dates[7]]);assert(detail.progress.batches.every(b=>!b.matched&&b.importedAt===null));
 assert.equal(detail.progress.netDeductedQty,0);assert.equal(detail.progress.qty,2);
 assert((await f.read(f.users.admin)).items.length>0);
});
