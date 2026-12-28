import {randomUUID} from 'node:crypto';
import {bestCountries,disputedLink} from '../lib/best-tracking-auto.mjs';
import {isBestCarrier} from '../lib/best-carrier.mjs';
import {warehouseKey} from '../lib/qianyi-warehouse-map.mjs';
import {changedInboundIssue,duplicateInboundIssue,missingInboundRef,inboundStages} from '../lib/transport-inbound.mjs';
import {transportCompletionStatements,transportBatchCompletion} from '../lib/inventory-holds.mjs';
import {qianyiInboundEvidence} from './qianyi-inbound.mjs';

const key=(...args)=>JSON.stringify(args);
const norm=s=>String(s??'').trim().replace(/[a-z]/g,c=>c.toUpperCase());
const distinct=values=>[...new Set(values.filter(Boolean))];
const group=(rows,by)=>{
 const map=new Map();
 for(const row of rows){const k=by(row);if(!map.has(k))map.set(k,[]);map.get(k).push(row);}
 return map;
};
const sum=rows=>rows.reduce((n,r)=>n+r.qty,0);
const robot='transport-inbound-sync';
const newid=()=>robot+'-'+randomUUID();

// A warehouse rule must still refer to the same enabled warehouse in the most
// recent directory. Never equate a local warehouse id with a remote numeric id.
function directory(db,settings){
 const rules=JSON.parse(settings.warehouse_rules_json||'[]');
 const active=JSON.parse(db.prepare("SELECT payload_json FROM qianyi_snapshots WHERE kind='warehouses' AND scope='all'").get()?.payload_json||'[]');
 const aliases=db.prepare("SELECT * FROM qianyi_warehouse_aliases").all();
 return leg=>{
  const name=warehouseKey(leg.warehouse_name);
  if(!name)return null;
  const exact=active.filter(w=>warehouseKey(w.name)===name);
  const mappings=aliases.filter(a=>warehouseKey(a.alias)===name);
  const candidates=exact.length?exact:active.filter(w=>mappings.some(a=>String(w.id)===a.warehouse_id&&w.name===a.warehouse_name));
  const w=candidates[0];
  if(candidates.length!==1||!w.id||w.status!=='UNLOCK'||w.country!==bestCountries[leg.site]||
    active.filter(a=>String(a.id)===String(w.id)||warehouseKey(a.name)===warehouseKey(w.name)).length!==1||
    rules.filter(r=>String(r.id)===String(w.id)).length!==1||
    !rules.some(r=>String(r.id)===String(w.id)&&r.site===leg.site&&r.name===w.name&&(r.allocation==='shared'||r.allocation===leg.channel)))return null;
  return {id:String(w.id),name:w.name};
 };
}

function historyLines(db){
 return db.prepare(`SELECT 'document' kind,d.id sourceId,d.receipt_no documentNo,d.proof_ref proof,d.business_date day,
   i.site,i.channel,i.sku,i.warehouse_id warehouseId,i.source_batch batch,i.stock_state state,i.qty
   FROM inbound_documents d JOIN inbound_document_lines i ON i.document_id=d.id
   UNION ALL SELECT 'legacy',r.id,r.receipt_no,r.proof_ref,substr(r.received_at,1,10),a.site,a.channel,r.sku,NULL,r.source_batch,'available',a.qty
   FROM inbound_receipts r JOIN inbound_allocations a ON a.receipt_id=r.id`).all().map(r=>({...r,
    sourceKey:key(r.kind,r.sourceId,r.site,r.channel,r.sku),sourceHash:key(r.documentNo,r.day,r.sku,r.qty,r.state,r.warehouseId,r.proof,r.batch),
    references:distinct([r.batch,r.proof,r.documentNo].map(norm))
   }));
}

