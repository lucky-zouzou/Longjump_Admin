import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as XLSX from "xlsx";
import { translateWholesale,wholesaleMoney,wholesalePreferenceKey,wholesaleLanguage } from "../lib/wholesale-i18n.mjs";
import { WHOLESALE_ID } from "../lib/wholesale-id.mjs";
import { wholesaleExportSheets,toWholesaleWorkbook,orderFinancials,monthlyReconciliation } from "../lib/wholesale-finance.mjs";

const order=()=>({customerReceipts:[],customerReceipt:{status:"待客户收货",pending:1,confirmed:0,total:1},id:"o1",order_no:"ID-WH-0001",business_date:"2026-08-01",customer_id:"c1",customer:{code:"001",name:"Toko Jakarta",contact:"Sari",phone:"081200000",city:"Jakarta",address:"Jl. Mawar 1"},sales_user_id:"sales1",creator_id:"sales1",sales_name:"Tommy",supply_user_id:"supply1",supply_name:"Budi",status:"partial",total_qty:5,total_amount:500000,payment_terms:"credit",invoice_required:1,invoiceStatus:"待开票",paymentStatus:"部分回款",outstanding:400000,paid:100000,invoiced:0,refundDue:0,files:[],items:[{id:"i1",sku:"BAG-01",name:"Tote",qty:5,unit_price:100000,shipped_qty:2,returned_qty:0,allocations:[{id:"a1",channel:"TikTok",qty:3,shipped_qty:2,released_qty:0,returned_qty:0}]}],shipments:[{id:"s1",shipment_no:"S001",business_date:"2026-08-31",warehouse:"Jakarta",carrier:"Courier",tracking_no:"0001",proofs:[],items:[{order_item_id:"i1",qty:2,amount:200000,allocations_json:"[]"}]}],entries:[{id:"e1",kind:"receipt",business_date:"2026-09-02",amount:100000,reference:"000bank",actor_id:"f1",actor_name:"Sari",note:"Payment confirmed"}],returns:[]});

test("语言切换只改变显示格式，保留IDR值及动态SKU；偏好按账号隔离",()=>{
  assert.equal(wholesaleMoney("zh",1250000),"IDR 1,250,000");assert.equal(wholesaleMoney("id",1250000),"IDR 1.250.000");
  assert.equal(translateWholesale("id","库存不足：需要7件，两个平台合计可用3件"),"Stok tidak cukup: diperlukan 7 unit, total tersedia di kedua platform 3 unit");
  assert.equal(translateWholesale("id","款式A发货超过剩余订单量"),"Jumlah pengiriman SKU 款式A melebihi sisa pesanan");
  assert.equal(translateWholesale("id","{0} · 剩余 {1} 件",["款式A",3]),"款式A · Tersisa 3 unit");
  assert.notEqual(wholesalePreferenceKey("sales1"),wholesalePreferenceKey("sales2"));assert.equal(wholesaleLanguage("id"),"id");assert.equal(wholesaleLanguage("unknown"),"zh");
});

test("中印尼Excel所有数值逐格一致，客户姓名SKU备注不被词典改写",()=>{
  const o=order();o.customer.name="财务";o.items[0].name="待退款";o.note="已回款";o.entries[0].note="回款";
  const snapshot={actor:{name:"管理员",role:"财务"},orders:[o]},before=JSON.stringify(snapshot),opts={mode:"all",month:"2026-08",asOfDate:"2026-09-12",exportedAt:"2026-09-12T00:00:00Z"};
  const zh=wholesaleExportSheets(snapshot,opts),id=wholesaleExportSheets(snapshot,{...opts,language:"id"});assert.equal(id.length,8);assert.equal(JSON.stringify(snapshot),before);
  for(let s=0;s<zh.length;s++){assert.equal(id[s].rows.length,zh[s].rows.length);assert.ok(id[s].name.length<=31);assert.ok(!/[\u3400-\u9fff]/.test(id[s].headers.join("")));for(let r=0;r<zh[s].rows.length;r++)for(let c=0;c<zh[s].rows[r].length;c++)if(typeof zh[s].rows[r][c]==="number")assert.equal(id[s].rows[r][c],zh[s].rows[r][c]);}
  const at=header=>id[0].rows[0][zh[0].headers.indexOf(header)];assert.equal(at("客户名称"),"财务");assert.equal(at("电话或WhatsApp"),"081200000");assert.equal(at("备注"),"已回款");assert.equal(at("当前履约状态"),"Dikirim sebagian");assert.equal(at("当前合同回款状态"),"Dibayar sebagian");
  assert.equal(id[7].rows.find((r,index)=>zh[7].rows[index][0]==="导出人员")[1],"管理员");
  const book=XLSX.read(XLSX.write(toWholesaleWorkbook(XLSX,id,"id"),{type:"buffer",bookType:"xlsx"}),{type:"buffer"});assert.equal(book.SheetNames[0],"Semua Pesanan");assert.equal(book.SheetNames.length,8);
  const monthly=wholesaleExportSheets(snapshot,{...opts,mode:"month",language:"id"});assert.equal(monthly[0].name,"Rekonsiliasi Bulanan");assert.equal(monthly[0].rows[0][zh[2].headers.indexOf("期末应收IDR")],200000);
});

