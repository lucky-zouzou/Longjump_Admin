import test from 'node:test';
import assert from 'node:assert/strict';
import {assertProfitLink,matchProfitRows} from '../lib/qprofit-match.mjs';

const base={shopId:'007',currency:'IDR',qty:1,warehouse:'A',sku:'H-RED-L',refs:[],group:'ID',
 platformNos:['000012345678910112'],details:{佣金:-15000},date:'2026-12-01'};
const sale=(args={})=>({...base,id:'m',kind:'match',income:101321,cost:0,erpNo:'ERP-M',...args});
const pre=(args={})=>({...base,id:'a',kind:'advance',date:'2026-11-30',income:0,cost:56253.4451,erpNo:'ERP-A',...args});
const manual={matchId:'m',advanceId:'a'};
const statuses=(...rows)=>matchProfitRows(rows).map(r=>r.status);

test('同店跨月按平台长单号关联，主行归集成本一次，保留两张源单和精度',()=>{
 const rows=[Object.freeze(sale()),Object.freeze(pre())];
 const [m,a]=matchProfitRows(rows);
 assert.equal(m.status,'auto');
 assert.equal(m.partnerId,a.id);
 assert.equal(a.partnerId,m.id);
 assert.equal(a.status,'linked');
 assert.equal(m.cost,0);
 assert.equal(m.effectiveCost,56253.4451);
 assert.equal(a.effectiveCost,null);
 assert.equal(a.cost,56253.4451);
 assert.equal(m.details.佣金,-15000);
 assert.deepEqual(matchProfitRows(rows.slice().reverse()).reverse(),[m,a]);
 assert.deepEqual(matchProfitRows([m,a]),[m,a]);
});

test('ERP 单号、显式关联单号可做强关联，ERP 和平台编号不混用，长号不按数值比较',()=>{
 for(const [m,a] of [
  [{erpNo:'ERP-A'},{}],[{refs:['ERP-A']},{}],[{},{refs:['ERP-M']}],
  [{refs:['REF-1']},{refs:['REF-1']}],[{refs:['P-1']},{platformNos:['P-1']}]
 ]){
  assert.deepEqual(statuses(sale({platformNos:[],...m}),pre({platformNos:[],...a})),['auto','linked']);
 }
 assert.deepEqual(statuses(sale({platformNos:['ERP-A']}),pre({platformNos:[]})),['pending','unmatched']);
 assert.deepEqual(statuses(sale({platformNos:['12345678910112']}),pre()),['pending','unmatched']);
 for(const value of ['','--','0','N/A']){
  assert.deepEqual(statuses(sale({platformNos:[value],erpNo:value}),pre({platformNos:[value],erpNo:value})),['pending','unmatched']);
 }
});

test('币种、店铺、SKU、数量、仓库、单号等明确冲突不自动采用，人工也不允许强制关联',()=>{
 for(const p of [
  {shopId:'7'},{shopId:''},{currency:'MYR'},{currency:''},{qty:2},{warehouse:'B'},{sku:'H-RED-S'},
  {erpNo:'ERP-M',platformNos:['P-2']},{refs:['MISMATCH']},{income:1},{cost:0},{cost:-10},{cost:null},
 ]){
  const rows=[sale(),pre(p)];
  assert.throws(()=>assertProfitLink(...rows),{status:400});
  const [m,a]=matchProfitRows(rows);
  assert.ok(['conflict','pending'].includes(m.status));
  assert.notEqual(a.status,'linked');
  assert.equal(m.effectiveCost,null);
  assert.deepEqual(m.candidates,[]);
 }
 for(const m of [sale({cost:5}),sale({income:0}),sale({income:-1}),sale({kind:'normal'})])
  assert.throws(()=>assertProfitLink(m,pre()),{status:400});
});

test('没有共同单号，金额、SKU 和相邻行相同也不得推断，财务可指定及撤销',()=>{
 const rows=[sale({platformNos:[],income:56253.4451,cost:null}),pre({income:null,platformNos:[]})];
 assert.deepEqual(statuses(...rows),['pending','unmatched']);
 assert.doesNotThrow(()=>assertProfitLink(...rows));
 const [m,a]=matchProfitRows(rows,[manual,manual]);
 assert.equal(m.status,'manual');
 assert.equal(m.effectiveCost,a.cost);
 assert.equal(a.status,'linked');
 assert.equal(a.effectiveCost,null);
 assert.deepEqual(statuses(...rows),['pending','unmatched']);
});

