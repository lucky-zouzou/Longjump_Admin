import test from 'node:test';
import assert from 'node:assert/strict';
import {nextReviewDate,untilReviewMidnight} from '../lib/review-date.mjs';
import {fixture} from './fixtures.mjs';
import {refreshCase} from '../server/erp-evidence.mjs';
import {readClosureCenter,mutateClosureCenter} from '../lib/closure-center.mjs';
import {caseAction,updateAssignedCase,readAssignedCase,reconciliationTasks,reconciliationToday} from '../lib/reconciliation-work.mjs';
import {reminderQueue,rankedReminderTasks} from '../lib/login-task-reminder.mjs';
import {workspaceNavigation} from '../lib/workspace-navigation.mjs';
import {focusWorkspaceEntity,readWorkspaceRoute} from '../lib/workspace-model.mjs';
function setup(t){
 const f=fixture();t.after(()=>f.sqlite.close());
 const {admin,supply}=f.users;
 const read=(params={})=>readClosureCenter(f.db,admin,params);
 const post=payload=>mutateClosureCenter(f.db,admin,payload);
 const assign=(page,items,ownerId=supply.id)=>post({action:'assign',version:page.version,items:items.map(({key,version})=>({key,version})),ownerId,reviewDate:reconciliationToday(),evidence:'请核对发货记录 LJ-23'});
 const balance=n=>f.sqlite.prepare("UPDATE inventory_balances SET qty=? WHERE site='印尼' AND channel='TikTok' AND sku='BAG-A'").run(n);
 const issue=(key,kind='stock',scope={site:'印尼',sku:key})=>refreshCase(f.sqlite,{key,kind,scope,sourceVersion:'1',issue:'待查 '+key,at:new Date().toISOString()});
 return {...f,read,post,assign,balance,issue};
}
test('一批完成新事项登记和旧事项分工，依据入个人待办，复查保留未清差异，修正后移出双方队列',async t=>{
 const {read,post,assign,balance,issue,db,users}=setup(t);
 issue('STOCK');balance(-4);
 const r=await read({kind:'stock',queue:'unassigned'});
 const fresh=r.items.find(x=>x.key.startsWith('closure:balance:')&&x.scope.sku==='BAG-A'),old=r.items.find(x=>x.key==='STOCK');
 assert.equal(fresh.version,0);assert(fresh.eligibleOwnerIds.includes(users.supply.id));
 assert(!fresh.eligibleOwnerIds.includes(users.indonesia.id));
 const {count}=await assign(r,[fresh,old]);assert.equal(count,2);
 assert.equal((await read({kind:'stock',queue:'unassigned',search:'LJ-23'})).total,0);
 assert.equal((await read({owner:users.supply.id,search:'lj-23'})).total,2);
 const owner=()=>readAssignedCase(db,users.supply,fresh.key);
 const c=await owner();
 assert.equal(c.events.length,1);assert(c.events[0].detail.sourceRecheck);assert.equal(c.events[0].detail.ownerId,users.supply.id);
 const route=readWorkspaceRoute(c.action.href.slice(1));
 assert.deepEqual([route.page,route.view,route.entity,route.search,route.status],['inventory','source','BAG-A','印尼','TikTok']);
 const submit=async()=>updateAssignedCase(db,users.supply,{key:c.key,version:(await owner()).version,state:'recheck',reviewDate:reconciliationToday(),evidence:'已核对 LJ-23，待来源更新'});
 const task=async actor=>(await reconciliationTasks(db,actor)).find(t=>actor===users.supply?t.reconciliationKey===fresh.key:t.entity==='submitted');
 await submit();assert.equal((await task(users.supply)).level,'amber');assert.equal((await task(users.finance)).tab,'closure-center');
 const recheck=async()=>{
  const r=await read({queue:'submitted'});assert.deepEqual(r.items.map(c=>c.key),[fresh.key]);
  return post({action:'refresh',keys:[fresh.key],version:r.version});
 };
 assert.equal((await recheck()).remaining,1);
 assert.equal((await owner()).state,'working');assert.equal(await task(users.admin),undefined);
 assert.equal((await task(users.supply)).level,'red');
 await submit();balance(20);
 const ready=await read({queue:'recheck',kind:'stock'});assert.equal(ready.items[0].awaitingRecheck,true);assert.deepEqual(ready.items[0].eligibleOwnerIds,[]);
 assert.equal((await recheck()).resolved,1);assert.equal((await owner()).state,'resolved');
 assert.equal(await task(users.supply),undefined);assert.equal(await task(users.finance),undefined);
 assert.equal((await read({owner:users.supply.id})).total,1);
});
test('新事项由服务器回读，伪造、越权、过期、数据库中途失败均不留半批',async t=>{
 const {read,assign,issue,balance,users,sqlite}=setup(t);
 issue('STOCK');balance(-4);
 const r=await read({kind:'stock'}),fresh=r.items.find(c=>!c.version),old=r.items.find(c=>c.key==='STOCK');
 const snapshot=()=>sqlite.prepare('SELECT case_key,version,owner_id FROM reconciliation_cases ORDER BY case_key').all(),saved=snapshot();
 await assert.rejects(assign(r,[fresh,{key:'closure:fake',version:0}]),/来源/);
 await assert.rejects(assign(r,[fresh,old],users.indonesia.id),/岗位/);
 assert.deepEqual(snapshot(),saved);
 sqlite.exec("CREATE TRIGGER break_last_event BEFORE INSERT ON reconciliation_events WHEN NEW.case_key='STOCK' BEGIN SELECT RAISE(ABORT,'TEST LAST EVENT'); END");
 await assert.rejects(assign(r,[fresh,old]));assert.deepEqual(snapshot(),saved);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM reconciliation_events').get().n,0);
 balance(10);await assert.rejects(assign(r,[fresh]),/来源|更新/);
 assert.deepEqual(snapshot(),saved);
});
test('队列可跨页按逾期、负责人、转派及来源筛选，日报仅匹配有该国家渠道的在岗运营',async t=>{
 const {read,assign,issue,sqlite,users}=setup(t);
 const scope={site:'印尼',channel:'TikTok',date:'2026-12-07'};
 for(let i=0;i<41;i++)issue('D-'+String(i).padStart(2,'0'),'daily',scope);
 let r=await read({kind:'daily',page:8});assert.equal(r.page,2);assert.equal(r.total,41);assert.equal(r.items.length,1);
 const row=r.items[0];assert(row.eligibleOwnerIds.includes(users.indonesia.id));assert(!row.eligibleOwnerIds.includes(users.malaysia.id));
 assert.equal(readWorkspaceRoute(row.action.href.slice(1)).entity,'QIANYI:2026-12-07:印尼:TikTok');
 await assign(r,[row],users.indonesia.id);
 sqlite.prepare("UPDATE reconciliation_cases SET review_date='2021-01-01' WHERE case_key=?").run(row.key);
 r=await read({kind:'daily',queue:'overdue',owner:users.indonesia.id});assert.equal(r.total,1);assert.equal(r.items[0].overdue,true);
 assert.equal((await read({kind:'daily'})).items[0].key,row.key);
 sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(users.indonesia.id);
 r=await read({kind:'daily',queue:'handoff'});assert.equal(r.total,1);assert.equal(r.items[0].ownerId,null);assert(!r.items[0].eligibleOwnerIds.includes(users.indonesia.id));
 await assert.rejects(read({queue:'invented'}),/队列/);
});
test('访问入口保留有特殊字符的 SKU 和源单身份，其他站点或财务不跳越权入口',()=>{
 const c={kind:'stock',scope:{sku:'A% +#& /甲',site:'印尼'}};
 const finance=caseAction({role:'财务'},c);assert.equal(readWorkspaceRoute(finance.href.slice(1)).page,'warehouse-ledger');
 assert.equal(readWorkspaceRoute(finance.href.slice(1)).search,c.scope.sku);
 const daily={kind:'daily',scope:{date:'2026-12-08',site:'印尼',channel:'TikTok'}};
 assert.equal(caseAction({role:'运营',site:'印尼',channel:'Shopee'},daily).href,undefined);
 assert.equal(caseAction({role:'管理员'},{kind:'stock',scope:{sourceUrl:'https://example.com'}}).href.includes('example.com'),false);
 assert.equal(caseAction({role:'财务'},{kind:'appeal',scope:{sourceUrl:'/?page=users'}}).href,undefined);
});
test('从本人可见待办中按工作区、单号和优先级组合查找，不合并同单不同环节',()=>{
 const actor={role:'供应链'},areas=workspaceNavigation(actor);
 const tasks=[{tab:'fulfillment',title:'跟进排产',detail:'LJ-1',level:'red'},{tab:'fulfillment',title:'核对装箱',detail:'LJ-1'},{tab:'inventory',title:'核库存',detail:'LJ-2'},{tab:'users',title:'机密',level:'red'}];
 const ranked=rankedReminderTasks(tasks,['fulfillment','inventory']);
 const filter=options=>reminderQueue(ranked,areas,actor,options);
 assert.deepEqual(filter({area:'supply',query:'lj-1'}).matches,tasks.slice(0,2));
 assert.deepEqual(filter({area:'supply',query:'排产 LJ-1',urgent:true}).matches,[tasks[0]]);
 assert.equal(filter({query:'机密'}).matches.length,0);assert.equal(filter({}).groups.reduce((n,g)=>n+g.count,0),3);
});
test('懒加载单据出现后展开折叠层并定位一次，路由切换、超时或开始输入后停止等待',()=>{
 let listener,timeout,changed,found=false,focused=0,disconnected=0;
 const parent={tagName:'DETAILS',open:false};
 const target={tagName:'DIV',parentElement:parent,focus(){focused++;},scrollIntoView(n){assert.equal(n.behavior,'instant');}};
 const root={querySelector(s){assert.equal(s,'[data-entity-id="N"]');return found?target:null;}};
 const host={CSS:{escape:s=>s},MutationObserver:class{constructor(fn){changed=fn;}observe(){}disconnect(){disconnected++;}},setTimeout(fn){timeout=fn;},clearTimeout(){},addEventListener(k,fn){if(k==='keydown')listener=fn;},removeEventListener(){},matchMedia:()=>({matches:true})};
 focusWorkspaceEntity(root,'N',host);found=true;changed();changed();assert(parent.open);assert.equal(focused,1);assert.equal(disconnected,1);
 for(const event of ['navigation','timeout','key']){
  found=false;const stop=focusWorkspaceEntity(root,'N',host);
  if(event==='key')listener();else if(event==='timeout')timeout();else stop();
  found=true;changed();assert.equal(focused,1);
 }
});

