import {operatorWorkspaceActor} from './operator-workspace.mjs';
export async function creatorShopOwners(db,scopes){
 const links=(await db.prepare("SELECT c.id scope_id,a.user_id FROM creator_scopes c JOIN qianyi_shops s ON trim(s.name)=c.shop AND s.site=c.site AND s.channel=c.platform JOIN operator_shop_assignments a ON a.shop_id=s.id JOIN users u ON u.id=a.user_id WHERE s.active=1 AND u.active=1 AND u.role='运营'").all()).results||[];
 return scopes.map(s=>s?{...s,shop_operator_ids:links.filter(l=>l.scope_id===s.id).map(l=>l.user_id)}:s);
}
export const creatorOperatorIds=s=>[s.operator_id,s.backup_id,...(s.shop_operator_ids||[])];
export async function creatorActor(db,actor){
 if(actor.role==='运营')actor=await operatorWorkspaceActor(db,actor);
 const assignmentVersion=actor.role==='运营'?(await db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").first()).version:undefined;
 const managed=actor.role==='运营'&&!!(await db.prepare('SELECT 1 yes FROM operator_shop_assignments WHERE user_id=? LIMIT 1').bind(actor.id).first());
 const user=await db.prepare('SELECT u.role,u.active,b.display_name FROM users u LEFT JOIN creator_bd_names b ON b.user_id=u.id WHERE u.id=?').bind(actor.id).first();
 const lead=await db.prepare('SELECT active FROM creator_leads WHERE user_id=?').bind(actor.id).first();
 const owned=(await db.prepare('SELECT DISTINCT scope_id FROM creator_profiles WHERE owner_bd_id=? AND deleted_at IS NULL').bind(actor.id).all()).results;
 const shopScopes=actor.role==='运营'?(await db.prepare("SELECT DISTINCT c.id FROM creator_scopes c JOIN qianyi_shops s ON trim(s.name)=c.shop AND s.site=c.site AND s.channel=c.platform JOIN operator_shop_assignments a ON a.shop_id=s.id WHERE a.user_id=? AND s.active=1 AND c.site=? AND c.platform=?").bind(actor.id,actor.site,actor.channel).all()).results:[];
 return {...actor,operatorShopAssignmentVersion:assignmentVersion,operatorShopsManaged:managed,operatorShopScopeIds:shopScopes.map(s=>s.id),name:user?.display_name||actor.name,creatorLead:!!(user?.active&&user.role==='达人BD'&&lead?.active),creatorScopeIds:owned.map(p=>p.scope_id)};
}
// Explicit legacy creator collaborations remain valid. Managed logins use the assigned ERP shops.
export const canCreatorScope=(a,s)=>!!s&&(['管理员','运营主管','财务'].includes(a.role)||a.creatorLead||(a.role==='达人BD'&&(s.bd_id===a.id||a.creatorScopeIds?.includes(s.id)))||(a.role==='运营'&&(a.operatorShopsManaged?s.site===a.site&&s.platform===a.channel&&a.operatorShopScopeIds?.includes(s.id):[s.operator_id,s.backup_id].includes(a.id))));
export const canReviewExperience=a=>['管理员','运营主管'].includes(a.role)||a.creatorLead===true;
export const canManageBd=a=>a.role==='管理员'||a.creatorLead===true;
export const canDeliverCreator=(a,p)=>a.role==='运营'||a.role==='达人BD'&&(a.creatorLead||!p.owner_bd_id||p.owner_bd_id===a.id);
export const canCreatorProfile=(a,p,s)=>canCreatorScope(a,s)&&(a.role!=='达人BD'||a.creatorLead||(p.owner_bd_id||s.bd_id)===a.id);