test('同额多选、一对多、多对一和多平台合并的票据全部保留给人工判断',()=>{
 const other=pre({id:'a2',erpNo:'ERP-A2'});
 const [m,...as]=matchProfitRows([sale(),pre(),other]);
 assert.equal(m.status,'pending');
 assert.deepEqual(m.candidates,['a','a2']);
 assert.ok(as.every(a=>a.status==='unmatched'));
 const duplicate=sale({id:'m2',erpNo:'ERP-M2'});
 assert.deepEqual(statuses(sale(),duplicate,pre()),['pending','pending','unmatched']);
 assert.deepEqual(statuses(sale(),duplicate,pre(),other),['pending','pending','unmatched','unmatched']);
 assert.deepEqual(matchProfitRows([sale(),duplicate,pre()],[manual]).map(x=>x.status),['manual','conflict','linked']);
 assert.deepEqual(statuses(sale(),sale({id:'m2',cost:4000}),pre()),['pending','complete','unmatched']);
 const merged={platformNos:['P1','P2']};
 const pair=[sale(merged),pre(merged)];
 assert.deepEqual(statuses(...pair),['pending','unmatched']);
 assert.deepEqual(matchProfitRows(pair,[manual]).map(r=>r.status),['manual','linked']);
 assert.deepEqual(statuses(sale(merged),pre({platformNos:['P1']})),['conflict','unmatched']);
});

test('人工决议失效、重复占用、重复行标识均不会重计成本',()=>{
 const rows=[sale(),pre(),pre({id:'a2'}),sale({id:'m2'})];
 for(const links of [
  [manual,{matchId:'m',advanceId:'a2'}],
  [manual,{matchId:'m2',advanceId:'a'}],
  [manual,{matchId:'m',advanceId:'bad'}],
  [manual,{matchId:'a',advanceId:'m'}]
 ]){
  const result=matchProfitRows(rows,links);
  assert.deepEqual(matchProfitRows(rows,links.slice().reverse()),result);
  assert.equal(result[0].status,'conflict');
  assert.equal(result[1].status,'conflict');
  assert.ok(result.every(r=>r.effectiveCost===null));
 }
 assert.deepEqual(matchProfitRows([sale()],[manual]).map(r=>r.status),['conflict']);
 assert.deepEqual(matchProfitRows([sale(),pre({sku:'changed'})],[manual]).map(r=>r.status),['conflict','conflict']);
 assert.throws(()=>matchProfitRows([sale(),sale()]),{status:409});
});

test('普通收入缺成本不补零，已有总成本不另加分项，成本冲回保留原符号',()=>{
 const rows=[sale({kind:'normal'}),sale({id:'n',kind:'normal',cost:null}),
  sale({id:'z',cost:53024,details:{采购成本:-50000,头程成本:-3024}}),
  sale({id:'r',kind:'normal',income:-60,cost:-21.001})];
 const result=matchProfitRows(rows);
 assert.deepEqual(result.map(r=>r.status),['pending','pending','complete','complete']);
 assert.deepEqual(result.map(r=>r.effectiveCost),[null,null,53024,-21.001]);
});

test('三万行共用同一个错误平台号时，候选和返回数据有上限，不自动配对',()=>{
 const rows=Array.from({length:30000},(_,i)=>(i%2?sale:pre)({id:String(i),erpNo:'ERP-'+i}));
 const result=matchProfitRows(rows);
 assert.equal(result.length,30000);
 assert.ok(result.every(row=>row.effectiveCost===null&&row.candidates.length<=8));
 assert.equal(result[1].status,'pending');
});

