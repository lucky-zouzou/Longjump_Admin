import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const require=createRequire(import.meta.url),jsx=require('react/jsx-runtime');
const compile=name=>ts.transpileModule(readFileSync(new URL('../app/'+name+'.tsx',import.meta.url),'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
}).outputText;
const daily=compile('qianyi-daily-review'),connection=compile('qianyi-connection');
const button='重读并核对待核日报';
const settings={stock_source:'qianyi',import_enabled:1,sync_enabled:1};
const batch={business_date:'2026-12-21',site:'印尼',channel:'Shopee',status:'review',issue:'待核对'};
const base={configured:true,admin:true,settings,batches:[batch],shops:[],daily:[],snapshots:[],runs:[],stock:{source:'qianyi',warehouseReview:{changes:[]}}};
const result={at:'2026-12-22T01:00:00Z',dates:['2026-12-21'],checked:2,linked:1,remaining:1,errors:1,
 details:[{date:'2026-12-21',site:'印尼',channel:'Shopee',linked:false,reason:'原币金额有差异'},
          {date:'2026-12-21',site:'泰国',channel:'TikTok',linked:true,reason:'已成功关联明细'}]};

function render(data={},props={},post){
 const controls=new Map(),actions=[],messages=[],events=[];
 const capture=fn=>(tag,p,...args)=>{if(tag==='button')controls.set(p.children,p);return fn(tag,p,...args);};
 const runtime={...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)};
 const load=(js,mocks={})=>{
  const m={exports:{}};
  const imports=name=>mocks[name]??(name==='react/jsx-runtime'?runtime:name==='react'?React:{default:()=>null});
  new Function('require','module','exports','fetch','window',js)(imports,m,m.exports,post,{dispatchEvent:e=>events.push(e.type)});
  return m.exports;
 };
 const review=load(daily),model={...base,...data};
 let component=review.default;
 if(post){
  let first=true;
  const react={...React,useState(value){
   const [initial,set]=React.useState(value);
   if(first&&value===null){first=false;return [model,()=>{}];}
   if(value==='')return [initial,next=>messages.push(next)];
   return [initial,set];
  }};
  component=load(connection,{'./qianyi-daily-review':review,react}).default;
 }
 const html=renderToStaticMarkup(React.createElement(component,{data:model,manage:true,busy:false,act:async input=>{actions.push(input);return true;},...props}));
 return {html,controls,actions,messages,events};
}

test('管理员可独立发起待核重读，不受当前单日定位限制，未开启定时同步也能手动核对',()=>{
 const {html,controls,actions}=render({},{initialBatchId:'QIANYI:2026-12-20:泰国:TikTok'});
 assert.match(html,/每 6 小时/);
 assert.match(html,/近 90 天.*最多 7 个发货日/);
 assert.match(html,/只关联完全一致的原单，不改销量和库存/);
 assert.equal(controls.get(button).disabled,false);
 controls.get(button).onClick();
 assert.deepEqual(actions,[{action:'recheckDaily'}]);
 const manual=render({settings:{...settings,sync_enabled:0}});
 assert.match(manual.html,/定时核对未开启/);
 assert.equal(manual.controls.get(button).disabled,false);
});

test('非管理员和非管理视图不显示入口或结果，未接管、非千易库存、无待核及任务中禁用',()=>{
 for(const view of [render({admin:false,dailyRecheck:result,canReview:true}),render({dailyRecheck:result},{manage:false})]){
  assert.equal(view.controls.has(button),false);
  assert.doesNotMatch(view.html,/自动核对千易日报|原币金额有差异/);
  assert.match(view.html,/销售日报/);
 }
 for(const data of [{configured:false},{settings:{...settings,import_enabled:0}},{settings:{...settings,stock_source:'local'}},{running:true},{batches:[{...batch,status:'imported'}]}]){
  assert.equal(render(data).controls.get(button).disabled,true);
 }
 assert.equal(render({},{busy:true}).controls.get(button).disabled,true);
});

test('上次核对展示组数与异常，仅展开未关联原因，历史结果与当前待核分开',()=>{
 const {html}=render({dailyRecheck:result,batches:[]});
 assert.match(html,/当前没有待核日报/);
 assert.match(html,/1 个发货日.*核对 2 组.*自动关联 1 组.*仍待核 1 组/);
 assert.match(html,/异常 1 项/);
 assert.match(html,/2026-12-21 · 印尼 Shopee.*原币金额有差异/);
 assert.doesNotMatch(html,/已成功关联明细/);
 const blank=render({dailyRecheck:{...result,dates:[],checked:0,linked:0,remaining:0,errors:0,details:[]}}).html;
 assert.doesNotMatch(blank,/未关联原因|异常 0 项/);
});

test('管理面板提交后台重读请求并在同一轮完成后刷新待办，不显示销售入账成功',async()=>{
 const requests=[],id='check-1';
 const fetch=async(url,req)=>{
  requests.push([url,req.method||'GET',req.body&&JSON.parse(req.body)]);
  return req.method==='POST'?Response.json({...base,running:true,runs:[{id}]},{status:202}):
   Response.json({...base,dailyRecheck:result,runs:[{id,status:'partial',summary:{recheckOnly:true,dailyRecheck:result}}]});
 };
 const {controls,messages,events}=render({},{},fetch);
 controls.get(button).onClick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(messages.at(-1),/正在重读并比对/);
 controls.get('刷新').onClick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(requests,[['/api/qianyi','POST',{action:'recheckDaily'}],['/api/qianyi','GET',undefined]]);
 assert.match(messages.at(-1),/自动关联 1 组，仍待核 1 组.*异常/);
 assert.deepEqual(events,['workflow-tasks-changed']);
});
