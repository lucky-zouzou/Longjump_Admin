import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';
import * as X from 'xlsx';
import * as importer from '../lib/store-ads-import.mjs';

const {adsImportBook,readAdsImport,previewAdsImport}=importer;
const shops=[{id:'001',name:'同名店',site:'印尼',currency:'IDR'},{id:'002',name:'同名店',site:'马来西亚',currency:'MYR'}];
const scope={from:'2024-02-01',to:'2024-02-29',shops,rows:[]};
const item={shopId:'001',from:'2024-02-01',to:'2024-02-04',currency:'IDR',amount:'0',reference:'000012',evidence:'整店广告后台报表'};
const values=i=>Object.values({...item,...i});
const encode=content=>new TextEncoder().encode(content);
const csv=rows=>encode('\uFEFF店铺ID,开始日期,结束日期,币种,广告实际消耗,报表编号,凭证依据\n'+rows.map(r=>values(r).join(',')).join('\n'));
const workbook=rows=>{
 const book=adsImportBook(X,scope);
 X.utils.sheet_add_aoa(book.Sheets['广告消耗'],rows,{origin:'A2'});
 return book;
};
const read=book=>readAdsImport(X,'ad.xlsx',X.write(book,{type:'array',bookType:'xlsx'}));
const check=(entries,extra={},now)=>previewAdsImport(entries.map((v,i)=>({item:{...item,...v},line:i+2})),{...scope,...extra},now);

test('下载的 XLSX 与 CSV 按 ID 匹配同名店铺，保留前导零、原币精度、行号和明确零消耗',()=>{
 const book=workbook([values({}),[],values({shopId:'002',currency:'myr',amount:16.25,from:45323,to:45326})]);
 assert.deepEqual(book.SheetNames,['广告消耗','店铺清单']);
 assert.equal(book.Sheets['店铺清单'].A2.v,'001');
 assert.equal(book.Sheets['店铺清单'].F2.v,scope.to);
 book.Sheets['广告消耗'].E4.z='0';
 const entries=read(book),preview=previewAdsImport(entries,scope);
 assert.deepEqual(entries[0],{line:2,item});
 assert.deepEqual(entries[1],{line:4,item:{...item,shopId:'002',currency:'MYR',amount:'16.25'}});
 assert.deepEqual(preview.map(p=>[p.shop.site,p.errors]),[['印尼',[]],['马来西亚',[]]]);
 assert.deepEqual(readAdsImport(X,'ad.CSV',csv([{}])),[entries[0]]);
 assert.equal(check([{currency:'USD'}])[0].crossCurrency,true);
 assert.deepEqual(check([{currency:'USD'}])[0].errors,[]);
});

test('模板列重复、缺失、未命名额外数据、公式、错误单元格和超长数字编号都不能静默通过',()=>{
 const malformed=(changes,pattern)=>{
  const book=workbook([values({})]);Object.assign(book.Sheets['广告消耗'],changes);assert.throws(()=>read(book),pattern);
 };
 malformed({B1:{t:'s',v:'店铺ID'}},/重复/);
 malformed({G1:{t:'s',v:''}},/缺少模板列/);
 malformed({'!ref':'A1:H2',H2:{t:'s',v:'extra'}},/H2/);
 malformed({E2:{t:'n',f:'1+1',v:2}},/实际值/);
 assert.throws(()=>readAdsImport(X,'a.csv',csv([{reference:'=1+1'}])),/实际值/);
 malformed({E2:{t:'e',v:7}},/实际值/);
 malformed({F2:{t:'n',v:1234567890123456}},/文本/);
 const extra=workbook([values({})]);
 X.utils.book_append_sheet(extra,X.utils.aoa_to_sheet([['未选择的数据']]),'第二份数据');
 assert.throws(()=>read(extra),/一张/);
 assert.throws(()=>read(adsImportBook(X,scope)),/至少一行/);
 const rows=Array(50).fill({});
 assert.equal(readAdsImport(X,'a.csv',csv(rows)).length,50);
 assert.throws(()=>readAdsImport(X,'a.csv',csv([...rows,{}])),/50/);
 assert.throws(()=>readAdsImport(X,'a.csv',{byteLength:11*1024*1024}),/10 MB/);
});

