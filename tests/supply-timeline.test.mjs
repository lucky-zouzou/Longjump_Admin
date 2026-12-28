import test from 'node:test';
import assert from 'node:assert/strict';
import {projectSupplyTimeline,elapsed,readSupplyTimeline} from '../lib/supply-timeline.mjs';
import {supplyTimelineCsv} from '../lib/supply-timeline-export.mjs';
import {fixture} from './fixtures.mjs';
import {ROLE_PERMISSIONS,navigationForActor,hasPermission} from '../lib/permissions.mjs';
import {scopedFinanceRequestAllowed} from '../lib/finance-scope.mjs';
import {svc,seedMonthly,systemFixture} from './system-fixture.mjs';
import {managePlan} from '../lib/plan-changes.mjs';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';
import {REQUIRED_MONTHLY_SCOPES} from '../lib/rules.mjs';
const t=n=>`2026-11-${String(n).padStart(2,'0')}T00:00:00Z`;
function data(){return {month:'2026-11',users:[{id:'ops',name:'运营甲'},{id:'supply',name:'供应链甲'},{id:'factory',name:'工厂甲'},{id:'admin',name:'管理员甲'}],submissions:[{id:'sub',month:'2026-11',site:'印尼',channel:'TikTok',total_qty:10,actor_id:'ops',submitted_at:t(1)}],approvals:[{id:'a',month:'2026-11',status:'approved',creator_id:'supply',approved_by:'admin',created_at:t(2),version:1,payload_json:JSON.stringify({cost:999,items:[{sku:'A',total:10,allocations:[{site:'印尼',channel:'TikTok',qty:10}]}]})}],purchases:[{id:'p',approval_id:'a',creator_id:'supply',assigned_supply_user_id:'supply',created_at:t(3),supplier_confirmed_at:t(4),document_json:JSON.stringify({approvedAt:t(3),bankAccount:'SECRET-ACCOUNT',totalCost:99999})}],orders:[{id:'o',purchase_order_id:'p',month:'2026-11',series_name:'测试系列',factory_name:'工厂甲',status:'completed',total_planned_qty:10,total_produced_qty:10,assigned_user_id:'factory',created_at:t(3),started_at:t(5),completed_at:t(7),qc_status:'passed',qc_at:t(8),evidence_json:JSON.stringify([{stage:'production_completed',at:t(7),by:'工厂甲',note:'SECRET-NOTE',reference:'SECRET-PROOF'}])}],items:[{id:'i',production_order_id:'o',sku:'A',name:'测试商品',planned_qty:10,produced_qty:10}],purchaseItems:[{purchase_order_id:'p',allocations_json:JSON.stringify([{site:'印尼',channel:'TikTok',qty:10}])}],notices:[],transport:[],legacy:[],audits:[]};}
function notice(qty=10,extra={}){return {id:'n',notice_no:'FH-1',production_order_id:'o',factory_user_id:'factory',supply_user_id:'supply',created_at:t(8),approval_at:t(9),approval_status:'approved',status:'confirmed',packing_json:JSON.stringify({rows:[{itemId:'i',qty}],submittedAt:t(10),reviewedAt:t(11),shippedDate:'2026-11-10',submittedBy:'工厂甲',trackingNo:'SECRET-TRACKING'}),...extra};}
test('全链路五阶段、交接责任人和自然耗时来自关联单据，完成后停止计时',()=>{
 const d=data();d.notices=[notice()];const r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.current,'done');assert.equal(r.duration.hours,216);assert.equal(r.duration.precision,'day');assert.deepEqual(r.stages.map(s=>s.state),['done','done','done','done','done']);assert.deepEqual(r.stages.map(s=>s.duration.hours),[24,24,48,48,72]);assert.equal(r.splits.find(s=>s.id==='purchase').owner,'供应链甲');assert.equal(r.stages[3].owner,'工厂甲');assert.equal(r.stages[4].end,'2026-11-10');assert.deepEqual(projectSupplyTimeline(d,t(25)).rows[0].duration,r.duration);assert.equal(JSON.stringify(r).includes('SECRET'),false);assert.equal(JSON.stringify(r).includes('totalCost'),false);
});
test('未审批计划和仅运营提交也可见，退回重提累计等待且由提交人推进',()=>{
 const d=data();d.orders=[];d.purchases=[];d.approvals[0].status='rejected';d.approvals[0].version=2;d.approvals[0].created_at=t(6);d.audits=[{entity_id:'a',action:'按系列提交月度计划审批',created_at:t(2)}];const r=projectSupplyTimeline(d,t(10)).rows[0];assert.equal(r.current,'approval');assert.equal(r.owner,'供应链甲');assert.equal(r.stages[1].owner,'供应链甲');assert.equal(r.stages[1].duration.hours,192);assert.equal(r.stages[1].state,'attention');d.approvals=[];const only=projectSupplyTimeline(d,t(10)).rows[0];assert.equal(only.current,'submission');assert.equal(only.stages[0].duration.hours,216);assert.equal(only.stages[1].duration,null);
});
test('部分发运逐SKU判断；装箱清单和海运关联不重复计数',()=>{
 const d=data();d.notices=[notice(5,{status:'linked',transport_batch_id:'b'})];d.transport=[{production_order_id:'o',production_order_item_id:'i',batch_id:'b',qty:5,stage:'sea_freight',leg_no:'leg',evidence_json:JSON.stringify([{stage:'booking',at:t(12)}])}];let r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.shippedQty,5);assert.equal(r.current,'dispatch');assert.equal(r.end,null);d.items.push({id:'i2',production_order_id:'o',sku:'B',planned_qty:3,produced_qty:3});d.notices=[notice(20)];r=projectSupplyTimeline(d,t(20)).rows[0];assert.notEqual(r.current,'done');
});
test('计划发货、建立订舱不代表发运；已报发货待复核不关闭',()=>{
 const d=data();d.transport=[{production_order_id:'o',production_order_item_id:'i',batch_id:'b',qty:10,stage:'booking',etd:'2026-11-10',evidence_json:'[]'}];d.notices=[notice(10,{status:'packing_submitted'})];let r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.shippedQty,0);assert.equal(r.pendingShipQty,10);assert.equal(r.current,'dispatch');assert.equal(r.owner,'供应链甲');d.notices=[notice(10,{status:'issued'})];r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.owner,'工厂甲');d.notices=[notice(10,{status:'cancelled'})];assert.equal(projectSupplyTimeline(d,t(20)).rows[0].pendingShipQty,0);
});
test('历史运输凭出运节点计入，取消未发货排除，分腿按件数不按主批次重复',()=>{
 const d=data();d.transport=[{production_order_id:'o',production_order_item_id:'i',batch_id:'b',qty:6,stage:'sea_freight',leg_no:'l1',evidence_json:JSON.stringify([{stage:'booking',at:t(10),by:'供应链甲'}])},{production_order_id:'o',production_order_item_id:'i',batch_id:'b',qty:4,stage:'booking',leg_no:'l2',evidence_json:'[]'}];assert.equal(projectSupplyTimeline(d,t(20)).rows[0].shippedQty,6);d.transport[1].stage='voided';d.transport[1].evidence_json=JSON.stringify([{stage:'booking',at:t(10)},{kind:'unshipped_cancel'}]);assert.equal(projectSupplyTimeline(d,t(20)).rows[0].shippedQty,6);d.transport=[];d.legacy=[{production_order_id:'o',production_order_item_id:'i',shipped_qty:10,stage:'sea_freight',batch_no:'old',evidence_json:JSON.stringify([{stage:'channel_allocation',at:t(12)}])}];const result=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(result.current,'done');assert.equal(result.splits.find(s=>s.id==='notice').state,'skipped');assert.equal(result.stages[4].note,'');
});
test('现货不伪造生产用时，短产不当作全额发运，未关联审批不按月份猜来源',()=>{
 const d=data();d.orders[0].status='ready_from_stock';d.orders[0].started_at=null;d.orders[0].completed_at=null;d.orders[0].evidence_json='[]';let r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.stages[2].state,'skipped');assert.equal(r.stages[3].duration,null);d.orders[0].status='completed_with_variance';d.orders[0].total_produced_qty=9;d.notices=[notice(9)];r=projectSupplyTimeline(d,t(20)).rows[0];assert.notEqual(r.current,'done');d.purchases[0].approval_id='unrelated';r=projectSupplyTimeline(d,t(20)).rows.find(r=>r.id==='o');assert.equal(r.stages[0].state,'unknown');assert.equal(r.start,null);assert.equal(r.duration,null);
});
test('缺失、倒序、未来日期不生成虚假耗时或完成均耗',()=>{
 assert.equal(elapsed(null,t(2)),null);assert.equal(elapsed(t(2),t(1)),null);assert.deepEqual(elapsed(t(1),'2026-11-02'),{hours:24,precision:'day'});const d=data();d.purchases[0].document_json='{}';let r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.stages[1].state,'done');assert.equal(r.stages[1].duration,null);d.notices=[notice(10,{packing_json:JSON.stringify({rows:[{itemId:'i',qty:10}],submittedAt:t(10),shippedDate:'2026-12-01'})})];r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.end,null);assert.equal(r.duration,null);assert.equal(r.stages[4].duration,null);
});
test('全员可看只读进度，真实SQL查询支持空月和活跃账号，范围财务不扩大到审批权限',async()=>{
 const f=fixture();try{
 for(const role of Object.keys(ROLE_PERMISSIONS)){assert.ok(navigationForActor({role}).includes('production-tracking'),role);const id='timeline-'+role;f.sqlite.prepare('INSERT INTO users(id,email,name,role,active,created_at,updated_at) VALUES(?,?,?,?,1,?,?)').run(id,id+'@test.local',role,role,t(1),t(1));const result=await readSupplyTimeline(f.db,{id,role},{month:'2026-11'});assert.deepEqual(result.rows,[]);assert.equal(result.month,'2026-11');}
 assert.ok(navigationForActor({role:'财务',financeMode:'scoped'}).includes('production-tracking'));
 assert.equal(scopedFinanceRequestAllowed(new Request('http://test/api/supply-timeline')),true);assert.equal(scopedFinanceRequestAllowed(new Request('http://test/api/supply-timeline',{method:'POST'})),false);assert.equal(scopedFinanceRequestAllowed(new Request('http://test/api/system?module=production-tracking&export=backup')),false);
 for(const role of ['员工','拍摄剪辑','达人BD','运营','财务'])assert.equal(hasPermission(role,'production.accept'),false);
 f.sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run('timeline-员工');await assert.rejects(readSupplyTimeline(f.db,{id:'timeline-员工'}),e=>e.status===403);await assert.rejects(readSupplyTimeline(f.db,f.users.admin,{month:'2026-13'}),e=>e.status===400);
 }finally{f.sqlite.close();}
});

