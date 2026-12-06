import {operatorWorkspaceActor,parseWorkspace,workspaceHeader} from './operator-workspace.mjs';
import {executionActor} from './execution-access.mjs';
import {financeMode,scopedFinanceRequestAllowed} from './finance-scope.mjs';
import { getChatGPTUser } from "../app/chatgpt-auth";
import { database, ensureSchema, nowIso } from "./database";

export const ROLES = ["管理员", "销售", "运营", "运营主管", "新品开发", "达人BD", "拍摄剪辑", "财务", "供应链", "工厂", "海运", "员工"] as const;
export type Role = (typeof ROLES)[number];
export type Actor = { id:string; email:string; name:string; role:Role; site:string|null; channel:string|null; active:boolean; financeMode?:string|null; executionCapabilities?:string[] };

export async function requireActor(request: Request): Promise<Actor> {
  await ensureSchema();
  const url = new URL(request.url);
  const local = process.env.NODE_ENV === "development" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  const signedIn = await getChatGPTUser();
  if (!signedIn && !local) throw new HttpError(401, "请先登录 ChatGPT");
  const localTestUser=local?String(request.headers.get("x-local-test-user")??"").trim().slice(0,80):"";
  const identity = signedIn ?? (localTestUser
    ? { userId:localTestUser, email:`${localTestUser}@loongjump.local`, displayName:`本地测试 ${localTestUser}` }
    : { userId:"local-admin", email:"admin@loongjump.local", displayName:"本地管理员" });
  const db = database();
  let row = await db.prepare("SELECT * FROM users WHERE id = ?").bind(identity.userId).first<Record<string, unknown>>();
  if (!row) {
    const timestamp = nowIso();
    await db.prepare(`INSERT INTO users (id,email,name,role,site,channel,active,created_at,updated_at)
      VALUES (?,?,?,CASE WHEN (SELECT COUNT(*) FROM users)=0 THEN '管理员' ELSE '运营' END,?,?,1,?,?)`)
      .bind(identity.userId, identity.email, identity.displayName, null, null, timestamp, timestamp).run();
    row = await db.prepare("SELECT * FROM users WHERE id = ?").bind(identity.userId).first<Record<string, unknown>>();
  } else if (row.email !== identity.email || row.name !== identity.displayName) {
    await db.prepare("UPDATE users SET email=?, name=?, updated_at=? WHERE id=?")
      .bind(identity.email, identity.displayName, nowIso(), identity.userId).run();
    row = { ...row, email:identity.email, name:identity.displayName };
  }
  if (!row || Number(row.active) !== 1) throw new HttpError(403, "账号已停用，请联系管理员");
  const progressRead=request.method==='GET' && (url.pathname==='/api/supply-timeline' || url.pathname==='/api/system' && url.searchParams.get('module')==='production-tracking' && [...url.searchParams.entries()].every(([key,value])=>key==='module'||key==='navigation'&&['shell','page','tasks'].includes(value)));
  const staffGuide = progressRead || (url.pathname==='/api/operator-workspaces' && request.method==='GET') || ['/api/employee-assistant','/api/workplace','/api/workplace/files'].includes(url.pathname) && ['GET','POST'].includes(request.method);
  if(!staffGuide && row.role==='员工' && url.pathname.startsWith('/api/') && !(url.pathname==='/api/system' && request.method==='GET' && [...url.searchParams.entries()].every(([key,value])=>key==='module'||key==='navigation'&&['shell','page','tasks'].includes(value)) && ['home','attendance','finance-workbench',null].includes(url.searchParams.get('module'))))throw new HttpError(403,'员工账号仅可使用已授权人员与费用工作区');
  if(!staffGuide && row.role==='拍摄剪辑' && url.pathname.startsWith('/api/') &&
    !(['/api/content-center','/api/content-center/materials'].includes(url.pathname)||url.pathname==='/api/system' && request.method==='GET' &&
      [...url.searchParams.entries()].every(([key,value])=>key==='module'||key==='navigation'&&['shell','page','tasks'].includes(value)) && ['home','content-center','attendance','finance-workbench',null].includes(url.searchParams.get('module'))))
    throw new HttpError(403,'拍摄剪辑账号仅可进入 TikTok 内容中心');
  const pilot = url.pathname === '/api/agent-pilot' && ['GET','POST'].includes(request.method);
  const marketingSamples = ['/api/marketing-samples','/api/inventory/transfers'].includes(url.pathname) && ['GET','POST'].includes(request.method);
  if(!staffGuide && row.role==='达人BD'&&url.pathname.startsWith('/api/')&&!(url.pathname==='/api/creators'||marketingSamples||pilot||url.pathname==='/api/system'&&request.method==='GET'))throw new HttpError(403,'达人BD账号仅可访问已分配的达人协作及脱敏生产动态');
  const mode=await financeMode(db,row);if(mode==='scoped'&&!scopedFinanceRequestAllowed(request))throw new HttpError(403,'范围财务仅可访问已授权组织的费用与审批，中央账册由总部财务管理');
  const result=await executionActor(db,{ financeMode:mode,id:String(row.id), email:String(row.email), name:String(row.name), role:row.role as Role, site:row.site ? String(row.site) : null, channel:row.channel ? String(row.channel) : null, active:true });
  if(result.role!=='运营')return result;
  const personal=progressRead||url.pathname==='/api/operator-workspaces';
  return await operatorWorkspaceActor(db,result,personal?null:parseWorkspace(request.headers.get(workspaceHeader)||(request.method==='GET'?url.searchParams.get('_workspace'):null)));
}

export function requireRole(actor: Actor, roles: Role[]) {
  if (!roles.includes(actor.role)) throw new HttpError(403, "当前账号没有执行此操作的权限");
}
export function requireScope(actor: Actor, site: string, channel: string) {
  if (actor.role === "运营" && (actor.site !== site || actor.channel !== channel)) {
    throw new HttpError(403, "运营账号只能操作本人负责的站点和渠道");
  }
}
export class HttpError extends Error {
  constructor(public status:number, message:string) { super(message); }
}
