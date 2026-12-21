import {hasPermission} from './permissions.mjs';
import {atomicBatch, guardStatement} from './atomic.mjs';
import {dateValid, today, fail, rows} from './purchase-documents.mjs';
import {offlineDepartureStatements} from './factory-stock.mjs';
import {previewTransportImport} from './transport-import.mjs';

const id = prefix => prefix + '_' + crypto.randomUUID();
const first = (db, sql, ...args) => db.prepare(sql).bind(...args).first();
const text = value => typeof value === 'string' ? value.trim() : '';
function field(value, label, min, max, normalize=false) {
  const s = normalize ? text(value).normalize('NFKC').toUpperCase() : text(value);
  if (s.length < min || s.length > max) fail(400, label+'须为 '+min+' 至 '+max+' 个字符');
  return s;
}
function permitted(actor) {
  if (!hasPermission(actor.role,'transport.create')) fail(403,'仅管理员和供应链可处理海运补录');
}
function audit(db,actor,action,requestId,detail,at) {
  return db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at)
    VALUES(?,?,'offline_transport',?,?,?,?,?)`).bind(id('audit'),action,requestId,JSON.stringify(detail),actor.id,actor.name,at);
}

export async function checkedTransportImport(db,actor,mode,input,sourceKey) {
  const result = await previewTransportImport(db,actor,{mode,rows:input});
  if (!result.ok) fail(409, result.errors.slice(0,6).map(e=>(e.row?'第'+e.row+'行':'整批')+'：'+e.message).join('；')+'。请重新匹配。');
  if (sourceKey !== result.sourceKey) fail(409,'订单数量、份额或装箱状态已变化，请重新匹配文件，待审补录请先退回或撤回');
  return result;
}

export async function submitOfflineTransport(db,actor,p) {
  permitted(actor);
  const batchNo=field(p.batchNo,'运输主批次号',3,100,true);
  const carrierName=field(p.carrierName,'承运商',1,120);
  const evidenceRef=field(p.evidenceRef,'发货凭据编号',3,120,true);
  const reason=field(p.reason,'补录原因',4,500);
  if (!dateValid(p.shippedDate) || p.shippedDate>today()) fail(400,'请填写不晚于今天的实际发货日期');
  const preview=await checkedTransportImport(db,actor,'offline',p.rows,p.sourceKey);
  const packingNo=field(preview.rows[0].packingNo,'外部装箱单号',1,100,true);
  const carrier=await first(db,"SELECT assigned_user_id FROM business_partners WHERE type='carrier' AND name=? AND active=1",carrierName);
  if (!carrier?.assigned_user_id) fail(409,'承运商未启用或尚未绑定海运账号');
  if (await first(db,'SELECT 1 FROM transport_batches WHERE batch_no=? COLLATE NOCASE',batchNo)) fail(409,'该运输主批次号已经存在，请核对原单');
  const duplicate=await first(db,`SELECT packing_no,batch_no FROM offline_transport_requests
    WHERE status IN ('pending','approved') AND (packing_no=? OR batch_no=? OR evidence_ref=?)`,packingNo,batchNo,evidenceRef);
  if (duplicate) fail(409,(duplicate.packing_no===packingNo?'外部装箱单号':duplicate.batch_no===batchNo?'主批次号':'发货凭据编号')+'已有待审或已批准的补录，请查看补录记录，不能重复提交');
  // Keep only normalized import fields and the resolved source IDs, never arbitrary client data.
  const saved=preview.rows.map(({_row,orderRef,sku,site,channel,qty,warehouseName,packingNo,productionId,itemId,warehouseId})=>
    ({_row,orderRef,sku,site,channel,qty,warehouseName,packingNo,productionId,itemId,warehouseId}));
  const key=id('ot'), at=new Date().toISOString();
  try {
    await atomicBatch(db,[
      db.prepare(`INSERT INTO offline_transport_requests
       (id,batch_no,packing_no,carrier_name,container_no,bill_no,shipped_date,evidence_ref,reason,note,rows_json,source_key,
        total_qty,submitted_by,submitter_name,submitter_role,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(key,batchNo,packingNo,carrierName,field(p.containerNo,'柜号',0,100,true),field(p.billNo,'提单号',0,100,true),
        p.shippedDate,evidenceRef,reason,field(p.note,'备注',0,500),JSON.stringify(saved),preview.sourceKey,
        preview.totalQty,actor.id,actor.name,actor.role,at),
      audit(db,actor,'提交线下已发货补录',key,{batchNo,packingNo,totalQty:preview.totalQty},at)
    ]);
  } catch(e) {
    if (/UNIQUE constraint failed: offline_transport_requests/.test(String(e))) fail(409,'装箱单号、凭据编号或主批次号已被占用，请刷新补录记录');
    throw e;
  }
  return {ok:true,id:key,status:'pending',totalQty:preview.totalQty};
}

