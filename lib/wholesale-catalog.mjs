import {currentInventory,freshQuotaTime} from './qianyi-inventory-view.mjs';
import {isDispatchCoordinator} from './execution-access.mjs';
import {financialRates,financeClock,financeGuardSql} from './finance-periods.mjs';
import {financeMode} from './finance-scope.mjs';
import {hasPermission} from './permissions.mjs';
import {appendConvertedPrice,bindQuoteBase,currentPriceSql,currentWholesaleFx,fxColumns,fxGuard,fxJoin,jakartaDay,quoteBase,syncWholesaleFx} from './wholesale-fx.mjs';
import {variantCostComparison,convertCnyQuote,markedPrice,wholesaleVariantColor,wholesaleVariantKey} from './wholesale-price-model.mjs';

export class CatalogError extends Error { constructor(message,status=400){super(message);this.status=status;} }
const fail=(message,status=400)=>{throw new CatalogError(message,status);};
const all=async(db,sql,args=[]) => {const r=await db.prepare(sql).bind(...args).all();if(r.success===false)throw Error('Catalog query failed');return r.results||[];};
const day=()=>jakartaDay();
export const canManagePrices=actor=>['管理员','财务'].includes(actor.role);
const priceManagerGuard="EXISTS(SELECT 1 FROM users WHERE id=? AND role=? AND active=1 AND NOT EXISTS(SELECT 1 FROM finance_access_modes m WHERE m.user_id=users.id AND m.mode='scoped'))";
export const latestPrices=db=>all(db,'SELECT p.*'+currentPriceSql);
const managerPrices=db=>all(db,'SELECT p.*,'+fxColumns+currentPriceSql+fxJoin+' ORDER BY p.sku');
async function requirePriceManager(db,actor){
 if(!canManagePrices(actor)||await financeMode(db,actor)!=='headquarters'||
    !await db.prepare('SELECT 1 WHERE '+priceManagerGuard).bind(actor.id,actor.role).first())fail('仅管理员和财务可维护批发报价',403);
}
export async function readPriceHistory(db,actor,sku,before){
 await requirePriceManager(db,actor);
 if(!sku||!Number.isSafeInteger(before)||before<=0)fail('请核对商品及报价版本');
 return all(db,'SELECT p.*,'+fxColumns+' FROM wholesale_prices p'+fxJoin+
  ' WHERE p.sku=? AND p.version<? ORDER BY p.version DESC LIMIT 30',[sku,before]);
}
const minor=(value,label)=>{
 if(!/^\d+(\.\d{1,2})?$/.test(String(value??'')))fail(`${label}：请输入金额，未发生请明确填0`);
 const n=Math.round(Number(value)*100);if(!Number.isSafeInteger(n)||n<0||n>1e12)fail('成本或加成率超出允许范围');return n;
};
const money=value=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<=0||n>1e12)fail('报价须为有效的正整数IDR');return n;};
const clean=(value,max)=>String(value??'').trim().slice(0,max);
export {markedPrice} from './wholesale-price-model.mjs';
// valid_until is shared with immutable, date-based historical quotes.
const indefinite='9999-12-31';
export function publicPrice(p,today=day()){
 if(!p)return {version:0,status:'unpriced',standardPrice:null,minimumPrice:null,validUntil:null};
 const status=p.status==='withdrawn'?'withdrawn':p.valid_until<today?'expired':'published';
 return {version:p.version,status,standardPrice:status==='published'?p.standard_price:null,minimumPrice:status==='published'?p.minimum_price:null,validUntil:p.valid_until===indefinite?null:p.valid_until,longTerm:p.valid_until===indefinite,updatedAt:p.created_at};
}
// Resolve only the authorization for this particular line, including for
// reviewers who cannot read other customers' special-price requests.
const specialForItem=`EXISTS(
 SELECT 1 FROM wholesale_price_requests r WHERE r.id=i.price_request_id
 AND r.status='approved' AND r.used_order_id=o.id AND r.customer_id=o.customer_id
 AND r.sku=i.sku AND r.qty>=i.qty AND r.approved_price=i.unit_price AND r.valid_until>=?)`;

