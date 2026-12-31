import {warehouseKey} from '../lib/qianyi-warehouse-map.mjs';
import {qianyiSkuMatcher} from '../lib/qianyi-matching.mjs';

// QERP inventory.html 1.3, asn.html 1.1, commons/enums.html 1.14.
// A receipt is a stable, positive AVAILABLE inventory event. The optional
// ASN only supplies references and cross-checks. It is never another posting.
const kinds=new Map([['I_FIRST_LEG','FIRST_LEG'],['I_PURCHASE','PURCHASE']]);
const code=x=>typeof x==='string'&&x.length<=160&&!/\p{Cc}/u.test(x)?x.trim():'';
const unique=values=>[...new Set(values.filter(Boolean))];
const key=(warehouse,bill)=>JSON.stringify([String(warehouse),bill]);
function append(index,id,value){
 if(!index.has(id))index.set(id,[]);
 index.get(id).push(value);
}

// One bounded query for all active warehouses. No remarks, operators, costs,
// attachments, or personal data are persisted. A tenant may have only log access.
export async function readInboundReferences({c,logs,fromDay,toDay}){
 const targets=new Set();
 for(const {rows} of logs)for(const r of rows){
  if(kinds.has(r.bizType)&&r.inventoryDiff>0&&code(r.billNumber))targets.add(code(r.billNumber));
 }
 if(!targets.size)return null;
 const rows=await c.list('QUERY_ASN_LIST',{timeType:'STOCK_IN_TIME',timeFrom:fromDay,timeEnd:toDay},4);
 const docs=[];
 for(const r of rows){
  const asnNumber=code(r.asnNumber),businessNumber=code(r.businessNumber),warehouseId=String(r.warehouseId??'');
  if(![businessNumber,asnNumber].some(b=>b&&targets.has(b)))continue;
  const items=Array.isArray(r.asnSkuVOList)?r.asnSkuVOList.map(s=>({
   sku:code(s.sku),expected:s.expectQuantity,received:s.receiveQuantity,good:s.goodNum,damaged:s.damageNum,
  })):[];
  docs.push({warehouseId,warehouse:code(r.warehouseName),asnNumber,businessNumber,customNumber:code(r.customNumber),
   trackNumber:code(r.trackNumber),type:code(r.type),status:code(r.status),items});
 }
 return docs;
}

const nonNegative=n=>Number.isSafeInteger(n)&&n>=0;
function verifyAsn(rows,doc,match){
 if(!doc.asnNumber||!doc.businessNumber||doc.warehouseId!==rows[0].warehouseId||doc.warehouse!==rows[0].warehouse||
  !rows.every(r=>kinds.get(r.bizType)===doc.type))return '千易入库单的仓库、单号或业务类型与流水不一致';
 if(!['RECEIVING','FINISHED','CLOSED'].includes(doc.status))return '千易入库单未收货或已撤销';
 const bySku=new Map(),seen=new Set();
 for(const r of rows)append(bySku,r.sku,r);
 for(const item of doc.items){
  const sku=match(item.sku).sku||'UNMATCHED:'+item.sku;
  if(!item.sku||seen.has(sku)||![item.expected,item.received,item.good,item.damaged].every(nonNegative)
   ||item.received!==item.good+item.damaged)return '千易入库单明细重复或良品与破损数量不平';
  seen.add(sku);
  const group=bySku.get(sku)||[];
  if(group.reduce((n,r)=>n+r.qty,0)!==item.good)return '千易入库单良品数与入库流水数量不一致';
  // A document's quantities are cumulative. Report them once per SKU, never
  // once per arriving lot. A receiving document is not short by definition.
  const damageQty=item.damaged,shortQty=doc.status==='RECEIVING'?0:Math.max(0,item.expected-item.received);
  if(group.length)Object.assign(group[0],{damageQty,shortQty});
  else if(damageQty||shortQty)rows[0].extraIssues.push({sku,damageQty,shortQty});
 }
 return rows.some(r=>!seen.has(r.sku))?'千易入库单缺少对应流水 SKU':'';
}

