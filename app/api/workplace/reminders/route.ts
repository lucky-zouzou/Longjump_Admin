import {env} from 'cloudflare:workers';
import {database,ensureSchema} from '../../../../lib/database';
import {requireActor} from '../../../../lib/auth';
import {fail} from '../../../../lib/workplace-common.mjs';
import {readFeishuReminders,previewFeishuReminders,saveFeishuReminders,routeFeishuReminder,testFeishuReminder} from '../../../../lib/feishu-reminders.mjs';
import {workplaceError} from '../route';
const runtime=env as unknown as {readFeishuCredentials?:()=>{appId:string;appSecret:string}|null};
const headers={'Cache-Control':'private,no-store'};
export async function GET(request:Request){try{await ensureSchema();return Response.json(await readFeishuReminders(database(),await requireActor(request)),{headers});}catch(e){return workplaceError(e);}}
export async function POST(request:Request){try{
 if(request.headers.get('origin')!==new URL(request.url).origin)return Response.json({error:'请求来源无效'},{status:403});
 await ensureSchema();const actor=await requireActor(request),db=database();
 // Authorize before reading any private credentials or doing a provider call.
 await readFeishuReminders(db,actor);
 const raw=await request.text();if(raw.length>16000)fail('内容过大',413);let p;try{p=JSON.parse(raw);}catch{fail('格式错误');}if(!p||typeof p!=='object'||Array.isArray(p))fail('格式错误');
 let result;
 if(p.action==='preview')result=await previewFeishuReminders(db,actor);
 else if(p.action==='route')result=await routeFeishuReminder(db,actor,p);
 else if(p.action==='settings')result=await saveFeishuReminders(db,actor,p,p.enabled?runtime.readFeishuCredentials?.():null);
 else if(p.action==='test')result=await testFeishuReminder(db,actor,p,runtime.readFeishuCredentials?.());
 else fail('提醒操作无效');
 return Response.json(result,{headers});
 }catch(e){return workplaceError(e);}}
