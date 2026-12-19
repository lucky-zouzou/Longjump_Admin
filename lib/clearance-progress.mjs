import {dates,localDay,round} from './clearance-model.mjs';
import {completeSalesDates} from './sales-completeness.mjs';

// Current pool time is a fallback for pre-upgrade reversals only. In both
// cases stockBatches checks that the timestamp lies between sale and reversal.
export const absorptionTimeSql=`CASE WHEN m.reference_type='销售冲销' AND m.qty_delta=0 THEN COALESCE(
 (SELECT json_extract(a.detail_json,'$.appliedAt') FROM audit_logs a WHERE a.entity_type='inventory_movement'
  AND a.entity_id=m.id AND a.action='sales.reversal.absorbed' AND json_extract(a.detail_json,'$.importId')=m.reference_id),
 (SELECT applied_at FROM qianyi_stock_pools p WHERE p.site=m.site AND p.sku=m.sku)) END`;

export const clearanceReportLabels={complete:'完整日报',missing:'缺报',partial:'部分日报／待确认',in_progress:'今日进行中',overlap:'报表重叠待核实'};

// List rows only need the two ledger totals. Use the same batch checks as
// the detail view without building a daily ledger for every SKU.
export function stockProgress(sales,flows,byImport){
 // ERP-managed sales normally have no local movements. When every line is
 // positive this can be verified directly without allocating a per-day ledger.
 if(flows.length===0&&sales.every(r=>r.qty>0)){
  return {netDeductedQty:0,stockMatched:sales.every(r=>{
   const src=byImport.get(r.import_id);
   return src?.inventory_effect==='external'&&src.business_date===r.business_date&&!!src.reversed_at===!!r.reversed_at;
  })};
 }
 const batches=stockBatches(sales,flows,byImport,false);
 return {stockMatched:batches.every(b=>b.matched),netDeductedQty:batches.reduce((n,b)=>n+b.netDeductedQty,0)};
}

function stockBatches(ownSales,flows,byImport,details=true){
 const groups=new Map();
 const group=id=>{
  if(!groups.has(id))groups.set(id,{records:[],moves:[]});
  return groups.get(id);
 };
 for(const sale of ownSales)group(sale.import_id).records.push(sale);
 for(const flow of flows)group(flow.reference_id).moves.push(flow);
 const result=[];
 for(const [id,{records,moves}] of groups){
  if(!moves.length&&!records.some(r=>r.qty>0))continue;
  const source=byImport.get(id);
  const originalQty=records.reduce((n,r)=>n+r.qty,0),qty=records.filter(r=>!r.reversed_at).reduce((n,r)=>n+r.qty,0);
  const deductedQty=-moves.filter(r=>r.reference_type==='销售导入').reduce((n,r)=>n+r.qty_delta,0);
  const reversedQty=moves.filter(r=>r.reference_type==='销售冲销').reduce((n,r)=>n+r.qty_delta,0);
  // The import header fixes the stock policy for this batch, including after ERP takeover.
  // Never infer it from the current settings or from the filename.
  const external=source?.inventory_effect==='external';
  const consistent=!!source&&records.length>0&&records.every(r=>!!r.reversed_at===!!source.reversed_at&&r.business_date===source.business_date);
  const absorbed=!external&&!!source?.reversed_at&&originalQty>0&&reversedQty===0&&moves.some(m=>
   m.reference_type==='销售冲销'&&m.qty_delta===0&&Date.parse(m.absorbed_at)>=Date.parse(source.created_at)&&Date.parse(m.absorbed_at)<=Date.parse(m.created_at));
  const matched=consistent&&(external?moves.length===0:
   deductedQty===originalQty&&(absorbed||reversedQty===originalQty-qty)&&moves.every(r=>r.reference_type==='销售导入'?r.qty_delta<=0:r.qty_delta>=0));
  if(!details){result.push({matched,netDeductedQty:deductedQty-reversedQty});continue;}
  // Preserve the business date and the mismatch for legacy imports without a header.
  result.push({id,external,absorbed,date:source?.business_date||moves[0]?.business_date||records[0]?.business_date||null,ref:source?.source_batch_ref||id,file:source?.file_name||'',importedAt:source?.created_at||null,
   originalQty,qty,deductedQty,reversedQty,netDeductedQty:deductedQty-reversedQty,matched,reversedAt:source?.reversed_at||null,
   movements:moves.map(m=>({id:m.id,kind:m.reference_type,delta:m.qty_delta,balanceAfter:m.balance_after,at:m.created_at}))});
 }
 return result;
}

