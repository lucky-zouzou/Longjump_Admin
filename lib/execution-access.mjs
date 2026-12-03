export const executionCapabilities=['withdrawals','procurement','advertising','dispatch'];
export const hasExecution=(actor,key)=>actor?.role==='管理员'||actor?.role==='海运'&&(actor.executionCapabilities||[]).includes(key);
export async function executionActor(db,actor){
 const u=await db.prepare('SELECT id,name,role,active FROM users WHERE id=?').bind(actor.id).first();
 if(!u?.active||u.role!==actor.role){const e=new Error('账号权限已变化，当前无权操作');e.status=403;throw e;}
 const rs=(await db.prepare('SELECT capability FROM execution_grants WHERE user_id=?').bind(actor.id).all()).results||[];
 return {...actor,...u,executionCapabilities:rs.map(x=>x.capability)};
}

export const isDispatchCoordinator=a=>a?.role==='海运'&&hasExecution(a,'dispatch');
