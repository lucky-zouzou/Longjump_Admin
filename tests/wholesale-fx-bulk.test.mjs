import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {wholesaleMoney,wholesaleStamp,translateWholesale} from '../lib/wholesale-i18n.mjs';

const fx={day:'2026-12-19',rate:'2500',effectiveAt:'2026-12-19T00:01:00Z'};
const product=(sku='1175-001',extra={})=>({sku,price:{
  version:15,status:'published',standardPrice:151070,minimumPrice:145028,validUntil:'2027-01-17',...extra,
}});
const url=new URL('../app/wholesale-fx-bulk.tsx',import.meta.url);
const require=createRequire(url);
function compile(overrides={},single=false){
  const source=single
    ?readFileSync(new URL('./wholesale-catalog.tsx',url),'utf8')+'\nexport {PriceEditor};'
    :readFileSync(url,'utf8')+'\nexport {previewBatch};';
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const compiled={exports:{}};
  const imports={'./wholesale-fx-bulk.css':{},'./wholesale-language':{},'./workspace-hooks':{useDirtyGuard:()=>{}},...overrides};
  new Function('module','exports','require',js)(compiled,compiled.exports,name=>imports[name]??require(name));
  return compiled.exports;
}
const {previewBatch}=compile();

test('人民币批量报价支持 Excel、中印表头和印尼小数，保留原行号与报价版本',()=>{
  for(const header of ['', 'SKU\t人民币标准价\t人民币最低价\r\n','SKU\tHarga standar CNY\tHarga minimum CNY\r\n']){
    const review=previewBatch(header+'1175-001\t60,42\t58.01\r\n',[product()],fx);
    assert.deepEqual(review.issues,[]);
    assert.deepEqual(review.rows,[{line:header?2:1,
      change:{sku:'1175-001',priceVersion:15,standardCny:'60.42',minimumCny:'58.01'},
      oldStandard:151070,oldMinimum:145028,standardPrice:151100,minimumPrice:145000}]);
  }
});

test('人民币批量报价逐行标出无效原价、未知 SKU、重复、缺列、超精度、倒挂及零价',()=>{
  const products=[product('A'),product('B',{status:'withdrawn'}),product('C',{validUntil:'2026-12-18'}),
    product('D',{status:'unpriced'}),...['E','F','G','H'].map(sku=>product(sku))];
  const result=previewBatch('A,12,11\n\nB,12,11\nC,12,11\nD,12,11\nX,12,11\nA,12,11\nE,12\nF,12.123,11\nG,12,13\nH,1,0',products,fx);
  assert.deepEqual(result.issues.map(i=>i.line),[3,4,5,6,7,8,9,10,11]);
  const all=Array.from({length:301},(_,i)=>product('SKU-'+i,{longTerm:true,validUntil:null}));
  const lines=all.map(p=>p.sku+',13,12');
  assert.deepEqual(previewBatch(lines.slice(0,300).join('\n'),all,fx).issues,[]);
  assert.equal(previewBatch(lines.join('\n'),all,fx).issues[0].line,301);
  assert.equal(previewBatch('SKU,标准价,最低价',all,fx).issues.length,1);
});

function interactive(props,single=false){
  const values=[],calls=[];
  let cursor=0,controls=[];
  const runtime=require('react/jsx-runtime');
  const observe=fn=>(tag,props,...rest)=>{
    if(typeof tag==='string')controls.push({tag,...props});
    return fn(tag,props,...rest);
  };
  const ui=compile({
    './sku-label':{default:({sku})=>sku},'./wholesale-quote':{},'./wholesale-fx-bulk':{},
    './wholesale-language':{useWholesaleLanguage:()=>({money:n=>wholesaleMoney('id',n),stamp:time=>wholesaleStamp('id',time),t:(key,values)=>translateWholesale('id',key,values)})},
    'react/jsx-runtime':{...runtime,jsx:observe(runtime.jsx),jsxs:observe(runtime.jsxs)},
    react:{...React,useState:initial=>{
      const index=cursor++;
      if(!(index in values))values[index]=initial;
      return [values[index],v=>{values[index]=typeof v==='function'?v(values[index]):v;}];
    }},
  },single);
  props.mutate=async(action,args)=>{calls.push([action,args]);return true;};
  function render(){
    cursor=0;controls=[];
    const html=renderToStaticMarkup(React.createElement(single?ui.PriceEditor:ui.default,props));
    assert.doesNotMatch(html,/[\u3400-\u9fff]/);
    return html;
  }
  const get=(tag,type)=>controls.find(c=>c.tag===tag&&c.type===type);
  const confirm=()=>get('input','checkbox').onChange({target:{checked:true}});
  const submit=()=>get('form').onSubmit({preventDefault(){}});
  return {render,get,confirm,submit,calls,amounts:()=>controls.filter(c=>c.inputMode==='decimal')};
}

