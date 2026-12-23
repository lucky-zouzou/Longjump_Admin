import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import React from 'react';
import * as runtime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import {translateWholesale,wholesaleMoney,wholesaleStamp,wholesaleNumber} from '../lib/wholesale-i18n.mjs';

const url=new URL('../app/wholesale-catalog.tsx',import.meta.url);
const require=createRequire(url);
const script=ts.transpileModule(readFileSync(url,'utf8')+'\nexport {PriceEditor};',{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
}).outputText;
const compile=new Function('require','exports',script);
const sku=color=>'CQS-51-'+color+'-M';
function row(color,cost={},price={},active=true){
 return {sku:sku(color),name:'Bag',active,scopeVersion:3,variantColor:color,variantKey:'["CQS-51","M"]',
  price:{version:2,status:'published',longTerm:true,validUntil:null,standardPrice:100000,minimumPrice:96000,...price},
  variantCost:{token:'cost-'+color,totalMinor:8000000,basis:'landed',unitCny:32,needsReview:false,...cost}};
}
function fixtures(){
 const unpriced={status:'unpriced',version:0,longTerm:false,standardPrice:null,minimumPrice:null};
 return [
  row('BLACK',{},{version:7,standardPrice:130000,minimumPrice:121000}),
  row('BLUE',{unitCny:36,totalMinor:9000000}),
  row('GREEN',{totalMinor:null,basis:null,unitCny:null},unpriced),
  row('GREY',{},{longTerm:false,validUntil:'2000-01-01'}),
  row('BROWN',{},{},false),
  row('BEIGE',{needsReview:true}),
  row('COFFEE',{unitCny:35,totalMinor:null},unpriced),
  row('PINK',{},{status:'withdrawn'}),
 ];
}

// Retain useState between renders, including simulated live catalog refreshes.
// Use the real editor, conversion and comparison code and record its requests.
function mount(language='zh',variants=fixtures()){
 const state=[],nodes=[],calls=[],ui={};
 let cursor=0;
 const capture=jsx=>(tag,props,...rest)=>{
  nodes.push({tag,...props});
  return jsx(tag,props,...rest);
 };
 const t=(key,values)=>translateWholesale(language,key,values);
 const imports={
  './sku-label':{default:({sku})=>sku},'./wholesale-quote':{},'./wholesale-fx-bulk':{},
  './workspace-hooks':{useDirtyGuard:()=>()=>true},
  './wholesale-language':{useWholesaleLanguage:()=>({language,t,fmt:n=>wholesaleNumber(language,n),
   money:n=>wholesaleMoney(language,n),stamp:d=>wholesaleStamp(language,d)})},
  'react/jsx-runtime':{...runtime,jsx:capture(runtime.jsx),jsxs:capture(runtime.jsxs)},
  react:{...React,useState(initial){
   const i=cursor++;
   if(!(i in state))state[i]=typeof initial==='function'?initial():initial;
   return [state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v;}];
  }}
 };
 compile(name=>imports[name]??require(name),ui);
 const anchor=row('RED');
 const fx={day:'2026-12-20',rate:'2500',effectiveAt:'2026-12-20T08:00:00Z'};
 const props={product:{...anchor,variants,fx},products:structuredClone([anchor,...variants]),busy:false,
  history:[{id:'p1',sku:anchor.sku,version:2,status:'published',purchase_minor:8000000,freight_minor:0,tax_minor:0,inbound_minor:0,
   standard_markup_bp:2500,minimum_markup_bp:2000,rounding:100,standard_price:100000,minimum_price:96000,cost_reference:'INV-123',
   reason:'Initial',actor_name:'Finance',created_at:'2026-12-20T08:00:00Z'}],
  mutate:async(...args)=>{calls.push(args);return true;},close(){}};
 function render(){
  cursor=0;
  nodes.length=0;
  const html=renderToStaticMarkup(React.createElement(ui.PriceEditor,props));
  if(language==='id')assert.doesNotMatch(html,/[\u3400-\u9fff]/);
  return html;
 }
 const field=label=>nodes.find(n=>n.label===label)?.children.props;
 const button=label=>nodes.find(n=>n.tag==='button'&&React.Children.toArray(n.children)[0]===t(label));
 const box=color=>nodes.find(n=>n.tag==='input'&&n['aria-label']===sku(color));
 const confirm=(extra=false)=>nodes.findLast(n=>n.tag==='label'&&n.className===(extra?'wh-check wh-variant-confirm':'wh-check'))?.children[0].props;
 const publish=()=>nodes.find(n=>n.tag==='button'&&n.className==='btn primary');
 const change=(control,value)=>{
  assert.ok(control);
  assert.ok(!control.disabled,control.name);
  control.onChange({target:control.type==='checkbox'?{checked:value}:{value}});
  return render();
 };
 const edit=(label,value)=>change(field(label),value);
 const click=label=>{
  assert.ok(!button(label).disabled,label);
  button(label).onClick();
  return render();
 };
 const submit=()=>nodes.find(n=>n.tag==='form').onSubmit({preventDefault(){}});
 const selected=()=>variants.filter(v=>nodes.some(n=>n.tag==='input'&&n['aria-label']===v.sku&&n.checked)).map(v=>v.variantColor);
 render();
 edit('核价 / 调整依据','Verified');
 return {nodes,calls,props,render,edit,button,click,box,confirm,change,publish,submit,selected};
}

