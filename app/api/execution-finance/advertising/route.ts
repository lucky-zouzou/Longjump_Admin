import {database} from '../../../../lib/database';
import {requireActor} from '../../../../lib/auth';
import {executionAdvertising} from '../../../../lib/execution-finance.mjs';
export async function GET(request:Request){try{return Response.json(await executionAdvertising(database(),await requireActor(request),Object.fromEntries(new URL(request.url).searchParams)),{headers:{'Cache-Control':'private,no-store'}});}catch(e){return Response.json({error:e instanceof Error?e.message:'无法读取广告数据'},{status:e instanceof Error&&'status' in e?Number(e.status):500});}}
