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
  const url=new URL(file,import.meta.url),require=createRequire(url),compiledModule={exports:{}};
  const source=readFileSync(url,"utf8")+extra;
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  new Function("require","module","exports",compiled)(name=>name.endsWith(".css")?{}:overrides[name]??(["./document-tools","./wholesale-order-stock","./wholesale-fx-bulk","./wholesale-quote","./wholesale-transfer","./outbound-fields","./distribution-order-progress","./distribution-flow-summary","./offline-sales-compass","./dashboard-visuals","./interaction-feedback","./context-help"].includes(name)?compileComponent("../app/"+name.slice(2)+".tsx","",overrides):name==="./wholesale-workflow"?compileComponent("../app/wholesale-workflow.tsx","",overrides):name==="./sku-label"?compileComponent("../app/sku-label.tsx","",overrides):name==="./wholesale-customer-profiles"?compileComponent("../app/wholesale-customer-profiles.tsx","",overrides):name==="./distributor-link"?compileComponent("../app/distributor-link.tsx","",overrides):name==="./website-leads"?compileComponent("../app/website-leads.tsx","",overrides):name==="./wholesale-catalog"?compileComponent("../app/wholesale-catalog.tsx","",overrides):name==="./workspace-hooks"?compileComponent("../app/workspace-hooks.tsx","",overrides):name==="./wholesale-receipts"?compileComponent("../app/wholesale-receipts.tsx","",overrides):name==="./field-sales"?compileComponent("../app/field-sales.tsx","",overrides):name==="./wholesale-management-ui"?compileComponent("../app/wholesale-management-ui.tsx","",overrides):name==="./table-import"?compileComponent("../app/table-import.tsx","",overrides):require(name)),compiledModule,compiledModule.exports);
  return compiledModule.exports;
}
test("询盘入口独立读取，不轮询批发全量，打开原单时复核可见范围",async t=>{
 const requests=[],timers=[],effects=[],moves=[];
 let cleanups=[];
 const locale=compileComponent("../app/wholesale-language.tsx");
 let leads;
 t.mock.method(globalThis,"fetch",async url=>{
   requests.push(url);
   return Response.json({orders:[{id:"own"}]});
 });
 const ui=compileComponent("../app/wholesale.tsx","",{
   react:{...React,useEffect:effect=>effects.push(effect)},
   "./wholesale-language":locale,
   "./workspace-hooks":{useDirtyGuard:()=>()=>true,useVisibleRefresh:(_load,_delay,enabled)=>timers.push(enabled)},
   "./website-leads":props=>{leads=props;return "lead-queue";},
 });
 const keyFor=actor=>ui.default({actor}).key;
 const current={id:"sales-a",role:"销售",site:"印尼"};
 assert.equal(keyFor(current),keyFor({...current,name:"销售甲"}));
 for(const change of [{id:"sales-b"},{role:"财务"},{site:"马来西亚"},{channel:"TikTok"}])
   assert.notEqual(keyFor(current),keyFor({...current,...change}));
 function render(actor,view="leads"){
   const html=renderToStaticMarkup(React.createElement(ui.default,{
     actor,route:{view,month:"2026-08"},navigate:next=>{moves.push(next);return true;},
   }));
   cleanups=effects.splice(0).map(effect=>effect()).filter(cleanup=>typeof cleanup==="function");
   return html;
 }
 assert.doesNotMatch(render({role:"财务"}),/lead-queue/);
 assert.doesNotMatch(render({role:"运营",site:"马来西亚"}),/lead-queue/);
 assert.match(render({role:"销售",site:"印尼"}),/lead-queue/);
 assert.equal(leads.actor.role,"销售");
 assert.deepEqual(timers,[false,false,false]);assert.deepEqual(requests,[]);
 await assert.rejects(leads.onOpenOrder("other"),/订单不可访问/);
 assert.deepEqual(moves,[]);
 await leads.onOpenOrder("own");
 await leads.onOrder({id:"lead-1",customer_id:"c1",external_id:"LJ-1"});
 assert.deepEqual(moves,[{view:"orders",entity:"own"},{view:"orders",entity:""}]);
 assert.deepEqual(requests,Array(3).fill("/api/wholesale?month=2026-08"));
 const delayed=leads.onOpenOrder("own");
 for(const cleanup of cleanups)cleanup();
 await delayed;
 assert.equal(moves.length,2,"切换账号前发起的原单读取不能触发新账号跳转");
 assert.match(render({role:"管理员"},"orders"),/正在读取批发订单/);
 assert.equal(timers.at(-1),true);assert.equal(requests.length,5);
 for(const actor of [{role:"销售"},{role:"销售",site:"马来西亚"},{role:"运营",site:"印尼"}]){
   const html=render(actor,"field");
   assert.doesNotMatch(html,/外勤与贡献/);
   assert.match(html,/当前账号没有执行此操作的权限/);
   assert.equal(timers.at(-1),false);
 }
 for(const actor of [{role:"管理员"},{role:"供应链"},{role:"财务"},current]){
   assert.match(render(actor,"leads"),/外勤与贡献/);
 }
 assert.equal(requests.length,5,"未授权外勤旧链接不读取批发台账或外勤记录");
});
test("网站询盘按负责人和角色打开对应操作，分销申请沿用独立入口",()=>{
 const locale=compileComponent("../app/wholesale-language.tsx");
 const ui=compileComponent("../app/website-leads.tsx","\nexport {LeadDetail};",{"./wholesale-language":locale});
 const detail={id:"lead",source:"loongjump-website",external_id:"LJ-01",status:"new",business_kind:"wholesale",country:"印尼",
  profile:{name:"Kirana",phone:"0810000000"},sourceData:{details:{items:[{name:"Tas",quantity:3}]},assignee:{}}};
 const render=(role,language,patch,sourceMode="website")=>renderToStaticMarkup(
  React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language,setLanguage:()=>{}}},
   React.createElement(patch?ui.LeadDetail:ui.default,{actor:{role},sourceMode,data:{detail:{...detail,...patch},events:[],users:[],related:[],orders:[],customers:[]}})));
 const pool=render("管理员","zh",{owner_id:"old",owner_active:0});
 assert.match(pool,/保存负责人/);assert.match(pool,/Tas × 3/);assert.doesNotMatch(pool,/保存跟进/);
 const staff=render("销售","id",{owner_id:"alice",owner_name:"Alice",owner_active:1});
 assert.match(staff,/Simpan tindak lanjut/);assert.doesNotMatch(staff,/Penugasan|Simpan penanggung jawab/);
 assert.match(render("管理员","zh",{customer_id:"c1",status:"converted"}),/创建线下出库申请/);
 const list=render("销售","zh");assert.match(list,/到期跟进/);assert.doesNotMatch(list,/待分配|从左侧选择|分销申请/);
 assert.match(render("管理员","zh"),/待分配/);
 const app=render("管理员","id",null,"applications");
 assert.match(app,/Salin tautan pendaftaran/);assert.match(app,/Menunggu tinjauan/);
});
test("所有线下表单和对账组件使用印尼语渲染，选项值保持业务编码",()=>{
  const locale=compileComponent("../app/wholesale-language.tsx"),ui=compileComponent("../app/wholesale.tsx","\nexport {CustomerForm,CreateOrder,OrderDetail,PendingOrderRevision,ShipmentForm,FinanceForm,ReturnForm,FinanceReconciliation,Dashboard,ConsignmentPanel};",{"./wholesale-language":locale});
  const o=order();o.financial=orderFinancials(o);const data={actor:{id:"admin1",role:"管理员"},customers:[{...o.customer,id:"c1",sales_user_id:"sales1"}],users:[{id:"supply1",role:"供应链",name:"Budi"}],skus:[{sku:"BAG-01",name:"Tote"}],stock:[]};
  const common={data,order:o,busy:false,mutate:async()=>true,done:()=>{},close:()=>{},newCustomer:()=>{},refresh:async()=>{},notice:()=>{}},report=monthlyReconciliation([o],"2026-08","2026-09-12");
  const render=(Component,props,language="id")=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language,setLanguage:()=>{}}},React.createElement(Component,props)));
  for(const name of ["CustomerForm","CreateOrder","OrderDetail","PendingOrderRevision","ShipmentForm","FinanceForm","ReturnForm"]){const html=render(ui[name],common);assert.ok(!/[\u3400-\u9fff]/.test(html),`${name} still contains Chinese UI text`);}
  assert.ok(!/[\u3400-\u9fff]/.test(render(ui.FinanceReconciliation,{report,exporting:false,download:()=>{}})));
  const returned={...o,payable:300000,outstanding:0,invoiced:400000,refundDue:200000};
  const refund=render(ui.FinanceForm,{...common,order:returned});
  assert.match(refund,/value="refund" selected/);assert.match(refund,/value="200000"/);
  const invoice=render(ui.FinanceForm,{...common,order:{...returned,refundDue:0}});
  assert.match(invoice,/value="invoice_void" selected/);assert.match(invoice,/value="100000"/);
  assert.doesNotMatch(invoice,/value="400000"/);
  const consignmentOrder={...o,sale_type:"consignment",consignmentSales:[]};
  for(const name of ["ConsignmentPanel","ReturnForm"]){const html=render(ui[name],{...common,order:consignmentOrder,editable:true});assert.ok(!/[\u3400-\u9fff]/.test(html),name+" contains Chinese");}
  const financeDetail=render(ui.OrderDetail,{...common,order:{...o,status:"pending",sale_type:"cash"},data:{...data,actor:{id:"finance1",role:"财务"}}});assert.ok(financeDetail.includes("Persetujuan keuangan"));assert.ok(financeDetail.includes("Setujui"));
  const form=render(ui.CreateOrder,common);assert.ok(form.includes('value="cash"'));assert.ok(form.includes('value="consignment"'));assert.ok(form.includes('value="false"'));assert.ok(form.includes("Bayar sebelum pengiriman"));assert.ok(render(ui.CreateOrder,common,"zh").includes("先款后货"));
});

