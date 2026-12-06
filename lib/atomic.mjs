import {workspaceScopeGuard} from './operator-workspace.mjs';
import {overlapMessage} from './sales-completeness.mjs';
export class ConflictError extends Error{constructor(message='记录已被更新，请刷新后重试'){super(message);this.status=409;}}
export function guardStatement(db,actor,action,guard,args=[],operationId=crypto.randomUUID(),request={}){
  if(actor.businessWorkspace&&actor.role==='运营'){const scope=workspaceScopeGuard(actor);guard=`(${guard}) AND (${scope.sql})`;args=[...args,...scope.args];}
  if(actor.role==='运营'&&Number.isInteger(actor.operatorShopAssignmentVersion)){guard=`(${guard}) AND (SELECT version FROM operator_workspace_clock WHERE id='global')=?`;args=[...args,actor.operatorShopAssignmentVersion];}
  return db.prepare(`INSERT INTO system_operations (id,actor_id,action,request_json,guard,created_at) VALUES (?,?,?,?,CASE WHEN (${guard}) THEN 1 ELSE 0 END,?)`).bind(operationId,actor.id,action,JSON.stringify(request),...args,new Date().toISOString());
}
export async function atomicBatch(db,statements){
  try{return await db.batch(statements);}catch(error){if(/sales_summary_overlap/.test(String(error)))throw new ConflictError(overlapMessage);if(/inventory_baseline_date/.test(String(error)))throw new ConflictError('已启用2026-09-30期初库存，请选择2026-10-01或之后的销售／费用日期，避免重复扣减历史库存');if(/system_atomic_guard|CHECK constraint|guard_|exceeds|closed finance|finance period|immutable/i.test(String(error)))throw new ConflictError('记录、库存或结算月份已变化，本次操作未生效，请刷新核对');throw error;}
}
export async function assertWritable(db){
  const lock=await db.prepare("SELECT mode,expires_at FROM system_maintenance WHERE id='global'").first();
  if(lock&&lock.mode!=='normal'&&lock.expires_at>new Date().toISOString())throw new ConflictError('系统正在备份或迁移，暂时停止写入，请稍后重试');
}
