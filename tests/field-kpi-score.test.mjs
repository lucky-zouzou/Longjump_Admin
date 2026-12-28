import test from 'node:test'
import assert from 'node:assert/strict'
import {scoreKpi, normalizeContact, validProof} from '../lib/field-kpi-score.mjs'

function payment(amount) {
  return {amount, proof: amount ? 'https://proof.example.test/transfer' : '', review: 'approved'}
}
function store(i, a, b) {
  return {id: 'shop-' + i, code: 'ID-' + i, name: 'Shop ' + i, contact: 'Owner ' + i,
    periods: [payment(a), payment(b)]}
}
function sample(month = '2026-12') {
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(-2)), 0)).getUTCDate()
  const days = Array.from({length: count}, (_, index) => {
    const date = month + '-' + String(index + 1).padStart(2, '0')
    return {date, attendance: 'present', report: 'complete', visits: 3, submittedOn: date, review: 'approved'}
  })
  const contacts = days.filter((_, i) => i % 7 === 0)
    .map(day => ({date: day.date, name: 'Shop', channel: 'WhatsApp', status: 'done'}))
  const leads = Array.from({length: 8}, (_, i) => ({
    date: days[i].date, name: 'Prospect ' + i, contact: '0812345678' + i, need: 'bags', review: 'approved'
  }))
  return {month, days, contacts, leads, stores: [store(1, 100, 200)]}
}

test('KPI 按参考表相同有效工作日复算五项加权结果，缺少的日历行不自动视为休息日', () => {
  const input = sample()
  input.days[0].visits = 1
  input.days.slice(1).forEach(day => {day.attendance = 'off'})
  input.contacts.length = input.leads.length = 1
  input.stores = Array.from({length: 27}, (_, i) => store(i,
    i === 0 ? 8175000 : i < 21 ? 1000000 : 0,
    i === 1 ? 8050000 : i > 1 && i < 25 ? 1000000 : 0))
  // The sample contains just one dated attendance row. A real month must
  // account for the remaining dates before it can have a final grade.
  const incomplete = scoreKpi({...input, days: input.days.slice(0, 1)})
  assert.deepEqual([incomplete.workdays, incomplete.missingDays, incomplete.total], [31, 30, null])
  const result = scoreKpi(input)
  assert.deepEqual(result.metrics.map(row => row.weight), [24, 20, 16, 20, 20])
  assert.deepEqual(result.metrics.map(row => Number(row.points.toFixed(2))), [8, 20, 3.2, 2.5, 16.67])
  assert.deepEqual([result.total, result.grade], [50.37, 'C'])
  assert.deepEqual(result.periods.map(p => [p.stores, p.paid, p.unpaid, p.missing, p.total, p.average]), [
    [27, 21, 6, 0, 28175000, 28175000 / 21],
    [27, 24, 3, 0, 31050000, 31050000 / 24],
    [27, 25, 2, 0, 59225000, 2369000]
  ])
})

test('只扣休息日，每日最多3次，当天完整日报单独计分，缺报与尚未填报分开', () => {
  const input = sample('2026-02')
  const [a,b,c,d,e] = input.days
  Object.assign(a, {attendance: 'off', report: ''})
  Object.assign(b, {attendance: 'sick', visits: 0, report: 'missing', submittedOn: ''})
  Object.assign(c, {attendance: 'permission', visits: 0, report: 'incomplete'})
  Object.assign(d, {attendance: 'leave', visits: 0, submittedOn: e.date})
  e.visits = 10
  const s = scoreKpi(input)
  assert.deepEqual([s.workdays, s.present, s.onTime, s.visits, s.missingDays], [27, 24, 24, 72, 0])
  assert.equal(s.metrics[1].rate, 24 / 27)
  assert.ok(s.total > 0)
  b.report = ''
  c.review = 'pending'
  input.days.pop()
  input.days.push({...e})
  assert.equal(scoreKpi(input).missingDays, 4)
  assert.equal(scoreKpi(input).total, null)
  input.days = sample(input.month).days
  for (const day of input.days) day.attendance = 'off'
  assert.equal(scoreKpi(input).metrics[0].rate, null)
})

test('待审、退回日报不改工作日或出勤进度，已核实拜访仍计入', () => {
  const input = sample('2026-02')
  const [a,b,c,d] = input.days
  Object.assign(a, {review: 'pending', attendance: 'off', report: ''})
  Object.assign(b, {review: 'rejected', attendance: 'off', report: ''})
  c.review = 'pending'
  d.review = 'rejected'
  const pending = scoreKpi(input)
  assert.deepEqual([pending.workdays, pending.visits, pending.present, pending.onTime], [28, 84, 24, 24])
  assert.deepEqual([pending.metrics[1].rate, pending.missingDays, pending.total], [24 / 28, 4, null])
  for (const row of input.days) row.review = 'approved'
  const checked = scoreKpi(input)
  assert.deepEqual([checked.workdays, checked.visits, checked.present, checked.onTime], [26, 78, 26, 26])
  assert.deepEqual([checked.metrics[1].rate, checked.missingDays, checked.total], [1, 0, 100])
})

