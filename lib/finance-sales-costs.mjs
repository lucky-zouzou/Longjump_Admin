import {financeRows} from './finance-periods.mjs';
import {directoryAt} from './business-directory.mjs';
import {storeCostSources} from './store-cost-statements.mjs';
import {costContext} from './cost-source-context.mjs';
import {reviewedLandedEvidence} from './shop-finance-bridge.mjs';
import {productCostRows} from './finance-product-costs.mjs';
import {platformFeeLinks,platformFeeRows} from './finance-platform-fees.mjs';

const kinds=['product','platform','warehouse','ads'];
const online=channel=>channel==='Shopee'||channel==='TikTok';
const dayAfter=date=>new Date(Date.parse(date)+86400000).toISOString().slice(0,10);
const latest=times=>times.reduce((a,b)=>b&&(!a||b>a)?b:a,null);
const missing=(source,issue)=>({source,issue,basis:'missing',currency:'',amountMinor:null});

// Preserve historical store membership for slices of a closed month. Never
// infer the owner of a site-level SKU sale from today's shop directory.
function storeWindows(directory,from,to){
 const windows=[],last=new Map();
 for(let date=from;date<=to;date=dayAfter(date)){
  for(const {id,name,site,channel} of directoryAt(directory,date).shops){
   if(!online(channel))continue;
   const shopId=String(id),prev=last.get(shopId);
   if(prev&&prev.site===site&&prev.channel===channel&&dayAfter(prev.to)===date)prev.to=date;
   else{
    const w={shopId,shop:name,site,channel,date,to:date};
    windows.push(w);
    last.set(shopId,w);
   }
  }
 }
 return windows;
}

async function loadCatalog(db){
 const snap=await db.prepare("SELECT payload_json,fetched_at FROM qianyi_snapshots WHERE kind='products' AND scope='all'").first();
 const products=JSON.parse(snap?.payload_json||'[]');
 return {products:Array.isArray(products)?products:[],syncedAt:snap?.fetched_at??null};
}

function storeRows(statements,category,shops){
 const result=[];
 for(const s of statements){
  if(s.category!==category||s.status==='void')continue;
  const shop=shops.get(String(s.shop_id));
  if(!online(shop?.channel))continue;
  const verified=s.status==='reviewed'&&s.reviewer_id&&s.reviewer_id!==s.writer_id;
  result.push({date:s.from_date,to:s.to_date,site:shop.site,channel:shop.channel,shop:shop.name,shopId:String(s.shop_id),
   reference:s.source_reference||s.statement_key,source:'财务店铺费用单',currency:s.currency,
   entry:s.status==='pending'?'review':'view',
   amountMinor:verified?s.amount_minor:null,basis:verified?'confirmed':'missing',issue:verified?'':'待另一位财务人员复核'});
 }
 // Overlap is normally rejected during entry. Do not sum imported conflicts.
 for(const r of result){
  if(result.some(o=>o!==r&&o.shopId===r.shopId&&o.date<=r.to&&o.to>=r.date))
   Object.assign(r,missing(r.source,'同店同类费用账期重叠，待核实'),{entry:'view'});
 }
 return result;
}

// This reader is request-scoped and used only after finance access checks.
// It reads persisted sync evidence, never calls the provider on a page view.
export function createFinanceCostReader(db,{documents,context,getContext=()=>costContext(db)}){
 let catalog,landed,links;
 const readLinks=()=>links??=platformFeeLinks(db);
 async function readLanded(from,to){
  if(landed)return landed;
  // Cost orders are required to use the exact shipment date and channel.
  // Skip building the full lot ledger on days without any online cost order.
  if(!context&&!await db.prepare(`SELECT 1 FROM cost_records WHERE kind='order'
   AND channel IN ('TikTok','Shopee') AND business_date BETWEEN ? AND ? LIMIT 1`).bind(from,to).first())return new Map();
  landed=reviewedLandedEvidence(context||await getContext());
  return landed;
 }
 return async ({from,to,directory,zero})=>{
  const [sales,skuData,reviewed,platform,statements,settlements]=await Promise.all([
   financeRows(db,`SELECT r.id,r.business_date date,r.site,r.channel,r.sku,r.qty,
    COALESCE(NULLIF(i.source_batch_ref,''),NULLIF(i.file_name,''),r.import_id) reference
    FROM sales_records r LEFT JOIN sales_imports i ON i.id=r.import_id
    WHERE r.reversed_at IS NULL AND (i.id IS NULL OR i.reversed_at IS NULL)
    AND r.channel IN ('TikTok','Shopee') AND r.business_date BETWEEN ? AND ?
    ORDER BY r.business_date DESC,r.site,r.channel,r.sku,r.id`,[from,to]),
   catalog??=loadCatalog(db),readLanded(from,to),
   Promise.resolve(documents).then(docs=>platformFeeRows(db,{from,to,documents:docs,shops:directory.shops,readLinks})),
   storeCostSources(db,from,to),
   financeRows(db,"SELECT scope,fetched_at FROM qianyi_snapshots WHERE kind='settlement' AND from_date<=? AND to_date>=?",[to,from])
  ]);
  const product=productCostRows({sales,landed:reviewed,...skuData});
  for(const r of zero)product.push({...r,to:r.date,qty:0,reference:r.reference,source:'已确认零发货日报',basis:'confirmed',currency:'CNY',amountMinor:0,issue:''});
  const shops=new Map(directory.shops.map(s=>[String(s.id),s]));
  return {version:1,product,platform,productAt:skuData.syncedAt,
   platformAt:latest([...settlements.filter(s=>online(s.scope)).map(s=>s.fetched_at),...platform.map(r=>r.syncedAt)]),
   warehouse:storeRows(statements,'warehouse',shops),ads:storeRows(statements,'ads',shops),
   windows:storeWindows(directory,from,to)};
 };
}