test('未知店铺、空白与异常金额、越界日期、错误币种、空凭证均逐行标明，按北京时间校验完整日',()=>{
 const bad={shopId:'同名店',from:'2024-02-30',currency:'EUR',amount:'',reference:'',evidence:''};
 const errors=check([bad])[0].errors.join(' ');
 for(const label of ['店铺ID','日期','币种','金额','报表编号','凭证依据'])assert.ok(errors.includes(label));
 for(const amount of ['-1','NaN','0.123','1000000000.01','1e3','1,000'])assert.match(check([{amount}])[0].errors.join(),/金额/);
 assert.deepEqual(check([{amount:'1000000000.00'}])[0].errors,[]);
 for(const change of [{from:'2024-01-31'},{from:'2024-02-05'},{to:'2024-03-01'}])assert.match(check([change])[0].errors.join(),/日期/);
 assert.match(check([{reference:'A'.repeat(241),evidence:'B'.repeat(1001)}])[0].errors.join(),/240.*1000/);
 assert.match(check([{}],{},Date.parse('2024-02-29T15:59:59Z'))[0].errors.join(),/完整/);
 assert.deepEqual(check([{}],{},Date.parse('2024-02-29T16:00:00Z'))[0].errors,[]);
});

test('同店重叠与重复报表同时提示，跨店、作废、其他费用与相邻期间不误拦',()=>{
 const next={from:'2024-02-05',to:'2024-02-09'};
 const existing={category:'ads',shop_id:'001',from_date:item.from,to_date:item.to,status:'pending',source_reference:item.reference};
 const both=check([{},{}]);
 assert.match(both[0].errors.join(),/第 3 行.*重复.*重叠/);
 assert.match(both[1].errors.join(),/第 2 行/);
 assert.match(check([{},next])[1].errors.join(),/编号重复/);
 assert.deepEqual(check([{},{...next,reference:'new'}])[1].errors,[]);
 const rows=[existing];
 assert.match(check([next],{rows})[0].errors.join(),/已登记此报表/);
 assert.match(check([{...next,from:item.to,reference:'new'}],{rows})[0].errors.join(),/已登记期间重叠/);
 for(const change of [{shop_id:'002'},{status:'void'},{category:'warehouse'}])assert.deepEqual(check([{}],{rows:[{...existing,...change}]})[0].errors,[]);
});

function mount(){
 const output=ts.transpileModule(readFileSync(new URL('../app/store-ads-import.tsx',import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
 }).outputText;
 let pointer,controls;
 const exports={},state=[],calls=[];
 const react={...React,useState(initial){
  const i=pointer++;if(!(i in state))state[i]=initial;
  return [state[i],v=>{state[i]=v;}];
 },useRef(initial){const i=pointer++;return state[i]??={current:initial};}};
 const capture=fn=>(tag,p,...args)=>{
  if(tag==='input'||tag==='button')controls.push(p);
  return fn(tag,p,...args);
 };
 const modules={react,'react/jsx-runtime':{...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)},
  '../lib/store-ads-import.mjs':importer,'./store-ads-import.css':{},xlsx:X};
 new Function('require','exports',output)(key=>modules[key],exports);
 const render=(extra={})=>{
  controls=[];pointer=0;
  const html=renderToStaticMarkup(React.createElement(exports.default,{...scope,busy:false,onCancel:()=>{},onSubmit:async items=>calls.push(items),...extra}));
  return {html,submit:controls.find(c=>c.className==='btn primary'),confirm:controls.find(c=>c.type==='checkbox'),file:controls.find(c=>c.type==='file')};
 };
 async function choose(rows){
  const file={name:'test.csv',arrayBuffer:async()=>csv(rows)};
  render().file.onChange({currentTarget:{files:[file]}});
  await new Promise(resolve=>setImmediate(resolve));
 }
 return {calls,render,choose};
}

test('预览失败或待确认期间不提交，确认只对当前文件和当前期间生效，忙碌与重复点击不重复提交',async()=>{
 const {calls,render,choose}=mount();
 await choose([{},{shopId:'002',amount:''}]);
 assert.match(render().html,/1 行需修正/);
 assert.ok(render().confirm.disabled&&render().submit.disabled);
 await render().submit.onClick();assert.equal(calls.length,0);
 await choose([{currency:'USD'}]);
 assert.match(render().html,/与店铺币种 IDR 不同/);
 assert.ok(render().submit.disabled);
 render().confirm.onChange({currentTarget:{checked:true}});
 assert.equal(render().submit.disabled,false);
 assert.ok(render({to:'2024-02-28'}).submit.disabled);
 assert.ok(render({busy:true}).submit.disabled);
 await choose([{}]);
 assert.ok(render().submit.disabled);
 render().confirm.onChange({currentTarget:{checked:true}});
 const button=render().submit;
 await Promise.all([button.onClick(),button.onClick()]);
 assert.deepEqual(calls,[[item]]);
 assert.ok(render().submit.disabled);
});