test('复查页跨总部午夜后更新最低日期，保留已选的未来日期和手工清空值',()=>{
 const at=Date.parse('2026-12-13T15:59:59.950Z');
 assert.equal(untilReviewMidnight(at),50);
 const before=reconciliationToday(at),after=reconciliationToday(at+50);
 assert.equal(before,'2026-12-13');assert.equal(after,'2026-12-14');
 assert.equal(nextReviewDate(before,after),after);
 assert.equal(nextReviewDate('2026-12-15',after),'2026-12-15');
 assert.equal(nextReviewDate('',after),'');
});

test('千易复查后仍有同一差异会退回，重复同步不刷屏，成功后才清除待办',async t=>{
 const {read,assign,issue,db,users,sqlite}=setup(t);
 issue('ERP-23');const r=await read({kind:'stock',search:'ERP-23'});await assign(r,r.items);
 const key='ERP-23',get=()=>readAssignedCase(db,users.supply,key);
 await updateAssignedCase(db,users.supply,{key,version:(await get()).version,state:'recheck',reviewDate:reconciliationToday(),evidence:'出库待核对'});
 assert.equal((await read({queue:'submitted'})).total,1);
 issue(key);const returned=await get();assert.equal(returned.state,'working');
 assert.equal(returned.evidence,'出库待核对');assert.equal((await read({queue:'submitted'})).total,0);
 issue(key);assert.equal((await get()).version,returned.version);
 refreshCase(sqlite,{key,kind:'stock',scope:{site:'印尼',sku:key},sourceVersion:'2',issue:'',at:new Date().toISOString()});
 assert.equal((await get()).state,'resolved');assert.equal((await reconciliationTasks(db,users.supply)).length,0);
});

