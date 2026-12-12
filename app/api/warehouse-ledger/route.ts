import {database} from '../../../lib/database';
import {requireActor,HttpError} from '../../../lib/auth';
import {ConflictError} from '../../../lib/atomic.mjs';
import {WarehouseLedgerError,readWarehouseLedger,mutateWarehouseLedger} from '../../../lib/warehouse-ledger.mjs';
const headers={'Cache-Control':'private,no-store'};
function error(e:unknown){if(e instanceof HttpError||e instanceof ConflictError||e instanceof WarehouseLedgerError)return Response.json({error:e.message},{status:e.status,headers});if(/UNIQUE|CHECK|guard_|immutable/i.test(String(e)))return Response.json({error:'来源、数量或版本已变化，本次未生效，请刷新核对'},{status:409,headers});console.error('Warehouse ledger',e);return Response.json({error:'仓库底账暂时不可用'},{status:500,headers});}
export async function GET(request:Request){try{return Response.json(await readWarehouseLedger(database(),await requireActor(request)),{headers});}catch(e){return error(e);}}
export async function POST(request:Request){try{const a=await requireActor(request);if(request.headers.get('origin')!==new URL(request.url).origin)throw new HttpError(403,'请求来源无效');const raw=await request.text();if(raw.length>500000)throw new HttpError(413,'本次数据过多');let p;try{p=JSON.parse(raw);if(!p||typeof p!=='object'||Array.isArray(p))throw Error();}catch{throw new HttpError(400,'请求格式无效');}return Response.json(await mutateWarehouseLedger(database(),a,p),{headers});}catch(e){return error(e);}}
