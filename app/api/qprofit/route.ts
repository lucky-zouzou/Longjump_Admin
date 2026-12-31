import {database,ensureSchema} from '../../../lib/database';
import {requireActor} from '../../../lib/auth';
import {readQprofit} from '../../../lib/qprofit-report.mjs';
import {mutateQprofit} from '../../../lib/qprofit-ledger.mjs';

const headers={'Cache-Control':'private, no-store'};
function failure(error:unknown){
 const e=error as {status?:number;message?:string};
 return Response.json({error:e.status?e.message:'千易运营毛利暂不可用，请重试'},{status:e.status||500,headers});
}
export async function GET(request:Request){
 try{
  await ensureSchema();
  const actor=await requireActor(request);
  return Response.json(await readQprofit(database(),actor,Object.fromEntries(new URL(request.url).searchParams)),{headers});
 }catch(e){return failure(e);}
}
export async function POST(request:Request){
 try{
  if(request.headers.get('origin')!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403,headers});
  await ensureSchema();
  const actor=await requireActor(request);
  const raw=await request.text();
  if(raw.length>2000000)return Response.json({error:'数据过大，请按 500 行分块导入'},{status:413,headers});
  let body;
  try{body=JSON.parse(raw);}catch{return Response.json({error:'请求格式无效'},{status:400,headers});}
  return Response.json(await mutateQprofit(database(),actor,body),{headers});
 }catch(e){return failure(e);}
}