// Render the actual TSX components with the real locale context, without a browser or server.
function compileComponent(file,extra="",overrides={}){
  const url=new URL(file,import.meta.url),require=createRequire(url),module={exports:{}};
  const source=readFileSync(url,"utf8")+extra;
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  new Function("require","module","exports",compiled)(name=>name.endsWith(".css")?{}:overrides[name]??(["./distribution-order-progress","./distribution-flow-summary","./offline-sales-compass","./dashboard-visuals","./interaction-feedback","./context-help"].includes(name)?compileComponent("../app/"+name.slice(2)+".tsx","",overrides):name==="./wholesale-workflow"?compileComponent("../app/wholesale-workflow.tsx","",overrides):name==="./sku-label"?compileComponent("../app/sku-label.tsx","",overrides):name==="./wholesale-customer-profiles"?compileComponent("../app/wholesale-customer-profiles.tsx","",overrides):name==="./distributor-link"?compileComponent("../app/distributor-link.tsx","",overrides):name==="./website-leads"?compileComponent("../app/website-leads.tsx","",overrides):name==="./wholesale-catalog"?compileComponent("../app/wholesale-catalog.tsx","",overrides):name==="./workspace-hooks"?compileComponent("../app/workspace-hooks.tsx","",overrides):name==="./wholesale-receipts"?compileComponent("../app/wholesale-receipts.tsx","",overrides):name==="./field-sales"?compileComponent("../app/field-sales.tsx","",overrides):name==="./wholesale-management-ui"?compileComponent("../app/wholesale-management-ui.tsx","",overrides):name==="./table-import"?compileComponent("../app/table-import.tsx","",overrides):require(name)),module,module.exports);
  return module.exports;
}
test("所有线下表单和对账组件使用印尼语渲染，选项值保持业务编码",()=>{
  const locale=compileComponent("../app/wholesale-language.tsx"),ui=compileComponent("../app/wholesale.tsx","\nexport {CustomerForm,CreateOrder,OrderDetail,PendingOrderRevision,ShipmentForm,FinanceForm,ReturnForm,FinanceReconciliation,Dashboard,ConsignmentPanel};",{"./wholesale-language":locale});
  const o=order();o.financial=orderFinancials(o);const data={actor:{id:"admin1",role:"管理员"},customers:[{...o.customer,id:"c1",sales_user_id:"sales1"}],users:[{id:"supply1",role:"供应链",name:"Budi"}],skus:[{sku:"BAG-01",name:"Tote"}],stock:[]};
  const common={data,order:o,busy:false,mutate:async()=>true,done:()=>{},close:()=>{},newCustomer:()=>{},refresh:async()=>{},notice:()=>{}},report=monthlyReconciliation([o],"2026-08","2026-09-12");
  const render=(Component,props,language="id")=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language,setLanguage:()=>{}}},React.createElement(Component,props)));
  for(const name of ["CustomerForm","CreateOrder","OrderDetail","PendingOrderRevision","ShipmentForm","FinanceForm","ReturnForm"]){const html=render(ui[name],common);assert.ok(!/[\u3400-\u9fff]/.test(html),`${name} still contains Chinese UI text`);}
  assert.ok(!/[\u3400-\u9fff]/.test(render(ui.FinanceReconciliation,{report,exporting:false,download:()=>{}})));
  const consignmentOrder={...o,sale_type:"consignment",consignmentSales:[]};
  for(const name of ["ConsignmentPanel","ReturnForm"]){const html=render(ui[name],{...common,order:consignmentOrder,editable:true});assert.ok(!/[\u3400-\u9fff]/.test(html),name+" contains Chinese");}
  const financeDetail=render(ui.OrderDetail,{...common,order:{...o,status:"pending",sale_type:"cash"},data:{...data,actor:{id:"finance1",role:"财务"}}});assert.ok(financeDetail.includes("Persetujuan keuangan"));assert.ok(financeDetail.includes("Setujui"));
  const form=render(ui.CreateOrder,common);assert.ok(form.includes('value="cash"'));assert.ok(form.includes('value="consignment"'));assert.ok(form.includes('value="false"'));assert.ok(form.includes("Bayar sebelum pengiriman"));assert.ok(render(ui.CreateOrder,common,"zh").includes("先款后货"));
});

