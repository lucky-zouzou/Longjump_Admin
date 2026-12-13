import {guardStatement,ConflictError} from './atomic.mjs';
import {classifyQianyiStock,qianyiSkuMatcher} from './qianyi-matching.mjs';
import {warehouseLedgerSources} from './warehouse-ledger.mjs';

const countries={ID:'印尼',MY:'马来西亚',TH:'泰国',VN:'越南',PH:'菲律宾'};
const list=async(db,sql,...args)=>(await db.prepare(sql).bind(...args).all()).results;
const read=value=>{try{const a=JSON.parse(value);return Array.isArray(a)?a:[];}catch{return [];}};
function unknown(w,reason){
 throw new ConflictError(`${w.name}仓容待核 · ${reason}。请在基础资料核对仓名，在仓库与退货核对实体仓及库存同步`);
}

// Local site/channel totals are not physical warehouse quantities. With several
// destinations, require the approved split matching the current source version.
async function localUsed(db,w,actor,guards){
 const {sources}=await warehouseLedgerSources(db);
 const local=sources.filter(s=>s.kind==='local'&&s.site===w.site&&s.channel===w.channel);
 const peers=await list(db,'SELECT id FROM warehouses WHERE active=1 AND site=? AND channel=?',w.site,w.channel);
 guards.push(guardStatement(db,actor,'核对仓容来源数',
  '(SELECT COUNT(*) FROM inventory_balances WHERE site=? AND channel=?)=? AND (SELECT COUNT(*) FROM warehouses WHERE active=1 AND site=? AND channel=?)=?',
  [w.site,w.channel,local.length,w.site,w.channel,peers.length]));
 let used=0;
 for(const s of local){
  if(!s.valid)unknown(w,'本地余额异常');
  guards.push(guardStatement(db,actor,'核对仓容数量',s.guard.sql,s.guard.args));
  if(peers.length===1){used+=s.total;continue;}
  if(!s.total)continue;
  const sql="SELECT * FROM warehouse_ledger_mappings WHERE source_key=? AND status='approved' ORDER BY revision DESC LIMIT 1";
  const m=await db.prepare(sql).bind(s.key).first();
  if(!m||m.source_fingerprint!==s.fingerprint)unknown(w,'同渠道多个目的仓，尚未核定当期库存分仓');
  guards.push(guardStatement(db,actor,'核对分仓版本',`(SELECT id FROM (${sql}))=?`,[s.key,m.id]));
  for(const a of read(m.allocations_json))if(a.warehouseKey==='local:'+w.id)
    used+=a.available+a.reserved+a.pending+a.quarantine+a.unclassified;
 }
 return used;
}

