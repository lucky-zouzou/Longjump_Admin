import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixtures.mjs'
import {fieldToday} from '../lib/field-sales.mjs'
import {readKpi, mutateKpi} from '../lib/field-kpi.mjs'

const month = '2026-02'
const proof = 'https://example.test/receipt'
const daily = {action:'daily', date:'2026-02-01', attendance:'present', report:'complete', summary:'Toko A'}
const lead = {action:'lead', date:daily.date, name:'Toko A', contact:'081234567890', need:'Tas'}
const contact = {action:'contact', key:'1', date:daily.date, name:'Agus', channel:'WhatsApp', status:'done'}

function setup() {
  const f = fixture(), {admin, sales} = f.users
  const read = (actor = sales, period = month, id = sales.id) => readKpi(f.db, actor, period, id)
  const send = (payload, actor = sales) => mutateKpi(f.db, actor,
    {month, salesUserId:sales.id, operationId:crypto.randomUUID(), version:0, ...payload})
  const review = (kind, row, extra = {}) => send({action:'review', kind, key:row.key, version:row.version,
    decision:'approved', ...extra}, admin)
  const customer = async (name = 'Toko A', owner = sales) => {
    const id=(await f.call(owner, 'customerCreate',
    {name, salesUserId:owner.id, contact:'Agus', phone:'081234567890', city:'Jakarta', address:'Jalan A'})).id
    f.sqlite.prepare("UPDATE wholesale_customers SET created_at='2026-02-01' WHERE id=?").run(id)
    return id
  }
  return {...f, read, send, review, customer}
}

test('线下 KPI 仅本人可填报，管理员可审不可代填，隔离其他销售、站点及月份', async () => {
  const {db, users, send, read, sqlite} = setup()
  const {admin, sales, sales2, supply, finance, indonesia} = users
  for (const actor of [sales2, {...sales, site:'马来西亚'}, supply, finance, indonesia]) {
    await assert.rejects(read(actor), {status:403})
    await assert.rejects(send(daily, actor), {status:403})
  }
  await assert.rejects(send(daily, admin), {status:403})
  await assert.rejects(send({action:'weight', paymentWeight:75}), {status:403})
  await assert.rejects(send({action:'review', kind:'daily', key:daily.date, decision:'approved'}), {status:403})
  await assert.rejects(read(admin, month, supply.id), {status:404})
  for (const invalid of ['2026-00', '2026-2', '2099-12']) await assert.rejects(read(admin, invalid), {status:400})
  await send(lead)
  assert.deepEqual((await read()).team.map(row => row.id), [sales.id])
  assert.equal((await read(admin)).team.find(row => row.id === sales.id).pending, 1)
  assert.equal((await readKpi(db, sales2, month)).leads.length, 0)
  assert.equal((await read(sales, '2026-01')).leads.length, 0)
  sqlite.prepare('UPDATE users SET active=0 WHERE id=?').run(sales.id)
  await assert.rejects(send(daily), {status:403})
  assert.equal((await read(admin)).leads.length, 1)
})