test('一键只勾选有效、在售且同成本的其他颜色，固定价预览与提交版本一致',async()=>{
 const {render,edit,click,button,selected,confirm,change,publish,submit,calls}=mount();
 const html=render();
 assert.match(html,/人民币参考成本相同 · 报价有效 · 1/);
 assert.match(html,/人民币参考成本不同/);
 assert.match(html,/到仓成本比本款高 IDR 10,000.00/);
 assert.match(html,/成本资料有变，待复核/);
 assert.match(html,/报价已过期/);
 assert.match(html,/目录外/);
 assert.deepEqual(selected(),[]);
 click('一键勾选同成本');
 assert.deepEqual(selected(),['BLACK']);
 assert.ok(button('同成本颜色已选完').disabled);
 assert.ok(button('停用报价并移出目录').disabled);
 assert.equal(confirm(true),undefined);
 change(confirm(),true);
 assert.equal(publish().disabled,false);
 click('清空勾选');
 assert.deepEqual(selected(),[]);
 assert.ok(publish().disabled);
 click('一键勾选同成本');
 edit('核定标准报价 IDR','115000');
 const preview=edit('核定最低报价 IDR','105000');
 assert.match(preview,/同步至 1 个其他颜色 · 固定印尼盾.*标准价 IDR 115,000 · 最低价 IDR 105,000 · 长期有效/);
 change(confirm(),true);
 assert.equal(publish().disabled,false);
 await submit();
 assert.equal(calls.length,1);
 const [[action,p]]=calls;
 assert.equal(action,'pricePublish');
 assert.equal(p.sku,sku('RED'));
 assert.equal(p.priceVersion,2);
 assert.equal(p.scopeVersion,3);
 assert.equal(p.costToken,'cost-RED');
 assert.equal(p.priceCurrency,'IDR');
 assert.equal(p.standardPrice,'115000');
 assert.equal(p.minimumPrice,'105000');
 assert.ok(p.costConfirmed);
 assert.equal(p.variantsConfirmed,false);
 assert.ok(!('fxRate' in p));
 assert.deepEqual(p.variants,[{sku:sku('BLACK'),priceVersion:7,scopeVersion:3,costToken:'cost-BLACK',costStatus:'same'}]);
});