// The same live assessment feeds the work queue, order details and final
// approval. Never change a negotiated price when finance publishes a quote.
export function pendingOrderPriceSql(orderScope){
 return `SELECT o.id order_id,i.id item_id,i.sku,i.unit_price,i.qty,
   p.version,p.status,p.valid_until,p.standard_price,p.minimum_price,p.created_at,
   ${specialForItem} special
  FROM wholesale_orders o JOIN wholesale_order_items i ON i.order_id=o.id
  LEFT JOIN wholesale_prices p ON p.sku=i.sku AND p.version=(
   SELECT MAX(x.version) FROM wholesale_prices x WHERE x.sku=i.sku)
  WHERE o.status='pending' AND o.pricing_policy_version=1 AND (${orderScope})`;
}
export async function pendingOrderPrices(db,scope,today=day()){
 const items=await all(db,pendingOrderPriceSql(scope.sql),[today,...scope.args]);
 return assessPendingOrderPrices(items,today);
}
export function assessPendingOrderPrices(items,today){
 return items.map(item=>{
   const quote=item.version?item:null;
   const review=priceAssessment(item,quote,today);
   if(item.special){review.exception=false;review.specialApproved=true;}
   return {order_id:item.order_id,itemId:item.item_id,qty:item.qty,quote,review,
    needsPricing:!item.special&&review.status!=='published'};
 });
}
// A warehouse balance or an imported SKU alone does not make a wholesale listing.
// Legacy valid quotes remain sellable. Expired imports require explicit listing
// or actual demand. Approved special prices are separate, customer-bound quotes.
async function catalogScope(db,today){
 const records=await all(db,`WITH demand AS (
  SELECT sku FROM wholesale_price_requests WHERE status='pending'
  UNION
  SELECT i.sku FROM wholesale_order_items i JOIN wholesale_orders o ON o.id=i.order_id
  WHERE o.status='pending' AND o.pricing_policy_version=1 AND NOT ${specialForItem}
 )
 SELECT s.sku,s.name,c.listed,c.version AS scopeVersion,d.sku IS NOT NULL AS demand
 FROM sku_settings s LEFT JOIN demand d ON d.sku=s.sku
 LEFT JOIN wholesale_catalog_scope c ON c.sku=s.sku AND c.version=(
 SELECT MAX(version) FROM wholesale_catalog_scope v WHERE v.sku=s.sku)
 ORDER BY s.sku`,[today]);
 return records;
}
function pricingPolicy(record,price){
 const active=Boolean(record.listed)||price.status==='published',demand=Boolean(record.demand);
 return {active,demand,scopeVersion:record.scopeVersion||0,needsPricing:(active||demand)&&price.status!=='published'};
}
export async function wholesalePricingQueue(db,today=day()){
 const [records,prices]=await Promise.all([catalogScope(db,today),latestPrices(db)]);
 const lookup=new Map(prices.map(p=>[p.sku,p]));
 return records.flatMap(r=>{
  const price=publicPrice(lookup.get(r.sku),today),policy=pricingPolicy(r,price);
  return price.status==='published'||(price.status==='withdrawn'&&!policy.needsPricing)?[]:
   [{sku:r.sku,status:price.status,version:price.version,...policy}];
 });
}
export function stockForSku(stock,sku,now=Date.now()){
 const channels=['TikTok','Shopee'].map(channel=>stock.find(r=>r.site==='印尼'&&r.channel===channel&&r.sku===sku));
 const known=channels.every(r=>r&&r.quotaKnown!==false&&(r.stockSource!=='qianyi'||freshQuotaTime(r.sourceSeenAt,now))),bad=channels.some(r=>r&&(!Number.isSafeInteger(r.qty)||!Number.isSafeInteger(r.reserved_qty)||r.qty<0||r.reserved_qty<0||r.reserved_qty>r.qty));
 const sum=key=>channels.reduce((n,r)=>n+(r?Number(r[key]||0):0),0);
 const limit=channels[0]?.stockSource==='qianyi'?channels[0].physicalAvailable:sum('qty');
 return {stockStatus:!known?'unknown':bad?'anomaly':'ready',onHand:known?sum('qty'):null,reserved:known?sum('reserved_qty'):null,available:known&&!bad?Math.max(0,Math.min(limit,sum('qty'))-sum('reserved_qty')):null,pending:known?sum('pending_shelf_qty'):null,quarantine:known?sum('quarantine_qty'):null};
}
export async function quoteCostSources(db){
 const [products,tickets,rates]=await Promise.all([
  all(db,"SELECT * FROM product_cost_versions WHERE site='印尼' AND effective_date<=? ORDER BY effective_date DESC,version DESC",[day()]),
  all(db,"SELECT id,revision,data_json FROM cost_records c WHERE kind='ticket' AND site='印尼' AND business_date<=? AND revision=(SELECT MAX(x.revision) FROM cost_records x WHERE x.kind=c.kind AND x.business_key=c.business_key)",[day()]),
  financialRates(db,day().slice(0,7))
 ]);
 return {products,tickets:tickets.map(t=>({...t,skus:new Set(JSON.parse(t.data_json).lines.map(l=>l.sku))})),rate:rates.IDR};
}
export function quoteCostBasis(sources,sku){
 const p=sources.products.find(p=>p.sku===sku),rate=sources.rate,tickets=sources.tickets.filter(t=>t.skus.has(sku));
 return {productId:p?.id||null,productVersion:p?.version||null,basis:p?.basis||null,unitCny:p?.total==null?null:p.total/10000,fxId:rate?.id||null,idrPerCny:rate?1/rate.rate:null,referenceUnitIdr:p?.total!=null&&rate?Math.round(p.total/10000/rate.rate):null,tickets:tickets.map(t=>({id:t.id,revision:t.revision})).sort((a,b)=>a.id.localeCompare(b.id))};
}
const landedFields=['purchase_minor','freight_minor','tax_minor','inbound_minor'];
function landedTotal(row){
 if(!row||!landedFields.every(field=>Number.isSafeInteger(row[field])&&row[field]>=0))return null;
 const sum=landedFields.reduce((n,field)=>n+row[field],0);
 return sum>0&&Number.isSafeInteger(sum)?sum:null;
}
// A quote version pins all four cost fields. The product reference can
// change independently while the finance user is reviewing other colours.
function variantCost(row,current){
 const totalMinor=landedTotal(row),{unitCny,basis,productVersion}=current;
 const needsReview=!!row&&JSON.stringify(JSON.parse(row.cost_basis_json||'{}'))!==JSON.stringify(current);
 // Even if a prior change already set needsReview, reject an additional
 // change to the monthly rate or an invoice during confirmation.
 const token=JSON.stringify([row?.version||0,totalMinor,current.productId,productVersion,basis,unitCny,
  current.fxId,current.idrPerCny,current.tickets.map(t=>[t.id,t.revision]),needsReview]);
 return {totalMinor,unitCny,basis,needsReview,token};
}
export async function readCatalog(db,actor,stock){
 if((!hasPermission(actor.role,'wholesale.read')&&!isDispatchCoordinator(actor))||(actor.role==='运营'&&actor.site!=='印尼'))fail('当前账号无权查看印尼批发目录',403);
 const today=day(),manager=canManagePrices(actor)&&await financeMode(db,actor)==='headquarters';
 const [skus,prices,fx]=await Promise.all([catalogScope(db,today),manager?managerPrices(db):latestPrices(db),manager?currentWholesaleFx(db):null]);
 stock??=await all(db,"SELECT site,channel,sku,qty,reserved_qty,pending_shelf_qty,quarantine_qty,updated_at FROM inventory_balances WHERE site='印尼' AND channel IN ('TikTok','Shopee')");
 stock=await currentInventory(db,stock);
 const incoming=await all(db,"SELECT i.sku,SUM(MAX(0,i.qty-i.received_qty)) qty FROM transport_leg_items i JOIN transport_legs l ON l.id=i.leg_id WHERE l.site='印尼' AND l.channel IN ('TikTok','Shopee') AND l.stage IN ('sea_freight','port_arrived','customs_clearance','last_mile_delivery','awaiting_receipt') GROUP BY i.sku");
 const sources=manager?await quoteCostSources(db):null;const costBases=sources?Object.fromEntries(skus.map(s=>[s.sku,quoteCostBasis(sources,s.sku)])):null;
 const lookup=new Map(prices.map(p=>[p.sku,p]));
 const products=skus.map(s=>{
  const row=lookup.get(s.sku),price=publicPrice(row,today),policy=pricingPolicy(s,price);
  const fxBase=manager?quoteBase(row):null;
  let fxIssue=false;
  if(fxBase&&fx&&price.status==='published'){
   try{const expected=convertCnyQuote(fxBase.standardCny,fxBase.minimumCny,fx.rate);
    fxIssue=expected.standardPrice!==price.standardPrice||expected.minimumPrice!==price.minimumPrice;
   }catch{fxIssue=true;}
  }
  return {sku:s.sku,name:s.name,price,...stockForSku(stock,s.sku),incoming:incoming.find(i=>i.sku===s.sku)?.qty||0,
   active:policy.active,...(manager?{...policy,variantKey:wholesaleVariantKey(s),variantColor:wholesaleVariantColor(s),
    variantCost:variantCost(row,costBases[s.sku]),fxBase,fxIssue}:{})};
 });
 const totals=products.reduce((a,p)=>{if(p.stockStatus==='ready'){a.available+=p.available;a.stocked+=Number(p.available>0);}else a.unverified++;if(p.price.status==='published')a.priced++;a.incoming+=p.incoming;return a;},{available:0,stocked:0,unverified:0,priced:0,incoming:0});
 // Avoid sending years of daily price changes with every 15-second refresh.
 const priceHistory=manager?prices.map(p=>{
  const costBasis=JSON.parse(p.cost_basis_json||'{}');
  return {...p,costBasis,costNeedsReview:JSON.stringify(costBasis)!==JSON.stringify(costBases[p.sku])};
 }):null;
 return {products,totals,canManage:manager,asOf:new Date().toISOString(),...(manager?{costBases,priceHistory,fx}:{})};
}
async function checkedDay(db,p){
 const fx=await currentWholesaleFx(db);
 if(!fx||fx.day!==p.fxDay||fx.rate!==p.fxRate||fx.effectiveAt!==p.fxEffectiveAt)fail('本小时汇率未就绪或预览已过期，请重新获取并核对',409);
 return fx;
}
function converted(p,fx){
 try{return convertCnyQuote(p.standardCny,p.minimumCny,fx.rate);}
 catch(error){fail(error.message);}
}
async function publishBatch(db,actor,p,reason,commit){
 if(!Array.isArray(p.rows)||!p.rows.length||p.rows.length>300||p.confirmed!==true)fail('请确认本批人民币报价，每批最多 300 款');
 const fx=await checkedDay(db,p),prices=new Map((await managerPrices(db)).map(r=>[r.sku,r]));
 const seen=new Set(),statements=[],now=new Date().toISOString();
 for(const input of p.rows){
  const prior=prices.get(input?.sku);
  if(!prior||seen.has(prior.sku)||publicPrice(prior,fx.day).status!=='published')fail('请核对重复、未核价或已失效的商品');
  if(input.priceVersion!==prior.version)fail('报价版本已变化，请刷新后核对',409);
  seen.add(prior.sku);
  const pricesIdr=converted(input,fx);
  statements.push(...appendConvertedPrice(db,prior,input,pricesIdr,fx,actor,reason,now));
 }
 return commit(db,actor,p,p.operationId,statements,priceManagerGuard+" AND "+fxGuard,[actor.id,actor.role,fx.day,fx.effectiveAt,fx.nextUpdateAt]);
}
function verifiedCost(p){
  const purchase_minor=minor(p.purchaseCost,'采购成本'),freight_minor=minor(p.freightCost,'海运成本'),tax_minor=minor(p.taxCost,'税费'),inbound_minor=minor(p.inboundCost,'入仓费用');
  const cost=purchase_minor+freight_minor+tax_minor+inbound_minor;if(cost<=0||cost>1e12)fail('到仓单位成本须大于0');
 const cost_reference=clean(p.costReference,600);if(cost_reference.length<4)fail('请填写成本凭据或核价单编号');
 return {purchase_minor,freight_minor,tax_minor,inbound_minor,cost_reference};
}
function publishedValues(p){
 if(p.costConfirmed!==true)fail('请确认成本已核实且各项费用没有遗漏');
 const evidence=verifiedCost(p),cost=landedTotal(evidence);
  const standard_markup_bp=minor(p.standardMarkup,'标准加成率'),minimum_markup_bp=minor(p.minimumMarkup,'最低加成率'),rounding=Number(p.rounding);
  if(standard_markup_bp>100000||minimum_markup_bp>standard_markup_bp||![1,100,500,1000].includes(rounding))fail('请核对加成率与报价取整规则');
  const standard_price=p.standardPrice===''||p.standardPrice==null?markedPrice(cost,standard_markup_bp,rounding):money(p.standardPrice),minimum_price=p.minimumPrice===''||p.minimumPrice==null?markedPrice(cost,minimum_markup_bp,rounding):money(p.minimumPrice);
  if(minimum_price>standard_price)fail('最低报价不能高于标准报价');
  const valid_until=p.longTerm===true?indefinite:String(p.validUntil||'');if((p.longTerm!==true&&valid_until===indefinite)||!/^\d{4}-\d{2}-\d{2}$/.test(valid_until)||!Number.isFinite(Date.parse(valid_until))||new Date(valid_until).toISOString().slice(0,10)!==valid_until||valid_until<day())fail('请选择有效的报价截止日期');
 return {status:'published',...evidence,standard_markup_bp,minimum_markup_bp,rounding,standard_price,minimum_price,valid_until};
}
// Sharing prices does not re-certify another SKU's historical cost basis.
// First-time colours can provide their own costs or explicitly attest that
// the entered costs and invoice apply to them too.
function variantValues({payload,input,anchorCost,previous,reference,values,record}){
 const targetCost=variantCost(previous,reference);
 const {costStatus:status,cnyStatus}=variantCostComparison(anchorCost,targetCost,landedTotal(values));
 if(payload.costToken!==anchorCost.token||input.costToken!==targetCost.token||input.costStatus!==status)
  fail('成本资料已变化，请重新打开维护报价',409);
 const price=publicPrice(previous);
 if((cnyStatus!=='same'||status!=='same'||price.status!=='published'||!pricingPolicy(record,price).active)
   &&payload.variantsConfirmed!==true)fail('请确认所选颜色的成本差异和报价范围');
 if(targetCost.totalMinor){
  if(input.ownCost!==undefined)fail('已有成本记录的颜色请单独维护成本');
  const fields=[...landedFields,'cost_reference','cost_basis_json','standard_markup_bp','minimum_markup_bp'];
  return {...values,...Object.fromEntries(fields.map(k=>[k,previous[k]]))};
 }
 if(!input.ownCost&&status==='different')fail('请为成本不同的新颜色填写独立成本和凭据');
 return {...values,...(input.ownCost?verifiedCost(input.ownCost):{}),cost_basis_json:JSON.stringify(reference)};
}
const priceFields=['status','purchase_minor','freight_minor','tax_minor','inbound_minor','standard_markup_bp','minimum_markup_bp','rounding','standard_price','minimum_price','valid_until','cost_reference','cost_basis_json'];
export async function managePrice(db,actor,p,commit){
 await requirePriceManager(db,actor);
 if(p.action==='priceFxRefresh'){
  const {fx,changed,reused}=await syncWholesaleFx(db,{actor});
  if(!fx)fail('暂未取得本小时有效汇率，已保留原报价，稍后自动重试',503);
  return {ok:true,id:fx.effectiveAt,changed,reused};
 }
 const sku=clean(p.sku,100),reason=clean(p.reason,600),publishing=p.action==='pricePublish';
 if(reason.length<4)fail('请填写核价或调整依据，至少4个字');
 if(p.action==='priceFxBatch')return publishBatch(db,actor,p,reason,commit);
 if(publishing&&p.priceCurrency!==undefined&&!['IDR','CNY'].includes(p.priceCurrency))fail('请核对报价币种');
 const fx=publishing&&p.priceCurrency==='CNY'?await checkedDay(db,p):null;
 if(p.action==='priceScope'&&typeof p.listed!=='boolean')fail('请确认是否纳入批发目录');
 if(p.variants!==undefined&&(!publishing||!Array.isArray(p.variants)||p.variants.length>99))fail('每批最多发布100个同款 SKU');
 const inputs=[{sku,priceVersion:p.priceVersion,scopeVersion:p.scopeVersion},...(p.variants||[])];
 const sourceVersion=await financeClock(db),[records,prices,sources]=await Promise.all([catalogScope(db,day()),managerPrices(db),publishing?quoteCostSources(db):null]);
 const catalog=new Map(records.map(r=>[r.sku,r])),lookup=new Map(prices.map(r=>[r.sku,r])),seenColors=new Set();
 const anchor=catalog.get(sku)||catalog.get(sku.toUpperCase());
 if(!anchor)fail('请先建立有效SKU档案');
 const key=wholesaleVariantKey(anchor),values=publishing?publishedValues(fx?{...p,...converted(p,fx),rounding:100}:p):null;
 const statements=[],guard=financeGuardSql(sourceVersion),guards=[guard.sql,priceManagerGuard],args=[...guard.args,actor.id,actor.role],now=new Date().toISOString();
 if(fx){guards.push(fxGuard);args.push(fx.day,fx.effectiveAt,fx.nextUpdateAt);}
 const anchorBasis=publishing?quoteCostBasis(sources,anchor.sku):null;
 const anchorCost=inputs.length>1?variantCost(lookup.get(anchor.sku),anchorBasis):null;
 let firstId='';
 for(const input of inputs){
  const record=input===inputs[0]?anchor:catalog.get(input?.sku);
  const color=wholesaleVariantColor(record);
  if(!record||seenColors.has(color)||record!==anchor&&(!key||wholesaleVariantKey(record)!==key))fail('请选择同款同规格的其他颜色，不能重复选择');
  const code=record.sku,previous=lookup.get(code),version=previous?.version||0,scopeVersion=record.scopeVersion||0;
  seenColors.add(color);
  if(Number(input.priceVersion)!==version)fail('报价版本已变化，请刷新后核对',409);
  if(publishing&&previous?.fx_day&&!fx&&p.priceCurrency!=='IDR')fail('请明确选择人民币自动换算或固定印尼盾报价');
  if((input.scopeVersion!==undefined||p.action==='priceScope'||inputs.length>1||record.listed===0&&previous?.status!=='withdrawn')&&Number(input.scopeVersion)!==scopeVersion)fail('批发目录已变化，请刷新后核对',409);
  guards.push('COALESCE((SELECT MAX(version) FROM wholesale_prices WHERE sku=?),0)=? AND COALESCE((SELECT MAX(version) FROM wholesale_catalog_scope WHERE sku=?),0)=? AND EXISTS(SELECT 1 FROM sku_settings WHERE sku=?)');
  args.push(code,version,code,scopeVersion,code);
  const listed=publishing||p.action==='priceScope'&&p.listed;
  if(p.action==='priceScope'){
   if(publicPrice(previous).status==='published')fail('请先停用有效报价');
   if(Boolean(record.listed)===listed)fail('商品目录状态未变化');
   firstId=code;
  }else{
   if(!publishing&&(!previous||previous.status==='withdrawn'))fail('没有可停用的报价');
   const next=!publishing?{...previous,status:'withdrawn'}:record===anchor
    ?{...values,cost_basis_json:JSON.stringify(anchorBasis)}
    :variantValues({payload:p,input,anchorCost,previous,reference:quoteCostBasis(sources,code),values,record});
   const id='whprice_'+crypto.randomUUID();
   firstId||=id;
   statements.push(db.prepare(`INSERT INTO wholesale_prices(id,sku,version,${priceFields.join(',')},reason,actor_id,actor_name,created_at) VALUES (${Array(20).fill('?').join(',')})`).bind(id,code,version+1,...priceFields.map(k=>next[k]),reason,actor.id,actor.name,now));
   if(fx)statements.push(bindQuoteBase(db,id,fx.effectiveAt,p.standardCny,p.minimumCny));
  }
  if(record.listed!==Number(listed))statements.push(db.prepare('INSERT INTO wholesale_catalog_scope(sku,version,listed,reason,actor_id,created_at) VALUES(?,?,?,?,?,?)').bind(code,scopeVersion+1,Number(listed),reason,actor.id,now));
 }
 return commit(db,actor,p,firstId,statements,guards.join(' AND '),args);
}
export function priceAssessment(item,p,today=day()){
 const price=publicPrice(p,today),unitPrice=Number(item.unit_price??item.price);
 return {sku:item.sku,...price,unitPrice,exception:price.status!=='published'||unitPrice<price.minimumPrice};
}
export function priceSnapshot(db,actor,orderId,item,phase,p,reason='',special=false){
 const a=priceAssessment(item,p);
 const status=special?'special_approved':phase==='request'&&a.status!=='published'?'pending_pricing':a.exception?'exception':'within_range';
 return db.prepare('INSERT INTO wholesale_price_snapshots(id,order_id,item_id,phase,sku,price_version,standard_price,minimum_price,unit_price,status,reason,actor_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').bind('whps_'+crypto.randomUUID(),orderId,item.id,phase,item.sku,a.version,a.standardPrice,a.minimumPrice,a.unitPrice,status,reason,actor.id,new Date().toISOString());
}

