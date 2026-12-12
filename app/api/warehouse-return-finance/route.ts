import {database,ensureSchema} from '../../../lib/database';
import {requireActor,HttpError} from '../../../lib/auth';
import {readWarehouseReturnFinance,mutateWarehouseReturnFinance} from '../../../lib/warehouse-return-finance.mjs';
const headers={'Cache-Control':'private, no-store'};
function error(e:unknown){const x=e as {status?:number;message?:string};if(x.status)return Response.json({error:x.message},{status:x.status,headers});if(/UNIQUE|CHECK|guard_|immutable/i.test(String(e)))return Response.json({error:'来源或版本已变化，本次未生效，请刷新核对'},{status:409,headers});console.error('Warehouse return finance',e);return Response.json({error:'退货财务核定暂时不可用'},{status:500,headers});}
export async function GET(request:Request){try{await ensureSchema();return Response.json(await readWarehouseReturnFinance(database(),await requireActor(request)),{headers});}catch(e){return error(e);}}
export async function POST(request:Request){try{await ensureSchema();if(request.headers.get('origin')!==new URL(request.url).origin)throw new HttpError(403,'请求来源无效');const a=await requireActor(request),raw=await request.text();if(raw.length>30000)throw new HttpError(413,'本次内容过大');let p;try{p=JSON.parse(raw);if(!p||typeof p!=='object'||Array.isArray(p))throw Error();}catch{throw new HttpError(400,'请求格式无效');}return Response.json(await mutateWarehouseReturnFinance(database(),a,p),{headers});}catch(e){return error(e);}}
