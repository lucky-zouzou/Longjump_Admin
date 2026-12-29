import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import React from 'react';
import * as runtime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import {transportBatchProgress,canConfirmTransportShelf} from '../lib/transport-workflow.mjs';

const source=new URL('../app/transport-workflow.tsx',import.meta.url);
const require=createRequire(source);
const compile=new Function('require','exports',ts.transpileModule(readFileSync(source,'utf8'),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
}).outputText);
const operator={role:'运营',site:'菲律宾',channel:'Shopee'};
const leg={
  id:'L1',leg_no:'TR-20261011-001-01',site:'菲律宾',channel:'Shopee',warehouse_name:'菲律宾虾皮发货仓',
  stage:'awaiting_receipt',version:3,assigned_user_id:'SEA',autoInbound:true,
  total_qty:2000,receivedQty:1600,pendingShelfQty:1200,sellableQty:380,quarantineQty:20,
  items:[{id:'I1',sku:'A',qty:1800,received_qty:1400,pending_shelf_qty:1200,sellable_qty:200,quarantine_qty:0},
    {id:'I2',sku:'B',qty:200,received_qty:200,pending_shelf_qty:0,sellable_qty:180,quarantine_qty:20}],
  inboundLinks:[{source:'qianyi',documentNo:'QY-001',sku:'A',qty:1400,waybill:'BSPH12345'},
    {source:'history',documentNo:'OLD-002',sku:'B',qty:200}],
  exceptions:[{type:'隔离库存',detail:'20件待质检或报损处理'}]
};

// Exercise the real component handlers across render cycles, with local-only stand-ins for other modules.
function mount(actor=operator,current=leg,actionError=''){
  const ui={},nodes=[],writes=[],slots=[];
  let cursor=0,receives=0;
  const capture=jsx=>(tag,props,...rest)=>{nodes.push({tag,...props});return jsx(tag,props,...rest);};
  const imports={
    './sku-label':{default:({sku})=>sku},'./workspace-hooks':{useDirtyGuard(){}},
    './transport-void':{default:()=>null},'./transport-cancel':{default:()=>null},'./best-tracking':{default:()=>null},
    'react/jsx-runtime':{...runtime,jsx:capture(runtime.jsx),jsxs:capture(runtime.jsxs)},
    react:{...React,useState(value){
      const index=cursor++;
      if(!(index in slots))slots[index]=value;
      return [slots[index],next=>{slots[index]=next;}];
    }}
  };
  compile(name=>imports[name]??require(name),ui);
  function render(leg=current){
    cursor=0;nodes.length=0;
    return renderToStaticMarkup(React.createElement(ui.default,{leg,actor,users:[],carrier:'百世集团',busy:false,
      onReceive:()=>{receives++;},act:async(action,payload,success,onError)=>{
        writes.push({action,payload});
        if(actionError){onError(actionError);return null;}
        return {ok:true};
      }}));
  }
  const button=text=>nodes.find(n=>n.tag==='button'&&React.Children.toArray(n.children).join('').includes(text));
  const field=tag=>nodes.find(n=>n.tag===tag);
  const edit=(control,value)=>{control.onChange({target:{value}});render();};
  const header=legs=>renderToStaticMarkup(React.createElement(ui.TransportBatchHeader,{batch:{legs,carrier_name:'百世集团',series_count:1}}));
  return {render,button,field,edit,header,writes,receives:()=>receives};
}

test('主批次按可见未关闭分批的实际件数加权，不累加入库凭证，不将部分到仓判为短收',()=>{
  const u=mount();
  const archived={...leg,stage:'voided',total_qty:4000};
  const html=u.header([leg,archived]);
  assert.match(html,/已到仓 80%，剩余 400 件待核对/);
  assert.match(html,/1,600 \/ 2,000 件/);
  assert.match(html,/已上架 <b>380/);
  assert.match(html,/待上架 <b>1,200/);
  assert.match(html,/隔离 <b>20/);
  assert.doesNotMatch(html,/短收|异常|运输中/);
  assert.doesNotMatch(u.header([archived]),/<progress|到仓 0%/);
  const additional={...leg,total_qty:500,receivedQty:500,pendingShelfQty:0,quarantineQty:0,sellableQty:500,stage:'on_shelf'};
  assert.match(u.header([leg,additional]),/已到仓 84%，剩余 400 件待核对/);
  assert.match(u.header([additional]),/已完成/);
  assert.match(u.header([{...additional,stage:'shelf_pending',pendingShelfQty:10,sellableQty:490}]),/已到仓 · 待上架/);
  assert.equal(transportBatchProgress([{...leg,receivedQty:undefined}]).percent,null);
  assert.equal(transportBatchProgress([{...leg,total_qty:5000,receivedQty:4999}]).percent,'99.9%');
});

