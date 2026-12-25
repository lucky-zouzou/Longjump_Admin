// The document service has already debited shipments and active notices (including pending
// approvals). Production remainingToShip is a different number; never reserve it again here.
export function canIssueNotice(actor, order) {
  return Boolean(order && order.supplyUserId && !order.historicalClosedAt &&
    order.status !== 'cancelled' && order.productionStatus !== 'cancelled' && order.available.some(i => i.available > 0) &&
    (actor.role === '管理员' || (actor.role === '供应链' && actor.id && actor.id === order.supplyUserId)));
}

export function noticeStep(actor, notice) {
  const n = notice;
  if (n.historicalClosedAt || !['管理员','供应链','工厂'].includes(actor.role)) return null;
  const admin = actor.role === '管理员';
  const factory = actor.role === '工厂';
  const owner = admin || (actor.role === '供应链' && actor.id && actor.id === n.supply_user_id);
  if (factory && (n.factory_user_id !== actor.id || !actor.id || n.approval_status !== 'approved')) return null;
  if (n.status === 'issued' && n.approval_status === 'pending') {
    const self = actor.id === n.created_by;
    return {mode:'approve', label:'审核发货通知', next:self && admin ? '待其他管理员审核' : '待管理员审核', allowed:admin && !self};
  }
  if (n.approval_status !== 'approved') return null;
  if (n.status === 'issued') return {mode:'packing', label:'登记发货并提交装箱清单', next:n.packing?.returnReason ? '待工厂补正装箱清单' : '待工厂发货装箱', allowed:factory};
  if (n.status === 'packing_submitted') return {mode:'review', label:'复核装箱清单', next:'待供应链复核装箱清单', allowed:owner};
  if (n.status === 'confirmed' && !n.transport_batch_id) return {mode:'transport', label:'按装箱清单创建海运批次', next:'待供应链转海运', allowed:owner};
  return null;
}

export function dispatchByProduction(actor, data) {
  const index = new Map();
  if (!data || !['管理员','供应链','工厂'].includes(actor.role)) return index;
  for (const order of data.orders) {
    if (order.historicalClosedAt || !order.productionId || order.status === 'cancelled' || order.productionStatus === 'cancelled') continue;
    const available = order.available.reduce((sum, i) => sum + i.available, 0);
    const byItem = new Map(order.available.map(i => [i.itemId, i.available]));
    index.set(order.productionId, {order, available, byItem, canIssue:canIssueNotice(actor,order), steps:[]});
  }
  for (const notice of data.notices) {
    const row = index.get(notice.production_order_id);
    const step = noticeStep(actor, notice);
    if (step && row && row.order.id === notice.purchase_order_id) row.steps.push({...step, notice});
  }
  for (const row of index.values()) {
    if (actor.role === '工厂') row.inQueue = row.steps.some(step => step.allowed);
    else if (actor.role === '管理员') row.inQueue = row.available > 0 || row.steps.length > 0;
    else row.inQueue = row.canIssue || row.steps.some(step => step.notice.supply_user_id === actor.id);
  }
  return index;
}
