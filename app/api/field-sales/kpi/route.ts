import {database,ensureSchema} from '../../../../lib/database';
import {requireActor} from '../../../../lib/auth';
import {fieldError} from '../route';
import {readKpi,mutateKpi} from '../../../../lib/field-kpi.mjs';

export async function GET(request:Request){
  try{
    await ensureSchema();
    const params = new URL(request.url).searchParams;
    const data = await readKpi(database(),await requireActor(request),params.get('month')||undefined,params.get('salesUserId')||'');
    return Response.json(data,{headers:{'Cache-Control':'private, no-store'}});
  }catch(error){return fieldError(error);}
}
export async function POST(request:Request){
  try{
    const origin = request.headers.get('origin');
    if(origin && origin!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403});
    if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return Response.json({error:'需要 JSON 请求'},{status:415});
    await ensureSchema();
    const actor=await requireActor(request);
    const text=await request.text();
    if(text.length>(actor.role==='管理员'?524288:16000))return Response.json({error:'请求过大'},{status:413});
    const result=await mutateKpi(database(),actor,JSON.parse(text));
    return Response.json(result,{headers:{'Cache-Control':'private, no-store'}});
  }catch(error){
    if(error instanceof SyntaxError)return Response.json({error:'JSON 格式无效'},{status:400});
    return fieldError(error);
  }
}
