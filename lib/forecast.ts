import {currentInventory,planningInventory} from './qianyi-inventory-view.mjs';
import {historicalExecutionClosures} from './historical-execution.mjs';
import {transitLots} from './transit-stock.mjs';
import {localDay} from './promotion-model.mjs';
import {forecastPlan} from './forecast-model.mjs';
import {prorateAllocations} from './rules.mjs';
type AnyRow=Record<string,unknown>;
type Allocation={site:string;channel:string;qty:number};
const indexById=(rows:AnyRow[])=>new Map(rows.map(r=>[r.id,r]));
const parseJson=<T=unknown>(v:unknown,f:T):T=>{try{return JSON.parse(String(v))}catch{return f}};
const cleanText=(v:unknown,n:number)=>String(v||'').slice(0,n);
type ForecastActor={role:string;site?:string|null;channel?:string|null};
export async function loadForecast(db:D1Database,actor:ForecastActor,asOf?:string,focusKey?:string|ReadonlySet<string>):Promise<{suggestions:AnyRow[];salesDaily:AnyRow[];policies:AnyRow[]}>{
 if(!asOf){
  const now=new Date(),sites=actor.role==='运营'?[actor.site!]:['马来西亚','印尼','泰国','越南','菲律宾'];
  const siteDays=new Map<string,string>(sites.map((site:string)=>[site,localDay(now,site)])),days=[...new Set<string>(siteDays.values())],parts=[];
  for(const day of days){const part=await loadForecast(db,actor,day,focusKey),matches=(r:AnyRow)=>{const site=String(r.site);if(!siteDays.has(site))siteDays.set(site,localDay(now,site));return siteDays.get(site)===day;};parts.push({...part,suggestions:part.suggestions.filter(matches),salesDaily:part.salesDaily.filter(matches)});}
  return {suggestions:parts.flatMap(p=>p.suggestions),salesDaily:parts.flatMap(p=>p.salesDaily),policies:parts[0]?.policies||[]};
 }
 const all=async(sql:string,args:unknown[]=[]):Promise<AnyRow[]> => (await db.prepare(sql).bind(...args).all()).results||[];
 const chinaDate=(offset=0)=>new Date(Date.parse(asOf)+offset*86400000).toISOString().slice(0,10);
 const daysFromToday=(v:unknown)=>/^\d{4}-\d{2}-\d{2}$/.test(String(v))?Math.ceil((Date.parse(String(v))-Date.parse(asOf))/86400000):null;
 const scope=actor.role==='运营'?{clause:' WHERE site=? AND channel=?',args:[actor.site,actor.channel]}:{clause:'',args:[]};
 // A factory queue only needs forecasts for the SKU allocations on its open orders.
 const keys=typeof focusKey==='string'?new Set([focusKey]):focusKey??null;
 const skuArgs=keys?[JSON.stringify([...new Set([...keys].map(k=>k.split('|')[2]))])]:[];
 const skuFilter='sku IN (SELECT value FROM json_each(?))';
 const readRows=(table:string,filter=skuFilter,scoped=false)=>{
   const base=scoped?scope.clause:'';
   return all('SELECT * FROM '+table+base+(keys?(base?' AND ':' WHERE ')+filter:''),[...(scoped?scope.args:[]),...skuArgs]);
 };
 const [inventoryRaw,skuSettings,batches,productionOrderRows,productionItemRows,purchaseItems,shipmentRows,shipmentItemRows,transportLegRows,transportItemRows,transportLegItemRows,receipts,policies,corrections]=await Promise.all([
   readRows('inventory_balances',skuFilter,true),readRows('sku_settings'),readRows('production_batches'),
   readRows('series_production_orders',`id IN (SELECT production_order_id FROM series_production_order_items WHERE ${skuFilter})`),
   readRows('series_production_order_items'),readRows('series_purchase_order_items'),
   readRows('shipment_batches',`id IN (SELECT batch_id FROM shipment_batch_items WHERE ${skuFilter})`),readRows('shipment_batch_items'),
   readRows('transport_legs',`id IN (SELECT leg_id FROM transport_leg_items WHERE ${skuFilter})`),readRows('transport_batch_items'),
   readRows('transport_leg_items'),readRows('shipment_receipt_items',`batch_item_id IN (SELECT id FROM shipment_batch_items WHERE ${skuFilter})`),
   readRows('supply_policies',skuFilter,true),readRows('sales_demand_corrections',skuFilter,true)
 ]);
 const now=Date.now();
 const inventory=(await currentInventory(db,inventoryRaw)).map((r:AnyRow)=>planningInventory(r,now));
 const historicalClosed=new Set((await historicalExecutionClosures(db)).map((r:AnyRow)=>r.order_id));
 const purchaseItemById=indexById(purchaseItems);
 const transportLegById=indexById(transportLegRows);
 const transportBatchItemSourceById=indexById(transportItemRows);
 // Index shipment allocations once instead of rescanning every batch for each production line.
 const shippedByProductionItem=new Map<unknown,number>();
 const dispatched=new Map<unknown,Allocation[]>();
 const addAllocation=(id:unknown,a:Allocation)=>{
   const list=dispatched.get(id)??[];
   list.push(a);
   dispatched.set(id,list);
 };
 for(const r of [...shipmentItemRows,...transportItemRows]){
   const id=r.production_order_item_id;
   shippedByProductionItem.set(id,(shippedByProductionItem.get(id)||0)+Number(r.shipped_qty));
 }
 for(const r of shipmentItemRows){
   for(const a of parseJson<Allocation[]>(r.allocations_json,[]))addAllocation(r.production_order_item_id,a);
 }
 for(const li of transportLegItemRows){
   const source=transportBatchItemSourceById.get(li.batch_item_id),leg=transportLegById.get(li.leg_id);
   if(leg&&leg.stage!=='voided'&&source)addAllocation(source.production_order_item_id,
     {site:String(leg.site),channel:String(leg.channel),qty:Number(li.qty)});
 }
    const cutoff56 = chinaDate(-56);
    const [salesDaily, importCoverage] = await Promise.all([
      all(`SELECT business_date,site,channel,sku,SUM(qty) qty FROM sales_records${scope.clause ? scope.clause + " AND " : " WHERE "}reversed_at IS NULL AND business_date>=? AND business_date<=? AND qty>0 ${keys?" AND "+skuFilter:""} GROUP BY business_date,site,channel,sku`, [...scope.args,cutoff56,chinaDate(-1),...skuArgs]),
      all(`WITH overlapping AS (
        SELECT DISTINCT site,channel,business_date FROM (
          SELECT site,channel,business_date,sku FROM sales_records${scope.clause ? scope.clause + " AND " : " WHERE "}qty>0 AND reversed_at IS NULL AND business_date BETWEEN ? AND ?
          GROUP BY site,channel,business_date,sku HAVING COUNT(DISTINCT import_id)>1
        )
      ), eligible AS (SELECT * FROM sales_complete_imports${scope.clause ? scope.clause + " AND " : " WHERE "}reversed_at IS NULL AND report_kind IN ('complete','zero') AND business_date BETWEEN ? AND ?)
      SELECT i.site,i.channel,COUNT(DISTINCT i.business_date) data_days,MAX(i.business_date) last_sale_date,GROUP_CONCAT(DISTINCT i.business_date) imported_dates
      FROM eligible i LEFT JOIN overlapping o ON o.site=i.site AND o.channel=i.channel AND o.business_date=i.business_date
      WHERE o.business_date IS NULL GROUP BY i.site,i.channel`, [...scope.args,cutoff56,chinaDate(-1),...scope.args,cutoff56,chinaDate(-1)]),
    ]);
    const dayKeys = Array.from({length:56},(_,index)=>chinaDate(index-56));
    const dayIndex = new Map(dayKeys.map((date,index)=>[date,index]));
    const dailySales = new Map<string,number[]>();
    for (const row of salesDaily) {
      const key = `${row.site}|${row.channel}|${row.sku}`;
      const values = dailySales.get(key) ?? Array(56).fill(0);
      const index = dayIndex.get(String(row.business_date));
      if (index !== undefined) values[index] += Number(row.qty || 0);
      dailySales.set(key,values);
    }
    // Wholesale demand follows the actual stock allocation, not two copies of the sale.
    const wholesaleDaily=actor.role==='运营'&&actor.site!=='印尼'?[]:await all(`
      SELECT s.business_date date,i.sku,i.order_id,j.value allocation,1 direction
      FROM wholesale_shipment_items si JOIN wholesale_shipments s ON s.id=si.shipment_id
      JOIN wholesale_order_items i ON i.id=si.order_item_id JOIN json_each(si.allocations_json) j
      WHERE s.business_date BETWEEN ? AND ? ${keys?" AND i."+skuFilter:""}
      UNION ALL
      SELECT r.business_date,i.sku,i.order_id,j.value,-1 FROM wholesale_returns r
      JOIN wholesale_order_items i ON i.id=r.order_item_id JOIN json_each(r.allocations_json) j
      WHERE r.business_date BETWEEN ? AND ? ${keys?" AND i."+skuFilter:""}`,
      [cutoff56,chinaDate(-1),...skuArgs,cutoff56,chinaDate(-1),...skuArgs]);
    const offlineSales=new Map<string,number[]>(), offlineStarts=new Map<string,number>();
    const ordersByScope=new Map<string,Map<string,{day:number,qty:number}>>();
    for(const row of wholesaleDaily){
      const a=parseJson<AnyRow>(row.allocation,{}),key=`印尼|${a.channel}|${row.sku}`,index=dayIndex.get(String(row.date));
      if(index===undefined||!a.channel||!(Number(a.qty)>0))continue;
      const qty=Number(a.qty)*Number(row.direction),values=offlineSales.get(key)??Array(56).fill(0);
      values[index]+=qty;
      offlineSales.set(key,values);
      const orders=ordersByScope.get(key)??new Map<string,{day:number,qty:number}>(),order=orders.get(String(row.order_id))??{day:56,qty:0};
      if(qty>0){
        order.day=Math.min(order.day,index);
        offlineStarts.set(key,Math.min(offlineStarts.get(key)??56,index));
      }
      order.qty+=qty;
      orders.set(String(row.order_id),order);
      ordersByScope.set(key,orders);
    }
    const coverage = new Map<string,AnyRow>(importCoverage.map((row:AnyRow)=>[`${row.site}|${row.channel}`,row]));
    const settings = new Map<string, AnyRow>(skuSettings.map((r:AnyRow) => [String(r.sku), r]));
    const seaTransit = new Map<string,number>();
    const productionPipeline = new Map<string,number>();
    const productionArrivals = new Map<string,AnyRow[]>();
    const productionOrderById = indexById(productionOrderRows);
    const policiesByKey = new Map(policies.map(r=>[`${r.site}|${r.channel}|${r.sku}`,r]));
    const correctionsByKey = new Map<string,AnyRow[]>();
    for(const r of corrections){const k=`${r.site}|${r.channel}|${r.sku}`;correctionsByKey.set(k,[...(correctionsByKey.get(k)||[]),r]);}
    const warehousePending = new Map<string,number>();
    const seaArrivals = new Map<string,Array<{qty:number;etaDate:string;days:number|null}>>();
    for (const batch of batches.filter((row) => !["arrived","completed","shelf_pending","on_shelf"].includes(String(row.stage)))) {
      for (const allocation of parseJson<Array<{site:string;channel:string;qty:number}>>(batch.allocations_json, [])) {
        const key = `${allocation.site}|${allocation.channel}|${batch.sku}`;
        const qty = Number(allocation.qty || 0);
        if (["supply_confirm","factory_production","channel_allocation"].includes(String(batch.stage))) {
          productionPipeline.set(key,(productionPipeline.get(key)??0)+qty);
        }
      }
    }
    for(const item of productionItemRows){
      const order=productionOrderById.get(item.production_order_id);
      if(!order||order.status==="cancelled"||historicalClosed.has(order.id))continue;
      const purchaseItem=purchaseItemById.get(item.purchase_order_item_id);
      if(!purchaseItem) continue;
      const baseQty=["failed","rejected"].includes(String(order.qc_status))?Number(item.stock_qty||0):["completed","completed_with_variance"].includes(String(order.status))?Math.min(Number(item.planned_qty),Number(item.produced_qty||0)+Number(item.stock_qty||0)):Number(item.planned_qty||0);
      const remaining=Math.max(0,baseQty-(shippedByProductionItem.get(item.id)??0));
      const allocations=parseJson<Allocation[]>(item.dispatch_allocations_json||purchaseItem.allocations_json,[]).map(a=>({...a}));
      const debit=(site:string,channel:string,qty:number)=>{const a=allocations.find(a=>a.site===site&&a.channel===channel);if(a)a.qty=Math.max(0,a.qty-qty);};
      for(const a of dispatched.get(item.id)??[])debit(a.site,a.channel,Number(a.qty));
      for(const allocation of prorateAllocations(allocations,Math.min(remaining,allocations.reduce((s,a)=>s+a.qty,0)))){
        const key=`${allocation.site}|${allocation.channel}|${item.sku}`;
        productionPipeline.set(key,(productionPipeline.get(key)??0)+allocation.qty);
        const promise=daysFromToday(order.promised_completion_date),policy=policiesByKey.get(key)||{},setting=settings.get(String(item.sku))||{};
        // A promise estimates arrival, never warehouse receipt. Expired promises are unresolved.
        const days=promise!=null&&promise>=0&&order.status!=="pending_acceptance"?promise+Number(policy.transport_days??setting.sea_lead_days??35):null;
        productionArrivals.set(key,[...(productionArrivals.get(key)||[]),{qty:allocation.qty,days,orderId:order.id,basis:'工厂承诺完工日加运输周期，待实际交付验证'}]);
      }
    }
    const shipmentById=indexById(shipmentRows);
    for(const item of shipmentItemRows){
      const shipment=shipmentById.get(item.batch_id);
      if(!shipment||["shelf_pending","on_shelf"].includes(String(shipment.stage))) continue;
      const remaining=Math.max(0,Number(item.shipped_qty||0)-Number(item.received_qty||0));
      for(const allocation of prorateAllocations(parseJson(item.allocations_json,[]),remaining)){
        const key=`${allocation.site}|${allocation.channel}|${item.sku}`;
        if(shipment.stage==="channel_allocation") productionPipeline.set(key,(productionPipeline.get(key)??0)+allocation.qty);

      }
    }
    for(const item of transportLegItemRows){
      const leg=transportLegById.get(item.leg_id),source=transportBatchItemSourceById.get(item.batch_item_id);
      if(!leg||!source||["on_shelf","voided"].includes(String(leg.stage))) continue;
      const key=`${leg.site}|${leg.channel}|${item.sku}`;
      const remainingTransit=Math.max(0,Number(item.qty||0)-Number(item.received_qty||0));
      if(leg.stage==="booking") productionPipeline.set(key,(productionPipeline.get(key)??0)+remainingTransit);
      const pending=Number(item.pending_shelf_qty||0);
      if(pending>0) warehousePending.set(key,(warehousePending.get(key)??0)+pending);
    }
    for(const lot of transitLots({batches,shipmentRows,shipmentItemRows,receipts,transportLegRows,transportLegItemRows})){
      const key=`${lot.site}|${lot.channel}|${lot.sku}`,lots=seaArrivals.get(key)||[];
      seaTransit.set(key,(seaTransit.get(key)||0)+lot.qty);
      lots.push({qty:lot.qty,etaDate:cleanText(lot.eta,10),days:daysFromToday(lot.eta)});seaArrivals.set(key,lots);
    }
    const visibleKey=(key:string)=>{
      if(actor.role!=="运营") return true;
      const [site,channel]=key.split("|");
      return site===actor.site&&channel===actor.channel;
    };
    const inventoryByKey=new Map<string,AnyRow>(inventory.map((row)=>[`${row.site}|${row.channel}|${row.sku}`,row]));
    const suggestionKeys=new Set<string>([...inventoryByKey.keys(),...dailySales.keys(),...offlineSales.keys(),...seaTransit.keys(),...productionPipeline.keys(),...warehousePending.keys()].filter(visibleKey));
    const selectedKeys=typeof focusKey==="string"?[focusKey]:keys??suggestionKeys;
    const suggestions:AnyRow[] = [...selectedKeys].filter(key=>suggestionKeys.has(key)).map((key) => {
      const [site,channel,sku]=key.split("|");
      const setting = settings.get(sku) ?? {};
      const row:AnyRow=inventoryByKey.get(key)??{site,channel,sku,name:setting.name??"",qty:0,updated_at:""};
      const arrivals=seaArrivals.get(key)??[],datedArrivals=arrivals.filter(lot=>lot.days!==null).sort((a,b)=>Number(a.days)-Number(b.days));
      const scopeCoverage=coverage.get(`${site}|${channel}`)??{};
      const importedDates=new Set(String(scopeCoverage.imported_dates||"").split(",").filter(Boolean));
      const policy=policiesByKey.get(key)||{};
      const plan=forecastPlan({
        dailySales:dailySales.get(key)??Array(56).fill(0),
        dailyCoverage:dayKeys.map((date)=>importedDates.has(date)),
        offlineDailySales:offlineSales.get(key)??Array(56).fill(0),
        offlineCoverage:dayKeys.map((_,i)=>i>=(offlineStarts.get(key)??56)),
        wholesaleOrders:Array.from(ordersByScope.get(key)?.values()??[]),
        arrivalLots:arrivals,productionArrivalLots:productionArrivals.get(key)||[],asOf,inventoryKnown:inventoryByKey.has(key)&&row.quotaKnown!==false,
        currentQty:Number(row.qty)-Number(row.reserved_qty||0),
        pendingShelf:row.stockSource==='qianyi'?0:warehousePending.get(key)??Number(row.pending_shelf_qty||0),
        seaInTransit:seaTransit.get(key)??0,
        productionInProgress:productionPipeline.get(key)??0,
        productionLeadDays:Number(setting.production_lead_days??21),
        seaLeadDays:Number(setting.sea_lead_days??35),
        reviewCycleDays:Number(setting.review_cycle_days??7),
        serviceLevel:Number(setting.service_level??0.95),
        minOrderQty:Number(setting.min_order_qty??1),
        orderMultiple:Number(setting.order_multiple??1),
        daysToNextSea:datedArrivals[0]?.days??null,
        dataDays:Number(scopeCoverage.data_days??0),
        daysSinceLastImport:scopeCoverage.last_sale_date ? Math.max(0,-Number(daysFromToday(scopeCoverage.last_sale_date))) : null,
      },policy,correctionsByKey.get(key)||[],dayKeys,chinaDate());
      return {
        ...row,...plan,...(row.stockSource==='qianyi'&&row.quotaKnown===false?{alertLabel:'千易库存待同步',alertReason:row.quotaStale?'千易同步时间已过期或无效，请先刷新库存':'本次未返回当前份额，历史值不参与补货测算'}:{}),bookQty:inventoryByKey.has(key)&&row.quotaKnown!==false?Number(row.qty):null,qty:inventoryByKey.has(key)&&row.quotaKnown!==false?Math.max(0,Number(row.qty)-Number(row.reserved_qty||0)):null,
        seaInTransit:seaTransit.get(key)??0,
        productionInProgress:productionPipeline.get(key)??0,
        pendingShelfQty:warehousePending.get(key)??Number(row.pending_shelf_qty||0),
        nextSeaEta:datedArrivals[0]?.etaDate||"",
        lastSaleDate:scopeCoverage.last_sale_date||"",
        dailySeries:dayKeys.map((date,index)=>({date,complete:importedDates.has(date),qty:importedDates.has(date)?Number(plan.dailySales[index]||0):null,observedQty:Number(plan.dailySales[index]||0)})),
        suggestedQty:plan.suggestedProduction,
      } as AnyRow;
    }).sort((a,b) => {
      const order:Record<string,number>={critical:0,data:1,eta:2,warning:3,watch:4,healthy:5};
      return (order[String(a.alertLevel)]??9)-(order[String(b.alertLevel)]??9)||Number(b.suggestedProduction)-Number(a.suggestedProduction);
    });

return {suggestions,salesDaily,policies};
}
