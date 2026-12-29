import test from 'node:test';
import assert from 'node:assert/strict';
import {costFixture,ticketRows,importRows,review,orderPayload} from './cost-fixture.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {mutateCost} from '../lib/cost-profit.mjs';
import {costContext} from '../lib/cost-source-context.mjs';
import {financialRates} from '../lib/finance-periods.mjs';
import {monthProfit} from '../lib/month-profit.mjs';
import {erpShopSales} from '../lib/erp-sales-source.mjs';
import {readOperatingFinance,mutateOperatingFinance,readShopFinanceFollowups} from '../lib/operating-finance.mjs';
import {mutateStoreCosts} from '../lib/store-cost-statements.mjs';
import {mutateFinanceLedger,createFinanceSnapshot,readPeriodProfitLines,readFinanceLedger} from '../lib/finance-ledger.mjs';
import {reviewedLandedEvidence,mergeShopPeriodProfit} from '../lib/shop-finance-bridge.mjs';
import {readClosureCenter} from '../lib/closure-center.mjs';
import {platformReconciliation} from '../lib/finance-reconciliation.mjs';
import {readFinanceSales} from '../lib/finance-sales-dashboard.mjs';
const month='2026-11',day=month+'-01';

async function setup(t,fullMonth=false){
 const f=costFixture();t.after(()=>f.sqlite.close());const to=fullMonth?month+'-30':day;
 const shop=id=>({shopId:id,name:'TEST STORE '+id,siteCode:'MY',platform:'TIKTOK',currency:'MYR',status:'UNLOCK',authExpiredStatus:'NORMAL'});
 const orders=[1,2].map(id=>({orderNumber:'ORDER-'+id,shopId:id,shop:shop(id).name,siteCode:'MY',platform:'TIKTOK',currency:'MYR',shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,tag:{},skuList:[{orderSkuId:id,sku:'BAG-A',quantity:2,payAmount:id*30,tag:{}}]}));
 const service=createQianyiSync({db:f.sqlite,client:{orders:async()=>orders,list:async type=>type==='QUERY_SHOP_LIST'?[shop(1),shop(2)]:[]},credentials:()=>null,now:()=>new Date('2026-12-01T08:00:00Z')});
 service.configure(f.users.admin,{version:service.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});await service.sync(f.users.admin,{date:day});
 if(fullMonth){for(const n of [8,15,22,29])await service.sync(f.users.admin,{date:month+'-'+n.toString().padStart(2,'0'),days:7});await service.sync(f.users.admin,{date:to});}
 f.sqlite.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)').run('rate1',month,'MYR',1,1.5,'TEST reviewed exchange','finance-1',day);
 f.sqlite.prepare("INSERT INTO sales_ad_spend(id,site,channel,business_date,currency,amount,note,actor_id,updated_at) VALUES('AD','马来西亚','TikTok',?,'MYR',20,'TEST operating ad report','my-ops',?)").run(day,day);
 const ticket=await importRows(f,ticketRows({site:'马来西亚',businessDate:day,effectiveAt:day}));await review(f,ticket.ids[0]);
 const sale=f.sqlite.prepare('SELECT * FROM sales_records WHERE qty>0 AND reversed_at IS NULL').get();
 await mutateCost(f.db,f.users.finance,orderPayload({site:'马来西亚',businessDate:day,currency:'MYR',fx:1.5,fxVersion:'TEST reviewed MYR',revenue:90,revenueBasis:'gross',lines:[{ticketKey:'SHIP-TEST',lineKey:'A',salesRecordId:sale.id,qty:4}],advertising:{state:'missing',amount:null,source:'TEST cannot attribute store ads to SKU'}}));
 f.range={month,to};f.read=()=>readOperatingFinance(f.db,f.users.finance,f.range);
 f.confirm=async shopId=>{const r=await f.read(),s=r.rows.find(x=>x.id===shopId);return mutateOperatingFinance(f.db,f.users.finance,{action:'save',basis:'actual',...f.range,values:{},shopId,evidence:'TEST reviewed complete source chain',confirmed:true,version:r.version,sourceHash:s.sourceHash,revision:s.actualVersion});};
 f.costs=[];
 for(const shopId of ['1','2']){
  await mutateFinanceLedger(f.db,f.users.finance,{action:'document',kind:'platform_settlement',businessKey:'SETTLEMENT-'+shopId,revision:0,businessDate:to,counterparty:'TikTok',site:'马来西亚',channel:'TikTok',currency:'MYR',evidence:'TEST actual platform statement',reason:'TEST source checked',reference:'STATEMENT-'+shopId,from:day,to,gross:Number(shopId)*30,refunds:0,fees:2,adjustment:0,amount:Number(shopId)*30-2,reconciliationNote:'TEST shipment dates and source matched',shopId});
  for(const category of ['ads','warehouse','other']){const payload={action:'costStatementSave',revision:0,shopId,category,from:day,to,currency:'MYR',amount:category==='ads'?10:0,reference:'TEST '+shopId+' '+category,evidence:'TEST actual consumption including explicit zero',confirmed:true},cost=await mutateStoreCosts(f.db,f.users.finance,payload);await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:cost.key,revision:1,evidence:'TEST independent review'});f.costs.push({...cost,payload});}
 }
 f.profit=async()=>{const [context,rates,report,days]=await Promise.all([costContext(f.db),financialRates(f.db,month),f.read(),erpShopSales(f.db,day,to)]);return monthProfit(f.db,context,rates,day,to,{report,days});};
 return f;
}