test("所有显式界面翻译键都有印尼语文案",()=>{
  for(const file of ["../app/wholesale-fx-bulk.tsx","../app/wholesale-quote.tsx","../app/wholesale-transfer.tsx","../app/outbound-fields.tsx","../app/distributor-link.tsx","../app/wholesale-catalog.tsx","../app/wholesale-receipts.tsx","../app/wholesale.tsx","../app/control-tower.tsx","../app/wholesale-management-ui.tsx"]){const source=ts.createSourceFile(file,readFileSync(new URL(file,import.meta.url),"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
    const walk=node=>{if(ts.isCallExpression(node)&&["t","shellT"].includes(node.expression.getText(source))&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0]))assert.ok(Object.hasOwn(WHOLESALE_ID,node.arguments[0].text),node.arguments[0].text);ts.forEachChild(node,walk);};walk(source);
  }
});

test("原单按同一明细、凭证、行号双语标注历史重复，分批和空凭证不误报，记录不变",()=>{
 const locale=compileComponent("../app/wholesale-language.tsx"),ui=compileComponent("../app/wholesale.tsx","",{"./wholesale-language":locale});
 const o=order(),base={order_item_id:"i1",business_date:"2026-08-31",qty:1,amount:100000,reason:"TEST"};
 o.returns=[
   {...base,id:"a",proof_ref:"ＯＦＦ－０１"},
   {...base,id:"b",proof_ref:"off - 01",qty:2,amount:200000},
   {...base,id:"c",proof_ref:"OFF-01",proof_key:"OFF-01",proof_line:2},
   {...base,id:"d",proof_ref:"OFF-01",order_item_id:"i2"},
   {...base,id:"e",proof_ref:""},{...base,id:"f",proof_ref:" "},
   {...base,id:"g",proof_ref:"LJ002"},{...base,id:"h",proof_ref:"lj002",proof_key:"LJ002",proof_line:1}
 ];
 o.financial=orderFinancials(o);
 const before=JSON.stringify(o);
 for(const [language,label] of [["zh","疑似重复，请核对原件"],["id","Kemungkinan duplikat. Periksa bukti asli."]]){
   const props={order:o,data:{actor:{id:"sales1",role:"销售"},users:[]},busy:false};
   const html=renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language}},React.createElement(ui.OrderDetail,props)));
   const rows=html.split("</tr>").filter(row=>row.includes("TEST"));
   assert.deepEqual(rows.map(row=>row.includes(label)),[true,true,false,false,false,false,true,true]);
   assert.equal(JSON.stringify(o),before);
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
 assert.match(html,/Pilih TEST-A untuk penawaran pelanggan/);
 assert.match(html,/Excel dengan foto/);
 assert.match(html,/Penawaran JPG/);
 assert.match(html,/Ekspor penawaran \(0\)/);
 assert.doesNotMatch(render(ui.default,{...common,data:{...data,actor:{id:'supply',role:'供应链'}}}),/Ekspor penawaran/);
 for(const [C,props] of [[ui.PriceEditor,{product:{...product,costBasis:{unitCny:8,referenceUnitIdr:17250,basis:'purchase_freight'},variants:[{...product,sku:'TEST-B'}]},history:[]}],[ui.PriceRequestForm,{sku:'TEST-A'}],[ui.PriceDecision,{product,request:{id:'r',sku:'TEST-A',customer_name:'TEST',qty:2,requested_price:90000,requested_reason:'TEST'}}]])assert.ok(!/[\u3400-\u9fff]/.test(render(C,{...common,...props})));
});

