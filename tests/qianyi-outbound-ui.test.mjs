import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const url=new URL('../app/qianyi-stock.tsx',import.meta.url),require=createRequire(url);
const source=readFileSync(url,'utf8')+'\nexport {OutboundLink};';
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const directory={enabled:true,token:'D1',warehouses:[{id:'10',name:'印尼一仓'},{id:'12',name:'印尼二仓'}],aliases:[]};
const shipment={shipmentKey:'sample:1',localHash:'H1',shipmentNo:'S1',kind:'sample',date:'2025-10-10',
 localWarehouse:'10',bill:'S1',warehouse:'10',warehouseId:'',erpBillNumber:'',logDate:'',reason:'未找到同仓同号流水',status:'unmatched',canLink:true,skus:['A']};

function render(name,props){
 const m={exports:{}},forms=[],jsxRuntime=require('react/jsx-runtime');
 // Capture the actual form submit handler in the same render as its default values.
 const capture=f=>(tag,p,...args)=>{if(tag==='form')forms.push(p.onSubmit);return f(tag,p,...args);};
 const runtime={...jsxRuntime,jsx:capture(jsxRuntime.jsx),jsxs:capture(jsxRuntime.jsxs)};
 new Function('require','module','exports',js)(n=>n.endsWith('.css')?{}:n==='react/jsx-runtime'?runtime:require(n),m,m.exports);
 const html=renderToStaticMarkup(React.createElement(m.exports[name],props));
 return {html,submit:()=>forms[0]({preventDefault(){}})};
}
function panel(outbound,dir=directory,props={},status={}){
 const data={source:'qianyi',directory:dir,...status,logRead:{from_date:'2025-11-01',fetched_at:'2025-12-01'},plan:{
  pools:[],unmatched:[],excludedSkus:[],outbound,fetchedAt:'2025-12-01',stale:true,
 }};
 return render('default',{data,configured:true,busy:false,...props}).html;
}

test('待确认仓名按本地原名归并，数字不视作仓库 ID，失效映射可撤销',()=>{
 const html=panel([shipment,{...shipment,shipmentKey:'wholesale:2',shipmentNo:'S2',kind:'wholesale'}],
  {...directory,aliases:[{alias:'旧仓',warehouseId:'20',warehouse:'停用仓',stale:true}]});
 for(const label of ['仓库名称映射 · 1 个待确认 · 0 个已确认','10 · 2 单','映射已失效','撤销映射 旧仓','按发货单号查找','历史单按发货日回查','补关联 S1','补关联 S2'])assert.ok(html.includes(label),label);
 assert.doesNotMatch(html,/value="10" selected/);
 assert.match(html,/disabled="">确认映射/);
});
test('保留原单和实际回查日期，已核对或已失去权限的行不显示补关联',()=>{
 const doc={...shipment,localWarehouse:'早期名称',warehouseId:'12',warehouse:'印尼二仓',erpBillNumber:'ERP-1',logDate:'2025-10-11',canLink:false,status:'partial'};
 const html=panel([doc]);
 for(const label of ['S1','早期名称','ERP-1','印尼二仓 · 2025-10-11'])assert.ok(html.includes(label),label);
 assert.doesNotMatch(html,/补关联|历史单按发货日/);
 assert.doesNotMatch(panel([shipment],{...directory,enabled:false}),/补关联|仓库名称映射/);
 assert.match(panel([shipment],directory,{busy:true}),/aria-label="补关联 S1" disabled/);
});
test('只按核定仓、实际千易单号及可选流水日期提交回查，保留版本校验且无核销动作',()=>{
 const requests=[],props={directory,act:async input=>{requests.push(input);return true;},close:()=>{}};
 const doc={...shipment,warehouseId:'12',erpBillNumber:'  ERP-001  ',logDate:'2025-10-11'};
 for(const patch of [{warehouseId:''},{erpBillNumber:''},{erpBillNumber:'  '},{warehouseId:'unknown'},{logDate:'2025-10-09'},{logDate:'2099-01-01'},{canLink:false}]){
  const {html,submit}=render('OutboundLink',{...props,doc:{...doc,...patch}});
  assert.match(html,/disabled="">保存并回查/);
  assert.doesNotMatch(html,/value="S1"/);
  submit();
 }
 assert.deepEqual(requests,[]);
 for(const logDate of [doc.logDate,'']){
  const {html,submit}=render('OutboundLink',{...props,doc:{...doc,logDate}});
  assert.match(html,/value="12" selected/);
  assert.match(html,/min="2025-10-10"/);
  submit();
  assert.deepEqual(requests.pop(),{action:'linkOutbound',shipmentKey:doc.shipmentKey,localHash:'H1',warehouseId:'12',bill:'ERP-001',logDate,token:'D1'});
 }
});

test('历史流水不完整时保留未确认仓名，已选仓的旧单不误报无匹配',()=>{
 const doc={...shipment,warehouseId:'12',warehouse:'印尼二仓'};
 const html=panel([doc],directory,{},{historyError:'部分历史流水未读完整，已保留关联线索'});
 assert.match(html,/历史流水待复查/);
 assert.match(html,/已保留关联线索/);
 assert.doesNotMatch(html,/未找到同仓同号流水/);
 const recent=panel([{...doc,logDate:'2025-11-10'}],directory,{},{historyError:'历史读取失败'});
 assert.match(recent,/未找到同仓同号流水/);
 assert.doesNotMatch(recent,/历史流水待复查|历史单按发货日回查/);
});
