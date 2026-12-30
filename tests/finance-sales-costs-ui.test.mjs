import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const require=createRequire(import.meta.url),jsx=require('react/jsx-runtime');
function compile(name){
 const code=ts.transpileModule(readFileSync(new URL('../app/'+name+'.tsx',import.meta.url),'utf8'),{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX
 }}).outputText;
 return modules=>{
  const exports={};
  new Function('require','exports',code)(key=>modules[key]??(key.startsWith('.')?{default:()=>null}:require(key)),exports);
  return exports;
 };
}
const costsModule=compile('finance-sales-costs'),dashboardModule=compile('finance-sales-dashboard');
const row={date:'2026-11-28',to:'2026-11-28',site:'印尼',channel:'Shopee',shop:'店铺甲',sku:'BAG-A',qty:3,
 source:'千易发货',reference:'货单 217',basis:'reference',currency:'IDR',amountMinor:10000000,rate:.0004,cnyMinor:4000,rateMonth:'2026-11',issue:''};
const fee={knownCnyMinor:4000,confirmedCnyMinor:null,referenceCnyMinor:4000,available:true,complete:true,missingAmountCount:0,missingRateCount:0,
 syncedAt:'2026-11-30T18:03:00Z',rows:[row]};
const costs={
 product:fee,
 platform:{...fee,complete:false,knownCnyMinor:5800,confirmedCnyMinor:1800,missingRateCount:1,rows:[
  {...row,reference:'平台服务费',issue:'仅已返回的交易服务费，以财务结算单为准'}, {...row,sku:'',reference:'月结单',basis:'confirmed',currency:'CNY',amountMinor:1800,rate:1,cnyMinor:1800},
  {...row,reference:'缺汇率单',rate:null,cnyMinor:null}]},
 warehouse:{...fee,complete:false,knownCnyMinor:null,referenceCnyMinor:null,missingAmountCount:1,syncedAt:null,
  rows:[{...row,basis:'missing',source:'账单',reference:'待复核单',amountMinor:null,cnyMinor:null,issue:'尚待独立复核'}]},
 ads:{...fee,knownCnyMinor:0,confirmedCnyMinor:0,referenceCnyMinor:null,rows:[{...row,basis:'confirmed',source:'广告账单',reference:'核实零消耗',amountMinor:0,cnyMinor:0}]}
};
const p1={month:'2026-11',from:'2026-11-27',to:'2026-11-30',closed:true};
const p2={month:'2026-12',from:'2026-12-01',to:'2026-12-06',closed:false};
const props={costs,periods:[p1,p2],closed:false,partiallyClosed:true,generatedAt:'2026-12-05T16:04:00Z'};
function view(extra={}){
 let pointer,controls,statement;
 const states=[];
 const react={...React,useState(initial){
  const i=pointer++;if(!(i in states))states[i]=initial;
  return [states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v;}];
 }};
 const capture=fn=>(tag,p,...args)=>{
  if(['input','button','select'].includes(tag))controls.push(p);
  return fn(tag,p,...args);
 };
 const mod=costsModule({react,'react/jsx-runtime':{...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)},
  './workspace-hooks':{useDirtyGuard:()=>()=>true},'./store-cost-statements':{default:p=>{statement=p;return null;}}});
 return ()=>{
  controls=[];pointer=0;statement=undefined;
  const html=renderToStaticMarkup(React.createElement(mod.default,{...props,...extra}));
  return {html,statement,buttons:controls.filter(c=>c.className==='fsc-item'),
   field:name=>controls.find(c=>c['aria-label']===name),button:name=>controls.find(c=>c.children===name),
   entry:controls.find(c=>c.children==='＋登记仓储费')};
 };
}
test('费用卡区分财务已核、千易参考、部分金额和已核零值，缺值不当作零或利润',()=>{
 const render=view(),{html,buttons}=render();
 assert.equal(buttons.length,4);
 for(const label of ['商品成本','平台费用','仓储费用','广告消耗','财务已核','千易参考','部分已知','缺金额 1 条','缺汇率 1 条','同步于 2026-12-01 02:03'])assert.ok(html.includes(label),label);
 assert.match(html,/平台费用.*¥58\.00.*财务已核.*¥18\.00.*千易参考.*¥40\.00/);
 assert.match(html,/仓储费用.*待核实.*广告消耗.*¥0\.00/);
 assert.doesNotMatch(html,/货单 217|利润率/);
 buttons[1].onClick();
 const panel=render();
 assert.match(panel.html,/已核结算单含履约费/);
 assert.match(panel.html,/仅已返回的交易服务费/);
 panel.field('核对状态').onChange({target:{value:'issues'}});
 const filtered=render().html;
 assert.match(filtered,/缺汇率单.*缺财务汇率/);
 assert.doesNotMatch(filtered,/平台服务费|月结单/);
});
test('费用明细按需加载，翻页、搜索与状态筛选保持汇总金额',()=>{
 const rows=Array.from({length:41},(_,i)=>({...row,sku:'Bag-'+(i+100)}));
 const render=view({costs:{product:{...fee,rows}}});
 render().buttons[0].onClick();
 const first=render();
 assert.equal((first.html.match(/<tr>/g)||[]).length,21);
 assert.doesNotMatch(first.html,/Bag-120/);
 first.button('下一页').onClick();
 const second=render();
 assert.match(second.html,/Bag-120/);assert.doesNotMatch(second.html,/Bag-100/);
 second.field('搜索费用来源').onChange({target:{value:'bag-140'}});
 const found=render().html;
 assert.match(found,/¥40\.00.*1 条记录.*Bag-140/);
 assert.doesNotMatch(found,/Bag-120|下一页/);
});
test('旧快照不回填，不开放关账期，部分关账仍保留可查金额',()=>{
 const render=view({costs:undefined,closed:true,partiallyClosed:false});
 const empty=render();
 assert.match(empty.html,/旧快照缺失/);
 assert.doesNotMatch(empty.html,/¥0\.00|登记、复核/);
 empty.buttons[0].onClick();assert.match(render().html,/旧快照未保存/);
 assert.match(view({costs:{product:{...fee,available:false}}})().html,/¥40\.00.*部分已知，旧快照缺失/);
 assert.match(view({periods:[{...p2,from:p2.to}]})().html,/没有可登记的完整日/);
});
test('补录按月延迟挂载，不传当天或已关账月份，保存复核后刷新',()=>{
 let count=0;
 const render=view({onChanged:()=>count++}),first=render();
 assert.equal(first.statement,undefined);
 assert.doesNotMatch(first.html,/2026-11-27/);
 first.entry.onClick();
 const active=render();
 assert.equal(active.statement.category,'warehouse');
 assert.equal(active.statement.mode,'create');
 assert.equal(active.statement.from,'2026-12-01');
 assert.equal(active.statement.to,'2026-12-05');
 assert.match(active.html,/请勿重复登记为仓储费用/);
 active.statement.onChanged();assert.equal(count,1);
});
test('看板保留四张原指标和所有原有导出，分项导出财务已核、千易参考、空值、零值及依据',async()=>{
 let loaded=false,settled=false,book,filename,doExport;
 const empty={knownCnyMinor:0,missingAmountCount:0,missingRateCount:0,rows:[]};
 const profit={from:p1.from,to:'2026-12-05',complete:false,issues:['待核经营账单'],revenueCnyMinor:null,costCnyMinor:null,profitCnyMinor:null,profitRate:null,rankedCount:0,rows:[]};
 const data={...props,profit,requestKey:'month=2026-12',from:p1.from,cutoff:p2.to,sales:empty,cash:empty,receivables:empty,samples:{...empty,pending:[]},
  missingDates:[],creators:[],channels:[],availability:{},ratesByMonth:{},notes:[]};
 const react={...React,useState(v){
  if(!loaded&&v===null){loaded=true;v=data;}
  if(!settled&&v===''){settled=true;v=data.requestKey+':0';}
  return React.useState(v);
 }};
 const capture=fn=>(tag,p,...args)=>{
  if(tag==='button'&&p.children==='导出财务明细'){assert.equal(p.disabled,false);doExport=p.onClick;}
  return fn(tag,p,...args);
 };
 const X=require('xlsx');
 const dashboard=dashboardModule({react,'react/jsx-runtime':{...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)},
  './finance-sales-costs':costsModule({}), './finance-sales-profit':compile('finance-sales-profit')({}), './mobile-sheet':{MobileFilters:({children})=>children},
  './dashboard-visuals':{TrendPlot:()=>null,CompositionDonut:()=>null},'./interaction-feedback':{PendingStatus:()=>null},
  '../lib/dashboard-visual-model.mjs':{financeOnlineDays:()=>[]},xlsx:{...X,writeFile:(b,n)=>{book=b;filename=n;}}});
 const html=renderToStaticMarkup(React.createElement(dashboard.default,{initialMonth:'2026-12'}));
 assert.match(html,/所选期间销售.*所选期间净回款.*期末待收款.*所选期间寄样费用.*线上店铺费用.*线上店铺经营利润/);
 doExport();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(filename,'公司销售看板_2026-11-27_2026-12-06.xlsx');
 const saved=X.read(X.write(book,{type:'buffer',bookType:'xlsx'}),{type:'buffer'});
 assert.deepEqual(saved.SheetNames,['汇总与口径','销售明细','净回款明细','期末待收款','寄样费用','BD归因参考不计合计','缺报与汇率','店铺费用汇总','店铺费用来源','店铺经营利润','店铺盈利排名']);
 assert.equal(saved.Sheets['店铺经营利润'].B2.v,'2026-12-05');
 const summary=saved.Sheets['店铺费用汇总'],sources=saved.Sheets['店铺费用来源'];
 assert.equal(summary.B4.v,58);assert.equal(summary.C4.v,18);assert.equal(summary.D4.v,40);
 assert.equal(summary.B5.v,'');assert.equal(summary.B6.v,0);
 assert.equal(sources.G2.v,'BAG-A');assert.equal(sources.J2.v,'货单 217');
 assert.equal(sources.K2.v,'千易参考');assert.equal(sources.P2.v,40);
 assert.equal(sources.Q3.v,'');assert.match(sources.R3.v,/仅已返回的交易服务费/);
 assert.equal(sources.Q5.v,'缺财务汇率');assert.equal(sources.Q6.v,'尚待独立复核');
});

