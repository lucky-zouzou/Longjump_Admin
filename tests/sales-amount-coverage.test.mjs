import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readSalesDashboard} from '../lib/sales-dashboard.mjs';
import {convertSalesSummary} from '../lib/sales-fx.mjs';

const today='2026-12-14', day='2026-12-13', range={from:'2026-11-15',to:today};
const fx={status:'fresh',rates:{CNY:1,USD:.14,IDR:2000,PHP:8,MYR:.6}};
function setup(t){
 const f=fixture();
 t.after(()=>f.sqlite.close());
 return f;
}
function batch(f,lines,{date=day,site='印尼',channel='Shopee',erp=false}={}){
 const id=crypto.randomUUID(),ref=erp?`QIANYI:${date}:${site}:${channel}`:id;
 f.sqlite.prepare(`INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,source_batch_ref,report_kind,inventory_effect)
   VALUES(?,?,?,?,?,?,?,?,?,?,'complete',?)`).run(id,ref,date,site,channel,lines.length,lines.reduce((n,r)=>n+r[0],0),f.users.admin.id,today,ref,erp?'external':'deduct');
 const insert=f.sqlite.prepare(`INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,reported_amount,source_ref,actor_id,created_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
 for(const [i,[qty,amount,currency='CNY']] of lines.entries()){
  insert.run(id+'-'+i,id,date,site,channel,'TEST-'+i,qty,currency,amount,ref,f.users.admin.id,today);
 }
 return id;
}
async function summary(f,filters={},rates=fx,actor=f.users.admin){
 const report=await readSalesDashboard(f.db,actor,{...range,...filters},today);
 return convertSalesSummary(report,rates);
}
const sum=(rows,key)=>rows.reduce((n,row)=>n+row[key],0);

test('五国汇总按已知金额对应件数计算均价，371 条千易冲突行不等于 1,406 件',async t=>{
 const f=setup(t);
 // Reproduce the observed totals with synthetic daily SKU lines, without customer or order identifiers.
 batch(f,[[26025,1300840.41]],{site:'马来西亚',channel:'TikTok'});
 function placeholders(site,rows,qty){
  const lines=Array.from({length:rows},(_,i)=>[Math.floor(qty/rows)+Number(i<qty%rows),0,'USD']);
  batch(f,lines,{site,erp:true});
 }
 placeholders('印尼',336,1327);
 placeholders('菲律宾',35,79);
 const {total,amountIssues,recoveries}=await summary(f);
 assert.equal(total.qty,27431);
 assert.equal(total.revenueCny,1300840.41);
 assert.equal(total.averagePrice,null);
 assert.equal(total.revenueComplete,false);
 assert.equal(total.knownQty,26025);
 assert.equal(total.missingQty,1406);
 assert.equal(total.recoveredQty,0);
 assert.equal(total.knownAveragePrice.toFixed(2),'49.98');
 assert.equal((total.amountCoverage*100).toFixed(2),'94.87');
 assert.deepEqual(recoveries,[]);
 assert.equal(sum(amountIssues,'records'),371);
 assert.equal(sum(amountIssues,'qty'),1406);
 for(const [site,qty,records] of [['印尼',1327,336],['菲律宾',79,35]]){
  const issues=amountIssues.filter(r=>r.site===site);
  assert.equal(sum(issues,'qty'),qty);
  assert.equal(sum(issues,'records'),records);
  assert(issues.every(r=>r.channel==='Shopee'&&r.date===day&&r.currency==='USD'&&r.reason&&r.source.includes('千易')));
 }
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM sales_records WHERE currency='USD' AND reported_amount=0").get().n,371);
});

test('同日同币种的部分缺额只剔除对应件数，明确填报的零金额保留',async t=>{
 const f=setup(t);
 batch(f,[[2,120],[5,null],[1,0]]);
 const {total,amountIssues}=await summary(f);
 assert.equal(total.revenueCny,120);
 assert.equal(total.knownQty,3);
 assert.equal(total.missingQty,5);
 assert.equal(total.knownAveragePrice,40);
 assert.equal(total.amountCoverage,3/8);
 assert.equal(total.averagePrice,null);
 assert.equal(amountIssues.length,1);
 assert.equal(amountIssues[0].qty,5);
 assert.equal(amountIssues[0].records,1);
});

test('手工美元零金额是已知值，缺广告费用不会阻止销售均价',async t=>{
 const f=setup(t);
 batch(f,[[3,0,'USD']]);
 const {total,amountIssues}=await summary(f);
 assert.equal(total.costComplete,false);
 assert.equal(total.revenueComplete,true);
 assert.equal(total.knownQty,3);
 assert.equal(total.missingQty,0);
 assert.equal(total.amountCoverage,1);
 assert.equal(total.averagePrice,0);
 assert.equal(total.knownAveragePrice,0);
 assert.deepEqual(amountIssues,[]);
});

test('汇率不可用时仅计算可折算的分子分母，缺金额和缺汇率不重复计件',async t=>{
 const f=setup(t);
 batch(f,[[2,54],[3,4000,'IDR'],[1,null,'IDR']]);
 const {total,amountIssues}=await summary(f,{},{status:'unavailable',rates:{CNY:1}});
 assert.equal(total.revenueCny,54);
 assert.equal(total.knownQty,2);
 assert.equal(total.missingQty,4);
 assert.equal(total.knownAveragePrice,27);
 assert.equal(total.averagePrice,null);
 assert.equal((total.amountCoverage*100).toFixed(2),'33.33');
 assert.equal(sum(amountIssues,'qty'),4);
 assert.equal(sum(amountIssues,'records'),2);
 assert(amountIssues.some(r=>r.currency==='IDR'&&r.reason.includes('汇率')));
});

test('空范围和仅有广告费的范围不产生虚构销售均价或覆盖率',async t=>{
 const f=setup(t);
 const empty=await summary(f);
 assert.deepEqual(empty.amountIssues,[]);
 f.sqlite.prepare('INSERT INTO sales_ad_spend(id,business_date,site,channel,currency,amount,note,actor_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('ad-only',day,'印尼','Shopee','CNY',60,'仅广告费用',f.users.admin.id,today);
 const costOnly=await summary(f);
 assert.equal(costOnly.total.adCostCny,60);
 assert.equal(costOnly.amountIssues.length,1);
 assert.equal(costOnly.amountIssues[0].qty,0);
 assert.match(costOnly.amountIssues[0].reason,/销售日报/);
 for(const {total} of [empty,costOnly]){
  assert.equal(total.qty,0);
  assert.equal(total.revenueCny,null);
  assert.equal(total.amountCoverage,null);
  assert.equal(total.knownAveragePrice,null);
  assert.equal(total.averagePrice,null);
 }
});

test('全部缺金额显示零覆盖，未核金额不按零元折算',async t=>{
 const f=setup(t);
 batch(f,[[3,null,'IDR'],[2,null,'IDR']]);
 const {total,amountIssues}=await summary(f);
 assert.equal(total.knownQty,0);
 assert.equal(total.missingQty,5);
 assert.equal(total.amountCoverage,0);
 assert.equal(total.knownAveragePrice,null);
 assert.equal(total.revenueCny,null);
 assert.equal(sum(amountIssues,'records'),2);
});

test('金额缺口按有效记录、发货日期、站点和运营授权范围筛选，工厂仅见数量',async t=>{
 const f=setup(t);
 const reversed=batch(f,[[9,null]],{channel:'TikTok'});
 f.sqlite.prepare('UPDATE sales_records SET reversed_at=? WHERE import_id=?').run(today,reversed);
 f.sqlite.prepare('UPDATE sales_imports SET reversed_at=? WHERE id=?').run(today,reversed);
 batch(f,[[2,100],[3,null]],{channel:'TikTok'});
 batch(f,[[12,null]],{site:'菲律宾'});
 batch(f,[[7,null]],{date:'2026-12-12',channel:'TikTok'});
 const {amountIssues,total}=await summary(f,{from:day},fx,f.users.indonesia);
 assert.equal(total.qty,5);
 assert.equal(total.knownQty,2);
 assert.equal(amountIssues.length,1);
 assert.equal(amountIssues[0].site,'印尼');
 assert.equal(amountIssues[0].channel,'TikTok');
 assert.equal(amountIssues[0].qty,3);
 assert.equal(amountIssues[0].date,day);
 const factory=await readSalesDashboard(f.db,{...f.users.supply,role:'工厂'},{...range,from:day},today);
 assert.equal(factory.financialVisible,false);
 assert.equal(factory.totalQty,17);
 assert.doesNotMatch(JSON.stringify(factory),/amountTrace|amountIssues|recoveries|knownAveragePrice|amountCoverage|reported_amount|revenueCny/);
});
