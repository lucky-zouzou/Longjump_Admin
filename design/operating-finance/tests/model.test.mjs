import test from 'node:test';
import assert from 'node:assert/strict';
import {metrics,aggregate,paired,allocation,ratio,scopedRows,csvCell} from '../model.mjs';
import {demoRows} from '../demo-data.mjs';

test('净结算加回平台费后，费用仅扣一次',()=>{
 const r=structuredClone(demoRows('2026-11')[0]);
 r.actual={net:85000,platform:15000,product:30000,ads:10000,sample:2000,postage:1000,warehouse:2000,other:0};
 const m=metrics(r,'actual');assert.equal(m.revenue,100000);assert.equal(m.totalCost,60000);assert.equal(m.profit,40000);assert.equal(m.gross,70000);
 assert.equal(m.profit,85000-30000-10000-2000-1000-2000);
});
test('缺失成本不算零；已知金额可见，完整利润待核',()=>{
 const rs=demoRows('2026-11'),r=rs.find(x=>x.id==='id-tk-b'),m=metrics(r,'actual');
 assert.equal(m.warehouse,null);assert.equal(m.totalCost,null);assert.equal(m.profit,null);assert.ok(m.knownCost>0);assert.ok(m.revenue>0);
 const a=aggregate(rs,'actual');assert.equal(a.profit.value,null);assert.equal(a.totalCost.value,null);
 assert.equal(a.totalCost.known,rs.reduce((n,x)=>n+metrics(x,'actual').knownCost,0));
});
test('明确为零的费用可以计算；零收入不产生无穷比率',()=>{
 const r=structuredClone(demoRows('2026-11')[0]);r.actual={net:0,platform:0,product:0,ads:0,sample:0,postage:0,warehouse:0,other:0};
 const m=metrics(r,'actual');assert.equal(m.profit,0);assert.equal(m.totalCost,0);assert.equal(m.profitRate,null);assert.equal(ratio(5,-1),null);
});
test('负利润保留为负值',()=>{
 const r=structuredClone(demoRows('2026-11')[0]);r.actual={net:1000,platform:100,product:5000,ads:0,sample:0,postage:0,warehouse:0,other:0};
 assert.equal(metrics(r,'actual').profit,-4000);assert.ok(metrics(r,'actual').profitRate<0);
});
test('按分分摊守恒且尾差顺序稳定，无基数时不虚构均分',()=>{
 assert.deepEqual(allocation(100,[1,1,1]),[34,33,33]);assert.deepEqual(allocation(0,[1,1]),[0,0]);
 assert.deepEqual(allocation(10,[0,0]),[null,null]);assert.deepEqual(allocation(10,[5,null]),[null,null]);assert.deepEqual(allocation(10,[-1,2]),[null,null]);
 for(let amount=1;amount<100;amount++)assert.equal(allocation(amount,[3,7,11]).reduce((a,b)=>a+b),amount);
});
test('样品成本与邮费独立守恒，筛选店铺不重分摊',()=>{
 const rs=demoRows('2026-11'),eligible=rs.filter(r=>r.country==='印尼'&&r.platform==='TikTok');
 assert.equal(eligible.reduce((n,r)=>n+r.actual.sample,0),260000);assert.equal(eligible.reduce((n,r)=>n+r.actual.postage,0),70000);
 const st={role:'finance',country:'all',platform:'all',owner:'all',shop:'id-tk-a'};
 assert.equal(scopedRows(rs,st)[0].actual.sample,eligible[0].actual.sample);
 assert.ok(rs.filter(r=>!eligible.includes(r)).every(r=>r.actual.sample===0&&r.actual.postage===0));
 assert.equal(rs.reduce((n,r)=>n+r.sampleQty,0),60);
});
test('差异只比较同批完整店铺，各项变化严格回勾利润变化',()=>{
 const p=paired(demoRows('2026-11'));assert.equal(p.matched.length,8);assert.equal(p.excluded,3);
 assert.equal(p.changes.reduce((n,c)=>n+c.value,0),p.delta);
 const december=paired(demoRows('2026-12'));assert.equal(december.matched.length,0);assert.equal(december.delta,null);
});
test('合计占比使用合计分子与分母；SKU 跨店去重',()=>{
 const rs=demoRows('2026-11'),a=aggregate(rs,'estimate');assert.equal(a.profitRate,a.profit.value/a.revenue.value);
 assert.equal(a.skus,30);assert.ok(rs.reduce((n,r)=>n+r.skus.length,0)>a.skus);
});
test('角色演示只显示负责店铺，强选其他店铺为空',()=>{
 const rs=demoRows('2026-11'),st={role:'operator',country:'all',platform:'all',owner:'all',shop:'all'};
 assert.equal(scopedRows(rs,st).length,2);assert.equal(scopedRows(rs,{...st,shop:'my-sp'}).length,0);
});
test('空范围不是已确认零业绩',()=>{
 const a=aggregate([],'actual');assert.equal(a.revenue.value,null);assert.equal(a.profit.value,null);assert.equal(a.profitRate,null);assert.equal(a.count,0);
});
test('CSV 转义引号、公式前缀与缺失值',()=>{
 assert.equal(csvCell('=1+1'),'"\'=1+1"');assert.equal(csvCell('x"y'),'"x""y"');assert.equal(csvCell(null),'"待核"');assert.equal(csvCell(0),'"0"');
});
