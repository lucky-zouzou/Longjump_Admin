import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import React from 'react';
import * as runtime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import {dispatchByProduction} from '../lib/order-dispatch.mjs';

function compile(file){
  const source=new URL('../app/'+file,import.meta.url);
  const require=createRequire(source);
  const run=new Function('require','exports',ts.transpileModule(readFileSync(source,'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
  }).outputText);
  return imports=>{const ui={};run(key=>imports[key]??require(key),ui);return ui;};
}
const production=compile('production-workflow.tsx'),documents=compile('factory-documents.tsx');
const supply={id:'S',role:'供应链'},admin={id:'A',role:'管理员'},factory={id:'F',role:'工厂'};
const order={id:'MO',purchase_order_id:'PO',series_name:'BV系列',month:'2026-12',factory_name:'本厂',assigned_user_id:'F',
  status:'completed',qc_status:'passed',progress_pct:100,remainingToShip:180,visibleProducedQty:180,
  items:[{id:'i',sku:'BV-L',remainingToShip:180,visibleProduced:180}]};
const po={id:'PO',productionId:'MO',factoryName:'本厂',seriesName:'BV系列',supplyName:'负责人甲',factoryOperatorName:'工厂乙',
  orderRef:'PL-PO-202612-002',supplyUserId:'S',available:[{itemId:'i',available:120}]};
const notice={id:'n1',version:4,notice_no:'N-01',production_order_id:'MO',purchase_order_id:'PO',supply_user_id:'S',factory_user_id:'F',
  status:'issued',approval_status:'approved',created_by:'S',site:'印尼',channel:'Shopee',warehouse_name:'仓甲',
  items:[{itemId:'i',sku:'BV-L',qty:60}],packing:{},files:[],history:[]};

function mount(actor,notices=[notice],purchase=po,liveOrder=order){
  const nodes=[],opened=[];
  const capture=jsx=>(tag,props,...rest)=>{nodes.push({tag,...props});return jsx(tag,props,...rest);};
  const imports={'react/jsx-runtime':{...runtime,jsx:capture(runtime.jsx),jsxs:capture(runtime.jsxs)},
    './sku-label':{default:({sku})=>sku},'./workspace-hooks':{useDirtyGuard(){}},
    './document-tools':{},'./dispatch-notice-import':{default:()=>null},'./purchase-quantity-changes':{default:()=>null}};
  const {ProductionOrders}=production(imports),FactoryDocuments=documents(imports).default;
  const data={orders:[purchase],notices,warehouses:[],carriers:[]};
  const dispatch={data,index:dispatchByProduction(actor,data),enabled:true,editor:null,open(mode,id,version){
    dispatch.editor={mode,id,version};opened.push(dispatch.editor);
  },close(){dispatch.editor=null;}};
  const act=()=>assert.fail('打开或取消编辑不应写入业务数据');
  function render(component,props){
    nodes.length=0;
    return renderToStaticMarkup(React.createElement(component,{actor,dispatch,act,busy:false,...props}));
  }
  const buttons=label=>nodes.filter(node=>node.tag==='button'&&node.children===label&&!node.disabled);
  return {dispatch,opened,buttons,orders:(dispatchView=true)=>render(ProductionOrders,{dispatchView,data:{actor,productionOrders:[liveOrder]}}),
    docs:()=>render(FactoryDocuments,{}),click(label){assert.equal(buttons(label).length,1,label);buttons(label)[0].onClick();}};
}

test('生产单直接打开对应采购单通知表单，显示真实余量，取消不写入',()=>{
  const page=mount(supply);
  const html=page.orders();
  assert.match(html,/负责人甲/);
  assert.match(html,/剩余可发 <strong>180/);
  assert.match(html,/还可开通知 <strong>120/);
  assert.match(html,/N-01 · 印尼 \/ Shopee · 仓甲 · 通知 60 件/);
  assert.match(html.replace(/<[^>]+>/g,''),/待工厂发货装箱 · 工厂乙/);
  page.click('提交发货通知');
  assert.equal(page.opened[0].id,order.id);
  assert.match(page.docs(),/提交发货通知审核 · PL-PO-202612-002 · BV系列 · 本厂/);
  page.orders();
  assert.equal(page.buttons('提交发货通知').length,0);
  page.docs();
  page.click('取消填写');
  assert.equal(page.dispatch.editor,null);
});

