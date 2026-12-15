import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {assistantHome,answerWithKnowledge} from '../lib/employee-assistant.mjs';
import {navigationForActor,NAVIGATION_BY_ROLE} from '../lib/permissions.mjs';
import {fixture} from './fixtures.mjs';
import {SALES_CURRENCIES} from '../lib/sales-data.mjs';

// Exercise the actual TSX recommendation and follow-up code with server-issued menus.
const url=new URL('../app/employee-assistant.tsx',import.meta.url);
const code=ts.transpileModule(readFileSync(url,'utf8')+'\nexport {starters,followOptions,followQuestions};',{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
}).outputText;
const require=createRequire(url),ui={};
new Function('require','exports',code)(name=>name.startsWith('./')?{}:require(name),ui);
const menu=(actor,page)=>ui.starters(assistantHome(actor,page),page);
const now='2026-12-15T04:00:00Z';
function setup(t){
  const f=fixture();
  t.after(()=>f.sqlite.close());
  const rates=Object.fromEntries(SALES_CURRENCIES.map(c=>[c,1]));
  f.sqlite.prepare('INSERT INTO sales_fx_snapshots VALUES(?,?,?,?,?,?)').run('test','test',now,now,'2026-12-16T04:00:00Z',JSON.stringify(rates));
  return f;
}

test('每个岗位展示当前授权范围内的快捷问题，保留手册内的技术指引',()=>{
  for(const role of Object.keys(NAVIGATION_BY_ROLE)){
    const actor={role,site:'印尼',channel:'TikTok'};
    for(const page of navigationForActor(actor)){
      const home=assistantHome(actor,page),items=ui.starters(home,page);
      assert.ok(items.length&&items.length<=5);
      assert.equal(new Set(items.map(i=>i.question)).size,items.length);
      for(const item of items){
        assert.doesNotMatch(item.question,/服务端读取速度/);
        if(item.guideId)assert.ok(home.guides.some(g=>g.id===item.guideId));
      }
    }
  }
  assert.ok(assistantHome({role:'管理员'},'overview').guides.some(g=>g.id==='performance-diagnosis'));
  assert.doesNotMatch(JSON.stringify(menu({role:'财务',financeMode:'scoped'},'finance-workbench')),/销售|投入占比|目标还差|到账多少/);
  assert.doesNotMatch(JSON.stringify(menu({role:'运营',site:'马来西亚',channel:'TikTok'},'wholesale')),/批发价|未核价|仓外退货/);
  const wholesale=menu({role:'销售',site:'印尼'},'wholesale');
  assert.match(wholesale[0].question,/有货但未核价/);
  assert.ok(wholesale.some(q=>q.guideId==='id-quote-export'));
  assert.ok(wholesale.some(q=>q.guideId==='id-office-return'));
});

test('工作总览的快捷问题直接进入业务台账',async t=>{
  const f=setup(t);
  for(const actor of [f.users.admin,f.users.indonesia,f.users.finance,f.users.supply]){
    for(const {question,guideId} of menu(actor,'overview')){
      const reply=await answerWithKnowledge(f.db,actor,{question,page:'overview',mode:'internal',guideId},{now});
      assert.equal(reply.source,'ledger',actor.role+' '+question+' '+reply.answer);
      assert.doesNotMatch(reply.answer,/没有.*权限|你这个账号看不到/);
    }
  }
});

test('销售简报的时间追问保留原站点和渠道，当前时间段不重复推荐',async t=>{
  const f=setup(t);
  const ask=(question,options={})=>answerWithKnowledge(f.db,f.users.admin,{question,...options},{now});
  const q='昨天印尼 TikTok 销售怎么样？',reply=await ask(q);
  const next=ui.followQuestions(reply,q);
  assert.ok(next.includes('近7天呢？'));
  assert.ok(!next.some(s=>s.includes('昨天')));
  const updated=await ask('近7天呢？',ui.followOptions(reply,'internal'));
  assert.equal(updated.salesContext.range,'last7');
  assert.deepEqual(updated.salesContext.sites,['印尼']);
  assert.equal(updated.salesContext.channel,'TikTok');
});

test('追问仅传当前绑定的商品，公开查询不携带内部上下文',()=>{
  const sku='GY202601-BROWN-L',reply={wholesaleSku:sku,productionContext:{sku}};
  assert.equal(ui.followOptions(reply,'auto',sku).wholesaleSku,sku);
  assert.equal(ui.followOptions(reply,'internal','').wholesaleSku,undefined);
  assert.equal(ui.followOptions(reply,'internal','BAG-OTHER').wholesaleSku,undefined);
  assert.deepEqual(ui.followOptions(reply,'public',sku),{mode:'public'});
});
