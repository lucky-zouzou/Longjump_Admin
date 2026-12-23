import {isBestCarrier} from './best-carrier.mjs';

// One row per accessible destination, independent of the number of receipts,
// waybills and issues. A missing issue row must not itself create a task.
export async function getTransportFollowups(db,actor){
  if(!['管理员','财务','供应链','海运'].includes(actor.role))return [];
  const sea=actor.role==='海运';
  const result=await db.prepare(`SELECT l.id,l.leg_no,l.site,l.channel,l.eta,l.stage,l.updated_at,l.version,
      b.carrier_name,u.id AS sea_id,
      (SELECT stock_source FROM qianyi_settings WHERE id=1) AS stock_source,
      EXISTS(SELECT 1 FROM transport_inbound_links x WHERE x.leg_id=l.id) AS linked,
      EXISTS(SELECT 1 FROM transport_inbound_refs r WHERE r.leg_id=l.id) AS referenced,
      (SELECT MIN(t.last_success_at<>'' AND t.last_error='') FROM best_transport_tracking t WHERE t.leg_id=l.id) AS tracked,
      COUNT(i.leg_id) AS issue_count,MIN(i.message) AS issue_message,MAX(i.created_at) AS issue_at,
      c.owner_id AS case_owner
    FROM transport_legs l JOIN transport_batches b ON b.id=l.batch_id
    LEFT JOIN users u ON u.id=l.assigned_user_id AND u.role='海运' AND u.active=1
    LEFT JOIN transport_inbound_issues i ON i.leg_id=l.id
    LEFT JOIN reconciliation_cases c ON c.case_key='closure:inbound:'||l.id AND c.state<>'resolved'
    WHERE l.stage<>'voided' AND (l.stage<>'on_shelf' OR i.leg_id IS NOT NULL)
      ${sea?'AND u.id=?':''}
    GROUP BY l.id`).bind(...(sea?[actor.id]:[])).all();
  if(!result.success)throw Error('运输跟进记录读取失败');
  return result.results.map(row=>{
    const tracking=!!row.tracked&&isBestCarrier(row.carrier_name);
    const awaitingAuto=row.stage==='awaiting_receipt'&&row.stock_source==='qianyi'&&(!!row.linked||!!row.referenced||tracking);
    return {...row,tracking,awaitingAuto};
  });
}

export function inboundIssueDetail(leg){
  return leg.leg_no+' · '+leg.issue_message+(leg.issue_count>1?' 等 '+leg.issue_count+' 项':'');
}
