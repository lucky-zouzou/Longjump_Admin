import {guardStatement,atomicBatch,ConflictError} from './atomic.mjs';
import {transportCompletionStatements,transportBatchCompletion,resolveInventoryHoldSources} from './inventory-holds.mjs';
import {changedInboundIssue,duplicateInboundIssue} from './transport-inbound.mjs';

const fail=(message,status=409)=>{throw Object.assign(new ConflictError(message),{status});};
const activeActor=(db,a)=>guardStatement(db,a,'核对运输操作人','EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)',[a.id,a.role]);
const audit=(db,a,action,id,detail,t)=>db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,'transport_leg_item',?,?,?,?,?)")
 .bind('audit_'+crypto.randomUUID(),action,id,JSON.stringify(detail),a.id,a.name,t);
// Correlated with transport_leg_items i. Check the live log even between sync
// and reconciliation. A shortage or damage elsewhere does not block good units.
// An ASN snapshot and the reconciliation run commit separately. Do not
// permit the overlapping manual line in that interval, even on a stale form.
export const blockedShelfSql=()=>`(EXISTS(
 SELECT 1 FROM transport_receipt_items ri JOIN transport_receipts r ON r.id=ri.receipt_id
 WHERE ri.leg_item_id=i.id AND ri.received_qty>0 AND r.actor_id<>'transport-inbound-sync'
 AND NOT EXISTS(SELECT 1 FROM transport_inbound_links a
   WHERE a.leg_item_id=i.id AND a.receipt_id=r.id AND a.source='qianyi')
 AND EXISTS(SELECT 1 FROM transport_inbound_links x
   WHERE x.leg_item_id=i.id AND x.source='qianyi' AND x.receipt_id<>r.id AND x.asn_no=''
   AND EXISTS(SELECT 1 FROM qianyi_snapshots s,json_each(s.payload_json) j
     WHERE s.kind='inventoryAsn' AND s.scope='all'
     AND x.document_no IN (j.value->>'businessNumber',j.value->>'asnNumber')
     AND r.receipt_no COLLATE NOCASE IN (j.value->>'businessNumber',j.value->>'asnNumber'))))
 OR EXISTS(
 SELECT 1 FROM transport_inbound_issues d WHERE d.leg_id=i.leg_id AND d.sku=i.sku
 AND d.message='${duplicateInboundIssue.replaceAll("'","''")}') OR EXISTS(
 SELECT 1 FROM transport_inbound_links x
 LEFT JOIN qianyi_inventory_logs q ON q.source_key=x.source_key
 WHERE x.leg_id=i.leg_id AND x.leg_item_id=i.id AND x.source='qianyi'
 AND (q.source_hash IS NOT x.source_hash OR q.qty_delta<>x.qty OR EXISTS(
   SELECT 1 FROM transport_inbound_issues e WHERE e.leg_id=x.leg_id AND e.sku=x.sku
   AND e.document_no=x.document_no AND e.message='${changedInboundIssue.replaceAll("'","''")}'))))`;
const legItem=(db,id)=>db.prepare(`SELECT i.*,l.site,l.channel,l.stage,l.batch_id,l.version,${blockedShelfSql()} AS shelfBlocked
 FROM transport_leg_items i JOIN transport_legs l ON l.id=i.leg_id WHERE i.id=?`).bind(id).first();