test('关账未核行禁止新关联，同时保留单号参与双向核对',()=>{
 for(const rows of [[sale({locked:true}),pre()],[sale(),pre({locked:true})]]){
  assert.throws(()=>assertProfitLink(...rows),/单据所属月份已关账/);
  assert.ok(matchProfitRows(rows).every(r=>r.effectiveCost===null));
  assert.equal(matchProfitRows(rows)[0].reason,'单据所属月份已关账');
 }
 const closedSale=sale({locked:true,id:'closed-m'});
 const closedAdvance=pre({locked:true,id:'closed-a'});
 assert.deepEqual(statuses(sale(),pre(),closedSale),['pending','unmatched','conflict']);
 assert.deepEqual(statuses(sale(),pre(),closedAdvance),['pending','unmatched','conflict']);
 assert.deepEqual(statuses(sale({kind:'normal',cost:101,locked:true})),['complete']);
});

test('完整普通单已有同一平台号的成本时不自动挪用预先单，同名不同店仍独立匹配',()=>{
 const costed=sale({kind:'normal',id:'normal',erpNo:'normal-erp',cost:6000});
 const [m,a,n]=matchProfitRows([sale(),pre(),costed]);
 assert.equal(m.status,'pending');
 assert.match(m.reason,/普通单/);
 assert.equal(m.effectiveCost,null);
 assert.equal(a.status,'unmatched');
 assert.equal(n.effectiveCost,6000);
 assert.deepEqual(statuses(sale({platformNos:[],refs:['ERP-A']}),pre(),costed),['pending','unmatched','complete']);
 assert.deepEqual(statuses(sale(),pre(),{...costed,shopId:'008'}),['auto','linked','complete']);
 assert.deepEqual(statuses(sale({kind:'normal'}),pre(),costed),['pending','unmatched','complete']);
});

test('千易线上单号与参考号双向对应才自动配对，不能用同金额、相邻单据或单向号替代',()=>{
 const m=sale({platformNos:['BUY'],reference:'STOCK',warehouse:''});
 const a=pre({platformNos:['STOCK'],reference:'BUY'});
 const duplicate=pre({id:'a2',erpNo:'A-2',platformNos:['OTHER'],reference:'OTHER-BUY'});
 const [x,y,z]=matchProfitRows([m,duplicate,a]);
 assert.deepEqual([x.status,x.partnerId,y.status,z.status],['auto','a','unmatched','linked']);
 assert.match(x.reason,/双向/);
 assert.deepEqual(statuses(m,{...a,reference:''}),['pending','unmatched']);
 assert.doesNotThrow(()=>assertProfitLink(m,{...a,reference:''}));
 assert.throws(()=>assertProfitLink(m,{...a,reference:'WRONG'}),/参考号/);
 assert.deepEqual(statuses(m,{...a,sku:'H-RED-L-SJ'}),['conflict','unmatched']);
 assert.notEqual(matchProfitRows([m,{...a,qty:null}])[0].status,'auto');
 assert.notEqual(matchProfitRows([m,{...a,sku:''}])[0].status,'auto');
 assert.notEqual(matchProfitRows([m,{...a,reference:'BUY',platformNos:['BAD']}])[0].status,'auto');
 assert.notEqual(matchProfitRows([m,a,{...a,id:'another'}])[0].status,'auto');
 for(const marker of [{cancelled:true},{sample:true},{skuItems:[{},{}]},{documentType:'退货单'}]){
  assert.throws(()=>assertProfitLink({...m,...marker},a));
  assert.notEqual(matchProfitRows([{...m,...marker},a])[0].status,'auto');
 }
});

test('同店退货无论是否完成都需要复核，其他店铺的退货不占用本店的预先单',()=>{
 const m=sale({platformNos:['BUY'],reference:'STOCK'}), a=pre({platformNos:['STOCK'],reference:'BUY'});
 const signal={shopId:m.shopId,platformNos:['BUY']};
 assert.equal(matchProfitRows([m,a],[],[{...signal,shopId:'other'}])[0].status,'auto');
 assert.match(matchProfitRows([m,a],[],[signal])[0].reason,/退货/);
 const ret=sale({...signal,id:'ret',erpNo:'R',documentType:'退货单',kind:'normal',income:0,cost:-10});
 assert.match(matchProfitRows([m,a,ret])[0].reason,/退货/);
});