test('日报按雅加达提交日判断时效，补录不能冒充当天，校验日期、假别及审批时的新请假', async () => {
  const {read, send, review, users:{sales, admin}, sqlite} = setup()
  const today = fieldToday(), current = today.slice(0, 7)
  for (const date of ['2026-01-31', '2026-02-29', '2026-02-00', '2026-03-01']) {
    await assert.rejects(send({...daily, date}), {status:400})
  }
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10)
  await assert.rejects(send({...daily, date:tomorrow, month:tomorrow.slice(0,7)}), {status:400})
  await assert.rejects(send({...daily, summary:' '}), {status:400})
  await assert.rejects(send({...daily, proof:'http://example.test'}), {status:400})
  const submitted = await send({...daily, date:today, month:current})
  await review('daily', submitted, {month:current})
  assert.equal((await read(sales, current)).score.onTime, 1)
  await assert.rejects(send({action:'close', month:current}, admin), {status:400})
  const late = await send({...daily, submittedOn:daily.date, visits:99, review:'approved'})
  const backfill = (await read()).days[0]
  assert.deepEqual([backfill.submittedOn, backfill.visits, backfill.review], [today, 0, 'pending'])
  await review('daily', late)
  assert.equal((await read()).score.onTime, 0)
  const other = await send({...daily, date:'2026-02-02'})
  sqlite.prepare(`INSERT INTO field_records(id,kind,sales_user_id,business_date,end_date,status,data_json,created_at,updated_at)
      VALUES('leave','leave',?,'2026-02-01','2026-02-03','approved',?, ?, ?)`)
    .run(sales.id, JSON.stringify({leaveType:'personal'}), today, today)
  assert.equal((await read()).days[0].review, 'rejected')
  await assert.rejects(review('daily', other), {status:409})
  await assert.rejects(send({...daily, date:'2026-02-03', attendance:'off'}), {status:400})
  await review('daily', await send({...daily, version:2, attendance:'permission'}))
  assert.equal((await read()).days[0].review, 'approved')
})

