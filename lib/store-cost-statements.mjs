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
function period(p){
 if(typeof p.from!=='string'||typeof p.to!=='string')fail('请填写费用起止日期');
 const from=date(p.from),to=date(p.to);
 if(to<from||to>=today()||from.slice(0,7)!==to.slice(0,7))fail('费用期间须在同月且为已结束的完整日');
 return {from,to};
}
function pending(a,p,shop,old){
 if(p.confirmed!==true)fail('请确认这是该店铺在此期间的实际消耗合计');
 const {from,to}=period(p);
 if(!Object.hasOwn(storeCostLabels,p.category))fail('请选择费用类型');
 if(!shop)fail('店铺不存在');
 const currency=text(p.currency,'原币',3).toUpperCase();
 if(!['CNY','USD','IDR','MYR','PHP','THB','VND'].includes(currency))fail('币种无效');
 if(old&&(old.shop_id!==shop.id||old.category!==p.category||old.from_date!==from||old.to_date!==to))fail('修订须保留原店铺、费用类型和期间；改范围请先作废原记录');
 if(old?.status==='void')fail('已作废记录不可修订，请新建');
 return {shop_id:shop.id,category:p.category,from_date:from,to_date:to,currency,
  amount_minor:cents(number(p.amount,'实际费用')),status:'pending',source_reference:text(p.reference,'账单或消耗报表编号',240),
  writer_id:a.id,reviewer_id:null};
}
function decision(a,old,review){
 if(!old||old.status==='void')fail('记录不存在或已作废',409);
 if(review&&(old.status!=='pending'||old.writer_id===a.id))fail('待复核费用须由另一位财务或管理员复核');
 return {...old,status:review?'reviewed':'void',reviewer_id:review?a.id:old.reviewer_id};
}
function verifyRevision(p,old){
 if((p.key&&!old)||Number(p.revision)!==(old?.revision||0))fail('费用版本已变化，请刷新',409);
}
function costGuard(db,a,fg){
 return guardStatement(db,a,'store.cost.statement',fg.sql+
  " AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?)"+
  " AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters')",
  [...fg.args,a.id,a.role,a.role,a.id]);
}
function insert(db,a,{key,revision,next,evidence},now){
 return db.prepare('INSERT INTO store_cost_statements VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .bind(crypto.randomUUID(),key,revision,next.shop_id,next.category,next.from_date,next.to_date,next.currency,
   next.amount_minor,next.status,next.source_reference,evidence,next.writer_id,next.reviewer_id,a.id,now);
}

