import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import React from 'react';
import * as runtime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';

const source=new URL('../app/transport-import.tsx',import.meta.url);
const require=createRequire(source);
const script=ts.transpileModule(readFileSync(source,'utf8')+'\nexport {downloadReference};',{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
}).outputText;
const compile=new Function('require','exports','fetch',script);
const rows=[3,6].map((n,i)=>({_row:n,sku:i?'H028-2-BLACK-M':'H001-2-BLACK-M',orderRef:'P00-1',site:'马来西亚',
 channel:'Shopee',warehouseName:'马来虾皮发货仓',packingNo:'PL-2026-12-055',qty:210}));
const proposed=[{orderRef:'PO-004',available:500,quota:240},{orderRef:'PO-005',available:250,quota:250}];
const issues={ok:false,errors:[
 {row:0,message:'核对全部明细'},
 {row:3,message:'核对采购单',owner:'供应链',page:'fulfillment',orders:proposed.slice(0,1),warehouses:['马来虾皮到货仓']},
 {row:3,message:'核对装箱单',packingNos:['PL-004']},
 {row:6,message:'核对单据',page:'batches',orders:proposed,packingNos:['PL-005']}
]};
const checked=lines=>({ok:true,errors:[],rows:lines.map(r=>({...r,warehouseId:'warehouse-1',itemId:'item-1'})),sourceKey:'checked-key',totalQty:420});
const pending={id:'req-1',batchNo:'B-123',status:'pending',submittedBy:'供应链',carrierName:'承运商甲',shippedDate:'2025-05-01',
 packingNo:rows[0].packingNo,rows,totalQty:420,evidenceRef:'OUT-1',reason:'线下已发货',canReview:false,canWithdraw:true};

// Capture real component event handlers and effects across simulated UI renders.
async function mount({responses=[],requests=[],initialReview=false,initialReviewId,role='供应链',outcome}={}){
 const nodes=[],slots=[],effects=[],api=[],writes=[],created=[],ui={};
 let cursor=0;
 const remember=create=>{
  const n=cursor++;
  if(!(n in slots))slots[n]=create();
  return slots[n];
 };
 const capture=jsx=>(tag,props,...rest)=>{nodes.push({tag,...props});return jsx(tag,props,...rest);};
 const TableImport=()=>null;
 const imports={
  './sku-label':{default:({sku})=>sku},'./workspace-hooks':{useDirtyGuard:()=>()=>true},
  './dispatch-notice-import':{default:()=>null},'./table-import':{default:TableImport},'./transport-import.css':{},
  'react/jsx-runtime':{...runtime,jsx:capture(runtime.jsx),jsxs:capture(runtime.jsxs)},
  react:{...React,
   useRef:initial=>remember(()=>({current:initial})),
   useState(initial){
    const ref=remember(()=>({value:typeof initial==='function'?initial():initial}));
    return [ref.value,v=>{ref.value=typeof v==='function'?v(ref.value):v;}];
   },
   useEffect(callback,deps){
    const ref=remember(()=>({}));
    if(!ref.deps||deps.some((d,i)=>d!==ref.deps[i])){ref.deps=deps;effects.push(callback);}
   }
  }
 };
 compile(name=>imports[name]??require(name),ui,async(url,options)=>{
  if(url==='/api/factory-documents?mode=transport')return Response.json({orders:[],warehouses:[],notices:[],carriers:[{name:'承运商甲'}]});
  const payload=JSON.parse(options.body);api.push(payload);
  if(payload.action==='listOfflineTransport')return Response.json({requests});
  const response=responses.shift();
  if(response instanceof Error)throw response;
  return Response.json(typeof response==='function'?response(payload.rows):response);
 });
 const props={busy:false,initialReview,initialReviewId,role,onClose(){},onCreated:id=>created.push(id),act:async(action,body,success,fail)=>{
  writes.push({action,body});
  return outcome?outcome(fail):{batchId:'main-1'};
 }};
 function render(){
  cursor=0;nodes.length=0;
  const html=renderToStaticMarkup(React.createElement(ui.default,props));
  for(const effect of effects.splice(0))effect();
  return html;
 }
 async function flush(){
  render();await new Promise(resolve=>setImmediate(resolve));return render();
 }
 const button=text=>nodes.find(n=>n.tag==='button'&&React.Children.toArray(n.children).join('').includes(text));
 const field=text=>nodes.find(n=>n.tag==='label'&&React.Children.toArray(n.children)[0]===text)?.children[1].props;
 const cell=text=>nodes.find(n=>n['aria-label']===text);
 const edit=(control,value)=>{assert.ok(control&&!control.disabled);control.onChange({target:{value}});return render();};
 const click=async text=>{assert.ok(button(text)&&!button(text).disabled,text);await button(text).onClick();return flush();};
 const upload=async()=>{const input=nodes.find(n=>n.tag===TableImport);assert.ok(input);await input.onApply(rows,{fileName:'海运.xlsx'});return flush();};
 const submit=async()=>{nodes.find(n=>n.tag==='form').onSubmit({preventDefault(){}});return flush();};
 await flush();
 return {api,writes,created,render,button,click,cell,field,edit,upload,submit};
}

