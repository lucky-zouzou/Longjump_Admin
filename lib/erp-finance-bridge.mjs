import {financeRows as rows} from './finance-periods.mjs';
import {fail,text} from './cost-profit-model.mjs';
import {guardStatement} from './atomic.mjs';
export async function erpFinanceLinks(db,a,p,base){
 const ids=p.erpSourceIds;
 if(!ids?.length){if(p.priorSources?.length)fail('修订须保留原来源关系，或选择同一来源的新版本；取消请作废原单');return {before:[],after:[]};}
 if(base.kind!=='platform_settlement'||!base.data.shopId||!Array.isArray(ids)||ids.length>200||new Set(ids).size!==ids.length)fail('请选择同店铺的不重复结算及退款来源，最多200项');
 if(p.sourceConfirmed!==true)fail('请核对原账单状态及金额构成后确认来源');
 const evidence=text(p.sourceEvidence,'来源状态与构成核对依据',1000),before=[],after=[],refs=[];let net=0,refunds=0,settlements=0,returns=0;
 for(const id of ids){
  const f=await db.prepare('SELECT * FROM erp_latest_facts WHERE id=?').bind(id).first();
  if(!f||!['return','settlement'].includes(f.kind)||f.shop_id!==base.data.shopId||f.site!==base.site||f.channel!==base.channel)fail('来源已变化、不是最新版本或不属于同一店铺',409);
  const decision=await db.prepare('SELECT disposition FROM erp_source_decisions WHERE fact_id=? ORDER BY revision DESC LIMIT 1').bind(f.id).first();if(decision?.disposition==='not_financial')fail('该来源已核定无需入账，请先重新打开核对');
  const d=JSON.parse(f.payload_json);if(d.identityIssue||d.isDeleted||d.currency!==base.currency)fail('来源编号、店铺、币种或删除状态待核对');
  if(!f.business_date||f.business_date>base.business_date)fail('来源日期待核对或晚于入账日期');
  const used=await db.prepare(`SELECT 1 yes FROM erp_finance_links l JOIN erp_facts f ON f.id=l.fact_id JOIN finance_documents d ON d.id=l.document_id
   WHERE f.kind=? AND f.source_key=? AND d.status='active' AND d.business_key<>? AND d.revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key) LIMIT 1`).bind(f.kind,f.source_key,base.business_key).first();
  if(used)fail('同一来源已关联其他有效财务单据，不能重复入账',409);
  if(f.kind==='settlement'){const n=d.settlementAmount??d.escrowAmount;if(n==null||!Number.isFinite(Number(n)))fail('来源结算净额缺失');net+=Math.round(Number(n)*100);settlements++;}
  else{const n=d.orderRefundAmount;if(n==null||!Number.isFinite(Number(n))||Number(n)<0)fail('退款金额缺失，不能用申请金额代替已退款额');refunds+=Math.round(Number(n)*100);returns++;}
  refs.push({id:f.id,kind:f.kind,key:f.source_key,revision:f.revision,orderId:f.order_id});
  before.push(guardStatement(db,a,'erp.finance.link','EXISTS(SELECT 1 FROM erp_latest_facts WHERE id=?)',[f.id]));
  after.push(db.prepare('INSERT INTO erp_finance_links VALUES(?,?,?)').bind(f.id,base.id,base.created_at));
  after.push(...await resolveSourceCases(db,a,f,'财务已核对并关联新版本：'+evidence,base.created_at));
 }
 if(p.priorSources?.some(old=>!refs.some(r=>r.kind===old.kind&&r.key===old.key)))fail('修订不能移除已入账来源；需同来源新版本或作废原单');
 if(settlements&&net!==base.amount_minor)fail('所选来源结算净额合计与本单净额不一致');
 if(returns&&refunds!==base.data.refunds)fail('所选实际退款合计与本单退款金额不一致');
 base.data.erpSources=refs;base.data.sourceEvidence=evidence;
 return {before,after};
}
export async function erpFinanceQuality(db,from,to){
 const pending=await rows(db,`SELECT f.kind,COUNT(*) count FROM erp_latest_facts f WHERE f.kind IN ('return','settlement') AND (f.business_date BETWEEN ? AND ? OR f.business_date='')
 AND COALESCE((SELECT disposition FROM erp_source_decisions z WHERE z.fact_id=f.id ORDER BY revision DESC LIMIT 1),'reopen')<>'not_financial'
 AND NOT EXISTS(SELECT 1 FROM erp_finance_links l JOIN finance_documents d ON d.id=l.document_id WHERE l.fact_id=f.id AND d.status='active' AND d.revision=(SELECT MAX(x.revision) FROM finance_documents x WHERE x.kind=d.kind AND x.business_key=d.business_key)) GROUP BY f.kind`,[from,to]);
 return {pending,method:'来源待核对不自动计收入、退款或银行到账；同一来源仅关联一个有效结算单'};
}

export async function resolveSourceCases(db,a,f,evidence,at){
 const result=[];
 for(const key of ['source:'+f.kind+':'+f.source_key,'identity:'+f.kind+':'+f.source_key]){
  const c=await db.prepare("SELECT * FROM reconciliation_cases WHERE case_key=? AND state<>'resolved'").bind(key).first();if(!c)continue;
  result.push(db.prepare("UPDATE reconciliation_cases SET state='resolved',issue='',evidence=?,version=version+1,updated_at=? WHERE case_key=?").bind(evidence,at,key),db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),key,c.version+1,JSON.stringify({state:'resolved',factId:f.id,evidence,sourceRecheck:true}),a.id,at));
 }
 return result;
}
