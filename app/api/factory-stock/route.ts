import {database} from '../../../lib/database';
import {requireActor,HttpError} from '../../../lib/auth';
import {ConflictError} from '../../../lib/atomic.mjs';
import {FactoryDocumentError} from '../../../lib/purchase-documents.mjs';
import {readFactoryStock,mutateFactoryStock} from '../../../lib/factory-stock.mjs';
function error(e:unknown){if(e instanceof HttpError||e instanceof FactoryDocumentError||e instanceof ConflictError)return Response.json({error:e.message},{status:e.status});if(/UNIQUE|CHECK|guard_|immutable/.test(String(e)))return Response.json({error:'编号重复或库存已变化，请刷新核对'},{status:409});console.error('Factory stock',e);return Response.json({error:'工厂成品仓暂时不可用'},{status:500});}
export async function GET(request:Request){try{return Response.json(await readFactoryStock(database(),await requireActor(request)));}catch(e){return error(e);}}
export async function POST(request:Request){try{const a=await requireActor(request);if(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin)throw new HttpError(403,'请求来源无效');const raw=await request.text();if(raw.length>2e6)throw new HttpError(413,'文件过大');let p;try{p=JSON.parse(raw);if(!p||typeof p!=='object'||Array.isArray(p))throw Error();}catch{throw new HttpError(400,'请求格式无效');}return Response.json(await mutateFactoryStock(database(),a,p));}catch(e){return error(e);}}