export async function listOfflineTransport(db,actor) {
  permitted(actor);
  const admin=actor.role==='管理员';
  const list=await rows(db,`SELECT * FROM offline_transport_requests ${admin?'':'WHERE submitted_by=?'}
    ORDER BY (status='pending') DESC,created_at DESC`,admin?[]:[actor.id]);
  return {requests:list.map(r=>({
    id:r.id,status:r.status,batchNo:r.batch_no,carrierName:r.carrier_name,containerNo:r.container_no,billNo:r.bill_no,
    packingNo:r.packing_no,shippedDate:r.shipped_date,evidenceRef:r.evidence_ref,reason:r.reason,note:r.note,
    submittedBy:r.submitter_name,createdAt:r.created_at,totalQty:r.total_qty,rows:JSON.parse(r.rows_json),
    canReview:admin&&r.status==='pending'&&actor.id!==r.submitted_by,
    canWithdraw:r.status==='pending'&&actor.id===r.submitted_by,
    reviewNote:r.review_note,reviewedBy:r.reviewer_name,reviewedAt:r.reviewed_at,batchId:r.batch_id
  }))};
}

// The approval transition and transport writes must use the SAME database batch.
export async function reviewOfflineTransport(db,actor,p,create) {
  permitted(actor);
  const withdraw=p.decision==='withdraw';
  if(!['approve','reject','withdraw'].includes(p.decision)) fail(400,'请选择批准、退回或撤回');
  if(!withdraw&&actor.role!=='管理员') fail(403,'线下已发货补录须由管理员审核');
  const request=await first(db,'SELECT * FROM offline_transport_requests WHERE id=?',text(p.id));
  if(!request) fail(404,'补录记录不存在');
  if(withdraw ? request.submitted_by!==actor.id : request.submitted_by===actor.id) fail(403,withdraw?'仅申请人可撤回':'不能审核自己的补录，请另一名管理员审核');
  if(request.status!=='pending') fail(409,'补录已经处理，请刷新记录，不能重复核销');
  const reviewNote=field(p.reviewNote,'审核意见',withdraw?0:4,500);
  const status=withdraw?'withdrawn':p.decision==='reject'?'rejected':'approved';
  function transition(batchId,at) {
    const action={approved:'批准线下已发货补录',withdrawn:'撤回线下已发货补录',rejected:'退回线下已发货补录'}[status];
    return [
      guardStatement(db,actor,action,`EXISTS(SELECT 1 FROM offline_transport_requests WHERE id=? AND status='pending' AND source_key=?)
        AND EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1)`,[request.id,request.source_key,actor.id,actor.role]),
      db.prepare('UPDATE offline_transport_requests SET status=?,reviewed_by=?,reviewer_name=?,reviewed_at=?,review_note=?,batch_id=? WHERE id=?')
        .bind(status,actor.id,actor.name,at,reviewNote,batchId,request.id),
      audit(db,actor,action,request.id,{batchId,reviewNote,batchNo:request.batch_no,packingNo:request.packing_no},at)
    ];
  }
  if(status!=='approved') {
    await atomicBatch(db,transition(null,new Date().toISOString()));
    return {ok:true,status,id:request.id};
  }
  const submitter=await first(db,'SELECT id,name,role FROM users WHERE id=? AND active=1',request.submitted_by);
  if(!submitter||submitter.role!==request.submitter_role) fail(409,'申请人岗位或状态已变化，请退回并由现负责人重新提交');
  const input=JSON.parse(request.rows_json);
  const productionIds=[...new Set(input.map(i=>i.productionId))];
  const sources=await rows(db,`SELECT o.id,o.updated_at,p.updated_at purchase_at,p.id purchase_id,p.assigned_supply_user_id
    FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id
    WHERE o.id IN (SELECT value FROM json_each(?))`,[JSON.stringify(productionIds)]);
  const preview=await checkedTransportImport(db,submitter,'offline',input,request.source_key);
  if(sources.length!==productionIds.length||preview.totalQty!==request.total_qty) fail(409,'补录来源已变化，请退回重新匹配');
  const items=preview.payload.items;
  const offline={
    requestId:request.id,shippedDate:request.shipped_date,packingNo:request.packing_no,
    async statements(batchId,at) {
      const statements=transition(batchId,at);
      statements.push(guardStatement(db,actor,'补录申请人复核','EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)',[submitter.id,submitter.role]));
      for(const order of sources) {
        statements.push(guardStatement(db,actor,'补录核对原采购单',`EXISTS(SELECT 1 FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id
          WHERE o.id=? AND o.updated_at=? AND p.id=? AND p.updated_at=? AND p.assigned_supply_user_id IS ?
          AND NOT EXISTS(SELECT 1 FROM historical_execution_closures c WHERE c.order_id=o.id))`,
          [order.id,order.updated_at,order.purchase_id,order.purchase_at,order.assigned_supply_user_id]));
        statements.push(db.prepare(`UPDATE series_production_orders SET updated_at=?,
          evidence_json=json_insert(COALESCE(evidence_json,'[]'),'$[#]',json_object('stage','offline_transport','at',?,'by',?,'shippedDate',?)) WHERE id=?`)
          .bind(at,at,actor.name,request.shipped_date,order.id));
      }
      return statements;
    },
    stock:at=>offlineDepartureStatements(db,actor,request.id,items,at)
  };
  return create({batchNo:request.batch_no,carrierName:request.carrier_name,billNo:request.bill_no,
    containerNo:request.container_no,note:request.note,items},offline);
}
