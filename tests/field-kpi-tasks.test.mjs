import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {mutateKpi,readKpi} from '../lib/field-kpi.mjs';
import {fieldKpiTasks} from '../lib/field-kpi-tasks.mjs';
import {workspaceTasks} from '../lib/workspace-tasks.mjs';
import {collectReminderTasks,expandReminderTasks} from '../lib/task-reminder-routing.mjs';

const month='2026-02';
const daily={action:'daily',date:month+'-01',attendance:'present',report:'complete',summary:'Private summary'};
function setup(t){
  const f=fixture();
  t.after(()=>f.sqlite.close());
  const send=(actor,payload)=>mutateKpi(f.db,actor,{salesUserId:actor.id,month,version:0,operationId:crypto.randomUUID(),...payload});
  const tasks=async user=>(await workspaceTasks(f.db,user)).filter(x=>x.tab==='wholesale'&&x.view==='kpi');
  return {...f,send,tasks};
}

test('KPI 待办按人按月汇总，退回后仅本人待处理，重提审核后清空，飞书不采集',async t=>{
  const {users,send,tasks,db}=setup(t);
  const {sales,sales2,admin}=users;
  const first=await send(sales,daily);
  const lead=await send(sales,{action:'lead',date:daily.date,name:'My store',contact:'081234567890',need:'Tas'});
  const [task]=await tasks(admin);
  assert.deepEqual([task.month,task.entity,task.level],[month,sales.id,'amber']);
  assert.match(task.detail,/待审 2 项/);
  assert.equal((await readKpi(db,admin,task.month,task.entity)).salesUserId,sales.id);
  assert.doesNotMatch(JSON.stringify(task),/Private summary|My store|081234567890/);
  assert.deepEqual(await tasks(sales),[]);
  const review=(kind,row,decision)=>send(admin,{action:'review',kind,key:row.key,version:row.version,
    salesUserId:sales.id,decision,reason:'核对信息'});
  await review('lead',lead,'approved');
  const rejected=await review('daily',first,'rejected');
  assert.deepEqual(await tasks(admin),[]);
  const corrections=await tasks(sales);
  assert.equal(corrections.length,1);
  assert.match(corrections[0].detail,/待修正 1 项/);
  for(const user of [sales2,users.finance,users.supply,users.indonesia,{...sales,site:'越南'},{...sales,active:false}]){
    assert.deepEqual(await fieldKpiTasks(db,user),[]);
  }
  assert.deepEqual(expandReminderTasks([task,...corrections]),[]);
  const current=await send(sales,{...daily,summary:'Updated',version:rejected.version});
  assert.deepEqual(await tasks(sales),[]);
  assert.equal((await tasks(admin)).length,1);
  await review('daily',current,'approved');
  assert.deepEqual(await tasks(admin),[]);

  await send(sales,dailyFor('2026-01'));
  await send(sales2,dailyFor('2026-01'));
  await send(sales2,daily);
  const work=await tasks(admin);
  assert.equal(work.length,3);
  assert.equal(new Set(work.map(r=>r.taskKey)).size,3);
  assert.equal(work.filter(r=>r.month==='2026-01').length,2);
  const external=await collectReminderTasks(db,{taskReader:fieldKpiTasks});
  assert.deepEqual(external.tasks,[]);
});
function dailyFor(period){return {...daily,month:period,date:period+'-01'};}

test('后批假期变更时待办与 KPI 详情一致，归档后不再催办',async t=>{
  const {db,users:{sales,admin},send,tasks,sqlite}=setup(t);
  await send(sales,daily);
  sqlite.prepare(`INSERT INTO field_records(id,kind,sales_user_id,business_date,end_date,status,data_json,created_at,updated_at)
      VALUES('leave','leave',?,'2026-02-01','2026-02-03','approved',?,?,?)`)
    .run(sales.id,JSON.stringify({leaveType:'annual'}),daily.date,daily.date);
  assert.deepEqual(await tasks(admin),[]);
  assert.equal((await tasks(sales)).length,1);
  const screen=await readKpi(db,sales,month);
  assert.equal(screen.days[0].review,'rejected');
  await send(sales,{...daily,version:1,attendance:'leave'});
  assert.deepEqual(await tasks(sales),[]);
  assert.equal((await tasks(admin)).length,1);
  // Even a stale pending entry left by an older import must not reopen archived work.
  sqlite.prepare(`INSERT INTO field_kpi_entries(id,month,sales_user_id,kind,entry_key,review,payload_json,version,updated_by,updated_at)
      VALUES('archive',?,?,'result','month','approved','{}',1,?,?)`).run(month,sales.id,admin.id,daily.date);
  assert.deepEqual(await tasks(admin),[]);
});
