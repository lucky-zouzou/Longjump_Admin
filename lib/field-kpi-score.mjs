// All dates are Jakarta business dates supplied by the caller. Scoring is
// deterministic and does not depend on the viewer's clock or locale.
const text = value => String(value ?? '').trim()
const key = value => text(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')

export function normalizeContact(value) {
  const contact = key(value)
  if (!/^[+\d\s().-]*$/.test(contact)) return contact
  const number = contact.replace(/[\s().-]/g, '')
  if (!/^\+?\d+$/.test(number) || !/[1-9]/.test(number)) return ''
  // Normalize local mobile/landline formats but retain explicit foreign country
  // codes. In particular, +86 is not a local mobile number starting with 8.
  if (/^(?:\+|00)?62/.test(number)) return number.replace(/^(?:\+|00)?620?/, '62')
  if (/^(?:\+|00)/.test(number)) return number.replace(/^00/, '+')
  return number.replace(/^0|^(?=8)/, '62')
}

export function validProof(value) {
  const link = text(value)
  if (!/^https:\/\/[^/\s]/i.test(link) || /[\s\\]/.test(link)) return false
  try {
    const url = new URL(link)
    return !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

function paymentValue(period) {
  if (period?.review !== 'approved') return null
  const {amount, proof} = period
  if (!Number.isSafeInteger(amount) || amount < 0) return null
  if (amount === 0) return text(proof) ? null : 0
  return validProof(proof) ? amount : null
}

function summarize(values) {
  const stores = values.length
  const paid = values.filter(value => value > 0).length
  const unpaid = values.filter(value => value === 0).length
  const missing = stores - paid - unpaid
  const total = values.reduce((sum, value) => sum + (value ?? 0), 0)
  return {stores, paid, unpaid, missing, total,
    average: paid ? total / paid : null, rate: stores && !missing ? paid / stores : null}
}

function payments(stores) {
  // A duplicate makes both rows ambiguous, including the first one.
  const counts = ['id', 'code', 'name'].map(field => {
    const map = new Map()
    for (const store of stores) {
      const value = key(store[field])
      map.set(value, (map.get(value) || 0) + 1)
    }
    return store => key(store[field]) && map.get(key(store[field])) === 1
  })
  const invalidStores = []
  const halves = [[], [], []]
  for (const store of stores) {
    if (!text(store.contact) || !counts.every(unique => unique(store))) {
      invalidStores.push(store.id)
      halves.forEach(list => list.push(null))
      continue
    }
    const first = paymentValue(store.periods?.[0])
    const second = paymentValue(store.periods?.[1])
    halves[0].push(first)
    halves[1].push(second)
    // A confirmed payment already establishes this store paid at least once.
    // An unpaid month, by contrast, needs two explicit zeroes.
    const paid = first > 0 || second > 0
    halves[2].push(paid ? (first ?? 0) + (second ?? 0) : first === 0 && second === 0 ? 0 : null)
  }
  return {periods: halves.map(summarize), invalidStores}
}

const attendanceTypes = new Set(['present', 'permission', 'sick', 'absent', 'leave'])
const reportTypes = new Set(['complete', 'incomplete', 'missing'])

export function scoreKpi({month, days = [], contacts = [], leads = [], stores = [], paymentWeight = 20}) {
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('Invalid KPI month')
  if (!Number.isFinite(paymentWeight) || paymentWeight < 0 || paymentWeight > 100) {
    throw new RangeError('Invalid KPI payment weight')
  }
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()
  const calendar = new Set(Array.from({length: last}, (_, i) => month + '-' + String(i + 1).padStart(2, '0')))
  const byDate = new Map()
  for (const day of days) byDate.set(day.date, byDate.has(day.date) ? null : day)

  let workdays = 0, visits = 0, present = 0, onTime = 0, missingDays = 0
  for (const date of calendar) {
    const day = byDate.get(date) || {}
    const verified = day.review === 'approved'
    const off = verified && day.attendance === 'off'
    const complete = day.report === 'complete'
    const filled = attendanceTypes.has(day.attendance) && reportTypes.has(day.report) && (!complete || day.submittedOn)
    if (!verified || (!off && !filled)) missingDays++
    if (off) continue
    workdays++
    if (Number.isInteger(day.visits) && day.visits > 0) visits += Math.min(3, day.visits)
    if (!verified) continue
    if (day.attendance === 'present') present++
    if (complete && day.submittedOn === date) onTime++
  }

  const weeks = Array(Math.ceil(last / 7)).fill(false)
  for (const row of contacts) {
    if (calendar.has(row.date) && row.status === 'done' && text(row.name) && text(row.channel)) {
      weeks[Math.floor((Number(row.date.slice(-2)) - 1) / 7)] = true
    }
  }
  const approved = new Set()
  let missingLeads = 0
  for (const row of leads) {
    if (!calendar.has(row.date) || row.review === 'rejected') continue
    const contact = normalizeContact(row.contact)
    if (row.review === 'approved' && contact && text(row.name) && text(row.need)) approved.add(contact)
    else missingLeads++
  }
  const leadCount = approved.size
  const {periods, invalidStores} = payments(stores)
  const [first, second] = periods
  const remaining = 100 - paymentWeight
  const metrics = [
    ['visits', remaining * 30 / 100, workdays ? visits / (3 * workdays) : null],
    ['reports', remaining * 25 / 100, workdays ? (present + onTime) / (2 * workdays) : null],
    ['contacts', remaining * 20 / 100, weeks.filter(Boolean).length / weeks.length],
    ['leads', remaining * 25 / 100, Math.min(leadCount / 8, 1)],
    ['payments', paymentWeight, first.rate === null || second.rate === null ? null : (first.rate + second.rate) / 2]
  ].map(([key, weight, rate]) => ({key, weight, rate, points: rate === null ? null : weight * rate}))

  const ready = !missingDays && !missingLeads && metrics.every(metric => metric.points !== null)
  // Keep full precision across all five components and round once before grading.
  const sum = metrics.reduce((value, metric) => value + (metric.points ?? 0), 0)
  const total = ready ? Math.round((sum + Number.EPSILON * 100) * 100) / 100 : null
  const grade = total === null ? null : total >= 95 ? 'A' : total >= 85 ? 'B' : 'C'
  return {metrics, total, grade, workdays, visits, present, onTime, weeks, leadCount,
    missingDays, missingLeads, periods, invalidStores}
}