test("所有显式界面翻译键都有印尼语文案",()=>{
  for(const file of ["../app/distributor-link.tsx","../app/wholesale-catalog.tsx","../app/wholesale-receipts.tsx","../app/wholesale.tsx","../app/control-tower.tsx","../app/wholesale-management-ui.tsx"]){const source=ts.createSourceFile(file,readFileSync(new URL(file,import.meta.url),"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
    const walk=node=>{if(ts.isCallExpression(node)&&["t","shellT"].includes(node.expression.getText(source))&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0]))assert.ok(Object.hasOwn(WHOLESALE_ID,node.arguments[0].text),node.arguments[0].text);ts.forEachChild(node,walk);};walk(source);
  }
});

test("审批失败在订单操作区显示可聚焦红色提示，批准成功显示下一步，中印尼均完整翻译",()=>{
  const locale=compileComponent("../app/wholesale-language.tsx"),ui=compileComponent("../app/wholesale.tsx","\nexport {OrderDetail};",{"./wholesale-language":locale});
  const o=order();o.status="pending";o.financial=orderFinancials(o);
  const error="SKU BAG-A 库存不足：申请3件，印尼 TikTok 可用0件，Shopee 可用0件，缺少3件。整单未批准，未新增库存预留。";
  const common={order:o,data:{actor:{id:"admin1",role:"管理员"},users:[{id:"supply1",role:"供应链",name:"Budi"}]},busy:false,mutate:async()=>false,close:()=>{},refresh:async()=>{},notice:()=>{}};
  const render=(language,kind,message)=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language,setLanguage:()=>{}}},React.createElement(ui.OrderDetail,{...common,feedback:{orderId:o.id,kind,message}})));
  const zh=render("zh","error",error);
  assert.ok(zh.includes('tabindex="-1" class="wh-order-feedback error" role="alert"'));
  assert.ok(zh.includes(error));assert.ok(zh.indexOf(error)<zh.indexOf("批准并锁库存"));
  const id=render("id","error",error);assert.ok(id.includes("Stok SKU BAG-A tidak cukup"));assert.ok(id.includes("kurang 3 unit"));assert.ok(!/[\u3400-\u9fff]/.test(id));
  o.status="approved";
  const success=render("id","success","审批通过，已锁定库存。订单已进入待打包，等待供应链处理。");
  assert.ok(success.includes('class="wh-order-feedback success" role="status"'));assert.ok(success.includes("menunggu pengemasan"));
});

test('库存目录、核价、特批表单使用真实印尼语渲染，销售端没有成本编辑入口',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx'),ui=compileComponent('../app/wholesale-catalog.tsx','\nexport {PriceEditor,PriceRequestForm,PriceDecision};',{'./wholesale-language':locale});
 const product={sku:'TEST-A',name:'TEST-ONLY Bag',active:true,onHand:20,reserved:3,available:17,pending:0,quarantine:0,stockStatus:'ready',price:{version:1,status:'published',standardPrice:100000,minimumPrice:96000,validUntil:'2099-01-01'}},data={actor:{id:'s',role:'销售'},customers:[{id:'c',name:'Test customer',sales_user_id:'s'}],catalog:{products:[product],totals:{available:17,stocked:1,unverified:0,priced:1},requests:[],canManage:false,asOf:'2026-10-27T00:00:00Z'}};
 const render=(C,props)=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language:'id',setLanguage:()=>{}}},React.createElement(C,props)));
 const common={data,busy:false,mutate:async()=>true,close:()=>{},startOrder:()=>{}};
 const html=render(ui.default,common);assert.ok(!html.includes('Kelola harga'));assert.ok(html.includes('17'));assert.ok(!/[\u3400-\u9fff]/.test(html));
 for(const [C,props] of [[ui.PriceEditor,{product:{...product,costBasis:{unitCny:8,referenceUnitIdr:17250,basis:'purchase_freight'},variants:[{...product,sku:'TEST-B'}]},history:[]}],[ui.PriceRequestForm,{sku:'TEST-A'}],[ui.PriceDecision,{product,request:{id:'r',sku:'TEST-A',customer_name:'TEST',qty:2,requested_price:90000,requested_reason:'TEST'}}]])assert.ok(!/[\u3400-\u9fff]/.test(render(C,{...common,...props})));
});

