import {catalogServices} from './qianyi-catalog.mjs';
import {supplyServices} from './qianyi-supply.mjs';
import {orderServices} from './qianyi-order-cost.mjs';
import {moneyServices} from './qianyi-money-reports.mjs';
import {stockReportServices} from './qianyi-stock-reports.mjs';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';

// An explicit service allowlist keeps this connector incapable of ERP mutations.
export const QIANYI_SERVICES=Object.freeze({
 ...catalogServices,...supplyServices,...orderServices,...moneyServices,...stockReportServices,
 QUERY_SHOP_LIST:'shop',QUERY_WAREHOUSE_LIST:'warehouse',QUERY_SIMPLE_LIST_SKU:'sku',
 QUERY_SALES_ORDER_LIST:'salesOrder',QUERY_SALES_ORDER_NUMBER_LIST:'salesOrder',
 QUERY_ASN_LIST:'asn',QUERY_RETURN_ORDER_LIST:'returnOrder',QUERY_SIMPLE_LIST_INVENTORY_V2:'inventory',QUERY_INVENTORY_LOG_LIST:'inventory',
 QUERY_SHOPEE_TRANSACTION_DETAIL_LIST:'report',QUERY_TIKTOK_TRANSACTION_DETAIL_LIST:'report',
});
const hosts=new Set(['https://www.qianyierp.com','https://asia.qianyierp.com']);
export const qianyiError=(status,message,code='QIANYI_ERROR')=>Object.assign(new Error(message),{status,code});
export function readQianyiCredentials(env=process.env){
 const path=env.LOONGJUMP_QIANYI_CREDENTIALS_FILE||'secrets/qianyi_credentials.json';
 try{if(statSync(path).mode&0o077)throw Error();const c=JSON.parse(readFileSync(path,'utf8'));
  if(typeof c.appId!=='string'||!c.appId.trim()||typeof c.appSecret!=='string'||!c.appSecret.trim()||!hosts.has(c.baseUrl||'https://www.qianyierp.com'))throw Error();
  return {...c,baseUrl:c.baseUrl||'https://www.qianyierp.com'};
 }catch{return null;}
}
export function signQianyi(params,secret){return createHash('md5').update(Object.keys(params).filter(k=>k!=='sign').sort().map(k=>`${k}=${params[k]}`).join('')+secret).digest('hex');}
export function createQianyiClient(config,{fetchImpl=fetch,now=Date.now,pause=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let lastAt=0,tail=Promise.resolve();
 async function query(serviceType,bizParam){
  const endpoint=typeof serviceType==='string'&&Object.hasOwn(QIANYI_SERVICES,serviceType)&&QIANYI_SERVICES[serviceType];
  if(!endpoint)throw qianyiError(400,'千易连接仅允许已授权的查询接口','SERVICE_NOT_ALLOWED');
  if(!config||!hosts.has(config.baseUrl))throw qianyiError(503,'请配置千易服务端凭据','CONFIGURATION');
  // Serialize calls and cap request rate to avoid bursts from pagination and jobs.
  const previous=tail;let release;tail=new Promise(r=>{release=r;});await previous;
  try{
   await pause(Math.max(0,600-(now()-lastAt)));lastAt=now();
   const fields={appId:config.appId,bizParam:JSON.stringify(bizParam),serviceType,timestamp:String(now())};
   const form=new FormData();for(const[k,v]of Object.entries(fields))form.set(k,v);form.set('sign',signQianyi(fields,config.appSecret));
   let response,outer;try{response=await fetchImpl(`${config.baseUrl}/api/v1/${endpoint}`,{method:'POST',body:form,redirect:'error',signal:AbortSignal.timeout(serviceType==='QUERY_ASN_LIST'?5000:30000)});if(response.ok)outer=await response.json();}catch{throw qianyiError(503,'千易连接超时或返回格式异常，请稍后重试','NETWORK');}
   if(!response.ok)throw qianyiError(503,response.status===429?'千易请求限流，请稍后重试':'千易服务暂不可用',`HTTP_${response.status}`);
   const failure=x=>x?.state==='failure'||x?.notSuccess===true||(x?.errorCode!=null&&!['','0',0].includes(x.errorCode));
   const code=x=>/^[A-Za-z0-9_.-]{1,80}$/.test(String(x?.errorCode||''))?String(x.errorCode):'REMOTE_ERROR';
   if(outer?.state!=='success'||failure(outer))throw qianyiError(502,'千易查询失败，请核对授权与请求范围',code(outer));
   let result;try{result=typeof outer.bizContent==='string'?JSON.parse(outer.bizContent):outer.bizContent;}catch{throw qianyiError(502,'千易返回内容无法解析','INVALID_RESPONSE');}
   if(!result||failure(result))throw qianyiError(502,'千易业务查询未通过，请检查接口权限和参数',code(result));
   return result;
  }finally{release();}
 }
 async function list(serviceType,params={},maxPages=500,pageSize=200){
  if(!Number.isInteger(pageSize)||pageSize<1||pageSize>200)throw qianyiError(400,'分页大小无效','INVALID_PAGE_SIZE');
  let rows=[],total=null;const pageHashes=new Set();
  const logIds=serviceType==='QUERY_INVENTORY_LOG_LIST'?new Set():null;
  for(let page=1;page<=maxPages;page++){
   const request={...params,page,pageSize};
   let d;
   try{d=await query(serviceType,request);}
   catch(error){
    // Retry an interrupted read once, never credentials, business failures or
    // partial lists. Pagination integrity checks still apply to the whole list.
    if(!['QUERY_WAREHOUSE_LIST','QUERY_SIMPLE_LIST_INVENTORY_V2','QUERY_INVENTORY_LOG_LIST','QUERY_RETURN_ORDER_LIST'].includes(serviceType)
     ||error.status!==503||!['NETWORK','HTTP_408','HTTP_429','HTTP_500','HTTP_502','HTTP_503','HTTP_504'].includes(error.code))throw error;
    await pause(error.code==='HTTP_429'?5000:1200);
    d=await query(serviceType,request);
   }
   if(!Array.isArray(d.result))throw qianyiError(502,'千易列表结构异常','INVALID_LIST');
   if(d.total!=null){const n=Number(d.total);if(!Number.isSafeInteger(n)||n<0||total!==null&&n!==total)throw qianyiError(409,'千易数据在分页期间发生变化，请重新同步','CHANGING_PAGE_TOTAL');total=n;}
   if(d.result.length){const h=createHash('sha256').update(JSON.stringify(d.result)).digest('hex');if(pageHashes.has(h))throw qianyiError(502,'千易重复返回同一页，已停止同步','REPEATED_PAGE');pageHashes.add(h);}
   rows.push(...d.result);
   if(total!==null&&rows.length>total)throw qianyiError(502,'千易分页数量不一致','INCOMPLETE_PAGE');
   // Some reports page by SKU, returning several warehouse rows for one SKU.
   // Honor explicit hasMore even when the physical row count differs from pageSize.
   if(d.hasMore!=null&&typeof d.hasMore!=='boolean'||d.hasMore===true&&(!d.result.length||rows.length===total))
    throw qianyiError(502,'千易分页标记与数据不一致','INCOMPLETE_PAGE');
   if((d.hasMore===false||d.hasMore==null&&d.result.length<pageSize)&&total!==null&&rows.length!==total)throw qianyiError(502,'千易数据未完整返回，保留上次结果','INCOMPLETE_PAGE');
   // A shifted page can repeat just one log and conceal a missing shipment line
   // even when the reported total and every whole-page hash look correct.
   if(logIds)for(const row of d.result){
    const id=String(row?.uniqueId??'').trim();
    if(!id)continue; // The persistence layer validates missing and unsafe IDs.
    const key=params.warehouseName?id:JSON.stringify([String(row.warehouseId??row.warehouseName??''),id]);
    if(logIds.has(key))throw qianyiError(409,'千易同仓库存流水编号重复，本次流水未用于核对，请重新同步','DUPLICATE_LOG_ID');
    logIds.add(key);
   }
   if(d.hasMore===false||rows.length===total||d.hasMore==null&&d.result.length<pageSize)return rows;
  }
  throw qianyiError(502,'千易查询超过单次处理范围，请缩短日期范围','PAGE_LIMIT');
 }
 async function orders(params){
  // Official API returns the matching ID list without a total or paging contract.
  const d=await query('QUERY_SALES_ORDER_NUMBER_LIST',params);
  if(!Array.isArray(d.result)||d.result.some(id=>typeof id!=='string'||!id||id.length>50))throw qianyiError(502,'千易订单编号结构异常','INVALID_ORDER_IDS');
  const ids=[...new Set(d.result)];if(ids.length>20000)throw qianyiError(400,'请缩短同步期间','ORDER_LIMIT');
  const chunks=[];let chunk=[],length=0;for(const id of ids){if(chunk.length>=200||length+id.length+1>2000){chunks.push(chunk);chunk=[];length=0;}length+=id.length+(chunk.length?1:0);chunk.push(id);}if(chunk.length)chunks.push(chunk);
  const rows=[];for(const chunk of chunks){const records=await list('QUERY_SALES_ORDER_LIST',{orderNumbers:chunk.join(','),includesSoftDel:1,excludeCombineSkuList:true,returnGiftFlag:true});
   const map=new Map(records.map(r=>[r.orderNumber,r]));if(map.size!==records.length||map.size!==chunk.length||chunk.some(id=>!map.has(id)))throw qianyiError(502,'部分订单详情未返回或重复，已保留上次完整结果','MISSING_ORDER');rows.push(...chunk.map(id=>map.get(id)));
  }return rows;
 }
 return {query,list,orders};
}
