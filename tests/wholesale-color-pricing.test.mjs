import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './fixtures.mjs';
import {readCatalog} from '../lib/wholesale-catalog.mjs';
import {compareVariantCost} from '../lib/wholesale-price-model.mjs';
import {syncWholesaleFx} from '../lib/wholesale-fx.mjs';
import {mutateWholesale,indonesiaDate} from '../lib/wholesale.mjs';

const beige='DS-13-BEIGE-S',black='DS-13-BLACK-S',khaki='DS-13-KHAKI-S',otherSize='DS-13-BEIGE-M';
const input={purchaseCost:'100000',freightCost:'5000',taxCost:'1000',inboundCost:'1000',costReference:'TEST 001'};
const price={...input,priceCurrency:'IDR',standardMarkup:'25',minimumMarkup:'20',rounding:'100',longTerm:true,
 reason:'同款核价测试',costConfirmed:true,priceVersion:0,scopeVersion:0};
const publish=(f,sku,opts={})=>f.call(f.users.finance,'pricePublish',{...price,sku,...opts});
const hourly=(f,now,rate)=>syncWholesaleFx(f.db,{now,fetcher:async()=>Response.json({base:'CNY',
 updated_at:new Date(now).toISOString(),rates:{IDR:rate}})});
const latest=(f,sku)=>f.sqlite.prepare('SELECT * FROM wholesale_prices WHERE sku=? ORDER BY version DESC LIMIT 1').get(sku);
function init(t,extra=[]){
 const f=fixture({catalogPrices:false});
 t.after(()=>f.sqlite.close());
 for(const sku of [beige,black,khaki,otherSize,...extra])
  f.sqlite.prepare('INSERT INTO sku_settings(sku,name,updated_at) VALUES (?,?,?)').run(sku,'女士斜挎包',indonesiaDate());
 return f;
}
function reference(f,sku,total,version=1,basis='landed'){
 f.sqlite.prepare(`INSERT INTO product_cost_versions
 (id,sku,site,version,total,currency,basis,effective_date,source_json,import_id,reason,actor_id,actor_name,created_at)
 VALUES(?,?,'印尼',?,?,'CNY',?,?,'{}','TEST','TEST','TEST','TEST',?)`)
 .run(crypto.randomUUID(),sku,version,total,basis,indonesiaDate(),new Date().toISOString());
}
async function form(f,colors,main=beige,enteredMinor=10700000){
 const c=await readCatalog(f.db,f.users.finance);
 const product=sku=>c.products.find(p=>p.sku===sku);
 const identity=p=>({sku:p.sku,priceVersion:p.price.version,scopeVersion:p.scopeVersion,costToken:p.variantCost.token});
 const anchor=product(main);
 return {...price,...identity(anchor),variants:colors.map(sku=>{
   const p=product(sku);
   return {...identity(p),costStatus:compareVariantCost(anchor.variantCost,p.variantCost,enteredMinor)};
 })};
}
const rows=f=>f.sqlite.prepare('SELECT sku,product_series FROM sku_settings ORDER BY sku').all();
const evidence=r=>[r.purchase_minor,r.freight_minor,r.tax_minor,r.inbound_minor,r.cost_reference,r.cost_basis_json,r.standard_markup_bp,r.minimum_markup_bp];

test('DS-13 待归类可统一人民币价格，保留各色成本，按下一小时汇率分别更新，其他尺码不变',async t=>{
 const f=init(t),original=rows(f);
 await publish(f,beige);
 await publish(f,black,{costReference:'BLACK 002',purchaseCost:'99000',freightCost:'6000'});
 await publish(f,khaki,{costReference:'KHAKI 003',purchaseCost:'102000',standardMarkup:'32'});
 await publish(f,otherSize);
 const saved=[black,khaki].map(sku=>evidence(latest(f,sku))),m=latest(f,otherSize);
 const start=Math.floor(Date.now()/3600000)*3600000;
 const {fx}=await hourly(f,start,2746.772);
 const data=await form(f,[black,khaki]);
 assert.deepEqual(data.variants.map(v=>v.costStatus),['same','different']);
 const payload={...data,priceCurrency:'CNY',fxDay:fx.day,fxEffectiveAt:fx.effectiveAt,fxRate:fx.rate,
  standardCny:'48.83',minimumCny:'46.87',action:'pricePublish',operationId:crypto.randomUUID()};
 await assert.rejects(mutateWholesale(f.db,f.users.finance,payload),/请确认所选颜色/);
 assert.equal(latest(f,beige).version,1);
 payload.variantsConfirmed=true;
 await mutateWholesale(f.db,f.users.finance,payload);
 assert.equal((await mutateWholesale(f.db,f.users.finance,payload)).replayed,true);
 for(const sku of [beige,black,khaki]){
  const row=latest(f,sku);
  assert.deepEqual([row.version,row.standard_price,row.minimum_price],[2,134100,128700]);
  const base=f.sqlite.prepare('SELECT * FROM wholesale_price_fx WHERE price_id=?').get(row.id);
  assert.deepEqual([base.standard_cents,base.minimum_cents,base.effective_at],[4883,4687,fx.effectiveAt]);
 }
 assert.equal((await hourly(f,start+3600000,2700)).changed,3);
 for(const sku of [beige,black,khaki]){
  const r=latest(f,sku);
  assert.deepEqual([r.version,r.standard_price,r.minimum_price],[3,131800,126500]);
 }
 assert.deepEqual([black,khaki].map(sku=>evidence(latest(f,sku))),saved);
 assert.deepEqual(latest(f,otherSize),m);
 assert.deepEqual(rows(f),original);
});

