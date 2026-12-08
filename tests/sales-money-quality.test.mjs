import test from 'node:test';import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {qianyiMoneyQuality} from '../lib/sales-money-quality.mjs';
import {qianyiDayGroups} from '../lib/qianyi-model.mjs';
import {financeSalesEvidence} from '../lib/finance-sales-evidence.mjs';
import {readFinanceSalesSource} from '../lib/finance-sales-source.mjs';
import {salesFactStatements} from '../lib/sales-facts.mjs';
import {costSalesSources} from '../lib/cost-sale-sources.mjs';
import {settlementSources} from '../lib/settlement-source.mjs';
import {readSalesDashboard} from '../lib/sales-dashboard.mjs';
test('zero USD conflicting with shop currency is pending, never relabelled or multiplied',()=>{
 for(const site of ['印尼','菲律宾'])assert.equal(qianyiMoneyQuality({site,currency:'USD',amount:0}).amount,null);
 assert.equal(qianyiMoneyQuality({site:'菲律宾',currency:'PHP',amount:0}).amount,0);
 assert.equal(qianyiMoneyQuality({site:'印尼',currency:'USD',amount:20}).amount,20);
 assert.equal(qianyiMoneyQuality({site:'印尼',currency:'USD',amount:0,expectedCurrency:'USD'}).amount,0);
 const shop={id:'1',name:'TEST',site:'印尼',channel:'Shopee',currency:'IDR',active:1,auth_status:'NORMAL'};
 const order={shopId:1,orderNumber:'TEST',shippingTime:Date.parse('2026-12-07T10:00:00Z'),status:'SHIPPED',currency:'USD',skuList:[{orderSkuId:1,sku:'BAG-A',quantity:2,payAmount:0}]};
 const g=qianyiDayGroups([order],[shop],'2026-12-07')[0];assert.equal(g.rows[0].qty,2);assert.equal(g.rows[0].amount,0,'raw source and ingestion fingerprint stay unchanged');assert.equal(g.rows[0].currency,'USD');assert.equal(qianyiMoneyQuality({...g.lines[0],site:g.site,expectedCurrency:shop.currency}).amount,null);assert.equal(g.issues.length,0);
});
function seed(f){
 const day=new Date().toISOString().slice(0,10),db=f.sqlite;
 db.prepare("INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,source_batch_ref) VALUES('quality','quality',?,'印尼','Shopee',2,68,?,?,?)").run(day,f.users.admin.id,day,'QIANYI:'+day+':印尼:Shopee');
 for(const [id,currency,amount,source]of [['bad','USD',0,'QIANYI:TEST'],['ok','IDR',1000,'QIANYI:TEST']])db.prepare("INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,reported_amount,source_ref,actor_id,created_at) VALUES(?,'quality',?,'印尼','Shopee','BAG-A',34,?,?,?,?,?)").run(id,day,currency,amount,source,f.users.admin.id,day);
 return day;
}
test('historical finance, operating dashboard and target totals agree: quantities retained, placeholders missing',async()=>{
 const f=fixture();try{const day=seed(f);const evidence=await financeSalesEvidence(f.db,day,day),bad=evidence.online.find(r=>r.currency==='USD');assert.equal(bad.amountMinor,null);assert.equal(bad.qty,34);assert.equal(bad.currencyIssueCount,1);assert.equal(bad.expectedCurrency,'IDR');
 assert.equal((await costSalesSources(f.db,f.users.admin)).find(r=>r.id==='bad').reported_amount,null);
 f.sqlite.prepare("UPDATE sales_imports SET report_kind='complete' WHERE id='quality'").run();
 const docs=[{business_key:'TEST',site:'印尼',channel:'Shopee',currency:'USD',data:{from:day,to:day,gross:1000}}];
 assert.equal((await settlementSources(f.db,docs))[0].sourceRevenueMinor,null);
 const facts=(await f.db.batch(salesFactStatements(f.db,day,day)))[0].results;assert.equal(facts.find(r=>r.currency==='USD').revenue,null);assert.equal(facts.find(r=>r.currency==='USD').revenueMissing,1);
 const report=await readSalesDashboard(f.db,f.users.admin,{from:day,to:day},day);assert.equal(report.scopes.find(r=>r.currency==='USD').revenue,null);
 assert.equal(f.sqlite.prepare("SELECT reported_amount FROM sales_records WHERE id='bad'").get().reported_amount,0,'source remains intact');
 f.sqlite.prepare("UPDATE sales_records SET source_ref='MANUAL' WHERE id='bad'").run();assert.equal((await financeSalesEvidence(f.db,day,day)).online.find(r=>r.currency==='USD').amountMinor,0,'manual confirmed zeros unchanged');assert.equal((await settlementSources(f.db,docs))[0].sourceRevenueMinor,0);assert.equal((await costSalesSources(f.db,f.users.admin)).find(r=>r.id==='bad').reported_amount,0);
 }finally{f.sqlite.close();}
});
test('source inspection is finance-only and does not grant ERP mutation rights',async()=>{
 const f=fixture();try{seed(f);for(const u of [f.users.admin,f.users.finance])assert.equal((await readFinanceSalesSource(f.db,u,{source:'quality'})).report.id,'quality');
 for(const u of [f.users.indonesia,f.users.sales,f.users.supply])await assert.rejects(readFinanceSalesSource(f.db,u,{source:'quality'}),e=>e.status===403);
 await assert.rejects(readFinanceSalesSource(f.db,f.users.finance,{source:'missing'}),e=>e.status===404);
 await assert.rejects(readFinanceSalesSource(f.db,f.users.finance,{source:'quality',currency:"USD'"}),e=>e.status===400);
 }finally{f.sqlite.close();}
});

