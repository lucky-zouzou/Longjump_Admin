export const PERMISSION_LABELS = Object.freeze({
  "content.read":"访问 TikTok 内容中心",
  "creator.read":"查看分配店铺的达人与直播协作",
  "promotion.read":"查看零销量预警与优惠进度", "promotion.apply":"印尼本站渠道申请优惠", "promotion.finance":"优惠成本核算与复盘", "promotion.approve":"独立审批优惠申请",
  "wholesale.read":"查看印尼线下批发", "wholesale.create":"提交线下出库申请", "wholesale.customer":"维护本人批发客户",
  "wholesale.approve":"审批线下出库申请", "wholesale.ship":"登记线下打包与发货", "wholesale.finance":"核销线下回款与开票", "wholesale.return":"登记线下退货入库",
  "wholesale.receive":"登记客户收货确认", "wholesale.review":"核对线下库存价格与结算条件",
  "backup.export":"导出全量备份",
  "sales.import":"导入每日销售",
  "sales.reverse":"删除错误销售导入并冲销库存",
  "sales.correct":"修改本岗位范围销售批次",
  "sales.ad_spend":"维护本岗位渠道广告总费用",
  "inventory.adjust":"管理员直接修正库存",
  "inventory.count.submit":"提交库存盘点差异",
  "inventory.count.approve":"复核库存盘点差异",
  "inventory.hold.resolve":"处理隔离/破损库存",
  "monthly.submit":"提交本站月度需求",
  "planning.export":"导出备货明细Excel",
  "plan.submit":"按系列汇总并送审",
  "approval.decide":"审批备货计划",
  "approval.withdraw":"撤回本人待审批计划",
  "sku.manage":"维护SKU系列与供应参数",
  "master.manage":"维护供应商、工厂、承运商与仓库",
  "purchase.confirm":"确认供应商接单",
  "production.export":"导出工厂生产订单",
  "production.accept":"核对导出订单并开始生产",
  "production.progress":"更新生产进度",
  "production.complete":"登记工厂完工",
  "production.qc":"确认生产质检",
  "shipment.create":"创建多SKU海运批次",
  "shipment.advance.supply":"推进供应链节点",
  "shipment.advance.factory":"推进工厂节点",
  "shipment.advance.sea":"推进海运、到港与派送节点",
  "shipment.eta":"维护海运ETA",
  "inbound.receive":"登记到仓并入库",
  "shelf.confirm":"确认本站渠道上架",
  "transport.create":"创建跨系列发运主批次",
  "transport.void":"取消未发货错单或关闭历史另录海运单，保留审计",
  "transport.advance.supply":"推进订舱与目的地交付节点",
  "transport.advance.sea":"推进海运、到港、清关与派送节点",
  "transport.eta":"维护目的地运输计划",
  "transport.receive":"按目的地分批登记到仓",
  "transport.shelf":"确认待上架库存转为可售",
  "new_product.start":"发起新品测试",
  "new_product.candidate":"提交候选款",
  "new_product.research":"提交运营调研",
  "new_product.seeding":"提交内容种草数据",
  "new_product.finance":"提交财务测算",
  "new_product.sample":"提交工厂打板结果",
  "new_product.sample_development":"新品开发确认样品",
  "new_product.sample_operations":"运营主管确认样品",
  "new_product.decide_test":"决定测试阶段是否继续",
  "new_product.decide_admin":"决定新品关键阶段",
  "audit.view":"查看全量审计日志",
  "user.manage":"管理账号与岗位权限",
});

const ADMIN_PERMISSIONS = Object.keys(PERMISSION_LABELS).filter((key) => !["sales.import","plan.submit","promotion.apply","promotion.finance"].includes(key));

export const ROLE_PERMISSIONS = Object.freeze({
  "员工":Object.freeze([]),
  "管理员":Object.freeze(ADMIN_PERMISSIONS),
  "拍摄剪辑":Object.freeze(["content.read"]),
  "达人BD":Object.freeze(["creator.read"]),
  "销售":Object.freeze(["wholesale.read","wholesale.receive","wholesale.create","wholesale.customer"]),
  "运营":Object.freeze(["content.read","creator.read","promotion.read","promotion.apply","wholesale.read","wholesale.receive","wholesale.create","wholesale.customer","sales.import","sales.correct","sales.reverse","sales.ad_spend","inventory.count.submit","monthly.submit","new_product.research","new_product.seeding","shelf.confirm","transport.shelf"]),
  "运营主管":Object.freeze(["content.read","creator.read","promotion.read","new_product.research","new_product.seeding","new_product.sample_operations","new_product.decide_test"]),
  "新品开发":Object.freeze(["new_product.candidate","new_product.sample_development"]),
  "财务":Object.freeze(["creator.read","promotion.read","promotion.finance","new_product.finance","wholesale.read","wholesale.receive","wholesale.approve","wholesale.finance"]),
  "供应链":Object.freeze(["wholesale.review","promotion.read","wholesale.read","wholesale.receive","wholesale.ship","wholesale.return","planning.export","plan.submit","approval.withdraw","sku.manage","master.manage","purchase.confirm","production.qc","inventory.count.approve","inventory.hold.resolve","shipment.create","shipment.advance.supply","inbound.receive","transport.create","transport.void","transport.advance.supply","transport.receive"]),
  "工厂":Object.freeze(["production.export","production.accept","production.progress","production.complete","shipment.advance.factory","new_product.sample"]),
  "海运":Object.freeze(["shipment.advance.sea","shipment.eta","transport.advance.sea","transport.eta","transport.receive"]),
});

