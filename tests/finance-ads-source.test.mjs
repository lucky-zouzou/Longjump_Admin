import test from 'node:test';
import assert from 'node:assert/strict';
import {pullAds} from '../server/finance-ads-source.mjs';

const from='2026-11-02',to='2026-11-04',endpoint='https://api.supermetrics.com/enterprise/v2/query/data/json';
const query={api_key:'FAKE-KEY-TEST',ds_id:'SPAD',ds_accounts:'shop_42',start_date:'yesterday',fields:'expense'};
function config(extra={},input=query){
 return {enabled:true,accountId:'42',shopId:'shop-A',currency:'IDR',queryUrl:endpoint+'?json='+encodeURIComponent(JSON.stringify(input)),...extra};
}
function report(data=[[to,'42','0'],[from,'42','104.20']]){
 return {meta:{status_code:'SUCCESS',query:{ds_accounts:['shop_42'],start_date:from,end_date:to,
  fields:['date','store_id','expense'].map((id,data_column)=>({id,data_column}))},
  result:{total_rows:data.length,data_sampled:false}},data};
}
const response=payload=>async()=>Response.json(payload);

test('saved SPAD query is rebuilt as a read-only, single-store expense query without forwarding secrets or filters',async()=>{
 let request;
 const rows=await pullAds(config({}, {...query,filter:'ignored',settings:{currency:'CNY'}}),{from,to,fetcher:async(url,init)=>{
  request={url,init};
  return Response.json(report());
 }});
 const url=new URL(request.url),init=request.init;
 assert.equal(url.origin+url.pathname,endpoint);
 assert.deepEqual(JSON.parse(url.searchParams.get('json')),{ds_id:'SPAD',ds_accounts:'shop_42',start_date:from,end_date:to,
  fields:'date,store_id,expense',settings:{no_headers:true},max_rows:100});
 assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
 assert.equal(init.headers.Authorization,'Bearer '+query.api_key);assert.ok(init.signal);
 assert.ok(!request.url.includes(query.api_key)&&!JSON.stringify(rows).includes(query.api_key));
 assert.deepEqual(rows.map(r=>[r.date,r.amount,r.currency,r.accountId,r.shopId,r.externalId]),[
  [from,'104.20','IDR','42','shop-A','SPAD:42:'+from],[to,'0.00','IDR','42','shop-A','SPAD:42:'+to]]);
 assert.deepEqual(await pullAds(config({apiKey:query.api_key},{...query,api_key:undefined}),{from,to,fetcher:response(report([]))}),[]);
});

test('disabled source never fetches; invalid destinations, multi-shop scopes and invalid parameters fail before fetch',async()=>{
 let calls=0;
 const args={from,to,fetcher:async()=>{calls++;}};
 assert.deepEqual(await pullAds(undefined,args),[]);assert.deepEqual(await pullAds(config({enabled:false}),args),[]);
 const url=config().queryUrl;
 for(const queryUrl of [' ',url.replace('https:','http:'),url.replace('api.','evil.api.'),url.replace('api.','user@api.'),
  url.replace('.com/', '.com:9999/'),url.replace('data/json','status'),url+'&json={}',url+'#secret']){
  await assert.rejects(pullAds(config({queryUrl}),args));
 }
 for(const invalid of [{ds_id:'SPSL'},{ds_accounts:'all'},{ds_accounts:'1,2'},{ds_accounts:''},{api_key:''}]){
  await assert.rejects(pullAds(config({}, {...query,...invalid}),args));
 }
 for(const invalid of [{shopId:''},{accountId:''},{currency:'CNY'},{apiKey:'OTHER'}]){
  await assert.rejects(pullAds(config(invalid),args));
 }
 for(const invalid of [{to:'2026-11-01'},{from:'2026-09-01'},{to:'2099-11-02'},{from:'2026-02-30'}]){
  await assert.rejects(pullAds(config(),{...args,...invalid}));
 }
 assert.equal(calls,0);
});

test('failed, redirected, oversized or malformed responses do not leak credentials',async()=>{
 for(const fetcher of [
  async()=>{throw Error(config().queryUrl);},async()=>Response.redirect('https://example.test/'+query.api_key),
  async()=>new Response(query.api_key),async()=>new Response(' '.repeat(65537)+JSON.stringify(report())),
  response({meta:{status_code:'RUNNING'},data:[]}),response({...report(),error:{message:query.api_key}})
 ]){
  await assert.rejects(pullAds(config(),{from,to,fetcher}),e=>e.status===502&&!String(e).includes(query.api_key));
 }
});

test('sampled, partial, out-of-scope and ambiguous data reject the entire report; missing expense is never zero',async()=>{
 for(const mutate of [
  r=>r.meta.query.ds_accounts=['other'],r=>r.meta.query.start_date=to,r=>r.meta.query.fields[2].id='balance',
  r=>r.meta.result.data_sampled=true,r=>r.meta.result.total_rows=10,r=>r.meta.paginate={next:'https://example.test/'},
  r=>r.data[1][0]=to,r=>r.data[1][0]='2026-10-31',r=>r.data[1][1]='43',r=>r.data[1].push('extra'),
  ...[null,'',' ','-5','0.004',false,'1,000','1000000001'].map(value=>r=>r.data[1][2]=value)
 ]){
  const payload=report();mutate(payload);
  await assert.rejects(pullAds(config(),{from,to,fetcher:response(payload)}));
 }
});
