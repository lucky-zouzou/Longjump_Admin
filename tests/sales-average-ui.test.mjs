import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

function compile(file){
 const url=new URL('../app/'+file+'.tsx',import.meta.url),require=createRequire(url),m={exports:{}};
 const source=readFileSync(url,'utf8')+(file==='sales-cny-summary'?'\nexport {AmountTrace};':'');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 new Function('require','module','exports',js)(name=>name.endsWith('.css')?{}:name.startsWith('./')?compile(name.slice(2)):require(name),m,m.exports);
 return m.exports;
}
const {default:Summary,AmountTrace,amountExportRows,amountExportSummary}=compile('sales-cny-summary');
const render=(component,props)=>renderToStaticMarkup(React.createElement(component,props));
const summary=(total,options={})=>render(Summary,{period:'当月',report:{
 filters:{},totalQty:total.qty,skuCount:1,currencies:[],cny:{mode:'reference',sites:[],fx:{rates:{}},total,...options},
}});
const gap={date:'2026-12-13',site:'印尼',channel:'Shopee',shopName:'Demo',currency:'USD',qty:1,records:1,reason:'零金额与店铺币种不一致',source:'千易订单'};
test('参考汇率下缺金额仅显示同范围均价，整表均价留空，导出件数和覆盖率保持同口径',()=>{
 const total={revenueCny:1300840.41,qty:27431,knownQty:26025,missingQty:1406,amountCoverage:26025/27431,
  knownAveragePrice:1300840.41/26025,revenueMissing:371,revenueComplete:false,averagePrice:null,costMissing:3081};
 const ui=summary(total,{amountIssues:[gap]});
 for(const label of ['已知金额均价','¥49.98','94.87%','已计 26,025 件','待核 1,406 件','查看明细','均价不受影响'])assert.ok(ui.includes(label),label);
 assert.doesNotMatch(ui,/整体成交均价|47\.42|资料不完整/);
 const row=amountExportSummary(total);
 assert.equal(row.整体成交均价CNY,null);
 assert.equal(row.已知金额均价CNY,total.knownAveragePrice);
 assert.equal(row.已知金额件数,26025);
 assert.equal(row.待核金额件数,1406);
 assert.equal(row['金额覆盖率（%）'].toFixed(2),'94.87');
});
test('已确认零金额、缺广告费、无记录、零覆盖和财务快照均独立处理',()=>{
 const known=summary({qty:12,revenueCny:0,averagePrice:0,amountCoverage:1,revenueComplete:true,costMissing:2});
 assert.match(known,/整体成交均价/);
 assert.match(known,/¥0</);
 assert.match(known,/100%/);
 assert.doesNotMatch(known,/已知金额均价|查看明细/);
 const none=summary({qty:0,revenueCny:null,averagePrice:null,amountCoverage:null,revenueComplete:false});
 assert.match(none,/暂无销售记录/);
 assert.doesNotMatch(none,/0%|¥0/);
 const unknown=summary({qty:3,revenueMissing:1,revenueCny:null,amountCoverage:0,knownAveragePrice:null,revenueComplete:false});
 assert.match(unknown,/暂无可用均价/);
 assert.doesNotMatch(unknown,/¥0/);
 const frozen=summary({qty:10,amountCoverage:1,knownAveragePrice:123,averagePrice:null},{mode:'financial',closedMonths:[],rateVersions:[],amountIssues:[gap]});
 assert.match(frozen,/财务折算口径/);
 assert.doesNotMatch(frozen,/已知金额均价|金额覆盖率|查看明细|¥123|资料不完整/);
 const missingRate=summary({qty:3,averagePrice:null,unconverted:1},{mode:'financial',closedMonths:[],rateVersions:[]});
 assert.match(missingRate,/缺财务汇率/);
});
test('金额明细区分待核和自动补齐，显示原币及依据，导出不将缺值填为零',()=>{
 const recovered={...gap,reason:'交易明细匹配',source:'平台结算',currency:'IDR',amount:1520};
 const pending=render(AmountTrace,{issues:[gap],recoveries:[recovered]});
 for(const part of ['2026-12-13','印尼','Shopee','Demo','USD',gap.reason,gap.source,'已自动补齐','待核金额'])assert.ok(pending.includes(part),part);
 const resolved=render(AmountTrace,{issues:[],recoveries:[recovered]});
 for(const part of ['1,520','IDR','平台结算','交易明细匹配'])assert.ok(resolved.includes(part),part);
 assert.match(summary({qty:4,averagePrice:12,revenueComplete:true,recoveredQty:2},{recoveries:[recovered]}),/自动补齐 2 件/);
 assert.equal(amountExportRows([gap],false)[0].待核原因,gap.reason);
 assert.equal(amountExportRows([recovered],true)[0].补齐金额原币,1520);
 assert.equal(amountExportRows([{...recovered,amount:null}],true)[0].补齐金额原币,null);
 assert.equal(amountExportRows([{...recovered,amount:0}],true)[0].补齐金额原币,0);
});