test('一键勾选同人民币成本的两个颜色，显示到仓差额，确认后同步两档人民币价格',async()=>{
 const variants=['BL','GR'].map(color=>row(color,{unitCny:28.1,totalMinor:7619710}));
 const {props,render,edit,button,click,box,change,confirm,selected,publish,submit,calls}=mount('zh',variants);
 props.product.variantCost.unitCny=28.1;
 props.product.fx.rate='2750';
 edit('报价方式','CNY');
 edit('人民币标准价','35.02');
 edit('人民币最低价','33.60');
 const before=edit('采购成本 / 件','77624');
 assert.match(before,/一键勾选同成本 · 2/);
 assert.equal(before.split('到仓成本比本款低 IDR 1,426.90').length-1,2);
 const picked=click('一键勾选同成本');
 assert.deepEqual(selected(),['BL','GR']);
 assert.match(picked,/已全部勾选/);
 assert.doesNotMatch(picked,/一键勾选同成本 · 0|勾选条件已变化/);
 assert.match(picked,/标准价 IDR 96,300 · 最低价 IDR 92,400/);
 assert.match(picked,/发布并加入批发目录 · 3 SKU/);
 change(confirm(),true);
 assert.ok(publish().disabled);
 await submit();
 assert.equal(calls.length,0);
 change(confirm(true),true);
 assert.equal(publish().disabled,false);
 await submit();
 const [[action,p]]=calls;
 assert.equal(action,'pricePublish');
 assert.ok(p.variantsConfirmed&&p.costConfirmed);
 assert.deepEqual(p.variants.map(v=>[v.sku,v.costStatus]),[[sku('BL'),'different'],[sku('GR'),'different']]);
 change(box('BL'),false);
 assert.match(render(),/一键勾选同成本 · 1/);
 assert.ok(!confirm().checked&&!confirm(true).checked&&publish().disabled);
 change(box('BL'),true);
 assert.ok(button('已全部勾选').disabled);
 click('清空勾选');
 assert.match(render(),/一键勾选同成本 · 2/);
});

test('到仓价相同也不能一键勾选人民币成本不同、缺少参考或口径不同的颜色',async()=>{
 const {render,button,box,change,confirm,publish,submit,calls}=mount('zh',[
  row('BLUE',{unitCny:32.0001}),row('PINK',{unitCny:null}),row('GREEN',{basis:'purchase_freight'}),row('BLACK',{basis:'unconfirmed'})
 ]);
 assert.ok(button('请逐项勾选').disabled);
 assert.match(render(),/人民币参考成本不同.*人民币参考成本不全.*人民币成本口径不同.*人民币成本口径待核实/);
 change(box('BLUE'),true);
 change(confirm(),true);
 assert.ok(publish().disabled);
 change(confirm(true),true);
 await submit();
 assert.equal(calls[0][1].variants[0].costStatus,'different');
 assert.equal(calls[0][1].variantsConfirmed,true);
});

test('一键勾选混合到仓成本时只对差异色追加确认，缺少到仓成本或资料待复核需手选',()=>{
 const {render,edit,click,selected,button,confirm,publish,change}=mount('id',[
  row('BLUE'),row('PINK',{totalMinor:8000001}),row('GREEN',{totalMinor:null}),row('BLACK',{needsReview:true,totalMinor:8500000})
 ]);
 assert.match(render(),/lebih tinggi IDR 0,01/);
 click('一键勾选同成本');
 assert.deepEqual(selected(),['BLUE','PINK']);
 assert.match(render(),/wh-variant-confirm.*CQS-51-PINK-M/);
 assert.doesNotMatch(render(),/wh-variant-confirm.*CQS-51-BLUE-M/);
 change(confirm(),true);
 change(confirm(true),true);
 assert.equal(publish().disabled,false);
 edit('海运费用 / 件','');
 assert.deepEqual(selected(),[]);
 assert.ok(button('请逐项勾选').disabled&&publish().disabled);
});

test('手选差异色占用批量名额，达到 99 色上限时仍有未选颜色',()=>{
 const variants=[row('SPECIAL',{unitCny:33}),...Array.from({length:99},(_,i)=>row('TONE'+i))];
 const {change,box,click,button,selected}=mount('zh',variants);
 assert.match(change(box('SPECIAL'),true),/一键勾选同成本 · 98/);
 const full=click('一键勾选同成本');
 assert.equal(selected().length,99);
 assert.ok(button('已达勾选上限').disabled&&box('TONE98').disabled);
 assert.doesNotMatch(full,/已全部勾选|一键勾选同成本 · 0/);
 assert.match(change(box('SPECIAL'),false),/一键勾选同成本 · 1/);
});