test('中印尼销售目录只展示有效批发价，未发布、过期、停用和跨日失效仍可申请特批',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');
 const {default:Catalog}=compileComponent('../app/wholesale-catalog.tsx','',{'./wholesale-language':locale});
 const valid={version:2,status:'published',standardPrice:149900,minimumPrice:137000,validUntil:'2099-12-31'};
 const cases=[
   ['TEST-VALID',valid],
   ['TEST-LONG',{...valid,longTerm:true,validUntil:null}],
   ['TEST-NEW',{version:0,status:'unpriced',standardPrice:null,minimumPrice:null,validUntil:null},'尚未发布批发价','Harga grosir belum diterbitkan'],
   ['TEST-EXPIRED',{...valid,status:'expired',validUntil:'2020-01-01'},'报价已过期','Harga kedaluwarsa'],
   ['TEST-WITHDRAWN',{...valid,status:'withdrawn'},'报价已停用','Harga dinonaktifkan'],
   ['TEST-STALE',{...valid,validUntil:'2020-01-01'},'报价已过期','Harga kedaluwarsa']
 ];
 const products=cases.map(([sku,price])=>({sku,price,name:'Bag',active:true,onHand:1,reserved:0,available:1,pending:0,quarantine:0,stockStatus:'ready'}));
 const data={actor:{id:'s',role:'销售'},catalog:{products,totals:{available:5,stocked:5,unverified:0,priced:1},requests:[],canManage:false,asOf:'2026-12-15T00:00:00Z'}};
 for(const language of ['zh','id']){
   const html=renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language}},React.createElement(Catalog,{data,busy:false})));
   assert.ok(/<option\b[^>]*value="priced"/.test(html),'仅看有效报价');
   assert.ok(html.includes(translateWholesale(language,'请联系财务核价')));
   assert.ok(html.includes(translateWholesale(language,'有效至 {0}',[valid.validUntil])));
   if(language==='id')assert.doesNotMatch(html,/[\u3400-\u9fff]/);
   const rows=html.match(/<tr\b[^>]*>.*?<\/tr>/gs)??[];
   for(const [sku,,zh,id] of cases){
     const row=rows.find(r=>r.includes(sku)),blocked=!['TEST-VALID','TEST-LONG'].includes(sku);
     assert.ok(row,sku);
     if(sku==='TEST-LONG')assert.ok(row.includes(translateWholesale(language,'长期有效')));
     if(blocked){
       assert.ok(row.includes(language==='id'?id:zh),sku);
       assert.doesNotMatch(row,/IDR\s*[\d.,]+/,sku);
     }else{
       for(const amount of [valid.standardPrice,valid.minimumPrice])assert.ok(row.includes(wholesaleMoney(language,amount)),sku);
     }
     const checkbox=row.match(/<input\b[^>]*type="checkbox"[^>]*>/)?.[0];
     assert.ok(checkbox,sku);
     assert.equal(checkbox.includes('disabled'),blocked,sku);
     for(const action of ['按报价申请出库','申请特批价格']){
       const button=(row.match(/<button\b[^>]*>.*?<\/button>/gs)??[]).find(b=>b.includes(translateWholesale(language,action)));
       assert.ok(button,sku+' '+action);
       assert.equal(button.includes('disabled'),blocked&&action==='按报价申请出库',sku+' '+action);
     }
   }
 }
});