// Read the importer's existing stock ledger. Clearance never writes a second
// stock movement. Business dates govern attribution; import timestamps do not.
export function clearanceProgress(line,{sales,imports,movements,now=new Date()}){
 const scope=r=>r.site===line.site&&r.channel===line.channel,own=r=>scope(r)&&r.sku===line.sku;
 const today=localDay(now,line.site),through=[line.ended_on||line.data.end,today].sort()[0];
 const allDays=line.started_on?dates(line.started_on,through):[];
 const inPeriod=r=>allDays.includes(r.business_date);
 const scopeSales=sales.filter(r=>scope(r)&&inPeriod(r)),scopeImports=imports.filter(r=>scope(r)&&inPeriod(r));
 const active=scopeSales.filter(r=>!r.reversed_at),complete=new Set(completeSalesDates(scopeImports,active));
 const ownSales=scopeSales.filter(own),flows=movements.filter(r=>own(r)&&inPeriod(r));
 const byImport=new Map(scopeImports.map(r=>[r.id,r]));
 const batches=stockBatches(ownSales,flows,byImport).sort((a,b)=>String(a.date||'').localeCompare(String(b.date||''))||a.id.localeCompare(b.id));
 const daily=allDays.map(date=>{
  const daySales=active.filter(r=>r.business_date===date),dayImports=scopeImports.filter(r=>r.business_date===date&&!r.reversed_at);
  const rows=daySales.filter(own),dayBatches=batches.filter(r=>r.date===date);
  const skuBatches=new Map();for(const r of daySales.filter(r=>r.qty>0)){const ids=skuBatches.get(r.sku)||new Set();ids.add(r.import_id);skuBatches.set(r.sku,ids);}
  const overlap=[...skuBatches.values()].some(ids=>ids.size>1),ongoing=date===today;
  const status=overlap?'overlap':ongoing?'in_progress':complete.has(date)?'complete':dayImports.some(r=>r.report_kind!=='cost')||rows.some(r=>r.qty>0)?'partial':'missing';
  const reportedQty=rows.reduce((n,r)=>n+r.qty,0),hasQty=rows.some(r=>r.qty>0)||complete.has(date);
  return {date,status,reportedQty,externalQty:dayBatches.reduce((n,b)=>n+(b.external?b.qty:0),0),qty:hasQty?reportedQty:null,stockMatched:dayBatches.every(r=>r.matched),
   deductedQty:dayBatches.reduce((n,r)=>n+r.deductedQty,0),reversedQty:dayBatches.reduce((n,r)=>n+r.reversedQty,0),
   netDeductedQty:dayBatches.reduce((n,r)=>n+r.netDeductedQty,0),batchIds:dayBatches.map(r=>r.id)};
 });
 const qty=daily.reduce((n,r)=>n+r.reportedQty,0),stockMatched=batches.every(r=>r.matched),overlapDays=daily.filter(r=>r.status==='overlap').map(r=>r.date);
 const knownRemaining=line.started_on&&stockMatched&&!overlapDays.length?Math.max(0,line.data.targetQty-qty):null;
 return {externalQty:daily.reduce((n,d)=>n+d.externalQty,0),from:line.started_on||null,through:line.started_on?through:null,qty,daily,batches,stockMatched,overlapDays,
  deductedQty:batches.reduce((n,r)=>n+r.deductedQty,0),reversedQty:batches.reduce((n,r)=>n+r.reversedQty,0),netDeductedQty:batches.reduce((n,r)=>n+r.netDeductedQty,0),
  completeDays:daily.filter(r=>r.status==='complete').length,missingDays:daily.filter(r=>r.status==='missing').map(r=>r.date),partialDays:daily.filter(r=>r.status==='partial').map(r=>r.date),
  knownRemaining,completionPct:knownRemaining==null?null:round(qty/line.data.targetQty*100),
  verified:daily.length>0&&stockMatched&&daily.every(r=>r.status==='complete')};
}
