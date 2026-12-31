import {shopAttribution,reconcileShopReport,shopDifferences} from './shop-target-attribution.mjs';
import {salesShopScope,shopFilter,summarizeInventory} from './sales-shop-scope.mjs';
import {shopGuard} from './qianyi-shops.mjs';
import {salesMoneySql} from './sales-money-quality.mjs';
import {salesFactStatements} from './sales-facts.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {loadSalesFx} from './sales-fx.mjs';
import {financeMode} from './finance-scope.mjs';
import {targetAccess,targetMonth,targetSites,targetChannels,targetFail,buildTargetReport,round} from './sales-target-model.mjs';
const all=async(db,sql,args=[])=>(await db.prepare(sql).bind(...args).all()).results||[];
const scoped=a=>a.role==='运营'?{sql:' AND site=? AND channel=?',args:[a.site,a.channel]}:{sql:'',args:[]};
export async function readSalesTargets(db,a,month,options={}){
 targetAccess(a);targetMonth(month);
 const drill=options.source!==undefined;
 const now=options.now||new Date(),fx=drill?null:options.fx||await loadSalesFx(db),f=scoped(a);
 const scopes=targetSites.flatMap(site=>targetChannels.map(channel=>({site,channel}))).filter(r=>a.role!=='运营'||r.site===a.site&&r.channel===a.channel);
 const today=new Date(now.getTime()+8*3600000).toISOString().slice(0,10);
 const shops=await salesShopScope(db,a,{day:today}),personal=!!shops;
 let shopIds=personal?shops.ids:a.role==='运营'?'[]':null;
 if(drill){
  let id;
  try{id=JSON.parse(options.source)?.[2];}catch{/* invalid scope */}
  if(typeof id!=='string'||(shopIds!==null&&!JSON.parse(shopIds).includes(id)))targetFail('没有可查看的销售原单',404);
  shopIds=JSON.stringify([id]);
 }
 const bounds=[month+'-01',month+'-31'],money=salesMoneySql('r',true);
 const scopeSql=shopIds===null?'1':shopFilter,scopeArgs=shopIds===null?[]:[shopIds];
 const data=(await db.batch([
  ...(!personal&&!drill?salesFactStatements(db,...bounds,f):[]),
  ...(!drill?[
  db.prepare(`SELECT * FROM inventory_balances WHERE channel IN ('TikTok','Shopee')${f.sql}`).bind(...f.args),
  db.prepare(`SELECT * FROM sales_monthly_targets WHERE month=?${f.sql}`).bind(month,...f.args),
  db.prepare(`SELECT id,name,role,site,channel,active FROM operator_business_users WHERE role='运营'${f.sql} ORDER BY name,id`).bind(...f.args)]:[]),
  db.prepare(`SELECT * FROM sales_shop_targets WHERE month=? AND ${scopeSql}`).bind(month,...scopeArgs),
  db.prepare(`SELECT r.business_date date,r.site,r.channel,r.shop_id shopId,r.original_owner originalOwner,r.currency,SUM(r.qty) qty,SUM(${money.amount}) revenue,
   SUM(CASE WHEN (${money.amount}) IS NULL THEN 1 ELSE 0 END) revenueMissing,COUNT(*) costMissing
   FROM operating_shop_records r WHERE ${scopeSql} AND r.business_date BETWEEN ? AND ? GROUP BY r.business_date,r.site,r.channel,r.shop_id,r.original_owner,r.currency`).bind(...scopeArgs,...bounds),
  db.prepare(`SELECT business_date date,site,channel,shop_id shopId FROM sales_shop_days WHERE ${scopeSql} AND business_date BETWEEN ? AND ?`).bind(...scopeArgs,...bounds),
  db.prepare(`SELECT b.business_date date,b.site,b.channel,i.total_qty previousQty,i.reversed_at,s.payload_json FROM qianyi_sales_batches b
   LEFT JOIN sales_imports i ON i.id=b.import_id LEFT JOIN qianyi_snapshots s ON s.kind='daily' AND s.scope=b.business_date
   WHERE b.status='review' AND b.business_date BETWEEN ? AND ?${f.sql.replaceAll('site','b.site').replaceAll('channel','b.channel')}`).bind(...bounds,...f.args),
  db.prepare(`SELECT s.id,s.name,s.site,s.channel,s.active,a.user_id,a.updated_at assigned_at
   FROM qianyi_shops s LEFT JOIN operator_shop_assignments a ON s.id=a.shop_id
   WHERE s.channel IN ('TikTok','Shopee') AND s.site IN (SELECT value FROM json_each(?))
   ${shopIds===null?'':'AND s.id IN (SELECT value FROM json_each(?))'} ORDER BY s.site,s.channel,s.name,s.id`).bind(JSON.stringify(targetSites),...scopeArgs),
  db.prepare('SELECT effective_date,payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC').bind(today),
  db.prepare("SELECT id,name,active FROM users WHERE role='运营'")
 ])).map(r=>r.results||[]);
 const [raw,spend,coverage]=personal||drill?[[],[],[]]:data.splice(0,3);
 const [balances,targets,users]=drill?[[],[],[]]:data.splice(0,3);
 const [shopTargets,sales,days,issues,stores,versions,operators]=data;
 const reviews=[],shopReviews=[];
 for(const i of issues){
  const {date,site,channel}=i,g=JSON.parse(i.payload_json||'[]').find(g=>g.site===site&&g.channel===channel);
  const qty=lines=>lines?.reduce((n,l)=>n+l.qty,0)??null;
  reviews.push({date,site,channel,previousQty:i.reversed_at?null:i.previousQty,pendingQty:qty(g?.rows)});
  for(const {id:shopId} of stores.filter(s=>s.site===site&&s.channel===channel)){
   shopReviews.push({date,site,channel,shopId,previousQty:i.reversed_at?null:i.previousQty,
    pendingQty:g?.shopIds?.includes(shopId)?qty(g.lines?.filter(l=>l.shopId===shopId)):null});
  }
 }
 const {result,sources}=shopAttribution({month,now,actor:a,shops:stores,versions,users:operators,sales,days,issues:shopReviews,targets:shopTargets});
 if(drill)return readShopSources(db,a,sources.get(options.source),options.page,shops?.clock);
 const base={month,inventory:await summarizeInventory(db,balances),users,fx,now};
 const byShop=buildTargetReport({...base,...result});
 const report=personal?byShop:buildTargetReport({...base,scopes,raw,spend,coverage,targets,reviews});
 report.stores=byShop.stores;
 if(a.role!=='运营')report.shopDifferences=shopDifferences(report,raw,result.raw);
 if(!personal&&byShop.rows.length){
  // Team imports can include legacy, unassigned or manual sales. Never distribute the difference by guesswork.
  report.shopRows=byShop.rows;
  report.people=byShop.people;
  report.shopSummary=byShop.total;
  report.shopSites=byShop.sites;
  report.shopGroups=byShop.groups;
  report.reconciliation=reconcileShopReport(report,byShop);
 }
 const canViewShopCost=a.role!=='财务'||await financeMode(db,a)==='headquarters';
 return {...report,...(personal?{scopeNotice:shops.scopeNotice}:{}),actor:{id:a.id,role:a.role,site:a.site,channel:a.channel},users:a.role==='管理员'?users.filter(u=>u.active):[],canManage:a.role==='管理员',canViewShopCost};
}
// The key supplied by the browser is only a lookup into the authorized report.
// Match each original owner including NULL, so a handover day cannot expose the other operator's lines.
async function readShopSources(db,a,source,page=1,clock){
 if(!source)targetFail('没有可查看的销售原单',404);
 if(!Number.isSafeInteger(page)||page<1||page>100000)targetFail('页码无效');
 const {id,site,channel,lines}=source;
 const money=salesMoneySql('r',true),limit=20;
 const rows=await all(db,`WITH allowed AS (
   SELECT DISTINCT json_extract(value,'$.date') day,json_extract(value,'$.owner') owner,json_extract(value,'$.basis') basis FROM json_each(?)
  )
  SELECT r.business_date date,e.order_id orderId,r.sku,r.qty,r.currency,${money.amount} amount,d.basis
  FROM operating_shop_records r JOIN erp_facts e ON e.id=r.id JOIN allowed d ON d.day=r.business_date AND d.owner IS r.original_owner
  WHERE r.shop_id=? AND r.site=? AND r.channel=?
  ${a.role==='运营'?'AND EXISTS(SELECT 1 FROM operator_shop_assignments a JOIN qianyi_shops s ON s.id=a.shop_id WHERE a.user_id=? AND s.id=r.shop_id AND s.active=1) AND (SELECT version FROM operator_workspace_clock)=?':''}
  ORDER BY r.business_date DESC,e.order_id,r.sku,r.id LIMIT ? OFFSET ?`,
 [JSON.stringify(lines),id,site,channel,...(a.role==='运营'?[a.id,clock]:[]),limit+1,(page-1)*limit]);
 return {rows:rows.slice(0,limit),page,hasMore:rows.length>limit};
}
const text=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
function amount(value,label){if(!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(String(value??''))||Number(value)>1e10)targetFail(`${label}须为非负人民币金额，最多两位小数，不超过100亿元`);return round(Number(value));}
// A split depends on the remaining team balance, including shops outside the
// dialog. Check the whole set before writing and the three totals before commit.
function allocationGuards(db,actor,month,snapshot,changes){
 const {site,channel,version,allocated}=snapshot||{};
 if(!Array.isArray(allocated)||!Number.isSafeInteger(version)||version<1||
    changes.some(r=>r.site!==site||r.channel!==channel)||
    allocated.some(r=>!text(r?.shopId,100)||!Number.isSafeInteger(r.version)||r.version<1)||
    new Set(allocated.map(r=>r.shopId)).size!==allocated.length)targetFail('请刷新团队目标后重新拆分');
 const args=[month,site,channel],scope='month=? AND site=? AND channel=?';
 const before=guardStatement(db,actor,'sales-target.split-preview',`
   EXISTS(SELECT 1 FROM sales_monthly_targets WHERE ${scope} AND version=?)
   AND (SELECT COUNT(*) FROM sales_shop_targets WHERE ${scope})=?
   AND NOT EXISTS (SELECT 1 FROM sales_shop_targets WHERE ${scope} AND NOT EXISTS
    (SELECT 1 FROM json_each(?) j WHERE json_extract(j.value,'$.shopId')=shop_id AND json_extract(j.value,'$.version')=version))`,
   [...args,version,...args,allocated.length,...args,JSON.stringify(allocated)]);
 const after=guardStatement(db,actor,'sales-target.split-balance',`
   EXISTS(SELECT 1 FROM sales_monthly_targets t JOIN
    (SELECT SUM(ROUND(revenue_cny*100)) revenue, SUM(quantity) units, SUM(ROUND(budget_cny*100)) budget
     FROM sales_shop_targets WHERE ${scope}) s
    WHERE ${scope} AND t.version=? AND s.revenue=ROUND(t.revenue_cny*100)
     AND s.units=t.quantity AND s.budget=ROUND(t.budget_cny*100))`,
   [...args,...args,version]);
 return {before,after};
}
export async function saveSalesTarget(db,a,p,now=new Date()){
 if(a.role!=='管理员')targetFail('仅管理员分配或调整月度任务',403);
 await assertWritable(db);
 const month=targetMonth(p.month),bulk=p.allocations!==undefined;
 const changes=bulk?p.allocations:[p];
 if(!Array.isArray(changes)||!changes.length||changes.length>100)targetFail('每批请选择 1 至 100 家店铺');
 if(bulk&&(changes.some(r=>!text(r?.shopId,100))||new Set(changes.map(r=>text(r.shopId,100))).size!==changes.length))targetFail('批量目标必须逐店填写，不能重复');
 const shops=changes.some(r=>r.shopId)?(await salesShopScope(db,a,{directory:true})).shops:[];
 const prepared=[];
 for(const item of changes){
  const change=bulk?{...item,month,reason:p.reason,transferFrom:null}:p;
  prepared.push(await prepareTarget(db,a,change,now,shops));
 }
 const statements=prepared.flatMap(r=>r.statements);
 if(bulk&&p.teamSnapshot!==undefined){
  const {before,after}=allocationGuards(db,a,month,p.teamSnapshot,changes);
  try{await atomicBatch(db,[before,...statements,after]);}
  catch(error){
   if(error.status===409)targetFail('团队目标、店铺归属或已分配金额有变化，或拆分合计不符。整批未保存，请刷新后重新核对。',409);
   throw error;
  }
 }else await atomicBatch(db,statements);
 const saved=prepared.map(r=>r.saved);
 return bulk?{ok:true,saved}:saved[0];
}

