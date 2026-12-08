import {readFinanceSalesSource} from '../../../lib/finance-sales-source.mjs';
import {database,ensureSchema} from '../../../lib/database';
import {requireActor} from '../../../lib/auth';
import {readFinanceSales} from '../../../lib/finance-sales-dashboard.mjs';
export async function GET(request:Request){
 try{await ensureSchema();const actor=await requireActor(request);const query=Object.fromEntries(new URL(request.url).searchParams);return Response.json(await (query.source?readFinanceSalesSource:readFinanceSales)(database(),actor,query),{headers:{'Cache-Control':'private, no-store'}});}
 catch(e){const error=e as {status?:number;message?:string};if(!error.status)console.error('Finance sales read failed',e);return Response.json({error:error.status?error.message:'销售看板暂未加载完成，请重试'},{status:error.status||500});}
}