test('周联系按月内 7 日划分，幂等重试不重复写入，拒绝过期版本及改动后的重放', async () => {
  const {send, read, sqlite} = setup()
  const request = {...contact, operationId:crypto.randomUUID()}
  const first = await send(request)
  assert.equal((await send(request)).replayed, true)
  await assert.rejects(send({...request, name:'B'}), {status:409})
  await assert.rejects(send({...contact, status:'failed'}), {status:409})
  await assert.rejects(send({...contact, key:'2', date:'2026-02-07'}), {status:400})
  await send({...contact, key:'2', date:'2026-02-08', status:'planned'})
  assert.deepEqual((await read()).score.weeks, [true, false, false, false])
  await send({...contact, version:first.version, status:'failed'})
  await send({...contact, key:'4', date:'2026-02-28'})
  const view = await read()
  assert.deepEqual(view.score.weeks, [false, false, false, true])
  assert.equal(view.revision, 4)
  assert.equal(sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE action='field.kpi.contact'").get().n, 4)
})

test('潜客验证联系方式并按印尼号码去重，退回须有原因，更正后再审，审批前不计分', async () => {
  const {send, read, review} = setup()
  const row = await send(lead)
  await assert.rejects(send({...lead, contact:'+62 (812) 3456-7890'}), {status:409})
  await assert.rejects(send({...lead, contact:'  '}), {status:400})
  await assert.rejects(review('lead', row, {decision:'rejected'}), {status:400})
  const rejected = await review('lead', row, {decision:'rejected', reason:'请补充需求'})
  const view = await read()
  assert.equal(view.leads[0].reason, '请补充需求')
  assert.equal(view.team[0].rejected, 1)
  assert.equal(view.score.leadCount, 0)
  const resubmitted = await send({...lead, key:row.key, version:rejected.version, need:'Tas sekolah'})
  await assert.rejects(review('lead', row), {status:409})
  assert.equal((await read()).score.missingLeads, 1)
  await review('lead', resubmitted)
  const updated = await read()
  assert.equal(updated.leads.length, 1)
  assert.equal(updated.leads[0].reason, '')
  assert.equal(updated.score.leadCount, 1)
  assert.equal(updated.team[0].pending, 0)
})

test('付款凭证、零额与未提交分开，交接保留本月原快照，不能冒用其他人门店或重复计入', async () => {
  const {customer, send, read, review, sqlite, users:{sales2, admin}} = setup()
  const customerId = await customer(), other = await customer('Toko B', sales2)
  const payment = {action:'payment', customerId, period:1, amount:50000, proof}
  await assert.rejects(send({...payment, customerId:other}), {status:403})
  for (const patch of [{proof:''}, {proof:'http://example.test'}, {period:3}, {amount:0}, {amount:1.5}, {amount:-1}]) {
    await assert.rejects(send({...payment,...patch}), {status:400})
  }
  const first = await send({...payment, customer:{name:'Fake'}})
  const pending = await read()
  assert.equal(pending.stores[0].name, 'Toko A')
  assert.equal(pending.score.periods[0].missing, 1)
  await review('payment', first, {period:1})
  sqlite.prepare("UPDATE wholesale_customers SET sales_user_id=?, name='New name' WHERE id=?").run(sales2.id, customerId)
  assert.equal((await read(sales2, month, sales2.id)).stores.some(c => c.id === customerId), false)
  await assert.rejects(send({...payment, salesUserId:sales2.id}, sales2), {status:409})
  await review('payment', await send({...payment, period:2, amount:0, proof:''}), {period:2})
  const data = await read(admin)
  assert.deepEqual(data.stores[0].receipts, [null, null])
  assert.equal(data.stores[0].name, 'Toko A')
  assert.deepEqual(data.score.periods.map(p => [p.paid,p.unpaid,p.missing,p.total]),
    [[1,0,0,50000],[0,1,0,0],[1,0,0,50000]])
  for (const table of ['wholesale_finance_entries', 'wholesale_bank_receipts', 'wholesale_orders']) {
    assert.equal(sqlite.prepare('SELECT count(*) n FROM ' + table).get().n, 0)
  }
})

test('完整 2 月从销售填报到管理员锁档，待核和冲突拦截，归档固定分数，说明原因后可重开', async () => {
  const {customer, send, read, review, sqlite, users:{admin, sales}} = setup()
  const customerId = await customer()
  const close = snapshot => ({action:'close', revision:snapshot.revision, version:snapshot.resultVersion, score:snapshot.score})
  await assert.rejects(send(close(await read(admin)), admin), {status:400})
  for (let day = 1; day <= 28; day++) {
    const date = month + '-' + String(day).padStart(2, '0')
    const workday = day % 7 === 1
    await review('daily', await send(workday ? {...daily, date} : {action:'daily', date, attendance:'off'}))
    if (workday) await send({...contact, date, key:String(Math.ceil(day / 7))})
  }
  await review('lead', await send(lead))
  await review('payment', await send({action:'payment', customerId, period:1, amount:50000, proof}), {period:1})
  await review('payment', await send({action:'payment', customerId, period:2, amount:0}), {period:2})
  sqlite.prepare(`INSERT INTO field_records(id,kind,sales_user_id,customer_id,business_date,end_date,status,data_json,created_at,updated_at)
    VALUES('v','visit',?,?,'2026-02-01','2026-02-01','review','{}','2026-02-01','2026-02-01')`).run(sales.id, customerId)
  const pending = await read(admin)
  assert.equal(pending.pendingVisits, 1)
  assert.equal(pending.score.total, null)
  await assert.rejects(send(close(pending), admin), {status:400})
  sqlite.exec("UPDATE field_records SET status='valid' WHERE id='v'")
  const before = await read(admin)
  assert.deepEqual(before.score.metrics.map(m => m.points), [2, 10, 16, 2.5, 10])
  assert.equal(before.score.total, 40.5)
  assert.equal(before.score.grade, 'C')
  await assert.rejects(send({action:'weight', paymentWeight:101}, admin), {status:400})
  await send({action:'weight', paymentWeight:40}, admin)
  await assert.rejects(send(close(before), admin), {status:409})
  const preview = await read(admin)
  assert.deepEqual(preview.score.metrics.map(m => m.weight), [18,15,12,15,40])
  assert.equal(preview.score.total, 42.88)
  await assert.rejects(send({...close(preview), score:{...preview.score, total:100}}, admin), {status:409})
  await assert.rejects(send(close(preview)), {status:403})
  const request = {...close(preview), operationId:crypto.randomUUID()}
  const result = await send(request, admin)
  assert.equal((await send(request, admin)).replayed, true)
  await assert.rejects(send({...contact, version:1}), {status:409})
  await assert.rejects(send({action:'weight', paymentWeight:30, version:1}, admin), {status:409})
  await customer('Toko baru')
  const frozen = await read()
  assert.ok(frozen.closed)
  assert.equal(frozen.canEdit, false)
  assert.equal(frozen.stores.length, 1)
  assert.deepEqual(frozen.score, preview.score)
  assert.equal(frozen.team[0].total, preview.score.total)
  const reopen = {action:'reopen', version:result.version}
  await assert.rejects(send(reopen, admin), {status:400})
  await assert.rejects(send({...reopen, reason:'新增门店'}), {status:403})
  await send({...reopen, reason:'新增门店'}, admin)
  const open = await read()
  assert.ok(open.canEdit && !open.closed)
  assert.equal(open.stores.length, 1)
  assert.equal(open.score.total, preview.score.total)
  assert.equal(open.team[0].total, null)
  assert.equal(sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE action IN ('field.kpi.close','field.kpi.reopen')").get().n, 2)
})

test('管理员按月圈定门店，客户变动不改变固定分母，销售不能移除或跨店填报',async()=>{
  const {customer,send,read,users:{admin,sales},sqlite}=setup()
  const a=await customer('Toko A'),b=await customer('Toko B'),c=await customer('Toko C')
  const later=await customer('Toko D')
  sqlite.prepare("UPDATE wholesale_customers SET created_at='2026-02-28T17:00:00.000Z' WHERE id=?").run(later)
  assert.equal((await read()).stores.length,3)
  const roster={action:'roster',customerIds:[a,b],reason:'核对考核门店'}
  await assert.rejects(send(roster,sales),{status:403})
  await assert.rejects(send({...roster,customerIds:[later]},admin),{status:409})
  await send(roster,admin)
  assert.equal((await read()).rosterOptions,undefined)
  assert.equal((await read(admin)).rosterOptions.length,3)
  const pay={action:'payment',customerId:a,period:1,amount:30000,proof}
  await assert.rejects(send({...pay,customerId:c}),{status:403})
  await send(pay)
  sqlite.prepare('UPDATE wholesale_customers SET active=0 WHERE id=?').run(b)
  assert.deepEqual((await read()).stores.map(s=>s.id),[a,b])
  await assert.rejects(send({...roster,version:1,customerIds:[b]},admin),{status:409})
  await send({...roster,version:1,customerIds:[a,c]},admin)
  const data=await read(admin)
  assert.equal(data.rosterVersion,2)
  assert.deepEqual(data.stores.map(s=>s.id),[a,c])
  assert.equal(data.rosterOptions.find(s=>s.id===a).locked,true)
})

test('KPI 原样重提不撤销核实、重写日报时间或增加待办，退回和实际修改仍送审', async () => {
  const {send,read,review,customer,sqlite}=setup()
  const payment={action:'payment',customerId:await customer(),period:1,amount:50000,proof}
  const first=await send(daily)
  // A daily report verified on the original day, opened again in a later month.
  sqlite.prepare("UPDATE field_kpi_entries SET payload_json=json_set(payload_json,'$.submittedOn',?) WHERE kind='daily'").run(daily.date)
  const approved=await review('daily',first)
  const pay=await review('payment',await send(payment),{period:1})
  const prospect=await review('lead',await send(lead))
  const before=await read()
  assert.equal(before.score.onTime,1)
  const count=()=>sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE action LIKE 'field.kpi.%'").get().n
  const audits=count()
  for(const [payload,row] of [[{...daily,summary:' Toko A '},approved],[payment,pay],[lead,prospect]]){
    const result=await send({...payload,key:row.key,version:row.version})
    assert.equal(result.unchanged,true)
    assert.equal(result.version,row.version)
  }
  assert.deepEqual(await read(),before)
  assert.equal(count(),audits)
  await assert.rejects(send({...daily,version:first.version}),{status:409})
  const changed=await send({...daily,summary:'Toko B',version:approved.version})
  assert.equal((await read()).days[0].review,'pending')
  assert.equal((await send({...daily,summary:'Toko B',version:changed.version})).unchanged,true)
  const rejected=await review('daily',changed,{decision:'rejected',reason:'请复核'})
  await send({...daily,summary:'Toko B',version:rejected.version})
  assert.equal((await read()).days[0].review,'pending')
})
