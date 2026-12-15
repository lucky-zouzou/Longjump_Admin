import {atomicBatch,assertWritable,guardStatement} from './atomic.mjs';
import {assertFinanceOpen,financeClock,financeGuardSql} from './finance-periods.mjs';
import {financeMode} from './finance-scope.mjs';
import {ownershipIndex,sourceOwnership,ruleConflict,historicalBatch} from './warehouse-ownership.mjs';
import {warehouseLink} from './warehouse-worklist.mjs';
import {warehouseReturnFinanceSnapshot} from './warehouse-return-finance.mjs';
import {returnProofKey,returnProofConflict,invalidProofRef} from './wholesale-return-proof.mjs';
import {classifyQianyiStock,qianyiSkuMatcher} from './qianyi-matching.mjs';
export class WarehouseLedgerError extends Error{constructor(message,status=400){super(message);this.status=status;}}
const fail=(m,s=400)=>{throw new WarehouseLedgerError(m,s);};
const rows=async(db,q,a=[])=>{const r=await db.prepare(q).bind(...a).all();if(!r.success)throw Error('仓库底账读取失败');return r.results||[];};
const one=(db,q,a=[])=>db.prepare(q).bind(...a).first();
const stmt=(db,q,a=[])=>db.prepare(q).bind(...a);
const id=()=>crypto.randomUUID();
const text=(v,n,max=1000)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)fail('请填写有效'+n);return v.trim();};
const qty=(v,zero=false)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<(zero?0:1)||n>1000000000)fail('数量须为有效整数');return n;};
const parse=v=>{try{return JSON.parse(v);}catch{return null;}};
const array=v=>Array.isArray(v)?v:[];
const day=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||v>day())fail('请填写有效实际日期');return v;};
const hash=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v)))),b=>b.toString(16).padStart(2,'0')).join('');
async function assertOpen(db,when){try{await assertFinanceOpen(db,when);}catch(e){if(e?.status)fail(e.message,e.status);throw e;}}
const states=['available','reserved','pending','quarantine','unclassified'];
const countries={ID:'印尼',MY:'马来西亚',TH:'泰国',VN:'越南',PH:'菲律宾'};
const problemLabels={
 snapshot:'千易实体仓与库存快照不完整',warehouse:'千易仓库归属待核',duplicate:'同仓 SKU 重复',
 invalid:'千易库存数量需核对（缺失或非有效整数）',imbalance:'千易库存数量需核对（在库与分项不符）',
 unmatched:'有库存的 SKU 未建档',ambiguous:'有库存的 SKU 匹配到多个商品'
};
function snapshotFresh(at){
 const age=Date.now()-Date.parse(at);
 return age>=-60000&&age<=36*3600000;
}
async function actorFor(db,identity){const a=await one(db,'SELECT id,name,role,active,site,channel FROM users WHERE id=?',[identity.id]);if(!a||!a.active||a.role!==identity.role||!['管理员','财务','供应链','海运'].includes(a.role))fail('无权访问仓库底账',403);if(a.role==='财务'&&await financeMode(db,a)==='scoped')fail('仅总部财务可核对全仓货权',403);return a;}
const supply=a=>{if(!['管理员','供应链','海运'].includes(a.role))fail('此操作由供应链或海运处理',403);};
const reviewer=a=>{if(!['管理员','财务'].includes(a.role))fail('货权及批次映射由另一位管理员或财务复核',403);};
const inspector=a=>{if(!['管理员','供应链'].includes(a.role))fail('质检由供应链或管理员处理',403);};