test('分批签收时只向本站点渠道运营和管理员开放合格品上架，保留海运手动核对',()=>{
  const html=mount().render();
  assert.match(html,/合格品可先上架/);
  assert.match(html,/QY-001/);assert.match(html,/BSPH12345/);assert.match(html,/OLD-002/);
  assert.match(html,/历史到仓/);assert.match(html,/系统自动核对/);
  assert.doesNotMatch(html,/手动补录到仓|入库待核对|全部收齐后/);
  for(const actor of [{...operator,site:'马来西亚'},{...operator,channel:'TikTok'},{role:'财务'},{role:'供应链'},{role:'海运',id:'SEA'}]){
    assert.equal(canConfirmTransportShelf(leg,actor),false);
    assert.doesNotMatch(mount(actor).render(),/确认上架（待上架/);
  }
  for(const stage of ['on_shelf','voided','booking','sea_freight'])assert.equal(canConfirmTransportShelf({...leg,stage},operator),false);
  assert.equal(canConfirmTransportShelf({...leg,items:[leg.items[1]]},operator),false);
  assert.equal(canConfirmTransportShelf({...leg,stage:'shelf_pending'},operator),true);
  const admin=mount({role:'管理员'});
  admin.render();
  assert.ok(admin.button('确认上架'));assert.ok(admin.button('手动补录到仓'));
  const sea=mount({role:'海运',id:'SEA'});
  const conflict=sea.render({...leg,inboundIssues:[{documentNo:'QY-DUP',sku:'B',message:'入库单有多个匹配项'}]});
  assert.match(conflict,/入库待核对 · 1 项/);
  assert.match(conflict,/QY-DUP · B · 入库单有多个匹配项/);
  sea.button('手动补录到仓').onClick();assert.equal(sea.receives(),1);
});

test('分批上架表单只提交实际数量和所选明细，后台已更新时拒绝旧表单',async()=>{
  const u=mount();
  u.render();u.button('确认上架').onClick();
  assert.match(u.render(),/当前待上架 1,200 件/);
  assert.equal(u.field('input').max,1200);
  u.edit(u.field('input'),'500');
  const proof=u.field('form').children[1].props.children.find(el=>el?.props?.children?.[0]==='平台上架凭证或链接');
  u.edit(proof.props.children[1].props,'LIST-001');
  u.edit(u.field('textarea'),'实际已上架');
  await u.field('form').onSubmit({preventDefault(){}});
  assert.equal(u.writes.length,1);
  const [{action,payload}]=u.writes;
  assert.equal(action,'confirmTransportShelf');
  assert.ok(payload.confirmationId);
  assert.deepEqual(payload,{confirmationId:payload.confirmationId,version:leg.version,legItemId:'I1',listingRef:'LIST-001',shelvedQty:500,note:'实际已上架'});
  u.render();u.button('确认上架').onClick();u.render({...leg,version:leg.version+1});
  await u.field('form').onSubmit({preventDefault(){}});
  assert.equal(u.writes.length,1);
  assert.match(u.render(),/该节点已更新/);
});

test('缺少千易原单号时只传单号和分批版本，限定开放节点、收货授权及海运负责人',async()=>{
  for(const denied of [operator,{role:'财务'},{role:'海运',id:'OTHER'}])
    assert.doesNotMatch(mount(denied).render(),/补充千易入库单号/);
  const supply={role:'供应链'};
  for(const stage of ['on_shelf','voided','booking','unknown'])
    assert.doesNotMatch(mount(supply,{...leg,stage}).render(),/补充千易入库单号/);
  for(const stage of ['sea_freight','awaiting_receipt','shelf_pending'])
    assert.match(mount(supply,{...leg,stage}).render(),/补充千易入库单号/);
  const u=mount({role:'海运',id:'SEA'});
  u.render();
  assert.ok(u.button('保存核对单号').disabled);
  u.edit(u.field('input'),' QY-1234 ');
  assert.ok(!u.button('保存核对单号').disabled);
  await u.field('form').onSubmit({preventDefault(){}});
  const expected={legId:'L1',version:3,documentNo:'QY-1234'};
  assert.deepEqual(u.writes,[{action:'linkTransportInbound',payload:expected}]);
  assert.match(u.render({...leg,version:4,inboundRefs:['QY-1234']}),/下次同步将按仓库和 SKU 核对/);
  u.button('移除单号').onClick();
  assert.deepEqual(u.writes[1],{action:'linkTransportInbound',payload:{...expected,version:4,remove:true}});
});

