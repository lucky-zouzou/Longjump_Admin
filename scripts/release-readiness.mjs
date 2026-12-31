// Read-only production evidence. Never emit credentials or business amounts.
import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {readEmployeeModelConfig} from '../server/employee-model-config.mjs';
import {employeeConnection} from '../lib/employee-model.mjs';
import {materialConfig} from '../lib/material-storage.mjs';
import {readOperatingFinance} from '../lib/operating-finance.mjs';
import {treasuryClosureChecks} from '../lib/treasury.mjs';
import {readWebsiteLeads} from '../lib/website-leads.mjs';
import {withReadSnapshot} from './sqlite-read-snapshot.mjs';
import {releaseGaps} from './release-gaps.mjs';
import {currentPriceSql,currentWholesaleFx,jakartaDay} from '../lib/wholesale-fx.mjs';
const sql=new DatabaseSync(resolve(process.env.LOONGJUMP_DATA_DIR||'./data','business.sqlite'),{readOnly:true});
class Statement{constructor(query,args=[]){this.query=query;this.args=args;}bind(...args){return new Statement(this.query,args);}async first(){return sql.prepare(this.query).get(...this.args)||null;}async all(){return {success:true,results:sql.prepare(this.query).all(...this.args)};}}
const db={prepare:query=>new Statement(query)};
try{
 // Sample again after the monitor's first retry. Never sleep inside the
 // snapshot, which would prevent us from seeing a newly committed quote.
 if(process.env.LOONGJUMP_RELEASE&&sql.prepare('SELECT 1'+currentPriceSql+
  " WHERE p.status='published' AND p.valid_until>=? LIMIT 1").get(jakartaDay())){
  for(let i=0;i<16&&!await currentWholesaleFx(db);i++)await wait(5000);
 }
 const result=await withReadSnapshot(sql,async()=>{
 const started=Date.now(),actor=sql.prepare("SELECT id,name,role FROM users WHERE active=1 AND role='管理员' ORDER BY id LIMIT 1").get();
 if(!actor)throw Error('Missing active administrator for read-only release verification');
 const requiredMigrations=['0100_historical_execution.sql','0101_warehouse_ledger.sql','0102_platform_appeals.sql','0103_closure_center.sql','0104_warehouse_return_finance.sql','0105_qianyi_physical_mirror.sql','0106_finance_closure.sql','0107_sales_closure.sql','0108_transport_writeoff_requests.sql','0109_domestic_returns.sql'];
 requiredMigrations.push('0110_wholesale_catalog_scope.sql','0111_warehouse_ownership_rules.sql','0112_sales_amount_trace.sql','0113_qianyi_outbound_refs.sql','0114_wholesale_offsite.sql','0115_wholesale_return_proofs.sql','0116_campaign_stock_authority.sql');
 requiredMigrations.push('0117_wholesale_daily_fx.sql');
 requiredMigrations.push('0118_finance_feeds.sql','0119_whatsapp.sql','0120_biteship.sql','0121_xendit.sql','0122_document_sources.sql','0123_offline_transport.sql','0124_transport_inbound.sql','0126_domestic_remainder.sql','0128_wholesale_identity.sql','0129_wholesale_refund_reversal.sql','0130_field_kpi.sql','0131_qianyi_profit.sql');
 for(const name of requiredMigrations){
  if(!sql.prepare('SELECT 1 FROM local_migrations WHERE name=?').get(name))throw Error('Missing release migration '+name);
 }
 sql.prepare('SELECT sales_user_id,month,kind,review,version FROM field_kpi_entries LIMIT 1').get();
 // Exercise the list query and resolve the new tables and views without logging any customer data.
 sql.prepare('SELECT source_key,receipt_id,leg_item_id FROM transport_inbound_links LIMIT 1').get();
 sql.prepare('SELECT leg_id,message FROM transport_inbound_issues LIMIT 1').get();
 sql.prepare('SELECT leg_id,document_no FROM transport_inbound_refs LIMIT 1').get();
 const leads=await readWebsiteLeads(db,actor,{source:'website',listOnly:'1'});
 if(!Array.isArray(leads.records)||!Number.isSafeInteger(leads.dueCount)||!Number.isSafeInteger(leads.poolCount))throw Error('Website lead queues unavailable');
 sql.prepare('SELECT alias_key,warehouse_id FROM qianyi_warehouse_aliases LIMIT 1').get();
 sql.prepare('SELECT shipment_key,bill_number,log_date FROM qianyi_outbound_refs LIMIT 1').get();
 sql.prepare('SELECT available FROM wholesale_offsite_balance LIMIT 1').get();
 sql.prepare('SELECT proof_key,proof_line FROM wholesale_returns INDEXED BY uq_wh_return_proof WHERE proof_key IS NOT NULL LIMIT 1').get();
 // Resolve the integration views and tables without retrieving business rows or contacting providers.
 sql.prepare('SELECT order_id,status,reviewer_id,effective_date FROM domestic_remainder_requests LIMIT 0').get();
 sql.prepare('SELECT request_id,item_id,qty FROM domestic_remainder_lines LIMIT 0').get();
 sql.prepare('SELECT work_qty,hold_qty,closed_qty FROM domestic_adjusted_items LIMIT 0').get();
 sql.prepare('SELECT return_id,original_proof_ref,proof_key,proof_line FROM wholesale_offsite_receipts LIMIT 0').get();
 sql.prepare('SELECT reference_key,customer_id,amount,parts_json FROM wholesale_refund_claims LIMIT 0').get();
 sql.prepare('SELECT receipt_id,reverses_id FROM wholesale_bank_events LIMIT 0').get();
 const integrationSources=['qprofit_records','qprofit_uploads','qprofit_stage','qprofit_events','qprofit_return_signals','finance_feed_entries','finance_feed_decisions','finance_feed_runs','finance_active_ads_bindings',
  'whatsapp_events','biteship_bookings','biteship_events','biteship_deliveries','biteship_latest','biteship_progress',
  'xendit_links','xendit_inbox','xendit_events','xendit_order_holds','document_sync_events','offline_transport_requests','offline_stock_dispatches'];
 for(const source of integrationSources)sql.prepare('SELECT 1 FROM '+source+' LIMIT 0').get();
 const treasuryChecks=await treasuryClosureChecks(db);
 const closureRelease={migrations:requiredMigrations.length,treasuryChecksReadable:true,treasuryPending:treasuryChecks.length,physicalMirror:sql.prepare('SELECT state,COUNT(*) rows FROM qianyi_physical_stock GROUP BY state').all(),outboundMatches:sql.prepare('SELECT state,COUNT(*) rows FROM qianyi_outbound_matches GROUP BY state').all()};
 closureRelease.readable={websiteLeadQueues:true,outboundReferences:true,offsiteBalance:true,integrationSources:integrationSources.length};
 // Existing IDR prices stay fixed until finance supplies each CNY base.
 // The provider may still be publishing this hour's data during deployment.
 const now=Date.now(),fx=await currentWholesaleFx(db,now);
 const counts=sql.prepare(`SELECT COUNT(*) AS published,COUNT(f.price_id) AS automatic,
  COUNT(CASE WHEN p.standard_price%100<>0 OR p.minimum_price%100<>0 THEN 1 END) AS unrounded`+currentPriceSql+
  " LEFT JOIN wholesale_price_fx f ON f.price_id=p.id WHERE p.status='published' AND p.valid_until>=?").get(jakartaDay(now));
 closureRelease.wholesaleFx={...counts,provider:fx?.provider??null,effectiveAt:fx?.effectiveAt??null,
  fetchedAt:fx?.fetchedAt??null,nextUpdateAt:fx?.nextUpdateAt??null};
 const yesterday=new Date(Date.now()+8*3600000-86400000).toISOString().slice(0,10),report=await readOperatingFinance(db,actor,{month:yesterday.slice(0,7),to:yesterday});
 closureRelease.gaps=releaseGaps(report,treasuryChecks);
 let storage=false;try{materialConfig(process.env);storage=true;}catch{/* Unconfigured private storage remains unavailable. */}
 return {release:process.env.LOONGJUMP_RELEASE||'local',checkedAt:new Date().toISOString(),closureRelease,operatingFinance:{shops:report.rows.length,estimatedComplete:report.summary.estimate.complete,actualComplete:report.summary.actual.complete,readMs:Date.now()-started},employeeAssistant:employeeConnection(readEmployeeModelConfig()),materials:{enabled:process.env.MATERIALS_ENABLED==='1',configured:storage},feishuRemindersEnabled:!!sql.prepare("SELECT enabled FROM feishu_reminder_settings WHERE id='global'").get()?.enabled,agentsEnabled:!!sql.prepare("SELECT enabled FROM agent_pilot_settings WHERE id='indonesia-tiktok'").get()?.enabled,qianyi:sql.prepare('SELECT sync_enabled,import_enabled FROM qianyi_settings WHERE id=1').get()};
 });
 console.log(JSON.stringify(result));
}finally{sql.close();}
