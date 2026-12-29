import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {readWorkspaceRoute} from '../lib/workspace-model.mjs';
import {workplaceSection} from '../lib/role-workplace.mjs';

test('公司销售看板按实际报表月份列出核定汇率与寄样分摊入口',()=>{
 const url=new URL('../app/finance-sales-dashboard.tsx',import.meta.url);
 const source=readFileSync(url,'utf8')+'\nexport {PeriodLinks};';
 const js=ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
 }}).outputText;
 const require=createRequire(url),components={};
 new Function('require','exports',js)(name=>name.startsWith('.')?{}:require(name),components);
 const periods=[{month:'2026-10'},{month:'2026-11'}];
 for(const [kind,prefix] of [['samples','finance-workbench&amp;financeTab=marketing'],['rates','cost-profit&amp;view=finance']]){
  const html=renderToStaticMarkup(React.createElement(components.PeriodLinks,{periods,kind}));
  assert.equal((html.match(/href=/g)||[]).length,2);
  for(const {month} of periods)assert.ok(html.includes('href="/?page='+prefix+'&amp;month='+month+'"'));
 }
});

// Run both components' mount effects with isolated requests. An href alone
// cannot establish which accounting month the destination actually reads.
test('寄样分摊使用链接月份读取工作区和业务台账，导出月份与页面一致',()=>{
 const actor={role:'财务'},requests=[],effects=[];
 const fetch=url=>{requests.push(new URL(url,'https://example.test'));return new Promise(()=>{});};
 const language={WholesaleLanguageSwitch:()=>null,useWholesaleLanguage:()=>({language:'zh'})};
 const react={...React,useEffect:fn=>effects.push(fn)};
 const compile=(name,modules={})=>{
   const url=new URL('../app/'+name+'.tsx',import.meta.url);
   const js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{
     module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true,
   }}).outputText;
   const require=createRequire(url),output={};
   const deps={react,'./wholesale-language':language,...modules};
   new Function('require','exports','fetch',js)(key=>deps[key]??(key.startsWith('./')?{}:require(key)),output,fetch);
   return output.default;
 };
 const Hub=compile('finance-hub');
 let data;
 const People=compile('people-workplace',{
   react:{...react,useState:v=>React.useState(v===null?data:v)},
   './workspace-hooks':{useDirtyGuard:()=>()=>true},
   './interaction-feedback':{PendingStatus:()=>null,WorkspaceSkeleton:()=>null},
   '../lib/operator-workspace-client.mjs':{workspaceResourceUrl:url=>url},
   './finance-hub':{__esModule:true,default:Hub},
 });
 const current=new Date(Date.now()+8*3600000).toISOString().slice(0,7);
 for(const [value,expected] of [['2025-01','2025-01'],['2025-02','2025-02'],['2025-13',current],['2099-11',current],['',current]]){
   const route=readWorkspaceRoute('?page=finance-workbench&financeTab=marketing&month='+value);
   data={actor,scope:'authorized',month:expected,requests:[],events:[]};
   const html=renderToStaticMarkup(React.createElement(People,{view:'finance',
     section:workplaceSection(actor,route.page,route.view),initialMonth:route.month}));
   for(const effect of effects.splice(0))effect();
   assert.ok(html.includes('month='+expected+'&amp;scope=authorized&amp;export=1'),value);
   assert.equal(html.match(/<input type="month"[^>]*value="([^"]+)"/)?.[1],expected);
   assert.deepEqual(requests.splice(0).map(u=>[u.pathname,u.searchParams.get('month')]),[
     ['/api/workplace',expected],['/api/finance-hub',expected],
   ]);
 }
});
