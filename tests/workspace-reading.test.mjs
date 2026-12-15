import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {completeSalesDates} from '../lib/sales-completeness.mjs';
import {readEvidenceWorkbench} from '../lib/evidence-workbench.mjs';

test('完整日报只排除同日同 SKU 来自不同未冲销正数批次的日期',()=>{
 const imports=['01','02','03','04'].map(d=>({business_date:'2026-12-'+d,report_kind:'complete'}));
 const row=(day,sku,id,qty=1)=>({business_date:'2026-12-'+day,sku,import_id:id,qty});
 const sales=[row('01','a','one'),row('01','a','one'),row('01','b','two'),
   row('02','a','one'),row('02','a','two'),row('02','a','three'),
   row('03','a','one'),{...row('03','a','two'),reversed_at:'2026-12-04'},
   row('04','a','one'),row('04','a','two',0)];
 assert.deepEqual(completeSalesDates(imports,sales),['2026-12-01','2026-12-03','2026-12-04']);
});

test('工作台摘要按站点和渠道核算，财务只聚合未确认日，未知成本与零库存分开',async t=>{
 const {sqlite,users,db}=fixture();
 t.after(()=>sqlite.close());
 const now=new Date('2026-12-15T16:30:00Z'); // 23:30 in Jakarta, after midnight in Malaysia
 const action=sqlite.prepare("INSERT INTO business_actions (id,site,channel,sku,kind,snapshot_json,due_at,review_at,opened_at,updated_at) VALUES(?,?,?,?,'loss',?,'2026-12-16','2026-12-17','2026-12-14','2026-12-14')");
 for(const [site,channel,sku] of [['印尼','TikTok','BAG-A'],['印尼','TikTok','BAG-B'],['印尼','Shopee','BAG-A'],['马来西亚','TikTok','BAG-A']]){
   action.run(site+channel+sku,site,channel,sku,JSON.stringify({other:'x'.repeat(6000),financeDays:[
    {date:'2026-12-12',status:'confirmed'},{date:'2026-12-13',status:'unknown'},{date:'2026-12-14',status:'unknown'}]}));
 }
 sqlite.exec("UPDATE inventory_balances SET reserved_qty=2 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'; UPDATE inventory_balances SET qty=0 WHERE site='印尼' AND channel='Shopee' AND sku='BAG-A'");
 const cost=sqlite.prepare("INSERT INTO product_cost_versions (id,sku,site,version,total,currency,basis,effective_date,source_json,import_id,reason,actor_id,actor_name,created_at) VALUES(?,'BAG-A',?,?,?,'CNY','landed',?,'{}','test','test','finance-1','财务','2026-12-14')");
 for(const site of ['印尼','马来西亚']){
  cost.run(site+'1',site,1,25000,'2026-12-14');
  cost.run(site+'2',site,2,30000,'2026-12-16');
 }
 const summary=()=>readEvidenceWorkbench(db,users.finance,now,{summary:true});
 const data=await summary();
 assert.equal(data.groupCount,3);
 assert.equal(data.count,6);
 assert(data.items.every(i=>i.kind==='cost'&&i.taskCount===2&&i.firstDate==='2026-12-13'&&i.lastDate==='2026-12-14'));
 const byChannel=(site,channel)=>data.items.find(i=>i.site===site&&i.channel===channel);
 const tk=byChannel('印尼','TikTok');
 assert.equal(tk.skuCount,2);
 assert.equal(tk.unknown,1);
 assert.equal(tk.valueCny,20);
 assert.equal(byChannel('印尼','Shopee').valueCny,0);
 assert.equal(byChannel('马来西亚','TikTok').valueCny,77*3);
 const detail=await readEvidenceWorkbench(db,users.finance,now);
 assert.equal(detail.tasks.filter(d=>d.kind==='cost').length,6);
 assert.equal(detail.tasks.find(d=>d.key===tk.key).sources.actionIds.length,2);
 const operator=await readEvidenceWorkbench(db,users.indonesia,now,{summary:true});
 assert(operator.items.length>0&&operator.items.every(i=>i.channel==='TikTok'&&i.site==='印尼'&&i.kind!=='cost'));
 sqlite.exec("UPDATE inventory_balances SET qty=12 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'");
 assert.equal((await summary()).items.find(i=>i.key===tk.key).valueCny,25);
});
