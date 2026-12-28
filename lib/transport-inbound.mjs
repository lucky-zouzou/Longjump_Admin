import {atomicBatch,guardStatement,ConflictError} from './atomic.mjs';
import {transportCompletionStatements,transportBatchCompletion} from './inventory-holds.mjs';
import {hasPermission} from './permissions.mjs';

export const duplicateInboundIssue='千易业务号与入库单号指向同一笔到仓，存在重复签收风险，请核对原签收记录';
export const missingInboundRef='千易本次未返回此入库单，请核对单号与流水日期';
export const changedInboundIssue='已关联千易流水有变更或撤销，请核对原单，未自动冲销';
export const inboundStages=['sea_freight','port_arrived','customs_clearance','last_mile_delivery','awaiting_receipt','shelf_pending'];
export async function inboundSummaries(db,ids,actor) {
 const map=new Map(ids.map(id=>[id,{inboundLinks:[],inboundIssues:[],inboundRefs:[],autoInbound:false}]));
 if(!ids.length)return {map,external:false};
 const rows=async select=>(await db.prepare(select+' WHERE leg_id IN (SELECT value FROM json_each(?)) ORDER BY leg_id,document_no').bind(JSON.stringify(ids)).all()).results;
 const [links,issues,refs,mode]=await Promise.all([
  rows("SELECT leg_id,source,document_no documentNo,asn_no asnNo,sku,qty,waybill,matched_at matchedAt FROM transport_inbound_links"),
  rows("SELECT leg_id,document_no documentNo,sku,message FROM transport_inbound_issues"),
  rows("SELECT leg_id,document_no FROM transport_inbound_refs"),
  db.prepare("SELECT stock_source FROM qianyi_settings WHERE id=1").first()
 ]);
 for(const {leg_id,...row} of links)map.get(leg_id).inboundLinks.push(row);
 for(const {leg_id,...row} of issues)map.get(leg_id).inboundIssues.push(row);
 for(const r of refs)map.get(r.leg_id).inboundRefs.push(r.document_no);
 if(actor?.role==='管理员'&&issues.some(i=>i.message===duplicateInboundIssue)){
  const matches=await db.prepare(reversible+' AND l.id IN (SELECT value FROM json_each(?)) GROUP BY ri.id')
    .bind(...reversalArgs,JSON.stringify(ids)).all();
  for(const r of matches.results)(map.get(r.leg_id).corrections??=[]).push(r);
 }
 for(const row of map.values())row.autoInbound=mode?.stock_source==='qianyi'&&(row.inboundLinks.length>0||row.inboundRefs.length>0);
 return {map,external:mode?.stock_source==='qianyi'};
}