test('LH20251029004 人民币参考成本相同仍须确认到仓差额，统一两档售价后保留每色成本凭据',async t=>{
 const main='LH20251029004-TEST-L',colors=['LH20251029004-BL-L','LH20251029004-GR-L'];
 const skus=[main,...colors],f=init(t,skus);
 const costs=sku=>({purchaseCost:sku===main?'77624':'76197.10',freightCost:'0',taxCost:'0',inboundCost:'0',costReference:'TEST '+sku});
 for(const sku of skus){
  reference(f,sku,281000);
  await publish(f,sku,{...costs(sku),standardPrice:95300,minimumPrice:91500});
 }
 const before=skus.map(sku=>latest(f,sku));
 const {fx}=await hourly(f,Math.floor(Date.now()/3600000)*3600000,2750);
 const draft={...await form(f,colors,main,7762400),...costs(main),priceCurrency:'CNY',
  fxDay:fx.day,fxEffectiveAt:fx.effectiveAt,fxRate:fx.rate,standardCny:'35.02',minimumCny:'33.60'};
 assert.deepEqual(draft.variants.map(v=>v.costStatus),['different','different']);
 await assert.rejects(publish(f,main,draft),/请确认所选颜色/);
 assert.deepEqual(skus.map(sku=>latest(f,sku)),before);
 await publish(f,main,{...draft,variantsConfirmed:true});
 for(const old of before){
  const row=latest(f,old.sku);
  assert.deepEqual(evidence(row),evidence(old));
  assert.deepEqual([row.version,row.standard_price,row.minimum_price],[2,96300,92400]);
  const base=f.sqlite.prepare('SELECT * FROM wholesale_price_fx WHERE price_id=?').get(row.id);
  assert.deepEqual([base.standard_cents,base.minimum_cents,base.effective_at],[3502,3360,fx.effectiveAt]);
 }
});

test('IDR 到仓成本相同时，人民币参考成本缺失、口径不同或金额不同仍须额外确认',async t=>{
 const red='DS-13-RED-S',f=init(t,[red]);
 reference(f,beige,281000);
 reference(f,black,281000,1,'purchase_freight');
 reference(f,red,281001);
 for(const sku of [beige,black,khaki,red])await publish(f,sku);
 for(const sku of [black,khaki,red]){
  const draft=await form(f,[sku]);
  await assert.rejects(publish(f,beige,draft),/请确认所选颜色/);
  assert.equal(latest(f,sku).version,1);
 }
 assert.equal(latest(f,beige).version,1);
 await publish(f,beige,{...await form(f,[black,khaki,red]),variantsConfirmed:true});
 for(const sku of [beige,black,khaki,red])assert.equal(latest(f,sku).version,2);
});

test('主款编辑后的到仓成本按分比较，销售无成本信息，生产系列变动不影响批发价',async t=>{
 const f=init(t);
 for(const sku of [beige,black,khaki])reference(f,sku,390600);
 await publish(f,beige);
 await publish(f,black,{purchaseCost:'100000.01',costReference:'B-100'});
 await publish(f,khaki,{costReference:'K-100'});
 const c=await readCatalog(f.db,f.users.finance);
 const a=c.products.find(p=>p.sku===beige),b=c.products.find(p=>p.sku===black);
 assert.equal(a.variantKey,b.variantKey);
 assert.equal(b.variantColor,'BLACK');
 assert.equal(compareVariantCost(a.variantCost,b.variantCost,10700000),'different');
 assert.equal(compareVariantCost(a.variantCost,b.variantCost,10700001),'same');
 assert.equal(compareVariantCost(a.variantCost,b.variantCost,0),'unknown');
 assert.equal(compareVariantCost(a.variantCost,{...b.variantCost,needsReview:true},10700001),'unknown');
 const data=await form(f,[khaki]);
 assert.equal(data.variants[0].costStatus,'same');
 f.sqlite.prepare("UPDATE sku_settings SET product_series='系列甲' WHERE sku=?").run(khaki);
 await publish(f,beige,{...data,standardPrice:139900,minimumPrice:133300});
 assert.equal(latest(f,khaki).standard_price,139900);
 assert.equal(latest(f,khaki).cost_reference,'K-100');
 assert.equal(latest(f,black).version,1);
 for(const actor of [f.users.supply,f.users.sales]){
  const visible=await readCatalog(f.db,actor);
  assert.doesNotMatch(JSON.stringify(visible),/variantCost|costToken|priceHistory|purchase_minor|K-100/);
  await assert.rejects(f.call(actor,'pricePublish',data),e=>e.status===403);
 }
});