test('按通知号打开正确的审批、装箱、复核和海运表单，旧版本不能继续',()=>{
  for(const [actor,patch,label,mode,field] of [
    [admin,{approval_status:'pending'},'审核发货通知','approve','批准并下发工厂'],
    [factory,{},'登记发货并提交装箱清单','packing','提交供应链与管理员'],
    [supply,{status:'packing_submitted'},'复核装箱清单','review','确认数量及附件，复核通过'],
    [supply,{status:'confirmed'},'按装箱清单创建海运批次','transport','运输主批次号']
  ]){
    const current={...notice,...patch};
    const page=mount(actor,[current]);
    const html=page.orders();
    if(actor===factory)assert.doesNotMatch(html,/负责人甲|还可开通知/);
    page.click(label);
    assert.deepEqual(page.opened,[{mode,id:'n1',version:4}]);
    const form=page.docs();
    assert.ok(form.includes(field),field);
    assert.equal(form.match(/data-dispatch-editor=/g)?.length,1);
    current.version++;
    const stale=page.docs();
    assert.match(stale,/通知已更新/);
    assert.ok(!stale.includes(field));
  }
});

test('未分配、非负责人、工厂待批、管理员自审和读取异常都有明确提示',()=>{
  const other=mount({...supply,id:'other'});
  assert.match(other.orders(),/没有待处理/);
  assert.match(other.orders(false),/请由该单供应链负责人/);
  assert.equal(other.buttons('提交发货通知').length,0);
  const pending={...notice,approval_status:'pending',created_by:'A'};
  const self=mount(admin,[pending]);
  assert.match(self.orders(),/待其他管理员审核/);
  assert.equal(self.buttons('审核发货通知').length,0);
  assert.match(mount(factory,[pending]).orders(),/暂无已批准/);
  const unassigned=mount(admin,[],{...po,supplyUserId:null,supplyName:null});
  assert.match(unassigned.orders(),/联系管理员指派/);
  assert.equal(unassigned.buttons('提交发货通知').length,0);
  const unavailable=mount(supply);
  unavailable.dispatch.error='读取失败';
  assert.match(unavailable.orders(),/重试/);
  assert.equal(unavailable.buttons('提交发货通知').length,0);
});

test('同单不同仓分开办理，点第二个按钮不会打开第一张通知',()=>{
  const page=mount(factory,[notice,{...notice,id:'n2',notice_no:'N-02',warehouse_name:'仓乙',version:6}]);
  assert.match(page.orders(),/仓甲.*仓乙/);
  const buttons=page.buttons('登记发货并提交装箱清单');
  assert.equal(buttons.length,2);
  buttons[1].onClick();
  assert.deepEqual(page.opened,[{mode:'packing',id:'n2',version:6}]);
  assert.match(page.docs(),/data-entity-id="n2"[^>]*data-dispatch-editor/);
});

test('短发时区分通知和实发，提交后等待刷新避免使用旧数量二次操作',()=>{
  const page=mount(supply,[{...notice,status:'packing_submitted',packing:{rows:[{sku:'BV-L',qty:54}]}}]);
  assert.match(page.orders(),/通知 60 件 · 实发 54 件/);
  page.dispatch.syncing=true;
  page.dispatch.feedback='装箱清单复核通过';
  assert.match(page.orders(),/装箱清单复核通过 · 正在更新发货进度/);
  assert.equal(page.buttons('提交发货通知').length,0);
  assert.equal(page.buttons('复核装箱清单').length,0);
  page.docs();
  assert.equal(page.buttons('复核装箱清单').length,0);
});

test('质检退回按实物与资料分流，工厂只交返工回执，复检须等待工厂',()=>{
 const rejected={...order,qc_status:'rejected',evidence:[{stage:'qc_rejected',disposition:'rework',requestId:'C1',note:'车线返工',dueDate:'2026-12-31',reference:'QC1'}]};
 const view=(actor,row)=>mount(actor,[],{...po,available:[]},row).orders(false);
 assert.match(view(factory,rejected),/提交返工回执/);assert.match(view(factory,rejected),/车线返工/);
 assert.doesNotMatch(view(supply,rejected),/>质检通过<|>提交返工回执</);
 const reply={...rejected,qc_status:'pending',evidence:[...rejected.evidence,{stage:'rework_completed',requestId:'C1',reference:'FIX1',note:'车线返工完成',items:[{id:'Q',sku:'REWORK-A',qty:2}]}]};
 assert.match(view(supply,reply),/REWORK-A · 本轮返工 2 件/);assert.match(view(supply,reply),/>复检通过</);assert.doesNotMatch(view(factory,reply),/>提交返工回执</);
 const docs={...rejected,evidence:[{...rejected.evidence[0],disposition:'documents',note:'编号错误'}]};
 assert.match(view(supply,docs),/>更正资料并确认通过</);assert.doesNotMatch(view(factory,docs),/>提交返工回执</);
});