test("新版印尼流程各岗位操作完整双语，正式指令与付款确认单分开",()=>{
 const locale=compileComponent("../app/wholesale-language.tsx"),ui=compileComponent("../app/wholesale-workflow.tsx","",{"./wholesale-language":locale});
 const o=order();o.approved_at="2026-08-01T00:00:00Z";o.workflow={mode:"credit",phase:"supply_review",contractReference:"TEST-CONTRACT",releaseReason:"",releaseInstruction:{no:"ID-123456-OUT-01"}};o.capabilities={review:true,customerConfirm:true,release:true,assignWarehouse:true,pack:true,returnToSales:true,resubmit:true};
 const props={order:o,data:{actor:{id:"u1",role:"供应链"},users:[{id:"u1",name:"Budi",role:"供应链"}],skus:[{sku:"BAG-01"}]},busy:false,mutate:async()=>true,refresh:async()=>{},notice:()=>{}};
 for(const language of ["zh","id"]){const html=renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language,setLanguage:()=>{}}},React.createElement(ui.default,props)));assert.ok(html.includes("mode=confirmation"));assert.ok(html.includes("mode=instruction"));if(language==="id")assert.ok(!/[\u3400-\u9fff]/.test(html),html.match(/[\u3400-\u9fff][^<]*/g)?.join(" | "));}
});

test('新版取消入口遵守后台岗位及履约边界，已收款提示人工核对退款',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx'),ui=compileComponent('../app/wholesale-workflow.tsx','',{'./wholesale-language':locale});
 for(const [role,status,cancel,remainder] of [['管理员','pending',true,false],['财务','pending',true,false],['销售','pending',true,false],['运营','pending',true,false],['供应链','pending',false,false],['管理员','approved',true,false],['财务','approved',false,false],['销售','approved',false,false],['管理员','partial',false,true],['财务','partial',false,true],['供应链','partial',false,false],['销售','partial',false,false],['管理员','completed',false,false]]){
  const o=order();o.status=status;o.items[0].shipped_qty=['partial','completed'].includes(status)?2:0;o.workflow={mode:'credit',phase:status};o.capabilities={};
  const props={order:o,data:{actor:{id:'reviewer',role},users:[],skus:[]},busy:false,mutate:async()=>true,refresh:async()=>{},notice:()=>{}};
  const render=language=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language,setLanguage:()=>{}}},React.createElement(ui.default,props)));
  const zh=render('zh');assert.equal(zh.includes('取消整单并释放预留'),cancel,role+'/'+status);assert.equal(zh.includes('取消未发余量并结单'),remainder,role+'/'+status);
  if(cancel||remainder){assert.ok(zh.includes('此操作不会自动退款'));assert.ok(zh.includes('minLength="4"'));}
  assert.doesNotMatch(render('id'),/[\u3400-\u9fff]/,role+'/'+status);
 }
});

test('退回重提表单不继承已使用的特批编号，并明确重新核价',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');let initializedItems;
 const observedReact={...React,useState:initial=>{const value=React.useState(initial);if(Array.isArray(value[0])&&value[0][0]?.sku)initializedItems=value[0];return value;}};
 const ui=compileComponent('../app/wholesale-workflow.tsx','',{'./wholesale-language':locale,react:observedReact}),o=order();o.status='rejected';o.items[0].price_request_id='used-special-price';o.workflow={mode:'prepaid',phase:'rejected'};o.capabilities={resubmit:true};
 const props={order:o,data:{actor:{id:'sales1',role:'销售'},users:[],skus:[{sku:'BAG-01'}]},busy:false,mutate:async()=>true,refresh:async()=>{},notice:()=>{}};
 const html=renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language:'zh',setLanguage:()=>{}}},React.createElement(ui.default,props)));
 assert.equal(initializedItems[0].priceRequestId,'');assert.equal(initializedItems[0].unitPrice,'100000');assert.equal(o.items[0].price_request_id,'used-special-price');assert.ok(html.includes('重提按当前报价重新审核'));
});