test('历史已完工但缺时间时保持完成状态，耗时不借用当前时间',()=>{const d=data();d.orders[0].started_at=null;d.orders[0].completed_at=null;d.orders[0].evidence_json='[]';const r=projectSupplyTimeline(d,t(20)).rows[0];assert.equal(r.stages[2].state,'done');assert.equal(r.stages[2].duration,null);assert.equal(r.stages[3].state,'done');assert.equal(r.stages[3].duration,null);assert.equal(r.current,'dispatch');});

test('导出保留日期精度和共享阶段键，不把按日发货伪装成小时记录',()=>{const d=data();d.notices=[notice()];const rows=projectSupplyTimeline(d,t(20)).rows;rows[0].title='=危险公式';const csv=supplyTimelineCsv(rows);assert.equal(csv.split('\r\n').length,6);assert.ok(csv.includes('2026-11-10（按日）'));assert.ok(!csv.includes('2026/11/10 08:00'));assert.ok(csv.includes('approval:a'));assert.ok(csv.includes('\t=危险公式'));assert.ok(!csv.includes('SECRET'));assert.equal(supplyTimelineCsv([]).split('\r\n').length,1);});

test('全站确认零需求后审批即结案，空白、缺载荷和待审不推断为零',async t=>{
 const f=systemFixture();t.after(()=>f.sqlite.close());
 const month='2026-09',read=async()=> (await readSupplyTimeline(f.db,f.users.sales,{month})).rows[0];
 for(const scope of REQUIRED_MONTHLY_SCOPES)await svc.monthlySubmit({...f.users.indonesia,...scope},{...scope,month,zeroDemand:true,zeroReason:'本月库存充足无需采购'});
 const {approvalId}=await (await svc.submitPlan(f.users.supply,{month})).json();
 assert.equal((await read()).current,'approval');
 await svc.decideApproval(f.users.admin,{approvalId,version:1,decision:'approve',comment:'确认本月无需备货'});
 const r=await read();
 assert.equal(r.current,'done');assert.equal(r.zeroDemand,true);assert.ok(r.end);assert.equal(r.end,r.stages[1].end);
 assert.equal(r.scopes.length,REQUIRED_MONTHLY_SCOPES.length);
 assert.deepEqual(r.stages.map(s=>s.state),['done','done','skipped','skipped','skipped']);
 assert.ok(r.stages.slice(2).every(s=>s.duration===null));
 assert.match(supplyTimelineCsv([r]),/零需求已结案/);
 const d=data();d.orders=[];d.purchases=[];d.approvals[0].payload_json='{"items":[]}';d.submissions[0].total_qty=0;
 assert.notEqual(projectSupplyTimeline(d).rows[0].current,'done');
 d.submissions[0].zero_demand=1;d.approvals[0].payload_json='{}';
 assert.notEqual(projectSupplyTimeline(d).rows[0].current,'done');
});

