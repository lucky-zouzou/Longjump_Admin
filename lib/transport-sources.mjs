import {stockReadyQty} from './factory-stock.mjs';
import {fail, rows} from './purchase-documents.mjs';
import {hasPermission} from './permissions.mjs';
import {canManage, closed, orderNumber} from './transport-matching.mjs';

// Use the same commitments view as the shipment guards. Do not load the employee
// directory, document histories, prices or attachments to suggest an order.
export async function transportSources(db,actor,skus=null) {
  if (!hasPermission(actor.role,'transport.create')) fail(403,'当前岗位无权查看海运导入参考');
  const [orders,items,used,notices,warehouses]=await Promise.all([
    rows(db,`SELECT p.id,p.order_ref orderRef,p.month,p.series_name seriesName,p.factory_name factoryName,
      p.workflow_version workflowVersion,p.assigned_supply_user_id supplyUserId,p.status,
      o.id productionId,o.status productionStatus,o.qc_status qcStatus,c.closed_at historicalClosedAt,
      json_extract(COALESCE(p.quantity_document_json,p.document_json),'$.number') documentNumber
      FROM series_purchase_orders p JOIN series_production_orders o ON o.purchase_order_id=p.id
      LEFT JOIN historical_execution_closures c ON c.order_id=o.id ORDER BY p.updated_at DESC,p.id`),
    rows(db,`SELECT i.id,i.production_order_id,i.sku,i.planned_qty,i.stock_qty,i.produced_qty,
      COALESCE(i.dispatch_allocations_json,p.allocations_json) allocations
      FROM series_production_order_items i JOIN series_purchase_order_items p ON p.id=i.purchase_order_item_id
      ${skus?'WHERE i.sku IN (SELECT value FROM json_each(?))':''} ORDER BY i.id`,skus?[JSON.stringify(skus)]:[]),
    rows(db,'SELECT item_id,site,channel,SUM(qty) qty FROM production_scope_commitments GROUP BY item_id,site,channel'),
    rows(db,`SELECT id,production_order_id,purchase_order_id,supply_user_id,site,channel,warehouse_id,version,status,approval_status,
      packing_no,transport_batch_id,CASE WHEN status='confirmed' THEN items_json END items_json,
      CASE WHEN status='confirmed' THEN packing_json END packing_json
      FROM factory_dispatch_notices WHERE packing_no IS NOT NULL ORDER BY created_at DESC,id`),
    rows(db,'SELECT id,name,code,site,channel FROM warehouses WHERE active=1 ORDER BY site,channel,name')
  ]);
  const byId=new Map(),committed=new Map();
  for(const o of orders){
    o.orderRef=o.orderRef||o.documentNumber||o.id;
    o.available=[];
    byId.set(o.productionId,o);
  }
  for(const line of used){
    if(!committed.has(line.item_id))committed.set(line.item_id,[]);
    committed.get(line.item_id).push(line);
  }
  for(const i of items){
    const order=byId.get(i.production_order_id);
    if(!order)continue;
    const lines=committed.get(i.id)||[],plannedAllocations=JSON.parse(i.allocations||'[]');
    const available=closed(order)?0:Math.max(0,stockReadyQty(i,order.qcStatus)-lines.reduce((s,l)=>s+l.qty,0));
    const allocations=plannedAllocations.map(({site,channel,qty})=>({site,channel,
      qty:Math.max(0,qty-(lines.find(l=>l.site===site&&l.channel===channel)?.qty||0))}));
    order.available.push({itemId:i.id,sku:i.sku,available,allocations,plannedAllocations});
  }
  for(const n of notices){
    n.order_ref=byId.get(n.production_order_id)?.orderRef;
    n.items=JSON.parse(n.items_json||'[]').map(({itemId,sku})=>({itemId,sku}));
    n.packing={rows:(JSON.parse(n.packing_json||'{}').rows||[]).map(({itemId,sku,qty})=>({itemId,sku,qty}))};
  }
  return {orders,notices,warehouses};
}

// Explicit allowlist for the downloadable reference and the allocation form.
export async function transportReference(db,actor) {
  const data=await transportSources(db,actor);
  const active=data.orders.filter(o=>!closed(o)&&canManage(actor,o));
  const ids=new Set(active.map(o=>o.productionId));
  return {
    orders:active.map(o=>({orderRef:orderNumber(o),factoryName:o.factoryName,
      available:o.available.map(({sku,available,allocations})=>({sku,available,allocations}))})),
    notices:data.notices.filter(n=>ids.has(n.production_order_id)&&n.status==='confirmed'&&n.approval_status==='approved'
      &&!n.transport_batch_id&&(actor.role==='管理员'||actor.id===n.supply_user_id))
      .map(({order_ref,status,approval_status,packing_no,warehouse_id,site,channel,items,packing})=>
        ({order_ref,status,approval_status,packing_no,warehouse_id,site,channel,items,packing})),
    warehouses:data.warehouses,
    carriers:await rows(db,"SELECT name FROM business_partners WHERE type='carrier' AND active=1 AND assigned_user_id IS NOT NULL ORDER BY name")
  };
}
