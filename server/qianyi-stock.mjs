import {createHash,randomUUID} from 'node:crypto';
import {qianyiSkuMatcher} from '../lib/qianyi-matching.mjs';
import {qianyiDate} from '../lib/qianyi-model.mjs';
import {qianyiError} from './qianyi-client.mjs';
export const qianyiCountries={ID:'印尼',MY:'马来西亚',TH:'泰国',VN:'越南',PH:'菲律宾'};
const channels=['TikTok','Shopee'];
const key=(site,sku)=>JSON.stringify([site,sku]);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const quantities=['total','available','allocated','unavailable'];
export function validateWarehouseRules(warehouses,rules){
 if(!warehouses.length||!Array.isArray(rules)||rules.length!==warehouses.length)throw qianyiError(409,'请逐一核对当前全部仓库归属');
 const ids=new Set();
 return warehouses.map(w=>{
  const r=rules.find(r=>String(r.id)===String(w.id));
  if(!r||ids.has(String(w.id))||r.name!==w.name||r.site!==qianyiCountries[w.country]||!['shared','TikTok','Shopee'].includes(r.allocation))throw qianyiError(409,'仓库清单或国家归属变化，请重新核对');
  ids.add(String(w.id));return {id:String(w.id),name:w.name,site:r.site,allocation:r.allocation};
 });
}
// An explicit zero is evidence; a missing row/warehouse is not a zero balance.
export function aggregateQianyiStock(warehouses,inventory,rules,catalog){
 const verified=validateWarehouseRules(warehouses,rules),byId=new Map(verified.map(r=>[r.id,r])),match=qianyiSkuMatcher(catalog),pools=new Map(),unmatched=[],seen=new Set();
 for(const r of inventory){
  const w=byId.get(String(r.warehouseId));
  if(!w||w.name!==r.warehouse)throw qianyiError(409,'库存返回仓库与核准清单不一致');
  if(quantities.some(k=>!Number.isSafeInteger(r[k])||r[k]<0)||r.total!==r.available+r.allocated+r.unavailable)throw qianyiError(409,'千易库存数量结构异常，本次未覆盖');
  const m=match(r.sku);
  if(!m.sku){if(r.total)unmatched.push({warehouse:w.name,site:w.site,sourceSku:r.sku,total:r.total,available:r.available});continue;}
  const identity=key(w.id,m.sku);
  if(seen.has(identity))throw qianyiError(409,'同仓 SKU 出现重复或多个源编码，请核对后同步');seen.add(identity);
  const k=key(w.site,m.sku);if(!pools.has(k))pools.set(k,{site:w.site,sku:m.sku,total:0,available:0,allocated:0,unavailable:0,shared:0,TikTok:0,Shopee:0});
  const p=pools.get(k);for(const field of quantities)p[field]+=r[field];p[w.allocation]+=r.available;
  if(quantities.some(k=>!Number.isSafeInteger(p[k])))throw qianyiError(409,'库存数量超出安全范围');
 }
 return {pools:[...pools.values()],unmatched};
}
export function createQianyiStock({db,now=()=>new Date()}){
 const all=(sql,...args)=>db.prepare(sql).all(...args),one=(sql,...args)=>db.prepare(sql).get(...args);
 const cursor=()=>one('SELECT COALESCE(MAX(rowid),0) n FROM inventory_movements').n;
 function source({allowStale=false}={}){
  const snapshot=one("SELECT * FROM qianyi_snapshots WHERE kind='inventory' AND scope='all'"),warehouses=one("SELECT * FROM qianyi_snapshots WHERE kind='warehouses' AND scope='all'");
  if(!snapshot||!warehouses||snapshot.run_id!==warehouses.run_id)throw qianyiError(409,'请先完整读取仓库和库存');
  if(!allowStale&&now().getTime()-Date.parse(snapshot.fetched_at)>3600000)throw qianyiError(409,'库存快照已超过1小时，请重新读取');
  const read=one('SELECT movement_cursor FROM qianyi_stock_reads WHERE run_id=?',snapshot.run_id);
  if(!read)throw qianyiError(409,'请重新读取库存以核对本地出入库时序');
  return {snapshot,readCursor:read.movement_cursor,warehouses:JSON.parse(warehouses.payload_json),inventory:JSON.parse(snapshot.payload_json)};
 }
 function preview({readCursor,rules,acknowledged,allowStale=false}={}){
  const s=source({allowStale}),setting=one('SELECT * FROM qianyi_settings WHERE id=1'),catalog=all('SELECT sku,name FROM sku_settings');
  readCursor??=s.readCursor;
  rules=rules||JSON.parse(setting.warehouse_rules_json);
  const excluded=new Set(JSON.parse(setting.excluded_skus_json)),included=s.inventory.filter(r=>!excluded.has(r.sku));
  const grouped=aggregateQianyiStock(s.warehouses,included,rules,catalog),old=all('SELECT * FROM qianyi_stock_pools'),map=new Map(old.map(p=>[key(p.site,p.sku),p]));
  const balances=all("SELECT * FROM inventory_balances WHERE channel IN ('TikTok','Shopee')"),byBalance=new Map(balances.map(b=>[key(b.site,b.sku)+b.channel,b]));
  const moves=all('SELECT rowid cursor,* FROM inventory_movements ORDER BY rowid'),recent=new Date(now().getTime()-7*86400000).toISOString();
  const byMoves=new Map();for(const m of moves){const k=key(m.site,m.sku);if(!byMoves.has(k))byMoves.set(k,[]);byMoves.get(k).push(m);}
  const periodStatus=new Map(all('SELECT month,status FROM finance_period_events ORDER BY revision').map(r=>[r.month,r.status]));
  const pools=grouped.pools.map(p=>{
   const previous=map.get(key(p.site,p.sku)),local=channels.map(ch=>byBalance.get(key(p.site,p.sku)+ch)||{qty:0,reserved_qty:0,pending_shelf_qty:0,quarantine_qty:0}),relevant=(byMoves.get(key(p.site,p.sku))||[]).filter(m=>channels.includes(m.channel)),issues=[];
   if(periodStatus.get(qianyiDate(now(),p.site).slice(0,7))==='closed')issues.push('当前月份已关账，库存待财务复核');
   const transfers=relevant.filter(m=>m.reference_type==='渠道库存调拨');
   const offset=transfers.filter(m=>m.channel==='TikTok').reduce((n,m)=>n+m.qty_delta,0);
   if(transfers.reduce((n,m)=>n+m.qty_delta,0)!==0)issues.push('渠道调拨记录不平衡');
   const tk=p.TikTok+Math.ceil(p.shared/2)+offset,sh=p.available-tk;
   if(tk<0||sh<0)issues.push('手动调拨份额超出当前可用量，请核对分配');
   const minimum=previous?.movement_cursor??relevant.filter(m=>m.created_at<recent).reduce((n,m)=>Math.max(n,m.cursor),0),ack=acknowledged?.site===p.site&&acknowledged?.sku===p.sku;
   const pending=relevant.filter(m=>m.qty_delta!==0&&m.cursor>minimum&&(previous||m.created_at>=recent)&&!['千易实物库存','渠道库存调拨','销售导入','千易销售同步','销售冲销'].includes(m.reference_type));
   // A remote request is not an atomic warehouse snapshot. Local movements that
   // occurred during the request always require reconciliation, including a review.
   const raced=relevant.filter(m=>m.cursor>readCursor&&m.qty_delta!==0&&!['渠道库存调拨','千易实物库存'].includes(m.reference_type));
   if(pending.length&&!ack||raced.length)issues.push('本地出入库待千易对账');
   if(local.some(b=>b.pending_shelf_qty||b.quarantine_qty))issues.push('待上架或隔离数量需核对，未合并覆盖');
   if(local.some((b,i)=>b.reserved_qty<0||b.reserved_qty>[tk,sh][i]))issues.push('分配量不足以覆盖已锁库存');
   const result={...p,tiktokQty:tk,shopeeQty:sh,local:local.map((b,i)=>({channel:channels[i],qty:b.qty,reserved:b.reserved_qty})),pending:pending.map(m=>({id:m.id,type:m.movement_type,reference:m.reference_id,qty:m.qty_delta,at:m.created_at})),issue:issues.join('；'),status:issues.length?'review':'ready',cursor:readCursor,baselineCursor:minimum};
   return result;
  });
  const keys=new Set(pools.map(p=>key(p.site,p.sku)));
  const missing=new Map(old.map(p=>[key(p.site,p.sku),p]));
  for(const b of balances)if(!missing.has(key(b.site,b.sku))&&rules.some(r=>r.site===b.site))missing.set(key(b.site,b.sku),{site:b.site,sku:b.sku,total:0,available:0,allocated:0,unavailable:0,tiktok_qty:0,shopee_qty:0,movement_cursor:0});
  for(const p of missing.values())if(!keys.has(key(p.site,p.sku))&&!excluded.has(p.sku))pools.push({...p,tiktokQty:p.tiktok_qty,shopeeQty:p.shopee_qty,status:'review',issue:'本次源数据缺少该 SKU；保留上次余额',local:[],pending:[],cursor:p.movement_cursor,missing:true});
  return {stale:now().getTime()-Date.parse(s.snapshot.fetched_at)>3600000,runId:s.snapshot.run_id,fetchedAt:s.snapshot.fetched_at,readCursor,pools,unmatched:grouped.unmatched,excludedSkus:[...excluded],token:hash({run:s.snapshot.run_id,readCursor,version:setting.version,pools,rules})};
 }
 function apply(actor,{readCursor,only,token,evidence}={}){
  db.exec('BEGIN IMMEDIATE');try{
   const acknowledged=only&&evidence?only:undefined,p=preview({readCursor,acknowledged});
   readCursor=p.readCursor;
   if(token){const shown=preview({readCursor});if(shown.token!==token)throw qianyiError(409,'库存或单据已变化，请刷新后核对');}
   if(only&&(!evidence||evidence.trim().length<5))throw qianyiError(400,'请填写千易对应出入库单号及核对说明');
   if(only&&!p.pools.some(r=>r.site===only.site&&r.sku===only.sku))throw qianyiError(404,'库存核对项不存在');
   const at=now().toISOString(),changes=[];
   for(const r of p.pools){
    if(only&&(r.site!==only.site||r.sku!==only.sku))continue;
    const previous=one('SELECT * FROM qianyi_stock_pools WHERE site=? AND sku=?',r.site,r.sku);
    if(only&&r.status!=='ready')throw qianyiError(409,r.issue);
    if(r.status==='ready'){
     const name=one('SELECT name FROM sku_settings WHERE sku=?',r.sku)?.name||'';
     for(const [i,channel]of channels.entries()){
      const before=r.local[i].qty,after=[r.tiktokQty,r.shopeeQty][i];
      db.prepare('INSERT INTO inventory_balances(site,channel,sku,name,qty,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(site,channel,sku) DO UPDATE SET qty=excluded.qty,updated_at=excluded.updated_at').run(r.site,channel,r.sku,name,after,at);
      if(before!==after)db.prepare('INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),r.site,channel,r.sku,name,'千易库存对齐',after-before,after,'千易实物库存',p.runId,'按千易可用量分配；已锁份额保留',actor.id,at);
     }
     changes.push({site:r.site,sku:r.sku,from:r.local.map(b=>b.qty),to:[r.tiktokQty,r.shopeeQty]});
    }
    db.prepare('INSERT INTO qianyi_stock_pools VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(site,sku) DO UPDATE SET total=excluded.total,available=excluded.available,allocated=excluded.allocated,unavailable=excluded.unavailable,tiktok_qty=excluded.tiktok_qty,shopee_qty=excluded.shopee_qty,movement_cursor=excluded.movement_cursor,snapshot_run_id=excluded.snapshot_run_id,applied_at=excluded.applied_at,external_allocated=excluded.external_allocated,external_unavailable=excluded.external_unavailable,status=excluded.status,issue=excluded.issue').run(r.site,r.sku,r.total,r.available,r.allocated,r.unavailable,r.tiktokQty,r.shopeeQty,r.status==='ready'?readCursor:previous?.movement_cursor??r.baselineCursor??0,p.runId,r.status==='ready'?at:previous?.applied_at||'',r.status==='ready'?r.allocated:previous?.external_allocated||0,r.status==='ready'?r.unavailable:previous?.external_unavailable||0,r.status,r.issue);
   }
   if(only)db.prepare('INSERT INTO qianyi_stock_confirmations VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),only.site,only.sku,p.runId,readCursor,evidence.trim().slice(0,1000),actor.id,at);
   db.prepare('INSERT INTO audit_logs VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),'千易库存份额对齐','qianyi_connector',p.runId,JSON.stringify({changes,review:p.pools.filter(p=>p.status==='review').length,unmatched:p.unmatched.length,confirmation:only||null}),actor.id,actor.name,at);
   db.exec('COMMIT');return p;
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 function status(){
  const setting=one('SELECT * FROM qianyi_settings WHERE id=1'),warehouses=JSON.parse(one("SELECT payload_json FROM qianyi_snapshots WHERE kind='warehouses' AND scope='all'")?.payload_json||'[]').map(w=>({...w,site:qianyiCountries[w.country]||''}));
  const pools=all('SELECT * FROM qianyi_stock_pools ORDER BY status DESC,site,sku');
  let plan=null,error='';if(setting.stock_source==='qianyi')try{plan=preview({allowStale:true});}catch(e){error=e.status?e.message:'库存核对暂不可用';}
  return {source:setting.stock_source,warehouses,rules:JSON.parse(setting.warehouse_rules_json),pools,plan,error};
 }
 return {cursor,preview,apply,status,source};
}
