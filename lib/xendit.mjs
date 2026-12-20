import {assertWritable,atomicBatch,guardStatement} from './atomic.mjs';
import {canWholesale,settlement} from './wholesale.mjs';
import {wholesaleScope} from './wholesale-workflow.mjs';
import {financeMode} from './finance-scope.mjs';

export class XenditError extends Error {
  constructor(status,message){super(message);this.status=status;this.name='XenditError'}
}
export const fail=(status,message)=>{throw new XenditError(status,message)};
export const stale=()=>fail(409,'订单或收款状态已变，请刷新核对');
export const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
export async function all(db,sql,...args){
  const r=await db.prepare(sql).bind(...args).all();
  if(!r.success||!Array.isArray(r.results))fail(503,'订单查询失败');
  return r.results;
}
export const finance=a=>['财务','管理员'].includes(a.role);
const roleSql=`EXISTS(SELECT 1 FROM users u WHERE id=? AND role=? AND active=1
 AND (u.role<>'销售' OR COALESCE(u.site,'') IN ('','印尼'))
 AND NOT EXISTS(SELECT 1 FROM finance_access_modes WHERE user_id=u.id AND mode='scoped'))`;
export async function authorize(db,a){
  if(!a||!['销售','运营','管理员','财务'].includes(a.role)||!canWholesale(a)||a.financeMode==='scoped'||
     (a.role==='销售'&&a.site&&a.site!=='印尼')||
     !await first(db,'SELECT 1 WHERE '+roleSql,a.id,a.role)||finance(a)&&await financeMode(db,a)!=='headquarters')
    fail(403,'仅本人负责的印尼销售、管理员和总部财务可查看在线收款');
}
const selectOrders=`SELECT o.*,c.active customer_active,c.name customer_name,c.code customer_code,
 w.customer_confirmed_at,w.settlement_mode,w.reservation_expires_at,
 EXISTS(SELECT 1 FROM distributor_payments p WHERE p.order_id=o.id AND p.status='submitted') submitted
 FROM wholesale_orders o JOIN wholesale_customers c ON c.id=o.customer_id
 LEFT JOIN wholesale_workflows w ON w.order_id=o.id`;
async function amounts(db,orders){
  if(!orders.length)return new Map();
  const ids=JSON.stringify(orders.map(o=>o.id));
  const groups=await Promise.all(['wholesale_finance_entries','wholesale_returns','wholesale_consignment_sales'].map(async t=>{
    const map=new Map();
    for(const r of await all(db,'SELECT * FROM '+t+' WHERE order_id IN (SELECT value FROM json_each(?))',ids)){
      if(!map.has(r.order_id))map.set(r.order_id,[]);
      map.get(r.order_id).push(r);
    }
    return map;
  }));
  return new Map(orders.map(o=>[o.id,settlement(o,...groups.map(g=>g.get(o.id)||[])).outstanding]));
}
export async function orderFor(db,a,id){
  const scope=wholesaleScope(a);
  const o=await first(db,selectOrders+' WHERE o.id=? AND '+scope.sql,id,...scope.args);
  if(!o)fail(403,'此订单不在当前授权范围');
  o.outstanding=(await amounts(db,[o])).get(o.id);
  return o;
}
function limit(o,now){
  const expiry=now+1800000;
  return o.settlement_mode==='prepaid'&&['approved','packing'].includes(o.status)
    ? Math.min(expiry,Date.parse(o.reservation_expires_at)) : expiry;
}
export function eligible(o,now){
  if(o.site!=='印尼'||o.currency!=='IDR'||!o.customer_active||!o.approved_at||
    !['approved','packing','partial','completed','closed'].includes(o.status))return 'approval';
  if(o.workflow_version===2&&!o.customer_confirmed_at)return 'confirmation';
  if(o.submitted)return 'proof';
  if(!Number.isSafeInteger(o.outstanding)||o.outstanding<=0)return 'paid';
  if(!(limit(o,now)>now+60000))return 'reservation';
  return '';
}
function guard(db,a,o,action){
  const scope=wholesaleScope(a);
  return guardStatement(db,a,'xendit.'+action,roleSql+` AND EXISTS(
    SELECT 1 FROM wholesale_orders o WHERE o.id=? AND o.version=? AND o.customer_id=? AND ${scope.sql})`,
    [a.id,a.role,o.id,o.version,o.customer_id,...scope.args]);
}
export async function reserve(db,a,o,p,config,now){
  const block=eligible(o,now);
  if(block||p.version!==o.version||p.amount!==o.outstanding||p.confirmed!==true)stale();
  const id='LJ-'+o.order_no.replace(/[^A-Za-z0-9-]/g,'').slice(0,23)+'-'+crypto.randomUUID();
  const stamp=new Date(now).toISOString(),end=new Date(limit(o,now)).toISOString();
  await assertWritable(db);
  try{
    await atomicBatch(db,[guard(db,a,o,'create'),db.prepare(`INSERT INTO xendit_links
      (id,order_id,customer_id,order_version,amount,business_id,environment,created_by,created_at,expires_at,status,changed_at,changed_by,reason)
      SELECT ?,?,?,?,?,?,?,?,?,?,'creating',?,?,'员工确认按本单未收金额创建'
      WHERE EXISTS(SELECT 1 FROM wholesale_customers WHERE id=? AND active=1)
      AND NOT EXISTS(SELECT 1 FROM distributor_payments WHERE order_id=? AND status='submitted')`)
      .bind(id,o.id,o.customer_id,o.version,o.outstanding,config.businessId,config.mode,a.id,stamp,end,stamp,a.id,o.customer_id,o.id)]);
  }catch(e){
    if(/UNIQUE constraint|guard_xendit/.test(String(e)))fail(409,'本单已有待处理链接，请先查原记录');
    throw e;
  }
  const link=await first(db,'SELECT * FROM xendit_links WHERE id=?',id);
  if(!link)stale();
  return link;
}
export const getLink=(db,id)=>first(db,'SELECT * FROM xendit_links WHERE id=?',id);
export async function transition(db,x,next,now,{actor=null,sessionId=x.session_id,paymentId=null,paidAt=null,reason}={}){
  if(x.status===next)return x;
  const r=await db.prepare(`UPDATE xendit_links SET status=?,revision=revision+1,changed_at=?,changed_by=?,
    session_id=?,payment_id=?,paid_at=?,reason=? WHERE id=? AND revision=?`)
    .bind(next,new Date(now).toISOString(),actor?.id||null,sessionId,paymentId,paidAt,reason,x.id,x.revision).run();
  const current=await getLink(db,x.id);
  if(r.meta.changes!==1&&(current?.session_id!==sessionId||current?.status!==next||current?.payment_id!==paymentId))stale();
  return current;
}
const matching=`f.order_id=x.order_id AND f.kind='receipt' AND f.amount=x.amount
  AND f.business_date>=date(x.paid_at,'+7 hours') AND f.created_at>=x.created_at
  AND NOT EXISTS(SELECT 1 FROM wholesale_finance_entries rev WHERE rev.reverses_id=f.id)
  AND NOT EXISTS(SELECT 1 FROM xendit_links used WHERE used.entry_id=f.id)`;
