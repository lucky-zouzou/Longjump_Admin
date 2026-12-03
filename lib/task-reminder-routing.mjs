import {createHash} from 'node:crypto';
import {workspaceTasks} from './workspace-tasks.mjs';
import {rows} from './workplace-common.mjs';
export const digestKey=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,40);
export const expandReminderTasks=tasks=>tasks.flatMap(t=>Array.isArray(t.reminderTasks)?t.reminderTasks:[t]);
export function reminderTaskKey(task){return digestKey([task.reminderOwnerId||'',task.taskKey||task.id||'',task.tab||'',task.view||'',task.entity||'',task.title||'',task.reminderPeriod||'']);}
export function reminderTaskUrl(task){
 const q=new URLSearchParams({page:task.tab||'overview'});
 for(const key of ['view','entity','month'])if(task[key])q.set(key,String(task[key]));
 return 'https://admin.loongjump.com/?'+q.toString();
}
// Visibility is not assignment. Only source owners or an explicit admin routing
// decision can receive a reminder; source permissions are checked again at send.
export async function collectReminderTasks(db,{taskReader=workspaceTasks}={}){
 const users=await rows(db,'SELECT id,name,role,site,channel FROM users WHERE active=1 ORDER BY id'),routes=await rows(db,'SELECT * FROM feishu_reminder_routes'),groups=new Map();
 for(const user of users){
  const tasks=expandReminderTasks(await taskReader(db,user));
  for(const task of tasks){
   const key=reminderTaskKey(task);let group=groups.get(key);
   if(!group){group={key,task,candidates:[],ownerId:task.reminderOwnerId||null};groups.set(key,group);}
   if(!group.candidates.includes(user.id))group.candidates.push(user.id);
  }
 }
 for(const g of groups.values()){
  const route=routes.find(r=>r.task_key===g.key);
  if(!g.ownerId&&route)g.ownerId=route.user_id;
  if(!g.candidates.includes(g.ownerId))g.ownerId=null;
  g.title=g.task.title;g.dueDate=g.task.dueDate||g.task.reminderDueDate||'';g.urgent=g.task.level==='red';g.url=reminderTaskUrl(g.task);
 }
 return {users,tasks:[...groups.values()]};
}
export const safeLine=value=>String(value||'').replace(/[\r\n\x00-\x1f]/g,' ').slice(0,120);
export function reminderMessage(name,tasks,kind='digest'){
 const sorted=[...tasks].sort((a,b)=>Number(b.urgent)-Number(a.urgent)||a.key.localeCompare(b.key));
 return `小品同学 · ${kind==='urgent'?'重点待办提醒':'今日待办'}\n${safeLine(name)}，${kind==='urgent'?'这几件事还需要你看一眼':'今天有 '+tasks.length+' 项待办，咱们一件件来'}。\n\n`+
  sorted.slice(0,5).map((t,i)=>`${i+1}. ${safeLine(t.title)}${t.dueDate?' · 截止 '+safeLine(t.dueDate):''}\n${t.url}`).join('\n\n')+
  (tasks.length>5?`\n\n还有 ${tasks.length-5} 项，登录系统查看全部：\nhttps://admin.loongjump.com/?page=overview`:'')+'\n\n处理一件，轻松一点。最新状态以系统为准，完成后就不再催这项啦。';
}