test('变更审批待办只到可审批人，核准后替换草稿，排产从本次核准起算，原单停止计时',async t=>{
 const f=systemFixture();t.after(()=>f.sqlite.close());
 const approvalId=seedMonthly(f),{admin,supply,sales}=f.users,month='2026-09',ctx={buildSeriesOrders:svc.buildSeriesOrders};
 await svc.decideApproval(admin,{approvalId,version:1,decision:'approve',comment:'核准原始备货'});
 const original=f.sqlite.prepare('SELECT id FROM series_production_orders').get();
 const {id}=await managePlan(f.db,supply,{action:'planChangeSubmit',approvalId,version:2,reason:'按已核实需求追加',rows:[{sku:'BAG-A',site:'印尼',channel:'TikTok',qty:15}]},ctx);
 const pending=async actor=>(await workspaceTasks(f.db,actor)).filter(task=>task.entity===id);
 assert.deepEqual((await pending(admin)).map(r=>[r.tab,r.month]),[['monthly',month]]);
 assert.deepEqual(await pending(supply),[]);
 await managePlan(f.db,admin,{action:'planChangeDecide',changeId:id,version:1,reason:'核准修订后计划',decision:'approve',supplyUserId:supply.id},ctx);
 assert.deepEqual(await pending(admin),[]);
 const approved=f.sqlite.prepare('SELECT updated_at FROM plan_changes WHERE id=?').get(id);
 const rows=(await readSupplyTimeline(f.db,sales,{month})).rows;
 assert.equal(rows.length,1);assert.notEqual(rows[0].id,original.id);assert.equal(rows[0].plannedQty,15);
 assert.equal(rows[0].source,'月度备货');assert.equal(rows[0].stages[1].key,'approval:'+approvalId);
 assert.equal(rows[0].stages[2].start,approved.updated_at);assert.equal(rows[0].splits[0].id,'amendment');
 assert.ok(!supplyTimelineCsv(rows).includes(original.id));
 const again=await managePlan(f.db,admin,{action:'planChangeSubmit',approvalId,version:3,reason:'二次调整待另人审核',rows:[{sku:'BAG-A',site:'印尼',channel:'TikTok',qty:18}]},ctx);
 assert.ok(!(await workspaceTasks(f.db,admin)).some(task=>task.entity===again.id));
});

