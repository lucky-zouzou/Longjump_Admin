import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {fixture} from './fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {qianyiDate} from '../lib/qianyi-model.mjs';

const source=readFileSync(new URL('../app/qianyi-connection.tsx',import.meta.url),'utf8')+'\nexport {readConnection};';
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const full='/api/qianyi',summary=full+'?summary=1';
const progress={scopeHash:'A',summary:true,running:true};
const done={...progress,running:false};
function harness(...responses){
 const calls=[],controller=new AbortController(),m={exports:{}};
 const fetch=async (url,options)=>{
  assert.equal(options.cache,'no-store');assert.equal(options.signal,controller.signal);
  calls.push(url);
  const result=responses.shift();
  if(typeof result==='function')return result(controller);
  return typeof result==='number'?new Response(null,{status:result}):Response.json(result);
 };
 new Function('require','module','exports','fetch',js)(()=>({}),m,m.exports,fetch);
 const read=(open,scope)=>m.exports.readConnection(open,controller.signal,scope,()=>calls.push('clear'));
 return {calls,read};
}

test('同步中展开只轮询进度，完成后只取一次完整明细，手动刷新始终取完整结果',async()=>{
 const details={scopeHash:'A',running:false,stock:{rows:1287}};
 const h=harness(progress,progress,done,details,details,done);
 assert.equal(await h.read(true,'A'),undefined);assert.equal(await h.read(true,'A'),undefined);
 assert.deepEqual(h.calls,[summary,summary]);
 assert.deepEqual(await h.read(true,'A'),details);
 assert.deepEqual(h.calls,[summary,summary,summary,full]);
 assert.deepEqual(await h.read(true),details);
 assert.deepEqual(await h.read(false),done);
 assert.deepEqual(h.calls.slice(-2),[full,summary]);
});

test('账号或授权范围变化先清除旧明细，拒绝访问与中止请求都不得继续请求详情',async()=>{
 const changed={...progress,scopeHash:'B'};
 const h=harness(changed,{scopeHash:'B',running:true});
 assert.equal((await h.read(true,'A')).scopeHash,'B');
 assert.deepEqual(h.calls,[summary,'clear',full]);
 for(const code of [401,403,404]){
  const denied=harness(code);
  assert.equal(await denied.read(true,'A'),null);
  assert.deepEqual(denied.calls,[summary,'clear']);
 }
 const cancelled=harness(controller=>{controller.abort();return Response.json(done);});
 await assert.rejects(cancelled.read(true,'A'),{name:'AbortError'});
 assert.deepEqual(cancelled.calls,[summary]);
});

test('状态读取失败不会误报完成，再次轮询可正常加载',async()=>{
 const h=harness(503,done,{running:false});
 await assert.rejects(h.read(true,'A'),/状态读取失败/);
 assert.deepEqual(h.calls,[summary]);
 assert.deepEqual(await h.read(true,'A'),{running:false});
 assert.deepEqual(h.calls,[summary,summary,full]);
});

test('摘要和详情的权限标记一致，身份与店铺范围变更会使标记失效',t=>{
 const f=fixture(),db=f.sqlite;t.after(()=>db.close());
 const api=createQianyiSync({db,credentials:()=>null});
 const scope=user=>api.status(user,{summary:true}).scopeHash;
 const before=scope(f.users.admin);
 assert.match(before,/^[a-f\d]{64}$/);
 assert.equal(before,api.status(f.users.admin).scopeHash);
 assert.notEqual(before,scope(f.users.finance));
 db.prepare("INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?)").run('100','TEST','印尼','TikTok','IDR',1,'NORMAL','2026-12-15');
 const after=scope(f.users.admin);
 assert.notEqual(before,after);assert.equal(after,api.status(f.users.admin).scopeHash);
 db.prepare("UPDATE users SET role='财务' WHERE id=?").run(f.users.admin.id);
 assert.notEqual(scope(f.users.admin),after);
});

test('五国当地月末在重复读取时各自切月，异常时间保留空值',()=>{
 for(const site of ['印尼','泰国','越南','马来西亚','菲律宾','未识别']){
  const utcHour=['印尼','泰国','越南'].includes(site)?17:16;
  const start=Date.UTC(2027,0,1,utcHour)-86400000;
  for(let i=0;i<3;i++){
   assert.equal(qianyiDate(start-1,site),'2026-12-31');
   assert.equal(qianyiDate(start,site),'2027-01-01');
   assert.equal(qianyiDate('invalid',site),'');
  }
 }
});