// A retry with the same confirmation number must describe the same event.
// Old clients have no number; their per-item platform reference is the fallback.
export async function confirmShelf(db,actor,input,scope){
 const {legItemId,shelvedQty,listingRef,note}=input;
 const item=await legItem(db,legItemId);
 if(!item||item.stage==='voided')fail('该运输单已关闭或不存在，不能登记上架');
 scope(actor,item.site,item.channel);
 const id='transport_shelf_'+JSON.stringify(input.confirmationId?['id',input.confirmationId]:['ref',legItemId,listingRef,shelvedQty]);
 const replay=async()=>{
  const row=await db.prepare('SELECT * FROM transport_shelf_confirmations WHERE id=?').bind(id).first();
  if(!row)return null;
  if(row.leg_item_id!==legItemId||row.actor_id!==actor.id||row.listing_ref!==listingRef||row.shelved_qty!==shelvedQty||row.note!==note)
    fail('该上架确认编号已有不同记录，请核对原凭证');
  return {ok:true,confirmationId:input.confirmationId||id,shelvedQty,replayed:true};
 };
 const prior=await replay();if(prior)return prior;
 // A retry can safely replay an earlier version. A new confirmation must
 // reflect the quantities the operator saw when opening the form.
 if(input.version!==undefined&&input.version!==item.version)
   fail('该分批已有新记录，请刷新后核对上架凭证和剩余待上架数量，避免重复登记。');
 if(item.shelfBlocked)fail('千易入库流水变更、撤销或疑似重复签收，请先核对原单再确认上架');
 // Receipt and shelving overlap. Only the inspected, unshelved part of this
 // exact item can move; transportCompletionStatements keeps the leg open
 // while any item is outstanding, quarantined or still pending.
 if(!['awaiting_receipt','shelf_pending'].includes(item.stage)||item.pending_shelf_qty<shelvedQty)fail('上架数量超过待上架数量，请核对已确认的记录');
 const {site,channel,sku}=item,t=new Date().toISOString();
 try{
  await atomicBatch(db,[
    activeActor(db,actor),
    guardStatement(db,actor,'上架余额和运输段核对',`EXISTS(SELECT 1 FROM transport_legs l JOIN transport_leg_items i ON i.leg_id=l.id
        WHERE i.id=? AND l.version=? AND l.stage=? AND i.pending_shelf_qty>=? AND NOT ${blockedShelfSql()})
       AND EXISTS(SELECT 1 FROM inventory_balances WHERE site=? AND channel=? AND sku=? AND pending_shelf_qty>=?)`,
       [legItemId,item.version,item.stage,shelvedQty,site,channel,sku,shelvedQty]),
    db.prepare('INSERT INTO transport_shelf_confirmations(id,leg_item_id,shelved_qty,listing_ref,note,actor_id,confirmed_at) VALUES(?,?,?,?,?,?,?)').bind(id,legItemId,shelvedQty,listingRef,note,actor.id,t),
    db.prepare('UPDATE transport_leg_items SET pending_shelf_qty=pending_shelf_qty-?,sellable_qty=sellable_qty+?,updated_at=? WHERE id=?').bind(shelvedQty,shelvedQty,t,legItemId),
    db.prepare("UPDATE inventory_balances SET pending_shelf_qty=pending_shelf_qty-?,qty=qty+CASE WHEN (SELECT stock_source FROM qianyi_settings WHERE id=1)='qianyi' THEN 0 ELSE ? END,updated_at=? WHERE site=? AND channel=? AND sku=?").bind(shelvedQty,shelvedQty,t,site,channel,sku),
    db.prepare("INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) SELECT ?,site,channel,sku,name,'确认上架',CASE WHEN (SELECT stock_source FROM qianyi_settings WHERE id=1)='qianyi' THEN 0 ELSE ? END,qty,'上架确认',?,?,?,? FROM inventory_balances WHERE site=? AND channel=? AND sku=?").bind('move_'+crypto.randomUUID(),shelvedQty,listingRef,note,actor.id,t,site,channel,sku),
    ...transportCompletionStatements(db,item.leg_id,t),transportBatchCompletion(db,item.batch_id,t),
    audit(db,actor,'确认目的地SKU上架',legItemId,{confirmationId:id,shelvedQty,listingRef,note},t)
  ]);
 }catch(err){const retry=await replay();if(retry)return retry;throw err;}
 return {ok:true,confirmationId:input.confirmationId||id,shelvedQty};
}

