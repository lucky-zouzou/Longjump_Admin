import {rows,fail,event} from './workplace-common.mjs';
import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {feishuCredentialIdentity} from './feishu-sync.mjs';
import {createFeishuMessageClient} from './feishu-message-client.mjs';
import {collectReminderTasks,digestKey,reminderMessage,reminderTaskKey,reminderTaskUrl,expandReminderTasks} from './task-reminder-routing.mjs';
import {workspaceTasks} from './workspace-tasks.mjs';

const readSettings=db=>db.prepare("SELECT * FROM feishu_reminder_settings WHERE id='global'").first();
const stamp=now=>new Date(now||Date.now()).toISOString();
const view=s=>({version:s.version,enabled:!!s.enabled,digestMinute:s.digest_minute,urgentMinute:s.urgent_minute,weekdays:JSON.parse(s.weekdays_json),recipientIds:JSON.parse(s.recipients_json),verifiedAt:s.verified_at,timezone:'Asia/Shanghai'});
async function admin(db,actor){const u=await db.prepare("SELECT id,name,role FROM users WHERE id=? AND active=1 AND role='管理员'").bind(actor?.id||'').first();if(!u)fail('仅管理员配置飞书待办提醒',403);return u;}
async function recipients(db){
 const s=await db.prepare("SELECT app_id FROM feishu_settings WHERE id='global'").first();
 const users=await rows(db,`SELECT u.id,u.name,u.role,u.site,u.channel,l.id link_id,l.version link_version,l.external_user_id,l.id_type,l.app_id,
  p.unit_id current_unit,l.unit_id,w.name unit_name,
  CASE WHEN l.id IS NOT NULL AND p.active=1 AND w.active=1 AND p.unit_id=l.unit_id AND (COALESCE(u.site,'')='' OR u.site=w.site) AND l.app_id=? AND l.id_type='employee_id' THEN 1 ELSE 0 END ready
  FROM users u LEFT JOIN feishu_user_links l ON l.user_id=u.id AND l.active=1
  LEFT JOIN workplace_profiles p ON p.user_id=u.id LEFT JOIN workplace_units w ON w.id=l.unit_id WHERE u.active=1 ORDER BY u.name`,[s.app_id]);
 return users.map(u=>({...u,ready:!!u.ready,issue:!u.link_id?'尚未绑定飞书':u.id_type!=='employee_id'?'考勤工号不能用于发消息，请核对用户 ID 绑定':!u.ready?'员工组织或应用绑定待核对':''}));
}
const publicUser=u=>({id:u.id,name:u.name,role:u.role,site:u.site,ready:u.ready,issue:u.issue});
export async function readFeishuReminders(db,actor){
 await admin(db,actor);const settings=await readSettings(db),users=await recipients(db);
 const history=await rows(db,'SELECT d.id,d.user_id,u.name,d.kind,d.business_date,d.status,d.task_count,d.error_code,d.created_at,d.finished_at FROM feishu_reminder_deliveries d LEFT JOIN users u ON u.id=d.user_id ORDER BY d.created_at DESC LIMIT 50');
 return {settings:view(settings),users:users.map(publicUser),history};
}
export async function previewFeishuReminders(db,actor,options={}){
 await admin(db,actor);const {tasks}=await collectReminderTasks(db,options),users=await recipients(db),settings=view(await readSettings(db));
 return {recipients:users.map(u=>{const own=tasks.filter(t=>t.ownerId===u.id);return {...publicUser(u),selected:settings.recipientIds.includes(u.id),count:own.length,urgentCount:own.filter(t=>t.urgent).length,message:own.length?reminderMessage(u.name,own):'',tasks:own.map(t=>({key:t.key,title:t.title,url:t.url,urgent:t.urgent}))};}),unassigned:tasks.filter(t=>!t.ownerId).map(t=>({key:t.key,title:t.title,url:t.url,candidateIds:t.candidates})),taskCount:tasks.length};
}
export async function saveFeishuReminders(db,actor,input,credentials){
 const a=await admin(db,actor),s=await readSettings(db);await assertWritable(db);
 if(input.version!==s.version)fail('提醒设置已更新，请刷新后再保存',409);
 const enabled=input.enabled===true,digest=Number(input.digestMinute),urgent=Number(input.urgentMinute),weekdays=input.weekdays,ids=input.recipientIds;
 if(typeof input.enabled!=='boolean'||![digest,urgent].every(n=>Number.isInteger(n)&&n>=480&&n<=1080)||urgent-digest<120)fail('请在 08:00–18:00 选择提醒时间，重点提醒至少间隔两小时');
 if(!Array.isArray(weekdays)||!weekdays.length||weekdays.some(n=>!Number.isInteger(n)||n<0||n>6))fail('请选择提醒星期');
 if(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string'))fail('提醒人员无效');
 const available=await recipients(db),unique=[...new Set(ids)];
 if(unique.some(id=>!available.some(u=>u.id===id&&u.ready)))fail('所选人员的飞书绑定有变化，请先核对');
 if(enabled){
  const identity=await feishuCredentialIdentity(credentials);
  if(!unique.length)fail('请先选择试运行人员');
  if(s.verified_app_id!==identity.appId||s.verified_fingerprint!==identity.configSource)fail('请先向一位已绑定同事发送测试消息，核实机器人权限和可用范围',409);
 }
 await atomicBatch(db,[guardStatement(db,a,'feishuReminder.settings',"EXISTS(SELECT 1 FROM feishu_reminder_settings WHERE id='global' AND version=?)",[s.version]),db.prepare("UPDATE feishu_reminder_settings SET version=version+1,enabled=?,digest_minute=?,urgent_minute=?,weekdays_json=?,recipients_json=?,updated_at=? WHERE id='global'").bind(enabled?1:0,digest,urgent,JSON.stringify([...new Set(weekdays)].sort()),JSON.stringify(unique),stamp()),...event(db,a,'feishu-reminders','feishuReminderSettings',{enabled,digestMinute:digest,urgentMinute:urgent,weekdays,recipientIds:unique})]);
 return {ok:true};
}
export async function routeFeishuReminder(db,actor,input,options={}){
 const a=await admin(db,actor);await assertWritable(db);
 const {tasks}=await collectReminderTasks(db,options),task=tasks.find(t=>t.key===input.taskKey);
 if(!task||task.task.reminderOwnerId||!task.candidates.includes(input.userId))fail('待办或可处理人员已变化，请刷新后分配',409);
 const s=await readSettings(db);
 await atomicBatch(db,[guardStatement(db,a,'feishuReminder.route',"EXISTS(SELECT 1 FROM feishu_reminder_settings WHERE id='global' AND version=?)",[s.version]),db.prepare('INSERT INTO feishu_reminder_routes(task_key,user_id,actor_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(task_key) DO UPDATE SET user_id=excluded.user_id,actor_id=excluded.actor_id,version=version+1,updated_at=excluded.updated_at').bind(input.taskKey,input.userId,a.id,stamp()),...event(db,a,input.taskKey,'feishuReminderRoute',{userId:input.userId})]);
 return {ok:true};
}
async function identityFor(db,credentials){
 const identity=await feishuCredentialIdentity(credentials),attendance=await db.prepare("SELECT app_id FROM feishu_settings WHERE id='global'").first();
 if(identity.appId!==attendance.app_id)fail('消息应用必须与已核对的飞书员工绑定属于同一应用',409);
 return identity;
}
// A deterministic delivery ID is also the upstream UUID. Crashes/timeouts are
// marked unknown and never automatically retried beyond Feishu's dedup window.
async function deliver(db,{id,user,kind,date,tasks=[],text,client,settingsVersion,identity,now}){
 await assertWritable(db);
 const at=stamp(now);
 try{
  await atomicBatch(db,[guardStatement(db,{id:'feishu-reminder'},'feishuReminder.claim',`EXISTS(SELECT 1 FROM users u JOIN workplace_profiles p ON p.user_id=u.id JOIN workplace_units w ON w.id=p.unit_id JOIN feishu_user_links l ON l.user_id=u.id WHERE u.id=? AND u.active=1 AND u.role=? AND COALESCE(u.site,'')=? AND COALESCE(u.channel,'')=? AND l.id=? AND l.active=1 AND l.version=? AND p.active=1 AND w.active=1 AND l.unit_id=p.unit_id AND l.app_id=(SELECT app_id FROM feishu_settings WHERE id='global') AND (COALESCE(u.site,'')='' OR u.site=w.site)) AND EXISTS(SELECT 1 FROM feishu_reminder_settings WHERE id='global' AND version=? ${kind==='test'?'':"AND enabled=1 AND verified_fingerprint=?"})`,[user.id,user.role,user.site||'',user.channel||'',user.link_id,user.link_version,settingsVersion,...(kind==='test'?[]:[identity.configSource])]),db.prepare("INSERT INTO feishu_reminder_deliveries(id,user_id,app_id,link_id,kind,business_date,status,task_count,task_keys_json,created_at) VALUES(?,?,?,?,?,?,'sending',?,?,?)").bind(id,user.id,user.app_id,user.link_id,kind,date,tasks.length,JSON.stringify(tasks.map(t=>t.key)),at)]);
 }catch(e){if(await db.prepare('SELECT id FROM feishu_reminder_deliveries WHERE id=?').bind(id).first())return {status:'duplicate'};throw e;}
 let result;
 try{result=await client.send({userId:user.external_user_id,text,uuid:id});}
 catch(e){const status=e.uncertain?'unknown':'failed',code=/^[A-Za-z0-9_]{1,80}$/.test(e.code||'')?e.code:'send_failed';await db.prepare('UPDATE feishu_reminder_deliveries SET status=?,error_code=?,finished_at=? WHERE id=?').bind(status,code,stamp(now),id).run();return {status,errorCode:code};}
 // Never convert a database acknowledgement failure into a safe-to-retry send.
 await db.prepare("UPDATE feishu_reminder_deliveries SET status='sent',message_id=?,finished_at=? WHERE id=?").bind(result.messageId,stamp(now),id).run();
 return {status:'sent'};
}
export async function testFeishuReminder(db,actor,input,credentials,{clientFactory=createFeishuMessageClient,now=new Date()}={}){
 const a=await admin(db,actor),identity=await identityFor(db,credentials),s=await readSettings(db),user=(await recipients(db)).find(u=>u.id===input.userId&&u.ready);
 if(!user||input.confirmed!==true)fail('请选择已绑定人员，并确认发送一条测试消息');
 const recent=await db.prepare("SELECT id FROM feishu_reminder_deliveries WHERE user_id=? AND kind='test' AND created_at>? LIMIT 1").bind(user.id,new Date(+new Date(now)-60000).toISOString()).first();if(recent)fail('这位同事刚收到测试请求，请一分钟后再试',429);
 const id=digestKey(['test',user.id,stamp(now)]),result=await deliver(db,{id,user,kind:'test',date:stamp(now).slice(0,10),text:'小品同学 · 连接测试\n这是一条 LOONG JUMP 待办提醒测试，无需处理业务。后续提醒会附上你负责的事项和处理入口。',client:clientFactory(credentials),settingsVersion:s.version,identity,now});
 if(result.status==='sent')await atomicBatch(db,[guardStatement(db,a,'feishuReminder.test',"EXISTS(SELECT 1 FROM feishu_reminder_settings WHERE id='global' AND version=?)",[s.version]),db.prepare("UPDATE feishu_reminder_settings SET verified_app_id=?,verified_fingerprint=?,verified_at=? WHERE id='global'").bind(identity.appId,identity.configSource,stamp(now)),...event(db,a,id,'feishuReminderTest',{userId:user.id})]);
 return {ok:result.status==='sent',...result};
}
export function reminderWindow(s,now){
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(x=>[x.type,x.value])),date=`${p.year}-${p.month}-${p.day}`,weekday=new Date(date+'T00:00:00Z').getUTCDay(),minute=Number(p.hour)*60+Number(p.minute);
 if(!JSON.parse(s.weekdays_json).includes(weekday))return null;
 for(const [kind,start] of [['urgent',s.urgent_minute],['digest',s.digest_minute]])if(minute>=start&&minute<start+30)return {kind,date};
 return null;
}
export async function runFeishuReminders(db,credentials,{now=new Date(),taskReader,clientFactory=createFeishuMessageClient}={}){
 const s=await readSettings(db);if(!s.enabled)return {status:'disabled'};
 const window=reminderWindow(s,now);if(!window)return {status:'outside_window'};
 const identity=await identityFor(db,credentials);if(s.verified_app_id!==identity.appId||s.verified_fingerprint!==identity.configSource)return {status:'credentials_changed'};
 await assertWritable(db);
 await db.prepare("UPDATE feishu_reminder_deliveries SET status='unknown',error_code='worker_interrupted',finished_at=? WHERE status='sending' AND created_at<?").bind(stamp(now),new Date(+new Date(now)-120000).toISOString()).run();
 const ids=JSON.parse(s.recipients_json),outcomes=[],client=clientFactory(credentials);
 const {tasks}=await collectReminderTasks(db,{taskReader});
 for(const id of ids){
  const deliveryId=digestKey([identity.appId,id,window.date,window.kind]);
  if(await db.prepare('SELECT id FROM feishu_reminder_deliveries WHERE id=?').bind(deliveryId).first())continue;
  // Refresh the facts/ownership for each recipient immediately before claiming.
  const user=(await recipients(db)).find(u=>u.id===id&&u.ready);if(!user){outcomes.push({userId:id,status:'mapping_changed'});continue;}
  const current=expandReminderTasks(await (taskReader||workspaceTasks)(db,user)),live=new Map(current.map(t=>[reminderTaskKey(t),t]));
  const routes=await rows(db,'SELECT task_key,user_id FROM feishu_reminder_routes');
  const own=tasks.filter(t=>t.ownerId===id&&live.has(t.key)&&(t.task.reminderOwnerId===id||!t.task.reminderOwnerId&&routes.some(r=>r.task_key===t.key&&r.user_id===id))).map(t=>{const task=live.get(t.key);return {...t,title:task.title,urgent:task.level==='red',dueDate:task.dueDate||task.reminderDueDate||'',url:reminderTaskUrl(task)};}).filter(t=>window.kind!=='urgent'||t.urgent);
  if(!own.length)continue;
  const result=await deliver(db,{id:deliveryId,user,...window,tasks:own,text:reminderMessage(user.name,own,window.kind),client,settingsVersion:s.version,identity,now});
  outcomes.push({userId:id,...result});
 }
 return {status:'finished',outcomes};
}
