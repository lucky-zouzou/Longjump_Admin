import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {forecastPlan} from '../lib/forecast-model.mjs';

function component(file,react=React){
 const url=new URL('../app/'+file+'.tsx',import.meta.url),require=createRequire(url);
 const source=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{
   module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
 }}).outputText;
 const out={};
 new Function('exports','require',source)(out,id=>id==='react'?react:id==='./sku-label'?{default:({sku})=>sku}:require(id));
 return out.default;
}
const props={busy:false,act:()=>{},data:{
 actor:{role:'管理员'},currentMonth:'2026-12',skuSettings:[{sku:'A'},{sku:'B'}],supplyPolicies:[],
 forecastHistory:[{month:'2026-12',sku:'A',site:'印尼',channel:'TikTok',id:'row',complete_days:14,expectedDays:31,
   reviewEligible:false,reviewReason:'本月尚未结束',actual_sales:null,forecast_sales:50}],
}};
test('首单不呈现确定排产量，复盘单列未结束月份与缺报天数',()=>{
 const row=forecastPlan({sku:'A',dailySales:Array(56).fill(0),dailyCoverage:Array(56).fill(true),
   offlineDailySales:[100],offlineCoverage:[true],currentQty:0,arrivalLots:[]});
 const html=renderToStaticMarkup(React.createElement(component('forecast-evidence'),{row}));
 assert.match(html,/批发净出库 100 件/);
 assert.match(html,/暂不建议排产数量/);
 assert.doesNotMatch(html,/6,?300|建议净新增生产|null|undefined/);
 const review=renderToStaticMarkup(React.createElement(component('forecast-settings'),props));
 assert.match(review,/本月尚未结束/);
 assert.match(review,/完整日报 14 \/ 31 天/);
 assert.match(review,/计入评分 \/ 全部/);
});

test('切换 SKU 后不会把上一款的退货数量、断货标记和原因带入新修正',async()=>{
 const state=[],sent=[];
 let i;
 const Settings=component('forecast-settings',{...React,useState(initial){
   const key=i++;
   if(!(key in state))state[key]=typeof initial==='function'?initial():initial;
   return [state[key],next=>{state[key]=next;}];
 }});
 function fields(){
   const controls=[];
   function walk(node){
     if(Array.isArray(node))return node.forEach(walk);
     if(!node?.props)return;
     if(['select','input','textarea','button'].includes(node.type))controls.push(node);
     walk(node.props.children);
   }
   i=0;
   walk(Settings({...props,act:(action,payload)=>sent.push({action,payload})}));
   const first=controls.findIndex(node=>node.props.type==='date'&&node.props.value&&node.props.onChange);
   return {sku:controls[0].props,qty:controls[first+1].props,stockout:controls[first+2].props,
     note:controls.find(node=>node.type==='textarea').props,save:controls.find(node=>node.props.children==='保存当日修正').props};
 }
 fields().qty.onChange({target:{value:'7'}});
 fields().stockout.onChange({target:{checked:true}});
 fields().note.onChange({target:{value:'核对线上退货明细'}});
 assert.equal(fields().save.disabled,false);
 fields().sku.onChange({target:{value:'B'}});
 assert.equal(fields().save.disabled,true);
 assert.equal(fields().qty.value,0);
 assert.equal(fields().stockout.checked,false);
 assert.equal(fields().note.value,'');
 fields().note.onChange({target:{value:'第二款独立核实'}});
 await fields().save.onClick();
 assert.equal(sent[0].payload.sku,'B');
 assert.equal(Number(sent[0].payload.returnQty),0);
 assert.equal(sent[0].payload.stockout,false);
});
