import test from 'node:test';
import assert from 'node:assert/strict';
import {costFixture,ticketRows,importRows,review,orderPayload} from './cost-fixture.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {mutateCost} from '../lib/cost-profit.mjs';
import {readOperatingFinance,mutateOperatingFinance} from '../lib/operating-finance.mjs';
import {mutateStoreCosts} from '../lib/store-cost-statements.mjs';
import {mutateFinanceLedger} from '../lib/finance-ledger.mjs';
import {readFinanceSales} from '../lib/finance-sales-dashboard.mjs';

const month='2026-11',day=month+'-01',site='马来西亚',channel='TikTok',currency='MYR';
const range={from:day,to:day};

async function setup(t,{fullyRefunded=false,secondShopGrossDifference=0,skipFees=false}={}){
 const f=costFixture();
 t.after(()=>f.sqlite.close());
 const {db,sqlite,users:{admin,finance}}=f;
 const shops=[1,2].map(shopId=>({shopId,name:'TEST STORE '+shopId,siteCode:'MY',platform:'TIKTOK',
  currency,status:'UNLOCK',authExpiredStatus:'NORMAL'}));
 const orders=shops.map(({shopId,name})=>({
  orderNumber:'ORDER-'+shopId,shopId,shop:name,siteCode:'MY',platform:'TIKTOK',currency,
  shippingTime:Date.parse(day+'T08:00:00+08:00'),status:'SHIPPED',isOriginalOrder:true,tag:{},
  skuList:[{orderSkuId:shopId,sku:'BAG-A',quantity:2,payAmount:shopId*30,tag:{}}]
 }));
 const client={orders:async()=>orders,list:async type=>type==='QUERY_SHOP_LIST'?shops:[]};
 const service=createQianyiSync({db:sqlite,client,credentials:()=>null,now:()=>new Date('2026-12-01T08:00:00Z')});
 service.configure(admin,{version:service.settings().version,syncEnabled:true,importEnabled:true,startDate:day,confirmed:true});
 await service.sync(admin,{date:day});
 sqlite.prepare('INSERT INTO finance_rates VALUES(?,?,?,?,?,?,?,?)')
  .run('rate1',month,currency,1,1.5,'TEST reviewed exchange',finance.id,day);
 sqlite.prepare("INSERT INTO sales_ad_spend(id,site,channel,business_date,currency,amount,note,actor_id,updated_at) VALUES('AD',?,?,?,'MYR',20,'TEST advertising report','my-ops',?)")
  .run(site,channel,day,day);

 // Two shops shipped the same SKU in one site-level daily import. Share only
 // the verified landed cost, not the separate store expenses.
 const ticket=await importRows(f,ticketRows({site,businessDate:day,effectiveAt:day}));
 await review(f,ticket.ids[0]);
 const sale=sqlite.prepare('SELECT id,qty FROM sales_records WHERE qty>0 AND reversed_at IS NULL').get();
 assert.equal(sale.qty,4);
 await mutateCost(db,finance,orderPayload({site,businessDate:day,currency,fx:1.5,fxVersion:'TEST reviewed MYR',
  revenue:90,revenueBasis:'gross',lines:[{ticketKey:'SHIP-TEST',lineKey:'A',salesRecordId:sale.id,qty:4}],
  advertising:{state:'missing',amount:null,source:'TEST ads measured by shop only'}}));

 const reviewCost=(key,revision)=>mutateStoreCosts(db,admin,{action:'costStatementReview',key,revision,evidence:'TEST independent review'});
 let warehouse;
 for(const shopId of ['1','2']){
  const gross=shopId==='2'?60+secondShopGrossDifference:30;
  const refunds=fullyRefunded?gross:shopId==='2'?2:0,fees=fullyRefunded?0:2;
  await mutateFinanceLedger(db,finance,{action:'document',kind:'platform_settlement',businessKey:'SETTLEMENT-'+shopId,
   revision:0,businessDate:day,counterparty:channel,site,channel,currency,evidence:'TEST platform statement',
   reason:'TEST statement checked',reference:'STATEMENT-'+shopId,...range,gross,refunds,fees,adjustment:0,
   amount:gross-refunds-fees,reconciliationNote:'TEST matched daily shipment',shopId});
  for(const [category,amount] of Object.entries({ads:10,warehouse:3,other:1})){
   if(skipFees&&category!=='other')continue;
   const payload={action:'costStatementSave',revision:0,shopId,category,...range,currency,amount,
    reference:'TEST '+shopId+' '+category,evidence:'TEST actual expense',confirmed:true};
   const {key}=await mutateStoreCosts(db,finance,payload);
   await reviewCost(key,1);
   if(shopId==='2'&&category==='warehouse')warehouse={...payload,key};
  }
 }
 async function confirm(shopId){
  const report=await readOperatingFinance(db,finance,{month,to:day}),row=report.rows.find(s=>s.id===shopId);
  await mutateOperatingFinance(db,finance,{month,to:day,shopId,action:'save',basis:'actual',values:{},
   evidence:'TEST finance source checks',confirmed:true,version:report.version,sourceHash:row.sourceHash,revision:row.actualVersion});
 }
 return {db,admin,finance,confirm,read:async()=>(await readFinanceSales(db,finance,range)).profit,
  reviseWarehouse:()=>mutateStoreCosts(db,finance,{...warehouse,revision:2,amount:5}),
  reviewWarehouse:()=>reviewCost(warehouse.key,3)};
}

