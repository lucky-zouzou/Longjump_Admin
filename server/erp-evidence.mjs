import {approvedOwner} from '../lib/sales-ownership.mjs';
import {qianyiDate} from '../lib/qianyi-model.mjs';
import {createHash,randomUUID} from 'node:crypto';
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
export const evidenceHash=v=>createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
export function storeErpFact(db,{kind,key,shop,day='',order='',line='',payload,runId,at}){
 const fingerprint=evidenceHash(payload),old=db.prepare('SELECT * FROM erp_facts WHERE kind=? AND source_key=? ORDER BY revision DESC LIMIT 1').get(kind,key);
 if(old?.fingerprint===fingerprint)return old.id;
 const id=randomUUID();db.prepare('INSERT INTO erp_facts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,kind,key,(old?.revision||0)+1,fingerprint,shop?.id||null,shop?.site||'',shop?.channel||'',day,order,line,JSON.stringify(payload),runId,at);
 if(old&&db.prepare('SELECT 1 FROM erp_finance_links WHERE fact_id=?').get(old.id))refreshCase(db,{key:'source:'+kind+':'+key,kind:'source_revision',scope:{shopId:shop?.id,site:shop?.site,channel:shop?.channel,factId:id},sourceVersion:fingerprint,issue:'已关联财务的来源发生变化，请对原单复核；未自动改账',at});
 return id;
}
export function refreshCase(db,{key,kind,scope,sourceVersion,issue,at}){
 const old=db.prepare('SELECT * FROM reconciliation_cases WHERE case_key=?').get(key);
 if(!old){if(!issue)return;db.prepare('INSERT INTO reconciliation_cases VALUES(?,?,?,?,?,?,NULL,NULL,?,1,?,?)').run(key,kind,JSON.stringify(scope),sourceVersion,issue,issue?'open':'resolved','',at,at);return;}
 // Only a successful source recheck may close a case. Reopening retains its owner.
 if(old.source_version===sourceVersion&&old.issue===issue&&old.state!=='recheck')return;
 // A checked but unresolved discrepancy returns to its handler. A repeat
 // sync of that same result must not create another event.
 const state=!issue?'resolved':old.state==='recheck'?'working':old.source_version!==sourceVersion||old.state==='resolved'?'open':old.state;
 const version=old.version+1;
 db.prepare('UPDATE reconciliation_cases SET scope_json=?,source_version=?,issue=?,state=?,version=?,updated_at=? WHERE case_key=?').run(JSON.stringify(scope),sourceVersion,issue,state,version,at,key);
 db.prepare('INSERT INTO reconciliation_events VALUES(?,?,?,?,NULL,?)').run(randomUUID(),key,version,JSON.stringify({sourceRecheck:true,previousState:old.state,state,sourceVersion,issue}),at);
}
export function persistDayEvidence(db,g,runId,at){
 const directory=db.prepare('SELECT payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1').get(g.date);
 // Backfills must not stamp the current operator onto older dispatches.
 // Missing attribution stays unresolved until a dated roster supports it.
 const owners=directory?new Map(JSON.parse(directory.payload_json).map(s=>[s.id,approvedOwner(g,s)])):
  new Map(db.prepare('SELECT shop_id,user_id FROM operator_shop_assignments WHERE substr(updated_at,1,10)<=?').all(g.date).map(a=>[a.shop_id,a.user_id]));
 for(const row of g.lines||[]){
  const owner=owners.get(row.shopId)||null;
  const key=JSON.stringify([row.shopId,row.orderNumber,row.lineId]);
  const previous=db.prepare("SELECT payload_json FROM erp_facts WHERE kind='sale' AND source_key=? ORDER BY revision LIMIT 1").get(key);
  // First observed attribution stays fixed until an explicit historical correction.
  const attribution=previous?JSON.parse(previous.payload_json).ownerId:owner;
  row.factId=storeErpFact(db,{kind:'sale',key,shop:{id:row.shopId,site:g.site,channel:g.channel},day:g.date,order:row.orderNumber,line:row.lineId,payload:{...row,ownerId:attribution??null},runId,at});
 }
}
export function persistFinancialEvidence(db,kind,rows,shops,runId,at){
 // Group repeated provider IDs first: page order must not create successive conflicting revisions.
 const groups=new Map();
 for(const r of rows){
  const matches=shops.filter(s=>r.shopId?String(r.shopId)===s.id:r.shop===s.name||r.shopName===s.name),shop=matches.length===1?matches[0]:null;
  const external=kind==='return'?(r.returnNumber||r.returnSn):(r.transactionId||r.publicId||r.id||r.adjustmentId||r.refundsn||r.returnsn);
  const key=JSON.stringify([shop?.id||'unmatched',external||['unidentified',evidenceHash(r)]]);
  const g=groups.get(key)||{shop,external,records:new Map()};g.records.set(evidenceHash(r),r);groups.set(key,g);
 }
 for(const [key,{shop,external,records}] of groups){
  const variants=[...records].sort(([a],[b])=>a.localeCompare(b)).map(([,r])=>r),r=variants[0];
  const order=String(r.orderNumber||r.orderId||r.ordersn||r.onlineOrderNumber||r.relatedOrderId||'');
  const timestamp=r.payoutTime||r.settlementTime||r.finishTime||r.updateTime||r.createTime;
  const day=typeof timestamp==='number'?qianyiDate(timestamp,shop?.site):/^\d{4}-\d\d-\d\d/.test(String(timestamp))?String(timestamp).slice(0,10):'';
  const problem=!shop?'店铺无法唯一匹配':!external?'缺少稳定交易编号，需核对原始账单':variants.length>1?'同交易编号存在冲突明细，需核对原始账单':'';
  const payload={...r,...(variants.length>1?{conflictingRecords:variants}:{}),identityIssue:problem};
  const id=storeErpFact(db,{kind,key,shop,day,order,payload,runId,at});
  refreshCase(db,{key:'identity:'+kind+':'+key,kind:'source_identity',scope:{shopId:shop?.id,site:shop?.site,channel:shop?.channel,factId:id},sourceVersion:evidenceHash(payload),issue:problem,at});
 }
}
