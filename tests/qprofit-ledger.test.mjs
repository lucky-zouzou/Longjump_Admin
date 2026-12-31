import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {mutateQprofit} from '../lib/qprofit-ledger.mjs';
import {readQprofit} from '../lib/qprofit-report.mjs';
import {parseProfitSheet} from '../lib/qprofit-import.mjs';
import {storeErpFact} from '../server/erp-evidence.mjs';

const shops=[['008','印尼','IDR'],['009','印尼','IDR'],['MY','马来西亚','MYR'],['PH','菲律宾','PHP'],['TH','泰国','THB'],['VN','越南','VND']]
 .map(([id,site,currency],i)=>({id,name:'测试'+id,site,currency,channel:i%2?'TikTok':'Shopee'}));
const day='2026-12-12',month={from:'2026-12-01',to:'2026-12-31'},at=day+'T00:00:00Z';
const income={shopId:'008',erpNo:'IN1',platformNos:['00012345678901234567'],kind:'match',date:day,currency:'IDR',income:101321,cost:0,group:'测试组',details:{'佣金':-15300}};
const advance={...income,erpNo:'CO1',income:0,cost:56253.44,kind:'advance',sku:'S1',details:{'商品采购成本':-52341.595,'采购货值成本':-52341.595,'头程成本':-3911.845}};
const setup=t=>{
 const {sqlite,db,users}=fixture();
 t.after(()=>sqlite.close());
 for(const s of shops)sqlite.prepare("INSERT INTO qianyi_shops VALUES(?,?,?,?,?,1,'NORMAL',?)").run(s.id,s.name,s.site,s.channel,s.currency,at);
 const save=(p,a=users.finance)=>mutateQprofit(db,a,p);
 const read=(q={},a=users.finance)=>readQprofit(db,a,{...month,...q});
 const prepare=async (rows,batchId=crypto.randomUUID())=>{
  await save({action:'stage',index:0,total:1,rows,batchId});
  const preview=await save({action:'preview',batchId});
  return {preview,commit:()=>save({action:'commit',batchId}),batchId};
 };
 const post=async rs=>(await prepare(rs)).commit();
 const close=m=>sqlite.prepare("INSERT INTO finance_period_events VALUES(?,?,1,'closed','{}','核定',?,?)").run(crypto.randomUUID(),m,users.admin.id,at);
 return {save,read,prepare,post,users,sqlite,db,close};
};

test('完成日跨月配对，原币精度，原表重复上传和重试不会二次入账',async t=>{
 const {read,prepare,post,sqlite}=setup(t);
 const events=()=>sqlite.prepare('SELECT count(*) n FROM qprofit_events').get().n;
 const early={...advance,date:'2026-11-23'};
 const {preview,commit}=await prepare([income,early,early]);
 assert.equal(preview.auto,1);assert.equal(preview.duplicates,1);
 assert.deepEqual(preview.original,[{currency:'IDR',count:3,income:101321,signedCost:-112506.88,missingIncome:0,missingCost:0}]);
 assert.equal((await read()).total,0);
 assert.deepEqual(await commit(),preview);assert.deepEqual(await commit(),preview);assert.equal(events(),1);
 assert.equal((await post([early,income])).added,0);
 const {rows:[r],totals:[g]}=await read();
 assert.equal(r.status,'auto');assert.equal(r.partnerNo,'CO1');assert.equal(r.partnerDate,'2026-11-23');
 assert.equal(r.cost,0);assert.equal(r.effectiveCost,56253.44);assert.equal(r.sku,'S1');
 assert.deepEqual([g.income,g.cost,g.profit,g.details['头程成本'],g.details['佣金']],[101321,56253.44,45067.56,-3911.845,-15300]);
 const nov=await read({from:'2026-11-01',to:'2026-11-30'});
 assert.equal(nov.rows[0].status,'linked');assert.deepEqual(nov.totals,[]);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM finance_documents').get().n,0);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM qprofit_stage').get().n,0);
});