// Current balances remain in their existing authoritative systems. A mapping
// is a reconciled decomposition of that source, never a second stock posting.
export async function warehouseLedgerSources(db){
 const [catalog,setting,snaps,factories,lots,warehouses,balances]=await Promise.all([
 rows(db,'SELECT sku,name FROM sku_settings'),one(db,'SELECT * FROM qianyi_settings WHERE id=1'),rows(db,"SELECT * FROM qianyi_snapshots WHERE kind IN('warehouses','inventory') AND scope='all'"),rows(db,"SELECT id,name FROM business_partners WHERE type='factory'"),rows(db,'SELECT * FROM factory_stock_lots'),rows(db,'SELECT * FROM warehouses WHERE active=1'),rows(db,'SELECT * FROM inventory_balances')]);
 const knownSkus=new Set(catalog.map(r=>r.sku));const sources=[],problems=new Map(),physical=[],match=qianyiSkuMatcher(catalog),excluded=new Set(array(parse(setting?.excluded_skus_json))),rules=array(parse(setting?.warehouse_rules_json));
 let snapshot=null,ignoredEmpty=0;
 // Preserve the original follow-up key when only the diagnosis text changes.
 function report(code,detail,legacy){
  problems.set(legacy,{code,detail,legacy,message:problemLabels[code]+' · '+detail});
 }
 for(const f of factories)physical.push({key:'factory:'+f.id,name:f.name,site:'中国',channel:'',mode:'factory'});
 for(const w of warehouses)physical.push({key:'local:'+w.id,name:w.name,site:w.site,channel:w.channel,mode:'local'});
 for(const l of lots){const w=physical.find(w=>w.key==='factory:'+l.factory_id);if(!w)continue;
  const s={key:'factory:'+l.id,kind:'factory',reference:l.batch_no,sku:l.sku,site:'中国',channel:'',warehouseKey:w.key,warehouseName:w.name,ownerKind:l.owner==='company'?'company':l.owner==='vendor'?'supplier':'unknown',sourceRef:l.source_ref,available:l.quality==='passed'?l.qty-l.reserved_qty:0,reserved:l.reserved_qty,pending:l.quality==='pending'?l.qty-l.reserved_qty:0,quarantine:l.quality==='rejected'?l.qty-l.reserved_qty:0,unclassified:0,asOf:l.updated_at,mode:'factory',valid:l.owner!=='unknown'};
  s.guard={sql:'EXISTS(SELECT 1 FROM factory_stock_lots WHERE id=? AND updated_at=? AND qty=? AND reserved_qty=? AND quality=? AND owner=?)',args:[l.id,l.updated_at,l.qty,l.reserved_qty,l.quality,l.owner]};sources.push(s);
 }
 const inventory=snaps.find(s=>s.kind==='inventory'),warehouseSnapshot=snaps.find(s=>s.kind==='warehouses');
 if(setting?.stock_source==='qianyi'){
  const ws=parse(warehouseSnapshot?.payload_json),stock=parse(inventory?.payload_json);
  if(!inventory||!warehouseSnapshot||inventory.run_id!==warehouseSnapshot.run_id||!Array.isArray(ws)||!ws.length||!Array.isArray(stock)){
   report('snapshot','请等待仓库和库存同步完成，原归属保留待核','千易实体仓与库存快照不完整，保留原映射待核');
  }else{
   snapshot={run:inventory.run_id,asOf:inventory.fetched_at,fresh:snapshotFresh(inventory.fetched_at)};
   const byWarehouse=new Map();
   for(const w of ws){
    const rule=rules.find(x=>String(x.id)===String(w.id));
    if(!rule||rule.name!==w.name||rule.site!==countries[w.country]||!['shared','TikTok','Shopee'].includes(rule.allocation)){
     report('warehouse',w.name,'千易仓库归属待核：'+w.name);
     continue;
    }
    const warehouse={key:'qianyi:'+w.id,name:w.name,site:rule.site,channel:rule.allocation==='shared'?'':rule.allocation,mode:'qianyi'};
    physical.push(warehouse);
    byWarehouse.set(String(w.id),warehouse);
   }
   // Detect collisions before admitting either row, including case aliases.
   const counts=new Map(),candidates=[];
   for(const r of stock){
    if(excluded.has(r.sku))continue;
    const m=classifyQianyiStock(r,match),identity=JSON.stringify([String(r.warehouseId),m.sku??r.sku]);
    counts.set(identity,(counts.get(identity)||0)+1);
    candidates.push({r,m,identity});
   }
   for(const {r,m,identity} of candidates){
    const w=byWarehouse.get(String(r.warehouseId)),key='qianyi:'+JSON.stringify([String(r.warehouseId),r.sku]);
    const ref=r.warehouse+' / '+r.sku,legacy='千易仓库/SKU/数量需核对：'+ref;
    if(!w||w.name!==r.warehouse){report('warehouse',ref,legacy);continue;}
    if(counts.get(identity)>1){report('duplicate',ref+' · 同仓 '+counts.get(identity)+' 行',legacy);continue;}
    if(m.status==='empty'){ignoredEmpty++;continue;}
    if(m.status!=='matched'){
     const detail=m.status==='invalid'||m.status==='imbalance'
      ?'在库 '+(r.total??'缺失')+'，可用 '+(r.available??'缺失')+'，占用 '+(r.allocated??'缺失')+'，不可用 '+(r.unavailable??'缺失')
      :'在库 '+r.total+' 件';
     report(m.status,ref+' · '+detail,legacy);
     continue;
    }
    const s={key,kind:'qianyi',reference:r.warehouse+' / '+r.sku,sku:m.sku,sourceSku:r.sku,site:w.site,channel:w.channel,warehouseKey:w.key,warehouseName:w.name,ownerKind:'unknown',sourceRef:inventory.run_id,available:r.available,reserved:r.allocated,pending:0,quarantine:0,unclassified:r.unavailable,asOf:inventory.fetched_at,mode:'qianyi',valid:true,fresh:snapshot.fresh};
    s.guard={sql:"EXISTS(SELECT 1 FROM qianyi_snapshots WHERE kind='inventory' AND scope='all' AND run_id=? AND payload_json=?) AND EXISTS(SELECT 1 FROM qianyi_snapshots WHERE kind='warehouses' AND scope='all' AND run_id=? AND payload_json=?) AND EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi' AND version=?)",args:[inventory.run_id,inventory.payload_json,warehouseSnapshot.run_id,warehouseSnapshot.payload_json,setting.version]};sources.push(s);
   }
  }
 }
 for(const b of balances){if(setting?.stock_source==='qianyi'&&rules.some(r=>r.site===b.site)&&['TikTok','Shopee'].includes(b.channel))continue;
  const s={key:'local:'+JSON.stringify([b.site,b.channel,b.sku]),kind:'local',reference:b.site+' / '+b.channel+' / '+b.sku,sku:b.sku,site:b.site,channel:b.channel,warehouseKey:null,warehouseName:'待核实体仓',ownerKind:'unknown',sourceRef:'历史聚合余额',available:b.qty-b.reserved_qty,reserved:b.reserved_qty,pending:b.pending_shelf_qty,quarantine:b.quarantine_qty,unclassified:0,asOf:b.updated_at,mode:'local',valid:b.qty>=b.reserved_qty};
  s.guard={sql:'EXISTS(SELECT 1 FROM inventory_balances WHERE site=? AND channel=? AND sku=? AND qty=? AND reserved_qty=? AND pending_shelf_qty=? AND quarantine_qty=? AND updated_at=?)',args:[b.site,b.channel,b.sku,b.qty,b.reserved_qty,b.pending_shelf_qty,b.quarantine_qty,b.updated_at]};sources.push(s);
 }
 for(const s of sources){s.total=states.reduce((n,k)=>n+s[k],0);s.valid=s.valid&&knownSkus.has(s.sku)&&states.every(k=>Number.isSafeInteger(s[k])&&s[k]>=0);s.guard.sql='('+s.guard.sql+') AND EXISTS(SELECT 1 FROM sku_settings WHERE sku=?)';s.guard.args.push(s.sku);s.fresh=s.fresh??true;s.fingerprint=await hash(Object.fromEntries(Object.entries(s).filter(([k])=>!['guard','asOf','valid','fresh','sourceRef'].includes(k))));}
 // Only a documented production or receipt lot can enter the automatic lot view.
 // Keep this eligibility flag outside the existing manual mapping fingerprint.
 const documented=new Set(lots.filter(l=>l.evidence?.trim()&&(l.origin_item_id||!historicalBatch(l.source_ref))).map(l=>'factory:'+l.id));
 for(const s of sources)if(s.kind==='factory')s.batchDocumented=documented.has(s.key);
 return {sources,snapshot,ignoredEmpty,excluded,problems:[...problems.values()],issues:[...problems.values()].map(p=>p.message),warehouses:physical,mode:setting?.stock_source||'local',registryGuard:setting?.stock_source==='qianyi'&&warehouseSnapshot?{sql:"EXISTS(SELECT 1 FROM qianyi_snapshots WHERE kind='warehouses' AND scope='all' AND run_id=? AND payload_json=?) AND EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND version=?)",args:[warehouseSnapshot.run_id,warehouseSnapshot.payload_json,setting.version]}:null};
}
async function returnOrigins(db){
 const [wholesale,allocations,old,receipts,erp,catalog,settings]=await Promise.all([
 rows(db,"SELECT i.id,i.sku,i.shipped_qty,o.order_no,o.site,o.version FROM wholesale_order_items i JOIN wholesale_orders o ON o.id=i.order_id WHERE i.shipped_qty>0"),rows(db,'SELECT order_item_id,channel,SUM(shipped_qty) qty FROM wholesale_allocations GROUP BY order_item_id,channel'),rows(db,'SELECT order_item_id,allocations_json FROM wholesale_returns'),rows(db,'SELECT source_key,qty FROM warehouse_return_receipts'),rows(db,"SELECT * FROM erp_latest_facts WHERE kind='return' ORDER BY business_date DESC"),rows(db,'SELECT sku FROM sku_settings'),one(db,'SELECT excluded_skus_json FROM qianyi_settings WHERE id=1')]);
 const out=[],match=qianyiSkuMatcher(catalog),excluded=new Set(array(parse(settings?.excluded_skus_json))),used=key=>receipts.filter(r=>r.source_key===key).reduce((n,r)=>n+r.qty,0);
 for(const i of wholesale)for(const a of allocations.filter(a=>a.order_item_id===i.id&&a.qty>0)){const key='wholesale:'+JSON.stringify([i.id,a.channel]),oldQty=old.filter(r=>r.order_item_id===i.id).flatMap(r=>parse(r.allocations_json)||[]).filter(r=>r.channel===a.channel).reduce((n,r)=>n+r.qty,0);out.push({key,kind:'wholesale',id:i.id,version:i.version,reference:i.order_no,site:i.site,channel:a.channel,sku:i.sku,limit:a.qty,remaining:a.qty-oldQty-used(key),guard:{sql:'EXISTS(SELECT 1 FROM wholesale_order_items i JOIN wholesale_orders o ON o.id=i.order_id WHERE i.id=? AND o.version=?)',args:[i.id,i.version]}});}
 for(const f of erp){const p=parse(f.payload_json);if(!p||p.isDeleted)continue;const combined=new Map();for(const l of array(p.returnSkuList)){if(excluded.has(l.sku))continue;const m=match(l.sku);if(!m.sku||!Number.isSafeInteger(l.quantity)||l.quantity<=0)continue;combined.set(m.sku,(combined.get(m.sku)||0)+l.quantity);}for(const [sku,n]of combined){const key='erp:'+JSON.stringify([f.source_key,sku]);out.push({key,kind:'erp',id:f.id,version:f.revision,reference:p.returnNumber||p.returnSn||f.source_key,site:f.site,channel:f.channel,sku,limit:n,remaining:n-used(key),guard:{sql:"EXISTS(SELECT 1 FROM erp_latest_facts WHERE id=? AND kind='return')",args:[f.id]}});}}
 return out;
}
// A zero observation can still prove a return disposition. Keep the source
// and its fingerprint, but never ask for a first ownership split of no units.
function sourceState(s,approved,pending){
 if(!approved&&!pending&&s.fresh&&states.every(k=>s[k]===0))return 'empty';
 if(!s.valid)return 'review';
 if(!s.fresh)return 'expired';
 if(pending)return 'pending';
 if(approved)return approved.source_fingerprint===s.fingerprint?'mapped':'stale';
 return s.total===0?'empty':'unmapped';
}
function mappingIndex(mappings){
 const approved=new Map(),pending=new Map();
 for(const m of mappings){
  if(m.status==='pending')pending.set(m.source_key,m);
  if(m.status==='approved'&&(!approved.has(m.source_key)||approved.get(m.source_key).revision<m.revision))approved.set(m.source_key,m);
 }
 return {approved,pending};
}

