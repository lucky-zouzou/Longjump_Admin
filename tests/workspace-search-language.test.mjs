import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceNavigation,searchWorkspaceEntries} from '../lib/workspace-navigation.mjs';
import {translateWholesale} from '../lib/wholesale-i18n.mjs';
import {workspaceUrl,readWorkspaceRoute} from '../lib/workspace-model.mjs';

const id=key=>translateWholesale('id',key);
const search=(actor,query)=>searchWorkspaceEntries(workspaceNavigation(actor),query,actor,id);
const sales={role:'销售',site:'印尼'};

test('搜索已展示的印尼语菜单名，保留原有中文搜索和默认菜单',()=>{
 const areas=workspaceNavigation(sales);
 for(const item of areas.flatMap(a=>a.entries)){
  assert.equal(search(sales,id(item.label))[0]?.id,item.id,id(item.label));
 }
 assert.equal(search(sales,'  pEsAnAn  INDONESIA ')[0].id,'wholesale:');
 assert.equal(search(sales,'每日打卡')[0].id,'attendance:mine');
 assert.deepEqual(search(sales,' '),searchWorkspaceEntries(areas,''));
 assert(!areas.flatMap(a=>a.entries).some(e=>e.view==='kpi'));
});

test('印尼销售搜索中印尼语页签可直接进入相应页面，已有业绩入口只出现一次',()=>{
 for(const [query,view] of [
  ['KPI Sales','kpi'],['销售绩效','kpi'],['印尼 KPI','kpi'],['外勤','field'],
  ['Kunjungan & Kinerja','field'],['kunjungan dan kinerja','field'],['Permintaan situs','leads'],['网站询盘','leads'],
  ['库存报价','catalog'],['Stok & harga grosir','catalog'],['SKU 报价','catalog'],
  ['客户','customers'],['Data pelanggan','customers'],['Semua pesanan','orders'],
  ['Pengiriman selesai','completed'],['在线收款','xendit'],['物流与取件','biteship'],
  ['Dasbor penjualan bulanan','dashboard'],['月度销售看板','dashboard'],
  ['我的业绩','dashboard'],['rekonsiliasi bulanan','finance'],['WhatsApp','whatsapp']
 ]){
  const results=search(sales,query);
  assert.equal(results[0]?.id,'wholesale:'+view,query);
  assert.equal(new Set(results.map(e=>e.id)).size,results.length);
  const route=readWorkspaceRoute(workspaceUrl(results[0]).split('?')[1]);
  assert.equal(route.page,'wholesale');assert.equal(route.view,view);
 }
 assert.equal(search(sales,'印尼订单').filter(e=>e.page==='wholesale').length,1);
 assert.equal(search(sales,'月度销售看板')[0].label,'我的业绩');
});

test('搜索只提供当前岗位、站点、额外授权范围内的快捷入口',()=>{
 const found=(actor,view)=>search(actor,view).some(e=>e.id==='wholesale:'+view);
 for(const role of ['员工','工厂','海运','达人BD','运营主管'])assert(!found({role},'catalog'));
 for(const actor of [{role:'财务',financeMode:'scoped'},{role:'运营',site:'马来西亚'}])assert(!found(actor,'catalog'));
 for(const actor of [{role:'供应链'},{role:'财务'},sales,{role:'管理员'}])assert(found(actor,'field'));
 for(const actor of [{role:'运营',site:'印尼'},{role:'销售'},{role:'销售',site:'马来西亚'}]){
  assert(!found(actor,'field'));assert(!found(actor,'kpi'));
 }
 assert(found({role:'管理员'},'kpi'));
 assert(found({role:'运营',site:'印尼'},'leads'));
 assert(!found({role:'运营',site:'印尼'},'whatsapp'));
 assert(!found({role:'供应链'},'leads'));
 assert(!found({role:'供应链'},'xendit'));
 assert(found({role:'财务'},'xendit'));
 const dispatch={role:'海运',executionCapabilities:['dispatch']};
 assert(found(dispatch,'biteship'));assert(!found(dispatch,'field'));assert(!found(dispatch,'xendit'));
});
