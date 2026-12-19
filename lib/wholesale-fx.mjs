import {assertWritable,guardStatement} from './atomic.mjs';
import {HOURLY_PROVIDER,hourStart,loadHourlyRate,nextHour} from './wholesale-hourly-rate.mjs';
import {cnyCents,convertCnyQuote} from './wholesale-price-model.mjs';

export const jakartaDay=(ms=Date.now())=>new Date(ms+7*3600000).toISOString().slice(0,10);
export const wholesaleFxDay=(db,day=jakartaDay())=>db.prepare(`
 SELECT day,rate,provider,effective_at AS effectiveAt,applied_at AS appliedAt
 FROM wholesale_fx_rates WHERE day=? ORDER BY effective_at DESC LIMIT 1`).bind(day).first();
// When a provider update is overdue, keep selling at published IDR prices
// but wait for a current snapshot before calculating another quote.
export async function currentWholesaleFx(db,now=Date.now()){
 const fx=await wholesaleFxDay(db,jakartaDay(now));
 const effective=Date.parse(fx?.effectiveAt);
 if(fx?.provider!==HOURLY_PROVIDER||!(effective>=hourStart(now)&&effective<=now))return null;
 return {...fx,fetchedAt:fx.appliedAt,nextUpdateAt:new Date(nextHour(now)).toISOString()};
}
export const fxGuard="date('now','+7 hours')=? AND (SELECT MAX(effective_at) FROM wholesale_fx_rates)=? AND julianday(?)>julianday('now')";

// Start with one indexed lookup per SKU. Hourly quote history grows indefinitely.
export const currentPriceSql=` FROM sku_settings s JOIN wholesale_prices p
 ON p.sku=s.sku AND p.version=(SELECT MAX(x.version) FROM wholesale_prices x WHERE x.sku=s.sku)`;
export const fxColumns='f.standard_cents,f.minimum_cents,d.day AS fx_day,d.rate AS fx_rate,d.provider AS fx_provider,f.effective_at AS fx_effective';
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

const hourlyActor={id:'system-wholesale-fx',name:'每小时汇率自动换算'};
export async function syncWholesaleFx(db,options={}){
 const {clock=options.now===undefined?Date.now:()=>options.now,fetcher,actor=hourlyActor}=options;
 const now=clock();
 const day=jakartaDay(now);
 await assertWritable(db);
 const existing=await currentWholesaleFx(db,now);
 if(existing)return {fx:existing,changed:0,reused:true};
 const source=await loadHourlyRate(db,now,fetcher);
 if(!source||hourStart(clock())!==hourStart(now))return {fx:null,changed:0};
 const latest=await wholesaleFxDay(db,day);
 if(latest&&latest.effectiveAt>=source.effectiveAt){
  const winner=await currentWholesaleFx(db,now);
  return winner?{fx:winner,changed:0,reused:true}:{fx:null,changed:0};
 }
 const appliedAt=new Date(clock()).toISOString();
 const fx={day,...source,appliedAt,fetchedAt:appliedAt,nextUpdateAt:new Date(nextHour(now)).toISOString()};
 const revision=await db.prepare('SELECT COALESCE(MAX(rowid),0) AS lastRow FROM wholesale_prices').first();
 const rows=(await db.prepare(`SELECT p.id,p.sku,p.standard_price,p.minimum_price,${fxColumns}
   ${currentPriceSql} ${fxJoin} WHERE p.status='published' AND p.valid_until>=? AND f.price_id IS NOT NULL`).bind(day).all()).results;
 // Rate, price versions and audit are committed together, including when
 // every calculated price is unchanged. Another worker may win this transaction.
 // A SKU may have joined automatic pricing while the batch was being built.
 // Guard even rows that did not require a new version at the old rate.
 const statements=[guardStatement(db,actor,'wholesale.fx.apply',
  '(SELECT COALESCE(MAX(rowid),0) FROM wholesale_prices)=? AND NOT EXISTS(SELECT 1 FROM wholesale_fx_rates WHERE effective_at>=? AND provider=?)',
  [revision.lastRow,new Date(hourStart(now)).toISOString(),HOURLY_PROVIDER]),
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
  statements.push(...appendConvertedPrice(db,row,base,prices,fx,hourlyActor,fx.provider+' · '+fx.effectiveAt+' · 1 CNY = '+fx.rate+' IDR',fx.appliedAt));
  changed++;
 }
 statements.push(db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at)
  VALUES(?,'wholesale.fx.hourly','印尼线下批发',?,?,?,?,?)`).bind('audit_'+crypto.randomUUID(),fx.effectiveAt,
  JSON.stringify({rate:fx.rate,effectiveAt:fx.effectiveAt,checked:rows.length,changed,skipped}),actor.id,actor.name,fx.appliedAt));
 // The provider may have answered just before the hour rolled over.
 if(hourStart(clock())!==hourStart(now))return {fx:null,changed:0};
 try{await db.batch(statements);}
 catch(error){
  const winner=await currentWholesaleFx(db,now);
  if(winner)return {fx:winner,changed:0,reused:true};
  throw error;
 }
 return {fx,changed,skipped};
}