function logIssue(l,p){
 if(p.deleted||l.qty_delta<=0)return '千易入库流水已撤回或发生冲销';
 if(!kinds.has(p.bizType)||p.billType&&p.billType!=='ASN'||p.operateType&&p.operateType!=='MODIFY')return '存在非采购或非头程入库流水';
 if(!code(l.bill_number)||!code(l.sku)||l.sku.startsWith('UNMATCHED:'))return '千易入库单号或 SKU 未匹配';
 if(!Number.isSafeInteger(l.qty_delta)||!Number.isSafeInteger(p.before)||!Number.isSafeInteger(p.after)||
  p.after-p.before!==l.qty_delta||p.delta!==l.qty_delta)return '千易入库流水数量不一致';
 const day=l.operated_at.slice(0,10);
 if(!/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d:\d\d)?$/.test(l.operated_at)||!Number.isFinite(Date.parse(l.operated_at))
  ||new Date(day).toISOString().slice(0,10)!==day)return '千易入库时间无效';
 return '';
}

// Read the full local document, including corrections and missing-row tombstones.
// "bills" narrows by the exact inventory bill, never by SKU or a nearby date.
export function qianyiInboundEvidence(db,{bills,runId}={}){
 const groups=new Map(),asns=new Map(),result=[];
 const logs=db.prepare(`WITH incoming AS (
  SELECT DISTINCT site,warehouse_id,bill_number FROM qianyi_inventory_logs
  WHERE json_extract(payload_json,'$.bizType') IN ('I_FIRST_LEG','I_PURCHASE','I_FIRST_LEG_WITHDRAW_SHIPPED','A_FIRST_LEG_WITHDRAW_SHIPPED')
   AND (? IS NULL OR run_id=?) AND (? IS NULL OR bill_number IN (SELECT value FROM json_each(?)))
 ) SELECT l.* FROM incoming d JOIN qianyi_inventory_logs l USING(site,warehouse_id,bill_number)
 ORDER BY l.operated_at,l.source_key`).all(runId??null,runId??null,bills?1:null,bills?JSON.stringify([...bills]):null);
 for(const l of logs){
  const p=JSON.parse(l.payload_json);
  if(['S_FIRST_LEG','S_PURCHASE'].includes(p.bizType)&&p.delta===0)continue;
  const row={sourceKey:l.source_key,sourceHash:l.source_hash,warehouseId:l.warehouse_id,warehouse:l.warehouse_name,
   site:l.site,sku:l.sku,documentNo:l.bill_number,qty:l.qty_delta,operatedAt:l.operated_at,runId:l.run_id,
   issue:logIssue(l,p),bizType:p.bizType,billType:p.billType||'',references:unique([l.bill_number,code(p.batchNumber)]),
   asnNumber:'',damageQty:0,shortQty:0,extraIssues:[]};
  append(groups,key(row.warehouseId,row.documentNo),row);
 }
 if(!groups.size)return [];
 const snap=db.prepare("SELECT run_id,payload_json FROM qianyi_snapshots WHERE kind='inventoryAsn' AND scope='all'").get();
 for(const d of JSON.parse(snap?.payload_json||'[]')){
  for(const bill of unique([d.asnNumber,d.businessNumber]))append(asns,bill,d);
 }
 const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all());
 for(const [id,rows] of groups){
  let issue=rows.find(r=>r.issue)?.issue;
  const candidates=asns.get(rows[0].documentNo)||[];
  const exact=candidates.filter(d=>d.warehouseId===rows[0].warehouseId);
  const docs=exact.length?exact:candidates;
  const fresh=rows.some(r=>r.runId===snap?.run_id);
  // A failed ASN refresh cannot cure an earlier discrepancy or supply a
  // tracking number for a new receipt. A tenant with logs only still works.
  const refs=unique([...rows.flatMap(r=>r.references),...(fresh?docs:[]).flatMap(d=>[d.asnNumber,d.businessNumber,d.customNumber,d.trackNumber])]);
  if(docs.length>1)issue='同一千易业务单号对应多张入库单或分页重复';
  else if(docs.length===1){
   const d=docs[0];
   if([d.asnNumber,d.businessNumber].some(b=>key(d.warehouseId,b)!==id&&groups.has(key(d.warehouseId,b))))
    issue='入库单号和业务单号各自存在流水，需核实是否重复';
   issue ||= verifyAsn(rows,d,match);
  }
  for(const row of rows){
   if(issue)row.issue=issue;
   row.references=refs;
   if(fresh&&docs.length===1){row.asnNumber=docs[0].asnNumber;row.trackNumber=docs[0].trackNumber;}
   result.push(row);
  }
 }
 return result;
}