test('库存按国家和 SKU 合并，保留渠道明细、独立负责人和复查记录',async t=>{
 const {read,assign,users,db,sqlite,issue}=setup(t);
 const scope={site:'印尼',sku:'BAG-A'};
 issue('SOURCE','stock',scope);issue('MY','stock',{...scope,site:'马来西亚'});
 sqlite.prepare("UPDATE inventory_balances SET qty=-1 WHERE site='印尼' AND sku='BAG-A'").run();
 const a=await read({kind:'stock'});
 assert.equal(a.total,2);assert.equal(a.sourceCount,4);
 const local=a.items.filter(i=>i.scope.site==='印尼');
 assert.equal(new Set(local.map(i=>i.groupId)).size,1);
 assert.equal(local.length,3);
 await assign(a,local.filter(i=>i.scope.channel==='Shopee'||!i.scope.channel));
 const b=await read({kind:'stock',queue:'unassigned'});
 const rest=b.items.filter(i=>i.scope.site==='印尼');
 assert.deepEqual(rest.map(i=>i.scope.channel),['TikTok']);
 await assign(b,rest,users.supply2.id);
 const c=await read({kind:'stock',owner:users.supply.id});
 assert.equal(c.total,1);assert.equal(c.sourceCount,2);
 assert.equal((await reconciliationTasks(db,users.supply)).length,1);
 assert.deepEqual((await readAssignedCase(db,users.supply,'SOURCE')).related.map(i=>i.label),['Shopee']);
 assert.equal((await readAssignedCase(db,users.supply2,rest[0].key)).related.length,0);
});
test('未纳入批发目录的缺价和历史归属只进资料，主动分工后保留跟进',async t=>{
 const f=fixture({catalogPrices:false});t.after(()=>f.sqlite.close());
 const read=p=>readClosureCenter(f.db,f.users.admin,p);
 const first=await read({});
 assert.equal(first.summary.total,first.summary.urgent+first.summary.attention);
 assert.ok(first.summary.maintenance>0);
 assert.ok(!first.items.some(c=>c.kind==='quote'||c.scope.maintenance));
 const m=await read({tier:'maintenance',kind:'quote'});
 assert.equal(m.total,2);assert.ok(m.items.every(c=>c.tier==='maintenance'));
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM reconciliation_cases').get().n,0);
 await mutateClosureCenter(f.db,f.users.admin,{action:'assign',items:[{key:m.items[0].key,version:0}],version:m.version,ownerId:f.users.finance.id,reviewDate:reconciliationToday(),evidence:'客户提出批发询价'});
 assert.equal((await read({kind:'quote'})).total,1);
 assert.equal((await read({tier:'maintenance',kind:'quote'})).total,1);
 await assert.rejects(read({tier:'typo'}),/队列/);
});
test('仓库双人复核不允许提交人或无权限岗位接手，候选缓存按提交人区分',async t=>{
 const {read,users,issue}=setup(t);
 issue('A','warehouse',{independentReviewer:true,submitterId:users.finance.id});
 issue('B','warehouse',{independentReviewer:true,submitterId:users.admin.id});
 const {items}=await read({kind:'warehouse'});
 const ids=key=>items.find(x=>x.key===key).eligibleOwnerIds;
 assert.equal(ids('A').includes(users.finance.id),false);
 assert.equal(ids('B').includes(users.finance.id),true);
 assert.equal(ids('B').includes(users.supply.id),false);
 assert.equal(ids('B').includes(users.admin.id),false);
});