// Repair only the two derived statuses. Never create a second stock movement.
export async function repairShelf(db,a,legId){
 const leg=await db.prepare(`SELECT l.*,b.status AS batch_status FROM transport_legs l JOIN transport_batches b ON b.id=l.batch_id WHERE l.id=?`).bind(legId).first();
 if(leg?.stage==='on_shelf'&&leg.batch_status==='completed')return {ok:true,replayed:true};
 if(leg?.stage==='on_shelf'&&await db.prepare("SELECT 1 FROM transport_legs WHERE batch_id=? AND stage NOT IN ('on_shelf','voided')").bind(leg.batch_id).first())fail('同批次尚有其他运输段未完成');
 if(!leg||!['shelf_pending','on_shelf'].includes(leg.stage))fail('请先核对到仓和上架记录');
 const t=new Date().toISOString();
 await atomicBatch(db,[activeActor(db,a),guardStatement(db,a,'核对存量上架凭证',`EXISTS(SELECT 1 FROM transport_legs WHERE id=? AND stage=? AND version=?)
  AND EXISTS(SELECT 1 FROM transport_leg_items WHERE leg_id=?)
  AND NOT EXISTS(SELECT 1 FROM transport_leg_items i WHERE i.leg_id=? AND
   (i.received_qty<>i.qty OR i.pending_shelf_qty<>0 OR i.quarantine_qty<>0
    OR i.sellable_qty<>COALESCE((SELECT SUM(c.shelved_qty) FROM transport_shelf_confirmations c WHERE c.leg_item_id=i.id),0)
    OR i.sellable_qty+COALESCE((SELECT SUM(r.qty) FROM transport_writeoff_requests r WHERE r.leg_item_id=i.id AND r.status='approved'),0)<>i.qty))`,
    [leg.id,leg.stage,leg.version,leg.id,leg.id]),
   ...transportCompletionStatements(db,leg.id,t),transportBatchCompletion(db,leg.batch_id,t),
   audit(db,a,'核对凭证并修复上架状态',leg.id,{batchId:leg.batch_id,from:leg.stage},t)]);
 return {ok:true};
}

export async function transportHold(db,a,p){
 const item=await legItem(db,String(p.legItemId||''));
 if(!item||!['awaiting_receipt','shelf_pending'].includes(item.stage)||!item.quarantine_qty)fail('请刷新后核对该运输单的隔离件');
 const reason=String(p.reason||'').trim().slice(0,500),qty=Number(p.qty),t=new Date().toISOString();
 if(reason.length<4)fail('请填写至少四个字的质检、报损或复核依据',400);
 const guards=[activeActor(db,a),guardStatement(db,a,'核对隔离来源',`EXISTS(SELECT 1 FROM transport_leg_items i JOIN transport_legs l ON l.id=i.leg_id
   WHERE i.id=? AND i.quarantine_qty=? AND l.stage=? AND l.version=?)`,[item.id,item.quarantine_qty,item.stage,item.version])];
 const scope={site:item.site,channel:item.channel,sku:item.sku,legItemId:item.id};
 if(['approve','reject'].includes(p.decision)){
  if(a.role!=='管理员')fail('仅管理员可复核运输报损',403);
  const r=await db.prepare("SELECT * FROM transport_writeoff_requests WHERE id=? AND leg_item_id=? AND status='pending'").bind(String(p.requestId||''),item.id).first();
  if(!r||r.actor_id===a.id)fail('报损申请已处理或不能自审');
  const status=p.decision==='approve'?'approved':'rejected';
  guards.push(guardStatement(db,a,'复核运输报损',"EXISTS(SELECT 1 FROM transport_writeoff_requests WHERE id=? AND status='pending' AND actor_id<>?)",[r.id,a.id]),
   db.prepare('UPDATE transport_writeoff_requests SET status=?,reviewer_id=?,review_note=?,reviewed_at=? WHERE id=?').bind(status,a.id,reason,t,r.id),
   audit(db,a,'复核运输报损',item.id,{id:r.id,status,reason,qty:r.qty},t));
  if(status==='rejected'){await atomicBatch(db,guards);return {ok:true,status};}
  return resolveInventoryHoldSources(db,a,{...scope,resolution:'writeoff',qty:r.qty,reason:r.id+' '+reason},guards);
 }
 if(!Number.isSafeInteger(qty)||qty<1||qty>item.quarantine_qty)fail('请核对隔离数量');
 guards.push(guardStatement(db,a,'检查待审报损',"NOT EXISTS(SELECT 1 FROM transport_writeoff_requests WHERE leg_item_id=? AND status='pending')",[item.id]));
 if(p.resolution==='release')return resolveInventoryHoldSources(db,a,{...scope,resolution:'release',qty,reason},guards);
 if(p.resolution!=='writeoff'||a.role!=='供应链')fail('请由供应链提交运输报损，管理员复核',403);
 const id='two_'+crypto.randomUUID();
 await atomicBatch(db,[...guards,db.prepare('INSERT INTO transport_writeoff_requests(id,leg_item_id,qty,reason,actor_id,created_at) VALUES(?,?,?,?,?,?)').bind(id,item.id,qty,reason,a.id,t),audit(db,a,'申请运输报损',item.id,{id,qty,reason},t)]);
 return {ok:true,id,status:'pending'};
}
