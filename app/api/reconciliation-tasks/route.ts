import {database} from '../../../lib/database';
import {requireActor} from '../../../lib/auth';
import {readAssignedCase,updateAssignedCase} from '../../../lib/reconciliation-work.mjs';
const headers={'Cache-Control':'private, no-store'};
function error(e:unknown){const x=e as Error&{status?:number};return Response.json({error:x.status?x.message:'任务读取失败，请重试'},{status:x.status||500,headers});}
export async function GET(request:Request){try{return Response.json(await readAssignedCase(database(),await requireActor(request),new URL(request.url).searchParams.get('key')||''),{headers});}catch(e){return error(e);}}
export async function POST(request:Request){try{if(request.headers.get('origin')!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403,headers});const a=await requireActor(request),raw=await request.text();if(raw.length>10000)return Response.json({error:'内容过长'},{status:413,headers});let p;try{p=JSON.parse(raw);}catch{return Response.json({error:'请求格式无效'},{status:400,headers});}if(!p||typeof p!=='object'||Array.isArray(p))return Response.json({error:'请求格式无效'},{status:400,headers});return Response.json(await updateAssignedCase(database(),a,p),{headers});}catch(e){return error(e);}}