test('撤销的入库明细暂停上架，已关联单号保留查阅但不再提供移除操作',()=>{
  const data={...leg,inboundLinks:[{...leg.inboundLinks[0],asnNo:'ASN-001'}],inboundRefs:['ASN-001'],
    items:[{...leg.items[0],shelfBlocked:true},leg.items[1]]};
  assert.equal(canConfirmTransportShelf(data,operator),false);
  const html=mount({role:'管理员'},data).render();
  assert.match(html,/ASN-001/);
  assert.match(html,/千易入库流水有变更/);
  assert.doesNotMatch(html,/>移除单号<|确认上架（待上架/);
  const mixed={...data,items:[data.items[0],{...data.items[1],pending_shelf_qty:5}]};
  assert.match(mount(operator,mixed).render(),/分次确认 5 件/);
});

test('已上架可移除未匹配错号并填原因，已关联单号受保护',async()=>{
 const data={...leg,stage:'on_shelf',inboundRefs:['QY-001','BAD-NO']};
 const u=mount({role:'海运',id:'SEA'},data);
 const html=u.render();
 assert.match(html,/更正未匹配的入库单号/);assert.doesNotMatch(html,/保存核对单号|移除入库单号 QY-001/);
 assert.ok(u.button('移除单号').disabled);
 u.edit(u.field('input'),'手误重复登记');u.button('移除单号').onClick();
 assert.deepEqual(u.writes[0].payload,{legId:leg.id,version:leg.version,reason:'手误重复登记',documentNo:'BAD-NO',remove:true});
 for(const actor of [operator,{role:'海运',id:'OTHER'}])assert.doesNotMatch(mount(actor,data).render(),/更正未匹配/);
});
test('人工冲回重复待上架须管理员填写依据，仅提交一行及原记录版本',async()=>{
 const entry={rowId:'r',linkedId:'q',leg_id:leg.id,version:leg.version,qty:5,receipt_no:'ASN-42',documentNo:'IN-42',sku:'A'};
 const data={...leg,corrections:[entry],items:[{...leg.items[0],shelfBlocked:true}]};
 const u=mount({role:'管理员'},data);
 assert.match(u.render(),/冲回重复待上架/);
 assert.doesNotMatch(mount({role:'供应链'},data).render(),/冲回重复待上架/);
 u.edit(u.field('input'),'已核对两张凭证');await u.field('form').onSubmit({preventDefault(){}});
 assert.deepEqual(u.writes[0],{action:'correctDuplicateReceipt',payload:{rowId:'r',linkedId:'q',legId:leg.id,version:leg.version,qty:5,reason:'已核对两张凭证',confirmed:true}});
});
test('已上架有入库异常时，分批和主批次都不显示流程已完成',()=>{
 const data={...leg,stage:'on_shelf',inboundIssues:[{documentNo:'ASN-1',sku:'A',message:'重复签收风险'}]};
 const u=mount({role:'海运',id:'SEA'},data);
 assert.match(u.header([data]),/到仓待核对/);assert.match(u.render(),/核对入库差异/);
 assert.doesNotMatch(u.render(),/流程完成/);
});

test('尚待核对上架凭证的主批与分批显示实际责任人，恢复失败在按钮旁提示',async()=>{
 const data={...leg,stage:'on_shelf',receivedQty:2000,pendingShelfQty:0,sellableQty:2000,
   quarantineQty:0,shelfRepair:true,items:[],exceptions:[]};
 const u=mount({role:'供应链'},data,'原始凭证数量不符');
 for(const html of [u.header([data]),u.render()]){
   assert.match(html,/上架状态待核/);
   assert.doesNotMatch(html,/已完成|流程完成/);
 }
 assert.match(u.render(),/当前处理人<strong>供应链/);
 await u.button('核对凭证并恢复状态').onClick();
 assert.match(u.render(),/role="alert"[^>]*>原始凭证数量不符/);
 assert.doesNotMatch(mount(operator,data).render(),/核对凭证并恢复状态<\/button>/);
});

test('仅余隔离件时不再要求运营上架，报损复核和质检分别交给管理员及供应链',()=>{
 const data={...leg,stage:'shelf_pending',pendingShelfQty:0,items:[leg.items[1]],receivedQty:2000,sellableQty:1980};
 const supply=mount({role:'供应链'},data).render();
 assert.match(supply,/当前处理人<strong>供应链/);
 assert.match(supply,/处理隔离件/);
 assert.doesNotMatch(supply,/待运营上架|等待 供应链 处理/);
 assert.match(mount(operator,data).render(),/等待 供应链 处理/);
 const review={...data,items:[{...leg.items[1],writeoffRequest:{id:'R1',qty:20}}]};
 const admin=mount({role:'管理员'},review).render();
 assert.match(admin,/当前处理人<strong>管理员/);
 assert.match(admin,/复核报损/);
 assert.doesNotMatch(admin,/待运营上架|等待 管理员 处理/);
 assert.match(mount({role:'供应链'},review).render(),/等待 管理员 处理/);
});
