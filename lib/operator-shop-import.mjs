import {operatorShopRoster} from './operator-shop-roster.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const preferredSite={'刘清':'马来西亚','谭雪':'印尼','高源':'泰国','郑少军':'泰国','陈莹':'菲律宾'};
const ownerName=name=>name==='liuqing'?'刘清':name;
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),x=>x.toString(16).padStart(2,'0')).join('');
async function admin(db,a){if(a.role!=='管理员'||!(await db.prepare("SELECT id FROM users WHERE id=? AND role='管理员' AND active=1").bind(a.id).first()))fail('仅管理员可配置店铺归属',403);}
export async function previewOperatorShops(db,a,owners={}){
 await admin(db,a);
 const users=(await db.prepare("SELECT id,name,email,site,channel FROM users WHERE active=1 AND role='运营' ORDER BY name,site,channel,id").all()).results||[];
 const shops=(await db.prepare('SELECT id,name,site,channel,active FROM qianyi_shops ORDER BY id').all()).results||[];
 const assignments=(await db.prepare('SELECT shop_id,user_id FROM operator_shop_assignments ORDER BY shop_id').all()).results||[];
 const resolvedOwners={},candidates={};
 for(const name of new Set(operatorShopRoster.map(r=>r.owner))){
  const choices=users.filter(u=>ownerName(u.name)===name);candidates[name]=choices;
  if(owners[name]){if(!choices.some(u=>u.id===owners[name]))fail('所选账号与负责人不一致');resolvedOwners[name]=owners[name];}
  else{const preferred=choices.filter(u=>u.site===preferredSite[name]);resolvedOwners[name]=(preferred.length===1?preferred[0]:choices.length===1?choices[0]:null)?.id||'';}
 }
 const rows=operatorShopRoster.map(r=>{
  // Only this explicitly confirmed replacement accepts its ERP shop code.
  // Similar names never imply ownership; multiple matches remain blocked.
  const matches=shops.filter(s=>(r.erpShopCode?(s.name.trim()===r.erpShopCode||s.name.trim().startsWith(r.erpShopCode+'-')):s.name.trim()===r.name)&&s.site===r.site&&s.channel===r.channel&&s.active===1);
  const shop=matches.length===1?matches[0]:null,userId=resolvedOwners[r.owner];
  const reason=!matches.length?'千易没有同名在用店铺':matches.length>1?'同名店铺不唯一':!userId?'需选择本人主账号':'';
  const previous=shop&&assignments.find(x=>x.shop_id===shop.id);
  return {...r,name:shop?.name.trim()||r.name,sourceName:r.name,shopId:shop?.id||'',userId,status:reason?'unmatched':previous?.user_id===userId?'unchanged':'ready',reason};
 });
 const version=(await db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").first()).version;
 return {rows,owners:resolvedOwners,candidates,version,token:await digest({rows,users,shops,assignments,version})};
}
export async function importOperatorShops(db,a,p){
 await assertWritable(db);
 const preview=await previewOperatorShops(db,a,p.owners);
 if(typeof p.token!=='string'||p.token!==preview.token)fail('店铺状态或账号已变化，请重新核对',409);
 const ready=preview.rows.filter(r=>r.status==='ready');
 if(!ready.length)return {ok:true,imported:0,unmatched:preview.rows.filter(r=>r.status==='unmatched').length};
 const now=new Date().toISOString(),statements=[guardStatement(db,a,'operator.shops.import',"(SELECT version FROM operator_workspace_clock WHERE id='global')=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='管理员' AND active=1)",[preview.version,a.id])];
 for(const r of ready){
  statements.push(guardStatement(db,a,'operator.shop.match',"EXISTS(SELECT 1 FROM qianyi_shops WHERE id=? AND trim(name)=? AND site=? AND channel=? AND active=1) AND (SELECT COUNT(*) FROM qianyi_shops WHERE trim(name)=? AND site=? AND channel=? AND active=1)=1 AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role='运营' AND (name=? OR (?='刘清' AND name='liuqing')))",[r.shopId,r.name,r.site,r.channel,r.name,r.site,r.channel,r.userId,r.owner,r.owner]));
 }
 for(const r of ready)statements.push(db.prepare('INSERT INTO operator_shop_assignments VALUES(?,?,?,?,?) ON CONFLICT(shop_id) DO UPDATE SET user_id=excluded.user_id,source=excluded.source,assigned_by=excluded.assigned_by,updated_at=excluded.updated_at').bind(r.shopId,r.userId,r.confirmedOn?`confirmed-${r.confirmedOn}:${r.sourceName}`:`roster-2026-03-19:${r.sheet}:${r.row}`,a.id,now));
 statements.push(db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),'operator.shops.import','operator_workspace','roster-2026-03-19',JSON.stringify(ready.map(({name,site,channel,owner,userId,shopId})=>({name,site,channel,owner,userId,shopId}))),a.id,a.name,now));
 await atomicBatch(db,statements);
 return {ok:true,imported:ready.length,unmatched:preview.rows.filter(r=>r.status==='unmatched').length};
}
