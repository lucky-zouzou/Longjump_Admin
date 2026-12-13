import {randomUUID} from 'node:crypto';
import {evidenceHash,persistDayEvidence,refreshCase} from './erp-evidence.mjs';
import {qianyiError} from './qianyi-client.mjs';
import {qianyiDate} from '../lib/qianyi-model.mjs';
import {qianyiSkuMatcher,resolveQianyiRows} from '../lib/qianyi-matching.mjs';

const check=(ok,message,status=409)=>{if(!ok)throw qianyiError(status,message);};
export function salesDifferences(oldLines,newLines){
 const totals=new Map();
 for(const [side,lines] of [['before',oldLines],['after',newLines]])for(const {shopId,sku,currency,qty,amount} of lines){
  const k=JSON.stringify([shopId,sku,currency]);
  if(!totals.has(k))totals.set(k,{shopId,sku,currency,before:{qty:0,amount:0},after:{qty:0,amount:0}});
  const r=totals.get(k)[side];r.qty+=qty;r.amount=r.amount==null||amount==null?null:Math.round((r.amount+amount)*10000)/10000;
 }
 return [...totals.values()].filter(r=>r.before.qty!==r.after.qty||r.before.amount!==r.after.amount);
}
export function dailyReviewService({db,settings,iso,groupHash,actor,running,audit,writeDaily}){
 function plan(p){
  const {date,site,channel}=p,s=settings(),at=iso();
  check(s.stock_source==='qianyi'&&s.import_enabled&&date>=s.start_date&&date<qianyiDate(new Date(at),site),'仅限千易接管期内已结束的发货日');
  const snap=db.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily' AND scope=?").get(date);
  const g=snap&&JSON.parse(snap.payload_json).find(x=>x.site===site&&x.channel===channel&&x.date===date);
  check(g?.lines&&!g.issues.length&&Date.parse(at)-Date.parse(snap.fetched_at)<=86400000,'请先重新读取当天完整源单，核对异常后再申请');
  const fingerprint=groupHash(g);
  check(fingerprint===p.fingerprint,'千易源单已更新，请重新核对');
  check(!db.prepare("SELECT 1 FROM finance_period_events p WHERE month>=? AND status='closed' AND revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month)").get(date.slice(0,7)),'期间已关账，须由财务沿原单办理调整或反关账');
  const batch=db.prepare('SELECT * FROM qianyi_sales_batches WHERE business_date=? AND site=? AND channel=?').get(date,site,channel);
  const old=batch?.import_id&&db.prepare('SELECT * FROM sales_imports WHERE id=? AND business_date=? AND site=? AND channel=?').get(batch.import_id,date,site,channel);
  check(old&&old.inventory_effect==='external'&&old.import_key.startsWith('QIANYI:')&&(old.reversed_at||batch.status==='review'),'仅支持已冲销或待核的千易自动日报');
  check(!db.prepare("SELECT 1 FROM sales_imports WHERE business_date=? AND site=? AND channel=? AND reversed_at IS NULL AND report_kind<>'cost' AND id<>?").get(date,site,channel,old.id),'同日存在其他有效日报，须先核对，未覆盖任何记录');
  const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all()),resolved=resolveQianyiRows(g.rows,match);
  check(!resolved.unresolved.length&&g.lines.every(l=>match(l.sku).sku),'SKU 未唯一匹配');
  const acceptance=db.prepare('SELECT * FROM erp_sales_acceptances WHERE import_id=? ORDER BY revision DESC LIMIT 1').get(old.id);
  const previous=acceptance?db.prepare('SELECT f.payload_json FROM json_each(?) j JOIN erp_facts f ON f.id=j.value').all(acceptance.fact_ids_json).map(x=>JSON.parse(x.payload_json)):[];
  // Old imports may predate immutable line evidence. Keep their totals unallocated.
  const baseline=db.prepare('SELECT sku,qty,currency,reported_amount amount,reversed_at FROM sales_records WHERE import_id=? ORDER BY id').all(old.id);
  check(baseline.every(r=>!!r.reversed_at===!!old.reversed_at),'原日报冲销状态不一致，请先复查');
  const detailed=!!acceptance&&previous.length===JSON.parse(acceptance.fact_ids_json).length&&previous.reduce((n,r)=>n+r.qty,0)===old.total_qty;
  const difference={oldId:old.id,reversed:!!old.reversed_at,oldQty:old.total_qty,newQty:g.rows.reduce((n,r)=>n+r.qty,0),oldVersion:acceptance?.revision||null,
   rows:salesDifferences(detailed?previous:baseline.map(r=>({...r,shopId:null})),g.lines)};
  const token=evidenceHash({old,baseline,difference,fingerprint,skuMap:resolved.rows,version:s.version});
  return {date,site,channel,token,fingerprint,difference,g,s,match,resolved,snap,old};
 }
 function review(a,p){
  const u=actor(a),decision=['approve','reject'].includes(p.action),at=iso();
  check(decision?u.role==='财务':['管理员','运营主管'].includes(u.role),'管理员或运营主管发起，总部财务独立复核',403);
  check(!running(),'正在同步，请完成后重试');
  db.exec('BEGIN IMMEDIATE');
  try{
   const pending=decision?db.prepare("SELECT * FROM qianyi_daily_replacements WHERE id=? AND status='pending'").get(String(p.id||'')):null;
   if(decision)check(pending&&pending.requested_by!==u.id,'申请已处理或不能复核本人申请');
   const input=decision?{date:pending.business_date,site:pending.site,channel:pending.channel,fingerprint:pending.fingerprint}:p;
   const detail=p.action==='reject'?null:plan(input);
   if(p.action==='previewDaily'){db.exec('COMMIT');return {token:detail.token,difference:detail.difference};}
   const evidence=String(p.evidence||'').trim().slice(0,1000);
   check(evidence.length>=5&&p.confirmed===true,'请填写至少五字的核对依据并确认',400);
   const {date,site,channel,fingerprint}=input,id=pending?.id||randomUUID();
   if(detail)check(detail.token===(pending?.token||p.token),'原单或配置已变化，请退回旧申请并重新比对');
   if(!decision){
    check(!db.prepare("SELECT 1 FROM qianyi_daily_replacements WHERE status='pending' AND business_date=? AND site=? AND channel=?").get(date,site,channel),'已有待复核申请，请刷新');
    db.prepare("INSERT INTO qianyi_daily_replacements(id,business_date,site,channel,old_id,fingerprint,token,difference_json,requested_by,requested_at,evidence,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending')").run(id,date,site,channel,detail.old.id,fingerprint,detail.token,JSON.stringify(detail.difference),u.id,at,evidence);
   }else{
    let newId=null;
    if(p.action==='approve'){
     const {old,g,s,match,resolved,snap}=detail;
     persistDayEvidence(db,g,snap.run_id,at);
     if(!old.reversed_at){
      db.prepare('UPDATE sales_records SET reversed_at=? WHERE import_id=? AND reversed_at IS NULL').run(at,old.id);
      db.prepare('UPDATE sales_imports SET reversed_at=?,reversed_by=?,reversal_reason=? WHERE id=? AND reversed_at IS NULL').run(at,u.id,'千易版本替代 '+id+' '+evidence,old.id);
     }
     newId=writeDaily(u,{...g,rows:resolved.rows},s,match,fingerprint,resolved,id,evidence);
     refreshCase(db,{key:JSON.stringify(['daily',date,site,channel]),kind:'daily',scope:{date,site,channel},sourceVersion:fingerprint,issue:'',at});
    }
    db.prepare('UPDATE qianyi_daily_replacements SET status=?,new_id=?,reviewed_by=?,reviewed_at=?,decision=? WHERE id=?').run(newId?'approved':'rejected',newId,u.id,at,evidence,id);
   }
   audit(u,decision?(p.action==='approve'?'核准千易日报替代':'退回千易日报替代'):'申请千易日报替代',{id,date,site,channel,fingerprint,evidence});
   db.exec('COMMIT');return null;
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 return review;
}