function sourceFacts(f,day){
 const db=f.sqlite;
 db.prepare("INSERT INTO qianyi_shops VALUES('shop','TEST-ID-SHOPEE','印尼','Shopee','IDR',1,'NORMAL',?)").run(day);
 db.prepare("INSERT INTO qianyi_runs(id,status,started_at) VALUES('run','done',?)").run(day);
 const fact=db.prepare("INSERT INTO erp_facts(id,kind,source_key,revision,fingerprint,shop_id,site,channel,business_date,order_id,line_id,payload_json,run_id,created_at) VALUES(?,'sale',?,?,?,'shop','印尼','Shopee',?,?,?,?, 'run',?)");
 for(const [id,key,revision,amount] of [['f1','one',1,0],['f2','one',2,0],['unlinked','one',3,200],['f3','two',1,0]]){
  fact.run(id,key,revision,id,day,'TEST-'+key,'1',JSON.stringify({sku:'BAG-A',qty:17,amount,currency:'USD'}),day);
  if(id!=='unlinked')db.prepare("INSERT INTO erp_sale_links VALUES(?,'bad',?)").run(id,day);
 }
}
test('trace only linked source revisions, respect shop currency and never count the same line twice',async()=>{
 const f=fixture();try{const day=seed(f);sourceFacts(f,day);
 const data=await readFinanceSalesSource(f.db,f.users.finance,{source:'quality',currency:'USD'});
 assert.equal(data.total,2);assert.deepEqual(data.rows.map(x=>x.id),['f2','f3']);
 assert.equal(data.rows.reduce((n,r)=>n+r.qty,0),34);assert.equal(data.rows[0].sourceAmount,0);assert.equal(data.rows[0].amount,null);assert.equal(data.rows[0].expectedCurrency,'IDR');assert.match(data.financeHref,/financeTab=sources/);
 assert.equal((await readFinanceSalesSource(f.db,f.users.finance,{source:'quality',currency:'IDR'})).total,0);
 f.sqlite.prepare("UPDATE qianyi_shops SET currency='USD' WHERE id='shop'").run();
 assert.equal((await financeSalesEvidence(f.db,day,day)).online.find(r=>r.currency==='USD').amountMinor,0,'genuine USD shop is not relabelled');
 assert.equal((await readFinanceSalesSource(f.db,f.users.finance,{source:'quality',currency:'USD'})).rows[0].amount,0);
 }finally{f.sqlite.close();}
});
