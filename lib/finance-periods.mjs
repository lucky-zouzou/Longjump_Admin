import {fail,date} from './cost-profit-model.mjs';
export const financeRows=async(db,sql,args=[])=>(await db.prepare(sql).bind(...args).all()).results||[];
export async function financeClock(db){
 const names=['finance_clock','cost_clock','business_action_source_clock','wholesale_finance_clock','product_cost_clock'];
 return (await Promise.all(names.map(n=>db.prepare(`SELECT version FROM ${n} WHERE id='global'`).first()))).map(r=>r?.version||0).join(':');
}
export function financeGuardSql(version){const names=['finance_clock','cost_clock','business_action_source_clock','wholesale_finance_clock','product_cost_clock'];return {sql:names.map(n=>`COALESCE((SELECT version FROM ${n} WHERE id='global'),0)=?`).join(' AND '),args:version.split(':').map(Number)};}
export async function closedFinanceMonths(db){return financeRows(db,"SELECT p.* FROM finance_period_events p WHERE revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND status='closed' ORDER BY month");}
export async function latestClosedFinanceMonth(db){
 // Date guards should not load entire historical snapshot payloads.
 const row=await db.prepare(`SELECT p.month FROM finance_period_events p
  WHERE p.status='closed' AND p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month)
  ORDER BY p.month DESC LIMIT 1`).first();
 return row?.month||null;
}
export async function assertFinanceOpen(db,businessDate){
 const d=date(businessDate),last=await latestClosedFinanceMonth(db);
 if(last&&d.slice(0,7)<=last)fail(last+' 已关账，已锁定该月及以前的业务。请管理员从 '+last+' 开始按月倒序反关账后再修订',409);
}
export async function financialRates(db,month){const rs=await financeRows(db,'SELECT r.* FROM finance_rates r WHERE month=? AND revision=(SELECT MAX(x.revision) FROM finance_rates x WHERE x.month=r.month AND x.currency=r.currency)',[month]);return {CNY:{currency:'CNY',rate:1,id:'CNY-1',revision:1,month},...Object.fromEntries(rs.map(r=>[r.currency,r]))};}

// A close locks all dates through that month. Require an earlier accounting
// period to be settled first, without manufacturing tasks for empty months.
const postingDates=[
 'finance_documents','finance_claim_sources','finance_claim_allocations','finance_claim_reversals',
 'business_action_finance_days','marketing_sample_shipments','marketing_sample_costs','creator_finance',
 'wholesale_shipments','wholesale_returns','wholesale_consignment_sales','wholesale_finance_entries',
 'wholesale_bank_receipts','wholesale_bank_events','domestic_shipments','domestic_finance_entries',
 'domestic_consignment_sales','domestic_bank_receipts','domestic_bank_events','domestic_return_credits',
 'treasury_transactions','warehouse_return_receipts','warehouse_return_finance'
];
const priorMonthsSql=[
 ...postingDates.map(table=>'SELECT MIN(business_date) AS d FROM '+table+' CROSS JOIN bounds WHERE business_date>=lo AND business_date<hi'),
 "SELECT MIN(business_date) FROM sales_imports CROSS JOIN bounds WHERE business_date>=lo AND business_date<hi AND reversed_at IS NULL",
 "SELECT MIN(business_date) FROM sales_ad_spend CROSS JOIN bounds WHERE business_date>=lo AND business_date<hi AND deleted_at IS NULL",
 "SELECT MIN(business_date) FROM cost_records CROSS JOIN bounds WHERE business_date>=lo AND business_date<hi AND kind IN ('ticket','order','advertising')",
 'SELECT MIN(from_date) FROM store_cost_statements CROSS JOIN bounds WHERE from_date>=lo AND from_date<hi',
 "SELECT MIN(effective_date) FROM domestic_remainder_requests CROSS JOIN bounds WHERE status='approved' AND effective_date>=lo AND effective_date<hi",
 'SELECT MIN(through_date) FROM operating_finance_versions CROSS JOIN bounds WHERE through_date>=lo AND through_date<hi',
 // Include each preclose or reopen since the most recent formal close.
 "SELECT MIN(month||'-01') FROM finance_period_events CROSS JOIN bounds WHERE month||'-01'>=lo AND month||'-01'<hi"
].join(' UNION ALL ');

export async function financePeriodSequence(db,month,latestClosed){
 if(latestClosed>=month)return {lockedBy:latestClosed,priorMonth:null};
 const row=await db.prepare(`WITH bounds AS (
  SELECT COALESCE(date(?||'-01','+1 month'),'0001-01-01') lo,?||'-01' hi
 ) SELECT substr(MIN(d),1,7) priorMonth FROM (${priorMonthsSql})`).bind(latestClosed||null,month).first();
 return {lockedBy:null,priorMonth:row.priorMonth};
}