// Verify both the current access grant and the effective business owner inside
// the same transaction as the write. A roster change alone cannot grant access.
function shopOwnerGuard(shop,owner,month){
 const base=shopGuard(shop),end=month+'-31',day=end<shop.directoryDate?end:shop.directoryDate;
 const sql=`(NOT EXISTS(SELECT 1 FROM business_directory_versions WHERE effective_date<=?) OR
  EXISTS(SELECT 1 FROM json_each((SELECT payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1)) j
  WHERE json_extract(j.value,'$.id')=? AND json_extract(j.value,'$.operating')=1 AND json_extract(j.value,'$.ownerId')=?
   AND json_extract(j.value,'$.site')=? AND json_extract(j.value,'$.channel')=?))`;
 const dates=[...new Set([day,shop.directoryDate])];
 return {sql:base.sql+' AND EXISTS(SELECT 1 FROM operator_shop_assignments WHERE shop_id=? AND user_id=?) AND '+dates.map(()=>sql).join(' AND '),
  args:[...base.args,shop.id,owner,...dates.flatMap(d=>[d,d,shop.id,owner,shop.site,shop.channel])]};
}
async function prepareTarget(db,a,p,now,shops){
 const month=p.month,site=text(p.site,30),channel=text(p.channel,20);
 if(!targetSites.includes(site)||!targetChannels.includes(channel))targetFail('请选择五站 TikTok 或 Shopee');
 if(!Number.isSafeInteger(p.version)||p.version<0)targetFail('任务版本无效，请刷新',409);
 const shopId=text(p.shopId,100);
 if(p.shopId!=null&&!shopId)targetFail('店铺编号无效');
 const shop=shopId&&shops.find(s=>s.id===shopId&&s.site===site&&s.channel===channel);
 if(shopId&&(!shop||shop.ownerId!==p.ownerId))targetFail('请选择该店铺当前在营负责人');
 const table=shop?'sales_shop_targets':'sales_monthly_targets',events=shop?'sales_shop_target_events':'sales_target_events';
 const key='month=? AND site=? AND channel=?'+(shop?' AND shop_id=?':''),args=[month,site,channel,...(shop?[shop.id]:[])];
 const old=await db.prepare('SELECT * FROM '+table+' WHERE '+key).bind(...args).first();
 if(p.version!==(old?.version||0))targetFail('任务已被其他管理员调整，请刷新后核对',409);
 if(shop&&old&&old.owner_id!==p.ownerId&&p.transferFrom!==old.owner_id)targetFail('该店铺已交接，请单独确认转交本月目标',409);
 const owner=await db.prepare("SELECT id,name FROM operator_business_users WHERE id=? AND active=1 AND role='运营' AND site=? AND channel=?").bind(text(p.ownerId,100),site,channel).first();
 if(!owner)targetFail('请选择该站点／平台的有效运营负责人');
 const revenue=amount(p.revenueCny,'销售额目标'),budget=amount(p.budgetCny,'广告预算'),quantity=Number(p.quantity);
 if(!/^\d+$/.test(String(p.quantity??''))||!Number.isSafeInteger(quantity)||quantity<0||quantity>1e9)targetFail('销量目标须为0至10亿的整数');
 const transfer=!!(shop&&old&&old.owner_id!==owner.id);
 const note=p.note===undefined&&!transfer?old?.note||'':text(p.note,2000),reason=text(p.reason,1000);if(reason.length<4)targetFail('请填写至少4字的分配或调整依据');
 const id=old?.id||crypto.randomUUID(),at=now.toISOString();
 const after={id,month,site,channel,...(shop?{shop_id:shop.id}:{}),owner_id:owner.id,owner_name:owner.name,revenue_cny:revenue,quantity,budget_cny:budget,note,version:p.version+1};
 const guard=shop&&shopOwnerGuard(shop,owner.id,month);
 const statements=[
  guardStatement(db,a,'sales-target.save',old?'EXISTS(SELECT 1 FROM '+table+' WHERE id=? AND version=?)':'NOT EXISTS(SELECT 1 FROM '+table+' WHERE '+key+')',old?[id,p.version]:args),
  ...(shop?[guardStatement(db,a,'sales-target.shop',guard.sql,guard.args)]:[]),
  guardStatement(db,a,'sales-target.owner',"EXISTS(SELECT 1 FROM operator_business_users WHERE id=? AND active=1 AND role='运营' AND site=? AND channel=?)",[owner.id,site,channel]),
  old?db.prepare('UPDATE '+table+' SET owner_id=?,owner_name=?,revenue_cny=?,quantity=?,budget_cny=?,note=?,updated_by=?,updated_at=?,version=version+1 WHERE id=? AND version=?').bind(owner.id,owner.name,revenue,quantity,budget,note,a.id,at,id,p.version):db.prepare('INSERT INTO '+table+'('+(shop?'shop_id,':'')+'id,month,site,channel,owner_id,owner_name,revenue_cny,quantity,budget_cny,note,created_by,created_at,updated_by,updated_at) VALUES('+(shop?'?,':'')+'?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(...(shop?[shop.id]:[]),id,month,site,channel,owner.id,owner.name,revenue,quantity,budget,note,a.id,at,a.id,at),
  db.prepare('INSERT INTO '+events+'(id,target_id,actor_id,actor_name,before_json,after_json,reason,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,a.id,a.name,old?JSON.stringify(old):null,JSON.stringify(after),reason,at),
  db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),old?'调整月度销售任务':'分配月度销售任务','sales_monthly_target',id,JSON.stringify({before:old,after,reason}),a.id,a.name,at),
 ];
 return {statements,saved:{ok:true,id,version:p.version+1}};
}
export async function salesTargetHistory(db,a,id){
 targetAccess(a);const r=await db.prepare('SELECT * FROM sales_monthly_targets WHERE id=?').bind(text(id,100)).first()||await db.prepare('SELECT * FROM sales_shop_targets WHERE id=?').bind(text(id,100)).first();
 const scope=await salesShopScope(db,a);
 if(!r||a.role==='运营'&&(r.site!==a.site||r.channel!==a.channel))targetFail('任务不存在或无权查看',404);
 if(a.role==='运营'&&(scope||r.shop_id)){
  const shop=scope?.shops.find(s=>s.id===r.shop_id);
  if(!shop||r.owner_id!==a.id)targetFail('任务不存在或无权查看',404);
  const guard=shopOwnerGuard(shop,a.id,r.month);
  if(!(await db.prepare('SELECT '+guard.sql+' allowed').bind(...guard.args).first())?.allowed)targetFail('任务不存在或无权查看',404);
 }
 const history=(await all(db,'SELECT actor_name,before_json,after_json,reason,created_at FROM '+(r.shop_id?'sales_shop_target_events':'sales_target_events')+' WHERE target_id=? ORDER BY created_at DESC,rowid DESC',[r.id])).map(r=>({actor:r.actor_name,before:r.before_json?JSON.parse(r.before_json):null,after:JSON.parse(r.after_json),reason:r.reason,at:r.created_at}));
 if(a.role!=='运营'||!r.shop_id)return history;
 return history.filter(event=>event.after.owner_id===a.id).map(event=>event.before&&event.before.owner_id!==a.id?
  {...event,before:null,reason:'店铺目标已转交'}:event);
}