function requiredString(v,label,max){
 if(typeof v!=='string')fail(label+'须为文本');
 return text(v,label,max);
}
function batchAd(a,item,shops,existing){
 const shopId=requiredString(item.shopId,'店铺 ID',240);
 if(item.category!==undefined&&item.category!=='ads')fail('批量导入仅支持广告实际消耗');
 if(typeof item.amount!=='string'||!/^\d+(\.\d{1,2})?$/.test(item.amount))
  fail('广告实际消耗须明确填写非负金额，最多两位小数');
 const next=pending(a,{from:item.from,to:item.to,confirmed:true,category:'ads',amount:item.amount,
  currency:requiredString(item.currency,'原币',3),reference:requiredString(item.reference,'账单或消耗报表编号',240)},shops.get(shopId));
 const sameShop=existing.filter(s=>s.shop_id===shopId);
 if(sameShop.some(s=>s.source_reference===next.source_reference))fail('该店铺的广告报表编号已使用，请核对原单');
 if(sameShop.some(s=>s.from_date<=next.to_date&&s.to_date>=next.from_date))fail('该店铺广告费用期间重叠，请核对原单');
 existing.push(next);
 return {key:crypto.randomUUID(),revision:1,next,evidence:requiredString(item.evidence,'原单或分摊依据',1000)};
}
async function batchCosts(db,a,p,version){
 const ads=p.action==='costStatementBatchAds';
 if(!Array.isArray(p.items)||!p.items.length||p.items.length>50)fail('每批须提交 1 至 50 条店铺费用');
 if(p.confirmed!==true)fail('请确认已逐项核对所选店铺费用');
 const {from,to}=period(p);
 await assertFinanceOpen(db,from);
 const evidence=ads?null:requiredString(p.evidence,'复核意见',1000);
 const ids=JSON.stringify(p.items.map(item=>{
  const id=ads?item?.shopId:item?.key;
  return typeof id==='string'?id.trim():null;
 }));
 const shops=new Map(),existing=[],reviews=new Map();
 if(ads){
  for(const shop of await rows(db,'SELECT id FROM qianyi_shops WHERE id IN (SELECT value FROM json_each(?))',[ids]))shops.set(shop.id,shop);
  const refs=JSON.stringify(p.items.map(item=>typeof item?.reference==='string'?item.reference.trim():null));
  existing.push(...await rows(db,latest+" AND c.category='ads' AND c.status<>'void' AND c.shop_id IN (SELECT value FROM json_each(?))"+
   " AND ((c.from_date<=? AND c.to_date>=?) OR c.source_reference IN (SELECT value FROM json_each(?)))",[ids,to,from,refs]));
 }else{
  for(const row of await rows(db,latest+' AND c.statement_key IN (SELECT value FROM json_each(?))',[ids]))reviews.set(row.statement_key,row);
 }
 const seen=new Set();
 const writes=p.items.map((item,i)=>{
  try{
   if(!item||typeof item!=='object'||Array.isArray(item))fail('请检查费用行格式');
   let write;
   if(ads)write=batchAd(a,item,shops,existing);
   else{
    const key=requiredString(item.key,'费用记录编号',240);
    if(seen.has(key))fail('同一条费用不可重复复核');
    seen.add(key);
    if(!Number.isSafeInteger(item.revision)||item.revision<1)fail('请提供待复核费用的有效版本');
    const old=reviews.get(key);
    verifyRevision(item,old);
    write={key,revision:old.revision+1,next:decision(a,old,true),evidence};
   }
   if(write.next.from_date<from||write.next.to_date>to)fail('费用日期须在所选期间内');
   return write;
  }catch(e){
   if(e.status)fail('第 '+(i+1)+' 条，'+e.message,e.status);
   throw e;
  }
 });
 // Every cost insert advances finance_clock. Validate the entire read set
 // once before the first insert in the same transaction, never per row.
 const fg=financeGuardSql(version),now=new Date().toISOString();
 await atomicBatch(db,[costGuard(db,a,fg),...writes.map(w=>insert(db,a,w,now))]);
 return {ok:true,count:writes.length};
}

export async function mutateStoreCosts(db,a,p,adImport=null){
 await assertWritable(db);const version=await financeClock(db);await access(db,a);
 if(!adImport&&['costStatementBatchReview','costStatementBatchAds'].includes(p.action))return batchCosts(db,a,p,version);
 if(!['costStatementSave','costStatementReview','costStatementVoid'].includes(p.action))fail('费用动作无效');
 const old=p.key?await db.prepare('SELECT * FROM store_cost_statements WHERE statement_key=? ORDER BY revision DESC LIMIT 1').bind(p.key).first():null;
 verifyRevision(p,old);
 const evidence=text(p.evidence,'原单或分摊依据 / 复核意见',1000);
 let next;
 if(p.action==='costStatementSave'){
  const shop=await db.prepare('SELECT id FROM qianyi_shops WHERE id=?').bind(p.shopId).first();
  next=pending(a,p,shop,old);
  const overlap=await rows(db,latest+" AND c.shop_id=? AND c.category=? AND c.status<>'void' AND c.from_date<=? AND c.to_date>=? AND c.statement_key<>?",[shop.id,p.category,next.to_date,next.from_date,old?.statement_key||'']);
  if(overlap.length)fail('该店铺此费用已有重叠期间，请修订原记录，避免重复计入');
 }else next=decision(a,old,p.action==='costStatementReview');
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
 fg.sql+=' AND (SELECT COALESCE(MAX(revision),0) FROM store_cost_statements WHERE statement_key=?)=?';
 fg.args.push(key,old?.revision||0);
 await atomicBatch(db,[costGuard(db,a,fg),insert(db,a,{key,revision,next,evidence},new Date().toISOString())]);
 return {ok:true,key,revision};
}
