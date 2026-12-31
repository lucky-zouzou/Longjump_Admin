import {sourceRequest,sourcePage,sourceStatus,syncSources} from './qianyi-sources.mjs';
import {approvedOwner,ownershipCalendar} from '../lib/sales-ownership.mjs';
import {attributedSales,salesAccessQueries,salesAccessDays} from '../lib/sales-shop-scope.mjs';
import {salesMoneySql} from '../lib/sales-money-quality.mjs';
import {amountHistory} from './qianyi-amount-history.mjs';
import {traceSalesAmounts} from './qianyi-sales-amounts.mjs';
import {dailyInbox,dailyReviewService} from './qianyi-daily-review.mjs';
import {lastRecheck,recheckQueue,runDailyRecheck} from './qianyi-daily-recheck.mjs';
import {persistDayEvidence,persistFinancialEvidence,refreshCase,evidenceHash} from './erp-evidence.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {createQianyiClient,readQianyiCredentials,qianyiError} from './qianyi-client.mjs';
import {qianyiDate,qianyiShops,qianyiDayGroups,sanitizeQianyiOrder,sanitizeQianyiReturn,sanitizeQianyiSettlement} from '../lib/qianyi-model.mjs';
import {saveOutboundRef,saveWarehouseAlias} from './qianyi-outbound-refs.mjs';
import {readInboundReferences,recheckInboundHistory} from './qianyi-inbound.mjs';
import {readOutboundHistory,verifyLogWindows} from './qianyi-log-history.mjs';
import {localOutbound,persistInventoryLogs} from './qianyi-outbound.mjs';
import {createQianyiStock,validateWarehouseRules,warehouseRuleReview} from './qianyi-stock.mjs';
import {qianyiSkuMatcher,resolveQianyiRows,qianyiMatchingReport} from '../lib/qianyi-matching.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const shift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const validDate=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const pick=(x,keys)=>Object.fromEntries(keys.filter(k=>x[k]!==undefined).map(k=>[k,x[k]]));
export function createQianyiSync({db,client,credentials=readQianyiCredentials,now=()=>new Date()}={}){
 let running=false;
 const stock=createQianyiStock({db,now});
 const iso=()=>now().toISOString();
 function actor(a,write=false){
  let u=db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(a?.id||'');
  if(u?.role==='运营'&&a.businessWorkspace){if(!db.prepare("SELECT 1 FROM operator_business_users WHERE id=? AND active=1 AND role='运营' AND site=? AND channel=?").get(u.id,a.site,a.channel))throw qianyiError(403,'国家工作区未授权');u={...u,site:a.site,channel:a.channel};}
  if(!u||write&&u.role!=='管理员'||!['管理员','财务','运营','运营主管'].includes(u.role))throw qianyiError(403,'当前岗位不可访问千易数据');
  if(u.role==='财务'&&db.prepare('SELECT mode FROM finance_access_modes WHERE user_id=?').get(u.id)?.mode==='scoped')throw qianyiError(403,'当前财务账号没有总部数据权限');return u;
 }
 const settings=()=>db.prepare('SELECT * FROM qianyi_settings WHERE id=1').get();
 const audit=(u,action,details)=>db.prepare('INSERT INTO audit_logs VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),action,'qianyi_connector','qianyi',JSON.stringify(details),u.id,u.name,iso());
 function configure(a,input){const u=actor(a,true),s=settings();if(running)throw qianyiError(409,'同步正在进行，请完成后调整');
  if(Number(input.version)!==s.version)throw qianyiError(409,'配置已更新，请刷新');
  if(typeof input.syncEnabled!=='boolean'||typeof input.importEnabled!=='boolean')throw qianyiError(400,'同步开关无效');
  const start=String(input.startDate||'');if(input.importEnabled&&(!validDate(start)||start<shift(qianyiDate(now()),-90)||start>shift(qianyiDate(now()),1)))throw qianyiError(400,'请选择近90天至明天的接管日期');
  if(input.importEnabled&&input.confirmed!==true)throw qianyiError(400,'请确认销售接管日期和库存规则');
  const stockSource=input.stockSource??s.stock_source;
  if(!['local','qianyi'].includes(stockSource)||s.stock_source==='qianyi'&&stockSource!=='qianyi')throw qianyiError(400,'库存已由千易接管，请先核对交接再更换来源');
  const excluded=input.excludedSkus??JSON.parse(s.excluded_skus_json);
  if(!Array.isArray(excluded)||excluded.length>100||excluded.some(x=>typeof x!=='string'||!x.trim()||x.length>150))throw qianyiError(400,'排除编码格式无效');
  const excludedSkus=[...new Set(excluded.map(x=>x.trim()))];
  let rules=JSON.parse(s.warehouse_rules_json);
  if(stockSource==='qianyi'){if(input.confirmed!==true)throw qianyiError(400,'请确认仓库及份额分配规则');rules=validateWarehouseRules(stock.source().warehouses,input.warehouseRules||rules);}
  db.exec('BEGIN IMMEDIATE');try{db.prepare('UPDATE qianyi_settings SET sync_enabled=?,import_enabled=?,start_date=?,actor_id=?,updated_at=?,version=version+1,stock_source=?,warehouse_rules_json=?,excluded_skus_json=? WHERE id=1').run(+input.syncEnabled,+input.importEnabled,start,u.id,iso(),stockSource,JSON.stringify(rules),JSON.stringify(excludedSkus));audit(u,'设置千易销售同步',{syncEnabled:input.syncEnabled,importEnabled:input.importEnabled,startDate:start,stockSource,warehouseRules:rules,excludedSkus});db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return status(u);
 }
 const groupHash=g=>hash({rows:g.rows,shops:g.shopIds,orders:g.orderCount,lines:(g.lines||[]).map(line=>Object.fromEntries(Object.entries(line).filter(([key])=>key!=='factId')))});
 const save=(kind,scope,from,to,payload,runId)=>db.prepare('INSERT INTO qianyi_snapshots VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(kind,scope) DO UPDATE SET from_date=excluded.from_date,to_date=excluded.to_date,payload_json=excluded.payload_json,count=excluded.count,fetched_at=excluded.fetched_at,run_id=excluded.run_id').run(kind,scope,from,to,JSON.stringify(payload),payload.length,iso(),runId);
 function acceptSales(u,g,importId,fingerprint,evidence){
  const revision=db.prepare('SELECT COALESCE(MAX(revision),0)+1 revision FROM erp_sales_acceptances WHERE business_date=? AND site=? AND channel=?').get(g.date,g.site,g.channel).revision;
  db.prepare('INSERT INTO erp_sales_acceptances VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),g.date,g.site,g.channel,revision,fingerprint,importId,JSON.stringify((g.lines||[]).map(l=>l.factId)),u.id,evidence,iso());
 }
 function writeDaily(u,g,s,match,fingerprint,resolved,revisionId,evidence,totals){
   const id='qysale_'+randomUUID(),at=iso(),qty=g.rows.reduce((s,r)=>s+r.qty,0),source=`QIANYI:${g.date}:${g.site}:${g.channel}`;
   db.prepare('INSERT INTO sales_imports(id,import_key,business_date,site,channel,file_name,source_batch_ref,row_count,total_qty,actor_id,created_at,report_kind,inventory_effect) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,revisionId?source+'|'+revisionId:source,g.date,g.site,g.channel,'千易 ERP · 实际发货日报',source,g.rows.length,qty,u.id,at,qty?'complete':'zero',s.stock_source==='qianyi'?'external':'deduct');
   for(const r of g.rows){const saleId=randomUUID();db.prepare('INSERT INTO sales_records(id,import_id,business_date,site,channel,sku,qty,unit_price,amount,source_ref,actor_id,created_at,currency,reported_amount,ad_cost) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)').run(saleId,id,g.date,g.site,g.channel,r.sku,r.qty,r.amount===null?0:r.amount/r.qty,r.amount??0,source,u.id,at,r.currency,r.amount);
    for(const line of g.lines||[])if(line.factId&&match(line.sku).sku===r.sku&&line.currency===r.currency)db.prepare('INSERT OR IGNORE INTO erp_sale_links VALUES(?,?,?)').run(line.factId,saleId,at);
   }
   if(s.stock_source!=='qianyi')for(const[sku,n]of totals){db.prepare('UPDATE inventory_balances SET qty=qty-?,updated_at=? WHERE site=? AND channel=? AND sku=?').run(n,at,g.site,g.channel,sku);db.prepare("INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) SELECT ?,site,channel,sku,name,'销售出库',-?,qty,'千易销售同步',?,'按实际发货日同步；不覆盖仓库库存',?,? FROM inventory_balances WHERE site=? AND channel=? AND sku=?").run(randomUUID(),n,id,u.id,at,g.site,g.channel,sku);}
   acceptSales(u,g,id,fingerprint,evidence||'自动同步逐行唯一匹配并通过完整性校验');db.prepare("INSERT INTO qianyi_sales_batches VALUES(?,?,?,?,?,'imported','',?) ON CONFLICT(business_date,site,channel) DO UPDATE SET import_id=excluded.import_id,fingerprint=excluded.fingerprint,status='imported',issue='',updated_at=excluded.updated_at").run(g.date,g.site,g.channel,id,fingerprint,at);audit(u,'千易销售日报入账',{date:g.date,site:g.site,channel:g.channel,importId:id,qty,fingerprint,inventorySource:s.stock_source,skuMappings:resolved.mappings});
   return id;
 }
 const review=dailyReviewService({db,settings,iso,groupHash,actor,running:()=>running,audit,writeDaily});
 function dailyReview(a,p){return review(a,p)||status(a);}
 function materialize(u,g,s,match){
  const fingerprint=groupHash(g),existing=db.prepare('SELECT * FROM qianyi_sales_batches WHERE business_date=? AND site=? AND channel=?').get(g.date,g.site,g.channel);
  const record=(state,issue='',importId=existing?.import_id||null)=>db.prepare('INSERT INTO qianyi_sales_batches VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(business_date,site,channel) DO UPDATE SET import_id=excluded.import_id,fingerprint=excluded.fingerprint,status=excluded.status,issue=excluded.issue,updated_at=excluded.updated_at').run(g.date,g.site,g.channel,importId,fingerprint,state,issue,iso());
  if(existing?.import_id){const imported=db.prepare('SELECT reversed_at FROM sales_imports WHERE id=?').get(existing.import_id);
   if(!imported||imported.reversed_at){record('review','自动日报已冲销，请比对来源并申请版本替代');return;}
   if(existing.fingerprint!==fingerprint||g.issues.length){
    // Keep the ORIGINAL fingerprint: repeated sync must never silently clear an unresolved revision.
    db.prepare('UPDATE qianyi_sales_batches SET status=?,issue=?,updated_at=? WHERE business_date=? AND site=? AND channel=?').run('review','千易源单已变更，请核对已入账日报，未自动回补库存',iso(),g.date,g.site,g.channel);return;
   }record('imported');return;
  }
  if(g.issues.length){record('review',g.issues.join('；').slice(0,1000));return;}
  const resolved=resolveQianyiRows(g.rows,match),unmatched=resolved.unresolved;
  if(unmatched.length){record('review',`${unmatched.length} 个 SKU 未唯一匹配：${unmatched.slice(0,5).map(r=>r.sourceSku).join('、')}；查看 SKU 对照`);return;}
  // Preserve the source fingerprint and snapshot; write only canonical local codes.
  g={...g,rows:resolved.rows};
  if(!s.import_enabled||g.date<s.start_date){record('preview','尚未进入自动接管期间');return;}
  if(g.date>=qianyiDate(now(),g.site)){record('preview','当地当天尚未结束');return;}
  db.exec('BEGIN IMMEDIATE');try{
   if(db.prepare('SELECT status FROM finance_period_events WHERE month=? ORDER BY revision DESC LIMIT 1').get(g.date.slice(0,7))?.status==='closed'){record('review','该月份已关账，请财务复核后处理');db.exec('COMMIT');return;}
   if(db.prepare("SELECT 1 FROM sales_imports WHERE site=? AND channel=? AND business_date=? AND reversed_at IS NULL AND report_kind<>'cost' LIMIT 1").get(g.site,g.channel,g.date)){record('review','这一天已有手工或其他来源日报，已阻止重复计销和扣库存');db.exec('COMMIT');return;}
   const totals=new Map();for(const r of g.rows)totals.set(r.sku,(totals.get(r.sku)||0)+r.qty);
   for(const[sku,qty]of totals){
    if(!db.prepare('SELECT 1 FROM sku_settings WHERE sku=?').get(sku)){record('review',`SKU 未匹配：${sku}`);db.exec('COMMIT');return;}
    const b=db.prepare('SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?').get(g.site,g.channel,sku);
    if(s.stock_source!=='qianyi'&&(!b||b.qty<qty)){record('review',`库存基准待核对：${sku}；未重复导入或覆盖库存`);db.exec('COMMIT');return;}
   }
   writeDaily(u,g,s,match,fingerprint,resolved,null,null,totals);db.exec('COMMIT');
  }catch{db.exec('ROLLBACK');record('review','销售写入未完成，请检查库存基准日期或维护状态；整批未入账');}
 }
 function mapWarehouse(a,input){
  const u=actor(a,true);
  if(running)throw qianyiError(409,'同步中，请稍后再调整仓库映射');
  db.exec('BEGIN IMMEDIATE');
  try{
   if(db.prepare("SELECT 1 FROM qianyi_runs WHERE status='running'").get())throw qianyiError(409,'已有千易同步正在运行');
   audit(u,'千易出库仓库映射',saveWarehouseAlias(db,input,u,iso()));
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return status(u);
 }
 function recheckDaily(a,automatic=false){return sync(a,{recheckOnly:true,automatic});}
 function sourceDetails(a,params){
  const u=actor(a);
  if(!['管理员','财务'].includes(u.role))throw qianyiError(403,'仅总部财务或管理员可查看来源明细');
  return sourcePage(db,params);
 }
 async function sync(a,{date,days=1,stockOnly=false,outboundLink=null,recheckOnly=false,automatic=false,sourceOnly=false,withSources=false,request}={}){
  const u=actor(a,true);if(running)throw qianyiError(409,'已有千易同步正在运行');
  date=date||shift(qianyiDate(now()),-1);if(!validDate(date)||date>=qianyiDate(now())||date<shift(qianyiDate(now()),-90))throw qianyiError(400,'同步日期请选择昨天或近90天内的完整日期');
  if(sourceOnly){
   if(stockOnly||outboundLink||recheckOnly||![1,7].includes(days))throw qianyiError(400,'来源同步参数无效');
   if(!client&&!credentials())throw qianyiError(503,'请配置千易服务端凭据');
   request=sourceRequest(request||{});
  }
  if(stockOnly&&settings().stock_source!=='qianyi')throw qianyiError(409,'请先配置千易库存接管');
  const s=settings();
  if(recheckOnly&&(!s.import_enabled||s.stock_source!=='qianyi'||!s.start_date))throw qianyiError(409,'请先开启销售接管并确认千易库存来源');
  const queue=recheckOnly?recheckQueue(db,s,iso(),automatic):[];
  if(recheckOnly&&!queue.length)return automatic?null:status(u);
  const c=client||createQianyiClient(credentials()),runId=randomUUID();
  // Recover abandoned runs after a process crash. No automatic replay of partial sales writes.
  db.prepare("UPDATE qianyi_runs SET status='interrupted',finished_at=? WHERE status='running' AND started_at<?").run(iso(),new Date(now().getTime()-2*3600000).toISOString());
  // Reserve the sync slot and record the new lookup key atomically, before I/O.
  db.exec('BEGIN IMMEDIATE');
  try{
   if(db.prepare("SELECT 1 FROM qianyi_runs WHERE status='running'").get())throw qianyiError(409,'已有千易同步正在运行');
   if(outboundLink){
    if(!stockOnly||(!client&&!credentials()))throw qianyiError(409,'请配置千易并使用库存与出库刷新');
    audit(u,'补录千易出库关联线索',saveOutboundRef(db,outboundLink,u,iso(),localOutbound(db)));
   }
   db.prepare('INSERT INTO qianyi_runs(id,status,actor_id,started_at,summary_json) VALUES(?,?,?,?,?)').run(runId,'running',u.id,iso(),recheckOnly?'{"recheckOnly":true}':sourceOnly?'{"sourceOnly":true}':'{}');
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  running=true;
  const cache={};
  const summary={date,stockOnly,counts:{},errors:[],...(sourceOnly?{sourceOnly:true}:{}),...(recheckOnly?{recheckOnly,automatic}:{})};
  const failure=(resource,e)=>summary.errors.push({resource,code:e.code||'SOURCE_INVALID',message:e.status?e.message:'源数据需要核对，本次结果未覆盖'});
  const step=async(name,fn)=>{try{await fn();}catch(e){failure(name,e);}};
  try{
   if(recheckOnly){
    const validate=()=>{
     actor(u,true);
     const current=settings();
     if(current.version!==s.version||current.start_date!==s.start_date||!current.import_enabled||current.stock_source!=='qianyi'||
       automatic&&(!current.sync_enabled||current.actor_id!==u.id)||
       !db.prepare("SELECT 1 FROM qianyi_runs WHERE status='running' AND id=?").get(runId))
      throw qianyiError(409,'同步配置或任务状态变化，请重新核对');
    };
    const result=await runDailyRecheck({db,c,queue,iso,s,runId,u,groupHash,save,validate,acceptSales,audit});
    summary.dailyRecheck=result;
    if(result.errors)failure('dailyRecheck',qianyiError(409,result.errors+' 组重读未完成，请查看核对结果'));
    db.prepare('UPDATE qianyi_runs SET status=?,finished_at=?,summary_json=? WHERE id=?').run(result.errors?'partial':'success',iso(),JSON.stringify(summary),runId);
    const {dates,checked,linked,remaining,errors}=result;
    audit(u,'千易发货日报重读核对',{runId,automatic,dates,checked,linked,remaining,errors});
    return automatic?result:status(u);
   }
   if(!sourceOnly){
   // An inventory retry must never replay a sale, return, or settlement.
   // A shop read failure also need not block physical stock for ERP warehouses.
   if(!stockOnly)await step('shops',async()=>{
   cache.shops=await c.list('QUERY_SHOP_LIST');
   const shops=qianyiShops(cache.shops);
   if(!shops.some(x=>x.active))throw qianyiError(409,'未找到五国在用 TikTok / Shopee 店铺','NO_SHOPS');
   db.exec('BEGIN IMMEDIATE');try{db.prepare('UPDATE qianyi_shops SET active=0').run();for(const x of shops)db.prepare('INSERT INTO qianyi_shops VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,site=excluded.site,channel=excluded.channel,currency=excluded.currency,active=excluded.active,auth_status=excluded.auth_status,seen_at=excluded.seen_at').run(x.id,x.name,x.site,x.channel,x.currency,x.active,x.auth_status,iso());db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
   const active=shops.filter(x=>x.active),ids=active.map(x=>Number(x.id));summary.counts.shops=active.length;
   let amountWindow;
   await step('orders',async()=>{
    // Wide query avoids assuming the ERP server's string-date timezone. Filter actual epoch times per site below.
    const count=days===7?7:1,fromDay=shift(date,1-count);
    const rows=(await c.orders({shopIdList:ids,shippingTimeFrom:shift(fromDay,-1)+' 00:00:00',shippingTimeTo:shift(date,1)+' 23:59:59',orderTag:0})).map(sanitizeQianyiOrder);
    const groups=[];for(let i=0;i<count;i++){const day=shift(date,-i),directory=db.prepare('SELECT payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC LIMIT 1').get(day);
     const approved=directory?JSON.parse(directory.payload_json).filter(x=>x.operating).map(x=>x.id):null;
     const selected=shops.filter(x=>x.active&&(!approved||approved.includes(x.id)));
     if(rows.some(r=>!shops.some(s=>s.id===String(r.shopId))))throw qianyiError(409,'源订单店铺无法匹配，请重新读取店铺目录');
     const daily=qianyiDayGroups(rows.filter(r=>selected.some(s=>s.id===String(r.shopId))),selected,day,JSON.parse(s.excluded_skus_json));for(const g of daily)g.sourceFingerprint=groupHash(g);groups.push(...daily);save('daily',day,day,day,daily,runId);}
    cache.orders=rows;save('orders','latest',fromDay,date,rows,runId);summary.counts.orders=groups.reduce((n,g)=>n+g.orderCount,0);
    // Read permissions and settings again after slow remote calls.
    const currentActor=actor(u,true),current=settings();if(current.version!==s.version)throw qianyiError(409,'同步期间配置发生变化，请重新同步','CONFIG_CHANGED');
    const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all());
    // Consume the verified opening balance chronologically, including retry runs.
    for(const g of groups.sort((a,b)=>a.date.localeCompare(b.date))){
     db.exec('BEGIN IMMEDIATE');try{persistDayEvidence(db,g,runId,iso());db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
     materialize(currentActor,g,current,match);
     const b=db.prepare('SELECT * FROM qianyi_sales_batches WHERE business_date=? AND site=? AND channel=?').get(g.date,g.site,g.channel);
     refreshCase(db,{key:JSON.stringify(['daily',g.date,g.site,g.channel]),kind:'daily',scope:{date:g.date,site:g.site,channel:g.channel},sourceVersion:groupHash(g),issue:b.status==='review'?b.issue:'',at:iso()});
    }
    amountWindow={orders:rows,groups,match,fromDay};
   });
   const from=shift(date,-29),to=date;
   for(const channel of ['TikTok','Shopee'])await step(channel+'Settlement',async()=>{
    const selected=active.filter(x=>x.channel===channel);if(!selected.length)return;
    const raw=await c.list(channel==='TikTok'?'QUERY_TIKTOK_TRANSACTION_DETAIL_LIST':'QUERY_SHOPEE_TRANSACTION_DETAIL_LIST',{shopIdList:selected.map(s=>Number(s.id)),payoutTimeFrom:from,payoutTimeTo:to,...(channel==='Shopee'?{type:1}:{})});
    if(raw.some(r=>!selected.some(s=>s.id===String(r.shopId))))throw qianyiError(502,'结算返回了范围外店铺','UNEXPECTED_SHOP');
    const rows=raw.map(sanitizeQianyiSettlement);db.exec('BEGIN IMMEDIATE');try{save('settlement',channel,from,to,rows,runId);persistFinancialEvidence(db,'settlement',rows,selected,runId,iso());db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}summary.counts[channel+'Settlement']=rows.length;
   });
   await step('returns',async()=>{const rows=(await c.list('QUERY_RETURN_ORDER_LIST',{shopIdList:ids,updateTimeFrom:from,updateTimeTo:to,withoutType:true})).map(sanitizeQianyiReturn);db.exec('BEGIN IMMEDIATE');try{save('returns','all',from,to,rows,runId);persistFinancialEvidence(db,'return',rows,active,runId,iso());db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}summary.counts.returns=rows.length;});
   // This projection never invokes writeDaily. Re-read a single older day
   // per scheduled sync, and only use complete order/return/transaction reads.
   if(amountWindow&&s.import_enabled&&!summary.errors.some(e=>['orders','returns'].includes(e.resource))){
    // A failed feed cannot supply evidence for its own platform, and must
    // not prevent an independent shop on the other platform being checked.
    const available=row=>!summary.errors.some(e=>e.resource===row.channel+'Settlement');
    const amountShops=shops.filter(available);
    amountWindow.groups=amountWindow.groups.filter(available);
    const {match,fromDay}=amountWindow;
    let history=null;
    if(days===7)await step('amountHistory',async()=>{
     history=await amountHistory({db,c,shops:amountShops,settings:s,fromDay,today:now(),match});
    });
    await step('salesAmounts',async()=>{
     actor(u,true);
     if(settings().version!==s.version)throw qianyiError(409,'同步配置已变更，金额核对已暂停');
     db.exec('BEGIN IMMEDIATE');
     try{
      const result=traceSalesAmounts(db,{windows:history?[amountWindow,history]:[amountWindow],shops,match,runId,fromDay:s.start_date});
      if(history)save('amount_scan',history.date,history.date,history.date,[],runId);
      db.exec('COMMIT');
      summary.counts.amountCheckedQty=result.qty;
      summary.counts.amountRecoveredQty=result.recovered;
     }catch(e){db.exec('ROLLBACK');throw e;}
    });
   }
   await step('products',async()=>{const rows=(await c.list('QUERY_SIMPLE_LIST_SKU')).map(x=>pick(x,['sku','title','type','enable','purchaseCost','purchaseCostUnit','price','priceUnit']));save('products','all',date,date,rows,runId);summary.counts.products=rows.length;});
   });
   await step('inventory',async()=>{
    const warehouses=(await c.list('QUERY_WAREHOUSE_LIST')).filter(w=>w.status==='UNLOCK').map(x=>pick(x,['id','name','country','timezoneId','status']));
    cache.warehouses=warehouses;
    const external=s.stock_source==='qianyi';
    if(external&&!warehouses.length)throw qianyiError(409,'本次未读取到启用仓库，请核对仓库授权。','EMPTY_WAREHOUSES');
    // Do not publish a new warehouse list or release a movement against an old
    // physical reading while a different warehouse's request is still pending.
    const fromDay=shift(qianyiDate(now()),-30),toDay=shift(qianyiDate(now()),1);
    let logBatch=null;
    if(external)await step('inventoryLogs',async()=>{
     const logs=[];
     for(const w of warehouses)logs.push({w,rows:await c.list('QUERY_INVENTORY_LOG_LIST',{warehouseName:w.name,operateTimeFrom:fromDay+' 00:00:00',operateTimeTo:toDay+' 00:00:00',createTimeFrom:fromDay+' 00:00:00',createTimeTo:toDay+' 00:00:00',inventoryType:'AVAILABLE'})});
     logBatch={logs,fetchedAt:iso(),history:[]};
     // Read-only ASN access is separate from inventory-log access. Never hold
     // up the stock mirror or mark unrelated shipments as failed without it.
     try{logBatch.inbound=await readInboundReferences({c,logs,fromDay,toDay});}
     catch{summary.counts.inboundLookupUnavailable=1;}
     // Never release against a historical lookup alone. Re-read the physical
     // mirror after the log windows and apply both within one transaction.
     const targets=localOutbound(db).filter(s=>s.canLink&&!s.staleRef&&s.warehouseId&&(s.logDate||s.date)<fromDay);
     if(targets.length)await step('outboundHistory',async()=>{
      validateWarehouseRules(warehouses,JSON.parse(s.warehouse_rules_json));
      const history=await readOutboundHistory({db,c,warehouses,fromDay,today:now(),shipmentKey:outboundLink?.shipmentKey,
       shipments:targets.map(s=>({...s,shipmentKey:s.key,localHash:s.hash}))});
      logBatch.history=history.groups;
      logBatch.fetchedAt=iso();
      if(history.failed)throw qianyiError(409,history.failed+' 组历史流水未读完整，已保留关联线索，下次同步重试','HISTORY_INCOMPLETE');
     });
     try{
      validateWarehouseRules(warehouses,JSON.parse(s.warehouse_rules_json));
      logBatch.rechecked=await recheckInboundHistory({db,c,warehouses,fromDay,history:logBatch.history,logs});
      if(logBatch.rechecked.length)logBatch.fetchedAt=iso();
     }catch{summary.counts.inboundHistoryUnavailable=1;}
    });
    const readCursor=stock.cursor(),startedAt=iso(),rows=[];
    for(const w of warehouses)rows.push(...(await c.list('QUERY_SIMPLE_LIST_INVENTORY_V2',{warehouse:w.name,showEmpty:true,originCurrency:true,fillCostAndGoods:true})).map(x=>pick(x,['sku','skuName','warehouse','warehouseId','total','available','allocated','unavailable','shippingQuantity','totalCost','totalGoods','currency'])));
    db.exec('BEGIN IMMEDIATE');
    try{
     const current=actor(u,true);
     if(settings().version!==s.version)throw qianyiError(409,'配置发生变化，库存未覆盖');
     db.prepare('INSERT INTO qianyi_stock_reads VALUES(?,?,?)').run(runId,readCursor,startedAt);
     save('warehouses','all',date,date,warehouses,runId);
     save('inventory','all',date,date,rows,runId);
     let verified=external;
     if(external)try{validateWarehouseRules(warehouses,JSON.parse(s.warehouse_rules_json));}
     catch(e){
      // Keep the paired snapshot available for an administrator to confirm
      // the updated warehouse directory. A changed country's former total
      // may include a retired warehouse, so it cannot authorize a new hold.
      const {sites}=warehouseRuleReview(warehouses,JSON.parse(s.warehouse_rules_json));
      const suspend=db.prepare("UPDATE qianyi_physical_stock SET state='missing',checked_at=?,checked_run=? WHERE site=?");
      const checkedAt=iso();
      for(const site of sites)suspend.run(checkedAt,runId,site);
      verified=false;failure('inventory',qianyiError(409,e.message,'WAREHOUSE_REVIEW'));
     }
     if(verified&&logBatch){
      db.exec('SAVEPOINT inventory_logs');
      try{
       if(!verifyLogWindows(logBatch))throw qianyiError(409,'历史与近期流水编号冲突，保留待核对出库','LOG_WINDOW_CONFLICT');
       let count=0;
       for(const x of logBatch.logs)count+=persistInventoryLogs(db,x.rows,x.w,runId,logBatch.fetchedAt,{from:fromDay,to:toDay});
       let checked=0;
       for(const group of logBatch.history){
        db.exec('SAVEPOINT outbound_history');
        try{
         const n=persistInventoryLogs(db,group.rows,group.w,runId,logBatch.fetchedAt,group);
         for(const scope of group.scopes)save('inventoryLogScan',scope,group.from,group.to,[],runId);
         db.exec('RELEASE outbound_history');
         count+=n;checked+=group.scopes.length;
        }catch(error){
         db.exec('ROLLBACK TO outbound_history; RELEASE outbound_history');
         failure('outboundHistory',error);
        }
       }
       if(logBatch.rechecked?.length){
        db.exec('SAVEPOINT inbound_history');
        try{
         const renew=db.prepare('UPDATE qianyi_inventory_logs SET run_id=?,fetched_at=? WHERE source_key=? AND source_hash=? AND run_id=?');
         for(const l of logBatch.rechecked){
          if(renew.run(runId,logBatch.fetchedAt,l.source_key,l.source_hash,l.run_id).changes!==1)throw Error('changed');
         }
         db.exec('RELEASE inbound_history');
         summary.counts.historicalInbounds=logBatch.rechecked.length;
        }catch{
         db.exec('ROLLBACK TO inbound_history; RELEASE inbound_history');
         summary.counts.inboundHistoryUnavailable=1;
        }
       }
       if(logBatch.inbound)save('inventoryAsn','all',fromDay,toDay,logBatch.inbound,runId);
       save('inventoryLogs','status',fromDay,toDay,[{status:'available',count}],runId);
       db.exec('RELEASE inventory_logs');
       summary.counts.inventoryLogs=count;
       if(checked)summary.counts.historicalOutbounds=checked;
      }catch(e){
       db.exec('ROLLBACK TO inventory_logs; RELEASE inventory_logs');
       failure('inventoryLogs',e);
      }
     }
     if(verified){
      const result=stock.apply(current,{readCursor});
      for(const r of result.pools)refreshStockCase(r);
      summary.counts.stockAligned=result.pools.filter(r=>r.status==='ready').length;
      summary.counts.stockReview=result.pools.length-summary.counts.stockAligned;
     }
     db.exec('COMMIT');
     summary.counts.inventory=rows.length;
    }catch(e){
     db.exec('ROLLBACK');
     delete summary.counts.inventoryLogs;
     delete summary.counts.historicalOutbounds;
     delete summary.counts.historicalInbounds;
     throw e;
    }
   });
   }
   if(sourceOnly||withSources&&!stockOnly){
    const validate=()=>{
     actor(u,true);
     if(settings().version!==s.version||!db.prepare("SELECT 1 FROM qianyi_runs WHERE id=? AND status='running'").get(runId))
      throw qianyiError(409,'千易配置或任务已变更，本次来源读取停止','CONFIG_CHANGED');
    };
    const extra=await syncSources({db,c,save,runId,date,days,iso,validate,cache,request});
    summary.sources={read:extra.read,failed:extra.failed,skipped:extra.skipped};
    summary.errors.push(...extra.errors);
   }
   db.prepare('UPDATE qianyi_runs SET status=?,finished_at=?,summary_json=? WHERE id=?').run(summary.errors.length?'partial':'success',iso(),JSON.stringify(summary),runId);audit(u,'千易数据读取完成',summary);return status(u);
  }catch(e){db.prepare('UPDATE qianyi_runs SET status=?,finished_at=?,error_code=?,summary_json=? WHERE id=?').run('failed',iso(),e.code||'SYNC_FAILED',JSON.stringify(summary),runId);throw e;}finally{running=false;}
 }
 function refreshStockCase(r){
  // Hash the post-write quotas so the next identical read is a true no-op.
  const local=r.local.map((b,i)=>r.quotaQty&&!r.quotaBlocked?{...b,qty:r.quotaQty[i]}:b);
  refreshCase(db,{key:JSON.stringify(['stock',r.site,r.sku]),kind:'stock',scope:{site:r.site,sku:r.sku},
   sourceVersion:evidenceHash([r.site,r.sku,r.total,r.available,r.allocated,r.unavailable,r.tiktokQty,r.shopeeQty,local,r.pending,r.issue]),
   issue:r.status==='ready'?'':r.issue||'库存待核对',at:iso()});
 }
 function lastInventoryErrors(){
  const last=db.prepare("SELECT summary_json FROM qianyi_runs WHERE status IN('partial','success','failed') AND COALESCE(json_extract(summary_json,'$.recheckOnly'),0)=0 AND COALESCE(json_extract(summary_json,'$.sourceOnly'),0)=0 ORDER BY started_at DESC,rowid DESC LIMIT 1").get();
  const errors=JSON.parse(last?.summary_json||'{}').errors||[];
  return {history:errors.find(e=>e.resource==='outboundHistory'),logs:errors.find(e=>e.resource==='inventoryLogs'),inventory:errors.find(e=>e.resource==='inventory')};
 }
 function stockStatus(){
  const {logs,inventory,history}=lastInventoryErrors(),state=stock.status();
  const inventoryError=inventory?.code==='WAREHOUSE_REVIEW'&&state.plan?'仓库已核定，请点击「刷新库存与出库」读取最新库存。':inventory?.message||'';
  return {...state,historyError:history?.message||'',inventoryError,logError:logs?.message||'',logCode:logs?.code||'',
   logRead:db.prepare("SELECT fetched_at,run_id,from_date,to_date FROM qianyi_snapshots WHERE kind='inventoryLogs' AND scope='status'").get()||null};
 }
 function status(a,{summary=false}={}){const u=actor(a),admin=u.role==='管理员',finance=['管理员','财务'].includes(u.role),scope=x=>u.role!=='运营'||x.site===u.site&&x.channel===u.channel;
  const operator=u.role==='运营',canRequest=admin||u.role==='运营主管';
  const owned=operator?db.prepare('SELECT shop_id,updated_at FROM operator_shop_assignments WHERE user_id=?').all(u.id):[];
  const today=qianyiDate(now());
  const versions=operator?db.prepare('SELECT effective_date,payload_json FROM business_directory_versions WHERE effective_date<=? ORDER BY effective_date DESC,revision DESC'+(summary?' LIMIT 1':'')).all(today):[];
  const managed=operator&&(!!owned.length||!!versions.length||!!db.prepare('SELECT 1 FROM operator_shop_assignments a JOIN qianyi_shops s ON s.id=a.shop_id WHERE s.site=? AND s.channel=?').get(u.site,u.channel));
  const calendar=ownershipCalendar(versions),live=calendar(today);
  const clock=managed?db.prepare("SELECT version FROM operator_workspace_clock WHERE id='global'").get().version:null;
  const shopScope=x=>scope(x)&&(!managed||x.active&&(!live||approvedOwner(x,live.shops.get(x.id))===u.id)&&owned.some(o=>o.shop_id===x.id));
  // Collapsed connection cards need only connection/date status. Do not parse
  // ERP order, settlement and stock snapshots on every sales/finance page visit.
  const shops=db.prepare(summary?'SELECT id,site,channel,active FROM qianyi_shops ORDER BY site,channel,name':'SELECT * FROM qianyi_shops ORDER BY site,channel,name').all().filter(shopScope);
  // A poll may keep the existing detail only for the same actor, role and visible shop set.
  const scopeHash=hash([u.id,u.role,u.site,u.channel,!!managed,clock,versions[0]?.effective_date,shops.map(x=>[x.id,x.site,x.channel,x.active])]);
  if(summary){const config=settings();return {summary:true,scopeHash,finance,configured:!!credentials()||!!client,running,
   pendingReplacements:finance?db.prepare("SELECT count(*) n FROM qianyi_daily_replacements WHERE status='pending'").get().n:0,
   shops,
   daily:db.prepare("SELECT scope,fetched_at FROM qianyi_snapshots WHERE kind='daily' ORDER BY scope DESC LIMIT 1").all(),
   takeover:{enabled:!!config.import_enabled,startDate:config.start_date}};}
  const allowed=new Set(shops.map(x=>x.id));
  const batchWhere=u.role==='运营'?' WHERE site=? AND channel=?':'',batchArgs=u.role==='运营'?[u.site,u.channel]:[];
  const batches=db.prepare('SELECT * FROM qianyi_sales_batches'+batchWhere+' ORDER BY business_date DESC LIMIT 1000').all(...batchArgs)
   .filter(()=>!managed||allowed.size).map(b=>!managed?b:{...pick(b,['business_date','site','channel','status','updated_at']),issue:b.status==='review'?'源单待复核':''});
  const snapshotsByDay=db.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily' ORDER BY scope DESC LIMIT 7").all();
  // Managed workspaces only receive accepted lines attributed to them. A raw
  // provider snapshot can also contain a predecessor's or unaccepted orders.
  const byDay=new Map();
  if(managed&&shops.length&&snapshotsByDay.length){
   const from=snapshotsByDay.at(-1).scope,to=snapshotsByDay[0].scope;
   const stores=shops.map(s=>({...s,user_id:u.id,assigned_at:owned.find(o=>o.shop_id===s.id)?.updated_at}));
   const [sales,days]=salesAccessQueries(u,JSON.stringify([...allowed]),from,to).map(([sql,args])=>db.prepare(sql).all(...args));
   const access=salesAccessDays(u,{shops:stores,versions,calendar,clock},sales,days,from,to);
   const visible=db.prepare(`SELECT r.business_date date,r.shop_id shopId,r.sku,r.qty,r.currency,${salesMoneySql('r',true).amount} amount,e.order_id orderNumber
    FROM ${attributedSales(true)} r JOIN erp_facts e ON e.id=r.id WHERE r.business_date BETWEEN ? AND ?`).all(access.rows,from,to);
   for(const [date,id] of access.allowed){
    if(!days.some(d=>d.date===date&&d.shopId===id)&&!visible.some(r=>r.date===date&&r.shopId===id))continue;
    if(!byDay.has(date))byDay.set(date,{ids:[],lines:visible.filter(r=>r.date===date)});
    byDay.get(date).ids.push(id);
   }
  }
  function dailyScope(g){
   if(!managed)return Object.fromEntries(Object.entries(g).filter(([key])=>key!=='lines'));
   const {ids,lines}=byDay.get(g.date)||{ids:[],lines:[]};
   return {date:g.date,site:g.site,channel:g.channel,shopIds:ids,
    orderCount:new Set(lines.map(l=>JSON.stringify([l.shopId,l.orderNumber]))).size,
    rows:lines.map(l=>pick(l,['sku','currency','qty','amount','shopId'])),issues:g.issues.length?['源单待复核']:[]};
  }
  const daily=snapshotsByDay.map(x=>({...pick(x,['scope','fetched_at']),groups:JSON.parse(x.payload_json).filter(scope).map(dailyScope).filter(g=>!managed||g.shopIds.length)}));
  const snapshots=managed?[]:db.prepare('SELECT kind,scope,from_date,to_date,count,fetched_at FROM qianyi_snapshots WHERE kind IN (\'settlement\',\'returns\',\'products\',\'inventory\',\'warehouses\',\'inventoryLogs\')').all().filter(x=>finance||!['settlement','returns','products','inventory','warehouses'].includes(x.kind));
  const settlements=finance?db.prepare("SELECT * FROM qianyi_snapshots WHERE kind='settlement'").all().map(x=>({channel:x.scope,from:x.from_date,to:x.to_date,fetchedAt:x.fetched_at,count:x.count,amounts:sumSettlement(JSON.parse(x.payload_json).filter(r=>allowed.has(String(r.shopId))),x.scope)})):[];
  const config=settings();
  const matching=admin?qianyiMatchingReport(db.prepare('SELECT sku FROM sku_settings').all(),JSON.parse(db.prepare("SELECT payload_json FROM qianyi_snapshots WHERE kind='products' AND scope='all'").get()?.payload_json||'[]').filter(p=>!JSON.parse(config.excluded_skus_json).includes(p.sku)),daily):null;
  const stockIssues=[];
  if(admin&&config.stock_source!=='qianyi'&&daily[0]){
   const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all());
   for(const g of daily[0].groups){
    if(batches.some(b=>b.business_date===g.date&&b.site===g.site&&b.channel===g.channel&&b.import_id))continue;
    const resolved=resolveQianyiRows(g.rows,match),totals=new Map();
    for(const r of resolved.rows)totals.set(r.sku,(totals.get(r.sku)||0)+r.qty);
    for(const[sku,qty]of totals){const balance=db.prepare('SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?').get(g.site,g.channel,sku)?.qty;
     if(balance===undefined||balance<qty)stockIssues.push({date:g.date,site:g.site,channel:g.channel,sku,shipped:qty,balance:balance??null});
    }
   }
  }
  return {scopeHash,configured:!!credentials()||!!client,admin,finance,settings:admin?config:null,takeover:{enabled:!!config.import_enabled,startDate:config.start_date},shops,batches,daily,snapshots,settlements,running,
   sources:finance?sourceStatus(db):undefined,
   matching,stockIssues,canRequest,canReview:u.role==='财务',
   pendingReplacements:finance?db.prepare("SELECT count(*) n FROM qianyi_daily_replacements WHERE status='pending'").get().n:0,
   ...(operator?{dailyReplacements:[],reviewCandidates:[]}:dailyInbox(db,{batches,canRequest,at:iso()})),
   stock:admin?stockStatus():null,
   dailyRecheck:admin?lastRecheck(db):undefined,
   runs:admin?db.prepare('SELECT * FROM qianyi_runs ORDER BY started_at DESC,rowid DESC LIMIT 5').all().map(x=>({...x,summary:JSON.parse(x.summary_json),summary_json:undefined})):[]};
 }
 function confirmStock(a,input){
  const u=actor(a,true);
  if(running)throw qianyiError(409,'同步正在进行，请完成后核对');
  if(settings().stock_source!=='qianyi')throw qianyiError(409,'请先配置千易库存接管');
  if(lastInventoryErrors().inventory)throw qianyiError(409,'上次库存读取未完成，请先刷新库存与出库');
  if(typeof input.token!=='string'||input.token.length!==64)throw qianyiError(400,'请刷新库存核对清单');
  const only={site:String(input.site||''),sku:String(input.sku||''),movementId:String(input.movementId||'')};
  db.exec('BEGIN IMMEDIATE');
  try{
   const result=stock.apply(u,{only,token:input.token,evidence:String(input.evidence||'')});
   refreshStockCase(result.pools.find(r=>r.site===only.site&&r.sku===only.sku));
   db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  return status(u);
 }
 function reconcileDaily(a,input){
  const u=actor(a,true);if(running)throw qianyiError(409,'同步中，请完成后核对');
  if(input.confirmed!==true||String(input.evidence||'').trim().length<5)throw qianyiError(400,'请核对逐店源单、已有日报及处理依据');
  const date=String(input.date||''),site=String(input.site||''),channel=String(input.channel||'');
  db.exec('BEGIN IMMEDIATE');try{
   const snap=db.prepare("SELECT * FROM qianyi_snapshots WHERE kind='daily' AND scope=?").get(date),g=snap&&JSON.parse(snap.payload_json).find(x=>x.site===site&&x.channel===channel);
   if(!g?.lines||g.issues.length||iso()>new Date(Date.parse(g.fetchedAt||snap.fetched_at)+86400000).toISOString())throw qianyiError(409,'请先重新读取该日期，源单需完整且无异常');
   const fingerprint=groupHash(g);if(input.fingerprint!==fingerprint)throw qianyiError(409,'源版本变化，请重新核对');
   if(db.prepare("SELECT 1 FROM finance_period_events p WHERE month>=? AND status='closed' AND revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month)").get(date.slice(0,7)))throw qianyiError(409,'期间已关账，请先沿财务流程反关账');
   const imports=db.prepare("SELECT * FROM sales_imports WHERE business_date=? AND site=? AND channel=? AND reversed_at IS NULL AND report_kind<>'cost'").all(date,site,channel);
   if(imports.length!==1)throw qianyiError(409,'须恰有一份有效完整日报；请先沿销售日报处理重复或缺失');
   const report=imports[0];if(!['complete','zero'].includes(report.report_kind))throw qianyiError(409,'已有日报不是完整日报');
   if(report.inventory_effect==='external'&&report.import_key.startsWith('QIANYI:')&&db.prepare("SELECT 1 FROM qianyi_sales_batches WHERE import_id=? AND status='review' AND fingerprint<>?").get(report.id,fingerprint))throw qianyiError(409,'自动日报源版本变化，请对比分店差异并申请版本替代，须独立复核');
   const match=qianyiSkuMatcher(db.prepare('SELECT sku FROM sku_settings').all()),resolved=resolveQianyiRows(g.rows,match);
   if(resolved.unresolved.length)throw qianyiError(409,'仍有 SKU 未匹配');
   const existing=db.prepare('SELECT * FROM sales_records WHERE import_id=? AND reversed_at IS NULL').all(report.id);
   const key=r=>JSON.stringify([r.sku,r.currency]);
   if(existing.length!==resolved.rows.length||resolved.rows.some(r=>{const ss=existing.filter(s=>key(s)===key(r));return ss.length!==1||ss[0].qty!==r.qty||ss[0].reported_amount==null||r.amount==null||Math.round(ss[0].reported_amount*100)!==Math.round(r.amount*100);} ))throw qianyiError(409,'SKU、数量或原币金额不一致，请核对原日报；千易自动日报请选择版本替代');
   persistDayEvidence(db,g,g.readRunId||snap.run_id,iso());
   for(const line of g.lines){const target=existing.find(s=>s.sku===match(line.sku).sku&&s.currency===line.currency);db.prepare('INSERT OR IGNORE INTO erp_sale_links VALUES(?,?,?)').run(line.factId,target.id,iso());}
   db.prepare('INSERT INTO qianyi_sales_batches VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(business_date,site,channel) DO UPDATE SET import_id=excluded.import_id,fingerprint=excluded.fingerprint,status=excluded.status,issue=excluded.issue,updated_at=excluded.updated_at').run(date,site,channel,report.id,fingerprint,'imported','',iso());
   acceptSales(u,g,report.id,fingerprint,String(input.evidence).slice(0,1000));
   refreshCase(db,{key:JSON.stringify(['daily',date,site,channel]),kind:'daily',scope:{date,site,channel},sourceVersion:fingerprint,issue:'',at:iso()});
   audit(u,'千易来源与已有日报复核关联',{date,site,channel,importId:report.id,fingerprint,evidence:String(input.evidence).slice(0,1000)});
   db.exec('COMMIT');return status(u);
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 function refreshCases(a){const u=actor(a,true);if(running)throw qianyiError(409,'同步中，请稍后核对');
  db.exec('BEGIN IMMEDIATE');try{
   for(const b of db.prepare('SELECT * FROM qianyi_sales_batches').all())refreshCase(db,{key:JSON.stringify(['daily',b.business_date,b.site,b.channel]),kind:'daily',scope:{date:b.business_date,site:b.site,channel:b.channel},sourceVersion:b.fingerprint,issue:b.status==='review'?b.issue:'',at:iso()});
   const plan=settings().stock_source==='qianyi'&&!lastInventoryErrors().inventory?stock.status().plan:null;
   if(plan&&!plan.stale)for(const r of plan.pools)refreshStockCase(r);
   audit(u,'刷新来源差异清单',{});db.exec('COMMIT');return status(u);
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 return {sync,status,sourceDetails,configure,settings,mapWarehouse,confirmStock,reconcileDaily,recheckDaily,dailyReview,refreshCases};
}
function sumSettlement(rows,channel){const result=new Map();for(const r of rows){if(r.isDeleted)continue;const key=r.currency||'UNKNOWN';if(!result.has(key))result.set(key,{currency:key,net:0,missing:0,count:0});const x=result.get(key),amount=r[channel==='TikTok'?'settlementAmount':'escrowAmount'];x.count++;if(amount==null)x.missing++;else x.net=Math.round((x.net+Number(amount))*10000)/10000;}return [...result.values()];}

export function scheduleQianyi(service,{interval=6*3600000}={}){
 let stopped=false;
 const tick=async()=>{
  const s=service.settings();if(stopped||!s.sync_enabled||!s.actor_id)return;
  if(s.import_enabled&&s.stock_source==='qianyi'){
   try{await service.recheckDaily({id:s.actor_id},true);}catch{/* A failed reread must not block the regular inventory sync. */}
  }
  const current=service.settings();if(stopped||!current.sync_enabled||!current.actor_id)return;
  try{await service.sync({id:current.actor_id},{days:7,withSources:true});}catch{/* status is persisted; never log credential or ERP response */}
 };
 const timer=setInterval(()=>void tick(),interval);timer.unref?.();const first=setTimeout(()=>void tick(),60000);first.unref?.();
 return {stop(){stopped=true;clearInterval(timer);clearTimeout(first);}};
}
