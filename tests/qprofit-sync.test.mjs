import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {storeErpFact,persistFinancialEvidence} from '../server/erp-evidence.mjs';
import {profitSource} from '../lib/qprofit-sync.mjs';

const day='2026-12-01',at='2026-12-02T09:00:00.000Z';
const shops=[['印尼','IDR'],['马来西亚','MYR'],['越南','VND'],['菲律宾','PHP'],['泰国','THB']]
 .map(([site,currency],i)=>({id:String(i+1),site,currency,name:'同名店',channel:i%2?'TikTok':'Shopee'}));

function setup(t){
 const {sqlite,db,users}=fixture();
 t.after(()=>sqlite.close());
 for(const s of shops)sqlite.prepare("INSERT INTO qianyi_shops VALUES(?,?,?,?,?,1,'NORMAL',?)")
  .run(s.id,s.name,s.site,s.channel,s.currency,at);
 const run=(id,status,errors=[])=>sqlite.prepare('INSERT INTO qianyi_runs VALUES(?,?,NULL,?,?,NULL,?)')
  .run(id,status,at,at,JSON.stringify({errors}));
 run('run','success');
 function add(kind,id,data={},opt={}){
  const shop=opt.shop||shops[0],order=opt.order||'ORDER',line=String(id);
  const defaults={sale:{orderNumber:order,lineId:line,qty:2,amount:10.1001,sku:'A'},
   settlement:{transactionId:id,payoutTime:day,escrowAmount:8.0001},
   return:{returnNumber:id,orderRefundAmount:1.2}};
  return storeErpFact(sqlite,{shop,order,line,kind,key:JSON.stringify([shop.id,id]),
   day:opt.day||day,runId:opt.run||'run',at:opt.at||at,
   payload:{shopId:shop.id,currency:shop.currency,...defaults[kind],...data}});
 }
 const decision=(id,revision,action)=>sqlite.prepare('INSERT INTO erp_source_decisions VALUES(?,?,?,?,?,?,?,?)')
  .run(id+'-'+revision,id,revision,action,'non_transaction','test',users.finance.id,at);
 return {add,db,sqlite,run,decision,read:()=>profitSource(db,shops,day,day)};
}

test('千易发货、交易净额和退货按各自业务日独立统计，分店分币种，未同步不填零',async t=>{
 const {add,db,sqlite,read}=setup(t);
 add('sale','A');
 add('sale','B',{amount:0.0002,qty:1});
 add('sale','C',{amount:20},{day:'2026-11-30'});
 add('settlement','T');
 add('settlement','ADJ',{escrowAmount:-1.2,refundsn:'RET'});
 add('return','RET');
 add('sale','D',{amount:0},{shop:shops[1]});
 persistFinancialEvidence(sqlite,'settlement',[{shopId:2,currency:'MYR',settlementTime:Date.parse('2026-11-30T16:10:00Z'),
  publicId:'T2',settlementAmount:88.3,escrowAmount:700}],shops,'run',at);
 const result=await read();
 assert.equal(result.length,5);
 assert.deepEqual(result[0],{shopId:'1',shop:'同名店',site:'印尼',channel:'Shopee',currency:'IDR',
  sales:2,orderCount:1,shippedQty:3,shippedAmount:10.1003,transactions:2,settledAmount:6.8001,
  returns:1,lastSync:at,issues:0});
 assert.equal(result[1].settledAmount,88.3);
 assert.equal(result[1].shippedAmount,0);
 for(const row of result.slice(2)){
  assert.equal(row.sales,0);
  assert.equal(row.transactions,0);
  assert.equal(row.returns,0);
  assert.equal(row.shippedQty,null);
  assert.equal(row.orderCount,null);
  assert.equal(row.shippedAmount,null);
  assert.equal(row.settledAmount,null);
  assert.equal(row.lastSync,'');
 }
 assert.deepEqual(await profitSource(db,[shops[1]],day,day),[result[1]]);
 assert.deepEqual(await profitSource(db,[],day,day),[]);
});

test('采用最新版本，作废、已删除和财务标为无需入账的记录不占用，重新打开恢复',async t=>{
 const {add,read,decision}=setup(t);
 add('sale','A');
 const next='2026-12-03T01:00:00.000Z';
 add('sale','A',{amount:15},{at:next});
 add('sale','B');
 add('sale','B',{amount:19},{day:'2026-12-02'});
 add('settlement','OLD');
 add('settlement','OLD',{isDeleted:true});
 const id=add('settlement','IGNORE');
 decision(id,1,'not_financial');
 add('return','DEL',{isDeleted:1});
 const [row]=await read();
 assert.equal(row.sales,1);
 assert.equal(row.shippedAmount,15);
 assert.equal(row.transactions,0);
 assert.equal(row.settledAmount,null);
 assert.equal(row.returns,0);
 assert.equal(row.lastSync,next);
 decision(id,2,'reopen');
 assert.equal((await read())[0].settledAmount,8.0001);
});

test('混币、缺失、冲突来源、重复身份及异常金额只影响相应指标，不把部分合计报成全额',async t=>{
 const {add,read}=setup(t);
 add('sale','A');
 add('sale','B',{amount:0,currency:'USD'});
 add('sale','C',{amount:null});
 add('settlement','T');
 add('settlement','B',{escrowAmount:false,buyerTotalAmount:11});
 add('settlement','C',{escrowAmount:null,settlementAmount:500});
 add('settlement','D',{conflictingRecords:[{},{}]});
 add('settlement','E',{shopId:'2'});
 add('settlement','F',{payoutTime:'2026-11-30'});
 add('settlement','G',{transactionId:'T'});
 add('return','R',{orderRefundAmount:null,applyRefundAmount:9});
 const [r]=await read();
 assert.equal(r.issues,9);
 assert.equal(r.shippedAmount,null);
 assert.equal(r.shippedQty,6);
 assert.equal(r.orderCount,1);
 assert.equal(r.settledAmount,null);
 assert.equal(r.returns,1);
});

test('同步失败与同一轮无关模块失败分开处理，店铺归属冲突不能转计',async t=>{
 const {add,read,run}=setup(t);
 run('partial','partial',[{resource:'inventory'}]);
 run('orders','partial',[{resource:'orders'}]);
 run('fail','failed');
 add('sale','A',{}, {run:'orders'});
 add('settlement','S',{}, {run:'partial'});
 add('sale','B',{}, {shop:shops[1],run:'partial'});
 add('return','R',{}, {shop:shops[1],run:'fail'});
 add('sale','C',{}, {shop:{...shops[2],site:'泰国'}});
 const [a,b,c]=await read();
 assert.equal(a.issues,1);
 assert.equal(a.shippedQty,null);
 assert.equal(a.shippedAmount,null);
 assert.equal(a.settledAmount,8.0001);
 assert.equal(b.shippedAmount,10.1001);
 assert.equal(b.issues,1);
 assert.equal(c.issues,1);
 assert.equal(c.shippedAmount,null);
});
