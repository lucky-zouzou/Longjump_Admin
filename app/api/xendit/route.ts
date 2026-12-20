import {env} from 'cloudflare:workers';
import {requireActor,type Actor} from '../../../lib/auth';

type Service={
  list:(a:Actor,f:Record<string,string>)=>Promise<unknown>;
  mutate:(a:Actor,p:unknown)=>Promise<unknown>;
};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
function failure(e:unknown){
  if(e instanceof Error&&'status' in e&&[400,401,403,409,502,503].includes(Number(e.status)))
    return reply({error:e.message},Number(e.status));
  return reply({error:'收款状态尚未确认，请核对原链接后再试'},503);
}
export async function GET(request:Request){
  try{
    const a=await requireActor(request),service=env.xendit as Service|undefined;
    if(!service)return reply({error:'当前环境未启用在线收款'},503);
    return reply(await service.list(a,Object.fromEntries(new URL(request.url).searchParams)));
  }catch(e){return failure(e)}
}
export async function POST(request:Request){
  try{
    if(request.headers.get('origin')!==new URL(request.url).origin||
       !request.headers.get('content-type')?.startsWith('application/json'))return reply({error:'请求来源无效'},403);
    const a=await requireActor(request),service=env.xendit as Service|undefined;
    if(!service)return reply({error:'当前环境未启用在线收款'},503);
    const reader=request.body?.getReader();
    if(!reader)return reply({error:'请填写订单资料'},400);
    let size=0,body='';
    const decoder=new TextDecoder();
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>4096){await reader.cancel();return reply({error:'资料过长'},413)}
      body+=decoder.decode(value,{stream:true});
    }
    let p;
    try{p=JSON.parse(body+decoder.decode())}catch{return reply({error:'资料格式错误'},400)}
    return reply(await service.mutate(a,p));
  }catch(e){return failure(e)}
}
