import {hasPermission} from './permissions.mjs';
import {transportSources} from './transport-sources.mjs';
import {packingTransportContext} from './factory-documents.mjs';
import {validateImportRows} from './tabular-import.mjs';
import {TransportVoidError} from './transport-void.mjs';
import {orderNumber, sameScope, scopeQuota, closed, canManage, makeRecommendations, noticeProblem} from './transport-matching.mjs';

const fail = (status, message) => { throw new TransportVoidError(status, message); };
const normalizedNo = no => no.normalize('NFKC').trim().toUpperCase();
const problem = (row, message, info = {}) => ({row, message, owner:'供应链', page:'fulfillment', ...info});

async function checkedPackings(db, actor, rows, notices) {
  const checks = new Map();
  for (const row of rows) {
    const number = row.packingNo;
    if (!number || checks.has(number)) continue;
    const notice = notices.find(n => n.packing_no === number);
    if (!notice) {
      checks.set(number, {unknown:true, message:'在系统中未找到，请从发货通知复制已复核单号。如已线下发货且无系统装箱单，请改用线下补录送审'});
      continue;
    }
    const reference = {noticeId:notice.id, noticeVersion:notice.version};
    const issue = noticeProblem(notice);
    if (issue) {
      checks.set(number, issue);
      continue;
    }
    try {
      const {items} = await packingTransportContext(db, actor, reference);
      checks.set(number, {notice, reference, row:row._row, expected:new Map(items.map(i => [i.productionOrderItemId, i.shippedQty]))});
    } catch (e) {
      if (e.status !== 403 && e.status !== 409 && e.status !== 404) throw e;
      checks.set(number, {message:e.message});
    }
  }
  return checks;
}

function addQuantity(grouped, item, row, warehouseId, packed) {
  const input = grouped.get(item.itemId) || {productionOrderItemId:item.itemId, shippedQty:0, allocations:[]};
  const destination = input.allocations.find(a => a.warehouseId === warehouseId);
  if (!packed) {
    if (destination) return '同一采购订单、SKU 和目的仓重复，请合并数量后再导入';
    const qty = input.shippedQty + row.qty;
    const quota = scopeQuota(item.allocations, row);
    if (!Number.isSafeInteger(item.available) || !Number.isSafeInteger(quota)) return '订单可发量或站点份额数据有误，请核对生产单和站点分配';
    if (qty > item.available) return `累计 ${qty} 件，扣除已发货和通知占用后仅可发 ${item.available} 件，请核对质检、现货和发货通知`;
    const scopeQty = scopeQuota(input.allocations, row) + row.qty;
    if (scopeQty > quota) return `${row.site} · ${row.channel} 剩余份额 ${quota} 件，本批累计 ${scopeQty} 件，请核对目的地或先申请调整站点份额并获批`;
  }
  input.shippedQty += row.qty;
  if (destination) destination.qty += row.qty;
  else input.allocations.push({site:row.site, channel:row.channel, warehouseId, qty:row.qty});
  grouped.set(item.itemId, input);
}

