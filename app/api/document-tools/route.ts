import {env} from 'cloudflare:workers';
import {requireActor,HttpError,type Actor} from '../../../lib/auth';
type Documents={
 list:(a:Actor)=>Promise<unknown>;
 vision:(a:Actor,kind:string,data:Uint8Array,mime:string)=>Promise<unknown>;
 report:(a:Actor,key:string,target:string)=>Promise<{ext:string;bytes:Uint8Array;version:string;hash:string}>;
 probe:(a:Actor)=>Promise<unknown>;
};
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers});
function fail(e:unknown){
 if(e instanceof Error&&'status' in e&&[400,401,403,409,413,429,503].includes(Number(e.status)))return reply({error:e.message},Number(e.status));
 return reply({error:'资料服务暂不可用，未导入任何单据'},503);
}
function service(){
 const s=env.documents as Documents|undefined;
 if(!s)throw new HttpError(503,'当前环境未启用外部资料服务');
 return s;
}
export async function GET(request:Request){
 try{return reply(await service().list(await requireActor(request)))}
 catch(e){return fail(e)}
}
export async function POST(request:Request){
 try{
  const url=new URL(request.url),q=url.searchParams;
  if(request.headers.get('origin')!==url.origin)throw new HttpError(403,'请求来源无效');
  const actor=await requireActor(request),s=service();
  const mode=q.get('mode');
  if(mode==='storage')return reply(await s.probe(actor));
  if(mode==='report'){
   const file=await s.report(actor,q.get('key')||'',q.get('target')||'');
   return new Response(new Uint8Array(file.bytes),{headers:{...headers,'Content-Type':'application/octet-stream',
    'Content-Disposition':'attachment; filename="report.'+file.ext+'"','X-Report-Format':file.ext,'X-Report-Digest':file.hash}});
  }
  if(mode!=='vision'||request.headers.get('x-confirm-review')!=='1')throw new HttpError(400,'请先确认图片可以交给 Google Vision 识别');
  const reader=request.body?.getReader(),limit=4*1024*1024;
  const large=()=>new HttpError(413,'图片不能超过 4 MB');
  if(!reader)throw new HttpError(400,'请选择图片');
  if(Number(request.headers.get('content-length'))>limit)throw large();
  const chunks:Uint8Array[]=[];
  let size=0;
  while(true){
   const {done,value}=await reader.read();if(done)break;
   size+=value.length;
   if(size>limit){await reader.cancel();throw large()}
   chunks.push(value);
  }
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
  return reply(await s.vision(actor,q.get('kind')||'',bytes,request.headers.get('content-type')||''));
 }catch(e){return fail(e)}
}
