import {fixture} from './fixtures.mjs';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {mutateDomesticDistribution as mutate} from '../lib/domestic-distribution.mjs';
import {indonesiaDate} from '../lib/wholesale.mjs';
import {uploadDomesticFile} from '../lib/domestic-distribution-files.mjs';
import {mutateFinanceLedger} from '../lib/finance-ledger.mjs';

export async function financeSalesFixture(){
 const base=fixture(),f=marketingSamplesFixture(base),today=indonesiaDate(),month=today.slice(0,7),u=f.users;
 f.users.factory={id:'finance-test-factory',role:'工厂',name:'TEST 工厂'};f.sqlite.prepare('INSERT INTO users(id,email,name,role,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(f.users.factory.id,'factory@example.test','TEST 工厂','工厂',today,today);
 for(const [currency,rate] of [['IDR',.00045],['MYR',1.63],['THB',.205]])await mutateFinanceLedger(f.db,u.finance,{action:'rate',currency,rate,month,revision:0,evidence:'TEST ONLY 示例核定汇率'});
 for(const [n,site,channel,currency,amount,qty] of [[1,'印尼','TikTok','IDR',25000000,125],[2,'印尼','Shopee','IDR',18000000,90],[3,'马来西亚','TikTok','MYR',6800,45],[4,'泰国','Shopee','THB',168000,100],[5,'菲律宾','TikTok','PHP',500,3],[6,'越南','TikTok','VND',null,2]]){
  f.sqlite.prepare('INSERT INTO sales_imports(id,import_key,business_date,site,channel,row_count,total_qty,actor_id,created_at,report_kind,source_batch_ref) VALUES(?,?,?,?,?,1,?,?,?,\'complete\',?)').run('sales'+n,'sales'+n,today,site,channel,qty,u.indonesia.id,today,'TEST-SALES-'+n);
  f.sqlite.prepare('INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,currency,reported_amount,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('r'+n,'sales'+n,today,site,channel,'BAG-A',qty,currency,amount,u.indonesia.id,today);
 }
 const {id:wid}=await f.create({roundId:'sample-round'});await f.approve(wid);await f.assign(wid);await f.ship(wid,2);await f.cost(wid,'sample');await f.cost(wid,'freight');
 const offlineId=await base.create({qty:4,businessDate:today});await base.approve(offlineId);await base.ship(offlineId,2,today);
 const call=(a,action,p)=>mutate(f.db,a,{action,...p,operationId:crypto.randomUUID()}),row=id=>f.sqlite.prepare('SELECT * FROM domestic_orders WHERE id=?').get(id),change=(a,id,action,p)=>call(a,action,{orderId:id,version:row(id).version,...p});
 const bucket={put:async()=>{},delete:async()=>{}},proof=(id,purpose,a=u.supply)=>uploadDomesticFile(f.db,bucket,a,{orderId:id,purpose,operationId:crypto.randomUUID(),file:new File(['%PDF-1.4 TEST ONLY'],'test.pdf',{type:'application/pdf'})});
 const customer=await call(u.supply,'customerCreate',{companyName:'TEST 国内客户（合成数据）',companyShortName:'TEST 国内客户',contact:'TEST',phone:'TEST',address:'TEST ADDRESS'});
 const {id}=await call(u.supply,'orderCreate',{customerId:customer.id,businessDate:today,items:[{sku:'BAG-A',qty:10,unitPrice:'60'}]});
 await change(u.supply,id,'quoteConfirm',{proofId:(await proof(id,'quote')).id,customerConfirmed:true});await change(u.supply,id,'contractSubmit',{proofId:(await proof(id,'contract')).id,contractSigned:true,settlementMode:'credit',dueDate:today,factoryUserId:u.factory.id,contractNumber:'TEST-'+id,contractTerms:'TEST ONLY'});await change(u.admin,id,'contractDecide',{approved:true,reason:'TEST 独立审批'});await change(u.finance,id,'releaseConfirm',{termsVerified:true,reason:'TEST 合同核对'});
 const item=f.sqlite.prepare('SELECT id FROM domestic_order_items WHERE order_id=?').get(id);await change(u.factory,id,'pack',{sourceNo:'TEST-FACTORY',sourceProofId:(await proof(id,'source',u.factory)).id,proofId:(await proof(id,'packing',u.factory)).id,businessDate:today,domesticSourceConfirmed:true,items:[{itemId:item.id,qty:10}]});
 const pack=f.sqlite.prepare('SELECT id FROM domestic_pack_lines WHERE item_id=?').get(item.id);await change(u.factory,id,'ship',{items:[{packLineId:pack.id,qty:5}],businessDate:today,carrier:'TEST',trackingNo:'TEST-CN-SHIP',proofId:(await proof(id,'shipment',u.factory)).id,handoverConfirmed:true});
 const receipt=await call(u.finance,'bankReceiptCreate',{customerId:customer.id,amount:'400',businessDate:today,bankReference:'TEST-BANK-400',bankAccount:'TEST ACCOUNT',proofId:(await proof(id,'finance',u.finance)).id,reason:'TEST银行到账',actualConfirmed:true});
 await call(u.finance,'bankAllocate',{receiptId:receipt.id,version:1,businessDate:today,reason:'TEST分配200',allocations:[{orderId:id,version:row(id).version,amount:'200'}]});
 const round=f.sqlite.prepare("SELECT version FROM creator_rounds WHERE id='sample-round'").get();f.sqlite.prepare("INSERT INTO creator_finance(id,round_id,revision,basis_version,business_date,source_ref,data_json,actor_id,created_at) VALUES('test-cf','sample-round',1,?,?,?, ?,?,?)").run(round.version,today,'TEST-BD-SETTLEMENT',JSON.stringify({currency:'IDR',netRevenueMinor:800000000,verifiedOrders:22,ordersFrom:month+'-01T00:00:00+07:00',ordersAsOf:today+'T00:00:00+07:00'}),u.finance.id,today);
 return {...f,reportMonth:month,domesticOrderId:id,sampleOrderId:wid};
}