test('有货无有效报价入口仅向核价人汇总可接单库存，覆盖目录外商品，不把缺库存或正常报价算入',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');
 const {default:Catalog}=compileComponent('../app/wholesale-catalog.tsx','',{'./wholesale-language':locale});
 const unpriced={version:0,status:'unpriced'},expired={version:1,status:'expired',validUntil:'2020-01-01'};
 const current={version:1,status:'published',standardPrice:149900,minimumPrice:137000,longTerm:true};
 const products=[[1,unpriced],[2,expired],[null,unpriced],[0,expired],[4,current]].map(([available,price],i)=>({
   sku:'TEST-'+i,price,active:i===4,name:'Bag',available,stockStatus:available===null?'unknown':'ready'
 }));
 const render=canManage=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language:'id'}},
   React.createElement(Catalog,{data:{actor:{id:'u',role:canManage?'财务':'销售'},catalog:{products,totals:{},requests:[],canManage}}})));
 const link=translateWholesale('id','有货无有效报价')+' · 2 SKU';
 assert.ok(render(true).includes(link));
 assert.ok(!render(false).includes(link));
});

test('核价人可按原单筛选无货、目录外及停用商品，拟成交价只供核对，刷新与权限切换不泄露原单',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');
 // Retain the catalog's own filter/editor state across SSR renders and exercise the real callbacks.
 const state=[];
 let cursor,reading=false,controls;
 const {default:Catalog}=compileComponent('../app/wholesale-catalog.tsx','',{
   './wholesale-language':locale,react:{...React,useState:initial=>{
     if(!reading)return React.useState(initial);
     const i=cursor++;
     if(!(i in state))state[i]=typeof initial==='function'?initial():initial;
     return [state[i],next=>{state[i]=typeof next==='function'?next(state[i]):next;}];
   }}
 });
 const products=['unpriced','expired','withdrawn','unpriced'].map((status,i)=>({
   sku:'SKU-'+i,name:'Bag',available:i===1?null:0,price:{version:1,status},stockStatus:i===1?'unknown':'ready',
   active:i===3,needsPricing:true,demand:true
 }));
 const line=(sku,unit_price)=>({sku,qty:3,unit_price});
 const pending=(id,items)=>({id,order_no:'ID-'+id,status:'pending',items,pendingPriceSkus:items.map(i=>i.sku)});
 const orders=[
   pending('FIRST',[line('SKU-0',88801),line('SKU-1',88802),line('SKU-2',88803)]),
   pending('SECOND',[line('SKU-0',99901)]),
   {...pending('CANCELLED',[line('SKU-0',44444)]),status:'cancelled'},
   {...pending('SPECIAL',[line('SKU-3',55555)]),pendingPriceSkus:[]}
 ];
 const data={actor:{role:'财务'},orders,catalog:{canManage:true,products,requests:[],priceHistory:[],totals:{}}};
 const page=()=>{
   reading=true;cursor=0;controls=[];
   const tree=Catalog({data,initialSku:'@pricing',busy:false});
   reading=false;
   const visit=node=>{if(React.isValidElement(node)){controls.push(node);React.Children.forEach(node.props.children,visit);}};
   visit(tree);
   return tree;
 };
 const render=language=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language}},React.createElement(page)));
 const click=label=>controls.find(n=>n.type==='button'&&React.Children.toArray(n.props.children).includes(label)).props.onClick();
 const zh=render('zh');
 assert.match(zh,/订单待核价 <span>3 SKU/);
 assert.match(zh,/ID-FIRST/);assert.match(zh,/ID-SECOND/);assert.match(zh,/拟成交单价 IDR 99,901/);
 assert.doesNotMatch(zh,/ID-CANCELLED|ID-SPECIAL|IDR 44,444|IDR 55,555/);
 click('订单待核价');
 const id=render('id');
 assert.doesNotMatch(id,/SKU-3|[\u3400-\u9fff]/);
 for(const n of [1,2,3])assert.ok(id.includes(wholesaleMoney('id',88800+n)));
 assert.match(id,/view=orders&amp;entity=FIRST/);
 controls.find(n=>n.props.type==='search').props.onChange({target:{value:'id-second'}});
 const result=render('zh');
 assert.match(result,/SKU-0/);assert.doesNotMatch(result,/SKU-1|SKU-2|SKU-3/);
 click('维护报价');
 const editor=render('id').split('<form').find(s=>s.includes('Harga katalog akan ditautkan'));
 assert.ok(editor);assert.match(editor,/ID-FIRST/);assert.match(editor,/ID-SECOND/);
 assert.doesNotMatch(editor,/value="(?:88801|99901)"|[\u3400-\u9fff]/);
 data.catalog.canManage=false;
 assert.doesNotMatch(render('zh'),/维护报价|ID-FIRST|ID-SECOND|拟成交单价|订单待核价/);
 data.catalog.canManage=true;
 orders[0].pendingPriceSkus=[];orders[1].pendingPriceSkus=[];
 assert.doesNotMatch(render('id'),/ID-FIRST|ID-SECOND|Usulan per unit/);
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
test('批发核定仓库选择提供印尼语与手动补录出库编号',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');
 const {ShipmentForm}=compileComponent('../app/wholesale.tsx','\nexport {ShipmentForm};',{'./wholesale-language':locale});
 const outboundDirectory={enabled:true,warehouses:[{id:'1',name:'Jakarta Utara'}],aliases:[]};
 const html=renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language:'id'}},React.createElement(ShipmentForm,{order:order(),data:{outboundDirectory},busy:false})));
 assert.doesNotMatch(html,/[\u3400-\u9fff]/);
 assert.match(html,/<datalist[^>]*><option value="Jakarta Utara"/);assert.match(html,/Pilih gudang di Indonesia/);assert.match(html,/<option value="Jakarta Utara">Jakarta Utara/);
 assert.match(html,/Nomor keluar Qianyi/);
});

