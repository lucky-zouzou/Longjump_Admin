import {assertWritable,guardStatement} from './atomic.mjs';
import {financialRateIssue} from './finance-rate-validation.mjs';
import {FX_PROVIDER,loadSalesFx} from './sales-fx.mjs';
import {cnyCents,convertCnyQuote} from './wholesale-price-model.mjs';

export const jakartaDay=(ms=Date.now())=>new Date(ms+7*3600000).toISOString().slice(0,10);
export const wholesaleFxDay=(db,day=jakartaDay())=>db.prepare(`
 SELECT r.day,r.rate,r.provider,r.effective_at AS effectiveAt,r.applied_at AS appliedAt,
   s.fetched_at AS fetchedAt,s.next_update_at AS nextUpdateAt
 FROM wholesale_fx_rates r LEFT JOIN sales_fx_snapshots s ON s.effective_at=r.effective_at AND s.provider=r.provider
 WHERE r.day=? ORDER BY r.effective_at DESC,s.fetched_at DESC LIMIT 1`).bind(day).first();
// When a provider update is overdue, keep selling at published IDR prices
// but wait for a current snapshot before calculating another quote.
export async function currentWholesaleFx(db,now=Date.now()){
 const fx=await wholesaleFxDay(db,jakartaDay(now));
 return fx&&Date.parse(fx.nextUpdateAt)>now?fx:null;
}
export const fxGuard="date('now','+7 hours')=? AND (SELECT MAX(effective_at) FROM wholesale_fx_rates)=? AND julianday(?)>julianday('now')";

// Start with one indexed lookup per SKU. Daily quote history grows indefinitely.
export const currentPriceSql=` FROM sku_settings s JOIN wholesale_prices p
 ON p.sku=s.sku AND p.version=(SELECT MAX(x.version) FROM wholesale_prices x WHERE x.sku=s.sku)`;
export const fxColumns='f.standard_cents,f.minimum_cents,d.day AS fx_day,d.rate AS fx_rate,f.effective_at AS fx_effective';
export const fxJoin=' LEFT JOIN wholesale_price_fx f ON f.price_id=p.id LEFT JOIN wholesale_fx_rates d ON d.effective_at=f.effective_at';
export const quoteBase=row=>row?.fx_day?{
 standardCny:(row.standard_cents/100).toFixed(2),minimumCny:(row.minimum_cents/100).toFixed(2),
 day:row.fx_day,rate:row.fx_rate
}:null;
export const bindQuoteBase=(db,id,effectiveAt,standardCny,minimumCny)=>db.prepare(
 'INSERT INTO wholesale_price_fx(price_id,effective_at,standard_cents,minimum_cents) VALUES(?,?,?,?)'
).bind(id,effectiveAt,cnyCents(standardCny),cnyCents(minimumCny));

// Only prices change. Copy the original evidence and validity without extending
// the deadline or turning a currency calculation into a new cost approval.
// Concurrent publication/withdrawal collides on UNIQUE(sku,version) and rolls back.
export function appendConvertedPrice(db,previous,base,prices,fx,actor,reason,now){
 const id='whprice_'+crypto.randomUUID();
 const price=db.prepare(`INSERT INTO wholesale_prices(id,sku,version,status,purchase_minor,freight_minor,tax_minor,inbound_minor,
  standard_markup_bp,minimum_markup_bp,rounding,standard_price,minimum_price,valid_until,cost_reference,cost_basis_json,
  reason,actor_id,actor_name,created_at)
  SELECT ?,sku,version+1,status,purchase_minor,freight_minor,tax_minor,inbound_minor,
  standard_markup_bp,minimum_markup_bp,100,?,?,valid_until,cost_reference,cost_basis_json,?,?,?,?
  FROM wholesale_prices WHERE id=? AND status='published' AND valid_until>=?`)
 .bind(id,prices.standardPrice,prices.minimumPrice,reason,actor.id,actor.name,now,previous.id,fx.day);
 return [price,bindQuoteBase(db,id,fx.effectiveAt,base.standardCny,base.minimumCny)];
}

const dailyActor={id:'system-wholesale-fx',name:'每日汇率自动换算'};
export async function syncWholesaleFx(db,{now=Date.now(),apiKey,fetcher,actor=dailyActor,refresh=false}={}){
 const day=jakartaDay(now);
 await assertWritable(db);
 const source=await loadSalesFx(db,{now,apiKey,fetcher,refresh});
 const effective=Date.parse(source.effectiveAt),rate=source.rates.IDR;
 if(source.status!=='fresh'||source.provider!==FX_PROVIDER||source.refreshFailed||
    !Number.isFinite(effective)||effective>now||jakartaDay(effective)!==day||!(Date.parse(source.nextUpdateAt)>now)||
    !Number.isFinite(rate)||financialRateIssue('IDR',1/rate))return {fx:null,changed:0};
 const existing=await wholesaleFxDay(db,day);
 if(existing&&existing.effectiveAt>=source.effectiveAt)return {fx:existing,changed:0,reused:true};
 const fx={day,rate:String(rate),provider:source.provider,effectiveAt:source.effectiveAt,appliedAt:new Date(now).toISOString()};
 const revision=await db.prepare('SELECT COALESCE(MAX(rowid),0) AS lastRow FROM wholesale_prices').first();
 const rows=(await db.prepare(`SELECT p.id,p.sku,p.standard_price,p.minimum_price,${fxColumns}
   ${currentPriceSql} ${fxJoin} WHERE p.status='published' AND p.valid_until>=? AND f.price_id IS NOT NULL`).bind(day).all()).results;
 // Rate, price versions and audit are committed together, including when
 // every calculated price is unchanged. Another worker may win this transaction.
 // A SKU may have joined automatic pricing while the batch was being built.
 // Guard even rows that did not require a new version at the old rate.
 const statements=[guardStatement(db,actor,'wholesale.fx.apply',
  '(SELECT COALESCE(MAX(rowid),0) FROM wholesale_prices)=?',[revision.lastRow]),
  db.prepare('INSERT INTO wholesale_fx_rates(day,rate,provider,effective_at,applied_at) VALUES(?,?,?,?,?)')
  .bind(day,fx.rate,fx.provider,fx.effectiveAt,fx.appliedAt)];
 let changed=0;
 const skipped=[];
 for(const row of rows){
  const base=quoteBase(row);
  let prices;
  try{prices=convertCnyQuote(base.standardCny,base.minimumCny,fx.rate);}
  catch{skipped.push(row.sku);continue;}
  if(prices.standardPrice===row.standard_price&&prices.minimumPrice===row.minimum_price)continue;
  statements.push(...appendConvertedPrice(db,row,base,prices,fx,dailyActor,'ExchangeRate-API · '+day+' · 1 CNY = '+fx.rate+' IDR',fx.appliedAt));
  changed++;
 }
 statements.push(db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at)
  VALUES(?,'wholesale.fx.daily','印尼线下批发',?,?,?,?,?)`).bind('audit_'+crypto.randomUUID(),day,
  JSON.stringify({rate:fx.rate,effectiveAt:fx.effectiveAt,checked:rows.length,changed,skipped}),actor.id,actor.name,fx.appliedAt));
 try{await db.batch(statements);}
 catch(error){
  const winner=await wholesaleFxDay(db,day);
  if(winner&&winner.effectiveAt>=source.effectiveAt)return {fx:winner,changed:0,reused:true};
  throw error;
 }
 return {fx,changed,skipped};
}