test('真实店铺费用衔接旧 SKU 关账：独立商品成本有效，共用广告不虚构 SKU 归因，不重复利润',async t=>{
 const f=await setup(t,true),ctx=await costContext(f.db);assert(ctx.state.orders[0].missing.some(x=>x.includes('advertising')));assert.equal(reviewedLandedEvidence(ctx).size,1);
 let r=await f.read();assert.deepEqual(r.rows.map(s=>s.automatic.actual.product),[2400,2400]);assert(r.rows.every(s=>s.automatic.actual.sample===0&&s.automatic.actual.postage===0));
 let p=await f.profit();assert.equal(p.adGaps.length,1);assert(p.profitSummary.pending>0);assert.equal(p.shopAccounting.shops.length,0);
 await f.confirm('1');p=await f.profit();assert.equal(p.shopAccounting.shops.length,0,'whole scope waits for the other store');await f.confirm('2');
 const sourceCount=f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,saleCount=f.sqlite.prepare('SELECT COUNT(*) n FROM sales_records').get().n;
 p=await f.profit();assert.equal(p.adGaps.length,0);assert.equal(p.profitSummary.pending,0);assert.equal(p.profitSummary.confirmed,5100);assert.equal(p.shopAccounting.shops.length,2);assert.equal(p.profitSummary.lines.find(l=>l.sku==='BAG-A').confirmed,null);assert.equal(p.profitSummary.lines.find(l=>l.sku==='BAG-A').nonBlocking,true);
 assert.equal(p.shopAccounting.advertisingComparisons[0].reportedCnyMinor,3000);assert.equal(p.shopAccounting.advertisingComparisons[0].reviewedCnyMinor,3000);
 const snapshot=await createFinanceSnapshot(f.db,f.users.admin,month);assert.equal(snapshot.profitSummary.confirmed,5100);for(const key of ['广告分配差额','成本利润待核对','店铺经营核算待核','平台资金来源关联异常'])assert.equal(snapshot.quality.checks.find(c=>c.key===key).count,0,key);
 assert.equal(snapshot.quality.platformReconciliation.length,2);assert.equal(snapshot.quality.platformReconciliation[0].bankAppliedMinor,0);assert.equal(snapshot.quality.platformReconciliation[0].unallocatedMinor,2800);
 const details=await readFinanceLedger(f.db,f.users.finance,{month,view:'period-detail',list:'shopPeriodAccounting'});assert.equal(details.items.length,2);assert(details.items.every(s=>s.sourceHash&&s.actualVersion===1));
 assert.equal((await readPeriodProfitLines(f.db,f.users.finance,month)).lines.filter(l=>l.shopId).length,2);
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM finance_documents').get().n,sourceCount);assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sales_records').get().n,saleCount);
 f.sqlite.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)').run('FROZEN',month,1,'closed',JSON.stringify(snapshot),'TEST close','admin-1','2026-12-01');
 assert.deepEqual((await readPeriodProfitLines(f.db,f.users.finance,month)).lines,snapshot.profitSummary.lines);await assert.rejects(f.confirm('1'),/关账/);
});

