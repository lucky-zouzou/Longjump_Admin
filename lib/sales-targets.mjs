import {salesShopScope,shopFilter,summarizeInventory} from './sales-shop-scope.mjs';
import {shopGuard} from './qianyi-shops.mjs';
import {salesMoneySql} from './sales-money-quality.mjs';
import {salesFactStatements} from './sales-facts.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {loadSalesFx} from './sales-fx.mjs';
import {targetAccess,targetMonth,targetSites,targetChannels,targetFail,buildTargetReport,round} from './sales-target-model.mjs';
const all=async(db,sql,args=[])=>(await db.prepare(sql).bind(...args).all()).results||[];
const scoped=a=>a.role==='运营'?{sql:' AND site=? AND channel=?',args:[a.site,a.channel]}:{sql:'',args:[]};
export async function readSalesTargets(db,a,month,options={}){
 targetAccess(a);targetMonth(month);
 const now=options.now||new Date(),fx=options.fx||await loadSalesFx(db),f=scoped(a);
 const scopes=targetSites.flatMap(site=>targetChannels.map(channel=>({site,channel}))).filter(r=>a.role!=='运营'||r.site===a.site&&r.channel===a.channel);
 const shops=await salesShopScope(db,a,{directory:true}),personal=a.role==='运营'&&!!shops;
 const shopIds=shops?.ids||'[]',bounds=[month+'-01',month+'-31'],money=salesMoneySql('r');
 const data=(await db.batch([
  ...salesFactStatements(db,...bounds,f,personal?shops:null),
  db.prepare(`SELECT * FROM inventory_balances WHERE channel IN ('TikTok','Shopee')${f.sql}`).bind(...f.args),
  db.prepare(`SELECT * FROM sales_monthly_targets WHERE month=?${f.sql}`).bind(month,...f.args),
  db.prepare(`SELECT id,name,role,site,channel,active FROM operator_business_users WHERE role='运营'${f.sql} ORDER BY name,id`).bind(...f.args),
  db.prepare(`SELECT * FROM sales_shop_targets WHERE month=? AND ${shopFilter}`).bind(month,shopIds),
  db.prepare(`SELECT r.business_date date,r.site,r.channel,r.shop_id shopId,r.currency,SUM(r.qty) qty,SUM(${money.amount}) revenue,
   SUM(CASE WHEN (${money.amount}) IS NULL THEN 1 ELSE 0 END) revenueMissing,COUNT(*) costMissing
   FROM sales_shop_records r WHERE ${shopFilter} AND r.business_date BETWEEN ? AND ? GROUP BY r.business_date,r.site,r.channel,r.shop_id,r.currency`).bind(shopIds,...bounds),
  db.prepare(`SELECT business_date date,site,channel,shop_id shopId FROM sales_shop_days WHERE ${shopFilter} AND business_date BETWEEN ? AND ?`).bind(shopIds,...bounds),
  db.prepare(`SELECT b.business_date date,b.site,b.channel,i.total_qty previousQty,i.reversed_at,s.payload_json FROM qianyi_sales_batches b
   LEFT JOIN sales_imports i ON i.id=b.import_id LEFT JOIN qianyi_snapshots s ON s.kind='daily' AND s.scope=b.business_date
   WHERE b.status='review' AND b.business_date BETWEEN ? AND ?${f.sql.replaceAll('site','b.site').replaceAll('channel','b.channel')}`).bind(...bounds,...f.args)
 ])).map(r=>r.results||[]);
 const [raw,spend,coverage,balances,targets,users,shopTargets,sales,days,issues]=data;
 const inventory=await summarizeInventory(db,balances);
 const shopScopes=(shops?.shops||[]).map(s=>({site:s.site,channel:s.channel,shopId:s.id,shopName:s.name,ownerId:s.ownerId}));
 const reviews=[],shopReviews=[];
 for(const i of issues){
  const {date,site,channel}=i,g=JSON.parse(i.payload_json||'[]').find(g=>g.site===site&&g.channel===channel);
  const qty=lines=>lines?.reduce((n,l)=>n+l.qty,0)??null;
  reviews.push({date,site,channel,previousQty:i.reversed_at?null:i.previousQty,pendingQty:qty(g?.rows)});
  for(const scope of shopScopes.filter(s=>s.site===site&&s.channel===channel)){
   const shopId=scope.shopId;
   shopReviews.push({date,site,channel,shopId,previousQty:i.reversed_at||i.previousQty==null?null:qty(sales.filter(r=>r.date===date&&r.shopId===shopId)),
    pendingQty:g?.shopIds?.includes(shopId)?qty(g.lines?.filter(l=>l.shopId===shopId)):null});
  }
 }
 const base={month,inventory,users,fx,now};
 const byShop=buildTargetReport({...base,scopes:shopScopes,raw:sales,spend:[],coverage:days,reviews:shopReviews,
  targets:shopTargets.filter(t=>!personal||t.owner_id===a.id)});
 const report=personal?byShop:buildTargetReport({...base,scopes,raw,spend,coverage,targets,reviews});
 // The team ledger remains independent. Never add personal goals or sales to it a second time.
 if(!personal&&shopScopes.length){
  report.shopRows=byShop.rows;
  report.people=byShop.people;
 }
 return {...report,actor:{id:a.id,role:a.role,site:a.site,channel:a.channel},users:a.role==='管理员'?users.filter(u=>u.active):[],canManage:a.role==='管理员'};
}
const text=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
function amount(value,label){if(!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(String(value??''))||Number(value)>1e10)targetFail(`${label}须为非负人民币金额，最多两位小数，不超过100亿元`);return round(Number(value));}
export async function saveSalesTarget(db,a,p,now=new Date()){
 if(a.role!=='管理员')targetFail('仅管理员分配或调整月度任务',403);
 await assertWritable(db);const month=targetMonth(p.month),site=text(p.site,30),channel=text(p.channel,20);
 if(!targetSites.includes(site)||!targetChannels.includes(channel))targetFail('请选择五站 TikTok 或 Shopee');
 if(!Number.isSafeInteger(p.version)||p.version<0)targetFail('任务版本无效，请刷新',409);
 const shopId=text(p.shopId,100);
 if(p.shopId!=null&&!shopId)targetFail('店铺编号无效');
 const shop=shopId&&(await salesShopScope(db,a,{directory:true})).shops.find(s=>s.id===shopId&&s.site===site&&s.channel===channel);
 if(shopId&&(!shop||shop.ownerId!==p.ownerId))targetFail('请选择该店铺当前在营负责人');
 const table=shop?'sales_shop_targets':'sales_monthly_targets',events=shop?'sales_shop_target_events':'sales_target_events';
 const key='month=? AND site=? AND channel=?'+(shop?' AND shop_id=?':''),args=[month,site,channel,...(shop?[shop.id]:[])];
 const old=await db.prepare('SELECT * FROM '+table+' WHERE '+key).bind(...args).first();
 if(p.version!==(old?.version||0))targetFail('任务已被其他管理员调整，请刷新后核对',409);
 const owner=await db.prepare("SELECT id,name FROM operator_business_users WHERE id=? AND active=1 AND role='运营' AND site=? AND channel=?").bind(text(p.ownerId,100),site,channel).first();
 if(!owner)targetFail('请选择该站点／平台的有效运营负责人');
 const revenue=amount(p.revenueCny,'销售额目标'),budget=amount(p.budgetCny,'广告预算'),quantity=Number(p.quantity);
 if(!/^\d+$/.test(String(p.quantity??''))||!Number.isSafeInteger(quantity)||quantity<0||quantity>1e9)targetFail('销量目标须为0至10亿的整数');
 const note=text(p.note,2000),reason=text(p.reason,1000);if(reason.length<4)targetFail('请填写至少4字的分配或调整依据');
 const id=old?.id||crypto.randomUUID(),at=now.toISOString();
 const after={id,month,site,channel,...(shop?{shop_id:shop.id}:{}),owner_id:owner.id,owner_name:owner.name,revenue_cny:revenue,quantity,budget_cny:budget,note,version:p.version+1};
 await atomicBatch(db,[
  guardStatement(db,a,'sales-target.save',old?'EXISTS(SELECT 1 FROM '+table+' WHERE id=? AND version=?)':'NOT EXISTS(SELECT 1 FROM '+table+' WHERE '+key+')',old?[id,p.version]:args),
  ...(shop?[guardStatement(db,a,'sales-target.shop',shopGuard(shop).sql+' AND EXISTS(SELECT 1 FROM operator_shop_assignments WHERE shop_id=? AND user_id=?)',[...shopGuard(shop).args,shop.id,owner.id])]:[]),
  guardStatement(db,a,'sales-target.owner',"EXISTS(SELECT 1 FROM operator_business_users WHERE id=? AND active=1 AND role='运营' AND site=? AND channel=?)",[owner.id,site,channel]),
  old?db.prepare('UPDATE '+table+' SET owner_id=?,owner_name=?,revenue_cny=?,quantity=?,budget_cny=?,note=?,updated_by=?,updated_at=?,version=version+1 WHERE id=? AND version=?').bind(owner.id,owner.name,revenue,quantity,budget,note,a.id,at,id,p.version):db.prepare('INSERT INTO '+table+'('+(shop?'shop_id,':'')+'id,month,site,channel,owner_id,owner_name,revenue_cny,quantity,budget_cny,note,created_by,created_at,updated_by,updated_at) VALUES('+(shop?'?,':'')+'?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(...(shop?[shop.id]:[]),id,month,site,channel,owner.id,owner.name,revenue,quantity,budget,note,a.id,at,a.id,at),
  db.prepare('INSERT INTO '+events+'(id,target_id,actor_id,actor_name,before_json,after_json,reason,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,a.id,a.name,old?JSON.stringify(old):null,JSON.stringify(after),reason,at),
  db.prepare('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),old?'调整月度销售任务':'分配月度销售任务','sales_monthly_target',id,JSON.stringify({before:old,after,reason}),a.id,a.name,at),
 ]);
 return {ok:true,id,version:p.version+1};
}
export async function salesTargetHistory(db,a,id){
 targetAccess(a);const r=await db.prepare('SELECT * FROM sales_monthly_targets WHERE id=?').bind(text(id,100)).first()||await db.prepare('SELECT * FROM sales_shop_targets WHERE id=?').bind(text(id,100)).first();
 const scope=await salesShopScope(db,a);
 if(scope&&(!scope.shops.some(s=>s.id===r?.shop_id)||r?.owner_id!==a.id))targetFail('任务不存在或无权查看',404);
 if(!r||a.role==='运营'&&(r.site!==a.site||r.channel!==a.channel))targetFail('任务不存在或无权查看',404);
 return (await all(db,'SELECT actor_name,before_json,after_json,reason,created_at FROM '+(r.shop_id?'sales_shop_target_events':'sales_target_events')+' WHERE target_id=? ORDER BY created_at DESC,rowid DESC',[r.id])).map(r=>({actor:r.actor_name,before:r.before_json?JSON.parse(r.before_json):null,after:JSON.parse(r.after_json),reason:r.reason,at:r.created_at}));
}
