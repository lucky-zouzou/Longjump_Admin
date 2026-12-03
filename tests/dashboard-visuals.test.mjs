import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {completionProgress,compositionSegments,comparisonScale,financeOnlineDays} from '../lib/dashboard-visual-model.mjs';

test('目标未分配、零目标和缺金额不伪造 0% 完成率，超额完成保留真实百分比',()=>{
 for(const [actual,target] of [[null,100],[0,null],[30,0],[30,-1]])assert.equal(completionProgress(actual,target).percent,null);
 assert.deepEqual(completionProgress(0,100),{ratio:0,percent:0,arc:0});
 assert.deepEqual(completionProgress(150,100),{ratio:1.5,percent:150,arc:100});
 assert.deepEqual(completionProgress(-20,100),{ratio:-.2,percent:-20,arc:0});
});
test('构成不把缺失金额当 0；净额为负时改为带零轴比较',()=>{
 const data=compositionSegments([{key:'a',value:300},{key:'b',value:100},{key:'c',value:null}]);
 assert.equal(data.total,400);assert.equal(data.segments.length,2);assert.equal(data.segments[0].share,.75);assert.equal(data.segments[1].start,.75);
 assert.equal(compositionSegments([{key:'a',value:-10}]),null);
 const scale=comparisonScale([-100,200,null]);assert.equal(scale.min,-100);assert.equal(scale.max,200);assert.ok(Math.abs(scale.zero-100/3)<1e-10);
 assert.equal(compositionSegments([{key:'zero',value:0}]).total,0);
});
test('财务日趋势仅取有日期的线上台账，逐日缺失断开，保留明确零及负调整',()=>{
 const rows=[{business:'online',date:'2026-12-01',cnyMinor:10000},{business:'online',date:'2026-12-01',cnyMinor:2500},{business:'online',date:'2026-12-03',cnyMinor:0},{business:'online',date:'2026-12-04',cnyMinor:-1000},{business:'domestic',date:'2026-12',cnyMinor:50000},{business:'offline',date:'2026-12-01',cnyMinor:1000}];
 assert.deepEqual(financeOnlineDays(rows,'2026-12-01','2026-12-04'),[{date:'2026-12-01',value:125,partial:false},{date:'2026-12-02',value:null,partial:false},{date:'2026-12-03',value:0,partial:false},{date:'2026-12-04',value:-10,partial:false}]);
});
test('部分金额、缺汇率、缺报在日趋势中保留不完整标记',()=>{
 const rows=[{business:'online',date:'2026-12-01',cnyMinor:2000,missingAmountCount:1},{business:'online',date:'2026-12-01',cnyMinor:null},{business:'online',date:'2026-12-02',cnyMinor:null}];
 const days=financeOnlineDays(rows,'2026-12-01','2026-12-03',[{date:'2026-12-03'}]);
 assert.deepEqual(days,[{date:'2026-12-01',value:20,partial:true},{date:'2026-12-02',value:null,partial:true},{date:'2026-12-03',value:null,partial:true}]);
 assert.deepEqual(financeOnlineDays(rows,'2026-12-05','2026-12-01'),[]);
});
function compile(file){const url=new URL(file,import.meta.url),require=createRequire(url),m={exports:{}};
 const js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 new Function('require','module','exports',js)(n=>n.endsWith('.css')?{}:n==='./interaction-feedback'?compile('../app/interaction-feedback.tsx'):require(n),m,m.exports);return m.exports;}
const {ProgressRing,ComparisonBars,CompositionDonut,TrendPlot}=compile('../app/dashboard-visuals.tsx');
const render=(c,props)=>renderToStaticMarkup(React.createElement(c,props));
test('完成环图可访问名称与屏幕百分比一致；零目标显示未设目标',()=>{
 const html=render(ProgressRing,{actual:150,target:100,label:'任务完成'});assert.match(html,/任务完成：150%/);assert.match(html,/stroke-dasharray="100 100"/);
 const empty=render(ProgressRing,{actual:0,target:0,label:'任务完成'});assert.match(empty,/未设目标/);assert.doesNotMatch(empty,/>0%/);
});
test('比较条保留负数与缺失，提供来源钻取按钮而不隐藏精确值',()=>{
 const html=render(ComparisonBars,{items:[{key:'a',label:'国内',value:-20,onSelect:()=>{}},{key:'b',label:'印尼',value:null}],unit:'CNY'});
 assert.match(html,/-20 CNY/);assert.match(html,/待核实/);assert.match(html,/<button/);assert.match(html,/dv-zero/);
 const mixed=render(CompositionDonut,{items:[{key:'a',label:'退货',value:-20}],label:'销售构成'});assert.match(mixed,/按净额比较/);assert.doesNotMatch(mixed,/dv-donut/);
});
test('趋势图缺失日期不连线，部分数据可由文字辨认且支持键盘聚焦',()=>{
 const html=render(TrendPlot,{label:'销售',days:[{date:'2026-12-01',value:20},{date:'2026-12-02',value:null},{date:'2026-12-03',value:25,partial:true}]});
 assert.match(html,/tabindex="0"/);assert.match(html,/左右方向键/);assert.match(html,/仅已知部分/);assert.match(html,/缺失日期断开/);
 assert.equal((html.match(/stroke-width="2.5"/g)||[]).length,2);
});
test('缺失来源不改变其他来源的图例颜色',()=>{
 const html=render(CompositionDonut,{label:'销售构成',items:[{key:'online',label:'线上',value:null},{key:'offline',label:'线下',value:100}]});
 assert.match(html,/stroke="#38836f"[^>]*class="dv-donut-value"/);
 assert.match(html,/background:#38836f/);
 assert.doesNotMatch(html,/stroke="#397eaa"[^>]*class="dv-donut-value"/);
});
test('线下印尼语图表切换金额格式与说明，订单台账不冒充日报缺报',()=>{
 const html=render(TrendPlot,{label:'Penjualan',language:'id',ledger:true,unit:'IDR',days:[{date:'2026-12-01',value:10000},{date:'2026-12-02',value:0}]});
 assert.match(html,/Penjualan bersih tercatat/);assert.match(html,/10\.000 IDR/);
 assert.doesNotMatch(html,/已登记|缺失日期|Data sebagian/);
 const empty=render(ComparisonBars,{items:[],language:'id'});assert.match(empty,/Belum ada data/);
});
