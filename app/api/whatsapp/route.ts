import {env} from 'cloudflare:workers';
import {database} from '../../../lib/database';
import {requireActor,HttpError} from '../../../lib/auth';
import {ConflictError} from '../../../lib/atomic.mjs';
import {actWhatsApp,readWhatsApp} from '../../../lib/whatsapp-sales.mjs';
import {bodyBytes,parseBody,WhatsAppError} from '../../../lib/whatsapp-core.mjs';

const config=()=>typeof env.readWhatsAppConfig==='function'?env.readWhatsAppConfig():{};
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
function problem(error:unknown){
 if(error instanceof WhatsAppError||error instanceof HttpError||error instanceof ConflictError)return reply({error:error.message},error.status);
 if(/UNIQUE constraint/.test(String(error)))return reply({error:'已处理，请刷新 / Sudah diproses'},409);
 return reply({error:'WhatsApp 暂不可用，请刷新核对 / WhatsApp belum tersedia'},503);
}
export async function GET(request:Request){
 try{
  const actor=await requireActor(request);
  const key=new URL(request.url).searchParams.get('key');
  return reply(await readWhatsApp(database(),actor,key,config()));
 }catch(error){return problem(error)}
}
export async function POST(request:Request){
 try{
  if(request.headers.get('origin')!==new URL(request.url).origin||!request.headers.get('content-type')?.startsWith('application/json'))throw new HttpError(403,'请求来源或类型无效');
  const actor=await requireActor(request);
  return reply(await actWhatsApp(database(),actor,parseBody(await bodyBytes(request,32000)),config(),{bucket:env.WHOLESALE_FILES}));
 }catch(error){return problem(error)}
}
