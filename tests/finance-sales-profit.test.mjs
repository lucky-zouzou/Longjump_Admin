import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {readFinanceSales} from '../lib/finance-sales-dashboard.mjs';
import {assembleSalesProfit} from '../lib/finance-sales-profit.mjs';

const shop=(shopId,revenue,product,extra={})=>({
 shopId,shop:'同名店',site:'印尼',channel:'TikTok',issues:[],
 values:{revenue,product,platform:100,warehouse:200,ads:300,sample:50,postage:25,other:25},...extra
});
const period=(month,...rows)=>({month,rows,issues:[]});
const range=(...parts)=>assembleSalesProfit(parts,'2026-10-01','2026-11-30');

test('按稳定店铺 ID 合并，更名不拆店，亏损月不漏计，按收入加权，金额相同并列',()=>{
 const result=range(
  period('2026-10',shop('1',5000,300),shop('2',4000,1000),shop('3',2000,900),shop('4',1000,1000)),
  period('2026-11',shop('1',1000,2000,{shop:'新名称'}),shop('2',1000,300),shop('3',4000,1000),shop('4',0,100))
 );
 assert.deepEqual(result.rows.map(r=>[r.shopId,r.rank,r.profitCnyMinor]),[['3',1,2700],['1',2,2300],['2',2,2300],['4',4,-1500]]);
 assert.equal(result.rows[1].shop,'新名称');
 assert.deepEqual(result.rows[1].costs,{product:2300,platform:200,warehouse:400,ads:600,sample:100,postage:50,other:50});
 assert.equal(result.profitRate,5800/18000);
 assert.equal(result.profitCnyMinor,5800);
 assert.equal(result.complete,true);
});

test('任一在营月被退回、同月重复或跨渠道冲突时，整店暂不排名，负收入不算利润率',()=>{
 const result=range(
  period('2026-10',shop('1',1000,30),shop('2',1000,10),shop('3',2300,200),shop('3',2300,200)),
  period('2026-11',shop('1',5000,300,{issues:['来源已变化']}),shop('2',1000,0,{channel:'Shopee'}),shop('4',-500,0))
 );
 assert.equal(result.rankedCount,1);
 assert.equal(result.complete,false);
 assert.equal(result.profitCnyMinor,-1200);
 assert.equal(result.profitRate,null);
 assert.equal(result.rows[0].profitRate,null);
 assert.ok(result.rows.slice(1).every(r=>r.rank==null&&r.profitCnyMinor==null&&r.issues.length));
 assert.match(result.rows[1].issues.join(','),/2026-11 来源已变化/);
});

test('部分月份缺少快照时不使用其余月份冒充全期，缺少某项成本也不以零补齐',()=>{
 const previous=period('2026-10',shop('1',2000,0)),next=period('2026-11',shop('1',5000,null));
 const incomplete=range(previous,next);
 assert.equal(incomplete.rankedCount,0);
 assert.equal(incomplete.profitCnyMinor,null);
 assert.equal(incomplete.rows[0].costs.product,null);
 const unavailable=range(previous,{month:'2026-11',rows:[],blocked:true,issues:['快照缺失']});
 assert.equal(unavailable.profitCnyMinor,null);
 assert.equal(unavailable.complete,false);
 assert.equal(unavailable.rows[0].rank,null);
 assert.match(unavailable.issues.join(''),/快照缺失/);
});

test('北京时间今日不提前算利润，跨月首日跳过新月，任意月中起始不套用整月核定',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-30T16:05:00Z')});
 const f=fixture();t.after(()=>f.sqlite.close());
 const read=q=>readFinanceSales(f.db,f.users.finance,q);
 const today=await read({month:'2026-12'});
 assert.equal(today.cutoff,'2026-12-01');
 assert.equal(today.profit.to,null);
 assert.equal(today.profit.profitCnyMinor,null);
 const span=await read({from:'2026-11-01',to:'2026-12-01'});
 assert.equal(span.profit.to,'2026-11-30');
 assert.equal(span.periods.length,2);
 const split=await read({from:'2026-11-15',to:'2026-11-30'});
 assert.equal(split.profit.rankedCount,0);
 assert.match(split.profit.issues[0],/月初/);
 t.mock.timers.tick(4*86400000);
 const thisMonth=await read({month:'2026-12'});
 assert.equal(thisMonth.cutoff,'2026-12-05');
 assert.equal(thisMonth.profit.to,'2026-12-04');
});