function convert(row,rates,month){
 const {site='',channel='',date,to=date,shop='',sku='',qty=null,reference='',source,basis,currency='',amountMinor}=row;
 const raw=currency==='CNY'?1:Number(rates[currency]?.rate);
 const rate=Number.isFinite(raw)&&raw>0?raw:null;
 const value=amountMinor==null||rate==null?null:Math.round(amountMinor*rate);
 const cnyMinor=Number.isSafeInteger(value)?value:null;
 const issue=[row.issue,amountMinor!=null&&cnyMinor==null?(rate==null?'缺财务月度汇率':'折算金额异常'):''].filter(Boolean).join(' · ');
 // The directory ID survives shop renames and non-unique display names.
 const target=row.entry&&row.shopId?{shopId:String(row.shopId),entry:row.entry}:{};
 return {site,channel,date,to,shop,sku,qty,reference,source,basis,currency,amountMinor,rate,rateMonth:month,cnyMinor,issue,...target};
}

function summarize(rows,available,syncedAt){
 const sum=rs=>rs.length?rs.reduce((n,r)=>n+r.cnyMinor,0):null;
 const known=rows.filter(r=>r.cnyMinor!=null);
 return {rows,available,syncedAt,knownCnyMinor:sum(known),
  confirmedCnyMinor:sum(known.filter(r=>r.basis==='confirmed')),
  referenceCnyMinor:sum(known.filter(r=>r.basis==='reference')),
  complete:available&&rows.length>0&&rows.every(r=>r.basis==='confirmed'&&r.cnyMinor!=null),
  missingAmountCount:rows.filter(r=>r.amountMinor==null).length,
  missingRateCount:rows.filter(r=>r.amountMinor!=null&&r.rate==null).length};
}

function addGaps(rows,windows,kind,from,to){
 const platform=kind==='platform';
 const source=platform?'平台结算':kind==='ads'?'广告实际消耗':'仓储费用';
 // A settlement is not expected every day. For stores with ERP details
 // its coverage remains provisional until financial statements replace it.
 for(const w of windows){
  const start=w.date<from?from:w.date,end=w.to>to?to:w.to;
  if(start>end)continue;
  const relevant=rows.filter(r=>r.site===w.site&&r.channel===w.channel&&(r.shopId===w.shopId||(platform&&!r.shopId&&r.basis==='confirmed'))&&r.date<=end&&r.to>=start);
  if(platform&&relevant.some(r=>r.basis!=='confirmed'))continue;
  let gap;
  for(let date=start;date<=end;date=dayAfter(date)){
   if(relevant.some(r=>r.date<=date&&r.to>=date)){gap=null;continue;}
   if(gap)gap.to=date;
   else{
    gap={...w,date,to:date,...missing(source,platform?'尚无结算依据':'未登记该期间费用'),...(!platform&&{entry:'create'})};
    rows.push(gap);
   }
  }
 }
}


// A platform statement can span several months. Only one full charge is
// recognized, using the last day of the statement for the rate. If any
// frozen slice lacks that revision we cannot safely replace its ERP facts.
function chargeAcrossPeriods(row,periods){
 if(row.date<periods[0].from||row.to>periods.at(-1).to)
  return {...row,...missing(row.source,'账期跨出所选期间，不按天分摊')};
 const sameRevision=periods.filter(p=>p.from<=row.to&&p.to>=row.date).every(p=>
  p.evidence?.costs?.platform?.some(r=>r.documentId===row.documentId&&r.basis==='confirmed'&&
   r.date===row.date&&r.to===row.to&&r.currency===row.currency&&r.amountMinor===row.amountMinor));
 if(!sameRevision)return {...row,...missing(row.source,'跨月结算依据不一致，待核实')};
 return {...row,source:row.source+' · 跨月按账期结束月折算'};
}

export function assembleSalesCosts(periods){
 return Object.fromEntries(kinds.map(kind=>{
  const converted=[],times=[],seen=new Set();
  let available=true;
  for(const {month,from,to,evidence,rates} of periods){
   const data=evidence?.costs;
   if(data?.version!==1||!Array.isArray(data[kind])){
    available=false;
    converted.push(convert({date:from,to,...missing('历史快照','关账时未留存该项明细')},rates,month));
    continue;
   }
   if(kind==='product')times.push(data.productAt);
   if(kind==='platform')times.push(data.platformAt);
   const rows=data[kind].filter(r=>r.date<=to&&r.to>=from);
   if(kind==='product'){
    for(const r of evidence.missingDates||[])if(r.date>=from&&r.date<=to)rows.push({...r,to:r.date,...missing('发货日报','缺少完整发货日报')});
   }else addGaps(rows,data.windows||[],kind,from,to);
   if(!rows.length)rows.push({date:from,to,...missing('期间核对','所选期间暂无可核对记录')});
   for(const row of rows){
    if(kind==='platform'&&row.documentId&&row.date.slice(0,7)!==row.to.slice(0,7)){
     if(seen.has(row.documentId))continue;
     seen.add(row.documentId);
     const closing=periods.find(p=>row.to>=p.from&&row.to<=p.to);
     const charge=chargeAcrossPeriods(row,periods);
     converted.push(convert(charge,closing?.rates||rates,closing?.month||month));
    }else{
     const charge=row.date<from||row.to>to?{...row,...missing(row.source,'账期跨出所选期间，不按天分摊'),entry:row.entry?'view':undefined}:row;
     converted.push(convert(charge,rates,month));
    }
   }
  }
  return [kind,summarize(converted,available,latest(times))];
 }));
}
