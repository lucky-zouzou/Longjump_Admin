import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const require=createRequire(import.meta.url),jsx=require('react/jsx-runtime');
const js=ts.transpileModule(readFileSync(new URL('../app/finance-sales-profit.tsx',import.meta.url),'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
}).outputText;
function mount(profit){
 const state=[],exports={};
 let index,controls;
 const react={...React,useState(value){
  const i=index++;
  if(!(i in state))state[i]=value;
  return [state[i],next=>{state[i]=next;}];
 }};
 const capture=fn=>(tag,props,...args)=>{
  if(['input','select','button'].includes(tag))controls.push(props);
  return fn(tag,props,...args);
 };
 const runtime={...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)};
 new Function('require','exports',js)(k=>k==='react'?react:k==='react/jsx-runtime'?runtime:{},exports);
 function render(){
  index=0;controls=[];
  const html=renderToStaticMarkup(React.createElement(exports.default,{profit}));
  return {html,toggle:controls.find(c=>c.className==='fsp-toggle'),next:controls.find(c=>c.children==='下一页'),
    filter:controls.find(c=>c['aria-label']==='按盈利状态筛选'),search:controls.find(c=>c['aria-label']==='搜索盈利排名')};
 }
 return {render,append:exports.appendProfitSheets};
}

const costs={product:4500,platform:1500,warehouse:500,ads:2000,sample:100,postage:100,other:100};
const a={shopId:'001',shop:'甲店',site:'印尼',channel:'TikTok',profitCnyMinor:1200,profitRate:.12,rank:1,issues:[],costs,revenueCnyMinor:10000,costCnyMinor:8800};
const b={...a,shopId:'B&2',shop:'乙店',channel:'Shopee'};
const loss={...a,shopId:'003',shop:'亏损店',rank:3,profitCnyMinor:-500,profitRate:-.05,costCnyMinor:10500,costs:{...costs,product:6200}};
const pending={...a,shopId:'004',shop:'缺账店',rank:null,issues:['仓储费用未核','广告缺账单'],costs:{...costs,warehouse:null,ads:null},profitCnyMinor:null,profitRate:null,costCnyMinor:null};
const report={from:'2026-11-21',to:'2026-12-28',complete:false,issues:[],rankedCount:3,rows:[pending,loss,a,b],
 revenueCnyMinor:30000,costCnyMinor:28100,profitCnyMinor:1900,profitRate:1900/30000};

test('按已核店铺小计和总收入计算利润率，保留并列、亏损和待核原因，筛选不重排',()=>{
 const {render}=mount(report);
 const initial=render();
 assert.match(initial.html,/已核店铺小计.*已核 3 \/ 4 家.*19\.00.*6\.33%/);
 assert.match(initial.html,/仓储费用未核（1 家）/);
 assert.doesNotMatch(initial.html,/甲店/);
 initial.toggle.onClick();
 const opened=render();
 assert.match(opened.html,/甲店.*乙店.*亏损店.*缺账店/);
 assert.equal((opened.html.match(/<b class="">1<\/b>/g)||[]).length,2);
 for(const s of ['商品到岸成本','平台费用（含履约）','仓储费用','广告消耗','样品成本','样品邮费','其他经营费用'])assert.ok(opened.html.includes(s));
 opened.filter.onChange({target:{value:'loss'}});
 const filtered=render().html;
 assert.match(filtered,/已核 3 \/ 4 家.*<b class="">3<\/b>.*亏损店.*-¥5\.00.*-5\.00%/);
 assert.doesNotMatch(filtered,/甲店|乙店|缺账店/);
});
test('无可排名店铺时原因直接可见，未结束的当日不生成未来核算链接',()=>{
 const empty={...report,rankedCount:0,issues:['本轮没有可比店铺'],rows:[pending],revenueCnyMinor:null,costCnyMinor:null,profitCnyMinor:null,profitRate:null};
 const html=mount(empty).render().html;
 assert.match(html,/暂无可排名店铺.*本轮没有可比店铺.*广告缺账单/);
 assert.doesNotMatch(html,/¥0\.00|0\.00%/);
 const now=mount({...empty,to:null,rows:[]}).render();
 assert.match(now.html,/暂无已结束的完整日/);
 assert.doesNotMatch(now.html,/operating-finance/);
 assert.equal(now.toggle,undefined);
 const zero=mount({...report,rankedCount:1,complete:true,rows:[a],revenueCnyMinor:0,profitRate:null,profitCnyMinor:-8800,costCnyMinor:8800}).render();
 assert.match(zero.html,/已核店铺合计.*-¥88\.00.*经营利润率<\/dt><dd class="">—.*收入为零或负数/);
});
test('跨月按月初到实际截止日期分开导航，保留准确店铺 ID，列表分页和搜索互不干扰',()=>{
 const rows=Array.from({length:27},(_,i)=>({...a,rank:i+1,shopId:'Shop'+i,shop:'分店'+(100+i)}));
 rows[0]=b;
 const {render}=mount({...report,rows,rankedCount:27,complete:true});
 render().toggle.onClick();
 const first=render();
 assert.match(first.html,/page=operating-finance&amp;month=2026-11&amp;to=2026-11-30&amp;shopId=B%262/);
 assert.match(first.html,/page=operating-finance&amp;month=2026-12&amp;to=2026-12-28&amp;shopId=B%262/);
 assert.doesNotMatch(first.html,/分店112/);
 first.next.onClick();
 const second=render();
 assert.match(second.html,/分店112/);
 second.search.onChange({target:{value:'shop26'}});
 const last=render();
 assert.match(last.html,/分店126/);
 assert.doesNotMatch(last.html,/分店112/);
 assert.equal(last.next,undefined);
});
test('Excel 原生数值及百分比回读，空白待核、零费、亏损和七项成本完整保留',()=>{
 const X=require('xlsx'),book=X.utils.book_new();
 const r={...report,rows:[...report.rows.map(s=>s.shopId==='003'?{...s,costs:{...s.costs,sample:0,postage:200}}:s)]};
 mount(r).append((name,records)=>X.utils.book_append_sheet(book,X.utils.aoa_to_sheet(records),name),r);
 const file=X.read(X.write(book,{type:'buffer',bookType:'xlsx'}),{type:'buffer',cellNF:true});
 const summary=file.Sheets['店铺经营利润'],rank=file.Sheets['店铺盈利排名'];
 assert.equal(summary.B8.v,19);assert.equal(summary.B9.v,r.profitRate);assert.equal(summary.B9.w,'6.33%');
 assert.equal(rank.C2.v,'001');assert.equal(rank.A2.v,1);assert.equal(rank.A3.v,1);
 assert.equal(rank.F4.v,-5);assert.equal(rank.G4.v,-.05);assert.equal(rank.G4.w,'-5.00%');
 assert.equal(rank.N4.v,0);assert.equal(rank.O4.v,2);
 assert.equal(rank.A5.v,'待核');assert.equal(rank.F5.v,'');assert.equal(rank.L5.v,'');
 assert.match(rank.Q5.v,/广告缺账单/);
});
