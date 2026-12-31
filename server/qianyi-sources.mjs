import {qianyiError} from './qianyi-client.mjs';
import {QIANYI_SITES,qianyiDate,qianyiShops,sanitizeQianyiOrder} from '../lib/qianyi-model.mjs';
import {catalogFeeds} from './qianyi-catalog.mjs';
import {orderFeeds} from './qianyi-order-cost.mjs';
import {moneyFeeds} from './qianyi-money-reports.mjs';
import {supplyFeeds} from './qianyi-supply.mjs';
import {stockReportFeeds} from './qianyi-stock-reports.mjs';

const groups={'订单':orderFeeds,'资金':moneyFeeds,'采购与物流':supplyFeeds,'库存':stockReportFeeds,'商品':catalogFeeds};
const feeds=Object.entries(groups).flatMap(([group,items])=>items.map(item=>({...item,group})));
const byKey=new Map(feeds.map(f=>[f.key,f]));
const snapshots=new Set(['stockAge','stockSbsWarehouses','stockSbs',...catalogFeeds.map(x=>x.key)]);
const shift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const supported=key=>{
 const feed=byKey.get(key);
 if(!feed)throw qianyiError(400,'请选择可用的千易数据源');
 return feed;
};
export function sourceRequest(input){
 const key=input.key??'',text=input.text??'';
 if(typeof key!=='string'||typeof text!=='string'||text.length>720||/\p{Cc}/u.test(text))throw qianyiError(400,'查询参数有误');
 const feed=key?supported(key):null;
 if(feed?.lookup&&!text.trim())throw qianyiError(400,feed.placeholder);
 if(!feed?.lookup&&text)throw qianyiError(400,'该数据源不支持指定查询条件');
 return {key,text:text.trim()};
}

export function sourceStatus(db){
 const meta=new Map(db.prepare("SELECT scope,count,fetched_at,from_date,to_date,run_id FROM qianyi_snapshots WHERE kind='extra'").all().map(x=>[x.scope,x]));
 const states=new Map(db.prepare("SELECT scope,payload_json FROM qianyi_snapshots WHERE kind='extraState'").all().map(x=>[x.scope,JSON.parse(x.payload_json)[0]]));
 return feeds.map(({key,label,group,lookup,placeholder})=>({
  key,label,group,lookup:!!lookup,placeholder,current:!!lookup||snapshots.has(key),
  last:meta.get(key)||null,attempt:states.get(key)||null
 }));
}

// Page only the selected dataset. The status poll never serializes large reports.
export function sourcePage(db,{key,page='1',term='',runId}){
 const {columns,label}=supported(key);
 if(!/^[1-9]\d{0,5}$/.test(page)||typeof term!=='string'||term.length>128)throw qianyiError(400,'页码或搜索条件无效');
 const meta=db.prepare("SELECT run_id,count FROM qianyi_snapshots WHERE kind='extra' AND scope=?").get(key);
 if(!meta||runId!==meta.run_id)throw qianyiError(409,'数据源已更新，请刷新同步状态');
 const limit=30,offset=(Number(page)-1)*limit;
 const filter=term.trim().toLowerCase();
 // Filter values only (a search for SKU must not match every JSON field name).
 const query=" FROM qianyi_snapshots s,json_each(s.payload_json) r WHERE s.kind='extra' AND s.scope=?"+
  (filter?" AND EXISTS(SELECT 1 FROM json_each(r.value) v WHERE instr(lower(CAST(v.value AS TEXT)),?)>0)":'');
 const args=filter?[key,filter]:[key];
 const total=filter?db.prepare('SELECT count(*) n'+query).get(...args).n:meta.count;
 const rows=db.prepare('SELECT r.value data'+query+' LIMIT ? OFFSET ?').all(...args,limit,offset).map(r=>JSON.parse(r.data));
 const visible=Object.entries(columns).filter(([k],i)=>i<6||rows.some(r=>r[k]!=null));
 return {key,label,columns:Object.fromEntries(visible),rows,total,page:Number(page),limit};
}

function directory(raw){
 const shops=qianyiShops(raw).filter(s=>s.active);
 // Lazada is a separate reconciliation source, never an operating shop by implication.
 const extraShops=raw.filter(x=>x.platform==='LAZADA'&&x.status==='UNLOCK'&&!x.isDeleted&&Object.hasOwn(QIANYI_SITES,x.siteCode))
  .map(x=>({id:String(x.shopId),site:QIANYI_SITES[x.siteCode],channel:'Lazada',name:x.name,currency:x.currency,active:1}));
 const all=[...shops,...extraShops];
 if(!all.length||all.some(s=>!/^[1-9]\d*$/.test(s.id)||!Number.isSafeInteger(+s.id)||!s.name)||new Set(all.map(s=>s.id)).size!==all.length)
  throw qianyiError(409,'千易店铺目录无效','INVALID_SHOPS');
 return {shops,extraShops};
}

function selectOrders(raw,shops,from,date){
 const sites=new Map(shops.map(s=>[s.id,s.site]));
 return raw.filter(o=>{
  const site=sites.get(String(o.shopId));
  if(!site)throw qianyiError(409,'订单店铺超出范围','UNEXPECTED_SHOP');
  if(o.isDeleted||o.status!=='SHIPPED')return false;
  if(!o.shippingTime||typeof o.shippingTime!=='number'&&!/(?:Z|[+-]\d\d:\d\d)$/.test(String(o.shippingTime)))
   throw qianyiError(409,'发货时间缺少时区','INVALID_SHIP_TIME');
  const day=qianyiDate(o.shippingTime,site);
  if(!day)throw qianyiError(409,'发货日期无效','INVALID_SHIP_TIME');
  return day>=from&&day<=date;
 });
}

