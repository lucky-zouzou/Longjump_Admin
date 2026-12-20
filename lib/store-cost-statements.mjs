import {financeRows as rows,financeClock,financeGuardSql,assertFinanceOpen} from './finance-periods.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {financeMode} from './finance-scope.mjs';
import {qianyiShopDirectory,shopGuard} from './qianyi-shops.mjs';
import {date,text,number,cents,fail} from './cost-profit-model.mjs';
export const storeCostLabels={ads:'广告实际消耗',warehouse:'仓储费用',other:'其他经营费用'};
const latest="SELECT c.*,u.name writer,r.name reviewer FROM store_cost_statements c JOIN users u ON u.id=c.writer_id LEFT JOIN users r ON r.id=c.reviewer_id WHERE c.revision=(SELECT MAX(x.revision) FROM store_cost_statements x WHERE x.statement_key=c.statement_key)";
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
export async function storeCostSources(db,from,to){return rows(db,latest+' AND c.from_date<=? AND c.to_date>=? ORDER BY c.from_date,c.statement_key',[to,from]);}
// One statement represents the complete category total for its shop and period.
// No daily proration, no treating a top-up or an unfilled period as actual consumption.
export function storeCostSummary(sources,shopId,category,from,to,expectedDates,rates){
 const relevant=sources.filter(s=>s.shop_id===shopId&&s.category===category&&s.status!=='void'&&s.from_date<=to&&s.to_date>=from);
 const accepted=relevant.filter(s=>s.status==='reviewed'&&s.from_date>=from&&s.to_date<=to);
 const coverage=expectedDates.length>0&&expectedDates.every(d=>accepted.some(s=>s.from_date<=d&&s.to_date>=d));
 const complete=coverage&&relevant.length===accepted.length&&accepted.every(s=>rates[s.currency]);
 return {value:complete?accepted.reduce((n,s)=>n+Math.round(s.amount_minor*rates[s.currency].rate),0):null,ids:relevant.map(s=>s.id),coveredDays:expectedDates.filter(d=>accepted.some(s=>s.from_date<=d&&s.to_date>=d)).length,pending:relevant.filter(s=>s.status==='pending').length,crossPeriod:relevant.filter(s=>s.from_date<from||s.to_date>to).length};
}
async function access(db,a){const live=await db.prepare('SELECT * FROM users WHERE id=?').bind(a.id).first();if(!live?.active||live.role!==a.role||!['管理员','财务'].includes(a.role)||await financeMode(db,a)==='scoped')fail('仅总部财务或管理员可登记和复核店铺费用',403);}
export async function readStoreCosts(db,a,p){await access(db,a);const from=date(p.from),to=date(p.to);if(to<from||from.slice(0,7)!==to.slice(0,7))fail('请选择同一个月的费用期间');return {rows:await storeCostSources(db,from,to),shops:await qianyiShopDirectory(db,{day:to}),actorId:a.id};}
export async function mutateStoreCosts(db,a,p,adImport=null){
 await assertWritable(db);const version=await financeClock(db);await access(db,a);
 if(!['costStatementSave','costStatementReview','costStatementVoid'].includes(p.action))fail('费用动作无效');
 const old=p.key?await db.prepare('SELECT * FROM store_cost_statements WHERE statement_key=? ORDER BY revision DESC LIMIT 1').bind(p.key).first():null;
 if((p.key&&!old)||Number(p.revision)!==(old?.revision||0))fail('费用版本已变化，请刷新',409);
 const evidence=text(p.evidence,'原单或分摊依据 / 复核意见',1000),now=new Date().toISOString();let next;
 if(p.action==='costStatementSave'){
  if(p.confirmed!==true)fail('请确认这是该店铺在此期间的实际消耗合计');
  const from=date(p.from),to=date(p.to);if(to<from||to>=today()||from.slice(0,7)!==to.slice(0,7))fail('费用期间须在同月且为已结束的完整日');
  if(!Object.hasOwn(storeCostLabels,p.category))fail('请选择费用类型');
  const shop=await db.prepare('SELECT * FROM qianyi_shops WHERE id=?').bind(p.shopId).first();if(!shop)fail('店铺不存在');
  const currency=text(p.currency,'原币',3).toUpperCase();if(!['CNY','USD','IDR','MYR','PHP','THB','VND'].includes(currency))fail('币种无效');
  if(old&&(old.shop_id!==shop.id||old.category!==p.category||old.from_date!==from||old.to_date!==to))fail('修订须保留原店铺、费用类型和期间；改范围请先作废原记录');
  const amount=cents(number(p.amount,'实际费用'));
  if(old?.status==='void')fail('已作废记录不可修订，请新建');
  const overlap=await rows(db,latest+" AND c.shop_id=? AND c.category=? AND c.status<>'void' AND c.from_date<=? AND c.to_date>=? AND c.statement_key<>?",[shop.id,p.category,to,from,old?.statement_key||'']);
  if(overlap.length)fail('该店铺此费用已有重叠期间，请修订原记录，避免重复计入');
  next={shop_id:shop.id,category:p.category,from_date:from,to_date:to,currency,amount_minor:amount,status:'pending',source_reference:text(p.reference,'账单或消耗报表编号',240),writer_id:a.id,reviewer_id:null};
 }else{
  if(!old||old.status==='void')fail('记录不存在或已作废',409);
  if(p.action==='costStatementReview'&&(old.status!=='pending'||old.writer_id===a.id))fail('待复核费用须由另一位财务或管理员复核');
  next={...old,status:p.action==='costStatementReview'?'reviewed':'void',reviewer_id:p.action==='costStatementReview'?a.id:old.reviewer_id};
 }
 await assertFinanceOpen(db,next.from_date);const fg=financeGuardSql(version),key=old?.statement_key||adImport?.operationId||crypto.randomUUID(),revision=(old?.revision||0)+1;
 // This server-only context is separate from the user-editable cost form.
 if(adImport){
  const {shop}=adImport;
  if(old||next.category!=='ads'||shop.id!==next.shop_id||shop.channel!=='Shopee'||shop.currency!==next.currency)fail('广告店铺或原币不匹配',409);
  const guard=shopGuard(shop);
  fg.sql+=' AND '+guard.sql+' AND EXISTS(SELECT 1 FROM qianyi_shops WHERE id=? AND currency=?)'+
   " AND NOT EXISTS("+latest+" AND c.category='ads' AND c.source_reference=? AND c.status<>'void')";
  fg.args.push(...guard.args,shop.id,shop.currency,next.source_reference);
 }
 await atomicBatch(db,[guardStatement(db,a,'store.cost.statement',fg.sql+" AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?) AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters') AND (SELECT COALESCE(MAX(revision),0) FROM store_cost_statements WHERE statement_key=?)=?",[...fg.args,a.id,a.role,a.role,a.id,key,old?.revision||0]),db.prepare('INSERT INTO store_cost_statements VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),key,revision,next.shop_id,next.category,next.from_date,next.to_date,next.currency,next.amount_minor,next.status,next.source_reference,evidence,next.writer_id,next.reviewer_id,a.id,now)]);
 return {ok:true,key,revision};
}