test('卡片直接登记、批量导入及集中复核，已关账账期不开放操作',()=>{
 for(const [name,mode,category] of [['＋登记广告费','create','ads'],['批量导入','import','ads'],['集中待复核','review'],['费用台账','view']]){
  const render=view();
  render().button(name).onClick();
  const {statement}=render();
  assert.equal(statement.mode,mode);
  assert.equal(statement.category,category);
  assert.equal(statement.to,'2026-12-05');
  assert.equal(view({closed:true})().button(name),undefined);
 }
});

test('从缺项进入时按千易 ID 和实际缺口带入账期，已有费用只查原单，今天和已关账的缺口不可补',()=>{
 const rows=[['A','create','02','06'],['B','review','01','02'],['C','view','03','03'],['D','create','06','06']].map(([shopId,entry,a,b])=>({
  ...row,basis:'missing',shop:'同名店铺',shopId,entry,date:'2026-12-'+a,to:'2026-12-'+b,issue:'待处理'
 }));
 rows.push({...rows[0],date:p1.from,to:p1.to,shopId:'E'});
 let actions;
 const render=view({costs:{warehouse:{...fee,rows}},children:a=>{actions=a;return null;}});
 render().buttons[2].onClick();
 const list=render();
 assert.deepEqual(actions.gaps.map(g=>g.shopId),['A','B','C']);
 assert.equal((list.html.match(/立即补录/g)||[]).length,1);
 for(const [name,mode,id] of [['立即补录','create','A'],['查看待复核','review','B'],['查看费用单','view','C']]){
  list.button(name).onClick();
  const {statement}=render();
  assert.equal(statement.mode,mode);
  assert.equal(statement.shopId,id);
  assert.equal(statement.category,'warehouse');
  if(id==='A')assert.deepEqual([statement.from,statement.to],['2026-12-02','2026-12-05']);
 }
 actions.open(actions.gaps[0]);
 assert.equal(render().statement.shopId,'A');
});
