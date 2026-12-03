import test from 'node:test';
import assert from 'node:assert/strict';
import {workplaceFixture} from './workplace-fixture.mjs';
import {saveFeishuSettings,saveFeishuUserLink} from '../lib/feishu-store.mjs';
import {readFeishuReminders,previewFeishuReminders,saveFeishuReminders,routeFeishuReminder,testFeishuReminder,runFeishuReminders,reminderWindow} from '../lib/feishu-reminders.mjs';
import {collectReminderTasks,reminderTaskKey,reminderMessage} from '../lib/task-reminder-routing.mjs';
import {createFeishuMessageClient} from '../lib/feishu-message-client.mjs';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';

const credentials={appId:'cli_TEST_ONLY',appSecret:'TEST_ONLY_NEVER_REAL'};
const now=new Date('2026-11-30T01:31:00Z');
const personal={tab:'sales',entity:'test-sales',title:'导入昨日销售',detail:'PRIVATE BUSINESS DETAILS',level:'red',reminderOwnerId:'id-ops'};
const shared={tab:'approval',entity:'test-approval',title:'审批月度备货',level:'amber'};
async function prepared({idType='employee_id'}={}){
 const f=await workplaceFixture();
 await saveFeishuSettings(f.db,f.users.admin,{version:1,enabled:false,appId:credentials.appId,idType,reason:'TEST setup'});
 await saveFeishuUserLink(f.db,f.users.admin,{userId:'id-ops',externalUserId:'TEST_USER_ID',unitId:'ID',reason:'TEST verified'});
 f.sent=[];f.clientFactory=()=>({send:async p=>{f.sent.push(p);return {messageId:'TEST_MESSAGE'};}});
 f.taskReader=async(_,u)=>u.id==='id-ops'?[personal]:['admin-1','supply-1','supply-2'].includes(u.id)?[shared]:[];
 f.configure=async(extra={})=>{const s=(await readFeishuReminders(f.db,f.users.admin)).settings;return saveFeishuReminders(f.db,f.users.admin,{...s,recipientIds:['id-ops'],...extra},credentials);};
 f.test=()=>testFeishuReminder(f.db,f.users.admin,{userId:'id-ops',confirmed:true},credentials,{clientFactory:f.clientFactory,now:new Date('2026-11-29T01:30:00Z')});
 f.run=(extra={})=>runFeishuReminders(f.db,credentials,{now,taskReader:f.taskReader,clientFactory:f.clientFactory,...extra});
 f.enable=async()=>{await f.test();f.sent=[];await f.configure({enabled:true});};
 return f;
}
test('预览不发送；角色可见待办保持待分配，源负责人明确的仅归本人',async()=>{
 const f=await prepared();try{const p=await previewFeishuReminders(f.db,f.users.admin,{taskReader:f.taskReader});assert.equal(p.unassigned.length,1);assert.deepEqual(p.unassigned[0].candidateIds,['admin-1','supply-1','supply-2']);assert.equal(p.recipients.find(u=>u.id==='id-ops').count,1);assert.equal(p.recipients.find(u=>u.id==='admin-1').count,0);assert.equal(f.sent.length,0);assert.equal(p.recipients.find(u=>u.id==='id-ops').message.includes('PRIVATE BUSINESS'),false);}finally{f.sqlite.close();}
});
test('非管理员无法读取配置、预览、路由或发送测试；默认不发送，启用前要求真实测试回执',async()=>{
 const f=await prepared();try{
  assert.equal((await f.run()).status,'disabled');assert.equal(f.sent.length,0);
  for(const call of [()=>readFeishuReminders(f.db,f.users.indonesia),()=>previewFeishuReminders(f.db,f.users.indonesia),()=>routeFeishuReminder(f.db,f.users.indonesia,{}),()=>testFeishuReminder(f.db,f.users.indonesia,{},credentials),()=>saveFeishuReminders(f.db,f.users.indonesia,{},credentials)])await assert.rejects(call,e=>e.status===403);
  await assert.rejects(f.configure({enabled:true}),/测试消息/);
  await f.enable();assert.equal((await readFeishuReminders(f.db,f.users.admin)).settings.enabled,true);
 }finally{f.sqlite.close();}
});
test('单人单时段幂等，跨调度重启和并发执行不重复发送；下午只复查重点任务',async()=>{
 const f=await prepared();try{await f.enable();await Promise.all([f.run(),f.run()]);await f.run();assert.equal(f.sent.length,1);assert.equal(f.sent[0].userId,'TEST_USER_ID');assert.match(f.sent[0].text,/今日待办/);assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM feishu_reminder_deliveries WHERE kind='digest'").get().n,1);
 await f.run({now:new Date('2026-11-30T08:01:00Z')});assert.equal(f.sent.length,2);assert.match(f.sent[1].text,/重点待办/);await f.run({now:new Date('2026-11-30T08:05:00Z')});assert.equal(f.sent.length,2);
 }finally{f.sqlite.close();}
});
test('发送前完成或转交的待办被移除，不沿用预览快照',async()=>{
 for(const changed of [[],[{...personal,reminderOwnerId:'my-ops'}]]){
  const f=await prepared();try{await f.enable();let reads=0;f.taskReader=async(_,u)=>u.id==='id-ops'?(++reads===1?[personal]:changed):[];await f.run();assert.equal(f.sent.length,0);}finally{f.sqlite.close();}
 }
});
test('手动指定提醒人必须有当前处理权限，不能覆盖源负责人；来源消失后不发送',async()=>{
 const f=await prepared();try{
  await assert.rejects(routeFeishuReminder(f.db,f.users.admin,{taskKey:reminderTaskKey(shared),userId:'id-ops'},{taskReader:f.taskReader}),/可处理/);
  await assert.rejects(routeFeishuReminder(f.db,f.users.admin,{taskKey:reminderTaskKey(personal),userId:'id-ops'},{taskReader:f.taskReader}),/可处理/);
  await routeFeishuReminder(f.db,f.users.admin,{taskKey:reminderTaskKey(shared),userId:'supply-1'},{taskReader:f.taskReader});
  assert.equal((await collectReminderTasks(f.db,{taskReader:f.taskReader})).tasks.find(t=>t.key===reminderTaskKey(shared)).ownerId,'supply-1');
  f.taskReader=async()=>[];assert.equal((await collectReminderTasks(f.db,{taskReader:f.taskReader})).tasks.length,0);
 }finally{f.sqlite.close();}
});
test('员工停用、绑定失效、凭据变化均停止推送，工号不冒充消息 user_id',async()=>{
 const f=await prepared();try{await f.enable();
  assert.equal((await runFeishuReminders(f.db,{...credentials,appSecret:'CHANGED'},{now})).status,'credentials_changed');
  f.sqlite.prepare("UPDATE feishu_user_links SET active=0 WHERE user_id='id-ops'").run();await f.run();assert.equal(f.sent.length,0);
  f.sqlite.prepare("UPDATE feishu_user_links SET active=1 WHERE user_id='id-ops'").run();f.sqlite.prepare("UPDATE users SET active=0 WHERE id='id-ops'").run();await f.run();assert.equal(f.sent.length,0);
 }finally{f.sqlite.close();}
});
test('考勤工号绑定不能直接用于消息接收 user_id',async()=>{const f=await prepared({idType:'employee_no'});try{const data=await readFeishuReminders(f.db,f.users.admin);assert.equal(data.users.find(u=>u.id==='id-ops').ready,false);await assert.rejects(f.test(),/已绑定/);assert.equal(f.sent.length,0);}finally{f.sqlite.close();}});
test('发送途中绑定变化由原子校验拦截',async()=>{
 const f=await prepared();try{await f.enable();let n=0;f.taskReader=async(_,u)=>{if(u.id==='id-ops'&&++n===2)f.sqlite.prepare("UPDATE workplace_profiles SET active=0 WHERE user_id='id-ops'").run();return u.id==='id-ops'?[personal]:[];};await assert.rejects(f.run(),e=>e.status===409);assert.equal(f.sent.length,0);}finally{f.sqlite.close();}
});
test('网络结果不明留待核对，失败与进程中断不自动重发',async()=>{
 const f=await prepared();try{await f.enable();let calls=0;f.clientFactory=()=>({send:async()=>{calls++;throw Object.assign(Error('PRIVATE TOKEN'),{code:'timeout',uncertain:true});}});await f.run();await f.run();assert.equal(calls,1);const h=(await readFeishuReminders(f.db,f.users.admin)).history.find(h=>h.kind==='digest');assert.equal(h.status,'unknown');assert.equal(h.error_code,'timeout');assert.ok(!JSON.stringify(h).includes('PRIVATE'));
 f.sqlite.prepare("UPDATE feishu_reminder_deliveries SET status='sending' WHERE kind='digest'").run();await f.run({now:new Date('2026-11-30T01:34:00Z')});assert.equal(calls,1);assert.equal(f.sqlite.prepare("SELECT status FROM feishu_reminder_deliveries WHERE kind='digest'").get().status,'unknown');
 }finally{f.sqlite.close();}
});
test('星期、静默时段、错过发送窗口及设置版本校验',async()=>{
 const f=await prepared();try{await f.enable();const row=f.sqlite.prepare('SELECT * FROM feishu_reminder_settings').get();assert.equal(reminderWindow(row,'2026-11-28T01:31:00Z'),null);assert.equal(reminderWindow(row,'2026-11-30T00:00:00Z'),null);assert.equal(reminderWindow(row,'2026-11-30T02:00:00Z'),null);assert.equal(reminderWindow(row,'2026-11-30T01:31:00Z').kind,'digest');await assert.rejects(f.configure({digestMinute:540,urgentMinute:600}),/两小时/);await assert.rejects(f.configure({version:1}),/更新/);}finally{f.sqlite.close();}
});
test('真实工作区任务可采集，日报和月度需求自动归对应运营',async()=>{
 const f=await prepared();try{const own=await workspaceTasks(f.db,f.users.indonesia);assert.equal(own.find(t=>t.title==='导入昨日销售').reminderOwnerId,'id-ops');const all=await collectReminderTasks(f.db);assert.ok(all.tasks.some(t=>t.ownerId==='id-ops'));assert.ok(all.tasks.every(t=>!t.ownerId||t.candidates.includes(t.ownerId)));}finally{f.sqlite.close();}
});
test('消息限制详情和数量，保留处理链接',()=>{const tasks=Array.from({length:7},(_,i)=>({key:String(i),title:'测试任务'+i,url:'https://admin.loongjump.com/?page=sales',urgent:false}));const msg=reminderMessage('测试\n额外行',tasks);assert.equal((msg.match(/page=sales/g)||[]).length,5);assert.match(msg,/还有 2 项/);assert.ok(msg.includes('https://admin.loongjump.com/?page=overview'));});

