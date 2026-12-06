import {supplyFollowups,saveSupplyFollowup} from '../../../lib/supply-followup.mjs';
import {database,ensureSchema} from '../../../lib/database';
import {requireActor} from '../../../lib/auth';
import {readSupplyTimeline} from '../../../lib/supply-timeline.mjs';
export async function GET(request:Request){
 try{
  await ensureSchema();const actor=await requireActor(request);
  return Response.json(await supplyFollowups(database(),actor,await readSupplyTimeline(database(),actor,{month:new URL(request.url).searchParams.get('month')||''})),{headers:{'Cache-Control':'private, no-store'}});
 }catch(error){const e=error as {status?:number;message?:string};if(e.status)return Response.json({error:e.message},{status:e.status});console.error('Supply timeline read failed',error);return Response.json({error:'备货进度读取失败，请重试'},{status:500});}
}

export async function POST(request:Request){try{if(request.headers.get('origin')!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403});const a=await requireActor(request),raw=await request.text();if(raw.length>5000)return Response.json({error:'内容过长'},{status:413});let p;try{p=JSON.parse(raw);}catch{return Response.json({error:'请求格式无效'},{status:400});}if(!p||typeof p!=='object'||Array.isArray(p))return Response.json({error:'请求格式无效'},{status:400});return Response.json(await saveSupplyFollowup(database(),a,p));}catch(e){const x=e as Error&{status?:number};return Response.json({error:x.status?x.message:'跟进保存失败，请重试'},{status:x.status||500});}}
