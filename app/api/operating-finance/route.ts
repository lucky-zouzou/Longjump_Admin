import {database} from '../../../lib/database';
import {requireActor} from '../../../lib/auth';
import {readOperatingFinance,mutateOperatingFinance} from '../../../lib/operating-finance.mjs';
const headers={'Cache-Control':'private, no-store'};
function error(e:unknown){const x=e as Error&{status?:number};if(!x.status)console.error('Operating finance',e);return Response.json({error:x.status?x.message:'经营核算暂不可用，请稍后重试'},{status:x.status||500,headers});}
export async function GET(request:Request){try{const data=await readOperatingFinance(database(),await requireActor(request),Object.fromEntries(new URL(request.url).searchParams));return 'csv' in data?new Response(data.csv,{headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(data.filename)}`}}):Response.json(data,{headers});}catch(e){return error(e);}}
export async function POST(request:Request){
 try{
  if(request.headers.get('origin')!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403,headers});
  const a=await requireActor(request),raw=await request.text();
  const tooLong=()=>Response.json({error:'内容过长'},{status:413,headers});
  // Allow up to 50 rows with individual references and evidence. Keep
  // the existing limit for single statements and operating ledger edits.
  if(raw.length>180000)return tooLong();
  let p;
  try{p=JSON.parse(raw);}catch{return Response.json({error:'请求格式无效'},{status:400,headers});}
  if(!p||typeof p!=='object'||Array.isArray(p))return Response.json({error:'请求格式无效'},{status:400,headers});
  if(raw.length>20000&&!['costStatementBatchAds','costStatementBatchReview'].includes(p.action))return tooLong();
  return Response.json(await mutateOperatingFinance(database(),a,p),{headers});
 }catch(e){return error(e);}
}
