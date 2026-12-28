// Global progress projection. Never return raw source objects, financial fields or free text evidence.
import {financeMode} from './finance-scope.mjs';
import {ROLE_PERMISSIONS} from './permissions.mjs';
import {noticeStep} from './order-dispatch.mjs';
import {stockReadyQty} from './factory-stock.mjs';
const DAY=86400000;
const parse=(v,fallback)=>{try{return typeof v==='string'?JSON.parse(v):v??fallback;}catch{return fallback;}};
const list=v=>{const x=parse(v,[]);return Array.isArray(x)?x:[];};
const obj=v=>{const x=parse(v,{});return x&&typeof x==='object'&&!Array.isArray(x)?x:{};};
const num=v=>Math.max(0,Number(v)||0);
const stamp=v=>typeof v==='string'&&v.trim()&&Number.isFinite(Date.parse(v))?v:null;
const first=values=>values.filter(stamp).sort((a,b)=>Date.parse(a)-Date.parse(b))[0]||null;
const last=values=>values.filter(stamp).sort((a,b)=>Date.parse(b)-Date.parse(a))[0]||null;
const day=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')?v:new Date(v).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
export function elapsed(start,end){
 if(!stamp(start)||!stamp(end))return null;
 const dateOnly=[start,end].some(v=>/^\d{4}-\d{2}-\d{2}$/.test(v));
 const ms=dateOnly?Date.parse(day(end))-Date.parse(day(start)):Date.parse(end)-Date.parse(start);
 return ms<0?null:{hours:Math.round(ms/3600000*10)/10,precision:dateOnly?'day':'hour'};
}
export const SUPPLY_STAGES=[['submission','提交备货'],['approval','计划审批'],['scheduling','工厂排产'],['production','生产中'],['dispatch','发运']];
const eventLabels={rework_completed:'工厂已提交返工回执',factory_accepted:'工厂接单并开工',production_progress:'更新生产进度',production_completed:'工厂登记完工',qc_passed:'质检通过',qc_rejected:'质检退回',dispatch_submitted:'发货通知送审',dispatch_rejected:'发货通知退回',dispatch_issued:'发货通知下发',packing_submitted:'工厂报送实际发货',packing_confirmed:'装箱清单复核通过',packing_returned:'装箱清单退回补正',dispatch_cancelled:'发货通知取消',offline_transport:'线下发货补录审核通过',transport_linked:'关联海运批次'};
const group=(rows,key)=>{const m=new Map();for(const r of rows){const k=r[key];if(!m.has(k))m.set(k,[]);m.get(k).push(r);}return m;};
function stage(id,key,label,start,end,owner,now,{state,note='',kind='waiting'}={}){
 start=stamp(start);end=stamp(end);
 const resolved=state||(end?'done':start?'active':'pending'),duration=['skipped','pending','unknown'].includes(resolved)||resolved==='done'&&!end?null:elapsed(start,end||now);
 return {id,key,label,start,end,owner,state:resolved,duration,kind,note,invalidTime:Boolean(start&&end&&!elapsed(start,end))};
}
function shippingFor(order,items,notices,transport,legacy,users,now){
 const quantities=new Map(),pending=new Map(),events=[],dates=[];let unknownDate=false;
 const add=(map,id,qty)=>map.set(id,(map.get(id)||0)+num(qty));
 const linked=new Set(notices.filter(n=>n.transport_batch_id).map(n=>n.transport_batch_id));
 for(const n of notices){
  if(n.status==='cancelled')continue;
  const packing=obj(n.packing_json),verified=['confirmed','linked'].includes(n.status);
  if(!packing.submittedAt)continue;
  const at=stamp(packing.shippedDate);
  for(const r of list(packing.rows)){
   const item=items.find(i=>i.id===r.itemId);if(item)add(verified?quantities:pending,item.id,r.qty);
  }
  if(verified){if(at&&day(at)<=day(now))dates.push(at);else unknownDate=true;}
  events.push({label:verified?'实际发货（已复核）':'已报发货，待复核',at,recordedAt:stamp(packing.submittedAt),by:String(packing.submittedBy||users.get(n.factory_user_id)||'工厂'),source:n.notice_no});
 }
 // A dispatch notice and its linked sea batch describe the same goods; count once.
 for(const t of transport){
  if(linked.has(t.batch_id)||num(t.qty)===0)continue;
  const history=list(t.evidence_json),offline=history.find(e=>e.kind==='offline_dispatch'&&stamp(e.shippedDate));
  if(offline){
   add(quantities,t.production_order_item_id,t.qty);
   dates.push(offline.shippedDate);
   if(!events.some(e=>e.source===t.leg_no&&e.label==='线下实际发货（已复核）')){
    events.push({label:'线下实际发货（已复核）',at:offline.shippedDate,recordedAt:stamp(offline.at),by:String(offline.by||'管理员'),source:t.leg_no});
   }
   continue;
  }
  const departure=history.find(e=>e.stage==='booking'&&stamp(e.at));
  if(t.stage==='booking'||!departure)continue;
  if(t.stage==='voided'&&history.some(e=>e.kind==='unshipped_cancel'))continue;
  add(quantities,t.production_order_item_id,t.qty);dates.push(departure.at);
  events.push({label:'已交接进入海运',at:departure.at,by:String(departure.by||'供应链'),source:t.leg_no});
 }
 for(const b of legacy){
  const departure=list(b.evidence_json).find(e=>e.stage==='channel_allocation'&&stamp(e.at));
  if(!departure||b.stage==='channel_allocation')continue;
  add(quantities,b.production_order_item_id,b.shipped_qty);dates.push(departure.at);
  events.push({label:'历史批次进入海运',at:departure.at,by:String(departure.by||'供应链'),source:b.batch_no});
 }
 const complete=items.length>0&&items.every(i=>num(i.planned_qty)<=num(quantities.get(i.id)));
 return {quantities,pending,events,complete,end:complete&&!unknownDate?last(dates):null,shippedQty:[...quantities.values()].reduce((a,b)=>a+b,0),pendingQty:[...pending.values()].reduce((a,b)=>a+b,0)};
}
export function projectSupplyTimeline(data,now=new Date().toISOString()){
 const {submissions=[],approvals=[],purchases=[],orders=[],items=[],purchaseItems=[],notices=[],transport=[],legacy=[],audits=[],users=[]}=data;
 const names=new Map(users.map(u=>[u.id,u.name]));
 const owner=(id,role)=>names.get(id)||`${role} · 待明确`;
 const purchasesById=new Map(purchases.map(p=>[p.id,p])),approvalsById=new Map(approvals.map(a=>[a.id,a]));
 const planId=p=>p?.base_approval_id||p?.approval_id;
 const itemGroups=group(items,'production_order_id'),noticeGroups=group(notices,'production_order_id'),transportGroups=group(transport,'production_order_id'),legacyGroups=group(legacy,'production_order_id'),auditGroups=group(audits,'entity_id');
 const rows=[];
 const common=(approval)=>{
  const logs=auditGroups.get(approval?.id)||[];
  const submittedAt=first([approval?.created_at,...logs.filter(a=>['按系列提交月度计划审批','重新提交月度计划审批'].includes(a.action)).map(a=>a.created_at)]);
  const source=submissions.filter(s=>!submittedAt||Date.parse(s.submitted_at)<=Date.parse(submittedAt)|| (auditGroups.get(s.id)||[]).some(a=>Date.parse(a.created_at)<=Date.parse(submittedAt)));
  const start=first(source.flatMap(s=>[s.submitted_at,...(auditGroups.get(s.id)||[]).filter(a=>a.action==='提交月度备货需求').map(a=>a.created_at)]));
  const approvedLog=logs.filter(a=>a.action==='批准计划并生成系列采购生产单').sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at))[0];
  const frozen=purchases.filter(p=>p.approval_id===approval?.id).map(p=>obj(p.document_json).approvedAt);
  const approved=approval?.status==='approved',approvedAt=approved?first([approvedLog?.created_at,...frozen]):null;
  const terminal=['rejected','withdrawn'].includes(approval?.status);
  return {start,submittedAt,approvedAt,source,stages:[
   stage('submission',`submission:${approval?.month||data.month}`,'汇总送审',start,submittedAt,owner(approval?.creator_id,'供应链'),now),
   stage('approval',`approval:${approval?.id||data.month}`,'计划审批',submittedAt,approvedAt,approved?owner(approval.approved_by,'管理员'):terminal?owner(approval.creator_id,'供应链'):'管理员 · 待明确',now,{state:approved?'done':terminal?'attention':undefined,note:terminal?`${approval.status==='rejected'?'已驳回':'已撤回'}，等待修改重提；累计时间继续计时`:num(approval?.version)>1?'含退回、重提的累计流转时间':''})]};
 };
 for(const order of orders){
  const purchase=purchasesById.get(order.purchase_order_id);
  if(order.status==='cancelled'||purchase?.status==='cancelled')continue;
  const approval=approvalsById.get(planId(purchase)),base=common(approval);
  // Amended orders share the original submission and approval, but the factory
  // cannot start the additional work before the amendment has been approved.
  const amended=Boolean(approval&&purchase?.base_approval_id);
  const released=amended?stamp(purchase.change_approved_at):base.approvedAt;
  const ownItems=itemGroups.get(order.id)||[],ownNotices=noticeGroups.get(order.id)||[],evidence=list(order.evidence_json);
  const stockOnly=order.status==='ready_from_stock';
  const started=stamp(order.started_at)||first(evidence.filter(e=>e.stage==='factory_accepted').map(e=>e.at));
  const completed=order.status==='in_production'?null:stamp(order.completed_at)||first(evidence.filter(e=>e.stage==='production_completed').map(e=>e.at));
  const ready=stockOnly?stamp(order.created_at):completed;
  const hasCompleted=Boolean(completed)||['completed','completed_with_variance'].includes(order.status);
  const hasStarted=Boolean(started)||hasCompleted||order.status==='in_production';
  const factory=owner(order.assigned_user_id,'工厂'),supply=owner(purchase?.assigned_supply_user_id||purchase?.creator_id,'供应链');
  const shipping=shippingFor(order,ownItems,ownNotices,transportGroups.get(order.id)||[],legacyGroups.get(order.id)||[],names,now);
  const firstNotice=ownNotices.filter(n=>n.status!=='cancelled').sort((a,b)=>a.created_at.localeCompare(b.created_at))[0];
  // Production and partial dispatch can overlap. The dispatch phase starts when first ready OR first notice exists.
  const dispatchStart=first([ready,firstNotice?.created_at]);
  const qcPassed=order.qc_status==='passed'?stamp(order.qc_at):null;
  const rounds=list(order.evidence_json).filter(e=>e.stage==='qc_rejected'&&e.disposition==='rework');
  const qcStages=[];let inspectionStart=completed;
  for(const request of rounds){
   const reply=list(order.evidence_json).find(e=>e.stage==='rework_completed'&&e.requestId===request.requestId);
   qcStages.push(stage('qc','qc:'+request.requestId,'质检退回',inspectionStart,request.at,supply,now),
    stage('rework','rework:'+request.requestId,'工厂返工',request.at,reply?.at,factory,now,{note:'返工期限 '+request.dueDate}));
   inspectionStart=reply?.at||null;
  }
  const awaitingFactory=rounds.length&&!inspectionStart;
  // Only unfinished actions own the current handoff. A linked notice is historical.
  const handlers=new Set(),reserved=new Map(shipping.quantities);
  let unknownLines=false;
  for(const n of ownNotices){
   const mode=noticeStep({role:'管理员'},n)?.mode;
   if(!mode||mode==='transport')continue;
   handlers.add(mode==='approve'?'管理员 · 待明确':mode==='packing'?owner(n.factory_user_id,'工厂'):owner(n.supply_user_id,'供应链'));
   const lines=list(n.items_json).length?list(n.items_json):list(obj(n.packing_json).rows);
   if(!lines.length)unknownLines=true;
   for(const line of lines)reserved.set(line.itemId,num(reserved.get(line.itemId))+num(line.qty));
  }
  const unissued=unknownLines?0:ownItems.reduce((sum,i)=>sum+Math.max(0,stockReadyQty(i,order.qc_status)-num(reserved.get(i.id))),0);
  if(unissued>0)handlers.add(supply);
  const dispatchOwner=awaitingFactory?factory:[...handlers].join(' / ')||supply;
  const stages=[...(approval?base.stages:[stage('submission',`missing:${order.id}`,'汇总送审',null,null,'来源待核对',now,{state:'unknown',note:'未关联运营备货审批，不能按月份推定来源'}),stage('approval',`missing-approval:${order.id}`,'计划审批',null,null,'来源待核对',now,{state:'unknown'})]),
   stage('scheduling',`scheduling:${order.id}`,'工厂排产',released||purchase?.created_at,stockOnly?order.created_at:started,purchase?.supplier_confirmed_at?factory:supply,now,{state:stockOnly?'skipped':hasStarted?'done':undefined,note:stockOnly?'现货直发，无需排产':!released?'起点采用采购单生成时间，审批时间待补全':amended?'按计划变更批准时间起算':''}),
   stage('production',`production:${order.id}`,'生产用时',started,completed,factory,now,{state:stockOnly?'skipped':hasCompleted?'done':hasStarted?'active':undefined,kind:'processing',note:stockOnly?'现货直发，无需生产':''}),
   stage('dispatch',`dispatch:${order.id}`,'发运',dispatchStart,shipping.end,dispatchOwner,now,{state:shipping.complete?'done':hasCompleted||stockOnly?'active':undefined,note:shipping.complete&&!shipping.end?'数量已全部发运，实际时间待补全':shipping.pendingQty>0?`${shipping.pendingQty} 件已报发货，等待复核`:!shipping.complete&&shipping.shippedQty>0?'部分已发运，剩余数量继续跟进':''})];
  const splits=[
   ...(amended?[stage('amendment',`amendment:${purchase.approval_id}`,'计划变更审批',purchase.change_submitted_at,released,owner(purchase.change_approved_by,'管理员'),now,{state:'done'})]:[]),
   stage('purchase',`purchase:${order.id}`,'待供应链接单确认',released||purchase?.created_at,purchase?.supplier_confirmed_at,supply,now,{state:stockOnly?'skipped':undefined}),
   stage('factory',`factory:${order.id}`,'待工厂接单开工',purchase?.supplier_confirmed_at,started,factory,now,{state:stockOnly?'skipped':hasStarted?'done':undefined}),
   ...qcStages,stage('qc',`qc:${order.id}`,rounds.length?'返工待复检':'完工待质检',inspectionStart,qcPassed,supply,now,{state:stockOnly?'skipped':undefined}),
   stage('notice',`notice:${order.id}`,'质检后待提交发货通知',stockOnly?ready:qcPassed,firstNotice?.created_at,supply,now,{state:shipping.complete&&!firstNotice?'skipped':undefined,note:shipping.complete&&!firstNotice?'历史批次直接发运，未使用发货通知流程':''}),
  ];
  const ordered=ownNotices.filter(n=>n.status!=='cancelled').sort((a,b)=>a.created_at.localeCompare(b.created_at));
  if(firstNotice&&unissued>0&&!shipping.complete)
   splits.push(stage('notice','notice:remaining:'+order.id,'余下 '+unissued+' 件待提交通知',last([stockOnly?ready:qcPassed,...ordered.map(n=>n.created_at)]),null,supply,now));
  for(const n of ordered){
   const packing=obj(n.packing_json),verified=['confirmed','linked'].includes(n.status);
   const returned=n.status==='issued'&&packing.submittedAt;
   if(returned)splits.push(stage('packing-return','packing-return:'+n.id,n.notice_no+' · 装箱补正',n.updated_at,null,owner(n.factory_user_id,'工厂'),now,{state:'active'}));
   splits.push(stage('notice-approval',`notice-approval:${n.id}`,`${n.notice_no} · 发货审核`,n.created_at,n.approval_status==='approved'?n.approval_at:null,'管理员 · 待明确',now,{state:n.approval_status==='rejected'?'attention':undefined}),stage('packing',`packing:${n.id}`,`${n.notice_no} · 工厂备发`,n.approval_status==='approved'?n.approval_at:null,packing.submittedAt,owner(n.factory_user_id,'工厂'),now),stage('packing-review',`packing-review:${n.id}`,`${n.notice_no} · 发货复核`,packing.submittedAt,verified?packing.reviewedAt:returned?n.updated_at:null,owner(n.supply_user_id,'供应链'),now,{state:verified||returned?'done':undefined}));
  }
  const historical=Boolean(order.historical_closed_at);
  if(historical)for(const s of [...stages,...splits]){s.duration=null;s.historical=true;if(!['done','skipped'].includes(s.state)){s.state='historical';s.note='已线下历史结转，真实完成时间未作推定';}}
  const stageActive=stages.find(s=>['active','attention'].includes(s.state));
  const current=historical?'historical':shipping.complete?'done':stageActive?.id||(!started?'scheduling':!completed?'production':'dispatch');
  const allocations=purchaseItems.filter(i=>i.purchase_order_id===purchase?.id).flatMap(i=>list(i.allocations_json));
  const scopes=[...new Set(allocations.map(a=>`${a.site} · ${a.channel}`))];
  const rowStart=approval?base.start:null;
  rows.push({id:order.id,title:order.series_name,factory:order.factory_name,month:order.month,source:approval?'月度备货':'独立生产单',current,historicalClosedAt:order.historical_closed_at||null,owner:historical?'历史结转':shipping.complete?'已完成':stages.find(s=>s.id===current)?.owner||factory,scopes,plannedQty:num(order.total_planned_qty),producedQty:num(order.total_produced_qty),shippedQty:shipping.shippedQty,pendingShipQty:shipping.pendingQty,progressPct:num(order.progress_pct),start:rowStart,end:shipping.end,duration:historical?null:elapsed(rowStart,shipping.complete?shipping.end:now),stages,splits,
   promisedDate:order.promised_completion_date||null,overdueDays:!historical&&!completed&&!stockOnly&&stamp(order.promised_completion_date)?Math.max(0,Math.floor((Date.parse(day(now))-Date.parse(order.promised_completion_date))/DAY)):0,
   items:ownItems.map(i=>({sku:i.sku,name:i.name,plannedQty:num(i.planned_qty),stockQty:num(i.stock_qty),producedQty:num(i.produced_qty),shippedQty:num(shipping.quantities.get(i.id))})),
   events:[...base.source.map(s=>({label:`${s.site} · ${s.channel} 运营提交`,at:s.submitted_at,by:owner(s.actor_id,'运营')})),...(approval?[{label:'首次送审',at:base.submittedAt,by:owner(approval.creator_id,'供应链')},{label:'批准备货计划',at:base.approvedAt,by:owner(approval.approved_by,'管理员')}]:[]),...evidence.filter(e=>eventLabels[e.stage]&&stamp(e.at)).map(e=>({label:eventLabels[e.stage],at:e.at,by:String(e.by||'')})),...shipping.events].filter(e=>stamp(e.at)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))});
 }
 // Plans without production orders must remain visible, otherwise approval waiting disappears.
 for(const approval of approvals.filter(a=>!orders.some(o=>planId(purchasesById.get(o.purchase_order_id))===a.id))){
  const b=common(approval),payload=obj(approval.payload_json),planItems=list(payload.items);
  // Missing payloads and unconfirmed submissions are not evidence of zero demand.
  if(approval.status==='approved'&&Array.isArray(payload.items)&&!planItems.length&&
    submissions.length&&submissions.every(s=>s.zero_demand===1&&s.total_qty===0)){
   rows.push({id:approval.id,title:`${data.month} 备货计划 · 零需求已结案`,month:data.month,factory:'无需排产',source:'月度备货',zeroDemand:true,
    scopes:[...new Set(submissions.map(s=>`${s.site} · ${s.channel}`))],current:'done',owner:owner(approval.approved_by,'管理员'),
    plannedQty:0,producedQty:0,shippedQty:0,pendingShipQty:0,start:b.start,end:b.approvedAt,duration:elapsed(b.start,b.approvedAt),
    stages:[...b.stages,...SUPPLY_STAGES.slice(2).map(([id,label])=>stage(id,`${id}:${approval.id}`,label,null,null,'不适用',now,{state:'skipped',note:'已核准零需求'}))],
    splits:[],items:[],events:[...b.source.map(s=>({label:`${s.site} · ${s.channel} 确认零需求`,at:s.submitted_at,by:owner(s.actor_id,'运营')})),
     {label:'零需求计划获批',at:b.approvedAt,by:owner(approval.approved_by,'管理员')}].filter(e=>stamp(e.at))});
   continue;
  }
  rows.push({id:approval.id,title:`${data.month} 备货计划`,month:data.month,factory:'待分配工厂',source:'月度备货',scopes:[...new Set(planItems.flatMap(i=>list(i.allocations).map(a=>`${a.site} · ${a.channel}`)))],current:approval.status==='approved'?'scheduling':'approval',owner:approval.status==='approved'?owner(approval.creator_id,'供应链'):['rejected','withdrawn'].includes(approval.status)?owner(approval.creator_id,'供应链'):'管理员 · 待明确',plannedQty:planItems.reduce((s,i)=>s+num(i.total),0),producedQty:0,shippedQty:0,pendingShipQty:0,start:b.start,end:null,duration:elapsed(b.start,now),stages:[...b.stages,...SUPPLY_STAGES.slice(2).map(([id,label])=>stage(id,`${id}:${approval.id}`,label,id==='scheduling'?b.approvedAt:null,null,id==='scheduling'?owner(approval.creator_id,'供应链'):'待分配',now))],splits:[],items:planItems.map(i=>({sku:i.sku,name:i.name,plannedQty:num(i.total),stockQty:0,producedQty:0,shippedQty:0})),events:b.source.map(s=>({label:`${s.site} · ${s.channel} 运营提交`,at:s.submitted_at,by:owner(s.actor_id,'运营')}))});
 }
 if(!approvals.length&&submissions.length){
  const b=common(null);
  rows.unshift({id:`submission:${data.month}`,title:`${data.month} 待汇总备货`,month:data.month,source:'运营需求',factory:'待分配工厂',scopes:[...new Set(submissions.map(s=>`${s.site} · ${s.channel}`))],current:'submission',owner:'供应链 · 待明确',plannedQty:submissions.reduce((sum,s)=>sum+num(s.total_qty),0),producedQty:0,shippedQty:0,pendingShipQty:0,start:b.start,end:null,duration:elapsed(b.start,now),stages:[...b.stages,...SUPPLY_STAGES.slice(2).map(([id,label])=>stage(id,`${id}:${data.month}`,label,null,null,'待分配',now))],splits:[],items:[],events:submissions.map(s=>({label:`${s.site} · ${s.channel} 运营提交`,at:s.submitted_at,by:owner(s.actor_id,'运营')}))});
 }
 return {month:data.month,generatedAt:now,rows};
}

