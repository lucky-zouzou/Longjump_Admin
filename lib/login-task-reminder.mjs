import {resolveWorkspace} from './workspace-navigation.mjs';

// Store a visit marker only. The current task list always comes from the workspace.
const memory = new Map();
const keyFor = scope => 'lj-task-reminder:v1:' + scope;

export function claimReminder(scope, visit, browser = window) {
  const key = keyFor(scope), value = visit || 'tab';
  if (memory.get(key) === value) return false;
  try {
    const storage = visit ? browser.localStorage : browser.sessionStorage;
    if (storage.getItem(key) === value) return false;
    storage.setItem(key, value);
  } catch { /* Private browsing can limit storage to this document. */ }
  memory.set(key, value);
  return true;
}

export function forgetTabReminder(scope) {
  const key = keyFor(scope);
  memory.delete(key);
  try { window.sessionStorage.removeItem(key); } catch { /* optional storage */ }
}

export function rankedReminderTasks(tasks, allowed) {
  return tasks.filter(task => allowed.includes(task.tab))
    .sort((a, b) => Number(b.level === 'red') - Number(a.level === 'red'));
}

// Only the already authorised reminder list is searched. A follow-up stays in
// the same workspace as its navigation badge, regardless of its target URL.
export function reminderQueue(list,areas,actor,{area='',query='',urgent=false}={}){
 const counts=new Map(),matches=[];
 const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 for(const task of list){
  const result=resolveWorkspace(areas,actor,{page:task.tab,view:task.view||''});
  const group=result.entry?result.area:null;
  if(group)counts.set(group.id,(counts.get(group.id)||0)+1);
  if(area&&area!==group?.id||urgent&&task.level!=='red')continue;
  const text=[task.title,task.detail,result.entry?.label,group?.label].join(' ').toLowerCase();
  if(terms.every(term=>text.includes(term)))matches.push(task);
 }
 return {matches,groups:areas.filter(g=>counts.has(g.id)).map(g=>({id:g.id,label:g.label,count:counts.get(g.id)}))};
}