test('跨期手工指定、区分其他店、重复占用、撤销均保留依据',async t=>{
 const {read,post,save,sqlite}=setup(t);
 await post([income,{...advance,platformNos:[],date:'2026-11-28'},{...advance,shopId:'009'}]);
 const ms=(await read({status:'pending'})).rows[0];
 const candidates=await read({matchId:ms.id,search:'co1'});
 assert.equal(candidates.total,1);
 const a=candidates.rows[0];
 const decision={action:'link',matchId:ms.id,advanceId:a.id,reason:'核对预先单发货凭证'};
 await assert.rejects(save({...decision,reason:''}),/依据/);
 await assert.rejects(save({...decision,advanceId:(await read({shopId:'009'})).rows[0].id}),/跨店/);
 await save(decision);
 assert.equal((await read({shopId:'008'})).totals[0].manual,1);
 await assert.rejects(save(decision),/已使用/);
 await post([{...income,erpNo:'M2',platformNos:[]}]);
 assert.equal((await read({status:'manual'})).rows[0].evidence,decision.reason);
 await save({...decision,action:'unlink',reason:'原单号需要重新核对'});
 assert.equal((await read({shopId:'008'})).totals[0].profit,null);
 assert.equal(sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE entity_type='qianyi_profit'").get().n,4);
});

test('后到原单可补成本，重复候选会重新打开待核，已确认和金额有变的旧版本不覆盖',async t=>{
 const {read,post,prepare}=setup(t);
 await post([income]);
 const before=await read();assert.equal(before.totals[0].profit,null);
 assert.equal((await post([advance])).auto,1);
 const stale=await prepare([{...advance,erpNo:'CO2'}]);
 assert.equal(stale.preview.reopened,1);
 await post([{...income,erpNo:'M9',platformNos:[],cost:100}]);
 await assert.rejects(stale.commit(),/重新预检/);
 await post([{...advance,erpNo:'CO2'}]);
 const after=await read();
 assert.equal(after.totals[0].profit,null);
 assert.equal(after.totals[0].matchedProfit,101221);
 assert.equal(after.rows.filter(x=>x.partnerId).length,0);
 await assert.rejects(post([{...advance,cost:3}]),/不同版本/);
 assert.equal((await read()).total,4);
});

test('跨月关账不能新增、撤销或让开放期导入改写关账记录',async t=>{
 const {post,read,close,save}=setup(t);
 await post([income,{...advance,date:'2026-11-01'}]);
 close('2026-11');
 await assert.rejects(post([{...advance,erpNo:'C9',date:'2026-11-02'}]),/关账/);
 await post([{...advance,erpNo:'CO2'}]);
 const r=(await read({status:'auto'})).rows[0];
 assert.ok(r.locked);assert.equal(r.partnerNo,'CO1');
 await assert.rejects(save({action:'unlink',matchId:r.id,advanceId:r.partnerId,reason:'准备人工拆开'}),/关账/);
});

test('预检要分块齐全，提交限本人且数据无变化，范围财务与非财务无访问权',async t=>{
 const {save,users,read,sqlite}=setup(t);
 const a={action:'stage',index:0,total:2,batchId:'abc123-456',rows:[income]};
 await save(a);await save(a);
 await assert.rejects(save({...a,rows:[advance]}),e=>e.status===409);
 await assert.rejects(save({...a,action:'preview'}),/分块/);
 await save({...a,index:1,rows:[advance]});
 await assert.rejects(save({...a,action:'commit'}),/重新预检/);
 await assert.rejects(save({...a,action:'preview'},users.admin),e=>e.status===404);
 await assert.rejects(save(a,users.sales),e=>e.status===403);
 sqlite.prepare("INSERT INTO finance_access_modes VALUES(?,'scoped',?,'范围财务',?)").run(users.finance.id,users.admin.id,at);
 await assert.rejects(read(),e=>e.status===403);
 await assert.rejects(save(a),e=>e.status===403);
 await assert.rejects(read({},users.sales),e=>e.status===403);
});

test('导出原表五个站点按店铺、商品、历史负责人和店铺组独立统计，不混币种，不重复扣费用',async t=>{
 const {read,post,users,sqlite}=setup(t);
 const matrix=[['ERP单号','平台单号','店铺ID','平台','完成时间','是否预先单','原币种','订单收入','总成本','店铺组'],
 ...shops.map(s=>['IN1','P1',s.id,s.channel,day,'普通单',s.currency,100,-60,'A'])];
 const {rows,errors}=parseProfitSheet(matrix,shops);assert.deepEqual(errors,[]);
 await post(rows);
 const shop=shops[0];
 sqlite.prepare("INSERT INTO qianyi_runs VALUES('mock','success',NULL,?,?,NULL,'{}')").run(at,at);
 for(const [kind,order,payload] of [['sale','IN1',{lineId:'L',ownerId:users.sales.id,qty:2,amount:200,sku:'TEST'}],
 ['settlement','P1',{transactionId:'T',payoutTime:day,escrowAmount:78}]]){
  storeErpFact(sqlite,{kind,key:kind,shop,day,order,line:'L',runId:'mock',at,payload:{shopId:shop.id,currency:shop.currency,...payload}});
 }
 const orders=await read();
 assert.equal(orders.totals.length,5);assert.equal(orders.totals.find(s=>s.currency==='IDR').profit,80);
 const source=orders.source.find(x=>x.shopId===shop.id);
 assert.equal(source.shippedAmount,200);assert.equal(source.settledAmount,78);
 const r=orders.rows.find(x=>x.shopId===shop.id);
 assert.equal(r.profit,40);assert.ok(r.salesLinked&&r.tradeLinked);assert.equal(r.sku,'TEST');
 assert.equal((await read({dimension:'shop'})).total,6);
 assert.equal((await read({dimension:'sku',search:'TEST'})).total,1);
 assert.equal((await read({dimension:'owner',shopId:'008'})).rows[0].label,users.sales.name);
 assert.equal((await read({dimension:'group'})).total,5);
 assert.equal((await read({site:'印尼',channel:'Shopee'})).total,1);
});

test('人工撤销自动匹配后新文件不能重新占用，财务可持凭证重新指定',async t=>{
 const {save,read,post}=setup(t);
 await post([income,advance]);
 const m=(await read({status:'auto'})).rows[0];
 const decision={matchId:m.id,advanceId:m.partnerId,reason:'原凭证需要复查'};
 await save({action:'unlink',...decision});
 await post([{...income,erpNo:'NEW',platformNos:[],kind:'normal',cost:200}]);
 const after=await read();
 assert.equal(after.totals[0].pending,2);
 assert.equal(after.rows.find(r=>r.id===m.id).evidence,decision.reason);
 assert.equal((await read({matchId:m.id})).total,1);
 await save({action:'link',...decision,reason:'重新核对原单一致'});
 assert.equal((await read({status:'manual'})).rows[0].effectiveCost,advance.cost);
});

test('主表不完整、占位单号与数据源精度异常均无法制造毛利',async t=>{
 const {post,read}=setup(t);
 await post([{...income,platformNos:['00000']},{...advance,platformNos:['00000']}]);
 const report=await read();
 assert.equal(report.totals[0].profit,null);
 assert.equal(report.totals[0].auto,0);
 assert.equal(report.totals[0].matchedProfit,null);
 await assert.rejects(post([{...advance,cost:0.00001}]),/四位/);
 await assert.rejects(post([{...advance,currency:'THB'}]),/币种/);
 await assert.rejects(read({from:'2026-02-30'}),/日期/);
 await assert.rejects(read({dimension:'x'}),/维度/);
});

test('同步失败、交易失败和非订单模块失败时，订单标识和对照表校验一致',async t=>{
 const {post,read,sqlite,users}=setup(t);
 await post([{...income,platformNos:['P1']}]);
 sqlite.prepare("INSERT INTO qianyi_runs VALUES('sync','failed',NULL,?,?,NULL,'{}')").run(at,at);
 for(const [kind,order,fields] of [['sale','IN1',{lineId:'L',ownerId:users.sales.id,qty:2,amount:200,sku:'TEST'}],
 ['settlement','P1',{transactionId:'T',payoutTime:day,escrowAmount:78}]]){
  storeErpFact(sqlite,{kind,key:kind,shop:shops[0],day,order,line:'L',runId:'sync',at,payload:{shopId:'008',currency:'IDR',...fields}});
 }
 const check=async(expected)=>{
  const {rows:[r],source:[s]}=await read({shopId:'008'});
  assert.deepEqual([r.salesLinked,r.tradeLinked,r.sku,s.issues],expected);
 };
 await check([false,false,'',2]);
 const partial=resource=>sqlite.prepare("UPDATE qianyi_runs SET status='partial',summary_json=? WHERE id='sync'").run(JSON.stringify({errors:[{resource}]}));
 partial('ShopeeSettlement');
 await check([true,false,'TEST',1]);
 partial('inventory');
 await check([true,true,'TEST',0]);
});

test('迟到的待入库退货只撤回本店的自动配对，重复文件无新增，不产生退货成本',async t=>{
 const {read,post,save,sqlite}=setup(t);
 const m={...income,platformNos:['BUY'],reference:'STOCK',sku:'SK',qty:1},a={...advance,sku:'SK',qty:1,platformNos:['STOCK'],reference:'BUY'};
 assert.equal((await post([m,a])).auto,1);
 const hold={shopId:m.shopId,erpNo:'RET',platformNos:['BUY']};
 const preview=async signal=>{
  const batchId=crypto.randomUUID();
  await save({action:'stage',batchId,index:0,total:2,rows:[m,a]});
  await save({action:'stage',batchId,index:1,total:2,rows:[],returnSignals:[signal]});
  return {summary:await save({action:'preview',batchId}),commit:()=>save({action:'commit',batchId})};
 };
 const {summary,commit}=await preview(hold);
 assert.equal(summary.newReturnSignals,1);
 assert.equal(summary.reopened,1);
 assert.equal((await read({status:'auto'})).total,1);
 await commit();
 assert.equal((await read({status:'auto'})).total,0);
 const r=await read({search:'STOCK'});
 assert.equal(r.total,2);assert.equal(r.totals[0].profit,null);
 assert.match(r.rows.find(row=>row.kind==='match').reason,/退货/);
 assert.equal((await preview(hold)).summary.newReturnSignals,0);
 await assert.rejects(preview({...hold,platformNos:['OTHER']}),/历史记录不同/);
 await post([{...m,erpNo:'NEW',kind:'normal',reference:undefined,cost:50,platformNos:['OTHER']}]);
 assert.equal((await read({status:'auto'})).total,0);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM qprofit_return_signals').get().n,1);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM finance_documents').get().n,0);
});

test('组合商品可按任一 SKU 搜索，发货数据只有一行也不把整单毛利归给该商品',async t=>{
 const {read,post,sqlite}=setup(t);
 const r={...income,kind:'normal',cost:40,sku:'',skuItems:[{sku:'H1',qty:2},{sku:'H2',qty:1}],qty:3};
 await post([r]);
 sqlite.prepare("INSERT INTO qianyi_runs VALUES('combo','success',NULL,?,?,NULL,'{}')").run(at,at);
 storeErpFact(sqlite,{kind:'sale',key:'partial',shop:shops[0],day,order:'IN1',line:'L',runId:'combo',at,
  payload:{shopId:'008',currency:'IDR',lineId:'L',qty:2,amount:200,sku:'H1'}});
 const detail=await read({search:'H2'});
 assert.equal(detail.total,1);
 assert.equal(detail.rows[0].sku,'');
 assert.equal(detail.rows[0].salesLinked,false);
 assert.match((await read({dimension:'sku'})).rows[0].label,/多 SKU/);
});
