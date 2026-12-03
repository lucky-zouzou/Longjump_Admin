import test from 'node:test';
import assert from 'node:assert/strict';
import {NAV_GROUPS} from '../lib/workspace-model.mjs';
import {navigationForRole} from '../lib/permissions.mjs';

test('八个工作区覆盖现有模块，历史业务路由不删除',()=>{
  assert.deepEqual(NAV_GROUPS.map(group=>group.label),['我的工作','经营罗盘','订单与客户','营销与达人','采购与生产','库存与物流','财务中心','系统管理']);
  const keys=NAV_GROUPS.flatMap(group=>group.keys);
  assert.equal(new Set(keys).size,keys.length);
  for(const key of navigationForRole('管理员'))assert.ok(keys.includes(key),key);
});

test('分销独立于线下入口，运营和财务按角色可访问',()=>{
 const keys=NAV_GROUPS.flatMap(g=>g.keys);assert(keys.includes('distribution'));assert(keys.includes('wholesale'));
 for(const role of ['管理员','财务','运营','销售'])assert(navigationForRole(role).includes('distribution'));
 for(const role of ['工厂','海运','达人BD'])assert(!navigationForRole(role).includes('distribution'));
});