test('按原 Excel 行号合并问题，唯一建议须主动应用，多候选须选择，重新匹配后仅提交原始字段',async()=>{
 const u=await mount({responses:[issues,checked]});
 const problem=await u.upload();
 assert.match(problem,/海运.xlsx/);
 assert.doesNotMatch(problem,/第 0 行/);
 assert.match(problem,/处理人 供应链/);
 assert.match(problem,/\?page=fulfillment/);
 assert.match(problem,/\?page=batches/);
 assert.equal(u.api[0].mode,'standard');
 assert.deepEqual(u.api[0].rows,rows);
 assert.equal(u.cell('第 3 行采购订单号').value,'P00-1');
 await u.click('应用唯一建议');
 assert.equal(u.cell('第 3 行采购订单号').value,'PO-004');
 assert.equal(u.cell('第 3 行装箱单号').value,'PL-004');
 assert.equal(u.cell('第 3 行目的仓').value,'马来虾皮到货仓');
 assert.equal(u.cell('第 6 行采购订单号').value,'P00-1');
 assert.equal(u.api.length,1);
 assert.equal(u.writes.length,0);
 u.edit(u.cell('第 6 行采购订单号'),'PO-005');
 const ready=await u.click('重新匹配');
 assert.match(ready,/2 张采购单 · 2 行 · 共 420 件/);
 assert.match(ready,/PO-004<\/strong> · 1 行 · 210 件/);
 assert.match(ready,/PO-005<\/strong> · 1 行 · 210 件/);
 assert.match(ready,/P00-1 → PO-004/);
 assert.equal(u.api.length,2);
 assert.equal(u.writes.length,0);
 assert.ok(u.button('确认生成海运批次').disabled);
 u.edit(u.field('海运主批次号'),'B-123');
 u.edit(u.field('承运商'),'承运商甲');
 await u.submit();
 assert.equal(u.writes.length,1);
 const [{action,body}]=u.writes;
 assert.equal(action,'importTransportBatch');
 assert.equal(body.sourceKey,'checked-key');
 assert.deepEqual(body.rows,u.api[1].rows);
 assert.deepEqual(body.rows.map(r=>r._row),[3,6]);
 assert.ok(!('warehouseId' in body.rows[0]));
 assert.ok(!('shippedDate' in body));
 assert.deepEqual(u.created,['main-1']);
});

test('切换线下路径使常规预览失效，重用原始明细，核对凭据、原因和日期后只送审',async()=>{
 const u=await mount({responses:[checked,checked],requests:[pending]});
 await u.upload();
 await u.click('线下已发货补录');
 assert.equal(u.button('确认生成海运批次'),undefined);
 await u.click('重新匹配');
 assert.deepEqual(u.api[1],{action:'previewTransportImport',mode:'offline',rows});
 u.edit(u.field('海运主批次号'),'B-123');
 u.edit(u.field('承运商'),'承运商甲');
 u.edit(u.field('实际发货日'),'2999-12-31');
 u.edit(u.field('发货凭据编号'),'OUT-1');
 u.edit(u.field('补录原因'),'线下已发货');
 assert.ok(u.button('提交补录审核').disabled);
 await u.submit();
 assert.equal(u.writes.length,0);
 u.edit(u.field('实际发货日'),'2025-05-01');
 assert.ok(!u.button('提交补录审核').disabled);
 await u.submit();
 assert.equal(u.writes.length,1);
 assert.deepEqual(u.writes[0],{action:'submitOfflineTransport',body:{batchNo:'B-123',carrierName:'承运商甲',containerNo:'',billNo:'',rows,
  sourceKey:'checked-key',shippedDate:'2025-05-01',evidenceRef:'OUT-1',reason:'线下已发货'}});
 assert.equal(u.api.at(-1).action,'listOfflineTransport');
 assert.match(u.render(),/待其他管理员审核/);
 assert.deepEqual(u.created,[]);
});