async function ownershipRules(db){
 return rows(db,`SELECT r.*,o.name owner_name,a.name actor_name,v.name reviewer_name
  FROM warehouse_ownership_rules r LEFT JOIN warehouse_owners o ON o.id=r.owner_id
  JOIN users a ON a.id=r.actor_id LEFT JOIN users v ON v.id=r.reviewer_id ORDER BY r.revision DESC`);
}

async function ledgerOverview(db,base){
 const groups=new Map();
 function add(code,label,detail){
  if(!groups.has(code))groups.set(code,{code,label,details:[]});
  groups.get(code).details.push(detail);
 }
 for(const p of base.problems)add(p.code,problemLabels[p.code],p.detail);
 const snapshot=base.snapshot;
 const physical={total:null,asOf:snapshot?.asOf||'',fresh:!!snapshot?.fresh,missing:0,ignoredEmpty:base.ignoredEmpty};
 if(snapshot?.fresh){
  // Same site/SKU observations as Inventory, never sum channel quotas or
  // combine a new warehouse read with an earlier physical mirror.
  const observations=await rows(db,'SELECT site,sku,state,total,last_seen_run,last_seen_at,checked_run FROM qianyi_physical_stock');
  for(const o of observations){
   if(base.excluded.has(o.sku))continue;
   const ref=o.site+' / '+o.sku;
   if(o.checked_run!==snapshot.run){
    add('awaiting','等待本次库存同步',ref);
   }else if(o.state==='current'&&o.last_seen_run===snapshot.run){
    physical.total=(physical.total??0)+o.total;
   }else{
    physical.missing++;
    add('missing','千易本次未返回',ref+(o.last_seen_at?' · 历史在库 '+o.total+' 件（'+o.last_seen_at.slice(0,10)+'）':''));
   }
  }
 }else if(snapshot)add('expired','千易快照待更新','上次读取时间异常或已超过 36 小时，来源表中仅显示历史值');
 return {physical,issueGroups:[...groups.values()]};
}
// Only a checker independent of both receipt and inspection may confirm the ERP return.
function externalReviewBlock(actor,receipt,events,source){
 if(!['供应链','管理员'].includes(actor.role)||receipt.actor_id===actor.id||events.some(e=>e.actor_id===actor.id))
  return '请另一位未参与收货和质检的供应链或管理员核对千易入库';
 if(!source?.valid)return '千易未返回有效的同仓 SKU，请核对入库单并同步后再处理';
 if(!source.fresh||Date.now()-Date.parse(source.asOf)>3600000||!events.length||events.some(e=>source.asOf<e.created_at))
  return '需使用质检完成后、最近 1 小时内的库存，请在千易登记并同步后核对';
 return '';
}
export async function readWarehouseLedger(db,identity){
 const a=await actorFor(db,identity),base=await warehouseLedgerSources(db),[owners,mappings,receipts,events,origins,financial]=await Promise.all([rows(db,'SELECT * FROM warehouse_owners ORDER BY name'),rows(db,'SELECT * FROM warehouse_ledger_mappings ORDER BY created_at DESC,revision DESC'),rows(db,'SELECT * FROM warehouse_return_receipts ORDER BY created_at DESC'),rows(db,'SELECT * FROM warehouse_return_events ORDER BY created_at,id'),returnOrigins(db),warehouseReturnFinanceSnapshot(db)]);
 const sourceByKey=new Map(base.sources.map(s=>[s.key,s]));
 const resolved=mappings.map(m=>{
  const source=sourceByKey.get(m.source_key);
  return {...m,source:parse(m.source_json),allocations:parse(m.allocations_json),missing:!source,expired:!!source&&!source.fresh,stale:!source||!source.valid||source.fingerprint!==m.source_fingerprint};
 });
 const {approved,pending}=mappingIndex(resolved),versions=new Map();
 const slots=ownershipIndex(base,await ownershipRules(db),approved,pending,receipts);
 for(const m of resolved)versions.set(m.source_key,Math.max(versions.get(m.source_key)||0,m.revision));
 const sources=base.sources.map(s=>{
  const m=approved.get(s.key),review=pending.get(s.key);
  return {...sourceView(s),mappingRevision:versions.get(s.key)||0,mapping:m&&!m.stale?m.id:null,pendingId:review?.id,...sourceOwnership(s,sourceState(s,m,review),slots)};
 });
 const lots=[...approved.values()].filter(m=>!m.stale&&sourceByKey.get(m.source_key)?.fresh)
  .flatMap(m=>m.allocations.map((r,i)=>({...r,id:m.id+':'+i,sourceKey:m.source_key,sku:m.source.sku,site:m.source.site,channel:m.source.channel,sourceReference:m.source.reference,asOf:m.source.asOf,total:states.reduce((n,k)=>n+r[k],0)})));
 // A confirmed rule can identify the owner of an ERP observation, but an
 // ERP warehouse/SKU total has no lot number. Only actual factory lots enter here.
 for(const s of sources)if(s.state==='automatic'){
  lots.push({id:'rule:'+s.key,sourceKey:s.key,sku:s.sku,site:s.site,channel:s.channel,sourceReference:s.reference,
   asOf:s.asOf,total:s.total,warehouseKey:s.warehouseKey,warehouseName:s.warehouseName,lotCode:s.originLot,
   ownerId:s.ownerId,ownerName:s.ownerName,ruleRevision:s.ruleRevision,ruleId:s.ruleId,
   ...Object.fromEntries(states.map(k=>[k,s[k]]))});
 }
 const overview=await ledgerOverview(db,base);
 const checksByReceipt=new Map(),byLocation=new Map();
 for(const e of events)if(e.action==='inspect'||e.action==='resolve'){
  if(!checksByReceipt.has(e.receipt_id))checksByReceipt.set(e.receipt_id,[]);
  checksByReceipt.get(e.receipt_id).push(e);
 }
 for(const s of base.sources)if(s.kind==='qianyi')byLocation.set(JSON.stringify([s.warehouseKey,s.sku]),s);
 const externalBlock=r=>r.status==='external_pending'
  ?externalReviewBlock(a,r,checksByReceipt.get(r.id)||[],byLocation.get(JSON.stringify([r.warehouse_key,r.sku]))):'';
 const counts={mapped:0,automatic:0,ownerOnly:0,empty:0,unmapped:0,pending:0,review:0,expired:0,stale:0};
 for(const s of sources)counts[s.state]++;
 return {actor:a,rules:[...slots.values()],mode:base.mode,...overview,issues:base.issues,warehouses:base.warehouses,owners,sources,mappings:resolved,lots,
  returns:receipts.map(r=>({...r,externalBlock:externalBlock(r),financeStatus:r.source_kind==='wholesale'?(financial.find(f=>f.id===r.id)?.financeStatus||'unreviewed'):'external'})),
  returnEvents:events.map(e=>({...e,data:parse(e.data_json)})),origins:origins.filter(o=>o.remaining>0).map(sourceView),states,
  summary:{counts,sources:sources.length,mapped:counts.mapped+counts.automatic,
   maintenance:counts.unmapped+counts.ownerOnly,history:sources.filter(s=>s.maintenance&&s.history).length,
   pending:counts.pending+counts.review+counts.stale,rulePending:[...slots.values()].filter(r=>r.pending).length,
   verifiedQty:lots.reduce((n,l)=>n+l.total,0),inspectionQty:receipts.reduce((n,r)=>n+r.qty-r.inspected_qty,0),
   externalPending:receipts.filter(r=>r.status==='external_pending').length}};
}
function sourceView(s){return Object.fromEntries(Object.entries(s).filter(([k])=>k!=='guard'));}
function warehouseGuards(db,a,warehouses){return [...new Map(warehouses.map(w=>[w.key,w])).values()].flatMap(w=>w.mode==='local'?[guardStatement(db,a,'warehouse.registry',"EXISTS(SELECT 1 FROM warehouses WHERE id=? AND active=1 AND site=? AND channel=? AND name=?)",[w.key.slice(6),w.site,w.channel,w.name])]:w.mode==='factory'?[guardStatement(db,a,'warehouse.factory',"EXISTS(SELECT 1 FROM business_partners WHERE id=? AND type='factory' AND name=?)",[w.key.slice(8),w.name])]:[]);}
function validateAllocations(source,p,owners,warehouses){
 if(!Array.isArray(p.allocations)||!p.allocations.length||p.allocations.length>50)fail('请填写1至50行货权、仓库和真实批次');const keys=new Set();
 const allocations=p.allocations.map(r=>{const owner=owners.find(o=>o.id===r.ownerId),w=warehouses.find(w=>w.key===r.warehouseKey),lotCode=text(r.lotCode,'实际批次',100);if(historicalBatch(lotCode)&&source.total>0)fail('请填写实际批次编号，未经核实的历史库存可留在资料维护');if(!owner||!w||w.site!==source.site||source.warehouseKey&&w.key!==source.warehouseKey||!source.warehouseKey&&w.channel!==source.channel)fail('货权或仓库不属于当前库存来源');if(source.kind==='factory'&&(source.ownerKind==='unknown'||owner.kind!==source.ownerKind))fail('请先在工厂成品仓核实原货权');const key=JSON.stringify([owner.id,w.key,lotCode]);if(keys.has(key))fail('同货权、仓库、批次重复');keys.add(key);const r2={ownerId:owner.id,ownerName:owner.name,warehouseKey:w.key,warehouseName:w.name,lotCode};for(const k of states)r2[k]=qty(r[k]??0,true);if(!states.some(k=>r2[k]>0)&&source.total>0)fail('批次数量不能全部为0');return r2;});
 for(const k of states)if(allocations.reduce((n,r)=>n+r[k],0)!==source[k])fail('各批次的'+({available:'可售',reserved:'预留',pending:'待验',quarantine:'隔离',unclassified:'来源未分类'}[k])+'合计须等于原来源，不能猜分或改库存');return allocations;
}
export async function mutateWarehouseLedger(db,identity,p){
 const a=await actorFor(db,identity);await assertWritable(db);const operationId=text(p.operationId,'操作编号',100),payload=JSON.stringify(p),previous=await one(db,'SELECT * FROM warehouse_ledger_operations WHERE id=?',[operationId]);if(previous){if(previous.actor_id!==a.id||previous.payload_json!==payload)fail('操作编号已用于另一请求',409);return {ok:true,id:previous.result_id,replayed:true};}
 const now=new Date().toISOString(),when=date(p.businessDate||day()),version=await financeClock(db),fg=financeGuardSql(version);await assertOpen(db,when);const statements=[guardStatement(db,a,'warehouse.ledger',fg.sql,fg.args),guardStatement(db,a,'warehouse.actor',"EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role=?) AND (?<>'财务' OR COALESCE((SELECT mode FROM finance_access_modes WHERE user_id=?),'headquarters')='headquarters')",[a.id,a.role,a.role,a.id])];let resultId=id();
 const event=(receipt,action,data)=>statements.push(stmt(db,'INSERT INTO warehouse_return_events VALUES(?,?,?,?,?,?,?)',[id(),receipt,action,when,JSON.stringify(data),a.id,now]));
 if(p.action==='ownerCreate'){
  reviewer(a);statements.push(stmt(db,'INSERT INTO warehouse_owners VALUES(?,?,?,?,?,?,?)',[resultId,text(p.code,'货权主体编码',80),text(p.name,'货权主体全称',200),['company','supplier'].includes(p.kind)?p.kind:fail('请选择货权主体类型'),text(p.evidence,'货权依据'),a.id,now]));
 }else if(p.action==='ruleSubmit'||p.action==='ruleReview'){
  const isReview=p.action==='ruleReview';
  if(isReview)reviewer(a);else supply(a);
  const base=await warehouseLedgerSources(db);
  const [rules,existing,receipts]=await Promise.all([ownershipRules(db),
   rows(db,"SELECT * FROM warehouse_ledger_mappings WHERE status IN ('approved','pending')"),
   rows(db,"SELECT mode,qty,written_off_qty,warehouse_key,owner_id FROM warehouse_return_receipts WHERE mode='qianyi'")]);
  const {approved,pending}=mappingIndex(existing),slots=ownershipIndex(base,rules,approved,pending,receipts);
  const slot=slots.get(p.slotId);
  if(!slot||slot.revision!==p.revision||slot.registry!==p.registry)fail('仓库或货权版本已变化，请刷新核对',409);
  const validate=rule=>{
   const block=ruleConflict(slot,rule);
   if(block)fail(block,409);
   statements.push(...warehouseGuards(db,a,[slot.warehouse]));
   if(slot.warehouse.mode==='qianyi'){
    const snapshot=base.registryGuard;
    if(!snapshot||!base.snapshot?.fresh)fail('请先更新千易库存快照',409);
    statements.push(guardStatement(db,a,'warehouse.rule.registry',snapshot.sql+
      " AND EXISTS (SELECT 1 FROM qianyi_snapshots WHERE kind='inventory' AND scope='all' AND run_id=? AND fetched_at=?)",
      [...snapshot.args,base.snapshot.run,base.snapshot.asOf]));
   }
  };
  if(!isReview){
   if(slot.pending)fail('该范围已有待复核申请',409);
   const ownerId=p.disable===true?null:text(p.ownerId,'货权主体',100);
   if(ownerId){
    const owner=await one(db,'SELECT * FROM warehouse_owners WHERE id=?',[ownerId]);
    if(!owner||slot.scope!=='exclusive'&&slot.scope!==owner.kind)fail('货权主体与原仓货权类别不符');
    if(p.singleOwnerConfirmed!==true)fail('请确认适用范围内全部商品仅归此主体');
    validate({owner_id:ownerId,warehouse_json:slot.registry});
   }else if(!slot.active?.owner_id)fail('没有已生效的规则可停用');
   statements.push(stmt(db,`INSERT INTO warehouse_ownership_rules(id,warehouse_key,warehouse_json,owner_scope,revision,
    owner_id,evidence,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    [resultId,slot.warehouseKey,slot.registry,slot.scope,slot.revision+1,ownerId,text(p.evidence,'归属或停用依据'),a.id,now]));
  }else{
   const rule=slot.pending;
   if(!rule||rule.id!==p.id||rule.actor_id===a.id)fail('请由另一位复核人处理待审规则',409);
   if(!['approve','reject'].includes(p.decision))fail('请选择处理结果');
   if(p.decision==='approve'&&rule.owner_id)validate(rule);
   resultId=rule.id;
   statements.push(guardStatement(db,a,'warehouse.rule.review',"EXISTS(SELECT 1 FROM warehouse_ownership_rules WHERE id=? AND status='pending' AND actor_id<>?)",[rule.id,a.id]),
    stmt(db,"UPDATE warehouse_ownership_rules SET status=?,reviewer_id=?,review_reason=?,reviewed_at=? WHERE id=?",
     [p.decision==='approve'?'approved':'rejected',a.id,text(p.reason,'复核依据'),now,rule.id]));
  }
 }else if(p.action==='mappingSubmit'){
  supply(a);const base=await warehouseLedgerSources(db),source=base.sources.find(s=>s.key===p.sourceKey);if(!source||!source.valid||!source.fresh||p.fingerprint!==source.fingerprint)fail('来源缺失、过期或已变化，请重新核对',409);const owners=await rows(db,'SELECT * FROM warehouse_owners'),allocations=validateAllocations(source,p,owners,base.warehouses),last=await one(db,'SELECT COALESCE(MAX(revision),0) n,MAX(status=\'pending\') pending FROM warehouse_ledger_mappings WHERE source_key=?',[source.key]);
  if(last.pending)fail('该来源已有待复核申请，刷新后点“查看复核”，请勿重复提交',409);
  if(p.mappingRevision!==undefined&&p.mappingRevision!==last.n)fail('该来源的归属版本已更新，请刷新后核对最新记录',409);
  statements.push(...warehouseGuards(db,a,allocations.map(r=>base.warehouses.find(w=>w.key===r.warehouseKey))),guardStatement(db,a,'warehouse.mapping.source',source.guard.sql,source.guard.args),stmt(db,"INSERT INTO warehouse_ledger_mappings VALUES(?,?,?,'pending',?,?,?,?,?,NULL,'',?,'')",[resultId,source.key,last.n+1,source.fingerprint,JSON.stringify(sourceView(source)),JSON.stringify(allocations),text(p.evidence,'盘点与货权批次依据'),a.id,now]));
 }else if(p.action==='mappingReview'){
  reviewer(a);const m=await one(db,'SELECT * FROM warehouse_ledger_mappings WHERE id=?',[p.id]);if(!m||m.status!=='pending'||m.actor_id===a.id)fail('请由另一位复核人处理待审映射',409);if(!['approve','reject'].includes(p.decision))fail('请选择处理结果');resultId=m.id;const reason=text(p.reason,'复核依据');
  if(p.decision==='approve'){const base=await warehouseLedgerSources(db),source=base.sources.find(s=>s.key===m.source_key);
   if(!source)fail('原来源本次未返回，先核对同步结果',409);
   if(!source.fresh)fail('千易快照已过期，请先更新库存，再复核当前申请',409);
   if(!source.valid||source.fingerprint!==m.source_fingerprint)fail('原来源已变化，请驳回后按最新库存重新提交',409);const allocations=validateAllocations(source,{allocations:parse(m.allocations_json)},await rows(db,'SELECT * FROM warehouse_owners'),base.warehouses);statements.push(...warehouseGuards(db,a,allocations.map(r=>base.warehouses.find(w=>w.key===r.warehouseKey))),guardStatement(db,a,'warehouse.mapping.review.source',source.guard.sql,source.guard.args));}
  statements.push(guardStatement(db,a,'warehouse.mapping.review',"EXISTS(SELECT 1 FROM warehouse_ledger_mappings WHERE id=? AND status='pending' AND actor_id<>?)",[m.id,a.id]),stmt(db,'UPDATE warehouse_ledger_mappings SET status=?,reviewer_id=?,review_reason=?,reviewed_at=? WHERE id=?',[p.decision==='approve'?'approved':'rejected',a.id,reason,now,m.id]));
 }else if(p.action==='returnReceive'){
  supply(a);const origins=await returnOrigins(db),source=origins.find(s=>s.key===p.sourceKey),n=qty(p.qty);if(!source||p.sourceVersion!==source.version||n>source.remaining)fail('原发货/退货申请来源已变化或实收超量',409);const base=await warehouseLedgerSources(db),w=base.warehouses.find(w=>w.key===p.warehouseKey),owner=await one(db,'SELECT * FROM warehouse_owners WHERE id=?',[p.ownerId]);const mode=base.mode==='qianyi'?'qianyi':'local';if(!w||w.site!==source.site||w.mode!==mode||w.channel&&w.channel!==source.channel||!owner)fail('请核对实际收货仓、国家、渠道和货权');if(source.kind==='erp'&&mode!=='qianyi')fail('ERP退货须沿千易实物主责流程核对，不得在本地重复入库');if(p.receivedConfirmed!==true)fail('请确认商品已实际收货，退款不等于回库');
  const reference=text(p.reference,'收货凭证编号',160),evidence=text(p.evidence,'实际收货凭据'),lot=text(p.lotCode,'退货批次',100);
  if(source.kind==='wholesale'){
   // This screen records one receipt per reference. Check line 1, including
   // returns already booked from the original order or an office handover.
   if(!returnProofKey(reference))fail(invalidProofRef);
   const prior=await rows(db,`SELECT order_item_id,proof_ref,proof_key,proof_line,qty,0 is_receipt FROM wholesale_returns
    WHERE order_item_id=? AND warehouse_receipt_id IS NULL
    UNION ALL SELECT source_id,reference,NULL,1,qty,1 FROM warehouse_return_receipts
    WHERE source_kind='wholesale' AND source_id=?`,[source.id,source.id]);
   const conflict=returnProofConflict(prior,{itemId:source.id,proofRef:reference,qty:n});
   if(conflict)fail(conflict,409);
   // The existing order version guard covers concurrent order returns.
   // A receipt from another channel of the same SKU also consumes the reference.
   statements.push(guardStatement(db,a,'warehouse.return.proof',
    "(SELECT COUNT(*) FROM warehouse_return_receipts WHERE source_kind='wholesale' AND source_id=?)=?",
    [source.id,prior.filter(r=>r.is_receipt).length]));
  }
  if(base.registryGuard)statements.push(guardStatement(db,a,'warehouse.return.registry',base.registryGuard.sql,base.registryGuard.args));
  statements.push(...warehouseGuards(db,a,[w]),guardStatement(db,a,'warehouse.return.mode',mode==='qianyi'?"EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')":"NOT EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi')",[]),guardStatement(db,a,'warehouse.return.source',source.guard.sql,source.guard.args),guardStatement(db,a,'warehouse.return.capacity','COALESCE((SELECT SUM(qty) FROM warehouse_return_receipts WHERE source_key=?),0)=?',[source.key,source.limit-source.remaining-(source.kind==='wholesale'?await legacyReturnQty(db,source):0)]));
  statements.push(stmt(db,'INSERT INTO warehouse_return_receipts(id,reference,source_key,source_json,source_kind,source_id,site,channel,sku,owner_id,warehouse_key,lot_code,mode,qty,local_hold_qty,business_date,evidence,actor_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[resultId,reference,source.key,JSON.stringify(sourceView(source)),source.kind,source.id,source.site,source.channel,source.sku,owner.id,w.key,lot,mode,n,mode==='local'?n:0,when,evidence,a.id,now,now]));
  if(mode==='local')statements.push(...localReturnStock(db,a,source,n,0,resultId,reference,now,'退货实收待检'));
  event(resultId,'receive',{qty:n,mode,reference,evidence,warehouseKey:w.key,ownerId:owner.id,lotCode:lot});
 }else if(['returnInspect','returnResolve','returnExternalConfirm'].includes(p.action)){
  inspector(a);const r=await one(db,'SELECT * FROM warehouse_return_receipts WHERE id=?',[p.id]);if(!r||r.version!==Number(p.version))fail('退货单已更新，请刷新',409);await assertOpen(db,r.business_date);if(r.actor_id===a.id)fail('请由另一位人员复核收货及质检',403);resultId=r.id;statements.push(guardStatement(db,a,'warehouse.return.version','EXISTS(SELECT 1 FROM warehouse_return_receipts WHERE id=? AND version=?)',[r.id,r.version]));
  const evidence=text(p.evidence,'质检或对账凭据');
  if(p.action==='returnExternalConfirm'){
   if(r.mode!=='qianyi'||r.status!=='external_pending')fail('该单不在千易入库待核状态',409);const base=await warehouseLedgerSources(db),s=base.sources.find(s=>s.warehouseKey===r.warehouse_key&&s.sku===r.sku),events=await rows(db,"SELECT * FROM warehouse_return_events WHERE receipt_id=? AND action IN('inspect','resolve') ORDER BY created_at DESC",[r.id]);const block=externalReviewBlock(a,r,events,s);
   if(block)fail(block,409);
   if(p.snapshotFingerprint!==s.fingerprint||p.externalRecorded!==true)fail('请确认对应千易入库/处置单已登记并核对快照',409);statements.push(guardStatement(db,a,'warehouse.return.external',s.guard.sql,s.guard.args),stmt(db,"UPDATE warehouse_return_receipts SET status='completed',version=version+1,updated_at=? WHERE id=?",[now,r.id]));event(r.id,'external_confirm',{evidence,externalReference:text(p.externalReference,'千易入库或处置单号',160),snapshot:s.fingerprint,sourceReference:s.sourceRef,stockEffect:0});
  }else{
   const passed=qty(p.passed||0,true),quarantine=p.action==='returnInspect'?qty(p.quarantine||0,true):0,writtenOff=qty(p.writtenOff||0,true),n=passed+quarantine+writtenOff,limit=p.action==='returnInspect'?r.qty-r.inspected_qty:r.quarantine_qty;if(!n||n>limit)fail('质检/处置合计超过可处理数量');
   const inspected=r.inspected_qty+(p.action==='returnInspect'?n:0),held=r.quarantine_qty+(p.action==='returnInspect'?quarantine:-n),status=inspected<r.qty?'inspection':held?'quarantine':r.mode==='qianyi'?'external_pending':'completed';
   statements.push(stmt(db,'UPDATE warehouse_return_receipts SET inspected_qty=?,released_qty=released_qty+?,quarantine_qty=?,written_off_qty=written_off_qty+?,local_hold_qty=local_hold_qty-?,status=?,version=version+1,updated_at=? WHERE id=?',[inspected,passed,held,writtenOff,r.mode==='local'?passed+writtenOff:0,status,now,r.id]));
   if(r.mode==='local')statements.push(...localReturnStock(db,a,r,-passed-writtenOff,passed,r.id,r.reference,now,'退货质检处置'));
   event(r.id,p.action==='returnInspect'?'inspect':'resolve',{passed,quarantine,writtenOff,evidence,mode:r.mode,stockEffect:r.mode==='local'?passed:0});
  }
 }else fail('未知仓库底账操作');
 statements.push(stmt(db,'INSERT INTO warehouse_ledger_operations VALUES(?,?,?,?,?)',[operationId,a.id,payload,resultId,now]),stmt(db,'INSERT INTO audit_logs VALUES(?,?,?,?,?,?,?,?)',[id(),'仓库底账 '+p.action,'warehouse_ledger',resultId,JSON.stringify({businessDate:when,reference:p.reference||'',evidence:p.evidence||p.reason||''}),a.id,a.name,now]));
 await atomicBatch(db,statements);return {ok:true,id:resultId};
}
async function legacyReturnQty(db,s){const rs=await rows(db,'SELECT allocations_json FROM wholesale_returns WHERE order_item_id=?',[s.id]);return rs.flatMap(r=>parse(r.allocations_json)||[]).filter(r=>r.channel===s.channel).reduce((n,r)=>n+r.qty,0);}
function localReturnStock(db,a,s,holdDelta,availableDelta,ref,reference,now,label){return [guardStatement(db,a,'warehouse.return.local.mode',"NOT EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source='qianyi') AND EXISTS(SELECT 1 FROM inventory_balances WHERE site=? AND channel=? AND sku=? AND quarantine_qty+?>=0)",[s.site,s.channel,s.sku,holdDelta]),stmt(db,'UPDATE inventory_balances SET quarantine_qty=quarantine_qty+?,qty=qty+?,updated_at=? WHERE site=? AND channel=? AND sku=?',[holdDelta,availableDelta,now,s.site,s.channel,s.sku]),stmt(db,"INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) SELECT ?,site,channel,sku,name,?,?,qty,'统一退货实收',?,?,?,? FROM inventory_balances WHERE site=? AND channel=? AND sku=?",[id(),label,availableDelta,ref,reference,a.id,now,s.site,s.channel,s.sku])];}

// Match the mutation guards. No receipt creator may inspect their own goods.
// ERP confirmation also requires independence from every inspection/decision.
export async function warehouseReturnCheckRows(db){
 const list=await rows(db,`SELECT r.id,r.reference,r.site,r.channel,r.sku,r.version,r.status,r.qty,r.inspected_qty,r.actor_id,
  e.actor_id inspector FROM warehouse_return_receipts r LEFT JOIN warehouse_return_events e
  ON r.status='external_pending' AND e.receipt_id=r.id AND e.action IN ('inspect','resolve')
  WHERE r.status<>'completed'`);
 const byId=new Map();
 for(const row of list){
  if(!byId.has(row.id))byId.set(row.id,{...row,blockedActorIds:[row.actor_id]});
  const blocked=byId.get(row.id).blockedActorIds;
  if(row.inspector&&!blocked.includes(row.inspector))blocked.push(row.inspector);
 }
 return [...byId.values()];
}

// A compact, read-only closure view. It does not load ERP return payloads.
export async function warehouseLedgerChecks(db,identity){
 await actorFor(db,identity);const base=await warehouseLedgerSources(db),[mappings,returns,financial]=await Promise.all([rows(db,"SELECT * FROM warehouse_ledger_mappings WHERE status IN('approved','pending')"),warehouseReturnCheckRows(db),warehouseReturnFinanceSnapshot(db)]);
 const checks=[],{approved:latest,pending:inReview}=mappingIndex(mappings);
 const slots=ownershipIndex(base,await ownershipRules(db),latest,inReview,
  await rows(db,"SELECT mode,qty,written_off_qty,warehouse_key,owner_id FROM warehouse_return_receipts WHERE mode='qianyi'"));
 const expired=base.snapshot&&!base.snapshot.fresh;
 if(expired)checks.push({key:'warehouse-snapshot',kind:'warehouse',scope:{reference:'千易库存快照'},
  sourceVersion:base.snapshot.run+':'+base.snapshot.asOf,issue:'千易快照已过期，更新一次即可复查全部仓库，旧值仅供历史查询',sourceUrl:'/?page=connections'});
 for(const slot of slots.values()){
  // A warehouse-wide conflict should ask for one decision, not one per SKU.
  const mixed=slot.status==='mixed'&&slot.unresolved>0;
  const block=slot.activeIssue||slot.pendingIssue||(mixed?slot.block:'');
  if(!slot.pending&&(!block||expired&&slot.warehouse.mode==='qianyi'&&block===slot.block&&slot.present))continue;
  const rule=slot.pending||slot.active;
  checks.push({key:'warehouse-rule:'+slot.id,kind:'warehouse',
   scope:{site:slot.site,warehouse:slot.warehouseName,reference:slot.warehouseName,ruleId:slot.id,
    ...(slot.pending?{independentReviewer:true,submitterId:rule.actor_id}:{})},
   sourceVersion:mixed?'mixed:'+slot.unresolved+':'+slot.revision:rule.id+':'+rule.status+':'+block,
   issue:slot.warehouseName+' · '+(slot.pending?'仓库货权规则待独立复核':mixed?'混合货权 · '+slot.unresolved+' 项待分配批次':'货权规则暂停匹配')+(block?' · '+block:''),
   sourceUrl:warehouseLink('rules',slot.id)});
 }
 const reasons={
  review:'库存原来源待核',expired:'库存快照待更新，仅保留历史值',pending:'货权与批次映射待独立复核',
  stale:'库存来源变化，原映射待复核',unmapped:'货权、实体仓或批次待补充',ownerOnly:'已按规则归属，待补实际批次'
 };
 for(const s of base.sources){
  const m=latest.get(s.key),pending=inReview.get(s.key);
  const detail=sourceOwnership(s,sourceState(s,m,pending),slots),{state}=detail;
  // Never close an assigned row solely because the new snapshot is late.
  // Keep the per-source key (and stable version) while the global refresh is open.
  const maintenance=detail.maintenance||state==='expired';
  if(['mapped','automatic','empty'].includes(state)||state==='expired'&&!m&&!pending&&!s.total)continue;
  checks.push({key:'warehouse-source:'+s.key,kind:'warehouse',maintenance,
   scope:{site:s.site,channel:s.channel,sku:s.sku,reference:s.reference,warehouse:s.warehouseName,maintenance,snapshotExpired:state==='expired',blocking:state==='review',
    ...(pending?{independentReviewer:true,submitterId:pending.actor_id}:{})},
   sourceVersion:s.fingerprint+':fresh:'+(pending?.id||m?.id||''),
   issue:s.sku+' · '+s.warehouseName+'：'+(detail.history?'历史库存 · ':'')+reasons[state],sourceUrl:pending?warehouseLink('reviews',pending.id):warehouseLink('sources',s.key)});
 }
 // A missing source cannot settle an independent review, even before the first approval.
 const present=new Set(base.sources.map(s=>s.key));
 for(const m of inReview.values())if(!present.has(m.source_key)){
  const s=parse(m.source_json)||{};
  checks.push({key:'warehouse-source:'+m.source_key,kind:'warehouse',
   scope:{site:s.site,channel:s.channel,sku:s.sku,reference:s.reference,warehouse:s.warehouseName,independentReviewer:true,submitterId:m.actor_id},
   sourceVersion:'missing:pending:'+m.id,issue:(s.sku||m.source_key)+' · 映射待审，本次未返回原来源，请重新取数或驳回重提',sourceUrl:warehouseLink('reviews',m.id)});
 }
 for(const m of latest.values())if(!present.has(m.source_key)&&!inReview.has(m.source_key)){const s=parse(m.source_json)||{};checks.push({key:'warehouse-source:'+m.source_key,kind:'warehouse',scope:{site:s.site||'',channel:s.channel||'',sku:s.sku||'',reference:s.reference||'',warehouse:s.warehouseName||''},sourceVersion:'missing:'+m.id,issue:(s.sku||'')+' · '+(s.warehouseName||'')+'：已核定库存来源缺失，保留原映射待核',sourceUrl:warehouseLink('reviews',m.id)});}
 for(const r of returns)checks.push({key:'warehouse-return:'+r.id,kind:'warehouse',scope:{site:r.site,channel:r.channel,sku:r.sku,reference:r.reference,inspectorOnly:true,blockedActorIds:r.blockedActorIds},sourceVersion:String(r.version),issue:r.sku+' · '+r.reference+'：'+(r.status==='external_pending'?'退货实物已处理，等待千易登记与快照核对':r.status==='quarantine'?'退货隔离待处置':'退货实收待质检 '+(r.qty-r.inspected_qty)+' 件'),sourceUrl:warehouseLink('returns',r.id)});
 for(const r of financial.filter(r=>r.financeStatus!=='approved'))checks.push({key:'warehouse-return-finance:'+r.id,kind:'finance_return',scope:{site:r.site,channel:r.channel,sku:r.sku,reference:r.reference,orderId:r.order_id},sourceVersion:r.sourceHash+':'+(r.review?.id||'')+':'+r.financeStatus,issue:r.sku+' · '+r.reference+'：'+({unreviewed:'实物退货待财务登记',pending:'退货抵减待独立复核',source_changed:'原订单或退货数量变化，财务待重新核定',refund_changed:'原收款或退款已冲正，退款关联待核'}[r.financeStatus]||'退货财务待核'),sourceUrl:'/?page=closure-center&view=returns'});
 for(const problem of base.problems)checks.push({key:'warehouse-source-issue:'+await hash(problem.legacy),kind:'warehouse',scope:{reference:'库存来源',blocking:['duplicate','imbalance','invalid'].includes(problem.code)},sourceVersion:await hash(problem.message),issue:problem.message,sourceUrl:'/?page=warehouse-ledger'});
 return checks;
}