test('未核色不能隐式借用成本。人民币依据不同可独立填成本，凭据和价格分别留档',async t=>{
 const f=init(t);
 reference(f,beige,390600);
 reference(f,black,401000);
 await publish(f,beige);
 const draft=await form(f,[black,khaki]);
 assert.deepEqual(draft.variants.map(v=>v.costStatus),['different','unknown']);
 draft.variantsConfirmed=true;
 await assert.rejects(publish(f,beige,draft),/独立成本/);
 draft.variants[0].ownCost={...input,purchaseCost:'108000',costReference:''};
 await assert.rejects(publish(f,beige,draft),/凭据/);
 assert.equal(latest(f,beige).version,1);
 assert.equal(latest(f,black),undefined);
 draft.variants[0].ownCost.costReference='BLACK 004';
 await publish(f,beige,draft);
 const b=latest(f,black),k=latest(f,khaki);
 assert.equal(b.purchase_minor,10800000);assert.equal(b.cost_reference,'BLACK 004');
 assert.equal(JSON.parse(b.cost_basis_json).unitCny,40.1);
 assert.equal(k.cost_reference,input.costReference);assert.equal(k.purchase_minor,10000000);
 assert.equal(b.standard_price,k.standard_price);assert.equal(b.minimum_price,k.minimum_price);
 const override=await form(f,[black]);
 override.variants[0].ownCost=input;
 await assert.rejects(publish(f,beige,{...override,variantsConfirmed:true}),/单独维护成本/);
});

test('成本刷新、报价抢先修改、停用或伪造同成本时整批回滚',async t=>{
 const f=init(t);
 for(const sku of [beige,black,khaki])await publish(f,sku);
 const p=await form(f,[black,khaki]);
 reference(f,black,391000);
 await assert.rejects(publish(f,beige,p),e=>e.status===409);
 const revised=await form(f,[black,khaki]);
 assert.equal(revised.variants[0].costStatus,'unknown');
 revised.variants[0].costStatus='same';
 await assert.rejects(publish(f,beige,revised),e=>e.status===409);
 const after=await form(f,[black,khaki]);
 await f.call(f.users.finance,'priceWithdraw',{sku:khaki,priceVersion:1,reason:'测试停用报价'});
 await assert.rejects(publish(f,beige,{...after,variantsConfirmed:true}),e=>e.status===409);
 await assert.rejects(publish(f,beige,await form(f,[khaki])),/请确认所选颜色/);
 assert.equal(latest(f,khaki).status,'withdrawn');
 const race=await form(f,[black]);
 const batch=f.db.batch;
 f.db.batch=async statements=>{f.db.batch=batch;reference(f,black,401000,2);return batch(statements);};
 await assert.rejects(publish(f,beige,{...race,variantsConfirmed:true}),e=>e.status===409);
 assert.equal(latest(f,beige).version,1);assert.equal(latest(f,black).version,1);
});

test('服务端拒绝混入同色重复编码、不同规格、不同款号及超过上限的批次',async t=>{
 const f=init(t,['ds-13-beige-s','DS-13-RED-L','DS-14-RED-S','DS-13-GREY-XS-SJ','DS-13-GREY-XS-S']);
 for(const sku of ['ds-13-beige-s',otherSize,'DS-13-RED-L','DS-14-RED-S','DS-13-GREY-XS-SJ','DS-13-GREY-XS-S']){
  const data=await form(f,[black,sku]);
  await assert.rejects(publish(f,beige,{...data,variantsConfirmed:true}),/同款同规格/);
 }
 await assert.rejects(publish(f,beige,{variants:Array(100).fill({sku:black})}),/最多发布100/);
 assert.equal(latest(f,black),undefined);assert.equal(latest(f,beige),undefined);
});

test('同款一次可核价 100 个 SKU，全部写入同一小时的两档人民币基价',async t=>{
 const colors=Array.from({length:99},(_,n)=>'DS-13-TONE'+String.fromCharCode(65+Math.floor(n/26),65+n%26)+'-S');
 const f=init(t,colors);
 const {fx}=await hourly(f,Math.floor(Date.now()/3600000)*3600000,2746.772);
 const data=await form(f,colors);
 await publish(f,beige,{...data,variantsConfirmed:true,priceCurrency:'CNY',fxDay:fx.day,fxRate:fx.rate,
  fxEffectiveAt:fx.effectiveAt,standardCny:'48.83',minimumCny:'46.87'});
 assert.equal(f.sqlite.prepare(`SELECT COUNT(DISTINCT p.sku) n FROM wholesale_prices p
  JOIN wholesale_price_fx b ON b.price_id=p.id WHERE p.version=1 AND b.effective_at=?
  AND b.standard_cents=4883 AND b.minimum_cents=4687 AND p.standard_price=134100 AND p.minimum_price=128700`).get(fx.effectiveAt).n,100);
 assert.equal(latest(f,black),undefined);
});
