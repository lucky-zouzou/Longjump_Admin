import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import ts from 'typescript';
import {fixture} from './fixtures.mjs';
import {indonesiaDate} from '../lib/wholesale.mjs';
import {validOrderDraft} from '../lib/workspace-model.mjs';

const reprice=f=>f.call(f.users.finance,'pricePublish',{
  sku:'BAG-A',priceVersion:1,purchaseCost:'80000',freightCost:'0',taxCost:'0',inboundCost:'0',
  standardMarkup:'25',minimumMarkup:'20',rounding:'100',standardPrice:101100,minimumPrice:96000,
  costReference:'TEST-PRICE',costConfirmed:true,longTerm:true,reason:'更新目录标准价'
});
async function orderForm(f){
  const customer=await f.call(f.users.sales,'customerCreate',{name:'Draft test',contact:'Test',phone:'08123',city:'Jakarta',address:'Warehouse',salesUserId:f.users.sales.id});
  const submit=items=>f.call(f.users.sales,'orderCreate',{customerId:customer.id,saleType:'cash',businessDate:indonesiaDate(),items});
  return {customerId:customer.id,submit};
}
const original={sku:'BAG-A',qty:2,unitPrice:100000,priceVersion:1};

test('目录标准价的版本和单价须同时匹配，任一行过期时整单留在草稿',async t=>{
  const f=fixture({workflowVersion:2});t.after(()=>f.sqlite.close());
  const {submit}=await orderForm(f);
  await reprice(f);
  const other={...original,sku:'BAG-B'};
  for(const line of [original,{...original,priceVersion:2},{...original,unitPrice:101100}]){
    await assert.rejects(submit([other,line]),e=>e.status===409&&/报价版本/.test(e.message));
  }
  for(const table of ['wholesale_orders','wholesale_price_snapshots','wholesale_order_items'])
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
  const {id}=await submit([other,{...original,unitPrice:101100,priceVersion:2}]);
  assert.equal(f.orderRow(id).total_amount,402200);
  assert.equal(f.sqlite.prepare("SELECT price_version FROM wholesale_price_snapshots WHERE order_id=? AND sku='BAG-A'").get(id).price_version,2);
});

test('校验后写入前发生调价，事务回退，不生成旧价订单',async t=>{
  const f=fixture({workflowVersion:2});t.after(()=>f.sqlite.close());
  const {submit}=await orderForm(f),batch=f.db.batch;
  f.db.batch=async statements=>{f.db.batch=batch;await reprice(f);return batch(statements);};
  await assert.rejects(submit([original]),e=>e.status===409);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM wholesale_orders').get().n,0);
});

test('报价更新后，特批价仍按批准的客户和价格校验，手填协商价保留价格例外审核',async t=>{
  const f=fixture({workflowVersion:2});t.after(()=>f.sqlite.close());
  const {customerId,submit}=await orderForm(f);
  const request=await f.call(f.users.sales,'priceRequestCreate',{customerId,sku:'BAG-A',qty:2,unitPrice:88000,reason:'批量采购协商价'});
  await f.call(f.users.admin,'priceRequestDecide',{requestId:request.id,version:1,priceVersion:1,decision:'approve',unitPrice:88000,
    validUntil:'2099-12-31',priceExceptionConfirmed:true,reason:'确认本次特价'});
  await reprice(f);
  const special={...original,priceRequestId:request.id};
  await assert.rejects(submit([special]),/特批价格/);
  const approval=await submit([{...special,unitPrice:88000}]);
  const manual=await submit([{sku:'BAG-A',qty:1,unitPrice:95000}]);
  const snapshot=f.sqlite.prepare('SELECT status,unit_price FROM wholesale_price_snapshots WHERE order_id=?');
  assert.deepEqual({...snapshot.get(approval.id)},{status:'special_approved',unit_price:88000});
  assert.deepEqual({...snapshot.get(manual.id)},{status:'exception',unit_price:95000});
});

test('带入报价和选 SKU 时保留版本，跨日草稿须确认后才更新，手填单价解除绑定',async()=>{
  // Invoke the real TSX form callbacks with an in-memory draft and a mutable catalog.
  const file=new URL('../app/wholesale.tsx',import.meta.url),require=createRequire(file);
  const source=readFileSync(file,'utf8')+'\nexport {CreateOrder};';
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  let draft,submitted;
  const hooks={
    useLocalDraft:(_actor,_key,initial)=>({value:draft??=initial(),setValue:fn=>{draft=fn(draft);}}),
    useDirtyGuard:()=>()=>true
  };
  const locale={useWholesaleLanguage:()=>({t:s=>s,money:String,fmt:String})};
  const ui={};
  new Function('require','exports',js)(name=>name==='./workspace-hooks'?hooks:name==='./wholesale-language'?locale:
    name.startsWith('./')?{}:require(name),ui);
  const price={status:'published',version:1,standardPrice:100000,minimumPrice:90000};
  const skus=['BAG-A','BAG-B'].map(sku=>({sku,price:{...price}}));
  const data={actor:{id:'sales'},skus,customers:[],catalog:{products:skus}};
  function find(predicate){
    const tree=ui.CreateOrder({data,seed:original,busy:false,mutate:async(_action,payload)=>{submitted=payload;return false;}});
    const nodes=[];
    function visit(node){if(React.isValidElement(node)){nodes.push(node);React.Children.forEach(node.props.children,visit);}}
    visit(tree);
    return nodes.find(predicate)?.props;
  }
  const button=label=>find(n=>n.type==='button'&&n.props.children===label);
  const input=label=>find(n=>n.props['aria-label']===label);
  const submit=()=>find(n=>n.type==='form').onSubmit({preventDefault(){}});
  button('带入选定报价').onClick();
  assert.equal(draft.items[0].priceVersion,1);
  input('第{0}行数量').onChange({target:{value:'4'}});
  draft=JSON.parse(JSON.stringify(draft));
  assert.ok(validOrderDraft(draft));
  skus[0].price={...price,version:2,standardPrice:101100};
  assert.equal(button('提交出库申请').disabled,true);
  await submit();
  assert.equal(submitted,undefined);
  assert.equal(draft.items[0].unitPrice,'100000');
  button('使用最新标准价').onClick();
  await submit();
  assert.equal(submitted.items[0].priceVersion,2);
  assert.equal(submitted.items[0].qty,'4');
  assert.equal(submitted.items[0].unitPrice,'101100');
  input('第{0}行SKU').onChange({target:{value:'BAG-B'}});
  assert.equal(draft.items[0].priceVersion,1);
  input('第{0}行单价').onChange({target:{value:'97000'}});
  assert.equal(draft.items[0].priceVersion,undefined);
  skus[1].price={...price,version:3};
  await submit();
  assert.equal(submitted.items[0].unitPrice,'97000');
});
