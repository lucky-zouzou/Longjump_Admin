// Only advise on alternative references. The row must still match exactly on a second preview.
export const orderNumber = order => order.orderRef || order.document?.number || order.id;
export const sameScope = (a, b) => a.site === b.site && a.channel === b.channel;
export const scopeQuota = (allocations, row) => allocations.reduce((sum, a) => sum + (sameScope(a, row) ? Number(a.qty) : 0), 0);
export const closed = order => order.historicalClosedAt || [order.status, order.productionStatus].some(s => ['cancelled', 'closed'].includes(s));
export const canManage = (actor, order) => actor.role === '管理员' || (order.workflowVersion !== 1 && !order.supplyUserId) || order.supplyUserId === actor.id;

export function makeRecommendations(data, actor, offline) {
  const bySku = new Map();
  for (const order of data.orders) {
    if (closed(order) || !canManage(actor, order)) continue;
    for (const item of order.available) {
      if (!bySku.has(item.sku)) bySku.set(item.sku, []);
      bySku.get(item.sku).push({order, item});
    }
  }
  // Confirmed packing has already reserved its share. Use the packed quantity,
  // not the free balance, when suggesting that exact document.
  const packed = new Map();
  for (const n of data.notices) {
    if (offline || !n.packing_no || n.status !== 'confirmed' || n.approval_status !== 'approved'
        || n.transport_batch_id || (actor.role !== '管理员' && n.supply_user_id !== actor.id)) continue;
    const quantities = new Map();
    for (const line of n.packing.rows || []) quantities.set(line.itemId, (quantities.get(line.itemId) || 0) + line.qty);
    for (const [itemId, qty] of quantities) {
      if (!packed.has(itemId)) packed.set(itemId, []);
      packed.get(itemId).push({notice:n, qty});
    }
  }
  return (row, warehouse, notice, grouped, currentOrder) => {
    const packingNos = [], orders = [], balances = [];
    let maxQty = 0;
    for (const {order, item} of bySku.get(row.sku) || []) {
      const orderRef = orderNumber(order);
      // Never replace a valid source because an unrelated field (such as a warehouse) was wrong.
      if (notice ? order.productionId !== notice.production_order_id : currentOrder && currentOrder !== order) continue;
      const alternatives = (packed.get(item.itemId) || []).filter(({notice:n, qty}) =>
        sameScope(n, row) && (!warehouse || n.warehouse_id === warehouse.id) && row.qty === qty);
      if (!notice) for (const {notice:n} of alternatives) packingNos.push(n.packing_no);
      const used = grouped.get(item.itemId);
      const matching = alternatives.find(({notice:n}) => !notice || n.id === notice.id);
      const available = matching ? matching.qty : item.available - (used?.shippedQty || 0);
      const quota = matching ? matching.qty : scopeQuota(item.allocations, row) - scopeQuota(used?.allocations || [], row);
      const capacity = Math.min(available, quota);
      if (capacity > 0 && capacity < row.qty && !notice) balances.push({orderRef, qty:capacity});
      maxQty = Math.max(maxQty, capacity);
      if (row.orderRef !== orderRef && Math.min(available, quota) >= row.qty && (!notice || matching)) {
        const option = {orderRef, available, quota, seriesName:order.seriesName, month:order.month};
        if (matching) orders.unshift(option);
        else orders.push(option);
      }
    }
    return {orders, packingNos, maxQty, balances};
  };
}

export function noticeProblem(notice) {
  if (notice.transport_batch_id || notice.status === 'linked') return {message:'已转海运，请在海运批次查看原记录，勿重复导入', page:'batches'};
  if (notice.status === 'cancelled') return {message:'已取消，请在发货通知中核对替代单号'};
  if (notice.approval_status !== 'approved') return {message:'发货通知尚未获批，请先在发货通知中审核', owner:'管理员'};
  if (notice.status === 'packing_submitted') return {message:'装箱清单尚未复核，请在发货通知中核对并确认装箱明细'};
  if (notice.status === 'issued') return {message:'请先在发货通知中提交实际装箱清单，再由供应链复核', owner:'工厂'};
  return null;
}
