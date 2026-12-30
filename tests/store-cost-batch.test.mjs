import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {fixture} from './fixtures.mjs';
import {mutateOperatingFinance,readOperatingFinance} from '../lib/operating-finance.mjs';
import {storeCostSummary} from '../lib/store-cost-statements.mjs';

const day='2026-11-01',end='2026-11-02',range={from:day,to:end};
const ad=(shopId,overrides={})=>({shopId,...range,currency:'MYR',amount:'15.27',reference:'TEST shared statement',
 evidence:'TEST store allocation',...overrides});
const ads=(items,extra={})=>({action:'costStatementBatchAds',...range,items,confirmed:true,...extra});
const verify=(items,extra={})=>({action:'costStatementBatchReview',...range,items,evidence:'TEST original checked',confirmed:true,...extra});
const version=row=>({key:row.statement_key,revision:row.revision});
function setup(t,count=2){
 const {db,sqlite,users}=fixture();
 t.after(()=>sqlite.close());
 const add=sqlite.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)');
 for(let id=1;id<=count;id++)add.run(String(id),'TEST '+id,'马来西亚',id%2?'TikTok':'Shopee','MYR',1,'NORMAL',day);
 const run=(payload,actor=users.finance)=>mutateOperatingFinance(db,actor,payload);
 const review=(items,extra={},actor=users.admin)=>run(verify(items,extra),actor);
 const read=async()=>(await readOperatingFinance(db,users.finance,{view:'cost-statements',...range})).rows;
 const total=()=>sqlite.prepare('SELECT COUNT(*) n FROM store_cost_statements').get().n;
 const single=(data,actor=users.finance)=>run({action:'costStatementSave',revision:0,category:'ads',confirmed:true,...data},actor);
 return {db,sqlite,users,run,review,read,total,single};
}

test('广告报表可多店分摊，分段明细只在其他账号复核后计入，明确零费用保留',async t=>{
 const f=setup(t),items=[ad('1',{to:day}),ad('2',{amount:'0'}),ad('1',{from:end,reference:'TEST next day',amount:'5.73'})];
 assert.deepEqual(await f.run(ads(items)),{ok:true,count:3});
 const pending=await f.read();
 assert.equal(pending.length,3);
 assert.ok(pending.every(r=>r.status==='pending'&&r.category==='ads'&&r.revision===1&&r.writer_id===f.users.finance.id&&!r.reviewer_id));
 const amount=(rows,id)=>storeCostSummary(rows,id,'ads',day,end,[day,end],{MYR:{rate:1}}).value;
 assert.equal(amount(pending,'1'),null);
 assert.equal(amount(pending,'2'),null);
 await assert.rejects(f.review(pending.map(version),{},f.users.finance),/另一位/);
 assert.deepEqual(await f.review(pending.map(version)),{ok:true,count:3});
 const reviewed=await f.read();
 assert.ok(reviewed.every(r=>r.status==='reviewed'&&r.revision===2&&r.writer_id===f.users.finance.id&&
  r.reviewer_id===f.users.admin.id&&r.evidence==='TEST original checked'));
 assert.equal(amount(reviewed,'1'),2100);
 assert.equal(amount(reviewed,'2'),0);
 assert.equal(f.total(),6);
 await assert.rejects(f.review(pending.map(version)),{status:409});
 await assert.rejects(f.review(reviewed.map(version)),/待复核/);
 await assert.rejects(f.run(ads(items)),/编号已使用/);
 assert.equal(f.total(),6);
});

test('同店编号跨期防重、账期交叉防重，作废后可重新导入，单笔与批量互相识别',async t=>{
 const f=setup(t);
 await assert.rejects(f.run(ads([ad('1',{to:day}),ad('1',{from:end})])),/第 2 条.*编号/);
 await assert.rejects(f.run(ads([ad('1'),ad('1',{from:end,reference:'TEST another'})])),/第 2 条.*重叠/);
 assert.equal(f.total(),0);
 const original=await f.single(ad('1',{from:'2026-10-30',to:'2026-10-31'}));
 await assert.rejects(f.run(ads([ad('2'),ad('1')])),/第 2 条.*编号/);
 assert.equal(f.total(),1);
 await f.run({action:'costStatementVoid',key:original.key,revision:1,evidence:'TEST cancelled'});
 await f.run(ads([ad('1')]));
 await assert.rejects(f.single(ad('1',{reference:'TEST another'})),/重叠/);
 await assert.rejects(f.run(ads([ad('2'),ad('1',{reference:'TEST another'})])),/重叠/);
 assert.equal(f.total(),3);
});

test('批量广告逐行校验店铺、范围、类型、金额和凭据，不替缺失值填零',async t=>{
 const f=setup(t);
 const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 await assert.rejects(f.run(ads([ad('1',{from:today,to:today})],{from:today,to:today})),/完整日/);
 for(const bad of [
  {shopId:'NOT FOUND'},{shopId:2},{category:'warehouse'},{from:'2026-10-30'},{from:'2026-11-03'},{to:'2026-11-03'},
  {currency:'ZZZ'},{currency:['MYR']},{reference:' '},{evidence:true},{evidence:'x'.repeat(1001)},
  ...['','-1','1.005','1e3','1000000001',0,null,[1],false].map(amount=>({amount}))
 ]){
  await assert.rejects(f.run(ads([ad('1'),ad('2',bad)])),/第 2 条/);
 }
 for(const request of [ads([]),ads([ad('1')],{confirmed:'true'}),ads([ad('1')],{to:'2026-12-01'}),
  ads([ad('1')],{from:'2099-11-01',to:'2099-11-02'}),ads(Array(51).fill(ad('1'))),verify([])]){
  await assert.rejects(f.run(request),{status:400});
 }
 assert.equal(f.total(),0);
});