// This action saves an exact identifier only. The background matcher independently
// checks the warehouse, document, SKU, direction, remaining quantity and ownership.
export async function linkTransportInbound(db,actor,{legId,version,documentNo,remove=false,reason=''}){
 if(!hasPermission(actor.role,'transport.receive'))throw Object.assign(new ConflictError('没有到仓关联权限'),{status:403});
 const no=typeof documentNo==='string'?documentNo.trim():'';
 if(!/^[\p{L}\p{N}._/-]{3,100}$/u.test(no)||typeof remove!=='boolean'||typeof legId!=='string'||!Number.isSafeInteger(version))
  throw Object.assign(new ConflictError('请填写完整的千易入库单号'),{status:400});
 const leg=await db.prepare('SELECT * FROM transport_legs WHERE id=?').bind(legId).first();
 const correcting=leg?.stage==='on_shelf'&&remove;
 const note=typeof reason==='string'?reason.trim():'';
 if(!leg||(!correcting&&!inboundStages.includes(leg.stage))||leg.version!==version||actor.role==='海运'&&leg.assigned_user_id!==actor.id)
  throw new ConflictError('分批不可操作或已更新，请刷新核对');
 const at=new Date().toISOString(),action=remove?'移除千易待核单号':'补充千易入库单号';
 if(remove&&await db.prepare("SELECT 1 FROM transport_inbound_links WHERE leg_id=? AND (document_no=? OR asn_no=?)").bind(legId,no,no).first())
  throw new ConflictError('已核对入库的单号不能移除');
 if(correcting&&(note.length<3||note.length>300))
  throw Object.assign(new ConflictError('请填写更正原因（3 至 300 字）'),{status:400});
 await atomicBatch(db,[
  guardStatement(db,actor,action,`EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1)
    AND EXISTS(SELECT 1 FROM transport_legs WHERE id=? AND stage=? AND version=? AND (?<>'海运' OR assigned_user_id=?))
    AND NOT EXISTS(SELECT 1 FROM transport_inbound_links WHERE leg_id=? AND (document_no=? OR asn_no=?))
    AND ${remove?'':'NOT '}EXISTS(SELECT 1 FROM transport_inbound_refs WHERE leg_id=? AND document_no=?)`,[actor.id,actor.role,legId,leg.stage,version,actor.role,actor.id,legId,no,no,legId,no]),
  remove?db.prepare("DELETE FROM transport_inbound_refs WHERE leg_id=? AND document_no=?").bind(legId,no)
   :db.prepare("INSERT INTO transport_inbound_refs(leg_id,document_no,actor_id,created_at) VALUES (?,?,?,?)").bind(legId,no,actor.id,at),
  // Only retire the missing-reference alert. The next scan rechecks any other evidence.
  ...(remove?[db.prepare('DELETE FROM transport_inbound_issues WHERE leg_id=? AND document_no=? COLLATE NOCASE AND sku=? AND message=?')
    .bind(legId,no,'',missingInboundRef)]:[]),
  db.prepare("UPDATE transport_legs SET version=version+1 WHERE id=?").bind(legId),
  db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,'transport_leg',?,?,?,?,?)")
    .bind(crypto.randomUUID(),action,legId,JSON.stringify({documentNo:no,...(correcting?{reason:note,stage:leg.stage,version,inventoryDelta:0}:{})}),actor.id,actor.name,at)
 ]);
 return {ok:true};
}

// Only an unlinked manual row can be reversed. The original receipt and line
// remain addressable, with the before-image in the audit trail. Never adjust
// QERP stock, confirmed shelving or quarantined quantities here.
const reversible=`SELECT r.leg_id,r.receipt_no,r.id receiptId,ri.id rowId,ri.received_qty qty,i.id itemId,
 i.sku,l.site,l.channel,l.batch_id,l.version,l.stage,r.proof_ref proof,
 x.document_no documentNo,x.asn_no asnNo,x.receipt_id linkedId
 FROM transport_inbound_issues d
 JOIN transport_receipts r ON r.leg_id=d.leg_id AND r.receipt_no=d.document_no COLLATE NOCASE
 JOIN transport_receipt_items ri ON ri.receipt_id=r.id
 JOIN transport_leg_items i ON i.id=ri.leg_item_id AND i.sku=d.sku
 JOIN transport_legs l ON l.id=i.leg_id
 JOIN transport_inbound_links x ON x.leg_item_id=i.id AND x.source='qianyi'
   AND (x.document_no=r.receipt_no OR x.asn_no=r.receipt_no) AND x.receipt_id<>r.id
 JOIN qianyi_inventory_logs q ON q.source_key=x.source_key AND q.source_hash=x.source_hash AND q.qty_delta=x.qty
 WHERE d.message=? AND r.actor_id<>'transport-inbound-sync' AND l.stage IN ('awaiting_receipt','shelf_pending')
   AND ri.received_qty>0 AND ri.quarantine_qty=0 AND i.pending_shelf_qty>=ri.received_qty
   AND r.total_received_qty>=ri.received_qty AND (SELECT stock_source FROM qianyi_settings WHERE id=1)='qianyi'
   AND NOT EXISTS(SELECT 1 FROM transport_inbound_links a WHERE a.receipt_id=r.id AND a.leg_item_id=i.id)
   AND NOT EXISTS(SELECT 1 FROM transport_shelf_confirmations c WHERE c.leg_item_id=i.id AND c.confirmed_at>=r.received_at)
   AND NOT EXISTS(SELECT 1 FROM transport_inbound_issues e WHERE e.leg_id=l.id AND e.sku=i.sku AND e.message=?)
   AND EXISTS(SELECT 1 FROM inventory_balances b WHERE b.site=l.site AND b.channel=l.channel
     AND b.sku=i.sku AND b.pending_shelf_qty>=ri.received_qty)`;