export async function readPriceRequests(db,actor){
 const manager=canManagePrices(actor);
 if(!manager&&!hasPermission(actor.role,'wholesale.create'))return [];
 return all(db,`SELECT r.*,c.name customer_name,u.name sales_name,s.name product_name FROM wholesale_price_requests r JOIN wholesale_customers c ON c.id=r.customer_id JOIN users u ON u.id=r.sales_user_id JOIN sku_settings s ON s.sku=r.sku ${manager?'':'WHERE r.sales_user_id=?'} ORDER BY r.created_at DESC`,manager?[]:[actor.id]);
}
export async function managePriceRequest(db,actor,p,commit){
 const now=new Date().toISOString();
 if(p.action==='priceRequestCreate'){
  if(!hasPermission(actor.role,'wholesale.create'))fail('当前账号无权申请特批价格',403);
  const customer=await db.prepare('SELECT * FROM wholesale_customers WHERE id=? AND active=1').bind(p.customerId||'').first();
  if(!customer||(actor.role!=='管理员'&&customer.sales_user_id!==actor.id))fail('请选择本人负责的有效客户',403);
  const raw=clean(p.sku,100),setting=await db.prepare('SELECT sku FROM sku_settings WHERE sku IN (?,?) ORDER BY sku=? DESC LIMIT 1').bind(raw,raw.toUpperCase(),raw).first();if(!setting)fail('请先建立有效SKU档案');
  const sku=setting.sku;
  const qty=money(p.qty),price=money(p.unitPrice),reason=clean(p.reason,600);if(reason.length<4)fail('请填写申请依据，至少4个字');
  const quote=(await latestPrices(db)).find(q=>q.sku===sku),id='whpr_'+crypto.randomUUID();
  return commit(db,actor,p,id,[db.prepare('INSERT INTO wholesale_price_requests(id,customer_id,sales_user_id,sku,qty,requested_price,requested_reason,source_version,created_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,customer.id,actor.id,sku,qty,price,reason,quote?.version||0,now)],'EXISTS (SELECT 1 FROM wholesale_customers WHERE id=? AND active=1 AND version=?)',[customer.id,customer.version]);
 }
 if(actor.role!=='管理员')fail('特批价格申请仅由管理员审批',403);
 const r=await db.prepare('SELECT * FROM wholesale_price_requests WHERE id=?').bind(p.requestId||'').first();
 if(!r)fail('价格申请不存在',404);
 if(r.sales_user_id===actor.id)fail('不能审批本人提交的价格申请',403);
 if(r.status!=='pending'||Number(p.version)!==r.version)fail('价格申请已变化，请刷新后核对',409);
 const reason=clean(p.reason,600);if(reason.length<4)fail('请填写审批依据，至少4个字');
 if(!['approve','reject'].includes(p.decision))fail('请选择批准或驳回');
 const quote=(await latestPrices(db)).find(q=>q.sku===r.sku),version=quote?.version||0;
 if(Number(p.priceVersion)!==version)fail('报价版本已变化，请刷新后核对',409);
 const price=p.decision==='approve'?money(p.unitPrice):null,valid=clean(p.validUntil,10);
 if(price&&priceAssessment({sku:r.sku,price},quote).exception&&p.priceExceptionConfirmed!==true)fail('报价待核实、已过期或低于最低价，请确认价格例外并填写审批依据');
 if(price&&(!/^\d{4}-\d{2}-\d{2}$/.test(valid)||!Number.isFinite(Date.parse(valid))||new Date(valid).toISOString().slice(0,10)!==valid||valid<day()))fail('请选择有效的报价截止日期');
 return commit(db,actor,p,r.id,[db.prepare('UPDATE wholesale_price_requests SET status=?,approved_price=?,valid_until=?,decision_reason=?,decided_by=?,decided_at=?,version=version+1 WHERE id=?').bind(price?'approved':'rejected',price,price?valid:null,reason,actor.id,now,r.id)],"EXISTS(SELECT 1 FROM wholesale_price_requests WHERE id=? AND status='pending' AND version=?) AND COALESCE((SELECT MAX(version) FROM wholesale_prices WHERE sku=?),0)=?",[r.id,r.version,r.sku,version]);
}
