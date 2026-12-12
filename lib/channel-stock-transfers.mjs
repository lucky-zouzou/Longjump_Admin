import {currentInventory} from './qianyi-inventory-view.mjs';
import {operatorWorkspaceActor} from './operator-workspace.mjs';
import {assertWritable,atomicBatch,guardStatement} from './atomic.mjs';
import {assertFinanceOpen,financeClock,financeGuardSql} from './finance-periods.mjs';
import {financeMode} from './finance-scope.mjs';
import {readMarketingSamples} from './marketing-samples.mjs';
import {localDay} from './promotion-model.mjs';
const sites=['印尼','马来西亚','泰国','越南','菲律宾'],channels=['TikTok','Shopee'];
const rows=async(db,sql,args=[])=>(await db.prepare(sql).bind(...args).all()).results||[];
const one=(db,sql,args=[])=>db.prepare(sql).bind(...args).first();
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const text=(s,max=1000)=>String(s??'').trim().slice(0,max);
const reviewers=a=>['管理员','供应链'].includes(a.role);
async function actorFor(db,identity){
 const a=await operatorWorkspaceActor(db,identity);
 if(!a?.active||a.role!==identity.role||!['管理员','供应链','运营','运营主管','财务','达人BD'].includes(a.role)||await financeMode(db,a)==='scoped')fail('没有渠道调拨权限',403);
 return a;
}
function visible(a,t){return reviewers(a)||a.role==='财务'||a.role==='运营主管'&&(!a.site||a.site===t.site)||a.role==='运营'&&a.site===t.site&&[t.from_channel,t.to_channel].includes(a.channel)||a.role==='达人BD'&&t.applicant_id===a.id;}
async function sampleFor(db,a,id){
 if(!id)return null;
 const o=(await readMarketingSamples(db,a)).orders.find(o=>o.id===id);
 if(!o||!['管理员','供应链','达人BD'].includes(a.role))fail('寄样单不在本人可申请范围',403);
 if(o.status!=='pending')fail('只有待审核寄样单可申请补足库存份额',409);
 return o;
}
export async function readChannelTransfers(db,identity,{site='',sampleOrderId='',entity=''}={}){
 const a=await actorFor(db,identity),sample=await sampleFor(db,a,text(sampleOrderId,100));
 const allowed=reviewers(a)||a.role==='财务'||a.role==='运营主管'&&!a.site?sites:a.role==='达人BD'?['印尼']:sites.filter(s=>s===a.site);
 const focused=entity?await one(db,'SELECT * FROM channel_stock_transfers WHERE id=?',[text(entity,100)]):null;
 if(focused&&!visible(a,focused))fail('调拨单不在本人范围',403);
 const chosen=sample?'印尼':site||focused?.site||allowed[0];if(!allowed.includes(chosen))fail('不在本人站点范围',403);
 const history=(await rows(db,'SELECT * FROM channel_stock_transfers WHERE site=? ORDER BY created_at DESC,id DESC',[chosen])).filter(t=>visible(a,t)&&(!sample||t.sample_order_id===sample.id));
 const lines=await rows(db,'SELECT l.* FROM channel_stock_transfer_lines l JOIN channel_stock_transfers t ON t.id=l.transfer_id WHERE t.site=?',[chosen]);
 const stockRows=a.role==='达人BD'&&!sample?[]:await rows(db,"SELECT site,sku,name,channel,qty,reserved_qty,pending_shelf_qty,quarantine_qty FROM inventory_balances WHERE site=? AND channel IN ('TikTok','Shopee') ORDER BY sku,channel",[chosen]);
 const stocks=await currentInventory(db,stockRows);
 return {actor:{id:a.id,role:a.role},sites:allowed,site:chosen,canCreate:reviewers(a)||a.role==='运营'||a.role==='达人BD'&&!!sample,canReview:reviewers(a),sample:sample?{id:sample.id,orderNo:sample.order_no,items:sample.items.map(i=>({sku:i.sku,qty:i.qty}))}:null,
 stocks:stocks.filter(s=>!sample||sample.items.some(i=>i.sku===s.sku)).map(s=>({...s,available:Math.max(0,s.qty-s.reserved_qty)})),
 orders:history.map(t=>({...t,items:lines.filter(l=>l.transfer_id===t.id),canCancel:t.status==='pending'&&(reviewers(a)||t.applicant_id===a.id)}))};
}
async function fingerprint(p){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(p))))].map(x=>x.toString(16).padStart(2,'0')).join('');}
export async function mutateChannelTransfer(db,identity,p){
 const a=await actorFor(db,identity);await assertWritable(db);
 const action=text(p.action,20),operationId=text(p.operationId,100);if(!/^[a-zA-Z0-9_-]{16,100}$/.test(operationId))fail('缺少有效操作标识');
 const hash=await fingerprint(p),replay=async()=>{const prior=await one(db,'SELECT * FROM system_operations WHERE id=?',[operationId]);if(!prior)return null;const r=JSON.parse(prior.request_json);if(prior.actor_id!==a.id||prior.action!=='channel-transfer.'+action||r.hash!==hash)fail('操作标识已使用，请刷新',409);return {ok:true,id:r.id,replayed:true};};const old=await replay();if(old)return old;
 const now=new Date().toISOString(),statements=[],guards=["EXISTS(SELECT 1 FROM operator_business_users WHERE id=? AND active=1 AND role=? AND COALESCE(site,'')=? AND COALESCE(channel,'')=?)","NOT EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>?)"],args=[a.id,a.role,a.site||'',a.channel||'',now];
 const sql=(s,...v)=>statements.push(db.prepare(s).bind(...v));let id=text(p.id,100),detail={};
 if(action==='create'){
  if(!reviewers(a)&&!['运营','达人BD'].includes(a.role))fail('仅运营、负责 BD、供应链或管理员可申请调拨',403);
  const site=text(p.site,20),from=text(p.fromChannel,20),to=text(p.toChannel,20),reason=text(p.reason),sample=await sampleFor(db,a,text(p.sampleOrderId,100));
  if(!sites.includes(site)||!channels.includes(from)||!channels.includes(to)||from===to)fail('请选择同一站点的不同渠道');
  if(a.role==='运营'&&(a.site!==site||![from,to].includes(a.channel)))fail('仅能申请本站本人渠道的调拨',403);
  if(a.role==='达人BD'&&!sample)fail('BD 调拨申请须关联本人待审核寄样单',403);
  if(sample&&(site!=='印尼'||from!=='Shopee'||to!=='TikTok'))fail('寄样调拨方向须为印尼 Shopee 转 TikTok');
  if(reason.length<4)fail('请填写至少4字的调拨原因');
  if(!Array.isArray(p.items)||!p.items.length||p.items.length>100)fail('每单须有1至100个 SKU');
  id=crypto.randomUUID();const number='CT-'+now.slice(0,10).replaceAll('-','')+'-'+id.slice(0,8).toUpperCase(),seen=new Set(),items=[];
  for(const raw of p.items){const sku=text(raw.sku,120),qty=Number(raw.qty);if(!sku||seen.has(sku)||!Number.isSafeInteger(qty)||qty<=0||qty>1000000)fail('SKU 不能重复，数量须为1至100万的整数');seen.add(sku);
   if(sample&&!sample.items.some(i=>i.sku===sku&&qty<=i.qty))fail('调拨 SKU 和数量须在关联寄样清单内');
   const source=await one(db,'SELECT * FROM inventory_balances WHERE site=? AND channel=? AND sku=?',[site,from,sku]);
   if(!source||source.qty-source.reserved_qty<qty)fail(sku+' 调出渠道可用量不足；已锁、待上架和隔离库存不能调出',409);
   items.push({sku,qty,name:source.name});
  }
  if(sample){guards.push("EXISTS(SELECT 1 FROM marketing_sample_orders WHERE id=? AND status='pending' AND version=?)");args.push(sample.id,sample.version);
   guards.push("NOT EXISTS(SELECT 1 FROM channel_stock_transfers WHERE sample_order_id=? AND status='pending')");args.push(sample.id);
  }
  sql('INSERT INTO channel_stock_transfers(id,transfer_no,site,from_channel,to_channel,sample_order_id,reason,applicant_id,applicant_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,number,site,from,to,sample?.id||null,reason,a.id,a.name,now,now);
  for(const i of items)sql('INSERT INTO channel_stock_transfer_lines(transfer_id,sku,name,qty) VALUES(?,?,?,?)',id,i.sku,i.name,i.qty);
  detail={site,from,to,reason,items,sampleOrderId:sample?.id||null};
 }else{
  const t=await one(db,'SELECT * FROM channel_stock_transfers WHERE id=?',[id]);if(!t||!visible(a,t))fail('调拨单不存在或无权查看',403);
  if(t.status!=='pending'||p.version!==t.version)fail('单据已处理，请刷新后核对',409);
  guards.push("EXISTS(SELECT 1 FROM channel_stock_transfers WHERE id=? AND status='pending' AND version=?)");args.push(id,t.version);
  if(action==='approve'){
   if(!reviewers(a))fail('仅供应链或管理员可确认调拨',403);
   if(p.sameLocationConfirmed!==true)fail('请先确认同仓实物可共用，并核对平台可售额度');
   const location=text(p.locationRef,300),note=text(p.note);if(location.length<2||note.length<4)fail('请填写共同实物仓/核对凭据及确认说明');
   if(t.sample_order_id){const o=await one(db,'SELECT status FROM marketing_sample_orders WHERE id=?',[t.sample_order_id]);if(o?.status!=='pending')fail('寄样单已取消或已审核，请取消本调拨单后重新核对需求',409);guards.push("EXISTS(SELECT 1 FROM marketing_sample_orders WHERE id=? AND status='pending')");args.push(t.sample_order_id);}
   await assertFinanceOpen(db,localDay(new Date(now),t.site));const fg=financeGuardSql(await financeClock(db));guards.push(fg.sql);args.push(...fg.args);
   const lines=await rows(db,'SELECT * FROM channel_stock_transfer_lines WHERE transfer_id=?',[id]);if(!lines.length)fail('调拨清单为空',409);
   for(const i of lines){const src=await one(db,'SELECT * FROM inventory_balances WHERE site=? AND channel=? AND sku=?',[t.site,t.from_channel,i.sku]),dst=await one(db,'SELECT * FROM inventory_balances WHERE site=? AND channel=? AND sku=?',[t.site,t.to_channel,i.sku]);
    if(!src||src.qty-src.reserved_qty<i.qty)fail(i.sku+' 可用库存已变化，整单未调拨，请刷新核对',409);
    if(dst&&dst.qty<dst.reserved_qty)fail(i.sku+' 调入渠道库存异常，请先核对盘点差异',409);
    if(!Number.isSafeInteger((dst?.qty||0)+i.qty))fail('调入数量超出安全范围');
    guards.push('EXISTS(SELECT 1 FROM inventory_balances WHERE site=? AND channel=? AND sku=? AND qty=? AND reserved_qty=? AND qty-reserved_qty>=?)');args.push(t.site,t.from_channel,i.sku,src.qty,src.reserved_qty,i.qty);
    guards.push(dst?'EXISTS(SELECT 1 FROM inventory_balances WHERE site=? AND channel=? AND sku=? AND qty=? AND reserved_qty=?)':'NOT EXISTS(SELECT 1 FROM inventory_balances WHERE site=? AND channel=? AND sku=?)');args.push(t.site,t.to_channel,i.sku,...(dst?[dst.qty,dst.reserved_qty]:[]));
    sql('UPDATE channel_stock_transfer_lines SET from_before=?,from_after=?,to_before=?,to_after=? WHERE transfer_id=? AND sku=?',src.qty,src.qty-i.qty,dst?.qty||0,(dst?.qty||0)+i.qty,id,i.sku);
    sql('UPDATE inventory_balances SET qty=qty-?,updated_at=? WHERE site=? AND channel=? AND sku=?',i.qty,now,t.site,t.from_channel,i.sku);
    sql('INSERT INTO inventory_balances(site,channel,sku,name,qty,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(site,channel,sku) DO UPDATE SET qty=inventory_balances.qty+excluded.qty,updated_at=excluded.updated_at',t.site,t.to_channel,i.sku,i.name,i.qty,now);
    for(const [channel,delta,label] of [[t.from_channel,-i.qty,'渠道调拨出'],[t.to_channel,i.qty,'渠道调拨入']])sql("INSERT INTO inventory_movements(id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at) SELECT ?,site,channel,sku,name,?,?,qty,'渠道库存调拨',?,?,?,? FROM inventory_balances WHERE site=? AND channel=? AND sku=?",crypto.randomUUID(),label,delta,id,`${t.transfer_no} · ${t.from_channel} → ${t.to_channel} · ${t.reason} · ${location}`,a.id,now,t.site,channel,i.sku);
   }
   sql("UPDATE channel_stock_transfers SET status='completed',reviewer_id=?,reviewer_name=?,review_note=?,location_ref=?,completed_at=?,updated_at=?,version=version+1 WHERE id=?",a.id,a.name,note,location,now,now,id);
   detail={site:t.site,from:t.from_channel,to:t.to_channel,items:lines.map(i=>({sku:i.sku,qty:i.qty})),location,note};
  }else if(['reject','cancel'].includes(action)){
   if(action==='reject'?!reviewers(a):!reviewers(a)&&t.applicant_id!==a.id)fail('无权处理此调拨单',403);
   const note=text(p.note);if(note.length<4)fail('请填写退回或取消原因');sql('UPDATE channel_stock_transfers SET status=?,reviewer_id=?,reviewer_name=?,review_note=?,updated_at=?,version=version+1 WHERE id=?',action==='reject'?'rejected':'cancelled',a.id,a.name,note,now,id);detail={note};
  }else fail('不支持的调拨操作');
 }
 sql('INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),'channel-transfer.'+action,'channel_stock_transfer',id,JSON.stringify(detail),a.id,a.name,now);
 try{await atomicBatch(db,[guardStatement(db,a,'channel-transfer.'+action,guards.join(' AND '),args,operationId,{hash,id}),...statements]);}catch(e){const prior=await replay();if(prior)return prior;if(/guard_qianyi_source_missing/.test(String(e)))fail('千易本次未返回当前库存，请先同步后再调拨份额',409);throw e;}
 return {ok:true,id};
}
export async function channelTransferTasks(db,a){
 if(!reviewers(a))return [];
 return (await rows(db,"SELECT id,transfer_no,site,from_channel,to_channel,applicant_name FROM channel_stock_transfers WHERE status='pending' ORDER BY created_at")).map(t=>({taskKey:'channel-transfer:'+t.id,tab:'inventory',view:'channel-transfers',entity:t.id,title:'核对渠道库存调拨',detail:`${t.transfer_no} · ${t.site} · ${t.from_channel} → ${t.to_channel} · ${t.applicant_name}`,level:'amber'}));
}
