import {database} from '../../../lib/database';
import {requireActor} from '../../../lib/auth';
import {readPlatformAppeals,mutatePlatformAppeals} from '../../../lib/platform-appeals.mjs';
const headers={'Cache-Control':'private,no-store'};
function error(e:unknown){const x=e as Error&{status?:number};const conflict=/UNIQUE|CHECK|guard_|closed finance|immutable/.test(String(e));return Response.json({error:x.status?x.message:conflict?'凭据重复或来源已变化，请刷新核对':'暂时无法处理，请重试'},{status:x.status||(conflict?409:500),headers});}
export async function GET(request:Request){try{return Response.json(await readPlatformAppeals(database(),await requireActor(request),{search:new URL(request.url).searchParams.get('search')||''}),{headers});}catch(e){return error(e);}}
export async function POST(request:Request){try{if(request.headers.get('origin')!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403,headers});const a=await requireActor(request),raw=await request.text();if(raw.length>20000)return Response.json({error:'内容过长'},{status:413,headers});let p;try{p=JSON.parse(raw);if(!p||typeof p!=='object'||Array.isArray(p))throw Error();}catch{return Response.json({error:'请求格式无效'},{status:400,headers});}return Response.json(await mutatePlatformAppeals(database(),a,p),{headers});}catch(e){return error(e);}}