test('直转审核限定其他客户同 SKU 余量，余量变化会阻止提交；台账显示订单去向',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');
 const {transferChoices,splitRemaining,OffsiteLedger,OffsiteReceipt}=compileComponent('../app/wholesale-transfer.tsx','',{'./wholesale-language':locale});
 const o=order(),lot={returnId:'r1',customerId:'other',orderNo:'ORIGIN',sku:'BAG-01',qty:8,date:'2026-08-05',available:5,reserved:1,shipped:1,received:1,custodian:'Budi',location:'Jakarta',destinations:[{orderNo:'TARGET',shipped:1,remaining:1}]};
 const lots=[lot,{...lot,returnId:'r2',customerId:o.customer_id},{...lot,returnId:'r3',sku:'OTHER'},{...lot,returnId:'r4',available:0}];
 const selected={i1:{returnId:'r1',qty:'5'}};
 const full=transferChoices(o.items,o.customer_id,lots,selected);
 assert.deepEqual(full.rows[0].options,[lot]);assert.equal(full.needsStock,false);
 assert.deepEqual(full.sources,[{itemId:'i1',returnId:'r1',qty:5}]);
 assert.equal(transferChoices(o.items,o.customer_id,[{...lot,available:3}],selected).invalid,true);
 const partial=transferChoices(o.items,o.customer_id,lots,{i1:{returnId:'r1',qty:'2'}});
 assert.equal(partial.needsStock,true);assert.equal(partial.sources[0].qty,2);
 const split=splitRemaining(o.items,[{itemId:'i1',remaining:2}]);
 assert.equal(split.rows[0].warehouse,1);assert.equal(split.rows[0].direct,2);
 const render=(Component,props)=>renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language:'id'}},React.createElement(Component,props)));
 const ledger=render(OffsiteLedger,{lots:[lot]});assert.match(ledger,/ORIGIN/);assert.match(ledger,/TARGET/);assert.doesNotMatch(ledger,/[\u3400-\u9fff]/);
 const receipt=render(OffsiteReceipt,{info:{...lot,canReceive:true}});assert.match(receipt,/max="5"/);assert.doesNotMatch(receipt,/[\u3400-\u9fff]/);
 assert.doesNotMatch(render(OffsiteReceipt,{info:{...lot,canReceive:false}}),/<form/);
 assert.doesNotMatch(render(OffsiteReceipt,{info:{...lot,available:0,canReceive:true}}),/<form/);
});

