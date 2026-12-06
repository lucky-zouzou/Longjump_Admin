import {database} from '../../../lib/database';
import {requireActor} from '../../../lib/auth';
import {operatorWorkspaces} from '../../../lib/operator-workspace.mjs';
import {previewOperatorShops,importOperatorShops} from '../../../lib/operator-shop-import.mjs';
const headers={'Cache-Control':'private, no-store'};
function error(e:unknown){const err=e as Error&{status?:number};return Response.json({error:err.status?err.message:'工作区配置暂不可用'},{status:err.status||500,headers});}
export async function GET(request:Request){try{const a=await requireActor(request);return Response.json(a.role==='管理员'&&new URL(request.url).searchParams.get('mode')!=='switcher'?await previewOperatorShops(database(),a):await operatorWorkspaces(database(),a),{headers});}catch(e){return error(e);}}
export async function POST(request:Request){try{
 if(request.headers.get('origin')!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403,headers});
 const a=await requireActor(request),raw=await request.text();if(raw.length>10000)return Response.json({error:'内容过长'},{status:413,headers});
 let p;try{p=JSON.parse(raw);}catch{return Response.json({error:'请求格式无效'},{status:400,headers});}
 if(!p||typeof p!=='object'||Array.isArray(p)||!['preview','import'].includes(p.action)||p.owners!==undefined&&(!p.owners||typeof p.owners!=='object'||Array.isArray(p.owners)))return Response.json({error:'请求格式无效'},{status:400,headers});
 return Response.json(p.action==='import'?await importOperatorShops(database(),a,p):await previewOperatorShops(database(),a,p.owners),{headers});
 }catch(e){return error(e);}}
