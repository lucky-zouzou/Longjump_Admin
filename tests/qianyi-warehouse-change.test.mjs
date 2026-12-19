import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {createQianyiSync} from '../server/qianyi-sync.mjs';
import {currentInventory} from '../lib/qianyi-inventory-view.mjs';

const a={id:1,name:'印尼主仓',country:'ID',status:'UNLOCK'};
const b={id:2,name:'印尼二仓',country:'ID',status:'UNLOCK'};
const c={id:3,name:'马来仓',country:'MY',status:'UNLOCK'};
const rule=w=>({id:String(w.id),name:w.name,site:w.country==='MY'?'马来西亚':'印尼',allocation:w.id===2?'TikTok':'shared'});
async function setup(t){
 const {sqlite,db,users}=fixture(),now=()=>new Date('2026-12-16T03:00:00Z');
 t.after(()=>sqlite.close());
 const state={warehouses:[a,b,c],stock:{1:100,2:30,3:80}};
 sqlite.prepare("UPDATE qianyi_settings SET stock_source='qianyi',warehouse_rules_json=? WHERE id=1")
  .run(JSON.stringify(state.warehouses.map(rule)));
 const client={list:async(type,p)=>{
  if(type==='QUERY_WAREHOUSE_LIST')return state.warehouses;
  if(type==='QUERY_INVENTORY_LOG_LIST')return [];
  assert.equal(type,'QUERY_SIMPLE_LIST_INVENTORY_V2');
  const warehouse=state.warehouses.find(w=>w.name===p.warehouse),qty=state.stock[warehouse.id];
  return qty===null?[]:[{warehouseId:warehouse.id,warehouse:warehouse.name,sku:'BAG-A',total:qty,available:qty,allocated:0,unavailable:0}];
 }};
 const service=createQianyiSync({db:sqlite,client,now,credentials:()=>null});
 const sync=async()=>(await service.sync(users.admin,{stockOnly:true})).stock;
 const approve=(rules=state.warehouses.map(rule))=>service.configure(users.admin,{version:service.settings().version,confirmed:true,
  stockSource:'qianyi',syncEnabled:true,importEnabled:false,warehouseRules:rules});
 const current=async(site='印尼')=>(await currentInventory(db,sqlite.prepare("SELECT * FROM inventory_balances WHERE site=? AND channel='TikTok' AND sku='BAG-A'").all(site)))[0];
 await sync();
 assert.equal((await current()).physicalTotal,130);
 return {state,sqlite,sync,approve,current};
}

test('千易仓库停用后只隔离受影响国家的旧余额，核准并重新读取后自动恢复',async t=>{
 const {state,sqlite,sync,approve,current}=await setup(t);
 state.warehouses=[a,c];
 const pending=await sync();
 assert.ok(pending.inventoryError);
 const id=await current();
 assert.equal(id.physicalTotal,null);
 assert.equal(id.historicalPhysicalTotal,130);
 assert.equal(id.quotaKnown,false);
 assert.equal((await current('马来西亚')).physicalTotal,80);
 assert.throws(()=>sqlite.exec("UPDATE inventory_balances SET reserved_qty=1 WHERE site='印尼' AND sku='BAG-A'"),/guard_qianyi_source_missing/);
 assert.throws(()=>approve([a,b,c].map(rule)),/全部仓库/);
 approve();
 assert.equal((await current()).physicalTotal,null);
 await sync();
 assert.equal((await current()).physicalTotal,100);
 assert.equal((await current()).quotaQty,50);
});

test('已核准停用仓不永久阻塞在用仓，再启用且本轮缺行时仍要保留历史值',async t=>{
 const {state,sync,approve,current}=await setup(t);
 state.warehouses=[a,c];
 await sync();approve();await sync();
 assert.equal((await current()).physicalTotal,100);
 state.warehouses=[a,b,c];state.stock[2]=null;
 await sync();approve();await sync();
 const missing=await current();
 assert.equal(missing.sourceState,'missing');
 assert.equal(missing.historicalPhysicalTotal,100);
 state.stock[2]=0;
 await sync();
 assert.equal((await current()).physicalTotal,100);
 assert.equal((await current()).quotaKnown,true);
});

