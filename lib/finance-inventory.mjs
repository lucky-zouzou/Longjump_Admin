import {inventoryAuthority} from './qianyi-inventory-view.mjs';
import {loadTransitLots} from './transit-stock.mjs';
import {effectiveCost} from './effective-cost.mjs';
import {financeRows as rows} from './finance-periods.mjs';
import {costContext} from './cost-source-context.mjs';
// Physical buckets are disjoint: reserved is part of sellable book stock, not
// additional stock. Consigned unsold goods remain owned inventory outside it.
export async function inventoryValuation(db){
 const [balances,transit,consigned,offsite,context]=await Promise.all([
 rows(db,'SELECT * FROM inventory_balances'),
 loadTransitLots(db),
 rows(db,`SELECT i.sku,i.id,COALESCE((SELECT SUM(si.qty) FROM wholesale_shipment_items si WHERE si.order_item_id=i.id),0)-COALESCE((SELECT SUM(r.qty-r.consignment_sold_qty) FROM wholesale_returns r WHERE r.order_item_id=i.id),0)-COALESCE((SELECT SUM(c.qty) FROM wholesale_consignment_sales c WHERE c.order_item_id=i.id),0) qty FROM wholesale_order_items i JOIN wholesale_orders o ON o.id=i.order_id WHERE o.sale_type='consignment'`),
 rows(db,'SELECT sku,SUM(available+reserved) qty FROM wholesale_offsite_balance GROUP BY sku HAVING SUM(available+reserved)<>0'),
 costContext(db)]);
 const map=new Map(),get=(site,channel,sku)=>{const key=[site,channel,sku].join('|');if(!map.has(key))map.set(key,{site,channel,sku,available:0,reserved:0,pending:0,quarantine:0,transit:0,consigned:0,anomalies:[]});return map.get(key);};
 const authority=await inventoryAuthority(db);
 for(const b of authority.source==='qianyi'?[]:balances){const v=get(b.site,b.channel,b.sku);v.available=b.qty-b.reserved_qty;v.reserved=b.reserved_qty;v.pending=b.pending_shelf_qty;v.quarantine=b.quarantine_qty;if([v.available,v.reserved,v.pending,v.quarantine].some(n=>!Number.isSafeInteger(n)||n<0))v.anomalies.push('库存结构异常');}
 for(const t of transit)get(t.site,t.channel,t.sku).transit+=t.qty;
 for(const c of consigned){const v=get('印尼','线下分销',c.sku);v.consigned+=c.qty;if(c.qty<0)v.anomalies.push('寄售实销/退货数量异常');}
 for(const row of offsite){
  const v=get('印尼','线下分销',row.sku);
  v.offsite=row.qty;
  if(row.qty<0)v.anomalies.push('仓外退货数量异常');
 }
 // ERP allocated/unavailable stock is physically present but excluded from
 // channel sellable quotas. Keep it separate so finance does not lose assets.
 const erpPools=authority.source==='qianyi'?[]:await rows(db,"SELECT * FROM qianyi_stock_pools WHERE applied_at<>''");
 for(const p of authority.physical){const v=get(p.site,'千易实物',p.sku);v.sourceState=p.state;v.sourceSeenAt=p.last_seen_at;v.historicalTotal=p.state==='missing'?p.total:null;if(p.state==='current'){v.available=p.available;v.reserved=p.allocated;v.quarantine=p.unavailable;}else v.anomalies.push('本次未返回，历史值不计当前实物');}
 if(authority.source==='qianyi')for(const b of balances)if(!authority.excluded?.includes(b.sku)&&!authority.physical.some(p=>p.site===b.site&&p.sku===b.sku)){const v=get(b.site,'千易实物',b.sku);v.sourceState='unread';v.anomalies.push('千易实物尚未读取');}
 for(const p of erpPools)if(p.external_allocated||p.external_unavailable){const v=get(p.site,'千易仓库占用',p.sku);v.reserved=p.external_allocated;v.quarantine=p.external_unavailable;v.anomalies.push('千易占用/不可用量，待核对实际成本批次');}
 const valuationDocs=await rows(db,"SELECT * FROM finance_documents d WHERE kind='inventory_valuation' AND revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key) AND status='active'");
 const all=[...map.values()].map(v=>{
  const ref=effectiveCost(context.products,v.site,v.sku,new Date().toISOString().slice(0,10));
  const lots=context.state.lots.filter(l=>l.sku===v.sku&&l.ticket.site===v.site&&l.ticket.channel===v.channel),known=lots.filter(l=>l.ticket.reviewed_at&&!l.estimated&&!l.missing.length&&l.remainingQty>=0);
  const buckets=['available','reserved','pending','quarantine','transit','consigned',...(v.offsite?['offsite']:[])].map(bucket=>({bucket,qty:v[bucket],referenceValueCny:v.anomalies.length||ref?.basis!=='landed'||ref.total==null?null:Math.round(v[bucket]*ref.total/100)/100}));
  const certificate=valuationDocs.find(d=>d.site===v.site&&d.channel===v.channel&&JSON.parse(d.data_json).sku===v.sku),cert=certificate?JSON.parse(certificate.data_json):null;
  const certifiedLots=cert?cert.lots.map(c=>context.state.lots.find(l=>l.ticket.business_key===c.ticketKey&&l.lineKey===c.lineKey)).filter(Boolean):[];
  const verified=(!v.sourceState||v.sourceState==='current')&&cert&&certifiedLots.length===cert.lots.length&&cert.basis===valuationBasis({...v,buckets},certifiedLots);
  return {...v,buckets,totalQty:v.sourceState&&v.sourceState!=='current'?null:buckets.reduce((s,b)=>s+b.qty,0),reference:ref?{id:ref.id,version:ref.version,basis:ref.basis,unitCny:ref.total==null?null:ref.total/10000}:null,referenceValueCny:buckets.some(b=>b.referenceValueCny==null)?null:Math.round(buckets.reduce((s,b)=>s+b.referenceValueCny,0)*100)/100,batchRemainingQty:lots.reduce((s,l)=>s+l.remainingQty,0),batchKnownValueCny:known.length?known.reduce((s,l)=>s+Object.values(l.remaining).reduce((n,v)=>n+v,0),0)/100:null,batchPending:lots.length-known.length,actualValueCny:verified?certificate.amount_minor/100:null,valuationKey:certificate?.business_key||null,valuationRevision:certificate?.revision||0,valuationStatus:verified?'实物与实际批次已核对':certificate?'库存或成本已变化，需重新核对':'待核对实物与批次对应关系',lots:lots.map(l=>({ticket:l.ticket.business_key,line:l.lineKey,qty:l.remainingQty,costVersion:l.ticket.revision,reviewed:!!l.ticket.reviewed_at,estimated:l.estimated}))};
 });
 return {asOf:new Date().toISOString(),rows:all,totals:{qty:all.some(r=>r.totalQty==null)?null:all.reduce((s,r)=>s+r.totalQty,0),knownQty:all.reduce((s,r)=>s+(r.totalQty||0),0),unknownQuantityRows:all.filter(r=>r.totalQty==null).length,knownReferenceValueCny:Math.round(all.reduce((s,r)=>s+(r.referenceValueCny||0),0)*100)/100,unknownValueRows:all.filter(r=>r.referenceValueCny==null).length,actualValueCny:all.length&&all.every(r=>r.actualValueCny!=null)?Math.round(all.reduce((s,r)=>s+r.actualValueCny,0)*100)/100:null,knownActualValueCny:Math.round(all.reduce((s,r)=>s+(r.actualValueCny||0),0)*100)/100,unverifiedActualRows:all.filter(r=>r.actualValueCny==null).length},method:'现货可售、预留、待上架、隔离、海运在途、客户处寄售未售及仓外退货分列。仓外退货含已锁定未交接的数量，不计入仓库可售。完整到仓参考成本仅估算占用资金。批次未关联余额并非实际盘点存货，财务确认实物与批次数量对应后列示实际价值；数量或成本版本变化后需复核。'};
}

export function valuationBasis(row,lots){return JSON.stringify({site:row.site,channel:row.channel,sku:row.sku,buckets:row.buckets.map(b=>[b.bucket,b.qty]),lots:lots.map(l=>[l.ticket.business_key,l.lineKey,l.ticket.id,l.ticket.reviewed_at,l.remainingQty,l.remaining]).sort((a,b)=>String(a[0]+a[1]).localeCompare(String(b[0]+b[1])))});}
