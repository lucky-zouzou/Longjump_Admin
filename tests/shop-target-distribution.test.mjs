import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import * as model from '../lib/shop-target-distribution.mjs';

const team={site:'马来西亚',channel:'TikTok'};
const shop=(shopId,revenueCny,extra={})=>({...team,shopId,shopName:'店'+shopId,ownerId:'A',ownerName:'甲',
 revenueCny,revenueComplete:true,completeDays:2,expectedDays:2,window:{expectedDays:2},...extra});
const shops=[shop('a',10),shop('b',20),shop('c',70)];
const amounts={revenueCny:'100.01',quantity:'7',budgetCny:'0.05'};
const split=(ss=shops,values=amounts,method='equal',all=ss,fx='fresh')=>model.distributeShopTargets(ss,values,method,all,fx);
test('分到分和整件，尾差按最大余数处理，顺序改变时分配不变',()=>{
 for(const method of ['equal','sales']){
  const result=split(shops,amounts,method);
  assert.deepEqual(result,split([...shops].reverse(),amounts,method));
  for(const [k,v] of Object.entries(amounts)){
   assert.equal(Object.values(result).reduce((n,r)=>n+model.targetUnits(k,r[k]),0),model.targetUnits(k,v));
  }
 }
 const weighted=split(shops,amounts,'sales');
 assert.deepEqual(weighted.c,{revenueCny:'70.01',quantity:'5',budgetCny:'0.04'});
 assert.equal(split(shops,{...amounts,budgetCny:'0'}).a.budgetCny,'0');
});
test('零值、缺项及超限有明确处理，已分配、交接、历史和未归属不可拆分',()=>{
 for(const extra of [{readOnly:true},{ownerId:''},{assignmentConflict:true},{historical:true},
  {targetHandoverPending:true},{target:{}},{previousTarget:{}}])assert.throws(()=>split([shop('a',1,extra)]),/未下达/);
 assert.throws(()=>split([shops[0],shops[0]]),/每店一次/);
 for(const vals of [{quantity:'1.1'},{quantity:'1000000001'},{budgetCny:'-1'},{budgetCny:'0.001'},
  {revenueCny:''},{revenueCny:'10000000000.01'}])assert.throws(()=>split(shops,{...amounts,...vals}),/填齐/);
 assert.throws(()=>split(shops,{quantity:'0',revenueCny:'0',budgetCny:'0'}),/均为 0/);
 assert.throws(()=>split(shops,{quantity:'1',revenueCny:'0.01',budgetCny:'0'}),/部分店铺/);
});
test('销售不完整、零销售、汇率过期或交接分段时禁止加权，仍可均分',()=>{
 for(const extra of [{revenueComplete:false},{revenueCny:0},{revenueCny:null},{completeDays:1},{reviews:[{}]},{window:{expectedDays:3}}]){
  const scope=[shop('a',10,extra),shops[1]];
  assert.throws(()=>split(scope,amounts,'sales'),/均分/);
  assert.ok(split(scope).a);
 }
 assert.throws(()=>split(shops,amounts,'sales',shops,'stale'),/汇率/);
 assert.throws(()=>split(shops,amounts,'sales',[...shops,shop('a',5,{historical:true})]),/交接/);
});