// Never post a second bank receipt. Link an existing, unreversed allocation on this exact order.
export async function review(db,a,o,x,p,now){
  if(!finance(a)||a.id===x.created_by||x.environment!=='live'&&p.action!=='unissued')fail(403,'须由另一位总部财务或管理员核对正式收款');
  const reason=typeof p.reason==='string'?p.reason.trim():'';
  if(reason.length<6||reason.length>240||p.confirmed!==true)fail(400,'请核实凭据并填写 6 至 240 字说明');
  const match=p.action==='match',missing=p.action==='unissued';
  if(missing?(x.status!=='creating'||Date.parse(x.expires_at)+300000>now):x.status!=='verified')stale();
  if(!['match','unissued','refunded'].includes(p.action))fail(400,'核对动作无效');
  const entry=match&&typeof p.entryId==='string'?p.entryId:null;
  const q=match?' AND EXISTS(SELECT 1 FROM wholesale_finance_entries f WHERE f.id=? AND '+matching+')':
    missing?' AND NOT EXISTS(SELECT 1 FROM xendit_inbox WHERE link_id=x.id)':'';
  const statements=[guard(db,a,o,'review'),db.prepare(`UPDATE xendit_links AS x
    SET status=?,entry_id=?,revision=revision+1,changed_at=?,changed_by=?,reason=?
    WHERE id=? AND revision=?${q}`).bind(match?'matched':p.action,entry,new Date(now).toISOString(),a.id,reason,x.id,x.revision,...(match?[entry]:[]))];
  const results=await atomicBatch(db,statements);
  if(results[1].meta.changes!==1)stale();
  return {status:match?'matched':p.action};
}
const pageSize=16;
export async function listXendit(db,a,filter,config,now){
  await authorize(db,a);
  const q=String(filter.q??'').trim(),view=filter.view||'orders',page=Number(filter.page||1);
  if(!['orders','current','history'].includes(view)||q.length>80||!Number.isInteger(page)||page<1||page>100000)fail(400,'查询条件无效');
  const scope=wholesaleScope(a),args=[...scope.args];
  const filters=[scope.sql],orderId=String(filter.orderId||'');
  if(orderId.length>120)fail(400,'查询条件无效');
  if(orderId){filters.push('o.id=?');args.push(orderId)}
  const current=`((x.status IN ('active','creating') OR (x.status='verified' AND x.environment='live')
    OR (x.payment_id IS NULL AND EXISTS(SELECT 1 FROM xendit_inbox i WHERE i.link_id=x.id AND i.event='payment_session.completed')))
    AND (x.environment='live' OR x.environment=?))`;
  const mode=config?.mode||'off';
  const pending=await first(db,`SELECT COUNT(*) n FROM xendit_links x JOIN wholesale_orders o ON x.order_id=o.id
    WHERE ${current} AND ${filters.join(' AND ')}`,mode,...args);
  const search=`o.order_no||' '||c.name||' '||c.code`;
  if(q){filters.push(`instr(lower(${search}${view==='orders'?'':"||' '||x.id"}),lower(?))>0`);args.push(q)}
  let selection=selectOrders;
  if(view==='orders'){
    filters.push("o.status IN ('approved','packing','partial','completed','closed') AND c.active=1 AND o.approved_at IS NOT NULL");
    filters.push(`NOT EXISTS(SELECT 1 FROM xendit_links x WHERE x.order_id=o.id AND ${current})`);
    args.push(mode);
    // Exclude fully paid orders while using the shared settlement function below as source of truth.
    filters.push(`(CASE WHEN o.sale_type='consignment' THEN
        COALESCE((SELECT SUM(amount) FROM wholesale_consignment_sales WHERE order_id=o.id),0)
        -COALESCE((SELECT SUM((amount/qty)*consignment_sold_qty) FROM wholesale_returns WHERE order_id=o.id),0)
      ELSE o.total_amount-o.cancelled_amount-COALESCE((SELECT SUM(amount) FROM wholesale_returns WHERE order_id=o.id),0) END)
        > COALESCE((SELECT SUM(CASE WHEN kind IN ('receipt','refund_void') THEN amount
        WHEN kind IN ('receipt_void','receipt_unallocate','refund') THEN -amount ELSE 0 END)
        FROM wholesale_finance_entries WHERE order_id=o.id),0)`);
  }else{
    selection=selectOrders.replace('SELECT o.*','SELECT x.id link_id,o.*')+' JOIN xendit_links x ON x.order_id=o.id';
    if(view==='current'){filters.push(current);args.push(mode)}
  }
  const sort=view==='orders'?'o.created_at DESC,o.id':'x.changed_at DESC,x.id';
  const source=selection+' WHERE '+filters.join(' AND ');
  const [count,orders]=await Promise.all([
    first(db,'SELECT COUNT(*) n FROM ('+source+')',...args),
    all(db,source+' ORDER BY '+sort+' LIMIT ? OFFSET ?',...args,pageSize,(page-1)*pageSize)
  ]);
  const amountsById=await amounts(db,orders);
  const ids=JSON.stringify(orders.map(o=>o.link_id));
  const links=view==='orders'?[]:await all(db,`SELECT x.*,EXISTS(SELECT 1 FROM xendit_inbox i
    WHERE i.link_id=x.id AND i.event='payment_session.completed' AND x.payment_id IS NULL) verifying
    FROM xendit_links x WHERE x.id IN (SELECT value FROM json_each(?))`,ids);
  const receipts=!finance(a)||!links.length?[]:await all(db,`SELECT x.id linkId,f.id,f.reference,f.business_date date
    FROM xendit_links x JOIN wholesale_finance_entries f ON ${matching}
    WHERE x.status='verified' AND x.environment='live' AND x.id IN (SELECT value FROM json_each(?))`,ids);
  const rows=orders.map(o=>{
    o.outstanding=amountsById.get(o.id);
    const x=links.find(l=>l.id===o.link_id);
    const blocked=eligible(o,now);
    return {orderId:o.id,orderNo:o.order_no,customer:o.customer_name,customerCode:o.customer_code,version:o.version,
      outstanding:o.outstanding,blocked,link:x?{
        id:x.id,status:x.status,revision:x.revision,mode:x.environment,amount:x.amount,expiresAt:x.expires_at,
        paidAt:x.paid_at,createdAt:x.created_at,verifying:!!x.verifying,
        canShare:x.status==='active'&&!x.verifying&&!blocked&&o.outstanding===x.amount&&Date.parse(x.expires_at)>now,
        canReview:finance(a)&&a.id!==x.created_by&&(x.environment==='live'||x.status==='creating'&&!x.verifying),
        canRecover:x.status==='creating'&&Date.parse(x.expires_at)+300000<=now,
        paymentId:finance(a)?x.payment_id:undefined,matchedEntry:finance(a)?x.entry_id:undefined,
        reason:finance(a)?x.reason:undefined,receipts:receipts.filter(f=>f.linkId===x.id)
      }:null};
  });
  return {rows,total:count.n,current:pending.n,pageSize,mode:config?.mode||'off',enabled:!!config};
}
