import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import React from 'react';
import * as runtime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';

// Render the real workflow with a persistent form state so a catalog refresh can
// be tested without mounting a browser. Keep event handlers for submission tests.
const modules=new Map();
function compile(name){
 if(!modules.has(name)){
  const url=new URL('../app/'+name+'.tsx',import.meta.url);
  const js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{
   module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true
  }}).outputText;
  modules.set(name,{run:new Function('require','exports',js),require:createRequire(url)});
 }
 return modules.get(name);
}
function mount(){
 const state=[],events=[],calls=[],imports=new Map();
 let index=0;
 const capture=jsx=>(type,props,...rest)=>{
  if(typeof type==='string'&&(props.onClick||props.onSubmit||props.onChange))events.push({type,...props});
  return jsx(type,props,...rest);
 };
 const hooks={...React,useState(initial){
  const slot=index++;
  if(slot>=state.length)state.push(initial);
  return [state[slot],next=>{state[slot]=next;}];
 }};
 function load(name){
  if(imports.has(name))return imports.get(name);
  const {run,require}=compile(name),out={};
  imports.set(name,out);
  run(key=>{
   if(key.endsWith('.css'))return {};
   if(key.startsWith('./'))return load(key.slice(2));
   if(name==='wholesale-workflow'&&key==='react')return hooks;
   if(name==='wholesale-workflow'&&key==='react/jsx-runtime')return {...runtime,jsx:capture(runtime.jsx),jsxs:capture(runtime.jsxs)};
   return require(key);
  },out);
  return out;
 }
 const Workflow=load('wholesale-workflow').default,locale=load('wholesale-language');
 const order={id:'order-1',version:4,status:'pending',workflow:{mode:'prepaid',phase:'supply_review'},capabilities:{review:true},
  items:['BAG-A','BAG-B','BAG-C','CQS-51-COFFEE-M'].map((sku,i)=>({sku,id:String(i),qty:5,shipped_qty:0})),
  pendingPriceSkus:['CQS-51-COFFEE-M'],stockReview:null};
 const props={order,data:{actor:{id:'supply',role:'供应链'},users:[]},busy:false,mutate:async(...args)=>{calls.push(args);return true;}};
 function render(language='zh'){
  index=0;
  events.length=0;
  return renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language}},React.createElement(Workflow,props)));
 }
 return {order,props,calls,events,render,button:text=>events.find(e=>e.type==='button'&&e.children===text)};
}

test('混合单可独立预审，提交仅含订单号和版本，全部缺价、无审核权或忙碌状态均不能预审',()=>{
 const {render,order,props,button,events,calls}=mount(),label='库存预审（不锁库）';
 const html=render();
 assert.match(html,/可预审 · 3 SKU/);
 assert.match(html,/CQS-51-COFFEE-M/);
 assert.doesNotMatch(html,/通过审核并预留|核验并签发/);
 assert.equal(button(label).type,'button');
 assert.equal(button(label).disabled,false);
 button(label).onClick();
 assert.deepEqual(calls,[['orderStockReview',{orderId:'order-1',version:4}]]);
 assert.equal(button('确认退回').disabled,true);
 events.find(e=>e.type==='textarea').onChange({target:{value:'规格需要确认'}});
 render();
 assert.equal(button('确认退回').disabled,false);
 button('确认退回').onClick();
 assert.deepEqual(calls[1],['orderReject',{orderId:'order-1',version:4,reason:'规格需要确认'}]);
 props.busy=true;render();assert.equal(button(label).disabled,true);
 props.busy=false;order.pendingPriceSkus=order.items.map(i=>i.sku);render();assert.equal(button(label).disabled,true);
 order.capabilities.review=false;assert.doesNotMatch(render(),/库存预审|确认退回/);
});

test('预审列示快照，缺行显示未知，印尼语完整，核价后保留快照并恢复整单审核',()=>{
 const {render,order}=mount();
 order.stockReview={reviewedAt:'2026-12-21T02:10:00Z',reviewerName:'Dewi',lines:[
  {sku:'BAG-A',qty:5,available:6,status:'available'},
  {sku:'BAG-B',qty:5,available:0,status:'short'},
  {sku:'BAG-C',qty:5,available:null,status:'unknown'}
 ]};
 const zh=render();
 assert.match(zh,/Dewi/);assert.match(zh,/库存足够/);assert.match(zh,/可用 0.*库存不足/);assert.match(zh,/可用 —.*库存未知/);
 const id=render('id');
 assert.doesNotMatch(id,/[\u3400-\u9fff]/);
 assert.match(id,/Cek stok tanpa reservasi/);assert.match(id,/Tersedia —.*Stok tidak diketahui/);
 order.pendingPriceSkus=[];
 const cleared=render();
 assert.match(cleared,/上次预审/);assert.match(cleared,/通过审核并预留库存/);
 assert.doesNotMatch(cleared,/库存预审（不锁库）/);
});

test('原单刷新后，价格版本、状态或例外变化须重新确认，不能沿用之前的勾选',()=>{
 const {render,order,events}=mount();
 order.pendingPriceSkus=[];
 const row={sku:'BAG-A',version:1,unitPrice:50000,exception:true,status:'published'};
 order.pricingReview=[row];
 const checks=()=>events.filter(e=>e.type==='checkbox');
 render();assert.equal(checks().length,2);
 for(const change of [{version:2},{unitPrice:80000},{exception:false}]){
  checks().forEach(e=>e.onChange({target:{checked:true}}));
  render();assert.ok(checks().every(e=>e.checked));
  Object.assign(row,change);render();assert.ok(checks().every(e=>!e.checked));
 }
 assert.equal(checks().length,1);
});
