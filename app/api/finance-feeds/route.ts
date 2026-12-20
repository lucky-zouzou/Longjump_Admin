import {env} from 'cloudflare:workers';
import {database} from '../../../lib/database';
import {requireActor, type Actor} from '../../../lib/auth';
import {feedKind,FeedError} from '../../../lib/finance-feed-format.mjs';
import {importFeeds,decideFeed,readFinanceFeeds,requireFeedAccess} from '../../../lib/finance-feeds.mjs';
import {applyBatchAds} from '../../../lib/finance-ads-batch.mjs';

type Connector = {
  settings:(kind:string)=>{enabled:boolean;automatic:boolean;bankAccounts:string[];running:boolean};
  sync:(kind:string,a:Actor)=>Promise<unknown>;
};
const connector=()=>env.financeFeeds as Connector|undefined;
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
function error(e:unknown){
  if(e instanceof Error&&'status' in e&&[400,401,403,409,413,503].includes(Number(e.status)))return reply({error:e.message},Number(e.status));
  if(/UNIQUE constraint|guard_|immutable|CHECK constraint/i.test(String(e)))return reply({error:'流水或原单已变化，未重复保存。请刷新核对'},409);
  return reply({error:'对账暂不可用，请刷新后核对原单'},500);
}
export async function GET(request:Request){
  try{
    const a=await requireActor(request),db=database();
    await requireFeedAccess(db,a);
    const filter=Object.fromEntries(new URL(request.url).searchParams),kind=feedKind(filter.kind||'bank');
    const config=connector()?.settings(kind);
    const result=await readFinanceFeeds(db,a,filter,config);
    return reply({...result,enabled:!!config?.enabled,automatic:!!config?.automatic,running:!!config?.running});
  }catch(e){return error(e)}
}
export async function POST(request:Request){
  try{
    const a=await requireActor(request),db=database();
    await requireFeedAccess(db,a);
    if(request.headers.get('origin')!==new URL(request.url).origin||!request.headers.get('content-type')?.startsWith('application/json'))throw new FeedError('请求来源或类型无效',403);
    const limit=1500000,tooLarge=()=>new FeedError('请分批上传流水',413);
    if(Number(request.headers.get('content-length'))>limit)throw tooLarge();
    const reader=request.body?.getReader();
    if(!reader)throw new FeedError('请提交流水数据');
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let size=0,text='';
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();throw tooLarge()}
      try{text+=decoder.decode(value,{stream:true})}
      catch{throw new FeedError('请使用 UTF-8 编码')}
    }
    let p;
    try{p=JSON.parse(text+decoder.decode())}catch{throw new FeedError('请求格式错误')}
    const kind=feedKind(p?.kind);
    if(p.action==='sync'){
      const service=connector();
      if(!service)throw new FeedError('此环境仅支持文件导入',409);
      return reply(await service.sync(kind,a));
    }
    if(['preview','import'].includes(p.action))return reply(await importFeeds(db,a,kind,p.rows,{save:p.action==='import',replace:p.replace===true}));
    if(p.action==='batchAds'&&kind==='ads')return reply(await applyBatchAds(db,a,p));
    return reply(await decideFeed(db,a,p,connector()?.settings(kind)));
  }catch(e){return error(e)}
}
