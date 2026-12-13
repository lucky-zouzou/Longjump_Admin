import {localDay,shiftDay} from './promotion-model.mjs';
export function salesWindow(site,now=new Date()){const today=localDay(now,site);return {today,start:shiftDay(today,-7),end:shiftDay(today,-1)};}
export function last7Filters(site,now=new Date()){
 const {start,end}=salesWindow(site||'马来西亚',now);
 return {from:start,to:end,range:'last7'};
}
// The union of five local seven-day windows can span eight calendar labels.
/** @param {{windows?: Array<{start:string,end:string}>,from:string,to:string}} filters */
export function salesPeriodLabel({windows,from,to}){
 return windows?.some(w=>w.start!==from||w.end!==to)
  ?'近 7 个完整日，按各站当地昨日截止'
  :from+' — '+to;
}
// Reused by overview and sales dashboard. Consignment is revenue on sell-through, not dispatch.
export const offlineSalesSql=`SELECT s.business_date date,'印尼' site,'线下分销' channel,i.sku,si.qty,'IDR' currency,si.amount revenue,NULL adCost FROM wholesale_shipment_items si JOIN wholesale_shipments s ON s.id=si.shipment_id JOIN wholesale_order_items i ON i.id=si.order_item_id JOIN wholesale_orders o ON o.id=i.order_id WHERE o.sale_type<>'consignment' AND s.business_date BETWEEN ? AND ?
 UNION ALL SELECT r.business_date,'印尼','线下分销',i.sku,-CASE WHEN o.sale_type='consignment' THEN r.consignment_sold_qty ELSE r.qty END,'IDR',-CASE WHEN o.sale_type='consignment' THEN r.amount*r.consignment_sold_qty/r.qty ELSE r.amount END,NULL FROM wholesale_returns r JOIN wholesale_order_items i ON i.id=r.order_item_id JOIN wholesale_orders o ON o.id=i.order_id WHERE r.business_date BETWEEN ? AND ?
 UNION ALL SELECT c.business_date,'印尼','线下分销',i.sku,c.qty,'IDR',c.amount,NULL FROM wholesale_consignment_sales c JOIN wholesale_order_items i ON i.id=c.order_item_id WHERE c.business_date BETWEEN ? AND ?`;
