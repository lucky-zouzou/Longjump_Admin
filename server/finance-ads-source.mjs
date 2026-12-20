import {date,fail} from '../lib/cost-profit-model.mjs';
import {adDay,adAmount,adsReference} from '../lib/finance-ads-match.mjs';
import {readPayload} from '../lib/sales-fx.mjs';

const endpoint='https://api.supermetrics.com/enterprise/v2/query/data/json';
const fields=['date','store_id','expense'];

// Parse the saved query as configuration only. Never forward its URL, options,
// campaign filters, currency conversions or credentials to a supplied host.
function savedQuery(config){
 let url,input;
 try{
  url=new URL(config.queryUrl);
  input=JSON.parse(url.searchParams.get('json'));
 }catch{fail('请配置 Supermetrics Shopee Ads 的完整 JSON 查询链接');}
 if(url.origin+url.pathname!==endpoint||url.username||url.password||url.hash||
    url.searchParams.getAll('json').length!==1||url.searchParams.getAll('api_key').length>1||
    [...url.searchParams.keys()].some(key=>!['json','api_key','pretty'].includes(key))){
  fail('仅允许 Supermetrics 官方 HTTPS JSON 查询接口');
 }
 const account=input?.ds_accounts;
 if(input?.ds_id!=='SPAD'||typeof account!=='string'||!/^[\w-]{1,100}$/.test(account)||/^all$/i.test(account)){
  fail('须指定单个 Shopee Ads 数据源账号');
 }
 const keys=[config.apiKey,input.api_key,url.searchParams.get('api_key')].filter(Boolean);
 if(new Set(keys).size!==1||typeof keys[0]!=='string'||!/^[\x21-\x7e]{1,512}$/.test(keys[0])){
  fail('Supermetrics API 访问密钥缺失或配置冲突');
 }
 return {key:keys[0],account};
}

async function request({key,account},from,to,fetcher){
 const url=new URL(endpoint);
 url.searchParams.set('json',JSON.stringify({
  ds_id:'SPAD',ds_accounts:account,start_date:from,end_date:to,
  fields:fields.join(','),settings:{no_headers:true},max_rows:100
 }));
 try{
  const response=await fetcher(url.href,{
   method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000),
   headers:{Authorization:'Bearer '+key,Accept:'application/json'}
  });
  if(response.ok&&!response.redirected)return await readPayload(response);
 }catch{
  // Network and parsing errors may contain credentials, raw URLs or response text.
 }
 fail('Supermetrics 查询失败，请检查授权、网络或响应大小后重试',502);
}

function validateReport(report,account,from,to){
 const {meta,data}=report??{};
 if(meta?.status_code!=='SUCCESS'||report.error||!Array.isArray(data)){
  fail('广告查询尚未成功，请稍后重试；未返回数据不计为零',502);
 }
 const query=meta.query??report.query,result=meta.result??report.result;
 const paginate=meta.paginate??report.paginate;
 if(result?.data_sampled||paginate?.prev||paginate?.next||data.length>=100||
    (result?.total_rows!=null&&result.total_rows!==data.length)){
  fail('广告报表含抽样或分页，暂不导入',502);
 }
 if(query&&(query.start_date!==from||query.end_date!==to||
    !Array.isArray(query.ds_accounts)||query.ds_accounts.length!==1||String(query.ds_accounts[0])!==account)){
  fail('广告报表的期间或数据源账号不符',502);
 }
 const columns=query?.fields;
 if(columns!=null&&(!Array.isArray(columns)||columns.length!==fields.length||
    fields.some((id,i)=>!columns.some((c,j)=>(c?.id??c?.field_id)===id&&(c.data_column??j)===i)))){
  fail('广告报表字段不符，须返回日期、店铺 ID 和广告实际消耗',502);
 }
 return data;
}

export async function pullAds(config,{from,to,fetcher=fetch}={}){
 if(config?.enabled!==true)return [];
 const {accountId,shopId,currency}=config;
 const source=savedQuery(config);
 adDay(to,currency);
 if(date(from)!==from||from>to||Date.parse(to)-Date.parse(from)>30*86400000)fail('广告消耗每次最多查询 31 个完整日');
 if(typeof shopId!=='string'||!/^[\w-]{1,100}$/.test(shopId))fail('缺少有效的千易店铺 ID');
 adsReference(accountId,from);
 const data=validateReport(await request(source,from,to,fetcher),source.account,from,to);
 const seen=new Set();
 return data.map(row=>{
  if(!Array.isArray(row)||row.length!==3)fail('广告报表须按天、按店铺汇总',502);
  const [day,store,expense]=row;
  if((typeof store!=='string'&&!Number.isSafeInteger(store))||String(store)!==accountId)fail('广告报表的店铺 ID 与绑定账号不一致',502);
  if(date(day)!==day||day<from||day>to||seen.has(day))fail('广告报表日期越界或同店同日重复，请核对整店汇总',502);
  seen.add(day);
  const externalId=adsReference(accountId,day);
  return {externalId,date:day,amount:adAmount(expense),currency,shopId,accountId,
   reference:externalId,memo:'Supermetrics · Shopee CPC 实际消耗'};
 }).sort((a,b)=>a.date.localeCompare(b.date));
}