test('独立复核支持不同费用，混入本人、越界或已修订凭据均整批拒绝',async t=>{
 const f=setup(t);
 const a=await f.single(ad('1',{category:'warehouse'}));
 const b=await f.single(ad('2',{category:'other'}));
 const own=await f.single(ad('1'),f.users.admin);
 const outside=await f.single(ad('2',{to:'2026-11-03'}));
 await assert.rejects(f.review([a,own]),/另一位/);
 await assert.rejects(f.review([a,outside]),/所选期间/);
 await assert.rejects(f.review([a,a]),/重复复核/);
 await assert.rejects(f.review([a,b],{confirmed:false}),/确认/);
 await assert.rejects(f.review([a,b],{evidence:' '}),/复核意见/);
 await assert.rejects(f.review([a,{key:b.key,revision:'1'}]),/有效版本/);
 await assert.rejects(f.review([a,{key:'missing',revision:1}]),{status:409});
 assert.equal(f.total(),4);
 const next=await f.single(ad('2',{category:'other',key:b.key,revision:b.revision,amount:'20'}));
 await assert.rejects(f.review([a,b]),{status:409});
 assert.equal(f.total(),5);
 assert.deepEqual(await f.review([a,next]),{ok:true,count:2});
 assert.deepEqual((await f.read()).filter(r=>r.status==='reviewed').map(r=>r.category).sort(),['other','warehouse']);
});

test('批量操作拒绝运营、范围财务和已关账期间，审批时重新校验权限',async t=>{
 const f=setup(t),payload=ads([ad('1'),ad('2')]);
 const row=await f.single(ad('1',{category:'other'}),f.users.admin);
 const restrict=()=>f.sqlite.prepare("INSERT INTO finance_access_modes(user_id,mode,updated_at,actor_id,reason) VALUES(?,'scoped',?,?, 'TEST')")
  .run(f.users.finance.id,day,f.users.admin.id);
 for(const request of [payload,verify([row])])await assert.rejects(f.run(request,f.users.malaysia),{status:403});
 const batch=f.db.batch;
 f.db.batch=statements=>{f.db.batch=batch;restrict();return batch(statements);};
 await assert.rejects(f.run(verify([row])),{status:409});
 for(const request of [payload,verify([row])])await assert.rejects(f.run(request),{status:403});
 f.sqlite.prepare("INSERT INTO finance_period_events VALUES('closed','2026-11',1,'closed','{}','TEST',?,'2026-12-01')").run(f.users.admin.id);
 for(const request of [payload,verify([row])])await assert.rejects(f.run(request,f.users.admin),/关账/);
 assert.equal(f.total(),1);
});

test('并发修订会阻止整批复核，末行写入异常回滚前序费用和版本',async t=>{
 const f=setup(t);
 const batch=f.db.batch;
 const payload=ads([ad('1'),ad('2')]);
 f.sqlite.exec("CREATE TRIGGER abort_second BEFORE INSERT ON store_cost_statements WHEN NEW.shop_id='2' BEGIN SELECT RAISE(ABORT,'guard_test'); END");
 await assert.rejects(f.run(payload),{status:409});
 assert.equal(f.total(),0);
 f.sqlite.exec('DROP TRIGGER abort_second');
 await f.run(payload);
 const selected=(await f.read()).map(version);
 f.db.batch=async statements=>{
  f.db.batch=batch;
  await f.run({action:'costStatementVoid',...selected[1],evidence:'TEST void while reviewing'});
  return batch(statements);
 };
 await assert.rejects(f.review(selected),{status:409});
 assert.equal(f.total(),3);
 assert.deepEqual((await f.read()).map(r=>r.status).sort(),['pending','void']);
});

test('批量导入校验后，若另一位财务已登记同店费用，则整批不再写入',async t=>{
 const f=setup(t),batch=f.db.batch;
 f.db.batch=async statements=>{
  f.db.batch=batch;
  await f.single(ad('2',{reference:'TEST concurrent entry'}),f.users.admin);
  return batch(statements);
 };
 await assert.rejects(f.run(ads([ad('1'),ad('2')])),{status:409});
 assert.equal(f.total(),1);
 assert.equal((await f.read())[0].source_reference,'TEST concurrent entry');
});

test('经营核算 POST 支持 50 行完整广告凭据，仅批量入口提高请求上限',async t=>{
 const f=setup(t,50);
 const source=readFileSync(new URL('../app/api/operating-finance/route.ts',import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const route={};
 const imports={'../../../lib/database':{database:()=>f.db},'../../../lib/auth':{requireActor:()=>f.users.finance},
  '../../../lib/operating-finance.mjs':{mutateOperatingFinance,readOperatingFinance}};
 new Function('exports','require',js)(route,name=>imports[name]);
 const origin='https://example.test';
 const post=p=>route.POST(new Request(origin+'/api/operating-finance',{method:'POST',headers:{origin},body:JSON.stringify(p)}));
 const payload=ads(Array.from({length:50},(_,i)=>ad(String(i+1),{reference:'A'.repeat(240),evidence:'B'.repeat(1000)})));
 assert.equal((await post({...payload,action:'costStatementSave'})).status,413);
 assert.equal((await post({...payload,extra:'x'.repeat(180001)})).status,413);
 const res=await post(payload);
 assert.equal(res.status,200);
 assert.deepEqual(await res.json(),{ok:true,count:50});
 assert.deepEqual(await f.review((await f.read()).map(version)),{ok:true,count:50});
 assert.equal(f.total(),100);
});