export const DATA_DOMAIN_LABELS = Object.freeze({
  content:"TikTok 内容协作",creators:"达人及直播合作", overview:"经营总览", wholesale:"印尼线下批发", sales:"销售汇总", inventory:"库存与盘点", planning:"月度计划与审批",
  production_tracking:"全员备货全链路", fulfillment:"采购与生产", transport:"发运与目的地运输", new_product:"新品孵化",
  finance_detail:"新品财务明细", master:"主数据", audit:"全量审计", users:"账号权限",
});

const ALL_DATA_DOMAINS = Object.keys(DATA_DOMAIN_LABELS);
export const ROLE_DATA_DOMAINS = Object.freeze({
  "员工":Object.freeze(["production_tracking"]),
  "拍摄剪辑":Object.freeze(["content","production_tracking"]),
  "达人BD":Object.freeze(["creators","production_tracking"]),
  "销售":Object.freeze(["production_tracking","wholesale"]),
  "管理员":Object.freeze(ALL_DATA_DOMAINS),
  "运营":Object.freeze(["content","creators","production_tracking","overview","wholesale","sales","inventory","planning","fulfillment","transport","new_product"]),
  "运营主管":Object.freeze(["content","creators","production_tracking","overview","sales","inventory","planning","fulfillment","transport","new_product"]),
  "新品开发":Object.freeze(["production_tracking","overview","new_product"]),
  "财务":Object.freeze(["creators","production_tracking","overview","wholesale","new_product","finance_detail"]),
  "供应链":Object.freeze(["production_tracking","overview","wholesale","sales","inventory","planning","fulfillment","transport","master"]),
  "工厂":Object.freeze(["production_tracking","overview","sales","fulfillment","new_product"]),
  "海运":Object.freeze(["production_tracking","overview","transport"]),
});

export const NAVIGATION_BY_ROLE = Object.freeze(Object.fromEntries(Object.entries({
  "员工":Object.freeze(["production-tracking"]),
  "拍摄剪辑":Object.freeze(["content-center","production-tracking"]),
  "达人BD":Object.freeze(["marketing-samples","creators","production-tracking"]),
  "销售":Object.freeze(["quality-incidents","wholesale","distribution","production-tracking"]),
  "管理员":Object.freeze(["operating-finance","finance-sales","connections","domestic-distribution","marketing-samples","creators","content-center","clearance","cost-profit","sales-targets","business-actions","promotions","production-tracking","reviews","overview","wholesale","distribution","suggestions","new-products","sales","after-sales","quality-incidents","inventory","receipt","monthly","approval","fulfillment","batches","master","audit","users","permissions"]),
  "运营":Object.freeze(["operating-finance","marketing-samples","creators","content-center","clearance","quality-incidents","cost-profit","sales-targets","business-actions","promotions","production-tracking","reviews","overview","wholesale","distribution","suggestions","new-products","sales","after-sales","inventory","monthly","fulfillment","batches"]),
  "运营主管":Object.freeze(["operating-finance","creators","content-center","clearance","cost-profit","sales-targets","business-actions","promotions","production-tracking","reviews","overview","suggestions","new-products","sales","inventory","monthly","fulfillment","batches"]),
  "新品开发":Object.freeze(["production-tracking","overview","new-products"]),
  "财务":Object.freeze(["operating-finance","finance-sales","domestic-distribution","marketing-samples","creators","clearance","quality-incidents","cost-profit","sales-targets","business-actions","promotions","production-tracking","reviews","overview","wholesale","distribution","new-products"]),
  "供应链":Object.freeze(["domestic-distribution","marketing-samples","cost-profit","business-actions","promotions","production-tracking","reviews","overview","wholesale","suggestions","sales","after-sales","quality-incidents","inventory","receipt","monthly","approval","fulfillment","batches","master"]),
  "工厂":Object.freeze(["domestic-distribution","production-tracking","overview","sales","after-sales","quality-incidents","new-products","fulfillment","batches"]),
  "海运":Object.freeze(["production-tracking","overview","batches"]),
}).map(([role,pages])=>[role,Object.freeze([...pages,...(['管理员','财务'].includes(role)?['closure-center']:[]),...(['管理员','财务','供应链','海运'].includes(role)?['warehouse-ledger']:[]),...(['管理员','财务','供应链','工厂','运营','运营主管'].includes(role)?['factory-stock']:[]),...(['管理员','运营主管','运营','达人BD','财务','供应链'].includes(role)?['agent-pilot']:[]),'attendance','finance-workbench'])])));

export function hasPermission(role, permission) {
  return (ROLE_PERMISSIONS[role] || []).includes(permission);
}

export function canReadDomain(role, domain) {
  return (ROLE_DATA_DOMAINS[role] || []).includes(domain);
}

export function dataDomainsForRole(role) {
  return [...(ROLE_DATA_DOMAINS[role] || ["overview"])];
}

export function permissionsForRole(role) {
  return [...(ROLE_PERMISSIONS[role] || [])];
}

export function navigationForRole(role) {
  return [...(NAVIGATION_BY_ROLE[role] || ["overview"])];
}

export function navigationForActor(actor) {
  if(actor.financeMode==='scoped')return ['finance-workbench','attendance','production-tracking'];
  const extra=['管理员','财务'].includes(actor.role)?['execution-finance']:(actor.role==='海运'&&actor.executionCapabilities?.length?['execution-finance',...(actor.executionCapabilities.includes('dispatch')?['domestic-distribution','wholesale']:[])]:[]);
  return [...new Set([...navigationForRole(actor.role),...extra])].filter(page =>
    (actor.role!=='运营' || actor.site==='印尼' || !['wholesale','distribution'].includes(page)) &&
    (page!=='agent-pilot' || actor.role!=='运营' || actor.site==='印尼' && actor.channel==='TikTok') &&
    (page!=='marketing-samples' || actor.role!=='运营' || (actor.site==='印尼' && actor.channel==='TikTok')));
}