export async function readSupplyTimeline(db,actor,{month=''}={}){
 const stored=actor?.id?await db.prepare('SELECT id,role,active FROM users WHERE id=?').bind(actor.id).first():null;
 if(!stored||Number(stored.active)!==1||!Object.hasOwn(ROLE_PERMISSIONS,stored.role))throw Object.assign(new Error('请使用有效员工账号查看备货进度'),{status:403});
 if(month&&!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))throw Object.assign(new Error('请选择有效备货月份'),{status:400});
 const all=async(sql,args=[])=> (await db.prepare(sql).bind(...args).all()).results||[];
 const months=(await all("SELECT month FROM monthly_submissions UNION SELECT month FROM approval_requests WHERE type='monthly_plan' UNION SELECT month FROM series_production_orders ORDER BY month DESC")).map(r=>r.month).filter(m=>/^20\d{2}-(0[1-9]|1[0-2])$/.test(m));
 const selected=month||months[0]||new Date().toISOString().slice(0,7);
 const keys=['submissions','approvals','purchases','orders','items','purchaseItems','notices','transport','legacy','audits','users'];
 const sql=[
  'SELECT id,month,site,channel,total_qty,zero_demand,actor_id,submitted_at FROM monthly_submissions WHERE month=?',
  "SELECT id,month,status,creator_id,approved_by,created_at,version,payload_json FROM approval_requests WHERE month=? AND type='monthly_plan'",
  `SELECT p.id,p.status,p.approval_id,p.creator_id,p.assigned_supply_user_id,p.created_at,p.supplier_confirmed_at,p.document_json,
    c.approval_id base_approval_id,c.created_at change_submitted_at,c.updated_at change_approved_at,c.decided_by change_approved_by
    FROM series_purchase_orders p LEFT JOIN plan_changes c ON c.id=p.approval_id AND c.status='approved' AND c.month=p.month
    WHERE p.month=?`,
  'SELECT o.id,o.purchase_order_id,o.month,o.series_name,o.factory_name,o.status,o.total_planned_qty,o.total_produced_qty,o.evidence_json,o.started_at,o.completed_at,o.created_at,o.assigned_user_id,o.promised_completion_date,o.progress_pct,o.qc_at,o.qc_status,c.closed_at historical_closed_at FROM series_production_orders o LEFT JOIN historical_execution_closures c ON c.order_id=o.id WHERE o.month=?',
  'SELECT i.* FROM series_production_order_items i JOIN series_production_orders o ON o.id=i.production_order_id WHERE o.month=?',
  'SELECT i.purchase_order_id,i.allocations_json FROM series_purchase_order_items i JOIN series_purchase_orders p ON p.id=i.purchase_order_id WHERE p.month=?',
  'SELECT n.id,n.notice_no,n.production_order_id,n.factory_user_id,n.supply_user_id,n.status,n.items_json,n.updated_at,n.packing_json,n.transport_batch_id,n.created_at,n.approval_status,n.approval_at FROM factory_dispatch_notices n JOIN series_production_orders o ON o.id=n.production_order_id WHERE o.month=?',
  'SELECT bi.production_order_id,bi.production_order_item_id,bi.batch_id,li.qty,l.stage,l.evidence_json,l.leg_no FROM transport_leg_items li JOIN transport_batch_items bi ON bi.id=li.batch_item_id JOIN transport_legs l ON l.id=li.leg_id JOIN series_production_orders o ON o.id=bi.production_order_id WHERE o.month=?',
  'SELECT b.production_order_id,b.batch_no,b.stage,b.evidence_json,i.production_order_item_id,i.shipped_qty FROM shipment_batches b JOIN shipment_batch_items i ON i.batch_id=b.id JOIN series_production_orders o ON o.id=b.production_order_id WHERE o.month=?',
  "SELECT entity_id,action,created_at FROM audit_logs WHERE entity_id IN (SELECT id FROM monthly_submissions WHERE month=? UNION SELECT id FROM approval_requests WHERE month=? AND type='monthly_plan') AND action IN ('提交月度备货需求','按系列提交月度计划审批','重新提交月度计划审批','批准计划并生成系列采购生产单')",
  'SELECT id,name FROM users'
 ];
 const values=await Promise.all(sql.map((q,i)=>all(q,i===10?[]:i===9?[selected,selected]:[selected])));
 return {...projectSupplyTimeline({month:selected,...Object.fromEntries(keys.map((k,i)=>[k,values[i]]))}),months,historicalAccess:['管理员','供应链','财务'].includes(stored.role)&&(stored.role!=='财务'||await financeMode(db,actor)!=='scoped')};
}
