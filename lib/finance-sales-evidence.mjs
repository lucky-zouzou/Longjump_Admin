import {salesMoneySql} from './sales-money-quality.mjs';
import {directoryContext,directoryAt} from './business-directory.mjs';
import {financeRows as rows} from './finance-periods.mjs';
import {localDay} from './promotion-model.mjs';

// Frozen alongside the existing finance month. These are source references,
// never a second sales/cash ledger and never a write to operational records.
export async function financeSalesEvidence(db,from,to,readCosts){
 const money=salesMoneySql('r');
 const [online,zero,scopes,coverage,baseline,creators]=await Promise.all([
  rows(db,`SELECT r.import_id id,r.business_date date,r.site,r.channel,
   COALESCE(NULLIF(i.source_batch_ref,''),NULLIF(i.file_name,''),r.import_id) reference,
   COALESCE(r.currency,'UNKNOWN') currency,SUM(r.qty) qty,
   SUM(ROUND((${money.amount})*100)) amountMinor,
   SUM(CASE WHEN ${money.suspect} THEN 1 ELSE 0 END) currencyIssueCount,MAX(CASE WHEN ${money.suspect} THEN ${money.expected} END) expectedCurrency,
   SUM(CASE WHEN (${money.amount}) IS NULL THEN 1 ELSE 0 END) missingAmountCount,COUNT(*) records
   FROM sales_records r LEFT JOIN sales_imports i ON i.id=r.import_id
   WHERE r.reversed_at IS NULL AND (i.id IS NULL OR i.reversed_at IS NULL)
   AND r.channel IN ('TikTok','Shopee') AND r.business_date BETWEEN ? AND ?
   GROUP BY r.import_id,r.business_date,r.site,r.channel,r.currency ORDER BY r.business_date DESC,r.import_id`,[from,to]),
  rows(db,`SELECT id,business_date date,site,channel,COALESCE(NULLIF(source_batch_ref,''),id) reference
   FROM sales_imports i WHERE reversed_at IS NULL AND report_kind='zero' AND business_date BETWEEN ? AND ?
   AND channel IN ('TikTok','Shopee') AND NOT EXISTS(SELECT 1 FROM sales_records r WHERE r.import_id=i.id AND r.reversed_at IS NULL)`,[from,to]),
  rows(db,`SELECT site,channel,MIN(start) start FROM (
   SELECT site,channel,substr(created_at,1,10) start FROM users WHERE active=1 AND role='运营' AND channel IN ('TikTok','Shopee')
   UNION ALL SELECT site,channel,MIN(business_date) FROM sales_imports WHERE reversed_at IS NULL AND channel IN ('TikTok','Shopee') GROUP BY site,channel
   ) WHERE site IN ('印尼','马来西亚','泰国','越南','菲律宾') GROUP BY site,channel`),
  rows(db,`SELECT DISTINCT site,channel,business_date date FROM sales_imports WHERE reversed_at IS NULL AND report_kind IN ('complete','zero') AND business_date BETWEEN ? AND ?`,[from,to]),
  db.prepare("SELECT CASE WHEN action='inventoryBaselineApply' THEN json_extract(detail_json,'$.startDate') END start FROM audit_logs WHERE action IN ('inventoryBaselineApply','inventoryBaselineUndo') ORDER BY rowid DESC LIMIT 1").first(),
  rows(db,`SELECT r.id roundId,r.round_no roundNo,r.version,r.status,p.id creatorId,p.name,s.site,s.platform channel,s.shop,
   f.id financeId,f.revision,f.basis_version,f.business_date date,f.source_ref reference,f.data_json
   FROM creator_rounds r JOIN creator_profiles p ON p.id=r.creator_id JOIN creator_scopes s ON s.id=p.scope_id
   LEFT JOIN creator_finance f ON f.round_id=r.id AND f.revision=(SELECT MAX(x.revision) FROM creator_finance x WHERE x.round_id=r.id)
   WHERE r.approved_at IS NOT NULL AND substr(r.approved_at,1,10)<=?`,[to]),
 ]);
 const directory=await directoryContext(db,to,from);
 if(directory.settings?.import_enabled||directory.versions.length)for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000){const day=new Date(t).toISOString().slice(0,10);for(const s of directoryAt(directory,day).scopes)if(!scopes.some(x=>x.site===s.site&&x.channel===s.channel))scopes.push({...s,start:day});}
 const complete=new Set(coverage.map(r=>JSON.stringify([r.site,r.channel,r.date]))),missingDates=[];
 for(const scope of scopes)for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000){const date=new Date(t).toISOString().slice(0,10);if(directoryAt(directory,date).scopes.some(s=>s.site===scope.site&&s.channel===scope.channel)&&date>=scope.start&&(!baseline?.start||date>=baseline.start)&&date<localDay(new Date(),scope.site)&&!complete.has(JSON.stringify([scope.site,scope.channel,date])))missingDates.push({site:scope.site,channel:scope.channel,date});}
 const costs=await readCosts?.({from,to,directory,zero});
 return {version:1,costs,online:[...online,...zero.map(r=>({...r,currency:'CNY',qty:0,amountMinor:0,missingAmountCount:0,records:0,zeroReport:true}))],missingDates,
  creators:creators.map(({data_json,...r})=>{const d=JSON.parse(data_json||'{}'),inCutoff=r.date&&r.date<=to,verified=!!(inCutoff&&r.basis_version===r.version&&r.status!=='cancelled');return {...r,financeId:inCutoff?r.financeId:null,reference:inCutoff?r.reference:null,date:inCutoff?r.date:null,verified,
   currency:inCutoff?d.currency:null,amountMinor:inCutoff?d.netRevenueMinor??null:null,verifiedOrders:inCutoff?d.verifiedOrders??null:null,ordersFrom:inCutoff?d.ordersFrom:null,ordersAsOf:inCutoff?d.ordersAsOf:null,
   reason:!inCutoff?'尚无截止日前核算':r.basis_version!==r.version?'合作资料已更新，需重新核算':r.status==='cancelled'?'合作已终止，核算待复核':'财务已核算'};})};
}
