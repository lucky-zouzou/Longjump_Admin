import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {marketingSamplesFixture} from './marketing-samples-fixture.mjs';
import {previewInbound,submitInbound} from '../lib/inbound.mjs';
import {resolveInventoryHoldSources} from '../lib/inventory-holds.mjs';
import {systemChecks} from '../lib/system-checks.mjs';

const inventoryIssues=async f=>(await systemChecks(f.db)).issues.filter(i=>i.type.includes('预留')||i.type.includes('隔离'));

test('库存诊断汇总批发及寄样预留，覆盖待批、部分发货、取消且保留真实差异报警',async()=>{
 const base=fixture(),f=marketingSamplesFixture(base);
 try{
  const wholesaleId=await base.create({qty:2});await base.approve(wholesaleId);
  const sample=await f.create();
  assert.deepEqual(await inventoryIssues(f),[],'待审批寄样不占库存');
  await f.approve(sample.id);
  assert.deepEqual(await inventoryIssues(f),[],'两种业务的有效预留合计应与库存相符');
  await f.assign(sample.id);await f.ship(sample.id,2);
  assert.deepEqual(await inventoryIssues(f),[],'部分寄样出库只消耗已发数量');
  await f.change(f.users.supply,sample.id,'cancel',{reason:'客户取消剩余样品，释放未发预留'});
  assert.deepEqual(await inventoryIssues(f),[],'关闭寄样后仍保留批发预留');
  f.sqlite.prepare("UPDATE inventory_balances SET reserved_qty=reserved_qty+1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();
  assert.deepEqual((await inventoryIssues(f)).map(i=>i.detail),['印尼/TikTok/BAG-A'],'真实多占一件必须报警');
 }finally{f.sqlite.close();}
});

test('库存诊断覆盖到仓隔离及其分次放行报损，不将正常隔离误报为来源缺失',async()=>{
 const f=fixture();
 try{
  f.sqlite.prepare("INSERT INTO warehouses(id,code,site,channel,name,active,created_at,updated_at) VALUES('audit-wh','AUDIT-ID-TK','印尼','TikTok','测试仓',1,'2026-01-01','2026-01-01')").run();
  const rows=[{receiptNo:'AUDIT-ISOLATION',businessDate:'2026-10-01',site:'印尼',channel:'TikTok',sku:'BAG-A',qty:5,stockState:'quarantine',proofRef:'AUDIT-RECEIPT-001',note:'实收到仓隔离待质检'}];
  const p=await previewInbound(f.db,f.users.admin,{rows});
  await submitInbound(f.db,f.users.admin,{rows:p.rows,previewToken:p.token,confirmed:true});
  assert.deepEqual(await inventoryIssues(f),[],'到仓凭证是有效隔离来源');
  await resolveInventoryHoldSources(f.db,f.users.admin,{site:'印尼',channel:'TikTok',sku:'BAG-A',qty:3,resolution:'release',reason:'复检合格分次放行'});
  assert.deepEqual(await inventoryIssues(f),[]);
  await resolveInventoryHoldSources(f.db,f.users.supply,{site:'印尼',channel:'TikTok',sku:'BAG-A',qty:2,resolution:'writeoff',reason:'剩余两件确认损坏报损'});
  assert.deepEqual(await inventoryIssues(f),[]);
  f.sqlite.prepare("UPDATE inventory_balances SET quarantine_qty=1 WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run();
  assert.deepEqual((await inventoryIssues(f)).map(i=>i.detail),['印尼/TikTok/BAG-A'],'没有来源的隔离数量仍须报警');
 }finally{f.sqlite.close();}
});
