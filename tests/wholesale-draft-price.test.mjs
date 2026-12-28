import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {translateWholesale} from '../lib/wholesale-i18n.mjs';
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

function mountOrderForm(){
  // Invoke the real TSX form callbacks with an in-memory draft and a mutable catalog.
  const file=new URL('../app/wholesale.tsx',import.meta.url),require=createRequire(file);
  const source=readFileSync(file,'utf8')+'\nexport {CreateOrder,OrderLedger,refreshedOrder};';
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  let draft,submitted;
  const hooks={
    useLocalDraft:(_actor,_key,initial)=>({value:draft??=initial(),setValue:fn=>{draft=fn(draft);}}),
    useDirtyGuard:()=>()=>true
  };
  let language='zh';
  const locale={useWholesaleLanguage:()=>({t:(s,v)=>translateWholesale(language,s,v),money:String,fmt:String,language})};
  const ui={},stock={};
  const stockJs=ts.transpileModule(readFileSync(new URL('./wholesale-order-stock.tsx',file),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
  }).outputText;
  new Function('require','exports',stockJs)(name=>name==='./wholesale-language'?locale:require(name),stock);
  new Function('require','exports',js)(name=>name==='./workspace-hooks'?hooks:name==='./wholesale-language'?locale:
    name==='./wholesale-order-stock'?stock:name.startsWith('./')?{}:require(name),ui);
  const price={status:'published',version:1,standardPrice:100000,minimumPrice:90000};
  const skus=['BAG-A','BAG-B'].map(sku=>({sku,price:{...price},stockStatus:'ready',available:10}));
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
  return {button,input,submit,price,skus,find,ui,stock,setLanguage:lang=>{language=lang;},
    get submitted(){return submitted;},get draft(){return draft;},set draft(value){draft=value;}};
}

test('带入报价和选 SKU 时保留版本，跨日草稿须确认后才更新，手填单价解除绑定',async()=>{
  const form=mountOrderForm(),{button,input,submit,price,skus}=form;
  button('带入选定报价').onClick();
  assert.equal(form.draft.items[0].priceVersion,1);
  input('第1行数量').onChange({target:{value:'4'}});
  form.draft=JSON.parse(JSON.stringify(form.draft));
  assert.ok(validOrderDraft(form.draft));
  skus[0].price={...price,version:2,standardPrice:101100};
  assert.equal(button('提交出库申请').disabled,true);
  await submit();
  assert.equal(form.submitted,undefined);
  assert.equal(form.draft.items[0].unitPrice,'100000');
  button('使用最新标准价').onClick();
  await submit();
  assert.equal(form.submitted.items[0].priceVersion,2);
  assert.equal(form.submitted.items[0].qty,'4');
  assert.equal(form.submitted.items[0].unitPrice,'101100');
  input('第1行SKU').onChange({target:{value:'BAG-B'}});
  assert.equal(form.draft.items[0].priceVersion,1);
  input('第1行单价').onChange({target:{value:'97000'}});
  assert.equal(form.draft.items[0].priceVersion,undefined);
  skus[1].price={...price,version:3};
  await submit();
  assert.equal(form.submitted.items[0].unitPrice,'97000');
});

test('混合单可填写正整数拟成交价，缺价行送核价且不绕过其余行的版本检查',async()=>{
  const form=mountOrderForm(),{button,input,find,submit,skus}=form;
  const sku='CQS-51-COFFEE-M',send='提交整单并送核价';
  skus[1]={...skus[1],sku,price:{status:'unpriced',version:0}};
  button('带入选定报价').onClick();
  button('＋ SKU').onClick();
  input('第2行SKU').onChange({target:{value:sku}});
  const quote=()=>find(n=>n.type==='div'&&n.props.role==='status');
  const text=node=>React.Children.toArray(node).map(child=>React.isValidElement(child)?text(child.props.children):String(child)).join('');
  assert.match(text(quote().children),/CQS-51-COFFEE-M · 尚未发布批发价/);
  for(const value of ['','0','-1','150.3']){
    input('第2行单价').onChange({target:{value}});
    await submit();
    assert.equal(form.submitted,undefined);
    assert.match(text(quote().children),/请填写大于零/);
  }
  input('第2行单价').onChange({target:{value:'135700'}});
  skus[0].price.version=2;
  assert.equal(button(send).disabled,true);
  await submit();
  assert.equal(form.submitted,undefined);
  button('使用最新标准价').onClick();
  assert.equal(button(send).disabled,false);
  form.setLanguage('id');
  for(const [status,reason] of [['unpriced','Harga grosir belum diterbitkan'],['expired','Harga kedaluwarsa'],['withdrawn','Harga dinonaktifkan']]){
    skus[1].price.status=status;
    const content=text(quote().children);
    assert.ok(content.includes(sku+' · '+reason));
    assert.doesNotMatch(content,/[\u3400-\u9fff]/);
    assert.equal(button('Kirim pesanan untuk verifikasi harga').disabled,false);
    await submit();
    assert.deepEqual(form.submitted.items.map(line=>[line.sku,line.unitPrice,line.priceVersion]),[
      ['BAG-A','100000',2],[sku,'135700',undefined]
    ]);
  }
  skus[1].price={status:'published',version:3,standardPrice:150000,minimumPrice:140000};
  form.setLanguage('zh');
  assert.equal(quote(),undefined);
  assert.ok(find(n=>n.props.children==='需价格例外审核'));
  assert.equal(input('第2行单价').value,'135700');
});

