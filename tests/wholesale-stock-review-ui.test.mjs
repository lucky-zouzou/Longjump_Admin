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
  if(typeof type==='string'&&(type==='button'||props.onClick||props.onSubmit||props.onChange))events.push({type,...props});
  return jsx(type,props,...rest);
 };
 const hooks={...React,useState(initial){
  const slot=index++;
  if(slot>=state.length)state.push(initial);
  return [state[slot],next=>{state[slot]=typeof next==='function'?next(state[slot]):next;}];
 }};
 function load(name){
  if(imports.has(name))return imports.get(name);
  const {run,require}=compile(name),out={};
  imports.set(name,out);
  run(key=>{
   if(key.endsWith('.css'))return {};
   if(key.startsWith('./')&&!key.endsWith('.mjs'))return load(key.slice(2));
   if(['wholesale-workflow','wholesale-transfer'].includes(name)&&key==='react')return hooks;
   if(['wholesale-workflow','wholesale-transfer','wholesale-order-stock'].includes(name)&&key==='react/jsx-runtime')return {...runtime,jsx:capture(runtime.jsx),jsxs:capture(runtime.jsxs)};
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

function mountRevision(available){
 const ui=mount(),{order,props,events}=ui;
 order.pendingPriceSkus=[];
 order.customer_id='customer-a';
 order.items=available.map((_,index)=>({sku:['3118-BLACK-F','3118-GREY-F','3118-WHITE-F'][index],id:'line-'+index,qty:12,unit_price:(index+1)*10000,shipped_qty:0}));
 order.total_qty=12*available.length;
 order.total_amount=order.items.reduce((sum,i)=>sum+i.qty*i.unit_price,0);
 const products=available.map((n,i)=>({sku:order.items[i].sku,available:n,stockStatus:n===null?'unknown':'ready'}));
 props.data.catalog={products};
 const field=index=>events.find(e=>e['aria-label']===order.items[index].sku+' 保留数量');
 const change=(index,value)=>field(index).onChange({target:{value}});
 const reason=value=>events.find(e=>e.type==='textarea'&&e.maxLength===600).onChange({target:{value}});
 const submit=()=>events.find(e=>e.type==='form'&&e.className.includes('wh-quantity-review')).onSubmit({preventDefault(){}});
 return {...ui,products,field,change,reason,submit};
}

test('供应链逐行调量，零库存移除，部分库存可再减少，调量仅生成待审新版本',()=>{
 const {order,render,button,submit,events,change,field,reason,calls}=mountRevision([0,3,20]);
 const zh=render();
 assert.match(zh,/共缺 21 件/);
 assert.match(zh,/原申请 12 · 仓内可用 0/);
 assert.equal(field(1).max,3);
 assert.equal(field(2).max,12);
 assert.doesNotMatch(render('id'),/[\u3400-\u9fff]/);
 render();button('按可用量调整').onClick();
 assert.match(render(),/总件数 36 → 15/);
 assert.deepEqual([0,1,2].map(i=>field(i).value),['0','3','12']);
 change(1,'2');
 const preview=render();
 assert.match(preview,/IDR 720,000 → IDR 400,000/);
 assert.match(preview,/须重新审核库存与价格/);
 assert.equal(button('保存调整并生成待审新单').disabled,true);
 submit();assert.equal(calls.length,0);
 reason('  现货不足先减量  ');
 render();
 assert.equal(button('保存调整并生成待审新单').disabled,false);
 events.find(e=>e.type==='form'&&e.className==='wh-action-box').onSubmit({preventDefault(){}});
 assert.equal(calls.length,0);
 submit();
 assert.deepEqual(calls,[['orderRevise',{orderId:order.id,version:4,reason:'现货不足先减量',items:[{itemId:'line-0',qty:0},{itemId:'line-1',qty:2},{itemId:'line-2',qty:12}]}]]);
 assert.deepEqual(order.items.map(i=>i.qty),[12,12,12]);
});

test('未返回库存不自动清零，刷新后数量越界、输入不完整或整单为零时不能改量送审',()=>{
 const {products,props,render,button,submit,field,change,reason,calls}=mountRevision([null,4]);
 assert.match(render(),/待核实的库存不自动改量/);
 button('按可用量调整').onClick();render();
 assert.equal(field(0).value,'12');assert.equal(field(1).value,'4');
 reason('供货数量变化');render();submit();assert.equal(calls.length,0);
 change(0,'0');render();
 assert.equal(button('保存调整并生成待审新单').disabled,false);
 products[1].available=2;
 for(const value of ['4','-1','','1.5','0']){
  change(1,value);render();
  assert.equal(button('保存调整并生成待审新单').disabled,true);
  submit();
 }
 assert.equal(calls.length,0);
 change(1,'2');props.busy=true;render();submit();assert.equal(calls.length,0);
 props.busy=false;render();button('撤销调整').onClick();render();
 assert.equal(field(1).value,'12');
});

test('直转上限取其他客户单批，仍需手动选货源。无货可直接退回，自助订单与无审核权限不显示编辑',()=>{
 const {products,order,render,button,submit,calls,reason,field}=mountRevision([3]);
 Object.assign(products[0],{offsiteAvailable:9,offsiteExcludedCustomerId:'customer-a',offsiteAlternateAvailable:2});
 assert.match(render(),/单批可直转 2/);
 assert.equal(field(0).max,5);
 button('按可用量调整').onClick();
 assert.match(render(),/仓外直转需在审核时单独选批次/);
 assert.equal(field(0).value,'5');
 assert.doesNotMatch(render('id'),/[\u3400-\u9fff]/);
 products[0].available=0;products[0].offsiteAlternateAvailable=0;
 assert.match(render(),/整单暂无可用货源/);
 reason('全部商品暂时缺货');render();submit();
 assert.equal(calls.length,0);
 button('整单退回销售').onClick();
 assert.deepEqual(calls,[['orderReject',{orderId:order.id,version:4,reason:'全部商品暂时缺货'}]]);
 order.distributor_order=1;
 assert.doesNotMatch(render(),/库存与申请数量/);
 order.distributor_order=0;order.capabilities.review=false;
 assert.doesNotMatch(render(),/库存与申请数量/);
});

test('直转上限不能替代选批和确认，审核按实选批次与实时仓内余量再次核对',()=>{
 const {products,order,props,events,render,button,calls}=mountRevision([3]);
 products[0].offsiteAvailable=10;
 props.data.offsiteLots=[{returnId:'ret',sku:order.items[0].sku,customerId:'customer-b',available:10}];
 const approval=()=>events.find(e=>e.type==='form'&&e.className==='wh-action-box').onSubmit({preventDefault(){}});
 render();
 events.find(e=>e.type==='datetime-local').onChange({target:{value:'2030-05-06T15:00'}});
 events.filter(e=>e.type==='select')[1].onChange({target:{value:'supply'}});
 events.find(e=>e.type==='textarea').onChange({target:{value:'已核对现货与批次'}});
 events.find(e=>e.type==='checkbox').onChange({target:{checked:true}});
 render();
 approval();assert.equal(calls.length,0);
 events.filter(e=>e.type==='select').at(-1).onChange({target:{value:'ret'}});
 render();
 approval();assert.equal(calls.length,0);
 events.filter(e=>e.type==='checkbox').forEach(e=>e.onChange({target:{checked:true}}));
 render();
 assert.equal(button('通过审核并预留货源').disabled,false);
 products[0].available=1;
 render();approval();assert.equal(calls.length,0);
 products[0].available=3;
 render();
 events.filter(e=>e.type==='checkbox').forEach(e=>e.onChange({target:{checked:true}}));
 render();approval();
 assert.equal(calls[0][0],'orderApprove');
 assert.deepEqual(calls[0][1].transferSources,[{itemId:'line-0',returnId:'ret',qty:10}]);
});

test('销售退回重提根据客户库存阻止超量，支持按建议数量修改，分销订单不套用线下库存限制',()=>{
 const {products,order,props,events,render,button,calls}=mountRevision([3]);
 order.status='rejected';order.capabilities={resubmit:true};
 props.data.skus=products;
 props.data.actor.role='销售';
 const resubmit=()=>events.find(e=>e.type==='form').onSubmit({preventDefault(){}});
 render();
 events.find(e=>e.type==='textarea').onChange({target:{value:'按客户要求重提'}});
 button('编辑后重新送审').onClick();
 render();
 assert.equal(button('生成新单并重新送审').disabled,true);
 resubmit();assert.equal(calls.length,0);
 button('改为 3 件').onClick();
 render();
 assert.equal(button('生成新单并重新送审').disabled,false);
 resubmit();assert.equal(calls[0][0],'orderResubmit');assert.equal(calls[0][1].items[0].qty,'3');
 products[0].available=0;
 render();
 assert.equal(button('生成新单并重新送审').disabled,true);
 order.distributor_order=1;render();
 assert.equal(button('生成新单并重新送审').disabled,false);
});

test('有财务凭据的待审单仍展示缺口，无修改操作，缺货时无法通过审核',()=>{
 const {order,render,events,button,field,calls}=mountRevision([0,3]);
 order.capabilities.revise=false;
 const zh=render();
 assert.match(zh,/本单不可直接改量/);
 assert.match(zh,/共缺 21 件/);
 assert.equal(field(0),undefined);
 assert.equal(button('按可用量调整'),undefined);
 events.find(e=>e.type==='datetime-local').onChange({target:{value:'2030-05-06T15:00'}});
 events.filter(e=>e.type==='select')[1].onChange({target:{value:'supply'}});
 events.find(e=>e.type==='textarea').onChange({target:{value:'Cek stok'}});
 events.find(e=>e.type==='checkbox').onChange({target:{checked:true}});
 render();
 assert.equal(button('通过审核并预留库存').disabled,true);
 events.find(e=>e.type==='form'&&e.className==='wh-action-box').onSubmit({preventDefault(){}});
 assert.equal(calls.length,0);
 assert.doesNotMatch(render('id'),/[\u3400-\u9fff]/);
});
