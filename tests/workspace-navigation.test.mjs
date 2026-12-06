import test from 'node:test';
import assert from 'node:assert/strict';
import {NAVIGATION_BY_ROLE,navigationForActor} from '../lib/permissions.mjs';
import {workspaceNavigation,resolveWorkspace,searchWorkspaceEntries,mobileWorkspaces,workspaceTaskCounts} from '../lib/workspace-navigation.mjs';
import {workspaceUrl,readWorkspaceRoute} from '../lib/workspace-model.mjs';
import {translateWholesale} from '../lib/wholesale-i18n.mjs';
const actor=(role,extra={})=>({role,site:'印尼',channel:'TikTok',...extra});
const all=a=>workspaceNavigation(a).flatMap(w=>w.entries);
for(const role of Object.keys(NAVIGATION_BY_ROLE))test(`${role}: 每个授权模块仍可进入，无新增模块权限`,()=>{
 const a=actor(role),allowed=navigationForActor(a),areas=workspaceNavigation(a),entries=all(a),ids=entries.map(e=>e.id);
 assert(areas.length<=8);assert.equal(new Set(ids).size,ids.length);
 for(const e of entries)assert(allowed.includes(e.page),e.id);
 for(const key of allowed)assert(entries.some(e=>e.page===(key==='after-sales'?'quality-incidents':key)),key);
 for(const e of entries){const route=readWorkspaceRoute(workspaceUrl(e).split('?')[1]);const result=resolveWorkspace(areas,a,route);assert.equal(result.entry?.id,e.id);assert.equal(result.area.id,e.area);}
});
test('运营按站点保留业务隔离，范围财务不显示总部账册',()=>{
 const malaysia=all(actor('运营',{site:'马来西亚'}));assert(!malaysia.some(e=>['marketing-samples','wholesale','distribution','agent-pilot'].includes(e.page)));
 const scoped=all(actor('财务',{financeMode:'scoped'}));assert(scoped.every(e=>['attendance','finance-workbench','production-tracking'].includes(e.page)));assert(!scoped.some(e=>['cost-profit','finance-sales','execution-finance'].includes(e.page)));
});
test('海运的执行和发货入口仅按已授予权限显示',()=>{
 const ordinary=all(actor('海运'));assert(!ordinary.some(e=>['execution-finance','wholesale','domestic-distribution'].includes(e.page)));
 const granted=all(actor('海运',{executionCapabilities:['withdrawals','dispatch']}));
 assert(granted.some(e=>e.page==='execution-finance'));assert(granted.some(e=>e.page==='wholesale'));assert(granted.some(e=>e.page==='domestic-distribution'));
});
test('历史链接和子视图准确归属；商品资料不会误进财务',()=>{
 const a=actor('管理员'),areas=workspaceNavigation(a),resolve=(page,view)=>resolveWorkspace(areas,a,{page,view});
 assert.equal(resolve('after-sales','').entry.page,'quality-incidents');
 assert.equal(resolve('cost-profit','finance').area.id,'finance');assert.equal(resolve('cost-profit','information').area.id,'system');
 assert.equal(resolve('domestic-distribution','payments').area.id,'orders');
 assert.equal(resolve('attendance','approvals').entry.view,'management');
 const supply=actor('供应链');assert.equal(resolveWorkspace(workspaceNavigation(supply),supply,{page:'cost-profit'}).entry.view,'information');
 for(const view of ['products','finance','unknown'])assert.equal(resolveWorkspace(workspaceNavigation(supply),supply,{page:'cost-profit',view}).entry.view,'information');
 const sales=actor('销售');assert.equal(resolveWorkspace(workspaceNavigation(sales),sales,{page:'wholesale',view:'dashboard'}).area.id,'insights');
});
test('旧名称可搜索；低频工具收纳后可直接打开',()=>{
 const areas=workspaceNavigation(actor('管理员'));
 for(const name of ['权限测试','历史到仓','单店 Agent 试运行','成本利润透明','售后反馈','每日销售导入','公司销售看板'])assert(searchWorkspaceEntries(areas,name).length>0,name);
 assert.equal(searchWorkspaceEntries(areas,'权限测试')[0].secondary,true);assert.equal(searchWorkspaceEntries(areas,'历史到仓')[0].secondary,true);
 assert.equal(searchWorkspaceEntries(areas,'财务 资金')[0].area,'finance');
 assert.equal(searchWorkspaceEntries(workspaceNavigation(actor('员工')),'权限测试').length,0);
});
test('桌面与移动端的当前工作区一致，最多四个快捷区且不丢全部入口',()=>{
 for(const role of Object.keys(NAVIGATION_BY_ROLE)){const areas=workspaceNavigation(actor(role));for(const active of areas){const mobile=mobileWorkspaces(areas,role,active.id);assert(mobile.length<=4);assert(mobile.some(a=>a.id===active.id));assert(mobile.every(a=>areas.includes(a)));}}
});
test('待办在工作区间不重复累计，未知模块不误计入我的工作',()=>{
 const a=actor('管理员'),areas=workspaceNavigation(a),tasks=[{id:'1',tab:'finance-workbench',view:'advertising-approvals'},{id:'1',tab:'finance-workbench',view:'advertising-approvals'},{id:'2',tab:'after-sales'},{id:'3',tab:'attendance',view:'leave'},{id:'4',tab:'not-a-page'}];
 const counts=workspaceTaskCounts(areas,a,tasks);assert.equal(counts.finance,1);assert.equal(counts.stock,1);assert.equal(counts.work,1);assert.equal(Object.values(counts).reduce((a,b)=>a+b,0),3);
});
test('印尼销售可见的新导航均有印尼语文案',()=>{
 const areas=workspaceNavigation(actor('销售'));
 for(const key of [...areas.map(a=>a.label),...areas.flatMap(a=>a.entries.map(e=>e.label)),'更多功能','工作区功能','功能导航','搜索功能','搜索结果'])assert.notEqual(translateWholesale('id',key),key,key);
});

test('按服务端额外授权保留人事和广告审批入口，普通员工不默认获得入口',()=>{
 const a=actor('员工'),plain=workspaceNavigation(a),granted=workspaceNavigation(a,[],{attendanceManagement:true,advertisingApprovals:true});
 assert(!plain.flatMap(x=>x.entries).some(e=>['management','advertising-approvals'].includes(e.view)));
 for(const [page,view] of [['attendance','management'],['finance-workbench','advertising-approvals']]){const route=resolveWorkspace(granted,a,{page,view});assert.equal(route.entry.view,view);assert.equal(route.area.id,'work');}
});