// This is the only write path. Existing receipts receive proof only. A historical
// import already affected inventory, so replay just its transport counters. A
// fresh QERP posting increases pending units, never physical or sellable units.
function post(db,leg,item,lines,existing,waybill,at){
 const first=lines[0],history=!!first.kind,qty=sum(lines),receiptId=existing?.receipt_id||newid();
 const reference=first.asnNumber||first.documentNo;
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 if(!existing){
  run(`INSERT INTO transport_receipts(id,receipt_no,leg_id,proof_ref,note,total_received_qty,total_quarantine_qty,actor_id,received_at)
      VALUES(?,?,?,?,?,?,0,?,?)`,receiptId,'AUTO-'+randomUUID(),leg.id,reference,history?'历史入库关联，不重复入账':'千易良品入库，待分批上架',qty,robot,at);
  run('INSERT INTO transport_receipt_items(id,receipt_id,leg_item_id,received_qty,quarantine_qty,created_at) VALUES(?,?,?,?,0,?)',newid(),receiptId,item.id,qty,at);
  run('UPDATE transport_leg_items SET received_qty=received_qty+?,pending_shelf_qty=pending_shelf_qty+?,updated_at=? WHERE id=?',qty,qty,at,item.id);
  item.received_qty+=qty;
  if(history&&first.state==='available'){
   run('INSERT INTO transport_shelf_confirmations(id,leg_item_id,shelved_qty,listing_ref,note,actor_id,confirmed_at) VALUES(?,?,?,?,?,?,?)',
    newid(),item.id,qty,reference,'历史已入库可售，仅补关联',robot,at);
   run('UPDATE transport_leg_items SET pending_shelf_qty=pending_shelf_qty-?,sellable_qty=sellable_qty+? WHERE id=?',qty,qty,item.id);
  }else if(!history){
   run(`INSERT INTO inventory_balances(site,channel,sku,name,qty,pending_shelf_qty,updated_at) VALUES(?,?,?,?,0,?,?)
    ON CONFLICT(site,channel,sku) DO UPDATE SET pending_shelf_qty=pending_shelf_qty+excluded.pending_shelf_qty,updated_at=excluded.updated_at`,
    leg.site,leg.channel,item.sku,item.name,qty,at);
   run(`INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at)
    SELECT ?,site,channel,sku,name,'到仓待上架',0,qty,'千易入库单',?,?,?,? FROM inventory_balances WHERE site=? AND channel=? AND sku=?`,
    newid(),reference,`良品待上架 ${qty} 件，实物数由千易同步`,robot,at,leg.site,leg.channel,item.sku);
  }
 }
 for(const r of lines)run(`INSERT INTO transport_inbound_links(source_key,source,source_hash,source_kind,source_id,leg_id,leg_item_id,receipt_id,
    document_no,asn_no,waybill,site,channel,sku,qty,matched_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  r.sourceKey,history?'history':'qianyi',r.sourceHash,r.kind||'log',r.sourceId||r.sourceKey,leg.id,item.id,receiptId,
  r.documentNo,r.asnNumber||'',waybill,leg.site,leg.channel,item.sku,r.qty,at);
 run(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,'transport_leg',?,?,?,'海运到仓核对',?)`,
  newid(),history?'关联历史到仓':'关联千易入库',leg.id,JSON.stringify({receiptId,reference,waybill,sku:item.sku,qty,alreadyReceived:!!existing,physicalDelta:0}),robot,at);
 return {receipt_id:receiptId,leg_item_id:item.id,leg_id:leg.id,sku:item.sku,qty,receipt_no:reference,proof_ref:first.documentNo,automatic:true};
}