test('月内分周，普通2月4周，闰年2月5周，月末、重复及未完成联系', () => {
  const input = sample('2026-02')
  assert.deepEqual(scoreKpi(input).weeks, [true, true, true, true])
  const leap = sample('2028-02')
  const contact = leap.contacts[0]
  leap.contacts = [contact, {...contact,date: '2028-02-07'}, {...contact,date: '2028-02-08'},
    {...contact,date: '2028-02-15',status: 'scheduled'}, {...contact,date: '2028-02-22',channel: ' '},
    {...contact,date: '2028-03-01'}, {...contact,date: '2028-02-30'}]
  assert.deepEqual(scoreKpi(leap).weeks, [true, true, false, false, false])
  leap.contacts.push({...contact,date: '2028-02-29'})
  assert.equal(scoreKpi(leap).metrics[2].rate, 3 / 5)
})

test('潜客须在当月、完整、已批准，联系方式按印尼手机格式及邮箱去重且封顶', () => {
  assert.equal(normalizeContact(' +62 (812) 3456-7890 '), normalizeContact('081234567890'))
  assert.equal(normalizeContact('81234567890'), normalizeContact('6281234567890'))
  assert.equal(normalizeContact('0062 (0)812.3456.7890'), normalizeContact('０８１２３４５６７８９０'))
  assert.equal(normalizeContact('021-9876-5432'), normalizeContact('+62 21 9876 5432'))
  assert.equal(normalizeContact('+86 123456789'), normalizeContact('0086 123456789'))
  assert.notEqual(normalizeContact('+86 123456789'), normalizeContact('086123456789'))
  for (const empty of [' ', '000', '(+)', '++62', '1+23']) assert.equal(normalizeContact(empty), '')
  assert.equal(normalizeContact('  A@Example.Test '), 'a@example.test')
  const input = sample()
  const prospect = input.leads[0]
  input.leads = [prospect, {...prospect, contact: '+62 812-3456-780'},
    {...prospect, contact: 'A@example.test'}, {...prospect, contact: 'a@EXAMPLE.test'},
    {...prospect, contact: 'B@example.test', review: 'rejected'},
    {...prospect, contact: 'C@example.test', date: '2027-01-01'}]
  assert.equal(scoreKpi(input).leadCount, 2)
  input.leads.push({...prospect, contact: 'D@example.test', review: 'pending'})
  assert.equal(scoreKpi(input).missingLeads, 1)
  assert.equal(scoreKpi(input).grade, null)
  input.leads.push(...sample().leads)
  assert.equal(scoreKpi(input).metrics[3].rate, 1)
})

test('未核款、缺证、负值、重复或不完整档案不能产生总分，明确的0才算未付款', () => {
  const input = sample()
  const a = input.stores[0]
  for (const proof of ['SIM-P1-001', 'javascript:alert(1)', 'http://example.test', 'https://', 'https:///foo', 'https://a@b.com']) {
    assert.equal(validProof(proof), false)
  }
  for (const period of [{}, payment(null), payment(-5), payment(0.1), {...payment(0), proof: 'https://x.test'},
    {...payment(10), proof: ''}, {...payment(10), review: 'pending'}, {...payment(0), review: 'rejected'}]) {
    a.periods[0] = period
    const s = scoreKpi(input)
    assert.equal(s.total, null)
    assert.equal(s.metrics[4].rate, null)
    assert.equal(s.periods[0].missing, 1)
    assert.equal(s.periods[2].paid, 1)
  }
  a.periods = [payment(0), payment(0)]
  assert.equal(scoreKpi(input).periods[2].unpaid, 1)
  assert.equal(scoreKpi(input).periods[2].average, null)
  assert.equal(scoreKpi(input).total, 80)
  const b = store(2, 0, 0)
  for (const bad of [{...b,code:'id-1'}, {...b,name:'  sHOP   1 '}]) {
    assert.deepEqual(scoreKpi({...input,stores:[a,bad]}).invalidStores, [a.id,b.id])
  }
  for (const stores of [[], [{...b,contact: ''}], [{...b,name: ' '}], [{...b,code: ''}]]) {
    assert.equal(scoreKpi({...input,stores}).grade, null)
  }
})

test('付款权重调整按比例分配，最终两位小数评级，权重极值和非法月份', () => {
  const input = sample()
  assert.equal(scoreKpi(input).total, 100)
  input.stores = [store(1,0,0)]
  for (const [paymentWeight, total, grade] of [[0,100,'A'], [5,95,'A'], [5.01,94.99,'B'], [15,85,'B'],
    [15.005,85,'B'], [15.01,84.99,'C'], [100,0,'C']]) {
    const s = scoreKpi({...input,paymentWeight})
    assert.deepEqual([s.total, s.grade], [total, grade])
  }
  assert.deepEqual(scoreKpi({...input,paymentWeight:40}).metrics.map(row => row.weight), [18,15,12,15,40])
  for (const paymentWeight of [-1,101,NaN,'20',null]) assert.throws(() => scoreKpi({...input,paymentWeight}))
  assert.throws(() => scoreKpi({...input,month:'2026-13'}))
})
