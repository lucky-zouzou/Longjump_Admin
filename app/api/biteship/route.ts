import {env} from 'cloudflare:workers';
import {requireActor,type Actor} from '../../../lib/auth';

type Biteship={
  list:(a:Actor,filter:Record<string,string>)=>Promise<unknown>;
  mutate:(a:Actor,payload:unknown)=>Promise<unknown>;
};
const response=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
function problem(err:unknown){
  if(err instanceof Error&&'status' in err&&[400,401,403,404,409,413,502,503].includes(Number(err.status)))
    return response({error:err.message},Number(err.status));
  return response({error:'物流服务暂不可用，请先刷新核对预约状态'},503);
}
function service(){
  return env.biteship as Biteship|undefined;
}
export async function GET(request:Request){
  try{
    const actor=await requireActor(request),api=service();
    if(!api)return response({error:'当前服务器未配置物流服务'},503);
    return response(await api.list(actor,Object.fromEntries(new URL(request.url).searchParams)));
  }catch(e){return problem(e)}
}
export async function POST(request:Request){
  try{
    const actor=await requireActor(request),api=service();
    if(!api)return response({error:'当前服务器未配置物流服务'},503);
    if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('content-type')?.split(';')[0]!=='application/json')
      return response({error:'请求来源或格式无效'},403);
    const reader=request.body?.getReader();
    if(!reader)return response({error:'请提交物流数据'},400);
    const decoder=new TextDecoder();
    let text='',size=0;
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>65536){await reader.cancel();return response({error:'请分批操作'},413)}
      text+=decoder.decode(value,{stream:true});
    }
    let body;
    try{body=JSON.parse(text+decoder.decode())}catch{return response({error:'请求格式错误'},400)}
    return response(await api.mutate(actor,body));
  }catch(e){return problem(e)}
}