const response=x=>new Response(JSON.stringify(x),{status:200,headers:{'Content-Type':'application/json'}});
test('飞书消息客户端使用官方身份和 UUID；权限不足不尝试发消息；不回显凭据',async()=>{
 const calls=[],factory=scope=>createFeishuMessageClient(credentials,{fetchImpl:async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body)});return response(url.includes('oauth')?{code:0,access_token:'TEST_TOKEN',expires_in:7200,scope}:{code:0,data:{message_id:'TEST_MESSAGE'}});}});
 const client=factory('im:message:send_as_bot');await client.send({userId:'TEST_USER_ID',text:'测试',uuid:'stable-uuid'});assert.match(calls[1].url,/receive_id_type=user_id$/);assert.equal(calls[1].body.uuid,'stable-uuid');assert.equal(JSON.parse(calls[1].body.content).text,'测试');calls.length=0;
 await assert.rejects(factory('attendance:task:readonly').send({userId:'TEST_USER_ID',text:'测试',uuid:'stable-uuid'}),e=>e.code==='missing_message_scope');assert.equal(calls.length,1);
 const broken=createFeishuMessageClient(credentials,{fetchImpl:async()=>{throw Error('PRIVATE SECRET '+credentials.appSecret);}});await assert.rejects(broken.send({userId:'TEST_USER_ID',text:'测试',uuid:'stable'}),e=>!e.message.includes(credentials.appSecret));
});
test('飞书 5xx 和不完整成功回执视为结果不明，不自动二次请求',async()=>{
 for(const failure of [()=>new Response('bad',{status:503}),()=>response({code:0,data:{}})]){let calls=0;const c=createFeishuMessageClient(credentials,{fetchImpl:async url=>{calls++;return url.includes('oauth')?response({code:0,access_token:'TEST',expires_in:7200}):failure();}});await assert.rejects(c.send({userId:'TEST_USER',text:'测试',uuid:'once'}),e=>e.uncertain);assert.equal(calls,2);}
});
