import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixtures.mjs'
import {kpiSources} from '../lib/field-kpi-sources.mjs'

test('KPI 按雅加达业务日去重有效拜访，隔离其他销售、待审和请假隐私', async () => {
  const f = fixture(), {sales, sales2} = f.users
  const customer = f.orderRow(await f.create()).customer_id
  const other = f.orderRow(await f.create({who: sales2})).customer_id
  function add(kind, status, start, end, data, owner = sales) {
    const id = crypto.randomUUID()
    f.sqlite.prepare(`INSERT INTO field_records
      (id,kind,sales_user_id,customer_id,business_date,end_date,status,data_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, kind, owner.id, kind === 'visit' ? (owner === sales ? customer : other) : null,
      start, end, status, JSON.stringify({...data, note:'SENSITIVE'}), start, start)
  }
  const visit = (status, day, owner = sales) => add('visit', status, day, day,
    {customer:{name:owner === sales ? 'Toko' : 'OTHER', phone:'SENSITIVE'}}, owner)
  visit('valid', '2026-08-01')
  visit('valid', '2026-08-01')
  visit('review', '2026-08-01')
  visit('draft', '2026-08-01')
  visit('valid', '2026-08-01', sales2)
  visit('valid', '2026-08-31')
  add('leave', 'approved', '2026-07-30', '2026-08-02', {leaveType:'sick'})
  add('leave', 'pending', '2026-08-03', '2026-08-04', {leaveType:'personal'})
  add('leave', 'approved', '2026-08-03', '2026-08-04', {leaveType:'sick'}, sales2)
  add('leave', 'approved', '2026-08-14', '2026-08-14', {leaveType:'personal'})
  add('leave', 'approved', '2026-08-30', '2026-09-01', {leaveType:'annual'})
  f.sqlite.exec("UPDATE wholesale_customers SET created_at='2026-08-01'")
  const data = await kpiSources(f.db, sales.id, '2026-08')
  assert.equal(data.days.length, 31)
  assert.deepEqual(data.days[0], {date:'2026-08-01', visits:1, pending:1, leave:'sick', customers:['Toko']})
  assert.equal(data.days[1].leave, 'sick')
  assert.equal(data.days[2].leave, '')
  assert.equal(data.days[13].leave, 'permission')
  assert.equal(data.days[30].leave, 'leave')
  assert.equal(data.days[30].visits, 1)
  assert.deepEqual(data.customers.map(c => c.id), [customer])
  assert.doesNotMatch(JSON.stringify(data), /SENSITIVE|OTHER|081200000|Jakarta/)
  assert.equal((await kpiSources(f.db, sales.id, '2028-02')).days.length, 29)
  await assert.rejects(kpiSources(f.db, sales.id, '2026-13'), RangeError)
})

test('KPI 订单净回款按核销日期分期，排除未核销银行余额、发票及 31 日，冲正归零区别于缺失', async () => {
  const f = fixture(), {sales, finance} = f.users
  const orderId = await f.create(), customerId = f.orderRow(orderId).customer_id
  await f.approve(orderId)
  f.sqlite.exec("UPDATE wholesale_customers SET created_at='2026-08-01'")
  const amounts = async () => (await kpiSources(f.db, sales.id, '2026-08')).customers[0].receipts
  const note = '验证财务核销'
  const bank = await f.call(finance, 'bankReceiptCreate', {customerId, businessDate:'2026-08-01',
    amount:200000, bankAccount:'TEST', reference:'BANK', note})
  await f.change(finance, orderId, 'financeAdd', {kind:'invoice', amount:100000, businessDate:'2026-08-12', reference:'INVOICE', note})
  assert.deepEqual(await amounts(), [null, null])
  await f.call(finance, 'bankReceiptAllocate', {receiptId:bank.id, version:1, businessDate:'2026-08-15',
    allocations:[{orderId, version:f.orderRow(orderId).version, amount:120000}]})
  assert.deepEqual(await amounts(), [120000, null])
  const entryId = f.sqlite.prepare('SELECT id FROM wholesale_finance_entries WHERE bank_receipt_id=?').get(bank.id).id
  await f.change(finance, orderId, 'financeReverse', {entryId, businessDate:'2026-08-15', reference:'UNALLOCATE', note})
  assert.deepEqual(await amounts(), [0, null])
  for (const [date, amount] of [['16', 10000], ['30', 15000], ['31', 99000]]) {
    await f.change(finance, orderId, 'financeAdd', {kind:'receipt', amount, businessDate:'2026-08-' + date, reference:'RECEIPT-' + date, note})
  }
  assert.deepEqual(await amounts(), [0, 25000])
})

test('KPI 按期反映退款与冲正，不给交接后的新销售计入历史回款，不显示停用客户', async () => {
  const f = fixture(), {sales, sales2} = f.users
  const orderId = await f.create(), customerId = f.orderRow(orderId).customer_id
  f.sqlite.exec("UPDATE wholesale_customers SET created_at='2026-08-01'")
  const read = async actor => (await kpiSources(f.db, actor.id, '2026-08')).customers.map(c => c.receipts)
  for (const [kind, day, amount] of [['receipt', '05', 80000], ['receipt_void', '06', 80000],
    ['receipt', '08', 90000], ['refund', '14', 40000], ['refund_void', '15', 40000], ['refund', '16', 5000]]) {
    f.sqlite.prepare(`INSERT INTO wholesale_finance_entries(id, order_id, kind, amount, reference, business_date, note, actor_id, created_at)
      VALUES(?,?,?,?,?,?,'TEST','finance-1','2026-08-16')`).run(crypto.randomUUID(), orderId, kind, amount, day, '2026-08-' + day)
  }
  assert.deepEqual(await read(sales), [[90000, -5000]])
  f.sqlite.prepare('UPDATE wholesale_orders SET service_user_id=? WHERE id=?').run(sales2.id, orderId)
  assert.deepEqual(await read(sales), [[null, null]])
  f.sqlite.prepare('UPDATE wholesale_customers SET sales_user_id=? WHERE id=?').run(sales2.id, customerId)
  assert.deepEqual(await read(sales), [])
  assert.deepEqual(await read(sales2), [[null, null]])
  f.sqlite.prepare('UPDATE wholesale_customers SET active=0 WHERE id=?').run(customerId)
  assert.deepEqual(await read(sales2), [])
})