test('老生产单按可执行动作登记完工，质检只分派有权限岗位，取消采购不再发待办',async t=>{
 const f=systemFixture();t.after(()=>f.sqlite.close());
 const approvalId=seedMonthly(f),factory={id:'factory-1',name:'工厂甲',role:'工厂'};
 await svc.decideApproval(f.users.admin,{approvalId,version:1,decision:'approve',comment:'开始备货生产'});
 const {id}=f.sqlite.prepare('SELECT id FROM series_production_orders').get();
 const tasks=async actor=>(await workspaceTasks(f.db,actor)).filter(t=>t.entity===id&&t.tab==='fulfillment').map(t=>t.title);
 f.sqlite.exec("UPDATE series_production_orders SET status='pending'");
 assert.deepEqual(await tasks(factory),['登记生产完成']);
 f.sqlite.exec("UPDATE series_production_orders SET status='completed',qc_status='pending'");
 for(const a of [factory,f.users.admin,f.users.supply,f.users.finance]){
  assert.equal((await tasks(a)).includes('确认生产质检'),hasPermission(a.role,'production.qc'));
 }
 f.sqlite.exec("UPDATE series_purchase_orders SET status='cancelled'");
 assert.deepEqual(await tasks(f.users.supply),[]);
 assert.deepEqual((await readSupplyTimeline(f.db,f.users.sales,{month:'2026-09'})).rows,[]);
});