// Preserve only the explicitly mapped, scalar columns. No raw DTOs or customer data.
function project(feed,data){
 if(!Array.isArray(data))throw qianyiError(502,'返回格式异常','INVALID_LIST');
 const fields=new Set(Object.keys(feed.columns));
 const rows=data.map(row=>{
  const clean={};
  for(const [k,v] of Object.entries(row)){
   if(!fields.has(k)||v==null||v==='')continue;
   if(typeof v!=='string'&&typeof v!=='boolean'&&!Number.isFinite(v))
    throw qianyiError(502,'数据字段异常','INVALID_FIELD');
   clean[k]=v;
  }
  if(!Object.keys(clean).length)throw qianyiError(502,'空白记录','INVALID_FIELD');
  return clean;
 });
 if(Buffer.byteLength(JSON.stringify(rows))>64*1024*1024)throw qianyiError(409,'请缩短读取范围','PAGE_LIMIT');
 return rows;
}

function issue(e){
 const code=/^[A-Z0-9_.-]{1,56}$/.test(e.code||'')?e.code:'SOURCE_INVALID';
 let message='请核对千易授权和返回字段';
 if(['NETWORK','HTTP_429','HTTP_503'].includes(code))message='连接超时或限流，请稍后重试';
 if(/DENIED|AUTH|PERMISSION|FORBIDDEN|NOT_ALLOW/.test(code))message='请核对千易应用的接口与数据授权';
 if(/LIMIT|TOO_MANY/.test(code))message='数据量过大，请改为单日查询';
 if(/INCOMPLETE|REPEATED|DUPLICATE|CHANGING/.test(code))message='返回不完整或重复，请重新读取';
 if(e.status===400&&['WAREHOUSE_REQUIRED','SKU_REQUIRED','CATALOG_INPUT'].includes(code))message=e.message;
 return {code,message};
}

function publish({db,save,runId,from,date},feed,rows,state){
 const key=feed.key;
 db.exec('BEGIN IMMEDIATE');
 try{
  if(rows){
   save('extra',key,from,date,rows,runId);
   if(key==='orderCost'){
    // The rolling seven-day report is replaceable. Keep indexed historical
    // order evidence across successive windows for completion-day reviews.
    const groups=Map.groupBy(rows,x=>JSON.stringify([x.shopId,x.orderNumber]));
    for(const [id,items] of groups)save('extraCost',id,from,date,items,runId);
   }
  }
  save('extraState',key,from,date,[state],runId);
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
}

export async function syncSources({db,c,date,days,runId,save,iso,validate,request={},cache={}}){
 const from=shift(date,1-days),{key,text}=sourceRequest(request);
 const selected=key?[supported(key)]:feeds.filter(x=>!x.lookup);
 const ctx={c,from,date,text,shops:[],extraShops:[],warehouses:[],orders:[]};
 const result={read:0,failed:0,skipped:0,errors:[]};
 // Share dependencies with the core read where available. Never substitute
 // an old order list, warehouse or shop directory during an interrupted read.
 const once=fn=>{let pending;return ()=>pending??=fn();};
 const shops=once(async()=>Object.assign(ctx,directory(cache.shops??await c.list('QUERY_SHOP_LIST'))));
 const warehouses=once(async()=>{
  const raw=cache.warehouses??await c.list('QUERY_WAREHOUSE_LIST');
  ctx.warehouses=raw.filter(w=>w.status==='UNLOCK').map(({id,name,status,country,timezoneId})=>({id,name,status,country,timezoneId}));
  if(!ctx.warehouses.length)throw qianyiError(409,'未读取到启用仓库','EMPTY_WAREHOUSES');
 });
 const orders=once(async()=>{
  await shops();
  if(!ctx.shops.length)throw qianyiError(409,'无在用店铺','NO_SHOPS');
  const raw=cache.orders??(await c.orders({shopIdList:ctx.shops.map(s=>Number(s.id)),orderTag:0,
   shippingTimeFrom:shift(from,-1)+' 00:00:00',shippingTimeTo:shift(date,1)+' 23:59:59'})).map(sanitizeQianyiOrder);
  ctx.orders=selectOrders(raw,ctx.shops,from,date);
 });
 for(const f of selected){
  validate();
  const state={at:iso(),status:'success'};
  let rows;
  try{
   if(f.group==='订单')await orders();
   if(f.group==='资金'||['stockSbs','catalogOnlineSku'].includes(f.key))await shops();
   if(f.group==='库存'&&!['stockSbsWarehouses','stockSbs'].includes(f.key)||f.key==='supplyWarehouseLogistics')await warehouses();
   const channel=f.key.startsWith('lazada')?'Lazada':f.key.startsWith('tiktok')?'TikTok':
    f.key.startsWith('shopee')||f.key==='stockSbs'?'Shopee':null;
   if(channel&&![...ctx.shops,...ctx.extraShops].some(s=>s.channel===channel)){
    state.status='skipped';state.message='没有启用的 '+channel+' 店铺';result.skipped++;
   }else if(f.group==='订单'&&!ctx.orders.length){
    state.status='skipped';state.message='该期间没有已发货订单';result.skipped++;
   }else{
    rows=project(f,await f.load(ctx));
    state.issues=rows.filter(x=>x.issue).length;
    result.read++;
   }
  }catch(e){
   Object.assign(state,{status:'failed'},issue(e));result.failed++;
   result.errors.push({resource:f.key,code:state.code,message:state.message});
  }
  validate();
  publish({db,save,runId,from,date},f,rows,state);
 }
 return result;
}
