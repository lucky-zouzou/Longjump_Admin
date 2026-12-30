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
function mount(profit,actions){
 const state=[],exports={};
 let index,controls;
 const react={...React,useState(value){
  const i=index++;
  if(!(i in state))state[i]=value;
  return [state[i],next=>{state[i]=next;}];
 }};
 const capture=fn=>(tag,props,...args)=>{
  if(['input','select','button','a'].includes(tag))controls.push(props);
  return fn(tag,props,...args);
 };
 const runtime={...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)};
 new Function('require','exports',js)(k=>k==='react'?react:k==='react/jsx-runtime'?runtime:{},exports);
 function render(){
  index=0;controls=[];
  const html=renderToStaticMarkup(React.createElement(exports.default,{profit,actions}));
  return {html,controls,toggle:controls.find(c=>c.className==='fsp-toggle'),next:controls.find(c=>c.children==='下一页'),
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
test('待核店铺只按费用来源提示缺项，按店铺和实际日期打开补录、复核或查看',()=>{
 const base={shopId:pending.shopId,category:'warehouse',mode:'create',from:'2026-11-24',to:'2026-11-27',reason:'这四天未登记仓储费'};
 const gaps=[base,{...base,from:'2026-12-03',to:'2026-12-03',reason:'仅缺一天'},
  {...base,category:'ads',mode:'review',reason:'待另一位财务复核'},
  {...base,category:'ads',mode:'create',from:'2026-12-01',to:'2026-12-21',reason:'广告消耗未登记'},
  {...base,category:'ads',mode:'view',from:'2026-12-22',to:'2026-12-28',reason:'核对覆盖期间'}];
 const extra={...pending,shopId:'4',shop:'另一店',issues:['待财务核定店铺期间账']};
 const clicked=[];
 const {render}=mount({...report,rows:[a,{...pending,issues:extra.issues},extra]},{
  gaps:[...gaps,{...base,shopId:'001',reason:'其他已核记录'}],open:g=>clicked.push(g),account:()=>assert.fail()
 });
 render().toggle.onClick();
 const {html,controls,search}=render();
 const summaries=[...html.matchAll(/<summary[^>]*>(.*?)<\/summary>/g)].map(m=>m[1]);
 assert.match(summaries[1],/缺账店.*仓储费待补录.*广告费待复核.*广告费待补录.*广告费待核对/);
 assert.equal(summaries[1].split('仓储费待补录').length,2);
 assert.doesNotMatch(summaries[0]+summaries[2],/仓储费待补录|广告费待复核/);
 assert.doesNotMatch(html,/其他已核记录/);
 assert.match(html,/2026-11-24 至 2026-11-27.*这四天未登记仓储费.*补录仓储费/);
 const buttons=controls.filter(c=>['补录仓储费','补录广告费','查看待复核','查看费用单'].includes(c.children));
 assert.deepEqual(buttons.map(b=>b.children),['补录仓储费','补录仓储费','查看待复核','补录广告费','查看费用单']);
 buttons.forEach(b=>b.onClick());
 assert.deepEqual(clicked,gaps);
 search.onChange({target:{value:'仅缺一天'}});
 const filtered=render().html;
 assert.match(filtered,/缺账店/);
 assert.doesNotMatch(filtered,/另一店|甲店/);
});
test('核算链接普通点击在本页打开，保留跨月店铺定位、原生新窗口和无操作回退',()=>{
 const calls=[],actions={gaps:[],open:()=>assert.fail(),account:(part,id)=>calls.push([part,id])};
 const {render}=mount(report,actions);
 const initial=render();
 const heading=initial.controls.find(c=>c.href?.includes('month=2026-11'));
 initial.toggle.onClick();
 const link=render().controls.find(c=>c.href?.endsWith('month=2026-12&to=2026-12-28&shopId=B%262'));
 let prevented=0;
 const click=(control,event={})=>control.onClick({button:0,preventDefault(){prevented++;},...event});
 for(const e of [{metaKey:true},{ctrlKey:true},{shiftKey:true},{altKey:true},{button:1},{defaultPrevented:true}])click(link,e);
 assert.equal(prevented,0);
 assert.deepEqual(calls,[]);
 click(heading);click(link);
 assert.equal(prevented,2);
 assert.deepEqual(calls,[[{month:'2026-11',to:'2026-11-30'},undefined],[{month:'2026-12',to:'2026-12-28'},'B&2']]);
 const fallback=mount(report);
 fallback.render().toggle.onClick();
 assert.equal(fallback.render().controls.find(c=>c.href===link.href).onClick,undefined);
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