async function latest(db,actor,guards,w){
 const snapshots=await list(db,"SELECT * FROM qianyi_snapshots WHERE kind IN ('inventory','warehouses') AND scope='all'");
 const inventory=snapshots.find(s=>s.kind==='inventory'),warehouses=snapshots.find(s=>s.kind==='warehouses');
 if(!inventory?.run_id||inventory.run_id!==warehouses?.run_id)unknown(w,'仓库和库存快照不在同一批次');
 const run=await db.prepare('SELECT started_at FROM qianyi_stock_reads WHERE run_id=?').bind(inventory.run_id).first();
 if(!Number.isFinite(Date.parse(run?.started_at)))unknown(w,'未取得库存读取时间');
 for(const s of snapshots){
  const age=Date.now()-Date.parse(s.fetched_at);
  if(!(age>=-60000&&age<=36*3600000))unknown(w,'千易快照已过期');
  guards.push(guardStatement(db,actor,'核对仓容快照',"EXISTS(SELECT 1 FROM qianyi_snapshots WHERE kind=? AND scope='all' AND run_id=? AND fetched_at=?)",[s.kind,s.run_id,s.fetched_at]));
 }
 return {inventory:read(inventory.payload_json),warehouses:read(warehouses.payload_json),
  match:qianyiSkuMatcher(await list(db,'SELECT sku FROM sku_settings')),started:run.started_at};
}
async function physicalUsed(db,w,rule,snapshot,excluded){
 const matches=snapshot.warehouses.filter(a=>String(a.id)===String(rule.id));
 if(matches.length!==1||matches[0].name!==rule.name||countries[matches[0].country]!==w.site)unknown(w,'千易仓库归属不一致');
 const seen=new Set();
 let used=0;
 for(const r of snapshot.inventory){
  if(String(r.warehouseId)!==String(rule.id)||excluded.has(r.sku))continue;
  const result=classifyQianyiStock(r,snapshot.match),sku=result.sku||r.sku;
  if(!sku||seen.has(sku)||r.warehouse!==rule.name||!['matched','empty'].includes(result.status))unknown(w,'千易库存行重复、无法匹配或数量异常');
  seen.add(sku);used+=r.total;
 }
 const prior=await list(db,'SELECT sku FROM qianyi_warehouse_stock_seen WHERE warehouse_id=?',String(rule.id));
 if(!seen.size||prior.some(r=>!excluded.has(r.sku)&&!seen.has(r.sku)))unknown(w,'千易本次未返回完整库存');
 return used;
}
export async function transportCapacityGuards(db,actor,warehouses,incoming){
 const guards=[],setting=await db.prepare('SELECT * FROM qianyi_settings WHERE id=1').first();
 const external=setting?.stock_source==='qianyi',rules=read(setting?.warehouse_rules_json);
 const candidates=w=>rules.filter(r=>r.site===w.site&&['shared',w.channel].includes(r.allocation)&&r.name===w.name);
 const handled=new Set();
 let snapshot;
 for(const [id] of incoming){
  const w=warehouses.find(r=>r.id===id);
  if(!w)throw new ConflictError('目的仓不存在');
  const matches=external?candidates(w):[];
  const peers=matches.length===1?warehouses.filter(a=>candidates(a).some(r=>r.id===matches[0].id)):[w];
  if(handled.has(id))continue;
  for(const p of peers){
   handled.add(p.id);
   guards.push(guardStatement(db,actor,'核对目的仓',"EXISTS(SELECT 1 FROM warehouses WHERE id=? AND active=1 AND updated_at=? AND capacity_qty=? AND name=?)",[p.id,p.updated_at,p.capacity_qty,p.name]));
  }
  const limit=Math.min(...peers.map(p=>Number(p.capacity_qty)).filter(n=>n>0));
  if(!Number.isFinite(limit))continue;
  if(external&&matches.length!==1)unknown(w,'目的仓名须与千易同国同渠道仓库唯一匹配');
  if(setting)guards.push(guardStatement(db,actor,'核对仓容来源','EXISTS(SELECT 1 FROM qianyi_settings WHERE id=1 AND stock_source=? AND warehouse_rules_json=? AND excluded_skus_json=?)',[setting.stock_source,setting.warehouse_rules_json,setting.excluded_skus_json]));
  const ids=JSON.stringify(peers.map(a=>a.id));
  let used;
  if(external){
   snapshot??=await latest(db,actor,guards,w);
   used=await physicalUsed(db,w,matches[0],snapshot,new Set(read(setting.excluded_skus_json)));
   const arrival='SELECT 1 FROM transport_receipts r JOIN transport_legs l ON l.id=r.leg_id WHERE l.warehouse_id IN (SELECT value FROM json_each(?)) AND r.received_at>=?';
   if(await db.prepare(arrival).bind(ids,snapshot.started).first())unknown(w,'到仓后尚无新千易快照');
   guards.push(guardStatement(db,actor,'核对仓容到货',`NOT EXISTS(${arrival})`,[ids,snapshot.started]));
  }else used=await localUsed(db,w,actor,guards);
  const transit="SELECT COALESCE(SUM(li.qty-li.received_qty),0) total FROM transport_leg_items li JOIN transport_legs l ON l.id=li.leg_id WHERE l.warehouse_id IN (SELECT value FROM json_each(?)) AND l.stage NOT IN ('on_shelf','voided')";
  const {total}=await db.prepare(transit).bind(ids).first();
  const projected=used+total+peers.reduce((n,p)=>n+(incoming.get(p.id)||0),0);
  if(!Number.isSafeInteger(projected))unknown(w,'数量异常');
  if(projected>limit)throw new ConflictError(`${w.name}预计占用${projected}件，超过容量${limit}件`);
  guards.push(guardStatement(db,actor,'核对仓容在途',`(${transit})=?`,[ids,total]));
 }
 return guards;
}