export async function previewTransportImport(db, actor, p) {
  if (!hasPermission(actor.role, 'transport.create')) fail(403, '当前岗位没有创建海运权限');
  const mode = p.mode ?? 'standard', offline = mode === 'offline';
  if (!offline && mode !== 'standard') fail(400, '请选择系统装箱单或线下补录模式');
  let parsed;
  try { parsed = validateImportRows('transport', p.rows); }
  catch (e) { fail(400, e.message); }
  const errors = parsed.errors.map(e => problem(e.row, e.message));
  const data = await transportSources(db, actor, [...new Set(parsed.rows.map(r=>r.sku))]);
  const {warehouses} = data;
  const suggest = makeRecommendations(data, actor, offline);
  const packingNo = parsed.rows.find(r => r.packingNo)?.packingNo;
  const externalConflicts = new Set(data.notices.filter(n => n.packing_no).map(n => normalizedNo(n.packing_no)));
  const checks = offline ? new Map() : await checkedPackings(db, actor, parsed.rows, data.notices);
  const matched = [], grouped = new Map(), snapshots = [];

  for (const r of parsed.rows) {
    const issues = [], advice = {};
    const packing = checks.get(r.packingNo), notice = packing?.notice;
    if (offline) {
      if (!r.packingNo) issues.push('线下补录每行须填写外部装箱单号');
      else if (externalConflicts.has(normalizedNo(r.packingNo))) issues.push('该单号已存在系统装箱记录，请核对发货通知并按系统装箱单导入，不能重复补录');
      else if (packingNo !== r.packingNo) issues.push('一次线下补录只能使用一个外部装箱单号，请按实际装箱单拆分文件');
    } else if (packing?.message) {
      issues.push(`装箱单「${r.packingNo}」${packing.message}`);
      if (packing.page) advice.page = packing.page;
      if (packing.owner) advice.owner = packing.owner;
    } else if (packingNo && !r.packingNo) issues.push('有装箱单号和无装箱单号的明细不能混用，请补齐单号或拆分导入');

    const scope = warehouses.filter(w => sameScope(w, r));
    const ws = scope.filter(w => w.name === r.warehouseName || w.code === r.warehouseName);
    const warehouse = ws.length === 1 ? ws[0] : null;
    if (notice && !sameScope(notice, r)) issues.push(`装箱单目的地是 ${notice.site} · ${notice.channel}，请核对站点、渠道和目的仓`);
    else if (!warehouse || (notice && warehouse.id !== notice.warehouse_id)) {
      const options = notice ? scope.filter(w => w.id === notice.warehouse_id) : scope;
      advice.warehouses = options.map(w => w.name);
      issues.push(options.length ? '目的仓未匹配，请选择该站点和渠道对应的启用仓库' : '未找到对应的启用目的仓，请在仓库管理中核对站点、渠道和启用状态');
    }

    const orders = data.orders.filter(o => orderNumber(o) === r.orderRef);
    const order = orders.length === 1 ? orders[0] : null;
    const items = order?.available.filter(i => i.sku === r.sku) || [];
    const item = items.length === 1 ? items[0] : null;
    if (!order) issues.push(!r.orderRef ? '请确认采购订单号' : orders.length ? '采购订单号匹配多单，请先核对订单编号' : '未找到采购订单，请核对系统采购订单号');
    else if (closed(order)) issues.push('该采购订单已取消或历史结转关单，请在采购订单中核对原单');
    else if (offline && !canManage(actor, order)) issues.push('请由该采购订单的供应链负责人补录');
    else if (notice && (notice.production_order_id !== order.productionId || notice.purchase_order_id !== order.id)) issues.push(`装箱单对应其他采购订单，请核对${notice.order_ref || '原单'}`);
    else if (!item) issues.push('采购订单内未找到唯一的该 SKU，请核对订单与商品编码');
    else if (!offline && !r.packingNo && !packingNo && order.workflowVersion === 1) issues.push('新版订单须填写已复核装箱单号，请核对发货通知，由工厂提交装箱清单并经供应链复核');
    else if (notice) {
      const qty = packing.expected.get(item.itemId);
      if (!qty) issues.push(`装箱单「${r.packingNo}」不含此 SKU 或明细重复，请核对装箱清单`);
      else if (qty !== r.qty) issues.push(`装箱单「${r.packingNo}」已复核 ${qty} 件，文件为 ${r.qty} 件，请按实发汇总数量核对`);
      if (qty) packing.expected.delete(item.itemId);
    }
    if (!issues.length) {
      const issue = addQuantity(grouped, item, r, warehouse.id, !!notice);
      if (issue) issues.push(issue);
    }
    if (issues.length) {
      if (scope.length && (!packing || packing.unknown || notice)) {
        const {orders:options, packingNos, maxQty, balances} = suggest(r, warehouse, notice, grouped, item && order);
        if (options.length) advice.orders = options;
        if (packingNos.length) advice.packingNos = packingNos;
        if (!options.length && !notice && !packingNos.length && !closed(order||{})) {
          if (balances.length && maxQty < r.qty) {
            const total=balances.reduce((sum,o)=>sum+o.qty,0);
            const references=balances.slice(0,5).map(o=>o.orderRef+' 可发 '+o.qty+' 件').join('、');
            const gap=total < r.qty ? '还差 '+(r.qty-total)+' 件，请核对原单、质检或申请调整份额' : '合计可覆盖，请按发货凭据拆成多行，每行对应一张采购单';
            issues.push(`${references}${balances.length>5?'等 '+balances.length+' 张订单':''}。文件为 ${r.qty} 件，${gap}`);
          } else if (!item) issues.push('该站点渠道没有可发候选，请核对订单、质检及剩余份额');
        }
      }
      errors.push(problem(r._row, `${r.orderRef || '未填订单'} / ${r.sku}：${issues.join('。')}`, advice));
      continue;
    }
    matched.push({...r, warehouseId:warehouse.id, productionId:order.productionId, itemId:item.itemId, available:item.available, allocations:item.allocations});
    snapshots.push([order.id, order.workflowVersion, order.status, order.productionStatus, order.qcStatus, order.supplyUserId, item.plannedAllocations]);
  }

  const notices = [];
  for (const [number, check] of checks) {
    if (!check.notice) continue;
    notices.push(check.reference);
    if (check.expected.size && !errors.some(e => e.row === check.row)) {
      const missing = [...check.expected].map(([id, qty]) => `${check.notice.items.find(i => i.itemId === id)?.sku || id} ${qty} 件`);
      errors.push(problem(check.row, `装箱单「${number}」缺少 ${missing.join('、')}，请补齐整张已复核清单`));
    }
  }
  if (grouped.size > 500) errors.push(problem(0, '每批最多导入 500 条不同的采购订单明细，请按完整装箱单拆分文件'));
  const items = [...grouped.values()];
  const payload = {items, ...(notices.length ? {notices} : {})};
  if (notices.length === 1) Object.assign(payload, notices[0]);
  const canonical = JSON.stringify({mode, matched, snapshots, payload});
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const sourceKey = Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
  return {ok:errors.length === 0, errors, rows:matched, totalQty:items.reduce((n, i) => n + i.shippedQty, 0), sourceKey, payload};
}