function pending(profit,shopId){
 assert.equal(profit.complete,false);
 const row=profit.rows.find(r=>r.shopId===shopId);
 assert.equal(row.rank,null);
 assert.equal(row.profitCnyMinor,null);
 assert.equal(row.profitRate,null);
 assert.ok(row.issues.length);
}

test('从看板缺项补录仓储和批量广告，独立复核后仍须按店核定，金额与排名只计算一次',async t=>{
 const {db,admin,finance,confirm}=await setup(t,{skipFees:true});
 const dashboard=()=>readFinanceSales(db,finance,range);
 const initial=await dashboard();
 const items=[];
 for(const r of initial.costs.warehouse.rows){
  assert.equal(r.entry,'create');
  const item={shopId:r.shopId,from:r.date,to:r.to,currency,reference:'TEST split bill',evidence:'TEST documented allocation'};
  await mutateOperatingFinance(db,finance,{...item,revision:0,category:'warehouse',action:'costStatementSave',amount:'3',confirmed:true});
  items.push({...item,reference:'TEST split ads',amount:'10'});
 }
 assert.equal(items.length,2);
 await mutateOperatingFinance(db,finance,{action:'costStatementBatchAds',...range,items,confirmed:true});
 const submitted=await dashboard();
 for(const kind of ['warehouse','ads']){
  assert.equal(submitted.costs[kind].knownCnyMinor,null);
  assert.deepEqual(submitted.costs[kind].rows.map(s=>s.entry),['review','review']);
 }
 const ledger=await readOperatingFinance(db,admin,{view:'cost-statements',...range});
 const pending=ledger.rows.filter(r=>r.status==='pending').map(r=>({key:r.statement_key,revision:r.revision}));
 assert.equal(pending.length,4);
 await mutateOperatingFinance(db,admin,{action:'costStatementBatchReview',...range,items:pending,evidence:'TEST independent checks',confirmed:true});
 const reviewed=await dashboard();
 assert.equal(reviewed.costs.warehouse.confirmedCnyMinor,900);
 assert.equal(reviewed.costs.ads.confirmedCnyMinor,3000);
 assert.equal(reviewed.profit.rankedCount,0);
 await confirm('1');
 await confirm('2');
 const result=await dashboard();
 assert.equal(result.profit.profitCnyMinor,3600);
 assert.deepEqual(result.profit.rows.map(r=>[r.shopId,r.rank]),[['2',1],['1',2]]);
});