test('看板整月已核利润与月结相同，关账后仅用封存单据，截短日期或缺少归档时不倒推',async t=>{
 const f=await setup(t,true);
 await f.confirm('1');await f.confirm('2');
 const read=async q=>(await readFinanceSales(f.db,f.users.finance,{month,...q})).profit;
 const live=await read(),snapshot=await createFinanceSnapshot(f.db,f.users.admin,month);
 assert.equal(live.complete,true);
 assert.equal(live.profitCnyMinor,snapshot.profitSummary.confirmed);
 assert.equal(live.profitRate,5100/13500);
 const close=revision=>f.sqlite.prepare('INSERT INTO finance_period_events VALUES(?,?,?,?,?,?,?,?)')
  .run('close-'+revision,month,revision,'closed',JSON.stringify(snapshot),'TEST close','admin-1','2026-12-01');
 close(1);
 f.sqlite.exec("UPDATE qianyi_shops SET name='重命名的店铺'");
 assert.deepEqual(await read(),live);
 const slice=await read({from:day,to:day});
 assert.equal(slice.rankedCount,0);
 assert.equal(slice.profitCnyMinor,null);
 assert.match(slice.issues.join(''),/完整账期/);
 snapshot.financeSalesRangeSource.documents=snapshot.financeSalesRangeSource.documents.filter(d=>d.data.shopId!=='1');
 close(2);
 const missing=await read();
 assert.equal(missing.rankedCount,1);
 assert.equal(missing.rows.find(r=>r.shopId==='1').profitCnyMinor,null);
 delete snapshot.operatingFinance;
 close(3);
 const old=await read();
 assert.equal(old.profitCnyMinor,null);
 assert.match(old.issues.join(''),/未留存/);
});

test('店铺实际费用修订和运营广告来源变化撤销桥接，未核原单不能靠手工补数字解除',async t=>{
 const f=await setup(t),initial=await f.read();
 await mutateOperatingFinance(f.db,f.users.finance,{...f.range,action:'followup',basis:'actual',values:{},ownerId:f.users.finance.id,reviewDate:'2028-01-01',shopId:'1',evidence:'TEST follow up',confirmed:true,version:initial.version,sourceHash:initial.rows[0].sourceHash,revision:0});
 await f.confirm('1');await f.confirm('2');assert.equal((await f.profit()).profitSummary.pending,0);
 const current=()=>f.sqlite.prepare("SELECT state FROM reconciliation_cases WHERE kind='operating_finance'").get().state;
 assert.equal(current(),'resolved');
 const ad=f.costs.find(c=>c.payload.shopId==='1'&&c.payload.category==='ads');await mutateStoreCosts(f.db,f.users.finance,{...ad.payload,key:ad.key,revision:2,amount:12});
 assert.equal(current(),'recheck');
 let r=await f.read();assert.equal(r.rows[0].actualStale,true);assert.equal(r.rows[0].automatic.actual.ads,null);let p=await f.profit();assert.equal(p.adGaps.length,1);assert(p.profitSummary.pending>0);
 const row=r.rows[0];await mutateOperatingFinance(f.db,f.users.finance,{action:'save',basis:'actual',...f.range,shopId:row.id,values:{ads:1800},evidence:'TEST manual number does not replace source review',confirmed:true,version:r.version,sourceHash:row.sourceHash,revision:row.actualVersion});assert.equal((await f.read()).rows[0].closingBasis.ready,false);
 await mutateStoreCosts(f.db,f.users.admin,{action:'costStatementReview',key:ad.key,revision:3,evidence:'TEST independent new version'});await f.confirm('1');await f.confirm('2');assert.equal((await f.profit()).profitSummary.confirmed,4800);
 f.sqlite.prepare("UPDATE sales_ad_spend SET amount=24,version=version+1 WHERE id='AD'").run();r=await f.read();assert(r.rows.every(s=>s.actualStale));assert.equal((await f.profit()).adGaps.length,1);
 assert.equal(current(),'recheck');
 const work=()=>readClosureCenter(f.db,f.users.admin,{kind:'operating_finance'});
 assert.equal((await work()).items[0].state,'recheck');
 // A legacy, prematurely resolved record must still surface via a live source check.
 f.sqlite.prepare("UPDATE reconciliation_cases SET state='resolved' WHERE kind='operating_finance'").run();
 const item=(await work()).items[0];assert.equal(item.state,'recheck');assert.equal(item.sourceChanged,true);assert.match(item.scope.sourceUrl,/shopId=1/);
 const followups=await readShopFinanceFollowups(f.db,{month,to:day});assert.equal(followups.actualReviews.length,2);assert.equal(followups.liveSourceVerification,false);
});