// Rotate at most one old bill per sync. Only re-check already observed dates
// and line IDs. Never discover new stock or invalidate a whole warehouse day
// from a bill-filtered response.
export async function recheckInboundHistory({db,c,warehouses,fromDay,history,logs}){
 const cached=db.prepare(`WITH requested AS (
  SELECT leg_id,document_no FROM transport_inbound_issues WHERE message LIKE '历史千易流水%'
  UNION SELECT leg_id,document_no FROM transport_inbound_refs r WHERE NOT EXISTS (
   SELECT 1 FROM transport_inbound_links a WHERE a.leg_id=r.leg_id AND a.source='qianyi'
    AND (a.document_no=r.document_no OR a.asn_no=r.document_no))
 ) SELECT DISTINCT q.*,l.warehouse_name AS destination
  FROM requested r JOIN transport_legs l ON l.id=r.leg_id
  JOIN qianyi_inventory_logs q ON q.site=l.site AND q.bill_number=r.document_no COLLATE NOCASE
  WHERE l.stage NOT IN ('voided','on_shelf') AND substr(q.operated_at,1,10)<?
   AND q.qty_delta>0 AND json_extract(q.payload_json,'$.bizType') IN ('I_FIRST_LEG','I_PURCHASE')
   AND EXISTS(SELECT 1 FROM transport_leg_items i WHERE i.leg_id=l.id AND i.sku=q.sku)
  ORDER BY q.warehouse_id,q.bill_number,q.operated_at`).all(fromDay);
 if(!cached.length)return [];
 const groups=new Map(),aliases=db.prepare('SELECT * FROM qianyi_warehouse_aliases').all();
 for(const r of cached){
  const name=warehouseKey(r.destination);
  const direct=warehouses.filter(w=>warehouseKey(w.name)===name);
  const matches=direct.length?direct:warehouses.filter(w=>aliases.some(a=>warehouseKey(a.alias)===name&&a.warehouse_id===String(w.id)&&a.warehouse_name===w.name));
  const w=matches[0],from=r.operated_at.slice(0,10);
  if(!name||matches.length!==1||w.name!==r.warehouse_name||String(w.id)!==r.warehouse_id||
    warehouses.filter(x=>warehouseKey(x.name)===warehouseKey(w.name)).length!==1||
    history.some(g=>String(g.w.id)===r.warehouse_id&&g.from===from)||
    logIssue(r,JSON.parse(r.payload_json)))continue;
  const id=key(w.id,r.bill_number);
  if(!groups.has(id))groups.set(id,{w,bill:r.bill_number,days:new Map()});
  append(groups.get(id).days,from,r);
 }
 const queue=[...groups.values()].filter(g=>g.days.size<=2);
 if(!queue.length)return [];
 const {w,bill,days}=queue[db.prepare("SELECT COUNT(*) n FROM qianyi_runs WHERE COALESCE(json_extract(summary_json,'$.recheckOnly'),0)=0 AND COALESCE(json_extract(summary_json,'$.sourceOnly'),0)=0").get().n%queue.length];
 const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all()),verified=[];
 for(const [from,old] of days){
  const start=from+' 00:00:00',end=new Date(Date.parse(from)+86400000).toISOString().slice(0,10)+' 00:00:00';
  const rows=await c.list('QUERY_INVENTORY_LOG_LIST',{warehouseName:w.name,billNumber:bill,inventoryType:'AVAILABLE',
   operateTimeFrom:start,operateTimeTo:end,createTimeFrom:start,createTimeTo:end},1);
  const expected=new Map(old.map(r=>[r.source_key,r]));
  for(const r of rows){
   const id=key(w.id,String(r.uniqueId)),l=expected.get(id);
   if(!l||r.warehouseName!==w.name||r.warehouseId!=null&&String(r.warehouseId)!==String(w.id)||code(r.billNumber)!==bill||
    r.isDeleted||r.operateTime!==l.operated_at||match(r.sku).sku!==l.sku||r.inventoryDiff!==l.qty_delta||
    r.billType&&r.billType!=='ASN'||r.operateType&&r.operateType!=='MODIFY')return [];
   const p=JSON.parse(l.payload_json);
   if(r.bizType!==p.bizType||r.inventoryBefore!==p.before||r.inventoryAfter!==p.after||
     code(p.batchNumber)&&code(p.batchNumber)!==code(r.batchNumber))return [];
   verified.push(l);
   expected.delete(id);
  }
  if(expected.size)return [];
 }
 const keys=new Set(verified.map(l=>l.source_key));
 if([...history,...logs].some(g=>String(g.w.id)===String(w.id)&&g.rows.some(r=>keys.has(key(w.id,String(r.uniqueId))))))return [];
 return verified;
}