// Exercise the real dialog handlers without a browser or a network request.
const require=createRequire(import.meta.url),jsx=require('react/jsx-runtime');
const code=ts.transpileModule(readFileSync(new URL('../app/shop-target-allocation.tsx',import.meta.url),'utf8'),
 {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function dialog(data){
 const states=[],posts=[];
 let pointer,controls;
 const react={...React,useState(initial){
  const i=pointer++;if(!(i in states))states[i]=initial;
  return [states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v;}];
 }};
 const capture=fn=>(tag,p,...args)=>{
  if(['input','button','select','form'].includes(tag))controls.push(p);
  return fn(tag,p,...args);
 };
 const modules={react,'react/jsx-runtime':{...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)},
  './workspace-hooks':{useDirtyGuard:()=>()=>true},'../lib/shop-target-distribution.mjs':model};
 const exports={};
 new Function('require','exports','fetch',code)(key=>modules[key]??{},exports,async(url,p)=>{
  posts.push(JSON.parse(p.body));
  return {ok:true,json:async()=>({ok:true})};
 });
 const render=(nonce=1)=>{
  controls=[];pointer=0;
  const html=renderToStaticMarkup(React.createElement(exports.default,{data,launch:{...team,nonce},
   filters:{site:'泰国',owner:'ZZZ',channel:'Shopee',pending:true},onSaved:async()=>{}}));
  return {html,posts,control:name=>controls.find(c=>c['aria-label']===name||c.children===name),form:controls.find(c=>c.onSubmit)};
 };
 render();return render;
}
test('团队入口忽略原筛选，扣除既有及交接目标，手调后对齐再一次提交，弹窗关闭不重复弹出',async()=>{
 const target={version:3,revenue_cny:10.01,budget_cny:2.01,quantity:1};
 const render=dialog({month:'2026-12',canManage:true,rows:[{...team,target:{version:8,revenue_cny:120.03,budget_cny:5.03,quantity:9}}],
  shopRows:[shop('x',12,{target,historical:true}),shop('x',25,{previousTarget:target,assignmentConflict:true}),shop('z',9,{target}),...shops],
  fx:{status:'fresh'}});
 render().control('一键均分').onClick();
 assert.equal(render().posts.length,0);
 assert.match(render().html,/已均分到 3 家店铺/);
 assert.equal(render().control('店z 销售额目标（元）').value,'10.01');
 assert.equal(render().control('店c 销量目标（件）').value,'3');
 render().control('店c 销量目标（件）').onChange({target:{value:'4'}});
 assert.match(render().html,/超出 1/);
 assert.equal(render().control('保存 3 家变更').disabled,true);
 render().control('店b 销量目标（件）').onChange({target:{value:'1'}});
 render().control('分配依据').onChange({target:{value:'团队月度分配'}});
 await render().form.onSubmit({preventDefault(){}});
 const {posts,html}=render();
 assert.equal(posts.length,1);
 const {allocations,teamSnapshot}=posts[0];
 assert.deepEqual(allocations.map(r=>r.shopId),['a','b','c']);
 assert.deepEqual(allocations.map(r=>r.quantity),['2','1','4']);
 assert.equal(allocations.reduce((sum,r)=>sum+Math.round(Number(r.revenueCny)*100),0),10001);
 assert.deepEqual(teamSnapshot,{...team,version:8,allocated:[{shopId:'x',version:3},{shopId:'z',version:3}]});
 assert.doesNotMatch(html,/<dialog/);
 render(2);assert.match(render(2).html,/<dialog/);
});
test('负责人可录入本次合计，手填店铺不被覆盖，撤销拆分仅移除本次拆分行',()=>{
 const render=dialog({month:'2026-12',canManage:true,rows:[{...team,target:null}],shopRows:shops,fx:{status:'fresh'}});
 render().control('按负责人或站点平台选择店铺').onChange({target:{value:'owner:A'}});
 for(const [name,v] of [['销售额目标（元）','100'],['销量目标（件）','5'],['广告预算（元）','0']]){
  render().control('待分配'+name).onChange({target:{value:v}});
  render().control('店a '+name).onChange({target:{value:'3'}});
 }
 render().control('按本月销售额占比拆分').onClick();
 assert.equal(render().control('店a 销售额目标（元）').value,'3');
 assert.equal(render().control('店c 销售额目标（元）').value,'77.78');
 render().control('撤销拆分').onClick();
 assert.equal(render().control('店c 销售额目标（元）').value,'');
 assert.equal(render().control('店a 销售额目标（元）').value,'3');
 assert.equal(render().posts.length,0);
});