test('手机及桌面订单台账均区分待核价暂估和已关联报价的待审核状态',()=>{
  const {ui,setLanguage}=mountOrderForm();
  const o={id:'o',order_no:'ID-1',status:'pending',version:1,workflow:{phase:'supply_review'},customer:{name:'Toko'},items:[],shipments:[],
    sale_type:'cash',financial:{salesAmount:0},total_amount:135700,paymentStatus:'待核价',pendingPriceSkus:['CQS-51-COFFEE-M']};
  function render(lang){
    setLanguage(lang);
    return renderToStaticMarkup(React.createElement(ui.OrderLedger,{orders:[o]}));
  }
  assert.equal(render('zh').match(/暂估金额/g).length,2);
  assert.equal(render('id').match(/Menunggu harga/g).length,2);
  const updated={...o,pendingPriceSkus:[],priceResolvedSkus:['CQS-51-COFFEE-M'],paymentStatus:'待审批'};
  assert.equal(ui.refreshedOrder(o,o.id,updated),updated);
  assert.equal(ui.refreshedOrder(o,o.id,{...updated,version:2}),o);
  assert.equal(ui.refreshedOrder(o,'other',undefined),null);
  Object.assign(o,updated);
  assert.equal(render('zh').match(/报价已关联，待审核/g).length,2);
  assert.doesNotMatch(render('id'),/[\u3400-\u9fff]/);
});

test('销售开单实时拦截零库存与超量，移除缺货行和按可用量调整均保留其他商品及原报价',async()=>{
  const form=mountOrderForm(),{button,input,submit,skus,find,stock}=form;
  button('带入选定报价').onClick();
  button('＋ SKU').onClick();
  input('第2行SKU').onChange({target:{value:'BAG-B'}});
  input('第2行数量').onChange({target:{value:'12'}});
  skus[1].available=0;
  assert.equal(button('提交出库申请').disabled,true);
  await submit();
  assert.equal(form.submitted,undefined);
  assert.equal(form.draft.items[1].qty,'12');
  const row=()=>find(n=>n.type===stock.OrderStockLine&&n.props.sku==='BAG-B');
  assert.match(renderToStaticMarkup(React.createElement(stock.OrderStockLine,row())),/缺 12 件/);
  skus[1].available=3;
  const adjust=stock.OrderStockLine(row()).props.children.find(n=>n?.type==='button');
  assert.equal(adjust.props.children,'改为 3 件');
  adjust.props.onClick();
  assert.equal(form.draft.items[1].qty,'3');
  assert.equal(button('提交出库申请').disabled,false);
  skus[0].stockStatus='unknown';
  await submit();
  assert.equal(form.submitted,undefined);
  button('移除').onClick();
  await submit();
  assert.deepEqual(form.submitted.items.map(i=>[i.sku,i.qty,i.unitPrice,i.priceVersion]),[['BAG-B','3','100000',1]]);
});

test('仓外直转取单批上限，切换客户后排除本客户，千易缺行保留未知状态并阻止历史余额下单',async()=>{
  const form=mountOrderForm(),{button,find,stock,skus,submit}=form;
  const line=()=>find(n=>n.type===stock.OrderStockLine);
  button('带入选定报价').onClick();
  Object.assign(skus[0],{stockStatus:'unknown',available:10,offsiteAvailable:4,
    offsiteExcludedCustomerId:'customer-a',offsiteAlternateAvailable:1});
  form.draft.form.customerId='customer-a';
  await submit();
  assert.equal(form.submitted,undefined);
  assert.equal(button('提交出库申请').disabled,true);
  form.setLanguage('id');
  const html=renderToStaticMarkup(React.createElement(stock.OrderStockLine,line()));
  assert.match(html,/Belum terverifikasi/);
  assert.match(html,/Ubah ke 1 unit/);
  assert.doesNotMatch(html,/[\u3400-\u9fff]/);
  form.draft.form.customerId='customer-b';
  await submit();
  assert.deepEqual(form.submitted.items.map(i=>[i.sku,i.qty]),[['BAG-A','2']]);
  assert.equal(form.submitted.customerId,'customer-b');
});
