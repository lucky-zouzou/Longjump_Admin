import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {systemFixture,svc,race} from './system-fixture.mjs';
import {readClearance} from '../lib/clearance-data.mjs';
import {clearanceExport} from '../lib/clearance-export.mjs';
const now=new Date('2026-11-04T05:00:00Z');
mock.timers.enable({apis:['Date'],now});
const payload=(extra={})=>({site:'印尼',channel:'TikTok',businessDate:'2026-11-03',sourceBatchRef:crypto.randomUUID(),importKey:crypto.randomUUID(),fileName:'TEST-ONLY日报.xlsx',rows:[{sku:'BAG-A',qty:3,amount:300}],reportKind:'complete',fullDayConfirmed:true,...extra});
function setup(t){const f=systemFixture();t.after(()=>f.sqlite.close());
 f.plan=(site='印尼',channel='TikTok',extra={})=>{const id=crypto.randomUUID();f.sqlite.prepare("INSERT INTO clearance_lines(id,month,site,channel,sku,owner_id,status,data_json,created_by,started_on,ended_on,created_at,updated_at) VALUES(?,'2026-11',?,?,'BAG-A','id-ops','active',?,'admin-1',?,?,'2026-11-03','2026-11-03')").run(id,site,channel,JSON.stringify({start:'2026-11-03',end:'2026-11-30',targetQty:8,...extra.data}),extra.started_on||'2026-11-03',extra.ended_on||null);return id;};
 f.read=(a=f.users.admin,at=now)=>readClearance(f.db,a,'2026-11',at);
 f.item=async id=>(await f.read()).items.find(r=>r.id===id);
 f.stockQty=(site='印尼',channel='TikTok')=>f.sqlite.prepare("SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku='BAG-A'").get(site,channel).qty;
 return f;
}
test('real daily import deducts once and links SKU progress, batches and current stock; reads never deduct',async t=>{const f=setup(t),id=f.plan();
 const p=payload(),result=await (await svc.salesImport(f.users.indonesia,p)).json();
 for(let i=0;i<2;i++){const r=await f.item(id);assert.equal(r.stock.available,7);assert.equal(r.progress.qty,3);assert.equal(r.progress.knownRemaining,5);assert.equal(r.progress.netDeductedQty,3);assert.equal(r.progress.stockMatched,true);assert.equal(r.progress.batches[0].id,result.importId);assert.equal(r.progress.daily[0].status,'complete');}
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM inventory_movements').get().n,1);
 for(const dup of [p,payload({fileName:'另存同一日报.xlsx'}),payload({rows:[{sku:'BAG-A',qty:4,amount:350}]})])await assert.rejects(svc.salesImport(f.users.indonesia,dup),e=>e.status===409);
 assert.equal(f.stockQty(),7);assert.equal((await f.item(id)).progress.qty,3);
});
test('partial and today sales reduce live inventory and update progress without pretending to be full days',async t=>{const f=setup(t),id=f.plan();
 await svc.salesImport(f.users.indonesia,payload({reportKind:'partial'}));await svc.salesImport(f.users.indonesia,payload({businessDate:'2026-11-04',rows:[{sku:'BAG-A',qty:2,amount:200}]}));
 const r=await f.item(id);assert.equal(r.progress.qty,5);assert.equal(r.stock.available,5);assert.equal(r.summary.qty,3);assert.equal(r.summary.profit,null);assert.deepEqual(r.progress.daily.map(d=>d.status),['partial','in_progress']);assert.equal(r.progress.verified,false);assert.equal(r.progress.knownRemaining,3);
});
test('missing quantities are not zero; full scope report without target SKU is a verified zero',async t=>{const f=setup(t),id=f.plan();
 assert.equal((await f.item(id)).progress.daily[0].qty,null);
 await svc.salesImport(f.users.indonesia,payload({rows:[{sku:'BAG-B',qty:2,amount:200}]}));
 const r=await f.item(id);assert.equal(r.progress.daily[0].qty,0);assert.equal(r.progress.daily[0].status,'complete');assert.equal(r.progress.netDeductedQty,0);assert.equal(r.stock.available,10);
});
test('cost-only row cannot turn missing sales into zero; missing amount does not hide known quantities',async t=>{const f=setup(t),id=f.plan();
 await svc.salesImport(f.users.indonesia,payload({rows:[{sku:'BAG-A',qty:0,adCost:15}],reportKind:'cost'}));
 assert.equal((await f.item(id)).progress.daily[0].qty,null);assert.equal((await f.item(id)).progress.daily[0].status,'missing');
 await svc.salesImport(f.users.indonesia,payload({rows:[{sku:'BAG-A',qty:2}]}));const r=await f.item(id);
 assert.equal(r.progress.qty,2);assert.equal(r.progress.stockMatched,true);assert.equal(r.progress.daily[0].status,'complete');assert.equal(r.summary.revenue,null);assert.equal(r.stock.available,8);
});
test('correction replaces quantity, restores old stock and preserves both batch traces; reversal restores once',async t=>{const f=setup(t),id=f.plan(),p=payload();
 const first=await (await svc.salesImport(f.users.indonesia,p)).json();
 const next=await (await svc.correctSalesImport(f.users.indonesia,{...p,importId:first.importId,reason:'平台核对销售数量修订',rows:[{sku:'BAG-A',qty:1,amount:100}]})).json();
 let r=await f.item(id);assert.equal(r.stock.available,9);assert.equal(r.progress.qty,1);assert.equal(r.progress.deductedQty,4);assert.equal(r.progress.reversedQty,3);assert.equal(r.progress.netDeductedQty,1);assert.equal(r.progress.batches.length,2);assert(r.progress.stockMatched);assert.equal(r.progress.daily[0].status,'partial');
 await svc.reverseSalesImport(f.users.indonesia,{importId:next.importId,reason:'撤销错误的销售导入'});
 r=await f.item(id);assert.equal(r.stock.available,10);assert.equal(r.progress.qty,0);assert.equal(r.progress.netDeductedQty,0);assert(r.progress.stockMatched);assert.equal(r.progress.daily[0].qty,null);
 await assert.rejects(svc.reverseSalesImport(f.users.indonesia,{importId:next.importId,reason:'再次撤销同一个批次'}),e=>e.status===409);assert.equal(f.stockQty(),10);
});
test('five sites both platforms remain independent and operator only sees permitted scope',async t=>{const f=setup(t);for(const site of ['印尼','马来西亚','泰国','越南','菲律宾']){f.stock('BAG-A',10,20,site);for(const channel of ['TikTok','Shopee']){f.plan(site,channel);const actor={id:'ops-'+site+'-'+channel,name:'测试运营',role:'运营',site,channel};f.sqlite.prepare('INSERT INTO users(id,email,name,role,site,channel,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(actor.id,actor.id+'@example.test',actor.name,actor.role,site,channel,'2026-11-01','2026-11-01');await svc.salesImport(actor,payload({site,channel,rows:[{sku:'BAG-A',qty:channel==='TikTok'?2:4}]}));}}
 const all=await f.read();assert.equal(all.items.length,10);for(const r of all.items){assert.equal(r.progress.qty,r.channel==='TikTok'?2:4);assert.equal(r.stock.available,r.channel==='TikTok'?8:16);assert(r.progress.stockMatched);assert.equal(r.progress.batches.length,1);}
 const own=await f.read(f.users.indonesia);assert.equal(own.items.length,1);assert.equal(own.items[0].site,'印尼');assert.equal(own.items[0].channel,'TikTok');assert.equal((await f.read(f.users.finance)).items.length,10);
});
test('current stock includes other adjustments and reservations, not opening minus sales; does not claim refund restocked',async t=>{const f=setup(t),id=f.plan();await svc.salesImport(f.users.indonesia,payload());
 await svc.inventoryAdjust(f.users.admin,{site:'印尼',channel:'TikTok',sku:'BAG-A',countedQty:12,reason:'实盘核实调整库存数量'});
 f.sqlite.prepare("UPDATE inventory_balances SET reserved_qty=2 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();
 const r=await f.item(id);assert.equal(r.stock.qty,12);assert.equal(r.stock.available,10);assert.equal(r.progress.netDeductedQty,3);assert.equal(r.progress.reversedQty,0);assert(r.progress.stockMatched);
});
test('business-date attribution excludes pre-start and after-stop sales even when imported today',async t=>{const f=setup(t),id=f.plan('印尼','TikTok',{ended_on:'2026-11-03'});
 for(const businessDate of ['2026-11-02','2026-11-03','2026-11-04'])await svc.salesImport(f.users.indonesia,payload({businessDate,rows:[{sku:'BAG-A',qty:1,amount:100}]}));
 const r=await f.item(id);assert.equal(r.progress.qty,1);assert.equal(r.progress.netDeductedQty,1);assert.equal(r.stock.available,7);assert.equal(r.progress.daily.length,1);assert.equal(r.progress.verified,true);
});
test('stock ledger missing or wrong is exposed per batch without writing a compensating deduction',async t=>{const f=setup(t),id=f.plan();
 f.sqlite.exec("CREATE TRIGGER test_skip_move BEFORE INSERT ON inventory_movements BEGIN SELECT RAISE(IGNORE); END");await svc.salesImport(f.users.indonesia,payload());
 const r=await f.item(id);assert.equal(r.progress.stockMatched,false);assert.equal(r.progress.batches[0].matched,false);assert.equal(r.progress.knownRemaining,null);assert.equal(r.progress.completionPct,null);assert(r.alerts.some(s=>s.includes('扣库流水')));assert.equal(f.stockQty(),7);
});
test('concurrent duplicate import cannot double count clearance or stock',async t=>{const f=setup(t),id=f.plan(),p=payload();const results=await race(f,()=>svc.salesImport(f.users.indonesia,p),()=>svc.salesImport(f.users.indonesia,p));assert.equal(results.filter(r=>r.ok).length,1);const r=await f.item(id);assert.equal(r.progress.qty,3);assert.equal(r.stock.available,7);assert(r.progress.stockMatched);});
test('daily export preserves missing as blank and includes batch IDs, reversal and stock values',async t=>{const f=setup(t);f.plan();await svc.salesImport(f.users.indonesia,payload());const data=await f.read(),sheets=clearanceExport(data),daily=sheets.find(s=>s.name==='每日销量扣库核对'),sources=sheets.find(s=>s.name==='销售扣库批次凭据');assert.equal(daily.rows[1][4],3);assert.equal(daily.rows[2][4],null);assert.equal(sources.rows[1][4],data.items[0].progress.batches[0].id);assert.equal(sheets.find(s=>s.name==='销售与库存联动').rows[1][10],7);});
test('read rejects a concurrent sales/stock revision instead of returning a mixed snapshot',async t=>{const f=setup(t);f.plan();const prepare=f.db.prepare;let reads=0;f.db.prepare=sql=>{if(sql==='SELECT * FROM inventory_balances'&&++reads===1)f.sqlite.prepare("UPDATE inventory_balances SET qty=qty+1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();return prepare(sql);};await assert.rejects(f.read(),e=>e.status===409);});

test('ERP sales advance clearance without local deduction. A second local deduction is flagged even after reversal',async t=>{
 const f=setup(t),id=f.plan(),s=f.sqlite;
 s.exec(`INSERT INTO sales_imports(id,import_key,site,channel,business_date,row_count,total_qty,report_kind,actor_id,created_at,inventory_effect)
  VALUES('external','QIANYI:test','印尼','TikTok','2026-11-03',1,3,'complete','admin-1','2026-11-04','external');
  INSERT INTO sales_records(id,import_id,site,channel,business_date,sku,qty,currency,reported_amount,actor_id,created_at)
  VALUES('erp-row','external','印尼','TikTok','2026-11-03','BAG-A',3,'IDR',300,'admin-1','2026-11-04');`);
 const r=await f.item(id);
 assert.equal(r.progress.stockMatched,true);
 assert.equal(r.progress.externalQty,3);
 assert.equal(r.progress.netDeductedQty,0);
 assert.equal(r.progress.knownRemaining,5);
 assert.equal(f.stockQty(),10);
 const sheets=clearanceExport(await f.read());
 assert.match(sheets.find(x=>x.name==='销售扣库批次凭据').rows[1].at(-1),/千易接管/);
 s.exec("UPDATE sales_imports SET reversed_at='2026-11-04' WHERE id='external'");
 assert.equal((await f.item(id)).progress.stockMatched,false);
 s.exec("UPDATE sales_records SET reversed_at='2026-11-04' WHERE import_id='external'");
 const corrected=(await f.item(id)).progress;
 assert.equal(corrected.stockMatched,true);
 assert.equal(corrected.externalQty,0);
 s.exec(`INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at)
  VALUES('err','印尼','TikTok','BAG-A','A','销售导入',-3,7,'销售导入','external','','admin-1','2026-11-04')`);
 assert.equal((await f.item(id)).progress.stockMatched,false);
});