test('改名后表单使用最新仓名并保留已核分配，迁移国家时须重新分配并隔离两国历史数',async t=>{
 const {state,sync,approve,current,sqlite}=await setup(t);
 const renamed={...b,name:'印尼专用新仓'};
 state.warehouses=[a,renamed,c];
 const {warehouseReview:review}=await sync();
 assert.deepEqual(review.sites,['印尼']);
 assert.deepEqual(review.rules[1],rule(renamed));
 assert.match(review.changes[0],/印尼二仓.*印尼专用新仓/);
 assert.throws(()=>approve([a,b,c].map(rule)),/重新核对/);
 assert.match(approve(review.rules).stock.inventoryError,/刷新库存与出库/);
 await sync();
 assert.equal((await current()).quotaQty,80);

 state.warehouses=[a,{...renamed,country:'MY',name:'马来二仓'},c];
 const {warehouseReview:moved}=await sync();
 assert.deepEqual(moved.sites.sort(),['印尼','马来西亚'].sort());
 assert.equal(moved.rules[1].allocation,'');
 assert.equal((await current()).quotaKnown,false);
 assert.equal((await current('马来西亚')).quotaKnown,false);
 assert.throws(()=>approve(moved.rules),/重新核对/);
 moved.rules[1].allocation='shared';
 approve(moved.rules);
 state.stock[2]=null;
 await sync();
 assert.equal((await current()).physicalTotal,100);
 assert.equal((await current('马来西亚')).physicalTotal,null);
 state.stock[2]=30;
 await sync();
 assert.equal((await current('马来西亚')).physicalTotal,110);
 assert.equal(sqlite.prepare("SELECT site FROM qianyi_warehouse_stock_seen WHERE warehouse_id='2' AND sku='BAG-A'").get().site,'马来西亚');
});

test('单站批发和调拨仅读该站实物与份额，跨国汇总保持原范围',async t=>{
 const {sqlite}=await setup(t),reads=[];
 const db={prepare(sql){return {
  first:()=>sqlite.prepare(sql).get(),
  bind:(...args)=>({all(){
   const results=sqlite.prepare(sql).all(...args);
   reads.push({args,sites:[...new Set(results.map(r=>r.site))].sort()});
   return {success:true,results};
  }}),
 };}};
 const balances=sqlite.prepare("SELECT * FROM inventory_balances WHERE channel='TikTok' AND sku='BAG-A' ORDER BY site").all();
 const mixed=await currentInventory(db,balances);
 assert.deepEqual(mixed.map(b=>b.physicalTotal),[130,80]);
 assert.deepEqual(reads.map(r=>r.sites),[['印尼','马来西亚'],['印尼','马来西亚']]);
 reads.length=0;
 assert.deepEqual(await currentInventory(db,balances.slice(0,1)),mixed.slice(0,1));
 assert.deepEqual(reads,[{args:['印尼'],sites:['印尼']},{args:['印尼'],sites:['印尼']}]);
 reads.length=0;
 assert.deepEqual(await currentInventory(db,[]),[]);
 assert.deepEqual(reads,[]);
});

test('管理员看到仓库差异，确认当前仓名和分配后按最新表单提交',async()=>{
 const [{default:React},{renderToStaticMarkup},{default:ts},{readFileSync},{createRequire}]=await Promise.all([
  import('react'),import('react-dom/server'),import('typescript'),import('node:fs'),import('node:module'),
 ]);
 const {warehouseRuleReview}=await import('../server/qianyi-stock.mjs');
 const url=new URL('../app/qianyi-connection.tsx',import.meta.url),require=createRequire(url);
 const js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,
  target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const renamed={...b,name:'专用新仓'};
 const review=warehouseRuleReview([renamed,c],[a,b,c].map(rule));
 const data={daily:[],batches:[],shops:[],snapshots:[],runs:[],admin:true,configured:true,
  settings:{stock_source:'qianyi',version:3},stock:{source:'qianyi',warehouseReview:review}};
 const jsx=require('react/jsx-runtime'),controls=new Map(),m={exports:{}};
 const capture=fn=>(tag,props,...args)=>{
  if(tag==='button')controls.set(props.children,props.onClick);
  if(tag==='input'&&props.required&&props.type==='checkbox')controls.set('confirm',props.onChange);
  if(tag==='form')controls.set('save',props.onSubmit);
  return fn(tag,props,...args);
 };
 let config=null,sent,first;
 // Mount the connection panel with the role's response and capture its native handlers.
 const react={...React,useState(value){
  const original=React.useState(value);
  if(value!==null)return original;
  if(first){first=false;return [data,()=>{}];}
  return [config,next=>{config=next;}];
 }};
 const moduleFor=name=>name==='react'?react:name==='react/jsx-runtime'?{...jsx,jsx:capture(jsx.jsx),jsxs:capture(jsx.jsxs)}:{default:()=>null};
 const post=async(url,req)=>{sent=JSON.parse(req.body);return Response.json(data);};
 new Function('require','module','exports','fetch',js)(moduleFor,m,m.exports,post);
 const render=()=>{first=true;return renderToStaticMarkup(React.createElement(m.exports.default,{manage:true}));};
 assert.match(render(),/不在本次启用清单内 · 印尼 · 印尼主仓/);
 controls.get('自动同步设置')();
 assert.match(render(),/aria-label="专用新仓分配".*value="TikTok" selected/);
 controls.get('confirm')({target:{checked:true}});
 render();
 controls.get('save')({preventDefault(){}});
 assert.equal(sent.confirmed,true);
 assert.equal(sent.version,3);
 assert.deepEqual(sent.warehouseRules,[renamed,c].map(rule));
});
