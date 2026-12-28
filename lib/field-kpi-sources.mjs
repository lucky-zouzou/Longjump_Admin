import {orderFinancials} from './wholesale-finance.mjs'

const leaveTypes = new Map([['sick', 'sick'], ['personal', 'permission'], ['annual', 'leave']])

// Read-only evidence for one authorized salesperson. Business dates already use WIB.
// Only project the fields shown on the KPI form, never visit notes, GPS or payment details.
export async function kpiSources(db, salesUserId, month) {
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('Invalid KPI month')
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()
  const start = month + '-01', end = month + '-' + last
  const [field, accounts] = await db.batch([
    db.prepare(`SELECT r.kind, r.business_date, r.end_date, r.status,
        COALESCE(NULLIF(json_extract(r.data_json, '$.identity'), ''), r.customer_id) AS identity,
        COALESCE(NULLIF(json_extract(r.data_json, '$.customer.name'), ''), c.name, '') AS name,
        json_extract(r.data_json, '$.leaveType') AS leave_type
      FROM field_records r
      LEFT JOIN wholesale_customers c ON c.id = r.customer_id AND c.sales_user_id = r.sales_user_id
      WHERE r.sales_user_id = ? AND r.business_date <= ? AND (
        (r.kind = 'visit' AND r.status IN ('valid', 'review') AND r.business_date >= ?) OR
        (r.kind = 'leave' AND r.status = 'approved' AND r.end_date >= ?))
      ORDER BY r.business_date, r.created_at, r.id`).bind(salesUserId, end, start, start),
    // A bank receipt is counted only when allocated to an order, on the allocation date.
    // Joining the bank ledger too would count the same cash twice. A customer handoff
    // must not credit the incoming salesperson with orders placed under the former one.
    db.prepare(`SELECT c.id, c.code, c.name, c.contact,
        CASE WHEN e.business_date <= ? THEN 0 ELSE 1 END AS period, e.kind, SUM(e.amount) AS amount
      FROM wholesale_customers c
      LEFT JOIN wholesale_orders o ON o.customer_id = c.id AND o.sales_user_id = c.sales_user_id
        AND COALESCE(o.service_user_id, o.sales_user_id) = c.sales_user_id
      LEFT JOIN wholesale_finance_entries e ON e.order_id = o.id
        AND e.business_date BETWEEN ? AND ?
        AND e.kind IN ('receipt','receipt_void','receipt_unallocate','refund','refund_void')
      WHERE c.active = 1 AND c.sales_user_id = ? AND date(c.created_at,'+7 hours') <= ?
      GROUP BY c.id, period, e.kind ORDER BY c.name, c.code`)
      .bind(month + '-15', start, month + '-' + Math.min(30, last), salesUserId, end)
  ])

  const days = Array.from({length: last}, (_, i) => {
    const date = month + '-' + String(i + 1).padStart(2, '0')
    const visits = new Map()
    let pending = 0, leave = ''
    for (const record of field.results) {
      if (record.kind === 'leave') {
        if (record.business_date <= date && date <= record.end_date) leave = leaveTypes.get(record.leave_type) || ''
      } else if (record.business_date === date) {
        if (record.status === 'review') pending++
        else if (record.identity && !visits.has(record.identity)) visits.set(record.identity, record.name)
      }
    }
    return {date, visits: visits.size, pending, leave, customers: [...visits.values()].filter(Boolean)}
  })

  const stores = new Map()
  for (const {id, code, name, contact, period, kind, amount} of accounts.results) {
    if (!stores.has(id)) stores.set(id, {id, code, name, contact, entries: [[], []]})
    if (kind) stores.get(id).entries[period].push({kind, amount})
  }
  const customers = [...stores.values()].map(({entries, ...store}) => ({
    ...store,
    receipts: entries.map(rows => rows.length ? orderFinancials({entries: rows}).netReceipts : null)
  }))
  return {days, customers}
}