test('不完整、混币、重复或无店铺来源的历史销售继续保留旧账校验',async t=>{
 const f=await setup(t);await f.confirm('1');await f.confirm('2');const ctx=await costContext(f.db),rates=await financialRates(f.db,month),report=await f.read(),days=await erpShopSales(f.db,day,day),legacy=await monthProfit(f.db,ctx,rates,day,day);
 const apply=(changes={})=>mergeShopPeriodProfit(legacy,{report,shopDays:days,sales:ctx.sales,orders:ctx.state.orders,from:day,to:day,usedSales:ctx.state.usedSales,...changes});
 for(const altered of [days.slice(1),days.map((d,i)=>i?d:{...d,lines:[...d.lines,...d.lines]}),days.map((d,i)=>i?d:{...d,lines:d.lines.map(l=>({...l,currency:'USD'}))}),days.map((d,i)=>i?d:{...d,lines:d.lines.map(l=>({...l,amount:null}))})]){const p=apply({shopDays:altered});assert.equal(p.shopAccounting.shops.length,0);assert(p.profitSummary.pending>0);}
 const p=apply({sales:[...ctx.sales,{...ctx.sales[0],id:'historical-manual-sale'}]});assert.equal(p.shopAccounting.shops.length,0);assert.equal(p.adGaps.length,1);
 const stale=structuredClone(report);stale.rows[0].closingBasis.ready=false;assert.equal(apply({report:stale}).shopAccounting.shops.length,0);
 const unreviewed={...ctx,state:{...ctx.state,lots:ctx.state.lots.map(l=>({...l,ticket:{...l.ticket,reviewed_at:null}}))}};assert.equal(reviewedLandedEvidence(unreviewed).size,0);
 const estimated={...ctx,state:{...ctx.state,lots:ctx.state.lots.map(l=>({...l,estimated:true}))}};assert.equal(reviewedLandedEvidence(estimated).size,0);
});

test('跨表资金链按核销归属、分币种和期间，内部换汇转款不重算回款',()=>{
 const doc=(kind,key,amount,data={})=>({id:key,kind,business_key:key,revision:1,status:'active',currency:'MYR',site:'马来西亚',channel:'TikTok',counterparty:'TikTok',business_date:'2026-11-01',amount_minor:amount,data:{shopId:'1',...data}});
 const settlements=[doc('platform_settlement','S1',9500,{from:day,to:day,gross:10000,refunds:0,fees:500,adjustment:0}),doc('platform_settlement','S2',4500,{from:day,to:day,gross:5000,refunds:0,fees:500,adjustment:0})];
 const receipt=doc('platform_receipt','BANK',9900,{executionId:'W',treasuryTxn:'T',reference:'BANK-REF'}),alloc=(key,debt,amount,cash,fee)=>doc('platform_allocation',key,amount,{cashKey:'BANK',debtKey:debt,cashVersion:1,debtVersion:1,treasuryAllocation:true,cashUsedMinor:cash,feeMinor:fee});
 const input={documents:[...settlements,receipt,alloc('A1','S1',6000,5900,100),alloc('A2','S2',4000,4000,0)],from:day,to:'2026-11-30',settlementChecks:[{reference:'S1',sourceRevenueMinor:10000,differenceMinor:0,missingDates:[]},{reference:'S2',sourceRevenueMinor:4000,differenceMinor:1000,missingDates:[]}],execution:{records:[{id:'W',kind:'withdrawal',currency:'MYR',data:{amountMinor:10000},receivedMinor:10000,status:'complete'}],treasury:{transactions:[{id:'T',kind:'collection',status:'confirmed',business_date:day,currency:'MYR',source_minor:10000,target_currency:'MYR',target_minor:9900,fee_minor:100,data:{withdrawalId:'W',lines:[{withdrawalId:'W',shopId:'1',amountMinor:9900}]}},{id:'FX',kind:'conversion',status:'confirmed',business_date:day,currency:'MYR',source_minor:9900,target_currency:'CNY',target_minor:14800,fee_minor:50,data:{lines:[{withdrawalId:'W',shopId:'1',sourceLotId:'T:0',sourceMinor:9900,amountMinor:14800}]}}]}}};
 const rs=platformReconciliation(input);assert.equal(rs.reduce((n,r)=>n+r.bankAppliedMinor,0),9900);assert.deepEqual(rs.map(r=>r.unallocatedMinor),[3500,500]);assert.equal(rs[1].shipmentDifferenceMinor,1000);assert.equal(rs[1].issues.length,0,'timing/source comparison is not a broken linkage');assert.equal(rs[0].movements[1].targetCurrency,'CNY');assert.equal(rs[0].movements[1].targetMinor,14800);
 assert.equal(platformReconciliation({...input,documents:[...input.documents,{...receipt,id:'BANK-v2',revision:2}]}).filter(r=>r.issues.length).length,2);
});