test('仓外退货与分批直转表单提交真实来源标记，不带仓库实收、千易单号与仓库',async()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');
 // Render the actual controls, drive their change handlers, then inspect the submitted payload.
 const jsx=createRequire(import.meta.url)('react/jsx-runtime');
 let controls=[],values=[],cursor=0;
 const observe=fn=>(tag,props,...rest)=>{if(typeof tag==='string')controls.push({tag,...props});return fn(tag,props,...rest);};
 const overrides={'./wholesale-language':locale,
  'react/jsx-runtime':{...jsx,jsx:observe(jsx.jsx),jsxs:observe(jsx.jsxs)},
  react:{...React,useState:initial=>{
   const index=cursor++;
   if(!(index in values))values[index]=typeof initial==='function'?initial():initial;
   return [values[index],v=>{values[index]=typeof v==='function'?v(values[index]):v;}];
  }}};
 const ui=compileComponent('../app/wholesale.tsx','\nexport {ReturnForm,ShipmentForm};',overrides);
 const o=order(),requests=[],props={order:o,data:{},busy:false,mutate:async(a,p)=>{requests.push({a,p});return true;}};
 function render(component,language='zh'){
  cursor=0;controls=[];
  return renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language}},React.createElement(component,props)));
 }
 const get=(tag,text)=>controls.find(c=>c.tag===tag&&(!text||c.children===text));
 const edit=(field,value)=>field.onChange({target:{value,checked:value}});
 render(ui.ReturnForm);
 get('button','仓外退货 · 待直转').onClick();
 const id=render(ui.ReturnForm,'id');assert.doesNotMatch(id,/[\u3400-\u9fff]/);
 assert.doesNotMatch(render(ui.ReturnForm),/仓库已经实际收回|确认退货入库/);
 const inputs=()=>controls.filter(c=>c.tag==='input'&&!c.type);
 edit(inputs()[0],'Jakarta');edit(inputs()[1],'Budi');edit(get('select'),'i1');
 render(ui.ReturnForm);edit(inputs()[2],'TEST-PROOF');render(ui.ReturnForm);edit(inputs()[3],'TEST-RETURN');
 edit(controls.find(c=>c.type==='checkbox'),true);
 render(ui.ReturnForm);assert.equal(get('button','确认仓外退货').disabled,false);await get('form').onSubmit({preventDefault(){}});
 const {a,p}=requests[0];assert.equal(a,'orderReturn');assert.equal(p.offsite,true);assert.equal(p.receivedConfirmed,false);
 assert.equal(p.resellable,true);assert.equal(p.checked,true);assert.equal(p.custodian,'Budi');assert.equal(p.location,'Jakarta');assert.equal(p.proofRef,'TEST-PROOF');
 assert.equal(p.proofLine,1);
 o.returns=[{order_item_id:'i1',proof_ref:' test - proof ',qty:1}];
 assert.match(render(ui.ReturnForm),/已登记退货/);
 assert.equal(get('button','确认仓外退货').disabled,true);
 await get('form').onSubmit({preventDefault(){}});assert.equal(requests.length,1);
 assert.match(render(ui.ReturnForm,'id'),/sudah tercatat/);
 edit(controls.find(c=>c.placeholder==='1'),'2');
 render(ui.ReturnForm);assert.equal(get('button','确认仓外退货').disabled,false);
 await get('form').onSubmit({preventDefault(){}});assert.equal(requests.at(-1).p.proofLine,2);
 values=[];o.workflow={warehouse:'Gudang'};o.transfers=[{itemId:'i1',remaining:2}];
 const wh=render(ui.ShipmentForm);assert.match(wh,/实际发货仓库/);assert.match(wh,/剩余 1 件/);
 get('button','仓外退货直转').onClick();values.length=1;
 const direct=render(ui.ShipmentForm);assert.doesNotMatch(direct,/千易|实际发货仓库|扣库存/);assert.match(direct,/剩余 2 件/);
 edit(inputs()[0],'Courier');render(ui.ShipmentForm);edit(inputs()[1],'TRACKING');render(ui.ShipmentForm);
 edit(controls.find(c=>c.type==='checkbox'),true);
 assert.doesNotMatch(render(ui.ShipmentForm,'id'),/[\u3400-\u9fff]/);
 await get('form').onSubmit({preventDefault(){}});
 const last=requests.at(-1);assert.equal(last.a,'orderShip');assert.equal(last.p.transfer,true);
 assert.deepEqual(last.p.items,[{itemId:'i1',qty:2}]);assert.equal(last.p.trackingNo,'TRACKING');
 assert.ok(!('warehouse' in last.p||'erpBillNumber' in last.p||'erpWarehouse' in last.p));
});