test('线下补录按实际发货日完成，审批或后续开船均不会重复计时或核销',()=>{
 const d=data();
 const events=[{kind:'offline_dispatch',shippedDate:'2026-11-10',at:t(11),by:'管理员甲'}];
 d.transport=[{production_order_id:'o',production_order_item_id:'i',batch_id:'b',qty:10,leg_no:'l1',stage:'booking',evidence_json:JSON.stringify(events)}];
 for(const stage of ['booking','sea_freight','on_shelf']){
  d.transport[0].stage=stage;
  d.transport[0].evidence_json=JSON.stringify(events);
  const r=projectSupplyTimeline(d,t(20)).rows[0];
  assert.equal(r.shippedQty,10);
  assert.equal(r.current,'done');
  assert.equal(r.stages[4].end,'2026-11-10');
  assert.equal(r.duration.hours,216);
  if(stage==='booking')events.push({stage:'booking',at:t(13)});
 }
});

test('分批发货按未完成的动作交接，历史通知停止计时，多批并行展示',()=>{
 const d=data(),read=()=>projectSupplyTimeline(d,t(20)).rows[0];
 d.notices=[notice(6,{status:'linked',transport_batch_id:'b'})];
 assert.equal(read().owner,'供应链甲');assert.match(read().splits.find(x=>x.key==='notice:remaining:o').label,/4 件/);
 const n=notice(4,{id:'n2',created_at:t(14),status:'issued',approval_status:'pending',approval_at:null,items_json:'[{"itemId":"i","qty":4}]',packing_json:'{}'});
 d.notices.push(n);assert.equal(read().owner,'管理员 · 待明确');
 assert.deepEqual(read().splits.filter(x=>x.state==='active').map(x=>x.key),['notice-approval:n2']);
 n.approval_status='approved';n.approval_at=t(15);assert.equal(read().owner,'工厂甲');
 n.items_json='[{"itemId":"i","qty":2}]';assert.equal(read().owner,'工厂甲 / 供应链甲');
 n.status='cancelled';assert.equal(read().owner,'供应链甲');
});