test('公司看板按已核定店铺排名，未核定不计利润，核齐后按结算净销售收入加权计算利润率',async t=>{
 const f=await setup(t);
 let p=await f.read();
 assert.equal(p.from,day);
 assert.equal(p.to,day);
 assert.equal(p.rows.length,2);
 assert.equal(p.rankedCount,0);
 assert.equal(p.profitCnyMinor,null);
 assert.equal(p.profitRate,null);
 pending(p,'1');
 pending(p,'2');

 await f.confirm('1');
 p=await f.read();
 pending(p,'2');
 assert.equal(p.rankedCount,1);
 assert.equal(p.profitCnyMinor,-300);
 assert.equal(p.revenueCnyMinor,4500);
 assert.equal(p.profitRate,-300/4500);
 const first=p.rows.find(r=>r.shopId==='1');
 assert.equal(first.rank,1);
 assert.equal(first.profitCnyMinor,-300);
 assert.equal(first.profitRate,-300/4500);

 await f.confirm('2');
 p=await f.read();
 assert.equal(p.complete,true);
 assert.equal(p.rankedCount,2);
 assert.deepEqual(p.rows.map(r=>[r.shopId,r.shop,r.site,r.channel,r.rank,r.revenueCnyMinor,r.costCnyMinor,r.profitCnyMinor,r.profitRate]),[
  ['2','TEST STORE 2',site,channel,1,8700,4800,3900,3900/8700],
  ['1','TEST STORE 1',site,channel,2,4500,4800,-300,-300/4500]
 ]);
 for(const row of p.rows){
  assert.deepEqual(row.costs,{product:2400,platform:300,warehouse:450,ads:1500,sample:0,postage:0,other:150});
 }
 assert.equal(p.revenueCnyMinor,13200);
 assert.equal(p.costCnyMinor,9600);
 assert.equal(p.profitCnyMinor,3600);
 assert.equal(p.profitRate,3600/13200);
});

test('仓储费用修订后立即撤下受影响店铺，独立复核原单并重新核定店铺后才恢复排名',async t=>{
 const f=await setup(t);
 await f.confirm('1');
 await f.confirm('2');
 assert.equal((await f.read()).rankedCount,2);
 await f.reviseWarehouse();
 let p=await f.read();
 pending(p,'2');
 assert.equal(p.rankedCount,1);
 assert.equal(p.profitCnyMinor,-300);
 assert.equal(p.rows.find(r=>r.shopId==='1').rank,1);
 await f.reviewWarehouse();
 pending(await f.read(),'2');
 await f.confirm('2');
 p=await f.read();
 assert.equal(p.complete,true);
 assert.equal(p.rankedCount,2);
 const second=p.rows.find(r=>r.shopId==='2');
 assert.equal(second.rank,1);
 assert.equal(second.costs.warehouse,750);
 assert.equal(second.profitCnyMinor,3600);
 assert.equal(p.costCnyMinor,9900);
 assert.equal(p.profitCnyMinor,3300);
 assert.equal(p.profitRate,3300/13200);
});

test('两店全额退款且费用相同时亏损可并列，零收入的利润率保持为空',async t=>{
 const f=await setup(t,{fullyRefunded:true});
 await f.confirm('1');
 await f.confirm('2');
 const p=await f.read();
 assert.equal(p.complete,true);
 assert.equal(p.rankedCount,2);
 assert.equal(p.revenueCnyMinor,0);
 assert.equal(p.profitCnyMinor,-9000);
 assert.equal(p.profitRate,null);
 assert.deepEqual(p.rows.map(r=>[r.rank,r.profitCnyMinor,r.profitRate]),[[1,-4500,null],[1,-4500,null]]);
});

test('同站点店铺结算总额比千易发货多 1 MYR，已核定仍待核，另一家正常排名',async t=>{
 const f=await setup(t,{secondShopGrossDifference:1});
 await f.confirm('1');
 await f.confirm('2');
 const p=await f.read();
 pending(p,'2');
 assert.match(p.rows.find(r=>r.shopId==='2').issues.join(' '),/结算.*发货/);
 assert.equal(p.rankedCount,1);
 assert.equal(p.rows.find(r=>r.shopId==='1').rank,1);
 assert.equal(p.revenueCnyMinor,4500);
 assert.equal(p.costCnyMinor,4800);
 assert.equal(p.profitCnyMinor,-300);
});
