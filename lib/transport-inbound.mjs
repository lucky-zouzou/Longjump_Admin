import {atomicBatch,guardStatement,ConflictError} from './atomic.mjs';
import {hasPermission} from './permissions.mjs';

export const changedInboundIssue='已关联千易流水有变更或撤销，请核对原单，未自动冲销';
export const inboundStages=['sea_freight','port_arrived','customs_clearance','last_mile_delivery','awaiting_receipt','shelf_pending'];
export async function inboundSummaries(db,ids) {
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
 for(const row of map.values())row.autoInbound=mode?.stock_source==='qianyi'&&(row.inboundLinks.length>0||row.inboundRefs.length>0);
 return {map,external:mode?.stock_source==='qianyi'};
}

// This action saves an exact identifier only. The background matcher independently
// checks the warehouse, document, SKU, direction, remaining quantity and ownership.
export async function linkTransportInbound(db,actor,{legId,version,documentNo,remove=false}){
 if(!hasPermission(actor.role,'transport.receive'))throw Object.assign(new ConflictError('没有到仓关联权限'),{status:403});
 const no=typeof documentNo==='string'?documentNo.trim():'';
 if(!/^[\p{L}\p{N}._/-]{3,100}$/u.test(no)||typeof remove!=='boolean'||typeof legId!=='string'||!Number.isSafeInteger(version))
  throw Object.assign(new ConflictError('请填写完整的千易入库单号'),{status:400});
 const leg=await db.prepare('SELECT * FROM transport_legs WHERE id=?').bind(legId).first();
 if(!leg||!inboundStages.includes(leg.stage)||leg.version!==version||actor.role==='海运'&&leg.assigned_user_id!==actor.id)
  throw new ConflictError('分批不可操作或已更新，请刷新核对');
 const at=new Date().toISOString(),action=remove?'移除千易待核单号':'补充千易入库单号';
 if(remove&&await db.prepare("SELECT 1 FROM transport_inbound_links WHERE leg_id=? AND (document_no=? OR asn_no=?)").bind(legId,no,no).first())
  throw new ConflictError('已核对入库的单号不能移除');
 await atomicBatch(db,[
  guardStatement(db,actor,action,`EXISTS(SELECT 1 FROM transport_legs WHERE id=? AND stage=? AND version=? AND (?<>'海运' OR assigned_user_id=?))
    AND NOT EXISTS(SELECT 1 FROM transport_inbound_links WHERE leg_id=? AND (document_no=? OR asn_no=?))
    AND ${remove?'':'NOT '}EXISTS(SELECT 1 FROM transport_inbound_refs WHERE leg_id=? AND document_no=?)`,[legId,leg.stage,version,actor.role,actor.id,legId,no,no,legId,no]),
  remove?db.prepare("DELETE FROM transport_inbound_refs WHERE leg_id=? AND document_no=?").bind(legId,no)
   :db.prepare("INSERT INTO transport_inbound_refs(leg_id,document_no,actor_id,created_at) VALUES (?,?,?,?)").bind(legId,no,actor.id,at),
  db.prepare("UPDATE transport_legs SET version=version+1 WHERE id=?").bind(legId),
  db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,'transport_leg',?,?,?,?,?)")
    .bind(crypto.randomUUID(),action,legId,JSON.stringify({documentNo:no}),actor.id,actor.name,at)
 ]);
 return {ok:true};
}
