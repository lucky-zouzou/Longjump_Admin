import test from "node:test";
import assert from "node:assert/strict";
import { canReadDomain, hasPermission, navigationForRole, navigationForActor, PERMISSION_LABELS, ROLE_PERMISSIONS } from "../lib/permissions.mjs";

test("管理员审批与供应链送审分工，销售导入保持运营专属", () => {
  for (const permission of Object.keys(PERMISSION_LABELS)) {
    assert.equal(hasPermission("管理员",permission),!["sales.import","plan.submit","promotion.apply","promotion.finance"].includes(permission),permission);
  }
  assert.equal(navigationForRole("管理员").includes("permissions"),true);
});

test("运营只能处理自己的销售、库存、月度需求与上架动作", () => {
  assert.equal(hasPermission("运营","sales.import"),true);
  assert.equal(hasPermission("运营","monthly.submit"),true);
  assert.equal(hasPermission("运营","inventory.count.submit"),true);
  assert.equal(hasPermission("运营","inventory.adjust"),false);
  assert.equal(hasPermission("运营","shelf.confirm"),true);
  assert.equal(hasPermission("运营","shipment.create"),false);
  assert.equal(hasPermission("运营","production.complete"),false);
  assert.equal(hasPermission("运营","shipment.eta"),false);
});

test("供应链、工厂和海运写入权限互相隔离", () => {
  assert.equal(hasPermission("供应链","shipment.create"),true);
  assert.equal(hasPermission("供应链","transport.create"),true);
  assert.equal(hasPermission("供应链","production.qc"),true);
  assert.equal(hasPermission("供应链","inbound.receive"),true);
  assert.equal(hasPermission("供应链","production.complete"),false);
  assert.equal(hasPermission("供应链","shipment.eta"),false);

  assert.equal(hasPermission("工厂","production.complete"),true);
  assert.equal(hasPermission("工厂","production.accept"),true);
  assert.equal(hasPermission("工厂","shipment.create"),false);
  assert.equal(hasPermission("工厂","inbound.receive"),false);

  assert.equal(hasPermission("海运","shipment.eta"),true);
  assert.equal(hasPermission("海运","transport.advance.sea"),true);
  assert.equal(hasPermission("海运","transport.receive"),true);
  assert.equal(hasPermission("海运","inbound.receive"),false);
  assert.equal(hasPermission("海运","shelf.confirm"),false);
});

test("读取数据域按岗位隔离",()=>{
  assert.equal(canReadDomain("管理员","users"),true);
  assert.equal(canReadDomain("供应链","master"),true);
  assert.equal(canReadDomain("工厂","planning"),false);
  assert.equal(canReadDomain("海运","sales"),false);
  assert.equal(canReadDomain("运营","finance_detail"),false);
});

test("只有管理员能查看全量审计和管理账号", () => {
  for (const role of Object.keys(ROLE_PERMISSIONS)) {
    assert.equal(hasPermission(role,"audit.view"),role==="管理员",role);
    assert.equal(hasPermission(role,"user.manage"),role==="管理员",role);
  }
});

test("海运菜单包含共享生产与仓库退货，不出现采购收货、新品和公司财务入口", () => {
  assert.deepEqual(navigationForRole("海运"),["production-tracking","overview","batches","warehouse-ledger","attendance","finance-workbench"]);
  assert.equal(navigationForRole("供应链").includes("audit"),false);
  for(const page of ["closure-center","inbound","development"])assert.equal(navigationForRole("海运").includes(page),false);
});

test('分销与寄样入口按实际岗位和运营站点开放，生产岗位不继承商业入口',()=>{
 for(const role of ['管理员','财务','供应链','达人BD'])assert.ok(navigationForActor({role}).includes('marketing-samples'),role);
 for(const role of ['工厂','海运','拍摄剪辑','员工','销售'])assert.equal(navigationForActor({role}).includes('marketing-samples'),false,role);
 assert.ok(navigationForActor({role:'运营',site:'印尼',channel:'TikTok'}).includes('marketing-samples'));
 for(const [site,channel] of [['印尼','Shopee'],['泰国','TikTok'],['菲律宾','TikTok']])assert.equal(navigationForActor({role:'运营',site,channel}).includes('marketing-samples'),false,site+channel);
 for(const role of ['管理员','财务','供应链','工厂'])assert.ok(navigationForActor({role}).includes('domestic-distribution'),role);
 for(const role of ['运营','海运','拍摄剪辑','员工','销售','达人BD'])assert.equal(navigationForActor({role}).includes('domestic-distribution'),false,role);
});