test('库存目录零库存与待核实禁止申请但保留报价和特批入口，仓外可直转时仍能选购',()=>{
 const locale=compileComponent('../app/wholesale-language.tsx');
 const {default:Catalog}=compileComponent('../app/wholesale-catalog.tsx','',{'./wholesale-language':locale});
 const price={status:'published',standardPrice:120000,minimumPrice:118000,longTerm:true,version:1};
 const item={sku:'3118-BLACK-F',price,name:'Bag',active:true,onHand:0,reserved:0,available:0,pending:0,quarantine:0,stockStatus:'ready'};
 const products=[item,{...item,sku:'WAIT',available:10,stockStatus:'unknown'},{...item,sku:'DIRECT',offsiteAvailable:3}];
 const data={actor:{id:'s',role:'销售'},catalog:{products,totals:{available:0,stocked:0,unverified:1,priced:3},requests:[],canManage:false,asOf:'2026-12-15T00:00:00Z'}};
 for(const language of ['zh','id']){
   const html=renderToStaticMarkup(React.createElement(locale.WholesaleLanguageContext.Provider,{value:{language}},React.createElement(Catalog,{data,busy:false})));
   if(language==='id')assert.doesNotMatch(html,/[\u3400-\u9fff]/);
   const rows=html.match(/<tr\b[^>]*>.*?<\/tr>/gs)??[];
   for(const {sku} of products){
     const row=rows.find(r=>r.includes(sku));
     const button=name=>row.match(/<button\b[^>]*>.*?<\/button>/gs).find(b=>b.includes(translateWholesale(language,name)));
     assert.equal(button('按报价申请出库').includes('disabled'),sku!=='DIRECT');
     assert.equal(button('申请特批价格').includes('disabled'),false);
     assert.equal(row.match(/<input\b[^>]*type="checkbox"[^>]*>/)[0].includes('disabled'),false);
   }
 }
});
