import {hasPermission} from './permissions.mjs';
import {assertWritable,guardStatement,atomicBatch} from './atomic.mjs';
import {financeClock,financeGuardSql} from './finance-periods.mjs';
import {TransportVoidError} from './transport-void.mjs';
const fail=(status,message)=>{throw new TransportVoidError(status,message);};
const rows=async(db,sql,args=[])=>{const r=await db.prepare(sql).bind(...args).all();if(!r.success)fail(500,'单据读取失败，请重试');return r.results||[];};
const first=(db,sql,args=[])=>db.prepare(sql).bind(...args).first();
const safeSql=`NOT EXISTS(SELECT 1 FROM transport_leg_items WHERE leg_id=? AND (received_qty<>0 OR pending_shelf_qty<>0 OR sellable_qty<>0 OR quarantine_qty<>0)) AND NOT EXISTS(SELECT 1 FROM transport_receipts WHERE leg_id=?) AND NOT EXISTS(SELECT 1 FROM best_transport_tracking WHERE leg_id=?) AND NOT EXISTS(SELECT 1 FROM factory_dispatch_notices WHERE transport_batch_id=?)`;
export async function cancelTransportLeg(db,actor,p){
 await assertWritable(db);
 if(!hasPermission(actor.role,'transport.void'))fail(403,'仅管理员或供应链可取消未发货错单');
 const legId=String(p.legId||''),reason=String(p.reason||'').trim().slice(0,600);
 if(p.unshippedConfirmed!==true||reason.length<4)fail(400,'请填写取消原因，并确认本单货物尚未实际发出');
 const request=JSON.stringify({actorId:actor.id,legId,reason}),old=await first(db,'SELECT * FROM transport_leg_cancellations WHERE leg_id=?',[legId]);
 if(old){if(old.request_json===request)return {ok:true,cancellationId:old.id,legId,replayed:true};fail(409,'该单已经取消，不能覆盖原记录');}
 const clock=await financeClock(db),leg=await first(db,'SELECT * FROM transport_legs WHERE id=?',[legId]);
 if(!leg)fail(404,'运输单不存在');
 const safeArgs=[legId,legId,legId,leg.batch_id];
 if(leg.stage!=='booking'||Number(p.version)!==leg.version||leg.etd||leg.ata||JSON.parse(leg.evidence_json||'[]').length||!(await first(db,`SELECT (${safeSql}) ok`,safeArgs))?.ok)fail(409,'仅未发货、无装箱出库或承运记录的待订舱错单可以取消；已经实际发货请走历史到仓核销或异常处理');
 const batch=await first(db,'SELECT * FROM transport_batches WHERE id=?',[leg.batch_id]);
 const refs=[legId,leg.leg_no,leg.batch_id,batch.batch_no];
 const linked=await first(db,`SELECT id FROM finance_documents d WHERE d.business_key IN (?,?,?,?) OR EXISTS(SELECT 1 FROM json_tree(d.data_json) j WHERE j.type='text' AND j.value IN (?,?,?,?)) LIMIT 1`,[...refs,...refs]);
 if(linked)fail(409,'该运输单已有财务关联，请先由财务核对原单，不能直接取消');
 const items=await rows(db,'SELECT * FROM transport_leg_items WHERE leg_id=? ORDER BY id',[legId]);
 const batchItems=await rows(db,'SELECT * FROM transport_batch_items WHERE id IN (SELECT batch_item_id FROM transport_leg_items WHERE leg_id=?) ORDER BY id',[legId]);
 if(!items.length||items.some(i=>i.qty<=0))fail(409,'原运输明细无效，请先核对');
 const now=new Date().toISOString(),id='transport_cancel_'+crypto.randomUUID(),fg=financeGuardSql(clock);
 const checks=[guardStatement(db,actor,'取消未发货海运错单',`EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?) AND EXISTS(SELECT 1 FROM transport_legs WHERE id=? AND version=? AND stage='booking' AND COALESCE(etd,'')='' AND COALESCE(ata,'')='' AND evidence_json=?) AND ${safeSql} AND ${fg.sql}`,[actor.id,actor.role,legId,leg.version,leg.evidence_json,...safeArgs,...fg.args])];
 checks.push(guardStatement(db,actor,'核对取消明细数量','(SELECT COUNT(*) FROM transport_leg_items WHERE leg_id=?)=?',[legId,items.length]));
 for(const i of items)checks.push(guardStatement(db,actor,'核对未发货明细','EXISTS(SELECT 1 FROM transport_leg_items WHERE id=? AND leg_id=? AND batch_item_id=? AND qty=? AND sku=?)',[i.id,legId,i.batch_item_id,i.qty,i.sku]));
 for(const b of batchItems)checks.push(guardStatement(db,actor,'核对可释放发运数量','EXISTS(SELECT 1 FROM transport_batch_items WHERE id=? AND shipped_qty=? AND updated_at=?)',[b.id,b.shipped_qty,b.updated_at]));
 checks.push(db.prepare('INSERT INTO transport_leg_cancellations(id,leg_id,reason,request_json,original_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(id,legId,reason,request,JSON.stringify({leg,items,batchItems,batch}),actor.id,actor.name,now));
 for(const b of batchItems){const qty=items.filter(i=>i.batch_item_id===b.id).reduce((n,i)=>n+i.qty,0);checks.push(db.prepare('UPDATE transport_batch_items SET shipped_qty=shipped_qty-?,updated_at=? WHERE id=?').bind(qty,now,b.id));}
 checks.push(db.prepare('UPDATE transport_leg_items SET qty=0,updated_at=? WHERE leg_id=?').bind(now,legId));
 const evidence=[{stage:'voided',kind:'unshipped_cancel',cancellationId:id,note:reason,originalQty:leg.total_qty,originalItems:items.map(i=>({sku:i.sku,qty:i.qty})),at:now,by:actor.name,role:actor.role}];
 checks.push(db.prepare("UPDATE transport_legs SET stage='voided',stage_owner='已取消',total_qty=0,evidence_json=?,version=version+1,updated_at=? WHERE id=?").bind(JSON.stringify(evidence),now,legId));
 checks.push(db.prepare("UPDATE transport_batches SET total_shipped_qty=(SELECT COALESCE(SUM(shipped_qty),0) FROM transport_batch_items WHERE batch_id=?),status=CASE WHEN EXISTS(SELECT 1 FROM transport_legs WHERE batch_id=? AND stage NOT IN ('on_shelf','voided')) THEN 'active' ELSE 'completed' END,updated_at=? WHERE id=?").bind(leg.batch_id,leg.batch_id,now,leg.batch_id));
 checks.push(db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,'取消未发货海运错单','transport_leg',?,?,?,?,?)").bind('audit_'+crypto.randomUUID(),legId,JSON.stringify({cancellationId:id,reason,releasedQty:leg.total_qty,inventoryDelta:0}),actor.id,actor.name,now));
 await atomicBatch(db,checks);return {ok:true,cancellationId:id,legId,releasedQty:leg.total_qty};
}
