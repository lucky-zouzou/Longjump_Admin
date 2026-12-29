import {productionQcStep} from './production-workflow.mjs';
import {getTransportFollowups,inboundIssueDetail} from './transport-followup.mjs';
import {blockedShelfSql} from './transport-closure.mjs';
import {historicalExecutionTasks,historicalExecutionClosures} from './historical-execution.mjs';
import {reconciliationTasks} from './reconciliation-work.mjs';
import {executionTasks} from './execution-finance.mjs';
import {factoryStockTasks,stockReadyQty} from './factory-stock.mjs';
import {channelTransferTasks} from './channel-stock-transfers.mjs';
import {pilotWorkspaceTasks} from './agent-pilot.mjs';
import {financeMode} from './finance-scope.mjs';
import {marketingSampleTasks} from './marketing-samples.mjs';
import {domesticDistributionTasks} from './domestic-distribution.mjs';
import {workplaceTasks} from './workplace-tasks.mjs';
import {evidenceHandoffs} from './evidence-workbench.mjs';
import {contentTasks} from './content-center.mjs';
import {distributionTasks} from './distribution-management.mjs';
import {localDay} from './promotion-model.mjs';
import {zeroSalesNotifications} from './zero-sales-notifications.mjs';
import {canClearance} from './clearance-model.mjs';
import {clearanceTasks} from './clearance.mjs';
import {businessActionTasks} from './business-actions.mjs';
import {fieldKpiTasks} from './field-kpi-tasks.mjs';
import {wholesaleTasks} from './wholesale.mjs';
import {reviewTasks} from './business-reviews.mjs';
import {promotionTasks} from './promotions.mjs';
import {afterTasks} from './after-sales.mjs';
import {creatorWorkspaceTasks} from './creators.mjs';
export async function workspaceTasks(db,actor){
  const people=await workplaceTasks(db,actor);if(actor.role==='员工'||await financeMode(db,actor)==='scoped')return people;const content=await contentTasks(db,actor);
  if(actor.role==='拍摄剪辑')return [...content,...people];
  const pilotTasks=await pilotWorkspaceTasks(db,actor);
  const replaced=new Set(pilotTasks.flatMap(t=>(t.replacesSampleOrderIds||[]).map(id=>'marketing-sample:'+id+':content')));
  const creatorTasks=await creatorWorkspaceTasks(db,actor),sampleTasks=(await marketingSampleTasks(db,actor)).filter(t=>t.kind!=='content'||!replaced.has(t.taskKey)),domesticTasks=await domesticDistributionTasks(db,actor);
  if(actor.role==='达人BD')return [...pilotTasks,...creatorTasks,...sampleTasks,...people];
  const groups=await Promise.all([historicalExecutionTasks(db,actor),reconciliationTasks(db,actor),channelTransferTasks(db,actor),executionTasks(db,actor),factoryStockTasks(db,actor),Promise.resolve([...pilotTasks,...people,...content,...sampleTasks,...domesticTasks]),evidenceHandoffs(db,actor),distributionTasks(db,actor),zeroSalesNotifications(db,actor),Promise.resolve(creatorTasks),clearanceTasks(db,actor),businessActionTasks(db,actor),wholesaleTasks(db,actor),fieldKpiTasks(db,actor),reviewTasks(db,actor),afterTasks(db,actor),promotionTasks(db,actor,{includeZeroAlerts:!canClearance(actor)})]);
  const tasks=groups.flat();
  const today=actor.role==='运营'?localDay(new Date(),actor.site):new Date(Date.now()+8*3600000).toISOString().slice(0,10),month=today.slice(0,7),yesterday=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
  const rows=async(sql,...args)=>(await db.prepare(sql).bind(...args).all()).results||[];
  const add=(tab,entity,title,detail,level='amber',more={})=>tasks.push({tab,entity,title,detail,level,...more});
  if(actor.role==='管理员'){
    for(const r of await rows("SELECT id,batch_no,submitter_name,total_qty FROM offline_transport_requests WHERE status='pending' AND submitted_by<>? ORDER BY created_at",actor.id)){
      add('batches',r.id,'审核线下已发货补录',r.batch_no+' · '+r.submitter_name+' · '+r.total_qty+' 件','amber',{kind:'offline_transport'});
    }
  }
  if(['管理员','供应链','工厂'].includes(actor.role))for(const n of await rows("SELECT * FROM factory_dispatch_notices WHERE status IN ('issued','packing_submitted','confirmed')")){
    if(n.approval_status==='pending'){
      const detail=[n.notice_no,n.site,n.channel].join(' · ');
      if(actor.role==='管理员'&&actor.id!==n.created_by)add('fulfillment',n.id,'审核发货通知',detail,'red');
      else if(actor.role==='管理员')add('fulfillment',n.id,'发货通知待其他管理员审核',detail);
      else if(actor.role==='供应链'&&n.supply_user_id===actor.id)add('fulfillment',n.id,'发货通知待管理员审核',detail);
      continue;
    }
    if(actor.role==='工厂'&&n.factory_user_id===actor.id&&n.status==='issued')add('fulfillment',n.id,'按通知发货并提交装箱清单',`${n.notice_no} · ${n.site} · ${n.channel}`);
    if((actor.role==='管理员'||actor.role==='供应链'&&n.supply_user_id===actor.id)&&n.status!=='issued')add('fulfillment',n.id,n.status==='packing_submitted'?'复核工厂装箱清单':'装箱清单转海运批次',`${n.notice_no} · ${n.site} · ${n.channel}`);
  }
  if(actor.role==='新品开发'){
    const projects=await rows(`SELECT p.id,p.sku,p.name,p.stage,p.current_due_at FROM new_product_projects p
      WHERE p.status='active' AND (
        (p.stage='selection' AND NOT EXISTS (SELECT 1 FROM new_product_stage_records r
          WHERE r.project_id=p.id AND r.stage_key='candidate' AND r.scope_key='global'))
        OR (p.stage='sample' AND EXISTS (SELECT 1 FROM new_product_stage_records s
          WHERE s.project_id=p.id AND s.stage_key='sample' AND s.scope_key='global'
          AND json_extract(s.data_json,'$.appearanceResult')='通过' AND json_extract(s.data_json,'$.qualityResult')='通过'
          AND NOT EXISTS (SELECT 1 FROM new_product_stage_records c WHERE c.project_id=p.id
            AND c.stage_key='sample_development' AND c.scope_key='global' AND c.source_version=s.version))))
      ORDER BY p.current_due_at,p.id`);
    for(const project of projects)add('new-products',project.id,project.stage==='selection'?'提交新品选款依据':'确认当前版本的样品',
      `${project.sku} · ${project.name}`,Date.parse(project.current_due_at)<Date.now()?'red':'amber');
  }
  if(actor.role==='财务')for(const p of await rows("SELECT id,business_date,site,channel FROM qianyi_daily_replacements WHERE status='pending' AND requested_by<>?",actor.id)){
    add('finance-sales',p.id,'复核千易日报版本替代',`${p.business_date} · ${p.site} · ${p.channel} · 在千易同步中核对分店差异`,'amber',{taskKey:'qianyi-daily-review:'+p.id});
  }
  if(actor.role==='运营'&&actor.site&&actor.channel){
    const daily=await db.prepare("SELECT b.status FROM qianyi_sales_batches b WHERE b.site=? AND b.channel=? AND b.business_date=? AND b.status='review'").bind(actor.site,actor.channel,yesterday).first();
    if(daily)add('sales','','昨日源单待复核',`${actor.site} · ${actor.channel} · ${yesterday} 请主管核对千易原单，无需重复填报`,'amber',{reminderOwnerId:actor.id,reminderPeriod:yesterday});
    else if(!await db.prepare("SELECT id FROM sales_imports WHERE site=? AND channel=? AND business_date=? AND report_kind IN ('complete','zero') AND reversed_at IS NULL LIMIT 1").bind(actor.site,actor.channel,yesterday).first())add('sales','','导入昨日销售',`${actor.site} · ${actor.channel} · ${yesterday} 日报待完成`,'red',{reminderOwnerId:actor.id,reminderPeriod:yesterday});
    if(!await db.prepare('SELECT id FROM monthly_submissions WHERE site=? AND channel=? AND month=?').bind(actor.site,actor.channel,month).first())add('suggestions','','提交月度需求',`${month} 需求尚未提交`,'amber',{reminderOwnerId:actor.id,reminderPeriod:month});
    for(const leg of await rows(`SELECT l.id,l.leg_no,SUM(i.pending_shelf_qty) qty
        FROM transport_legs l JOIN transport_leg_items i ON i.leg_id=l.id
        WHERE l.site=? AND l.channel=? AND l.stage IN ('awaiting_receipt','shelf_pending')
          AND i.pending_shelf_qty>0 AND NOT ${blockedShelfSql()}
        GROUP BY l.id HAVING SUM(i.pending_shelf_qty)>0`,actor.site,actor.channel)){
      add('batches',leg.id,'确认上架',`${leg.leg_no} · ${leg.qty} 件已到仓，可先确认上架`,'amber',{reminderOwnerId:actor.id});
    }
  }
  if(['管理员','供应链'].includes(actor.role)){
    for(const r of await rows(`SELECT l.id,l.leg_no,SUM(i.quarantine_qty) held,SUM(i.pending_shelf_qty) pending,
       SUM(CASE WHEN w.id IS NULL THEN i.quarantine_qty ELSE 0 END) actionable,COUNT(w.id) reviews
       FROM transport_legs l JOIN transport_leg_items i ON i.leg_id=l.id
       LEFT JOIN transport_writeoff_requests w ON w.leg_item_id=i.id AND w.status='pending'
       WHERE l.stage IN ('awaiting_receipt','shelf_pending') GROUP BY l.id
       HAVING held>0 OR (l.stage='shelf_pending' AND pending=0)`)){
      if(r.reviews&&actor.role==='管理员')add('batches',r.id,'复核运输报损',r.leg_no+' · '+r.reviews+' 条待核','red');
      if(r.actionable>0)add('batches',r.id,'处理隔离件',r.leg_no+' · '+r.actionable+' 件待质检或申请报损','amber');
      if(!r.held&&!r.pending)add('batches',r.id,'核对上架状态',r.leg_no+' · 凭证已记，核对运输段状态','red');
    }
    for(const r of await rows("SELECT MIN(l.id) id,b.batch_no FROM transport_batches b JOIN transport_legs l ON b.id=l.batch_id WHERE b.status<>'completed' AND l.stage='on_shelf' AND NOT EXISTS(SELECT 1 FROM transport_legs s WHERE s.batch_id=b.id AND s.stage NOT IN ('on_shelf','voided')) GROUP BY b.id"))add('batches',r.id,'核对上架状态',r.batch_no+' · 主批次尚未结清','red');
    const assigned=actor.role==='供应链';
    const pending=await db.prepare(`SELECT COUNT(*) n FROM series_production_orders o
      JOIN series_purchase_orders p ON p.id=o.purchase_order_id
      WHERE o.status='awaiting_factory' AND p.status<>'cancelled' AND o.total_planned_qty>o.total_produced_qty AND NOT EXISTS(SELECT 1 FROM historical_execution_closures c WHERE c.order_id=o.id)
      ${assigned?'AND p.assigned_supply_user_id=?':''}`).bind(...(assigned?[actor.id]:[])).first();
    if(pending.n>0)add('fulfillment','','跟进工厂排产',pending.n+' 张工厂单等待排产，打开后先看有断货风险的 SKU。');
    const horizon=new Date(Date.parse(today)+3*86400000).toISOString().slice(0,10);
    // Match dispatchAvailability: independently cap every SKU before subtracting
    // active notices, legacy shipment allocations and transport legs. A linked
    // notice is already represented by its transport legs.
    const dueOrders=new Map();
    for(const row of await rows(`WITH due AS (
      SELECT o.id,o.series_name,o.status,o.qc_status,o.promised_completion_date,p.expected_completion_date
      FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id
      WHERE COALESCE(NULLIF(o.promised_completion_date,''),p.expected_completion_date,'')<=?
       AND (o.status='in_production' OR o.qc_status='passed' OR EXISTS (
        SELECT 1 FROM series_production_order_items i WHERE i.production_order_id=o.id AND i.stock_qty>0))
       AND p.status<>'cancelled' AND o.status<>'cancelled' AND NOT EXISTS(SELECT 1 FROM historical_execution_closures c WHERE c.order_id=o.id)
       ${assigned?'AND p.assigned_supply_user_id=?':''}
    ), reserved AS (
      SELECT n.production_order_id, json_extract(j.value,'$.itemId') item_id,SUM(json_extract(j.value,'$.qty')) qty
      FROM due d JOIN factory_dispatch_notices n ON n.production_order_id=d.id JOIN json_each(n.items_json) j
      WHERE n.status IN ('issued','packing_submitted','confirmed') GROUP BY 1,2
    ), dispatched AS (
      SELECT b.production_order_item_id item_id,json_extract(j.value,'$.qty') qty
      FROM due d JOIN series_production_order_items i ON i.production_order_id=d.id
      JOIN shipment_batch_items b ON b.production_order_item_id=i.id JOIN json_each(b.allocations_json) j
      UNION ALL
      SELECT b.production_order_item_id,li.qty FROM due d JOIN transport_batch_items b ON b.production_order_id=d.id
      JOIN transport_leg_items li ON li.batch_item_id=b.id JOIN transport_legs l ON l.id=li.leg_id
    ), shipped AS (SELECT item_id,SUM(qty) qty FROM dispatched GROUP BY item_id)
    SELECT d.*,i.planned_qty,i.stock_qty,i.produced_qty,COALESCE(r.qty,0) held,COALESCE(s.qty,0) sent
    FROM due d JOIN series_production_order_items i ON d.id=i.production_order_id
    LEFT JOIN reserved r ON r.production_order_id=d.id AND r.item_id=i.id LEFT JOIN shipped s ON s.item_id=i.id`,
    horizon,...(assigned?[actor.id]:[]))){
      if(!dueOrders.has(row.id))dueOrders.set(row.id,{...row,ready:0,held:0,sent:0,available:0});
      const order=dueOrders.get(row.id),ready=stockReadyQty(row,row.qc_status);
      order.ready+=ready;
      order.held+=row.held;
      order.sent+=row.sent;
      order.available+=Math.max(0,ready-row.held-row.sent);
    }
    for(const order of dueOrders.values()){
      const date=order.promised_completion_date||order.expected_completion_date;
      const due=date?(order.promised_completion_date?'承诺交期 ':'采购要求交期 ')+date:'交期待确认';
      const level=date&&date<today?'red':'amber';
      if(order.status==='in_production')add('fulfillment',order.id,'交期临近，跟进工厂完工质检',`${order.series_name} · ${due}`,level);
      if(order.available>0)add('fulfillment',order.id,`剩余可通知 ${order.available} 件，核对各站需求后提交发货通知`,
        `${order.series_name} · 已备妥 ${order.ready} 件 · 通知占用 ${order.held} 件 · 已发 ${order.sent} 件 · ${due}`,level);
    }
    for(const row of await rows("SELECT id,site,channel,sku FROM inventory_count_requests WHERE status='pending'"))add('inventory',row.id,'复核盘点差异',`${row.site} · ${row.channel} · ${row.sku}`);
    for(const row of await rows("SELECT id,series_name,total_qty FROM series_purchase_orders WHERE status IN ('draft','ordered') AND COALESCE(supplier_confirmed_at,'')=''"+(actor.role==='供应链'?' AND assigned_supply_user_id=?':''),...(actor.role==='供应链'?[actor.id]:[])))add('fulfillment',row.id,'确认供应商接单',`${row.series_name} · ${row.total_qty}件`);
    for(const row of await rows(`SELECT o.id,o.series_name,SUM(MAX(0,i.planned_qty-i.stock_qty-i.produced_qty)) short_qty FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id JOIN series_production_order_items i ON i.production_order_id=o.id
      WHERE o.status IN ('completed','completed_with_variance') AND p.status<>'cancelled' AND NOT EXISTS(SELECT 1 FROM historical_execution_closures c WHERE c.order_id=o.id)
      AND NOT EXISTS(SELECT 1 FROM purchase_quantity_changes q WHERE q.production_order_id=o.id AND q.status='pending')
      AND (?='管理员' OR p.assigned_supply_user_id=?) GROUP BY o.id HAVING short_qty>0`,actor.role,actor.id))add('fulfillment',row.id,'处理短产',`${row.series_name} 缺 ${row.short_qty} 件，请提交补产或减量审批`,'red');

    for(const row of await rows("SELECT id,month,status,creator_id FROM approval_requests WHERE type='monthly_plan' AND status IN ('pending','withdrawn','rejected')")){
      if(actor.role==='管理员'&&row.status==='pending')add('approval',row.id,row.creator_id===actor.id?'撤回本人送审计划':'审批月度备货',`${row.month} 计划待审批`,'red',{month:row.month});
      if(actor.role==='供应链'&&['withdrawn','rejected'].includes(row.status))add('approval',row.id,'重新送审月度计划',`${row.month} 请核对需求后重新送审`,'red',{month:row.month});
    }
    if(actor.role==='管理员')for(const row of await rows(`SELECT c.id,c.month,c.base_version FROM plan_changes c
      JOIN approval_requests a ON a.id=c.approval_id AND a.month=c.month AND a.version=c.base_version
      WHERE a.type='monthly_plan' AND a.status='approved' AND c.status='pending' AND c.creator_id<>?`,actor.id)){
      add('monthly',row.id,'审批月度备货变更',`${row.month} · V${row.base_version}，在「已批准计划变更」核对并审批`,'red',{month:row.month});
    }
  }
  if(['管理员','供应链'].includes(actor.role)){
    const own=actor.role==='供应链';
    for(const row of await rows(`SELECT q.id,q.creator_id,p.order_ref,p.month,p.series_name
      FROM purchase_quantity_changes q JOIN series_purchase_orders p ON p.id=q.purchase_order_id
      WHERE q.status='pending' ${own?'AND q.creator_id=? AND p.assigned_supply_user_id=?':''}`,...(own?[actor.id,actor.id]:[]))){
      add('fulfillment',row.id,row.creator_id===actor.id?'跟进下单数量调整审批':'审批工厂下单数量调整',`${row.month} · ${row.order_ref||row.series_name}`,'amber');
    }
  }
  if(['管理员','供应链','工厂'].includes(actor.role)){
    for(const row of await rows(`SELECT o.id,o.series_name,o.qc_status,o.evidence_json,o.assigned_user_id FROM series_production_orders o
      JOIN series_purchase_orders p ON p.id=o.purchase_order_id
      WHERE o.status IN ('completed','completed_with_variance') AND o.qc_status<>'passed' AND p.status<>'cancelled'
      AND NOT EXISTS(SELECT 1 FROM historical_execution_closures c WHERE c.order_id=o.id)
      AND (?='管理员' OR (?='供应链' AND p.assigned_supply_user_id=?) OR (?='工厂' AND o.assigned_user_id=?))`,
      actor.role,actor.role,actor.id,actor.role,actor.id)){
      const {type,event}=productionQcStep(row);
      if(type==='rework'){
        const due=event.dueDate;
        if(actor.role==='工厂')add('fulfillment',row.id,'提交返工回执',row.series_name+' · 返工期限 '+due,due<=today?'red':'amber',{reminderOwnerId:actor.id,reminderDueDate:due});
        else if(due<today)add('fulfillment',row.id,'跟进逾期返工',row.series_name+' · 返工期限 '+due,'red');
      }else if(actor.role!=='工厂'){
        const label=type==='documents'?'更正质检资料':type==='recheck'?'复检返工成品':'确认生产质检';
        add('fulfillment',row.id,label,row.series_name+' · '+(type==='recheck'?'工厂已提交返工回执':type==='documents'?'请核对原报告':'已完工待质检'),'red');
      }
    }
  }
  if(actor.role==='工厂')for(const row of await rows(`SELECT o.id,o.series_name,o.total_planned_qty,o.status,o.promised_completion_date
    FROM series_production_orders o JOIN series_purchase_orders p ON p.id=o.purchase_order_id
    WHERE o.assigned_user_id=? AND o.status IN ('awaiting_factory','in_production','pending') AND p.status<>'cancelled'`,actor.id))
    add('fulfillment',row.id,row.status==='in_production'?'更新生产进度':row.status==='pending'?'登记生产完成':'确认生产接单',`${row.series_name} · ${row.total_planned_qty}件`,row.promised_completion_date&&row.promised_completion_date<today?'red':'amber',{reminderOwnerId:actor.id,reminderDueDate:row.promised_completion_date});
  if(['管理员','供应链','海运'].includes(actor.role)){
    const sea=actor.role==='海运';
    for(const row of await getTransportFollowups(db,actor)){
      if(row.issue_count){
        // Let a registered assignment take over. Otherwise the assigned sea
        // operator handles the discrepancy, with supply as the fallback.
        if(!row.case_owner&&(actor.role==='管理员'||sea||!row.sea_id))
          add('batches',row.id,'核对到仓异常',inboundIssueDetail(row),'red',{reminderOwnerId:actor.id});
        continue;
      }
      if(row.awaitingAuto||['on_shelf','shelf_pending'].includes(row.stage))continue;
      const scope=`${row.leg_no} · ${row.site} · ${row.channel}`;
      if(!sea){
        if(row.stage==='booking')add('batches',row.id,'完成订舱交接',scope);
        if(row.stage==='awaiting_receipt'&&!row.sea_id)add('batches',row.id,'登记目的地到仓',scope);
      }else if(row.stage!=='booking'){
        const overdue=row.eta&&row.eta<today,receiving=row.stage==='awaiting_receipt';
        if(row.tracking&&!receiving&&!overdue)continue;
        add('batches',row.id,receiving?'登记仓库签收数量':row.tracking?'核对运输延误':'更新运输节点',
          scope,overdue?'red':'amber',{reminderOwnerId:actor.id,reminderDueDate:row.eta});
      }
    }
  }
  const closed=await historicalExecutionClosures(db),closedEntities=new Set(closed.flatMap(c=>[c.order_id,c.purchase_id]));
  for(const n of await rows("SELECT id,production_order_id FROM factory_dispatch_notices"))if(closedEntities.has(n.production_order_id))closedEntities.add(n.id);
  return tasks.filter(t=>t.tab!=='fulfillment'||!closedEntities.has(t.entity));
}