function reconcile(db,at){
 const all=(sql,...args)=>db.prepare(sql).all(...args);
 const settings=db.prepare('SELECT * FROM qianyi_settings WHERE id=1').get();
 const enabled=settings?.stock_source==='qianyi';
 const resolve=enabled?directory(db,settings):()=>null;
 const excluded=new Set(JSON.parse(settings?.excluded_skus_json||'[]'));
 const legs=new Map(all(`SELECT l.*,b.batch_no,b.carrier_name FROM transport_legs l JOIN transport_batches b ON b.id=l.batch_id`).map(l=>
  [l.id,{...l,warehouse:resolve(l),waybills:[],signed:[],refs:[],items:[],invalid:new Set()}]));
 const stats={received:0,history:0,verified:0,issues:0};
 if(!legs.size)return stats;
 const issued=new Map(),touched=new Set(),changed=new Set(),index=new Map();
 const issue=(leg,documentNo,sku,message)=>{
  if(!leg||leg.stage==='voided')return;
  const values=[leg.id,documentNo||'',sku||'',message];
  issued.set(key(...values),values);
 };
 const register=(leg,id)=>{
  const ref=norm(id);if(!ref)return;
  if(!index.has(ref))index.set(ref,new Set());
  index.get(ref).add(leg);
 };
 for(const l of legs.values()){register(l,l.leg_no);register(l,l.batch_no);}
 for(const i of all(`SELECT i.*,b.name FROM transport_leg_items i JOIN transport_batch_items b ON b.id=i.batch_item_id`))legs.get(i.leg_id).items.push(i);
 for(const r of all('SELECT * FROM transport_inbound_refs')){
  const l=legs.get(r.leg_id);register(l,r.document_no);l.refs.push(r);
 }
 for(const t of all(`SELECT t.*,(${disputedLink}) disputed,m.suppressed FROM best_transport_tracking t JOIN transport_legs l ON l.id=t.leg_id
  LEFT JOIN best_tracking_matches m ON m.leg_id=t.leg_id AND m.waybill=t.waybill`)){
  const l=legs.get(t.leg_id),snapshot=JSON.parse(t.snapshot_json),no=norm(t.waybill);
  if(t.suppressed)continue;
  register(l,no);
  if(t.disputed||!isBestCarrier(l.carrier_name)||!bestCountries[l.site]||snapshot.country!==bestCountries[l.site]||!t.last_success_at){
   l.invalid.add(no);
   issue(l,no,'','百世运单归属或目的国不一致，请核对关联');
   continue;
  }
  l.waybills.push(no);
  const last=(snapshot.groups||[]).map(g=>(g.events||[]).filter(e=>e.kind==='actual'&&Date.parse(e.at)<=Date.parse(at))
    .sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))[0]);
  if(!t.last_error&&last.length&&last.every(e=>['Signed','Delivered'].includes(e?.state)))l.signed.push(Math.max(...last.map(e=>Date.parse(e.at))));
 }
 const links=all('SELECT * FROM transport_inbound_links'),bySource=new Map(links.map(r=>[r.source_key,r]));
 for(const link of links){
  const leg=legs.get(link.leg_id);
  register(leg,link.document_no);register(leg,link.asn_no);
 }
 const receipts=all(`SELECT r.id receipt_id,r.receipt_no,r.proof_ref,r.leg_id,r.actor_id,r.received_at,i.sku,i.id leg_item_id,ri.received_qty qty
   FROM transport_receipts r JOIN transport_receipt_items ri ON ri.receipt_id=r.id JOIN transport_leg_items i ON i.id=ri.leg_item_id WHERE ri.received_qty>0`);
 const byItem=group(receipts,r=>r.leg_item_id);
 const docs=group(links,r=>r.receipt_id);
 for(const r of receipts){
  register(legs.get(r.leg_id),r.receipt_no);
  if(r.actor_id===robot)register(legs.get(r.leg_id),r.proof_ref);
 }
 const history=historyLines(db);
 const historyNumbers=new Set(history.map(h=>key(norm(h.documentNo),h.sku)));
 const voids=new Set(all('SELECT * FROM transport_leg_void_sources').map(r=>key(r.source_kind,r.source_id,r.site,r.channel,r.sku)));
 const latest=db.prepare("SELECT run_id,fetched_at FROM qianyi_snapshots WHERE kind='inventoryLogs' AND scope='status'").get();
 const logs=enabled?qianyiInboundEvidence(db):[];
 const byLog=new Map(logs.map(r=>[r.sourceKey,r]));
 const affected=new Set();
 for(const prev of links){
  if(prev.source!=='qianyi'||!enabled)continue;
  const row=byLog.get(prev.source_key);
  if(!row||row.sourceHash!==prev.source_hash||row.issue){
   issue(legs.get(prev.leg_id),prev.document_no,prev.sku,changedInboundIssue);
   affected.add(key(prev.leg_item_id,norm(prev.document_no)));
  }
 }
 const seenRefs=new Set(),candidates=[],checkedAsns=new Set();
 const today=new Date(Date.parse(at)+8*3600000).toISOString().slice(0,10);
 // A unique ASN may be the only bridge between a previously booked local
 // document and a verified carrier reference. Carry that reference both ways.
 const associated=group(logs.flatMap(r=>distinct([r.documentNo,r.asnNumber]).map(n=>({n:norm(n),r}))),a=>a.n);
 for(const h of history){
  const related=(associated.get(norm(h.documentNo))||[]).map(a=>a.r).filter(r=>r.site===h.site&&r.sku===h.sku&&!r.issue);
  if(distinct(related.map(r=>r.warehouseId)).length===1){
   h.references=distinct([...h.references,...related.flatMap(r=>r.references).map(norm)]);
   h.remoteWarehouse=String(related[0].warehouseId);
   h.trackNumber=related[0].trackNumber;
  }
 }
 // Intersect *all* known identifiers. A conflicting batch and waybill must
 // never be resolved by taking the first row, the closest date or the quantity.
 function match(lines){
  const r=lines[0],local=!!r.kind,documentNo=r.asnNumber||r.documentNo;
  const refs=distinct(lines.flatMap(x=>x.references).map(norm));
  const sets=refs.map(n=>index.get(n)).filter(Boolean);
  if(!sets.length)return;
  const common=[...sets[0]].filter(l=>sets.every(s=>s.has(l)));
  const targets=common.filter(l=>l.site===r.site&&(!local||r.channel===l.channel)
    &&(local?(!r.warehouseId||r.warehouseId===l.warehouse_id):l.warehouse?.id===String(r.warehouseId)&&l.warehouse.name===r.warehouse));
  const scope=targets.filter(l=>l.items.some(i=>i.sku===r.sku));
  const unique=scope.length===1?scope[0]:null;
  const report=(message,list=unique?[unique]:targets.length?targets:common.length?common:distinct(sets.flatMap(s=>[...s])))=>{
   for(const l of list)issue(l,documentNo,r.sku,message);
  };
  if(!unique||unique.items.filter(i=>i.sku===r.sku).length!==1){
   if(!local&&lines.every(x=>bySource.has(x.sourceKey)))return;
   return report(!common.length?'单号指向不同运输批次，请核对关联':!targets.length?'站点或目的仓未匹配，请核对仓库映射':
    !scope.length?'入库 SKU 未匹配运输明细':'同一入库明细匹配多个运输项，请核对分批');
  }
  const l=unique,item=l.items.find(i=>i.sku===r.sku);
  if(l.stage==='voided')return;
  for(const id of refs)seenRefs.add(key(l.id,id));
  if(refs.some(n=>l.invalid.has(n)))return;
  const carrierNo=norm(r.trackNumber);
  if(/^BS/.test(carrierNo)&&isBestCarrier(l.carrier_name)&&l.waybills.length&&!l.waybills.includes(carrierNo))
   return report('千易跟踪号与已核验的百世运单不一致，请核对原单');
  const waybill=refs.find(n=>l.waybills.includes(n))||(l.waybills.length===1?l.waybills[0]:'');
  if(!local&&r.asnNumber&&!r.issue){
   checkedAsns.add(key(l.id,r.asnNumber));
   for(const x of [r,...(r.extraIssues||[])]){
    if(x.damageQty)issue(l,documentNo,x.sku,`千易记录破损 ${x.damageQty} 件，请核对处置，未计入可售`);
    if(x.shortQty)issue(l,documentNo,x.sku,`千易入库单短收 ${x.shortQty} 件，请核对补发或差异`);
   }
  }
  const fresh=lines.filter(x=>!bySource.has(x.sourceKey));
  if(lines.some(x=>bySource.has(x.sourceKey)&&bySource.get(x.sourceKey).leg_item_id!==item.id))return report('原入库明细已关联其他运输项，禁止重复使用');
  // BEST and ASN enrichment may arrive after the inventory event. Fill
  // missing identifiers only, never replace an existing claim or quantity.
  for(const x of lines){
   const prior=bySource.get(x.sourceKey);
   if(!prior||x.issue||x.sourceHash!==prior.source_hash)continue;
   if(waybill&&prior.waybill&&prior.waybill!==waybill||x.asnNumber&&prior.asn_no&&prior.asn_no!==x.asnNumber){
    report('已关联凭证的单号有变化，请核对原单');continue;
   }
   if(waybill&&!prior.waybill||x.asnNumber&&!prior.asn_no)
    db.prepare('UPDATE transport_inbound_links SET waybill=?,asn_no=? WHERE source_key=?')
     .run(prior.waybill||waybill,prior.asn_no||x.asnNumber||'',x.sourceKey);
  }
  if(!fresh.length)return;
  if(!local&&affected.has(key(item.id,norm(r.documentNo))))return;
  if(!local&&r.issue)return report(r.issue);
  if(!local&&excluded.has(r.sku))return report('该 SKU 未纳入千易库存接管');
  if(local&&r.remoteWarehouse&&r.remoteWarehouse!==l.warehouse?.id)return report('历史单与千易仓库不一致，请核对仓库映射');
  if(local&&voids.has(r.sourceKey))return report('历史凭据已用于核销，不能重复登记');
  if(local&&(!r.proof||!['available','pending'].includes(r.state)||(!r.warehouseId&&!refs.includes(norm(l.leg_no)))))
   return report('历史凭据缺少分批依据或含隔离库存，请核对原单');
  if(!inboundStages.includes(l.stage)&&l.stage!=='on_shelf')return report('尚未完成开船交接，请核对运输批次');
  if(fresh.some(x=>{
   const date=x.day||x.operatedAt?.slice(0,10);
   return !Number.isSafeInteger(x.qty)||x.qty<=0||!date||date>today||(l.etd&&date<l.etd);
  }))return report('入库日与运输时间或数量不符');
  candidates.push({l,item,fresh,local,waybill,report});
 }
 for(const h of history)match([h]);
 for(const lines of group(logs,r=>key(r.warehouseId,r.documentNo,r.sku)).values())match(lines);

 // A different document number alone is not proof that a previous manual
 // receipt was for different goods. Match it explicitly before taking a delta.
 for(const {l,item,fresh,local,waybill,report} of candidates){
  const r=fresh[0],qty=sum(fresh),ids=distinct([r.documentNo,r.asnNumber].map(norm));
  const recorded=byItem.get(item.id)||[];
  const matches=recorded.filter(a=>ids.includes(norm(a.receipt_no))||ids.includes(norm(a.proof_ref))||
   (docs.get(a.receipt_id)||[]).some(x=>x.leg_item_id===item.id&&[x.document_no,x.asn_no].some(no=>ids.includes(norm(no)))));
  const sameEntry=matches.filter(a=>(docs.get(a.receipt_id)||[]).every(x=>x.source!==(local?'history':'qianyi')||x.leg_item_id!==item.id));
  // If both exact identifiers were entered by hand before the first sync,
  // attach the verified flow only to its exact inventory bill. Keep the
  // distinct ASN receipt separate for review, never infer by quantity alone.
  const manualPair=!local&&sameEntry.length===2&&ids.length===2&&sameEntry.every(a=>
   a.actor_id!==robot&&a.qty===qty&&ids.includes(norm(a.receipt_no))&&!docs.get(a.receipt_id)?.some(x=>x.leg_item_id===item.id));
  const existing=manualPair?sameEntry.find(a=>norm(a.receipt_no)===norm(r.documentNo)):sameEntry[0];
  // Keep known historical documents out of the normal receipt path, even
  // if their original transport number was never recorded or is ambiguous.
  if(!local&&!existing&&ids.some(id=>historyNumbers.has(key(id,item.sku)))&&!matches.length){
   report('该单号已在历史到仓登记，请核对原单归属');continue;
  }
  if(!manualPair&&!local&&sameEntry.length>1&&r.asnNumber){report(duplicateInboundIssue);continue;}
  if(!manualPair&&sameEntry.length>1||existing&&existing.qty!==qty){report('已登记到仓单与流水数量不一致或凭据重复，请核对原单');continue;}
  if(!existing){
   // A second purchase line with the same SKU in this leg is ambiguous. Never
   // split a source line across orders by arbitrary row order.
   if(sum(recorded)!==item.received_qty||recorded.some(a=>!a.automatic&&a.actor_id!==robot&&
      !(docs.get(a.receipt_id)||[]).some(x=>x.leg_item_id===item.id))){
    report('已有实收未核对，请核对原到仓单号，未重复入库');continue;
   }
   if(!local&&recorded.some(a=>(docs.get(a.receipt_id)||[]).some(x=>x.source==='history'&&x.leg_item_id===item.id)&&
     !(docs.get(a.receipt_id)||[]).some(x=>x.source==='qianyi'&&x.leg_item_id===item.id))){
    report('同一明细已有历史入库，请核对原单号，未重复入库');continue;
   }
   if(!local&&(!latest||fresh.some(x=>x.runId!==latest.run_id))){
    report('历史千易流水缺少当次核验，请核对原单，未重复入库');continue;
   }
   if(qty>item.qty-item.received_qty||['shelf_pending','on_shelf'].includes(l.stage)){
    report('入库数量超过剩余可收数量，请核对已有签收');continue;
   }
   if(local&&r.state==='pending'){
    const available=db.prepare(`SELECT pending_shelf_qty-COALESCE((SELECT SUM(i.pending_shelf_qty)
     FROM transport_leg_items i JOIN transport_legs l ON l.id=i.leg_id WHERE l.site=b.site AND l.channel=b.channel AND i.sku=b.sku),0) qty
     FROM inventory_balances b WHERE site=? AND channel=? AND sku=?`).get(l.site,l.channel,item.sku);
    if(!(available?.qty>=qty)){report('历史待上架余额不足，请核对原上架凭证');continue;}
   }
  }
  const receipt=post(db,l,item,fresh,existing,waybill,at);
  if(existing)stats.verified+=qty;
  else{
   if(!byItem.has(item.id))byItem.set(item.id,[]);
   byItem.get(item.id).push(receipt);
   stats[local?'history':'received']+=qty;
   changed.add(l);
  }
  if(!docs.has(receipt.receipt_id))docs.set(receipt.receipt_id,[]);
  docs.get(receipt.receipt_id).push({source:local?'history':'qianyi',document_no:r.documentNo,asn_no:r.asnNumber,leg_item_id:item.id});
  touched.add(l);
 }
 // Recheck even if there was no new quantity. An ASN arriving after a partial
 // receipt can reveal that a separate manual receipt used the same document.
 // Do not change physical stock or remove evidence. Separate verified partials
 // on the same bill have their own source lines and are not duplicates.
 const unverified=receipts.filter(r=>r.actor_id!==robot&&!docs.get(r.receipt_id)?.some(x=>x.leg_item_id===r.leg_item_id&&x.source==='qianyi'));
 if(unverified.length){
  const manual=group(unverified,r=>key(norm(r.receipt_no),r.sku));
  for(const x of all("SELECT * FROM transport_inbound_links WHERE source='qianyi'")){
   for(const no of distinct([x.document_no,x.asn_no].map(norm))){
    for(const r of manual.get(key(no,x.sku))||[]){
     if(x.receipt_id===r.receipt_id)continue;
     issue(legs.get(r.leg_id),r.receipt_no,r.sku,duplicateInboundIssue);
     if(r.leg_id!==x.leg_id)issue(legs.get(x.leg_id),x.document_no,x.sku,duplicateInboundIssue);
    }
   }
  }
 }
 // Use the same stage and batch completion SQL as manual receipt / shelf.
 const adapter={prepare:sql=>({bind:(...args)=>()=>db.prepare(sql).run(...args)})};
 for(const l of changed){
  for(const execute of transportCompletionStatements(adapter,l.id,at))execute();
  transportBatchCompletion(adapter,l.batch_id,at)();
 }
 for(const l of legs.values()){
  if(l.stage==='voided')continue;
  for(const r of l.refs){
   if(!enabled)issue(l,r.document_no,'','千易库存尚未接管，请核对同步设置');
   else if(!seenRefs.has(key(l.id,norm(r.document_no)))&&latest?.fetched_at>=r.created_at&&!links.some(x=>x.leg_id===l.id&&[norm(x.document_no),norm(x.asn_no)].includes(norm(r.document_no))))
    issue(l,r.document_no,'',missingInboundRef);
  }
  if(!enabled||l.stage!=='awaiting_receipt'||touched.has(l)||!l.items.some(i=>i.qty>i.received_qty))continue;
  // Partial receipt is normal. Only escalate unresolved balances after all
  // waybills have actually been delivered and another full scan has elapsed.
  if(l.waybills.length&&l.signed.length===l.waybills.length&&!l.warehouse)
   issue(l,'','','已交仓但尚未匹配千易目的仓，请核对仓库映射');
  if([...issued.values()].some(([id])=>l.id===id))continue;
  const lastReceipt=Math.max(0,...l.items.flatMap(i=>(byItem.get(i.id)||[]).map(a=>Date.parse(a.received_at)||0)));
  const signed=l.waybills.length&&l.signed.length===l.waybills.length?Math.max(...l.signed):0;
  if((signed||(!l.waybills.length&&lastReceipt&&links.some(x=>x.leg_id===l.id)))&&
     Date.parse(latest?.fetched_at)>Math.max(signed,lastReceipt)+2*86400000)
    issue(l,'','','交仓后仍有数量未匹配千易入库单，请核对余量和单号');
 }
 // Keep first-seen timestamps and avoid invalidating task caches on every poll.
 stats.issues=issued.size;
 for(const old of all('SELECT * FROM transport_inbound_issues')){
  const fields=[old.leg_id,old.document_no,old.sku,old.message];
  // Losing ASN access (or aging out of the API window) does not prove
  // that damage/shortage disappeared. Require a verified newer manifest.
  if(/^千易(记录破损|入库单短收)/.test(old.message)&&!checkedAsns.has(key(old.leg_id,old.document_no))&&legs.get(old.leg_id)?.stage!=='voided'){
   if(!issued.delete(key(...fields)))stats.issues++;
   continue;
  }
  if(!issued.delete(key(...fields)))db.prepare('DELETE FROM transport_inbound_issues WHERE leg_id=? AND document_no=? AND sku=? AND message=?').run(...fields);
 }
 for(const fields of issued.values())db.prepare('INSERT INTO transport_inbound_issues(leg_id,document_no,sku,message,created_at) VALUES(?,?,?,?,?)').run(...fields,at);
 return stats;
}

export function reconcileTransportInbound(db,at=new Date().toISOString()){
 if(db.prepare("SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>?").get(at))return {maintenance:true};
 db.exec('BEGIN IMMEDIATE');
 try{
  const result=reconcile(db,at);
  db.exec('COMMIT');
  return result;
 }catch(error){db.exec('ROLLBACK');throw error;}
}

export function scheduleTransportInbound(db){
 // Decoupled from both remote APIs. A manual binding or a late arrival in
 // either direction is retried at startup and without an open browser.
 const tick=()=>{
  try{reconcileTransportInbound(db);}
  catch{console.error('海运到仓核对失败，已保留原记录，下一轮重试');}
 };
 const timer=setInterval(tick,5*60_000);
 timer.unref();
 tick();
 return {stop:()=>clearInterval(timer)};
}
