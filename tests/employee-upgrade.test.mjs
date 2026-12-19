import assert from 'node:assert/strict';
import test from 'node:test';
import {answerWithKnowledge,assistantHome} from '../lib/employee-assistant.mjs';
import {saveGuideFeedback} from '../lib/employee-learning.mjs';
import {modelSelection} from '../lib/employee-model.mjs';
import {fixture} from './fixtures.mjs';

const now='2026-12-15T09:00:00.000Z';
function setup(t){
  const f=fixture();
  t.after(()=>f.sqlite.close());
  let calls=0;
  const ask=(question,input={},actor=f.users.admin,options={})=>answerWithKnowledge(f.db,actor,{question,...input},{
    now,apiKey:'test-only',request:async()=>{calls++;throw Error('unexpected external request');},...options
  });
  t.after(()=>assert.equal(calls,0));
  return {...f,ask};
}
test('常见岗位问题先核对台账或手册，切换到新问题时不沿用其他 SKU',async t=>{
  const {users,ask}=setup(t);
  assert.ok(!assistantHome(users.admin,'overview').suggestions.some(g=>g.id==='performance-diagnosis'));
  for(const [actor,question,id] of [
    [users.admin,'从哪里给店铺下达销售目标？','targets'],
    [users.admin,'我该怎么把本月的指标派给各位同事？','targets'],
    [users.sales,'我想把几个款式的图和单价整理到同一份文件里，在哪操作？','id-quote-export'],
    [users.admin,'店铺归属为什么跟个人业绩对不上？','shop-performance'],
    [users.admin,'千易本次未返回是什么意思？','qy-stock-basis'],
    [users.admin,'归集申请编号找不到怎么办？','shop-collection'],
    [users.sales,'如何把带图片的报价导出给客户？','id-quote-export'],
    [users.sales,'办公室退货怎么直接转给另一个客户？','id-office-return'],
  ]){
    const r=await ask(question,{wholesaleSku:'BAG-A'},actor);
    assert.equal(r.guide?.id,id,question);
    assert.doesNotMatch(r.answer,/这件事分/);
  }
  assert.match((await ask('你用的是什么大模型？')).answer,/gpt-6\.2-sol/);
  assert.equal((await ask('这个月离目标还差多少？')).source,'ledger');
});
test('按国家和商品去重千易实物，区分份额、缺行、过期和真实零，越权时不返回数字',async t=>{
  const {ask,sqlite:s,users}=setup(t);
  const physical='印尼 SKU BAG-A 的千易实物库存有多少？';
  const quota='印尼 TK SKU BAG-A 还有多少可售库存？';
  assert.match((await ask(physical)).answer,/无法确认/);
  s.exec("UPDATE inventory_balances SET reserved_qty=3 WHERE sku='BAG-A' AND channel='TikTok' AND site='印尼'; UPDATE qianyi_settings SET stock_source='qianyi'");
  s.prepare("INSERT INTO qianyi_physical_stock VALUES('印尼','BAG-A',23,20,2,1,?,'a',?,'a','current')").run(now,now);
  for(const channel of ['TikTok','Shopee'])s.prepare("INSERT INTO qianyi_quota_state VALUES('印尼','BAG-A',?,10,0,'','a',?)").run(channel,now);
  assert.match((await ask(physical)).answer,/在库：23 件。.*\n.*去重.*\n.*同步时间/);
  assert.match((await ask(quota)).answer,/渠道可售份额：7 件/);
  assert.match((await ask('印尼 SKU BAG-A 千易可用多少件？')).answer,/千易可用：20 件/);
  assert.match((await ask(quota,{},users.malaysia)).answer,/账号可以查马来西亚/);
  assert.match((await ask(physical,{},users.sales)).answer,/没有.*权限/);
  s.exec("UPDATE qianyi_quota_state SET source_run='old'");
  assert.match((await ask(quota)).answer,/份额尚未同步/);
  assert.match((await ask(physical)).answer,/23 件/);
  s.exec("UPDATE qianyi_physical_stock SET state='missing'");
  for(const question of [physical,quota]){
    const r=await ask(question);
    assert.match(r.answer,/本次未返回/);assert.doesNotMatch(r.answer,/\d+ 件/);
  }
  s.exec("UPDATE qianyi_physical_stock SET state='current',last_seen_at='2026-12-13T00:00:00Z'");
  assert.match((await ask(physical)).answer,/同步已过期/);
  s.prepare("UPDATE qianyi_physical_stock SET total=0,available=0,allocated=0,unavailable=0,last_seen_at=?").run(now);
  assert.match((await ask(physical)).answer,/在库：0 件/);
  assert.equal(s.prepare('SELECT count(*) n FROM employee_knowledge').get().n,0);
});
test('追问可以退回、重看、从头开始并走到第五步和交接，缓存按步区分',async t=>{
  const {ask}=setup(t);
  const step=(q,n)=>ask(q,{previous:'finance-closure',previousStep:n});
  assert.equal((await step('上一步呢？',3)).step,2);
  assert.equal((await step('上一步呢？',5)).step,4);
  assert.equal((await step('这一步没看懂',4)).step,4);
  assert.equal((await step('从头开始',3)).step,1);
  assert.equal((await step('第五步怎么做？',2)).step,5);
  assert.equal((await step('下一步',5)).intent,'handoff');
  assert.equal((await step('第六步',5)).step,undefined);
});
test('口语纠正对同一页面即时生效，私有编号不送模型或学习，实时题不复用旧值',async t=>{
  const {db,users,ask}=setup(t);
  await saveGuideFeedback(db,users.admin,{page:'overview',question:'麻烦你帮我看看，船期小本本怎么翻呀？',guideId:'shipping'});
  assert.equal((await ask('请问一下船期小本本如何翻，谢谢',{page:'overview'})).source,'learned-guide');
  for(const question of ['公开查询 BAG-A','公开查询 1175-001','公开查询 GY202601-BROWN-L','公开查询 nomor pesanan 12345']){
    assert.equal((await ask(question,{mode:'public'})).source,'public-unavailable');
  }
});
test('模糊业务问题一次选择，额度耗尽不再重复请求，手册内容与内部台账不进入模型',async t=>{
  const {ask}=setup(t);
  let n=0;
  const failed=await ask('卖货节奏偏慢咋整',{},undefined,{request:async()=>{
    n++;return Response.json({error:{code:'credit_balance_exhausted'}},{status:429});
  }});
  assert.equal(n,1);assert.match(failed.notice,/额度不足/);
  const r=await ask('能不能指点下怎么把片子送过去',{},undefined,{request:async(_,init)=>{
    n++;
    const data=JSON.parse(init.body);
    const payload=JSON.parse(data.input);
    assert.ok(payload.guides.every(g=>!g.steps&&!g.next&&g.count>0));
    return Response.json({status:'completed',output_text:JSON.stringify({id:'shoot-request',intent:'steps',step:0})});
  }});
  assert.equal(n,2);assert.equal(r.guide?.id,'shoot-request');
});
test('模型额度错误短暂退避，取消和旧模型参数保持兼容',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(now)});
  let calls=0;
  const args={schema:{},instructions:'TEST',input:'TEST',name:'test'};
  t.mock.method(globalThis,'fetch',async()=>{
    calls++;
    return Response.json({error:{code:'insufficient_quota'}},{status:429});
  });
  const query=()=>modelSelection(args,{apiKey:'test-only'});
  await assert.rejects(query(),/project_quota/);await assert.rejects(query(),/project_quota/);
  assert.equal(calls,1);
  t.mock.timers.tick(60001);
  await assert.rejects(query(),/project_quota/);assert.equal(calls,2);
  await modelSelection(args,{apiKey:'test-only',model:'gpt-5.4-mini',request:async(_,init)=>{
    assert.equal(JSON.parse(init.body).reasoning.effort,'none');
    return Response.json({output_text:'{}'});
  }});
});