test('人工选中差异、未知、过期或目录外颜色须额外确认，修改成本会撤销自动勾选及确认',async()=>{
 const {change,box,click,edit,selected,confirm,publish,submit,calls}=mount();
 change(box('BLUE'),true);
 click('一键勾选同成本');
 assert.deepEqual(selected(),['BLACK','BLUE']);
 change(confirm(),true);
 assert.ok(publish().disabled);
 await submit();
 assert.equal(calls.length,0);
 change(confirm(true),true);
 assert.equal(publish().disabled,false);
 edit('海运费用 / 件','1000');
 assert.deepEqual(selected(),['BLUE']);
 assert.ok(!confirm().checked&&!confirm(true).checked);
 edit('海运费用 / 件','0');
 const warning=change(box('GREEN'),true);
 assert.match(warning,/以下颜色将使用本次成本和凭据 · CQS-51-GREEN-M/);
 for(const color of ['BROWN','GREY','PINK','BEIGE'])change(box(color),true);
 change(confirm(true),true);
 change(confirm(),true);
 assert.equal(publish().disabled,false);
 await submit();
 const [[,p]]=calls;
 assert.ok(p.variantsConfirmed&&p.costConfirmed);
 assert.deepEqual(p.variants.map(v=>[v.sku,v.costStatus]),[
  [sku('BLUE'),'different'],[sku('GREEN'),'unknown'],[sku('GREY'),'same'],
  [sku('BROWN'),'same'],[sku('BEIGE'),'unknown'],[sku('PINK'),'same']
 ]);
 assert.ok(p.variants.every(v=>!('ownCost' in v)));
});

test('当前版本被替换或颜色被移除后禁止整批提交，未选颜色变更不影响本次报价',async()=>{
 const {props,render,click,box,change,confirm,publish,submit,calls}=mount();
 click('一键勾选同成本');
 change(confirm(),true);
 const initial=structuredClone(props.products);
 props.products[2].price.version++;
 render();
 assert.equal(publish().disabled,false);
 assert.ok(box('BLUE').disabled);
 for(const invalidate of [
  rows=>rows[1].price.version++,rows=>rows[1].scopeVersion++,rows=>rows[1].variantCost.token='new',
  rows=>rows.splice(1,1),rows=>rows[0].variantCost.token='new',rows=>rows[0].price.version++
 ]){
  props.products=structuredClone(initial);
  invalidate(props.products);
  assert.match(render(),/报价、目录或成本已变化/);
  assert.ok(!confirm().checked&&publish().disabled);
  await submit();
  assert.equal(calls.length,0);
 }
});

test('人民币参考成本不一致的新颜色必须填写独立成本及凭据，未知成本可主动选择单列',async()=>{
 const {nodes,change,box,confirm,publish,submit,calls}=mount('id');
 const editOwn=(color,key,value)=>change(nodes.find(n=>n.tag==='input'&&n.name===sku(color)+'.'+key),value);
 const cost={purchaseCost:'87000',freightCost:'500',taxCost:'0',inboundCost:'0',costReference:'INV-456'};
 assert.match(change(box('COFFEE'),true),/Isi biaya dan bukti tersendiri untuk warna baru/);
 assert.ok(confirm().disabled&&confirm(true).disabled);
 await submit();
 assert.equal(calls.length,0);
 for(const [key,value] of Object.entries(cost))editOwn('COFFEE',key,value);
 change(confirm(),true);
 change(confirm(true),true);
 assert.equal(publish().disabled,false);
 editOwn('COFFEE','costReference','X');
 assert.ok(publish().disabled&&!confirm(true).checked&&!confirm().checked);
 editOwn('COFFEE','costReference',cost.costReference);
 change(box('GREEN'),true);
 change(nodes.find(n=>n.type==='checkbox'&&n['aria-label']?.endsWith(' '+sku('GREEN'))),true);
 assert.ok(publish().disabled&&confirm(true).disabled);
 const separate={...cost,purchaseCost:'78000',costReference:'INV-789'};
 for(const [key,value] of Object.entries(separate))editOwn('GREEN',key,value);
 change(confirm(true),true);
 change(confirm(),true);
 await submit();
 const [[,p]]=calls;
 assert.equal(p.purchaseCost,'80000');
 assert.equal(p.costReference,'INV-123');
 assert.deepEqual(p.variants,[
  {sku:sku('GREEN'),priceVersion:0,scopeVersion:3,costToken:'cost-GREEN',costStatus:'unknown',ownCost:separate},
  {sku:sku('COFFEE'),priceVersion:0,scopeVersion:3,costToken:'cost-COFFEE',costStatus:'different',ownCost:cost}
 ]);
});

