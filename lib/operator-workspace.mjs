import {qianyiShopDirectory} from './qianyi-shops.mjs';
const fail=message=>{throw Object.assign(new Error(message),{status:403});};
export const workspaceHeader='x-loongjump-workspace';
export function parseWorkspace(value){
 if(!value)return null;
 try{const s=JSON.parse(decodeURIComponent(value));if(s&&typeof s.site==='string'&&typeof s.channel==='string'&&Object.keys(s).length===2&&value.length<300)return s;}catch{}
 fail('国家工作区无效，请重新选择');
}
export const personalActor=a=>a?.businessWorkspace?{...a,site:a.homeSite,channel:a.homeChannel,businessWorkspace:undefined}:a;
export function workspaceScopeGuard(a){
 return {sql:"EXISTS(SELECT 1 FROM operator_business_users WHERE id=? AND role='运营' AND active=1 AND site=? AND channel=?)",args:[a.id,a.site,a.channel]};
}
// Every scope comes from the live account or an active ERP shop assignment.
// Caller-supplied names, roles and shop IDs never grant access.
export async function operatorWorkspaceActor(db,identity,selection){
 const live=await db.prepare('SELECT id,name,role,site,channel,active FROM users WHERE id=?').bind(identity?.id||'').first();
 if(!live?.active||live.role!==identity.role)fail('账号权限已变化，请重新登录');
 if(live.role!=='运营')return {...identity,...live};
 const wanted=selection===undefined?(identity.businessWorkspace?{site:identity.site,channel:identity.channel}:null):selection;
 const target=wanted||{site:live.site,channel:live.channel};
 if(target.site!==live.site||target.channel!==live.channel){
  const g=workspaceScopeGuard({...live,...target});
  if(!(await db.prepare('SELECT '+g.sql+' allowed').bind(...g.args).first())?.allowed)fail('该国家工作区已停用或未分配，请返回原工作区');
 }
 return {...identity,...live,site:target.site,channel:target.channel,homeSite:live.site,homeChannel:live.channel,businessWorkspace:true};
}
export async function operatorWorkspaces(db,identity){
 const a=await operatorWorkspaceActor(db,identity,null);
 if(a.role!=='运营')return {workspaces:[]};
 const [directory,assignments]=await Promise.all([qianyiShopDirectory(db,{activeOnly:true}),db.prepare('SELECT shop_id FROM operator_shop_assignments WHERE user_id=?').bind(a.id).all()]);
 const shops=directory.filter(s=>assignments.results.some(a=>a.shop_id===s.id));
 const scopes=new Map();
 if(a.site&&a.channel)scopes.set(a.site+'|'+a.channel,{site:a.site,channel:a.channel,shops:[],home:true});
 for(const s of shops){const key=s.site+'|'+s.channel;if(!scopes.has(key))scopes.set(key,{site:s.site,channel:s.channel,shops:[],home:false});scopes.get(key).shops.push({id:s.id,name:s.name});}
 return {workspaces:[...scopes.values()]};
}
export async function operatorShopDirectory(db,a){
 const live=await operatorWorkspaceActor(db,a),managed=await db.prepare('SELECT 1 yes FROM operator_shop_assignments WHERE user_id=? LIMIT 1').bind(a.id).first();
 const assigned=managed?(await db.prepare('SELECT shop_id FROM operator_shop_assignments WHERE user_id=?').bind(a.id).all()).results:[];
 return (await qianyiShopDirectory(db,{activeOnly:true})).filter(s=>s.site===live.site&&s.channel===live.channel&&(!managed||assigned.some(x=>x.shop_id===s.id)));
}
export function operatorShopGuard(a,s){
 return {sql:"NOT EXISTS(SELECT 1 FROM operator_shop_assignments WHERE user_id=?) OR EXISTS(SELECT 1 FROM operator_shop_assignments WHERE user_id=? AND shop_id=?)",args:[a.id,a.id,s.id]};
}