test('人民币批量报价必须确认，轮询后拒绝覆盖新版，重看后只发已核对的人民币金额和版本',async()=>{
  const props={products:[product()],fx:null,busy:false};
  const {render,get,confirm,submit,calls}=interactive(props);
  const preview=()=>get('button','button').onClick();
  render();
  get('textarea').onChange({target:{value:'1175-001\t60.42\t58.01'}});
  render();assert.ok(get('button','button').disabled);
  props.fx=fx;render();preview();assert.match(render(),/IDR 151\.100/);
  get('input').onChange({target:{value:'Pembaruan harga grosir'}});
  render();await submit();assert.equal(calls.length,0);
  confirm();render();assert.equal(get('button','submit').disabled,false);
  props.products=[product('1175-001',{version:16})];
  render();assert.ok(get('button','submit').disabled);await submit();assert.equal(calls.length,0);
  preview();render();assert.equal(get('input','checkbox').checked,false);
  confirm();props.fx={...fx,rate:'2499'};render();await submit();assert.equal(calls.length,0);
  preview();render();confirm();render();
  props.fx={...props.fx,effectiveAt:'2026-12-19T01:01:00Z'};
  render();assert.equal(get('input','checkbox').checked,false);
  assert.ok(get('button','submit').disabled);await submit();assert.equal(calls.length,0);
  preview();assert.match(render(),/08[.:]01 WIB/);confirm();render();await submit();render();
  assert.deepEqual(calls,[['priceFxBatch',{rows:[{sku:'1175-001',priceVersion:16,standardCny:'60.42',minimumCny:'58.01'}],
    fxDay:fx.day,fxRate:'2499',fxEffectiveAt:props.fx.effectiveAt,reason:'Pembaruan harga grosir',confirmed:true}]]);
  assert.equal(get('textarea').value,'');
});

test('单款默认人民币，固定价按需切换，跨小时同价也须重审本次预览',async()=>{
  const props={product:{...product(),fx},history:[],busy:false,close(){}};
  const first=interactive(props,true);
  first.render();assert.equal(first.get('select').value,'CNY');
  const fixed={...props,history:[{id:'price-15',version:15,status:'published',cost_reference:'INV-15',standard_price:151100,minimum_price:145000,
    purchase_minor:100000,freight_minor:0,tax_minor:0,inbound_minor:0,rounding:100,standard_markup_bp:2500,minimum_markup_bp:2000}]};
  const {render,get,confirm,submit,calls,amounts}=interactive(fixed,true);
  render();assert.equal(get('select').value,'IDR');
  get('select').onChange({target:{value:'CNY'}});render();
  assert.deepEqual(amounts().map(c=>c.value),['','']);
  get('input').onChange({target:{value:'Penyesuaian harga'}});
  amounts()[0].onChange({target:{value:'60.42'}});
  amounts()[1].onChange({target:{value:'58.01'}});
  assert.match(render(),/IDR 151\.100.*IDR 145\.000/);confirm();render();assert.ok(get('input','checkbox').checked);
  fixed.product.fx=null;
  render();assert.ok(get('input','checkbox').disabled);await submit();assert.equal(calls.length,0);
  fixed.product.fx={...fx,effectiveAt:'2026-12-19T01:01:00Z'};
  assert.match(render(),/konfirmasi ulang/);
  assert.equal(get('input','checkbox').checked,false);await submit();assert.equal(calls.length,0);
  confirm();render();await submit();assert.equal(calls.length,1);
  assert.equal(calls[0][0],'pricePublish');
  assert.equal(calls[0][1].fxEffectiveAt,fixed.product.fx.effectiveAt);
});