test('印尼语人民币调价预览四舍五入到百位，汇率变更或缺失不能沿用旧确认',async()=>{
 const {render,props,click,edit,change,box,confirm,publish,submit,calls}=mount('id');
 assert.match(render(),/Pilih biaya CNY yang sama · 1/);
 click('一键勾选同成本');
 change(box('BLUE'),true);
 edit('报价方式','CNY');
 edit('人民币标准价','60.42');
 assert.ok(publish().disabled);
 const preview=edit('人民币最低价','58.01');
 assert.match(preview,/Terapkan juga ke 2 warna lain.*Standar IDR 151\.100 · Minimum IDR 145\.000/);
 change(confirm(),true);
 change(confirm(true),true);
 assert.equal(publish().disabled,false);
 const before=props.product.fx;
 props.product.fx=null;
 render();
 assert.ok(publish().disabled&&confirm(true).disabled);
 await submit();
 props.product.fx={...before,rate:'2600',effectiveAt:'2026-12-20T09:00:00Z'};
 assert.match(render(),/Terapkan juga ke 2 warna lain.*Standar IDR 157\.100 · Minimum IDR 150\.800/);
 assert.ok(!confirm().checked&&!confirm(true).checked&&publish().disabled);
 await submit();
 assert.equal(calls.length,0);
 change(confirm(),true);
 change(confirm(true),true);
 await submit();
 const [[action,p]]=calls;
 assert.equal(action,'pricePublish');
 assert.equal(p.priceCurrency,'CNY');
 assert.equal(p.standardCny,'60.42');
 assert.equal(p.minimumCny,'58.01');
 assert.equal(p.fxRate,'2600');
 assert.equal(p.fxDay,before.day);
 assert.equal(p.fxEffectiveAt,props.product.fx.effectiveAt);
 assert.deepEqual(p.variants.map(v=>v.sku),[sku('BLACK'),sku('BLUE')]);
});

test('雅加达跨日过期的一键勾选必须重选，手选后仍需逐项确认',async t=>{
 let now=Date.parse('2026-12-20T16:59:00Z');
 t.mock.method(Date,'now',()=>now);
 const {render,click,button,change,box,confirm,publish,submit,calls}=mount('zh',[
  row('BLACK',{},{longTerm:false,validUntil:'2026-12-20'})
 ]);
 click('一键勾选同成本');
 change(confirm(),true);
 assert.equal(publish().disabled,false);
 now+=60000;
 assert.match(render(),/勾选条件已变化/);
 assert.ok(button('已全部勾选').disabled&&publish().disabled&&confirm().disabled);
 await submit();
 assert.equal(calls.length,0);
 change(box('BLACK'),false);
 change(box('BLACK'),true);
 change(confirm(),true);
 assert.ok(publish().disabled);
 change(confirm(true),true);
 await submit();
 assert.equal(calls.length,1);
 assert.equal(calls[0][1].variants[0].costStatus,'same');
 assert.ok(calls[0][1].variantsConfirmed);
});