test('预览请求失败和提交失效时不丢文件，禁止沿用旧匹配结果，重新匹配后保留批次字段',async()=>{
 const u=await mount({responses:[new Error('接口超时'),checked,checked],outcome:fail=>{fail('份额已变化');return null;}});
 assert.match(await u.upload(),/接口超时/);
 await u.click('重新匹配');
 u.edit(u.field('海运主批次号'),'B-123');
 u.edit(u.field('承运商'),'承运商甲');
 assert.match(await u.submit(),/份额已变化/);
 assert.equal(u.button('确认生成海运批次'),undefined);
 await u.click('重新匹配');
 assert.deepEqual(u.api.at(-1).rows,rows);
 assert.equal(u.field('海运主批次号').value,'B-123');
 assert.equal(u.writes.length,1);
});

test('申请人不能自审，撤回须明确确认',async()=>{
 const u=await mount({initialReview:true,initialReviewId:pending.id,role:'管理员',requests:[pending]});
 assert.match(u.render(),/<details class="ti-request" open=""/);
 assert.equal(u.button('批准并生成海运批次'),undefined);
 await u.click('撤回申请');
 assert.equal(u.writes.length,0);
 await u.submit();
 assert.deepEqual(u.writes,[{action:'reviewOfflineTransport',body:{id:pending.id,decision:'withdraw',reviewNote:''}}]);
});
for(const [decision,label] of [['approve','批准并生成海运批次'],['reject','退回补录']]){
 test('管理员'+label+'须填写审核意见并确认，完成后刷新记录',async()=>{
  const u=await mount({initialReview:true,initialReviewId:pending.id,role:'管理员',requests:[{...pending,canReview:true,canWithdraw:false}]});
  assert.equal(u.button('撤回申请'),undefined);
  await u.click(label);
  assert.ok(u.button('确认'+label).disabled);
  await u.submit();
  assert.equal(u.writes.length,0);
  u.edit(u.field('审核意见（至少 4 个字）'),'已核对原始凭证');
  await u.submit();
  assert.deepEqual(u.writes,[{action:'reviewOfflineTransport',body:{id:pending.id,decision,reviewNote:'已核对原始凭证'}}]);
  assert.equal(u.api.filter(p=>p.action==='listOfflineTransport').length,2);
 });
}

test('参考表只导出未转运的已复核清单，同一单分装的 SKU 汇总后能按海运格式重新读取',async()=>{
 const X=require('xlsx'),ui={};
 const {readImportSheet}=await import('../lib/tabular-import.mjs');
 let book;
 compile(name=>name==='xlsx'?{...X,writeFile:value=>{book=value;}}:name.startsWith('./')?{}:require(name),ui);
 const notice={order_ref:'PO-001',status:'confirmed',approval_status:'approved',packing_no:'PL-001',site:'马来西亚',channel:'Shopee',warehouse_id:'WH',
  items:[{itemId:'item-01',sku:'BAG-A'}],packing:{rows:[{itemId:'item-01',qty:100},{itemId:'item-01',qty:110}]}};
 const notices=[notice,{...notice,packing_no:'PL-002'},{...notice,packing_no:'PL-003',transport_batch_id:'sent'},{...notice,packing_no:'PL-004',approval_status:'pending'}];
 await ui.downloadReference({orders:[],warehouses:[{id:'WH',name:'马来虾皮到货仓'}],notices});
 const sheet=readImportSheet(X,'transport',book,'已复核装箱');
 assert.deepEqual(sheet.errors,[]);
 assert.deepEqual(sheet.rows.map(r=>[r.packingNo,r.sku,r.qty]),[['PL-001','BAG-A',210],['PL-002','BAG-A',210]]);
});