const reversalArgs=[duplicateInboundIssue,changedInboundIssue];
export async function correctDuplicateReceipt(db,actor,p){
 if(actor.role!=='管理员')throw Object.assign(new ConflictError('只有管理员可更正重复签收'),{status:403});
 const reason=typeof p.reason==='string'?p.reason.trim():'';
 if(![p.rowId,p.legId,p.linkedId].every(v=>typeof v==='string'&&v)||!Number.isSafeInteger(p.version)||reason.length<4||reason.length>300||p.confirmed!==true)
  throw Object.assign(new ConflictError('请核对两张原单并填写更正依据，确认仅冲回重复待上架数量'),{status:400});
 const select=reversible+' AND l.id=? AND ri.id=? AND l.version=? AND x.receipt_id=?';
 const args=[...reversalArgs,p.legId,p.rowId,p.version,p.linkedId];
 const row=await db.prepare(select).bind(...args).first();
 if(!row||p.qty!==row.qty||p.linkedId!==row.linkedId)
  throw new ConflictError('签收或凭据已更新，已上架、隔离或已关联的数量不能冲回');
 const at=new Date().toISOString(),action='更正重复待上架签收',id=crypto.randomUUID();
 const {qty,itemId,receiptId,receipt_no,sku,site,channel}=row;
 await atomicBatch(db,[
  guardStatement(db,actor,action,`EXISTS(SELECT 1 FROM users WHERE id=? AND role='管理员' AND active=1)
    AND EXISTS(${select} AND ri.received_qty=? AND x.receipt_id=? AND x.document_no=? AND x.asn_no=?)`,
    [actor.id,...args,qty,row.linkedId,row.documentNo,row.asnNo]),
  db.prepare('UPDATE transport_receipt_items SET received_qty=0 WHERE id=?').bind(row.rowId),
  db.prepare("UPDATE transport_receipts SET total_received_qty=total_received_qty-?,note=note||? WHERE id=?")
    .bind(qty,' · '+sku+' 重复待上架已更正 '+qty+' 件',receiptId),
  db.prepare('UPDATE transport_leg_items SET received_qty=received_qty-?,pending_shelf_qty=pending_shelf_qty-?,updated_at=? WHERE id=?')
    .bind(qty,qty,at,itemId),
  db.prepare('UPDATE inventory_balances SET pending_shelf_qty=pending_shelf_qty-?,updated_at=? WHERE site=? AND channel=? AND sku=?')
    .bind(qty,at,site,channel,sku),
  db.prepare(`INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at)
    SELECT ?,site,channel,sku,name,?,0,qty,'目的地到仓单',?,?,?,? FROM inventory_balances WHERE site=? AND channel=? AND sku=?`)
    .bind(crypto.randomUUID(),action,receipt_no,'待上架减少 '+qty+' 件，千易实物不变',actor.id,at,site,channel,sku),
  db.prepare('DELETE FROM transport_inbound_issues WHERE leg_id=? AND document_no=? AND sku=? AND message=?')
    .bind(row.leg_id,receipt_no,sku,duplicateInboundIssue),
  ...transportCompletionStatements(db,row.leg_id,at),transportBatchCompletion(db,row.batch_id,at),
  db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,'transport_leg',?,?,?,?,?)")
    .bind(id,action,row.leg_id,JSON.stringify({before:row,reason,pendingDelta:-qty,inventoryDelta:0}),actor.id,actor.name,at)
 ]);
 return {ok:true,qty};
}
