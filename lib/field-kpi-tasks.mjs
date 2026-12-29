// Match readKpi's review queue without loading proofs, bank amounts or full rosters.
// An approved leave can supersede a submitted daily report before it is reviewed.
export async function fieldKpiTasks(db,actor) {
  const admin=actor.role==='管理员';
  if(!actor.id||actor.active===false||(!admin&&!(actor.role==='销售'&&actor.site==='印尼')))return [];
  const {results}=await db.prepare(`SELECT e.month,e.sales_user_id,u.name,COUNT(*) AS total
    FROM field_kpi_entries e JOIN users u ON u.id=e.sales_user_id
    WHERE u.role='销售' AND u.site='印尼'
      AND EXISTS(SELECT 1 FROM users viewer WHERE viewer.id=? AND viewer.active=1 AND viewer.role=?)
      AND ${admin?"e.review='pending'":"u.id=? AND (e.review='rejected' OR e.kind='daily')"}
      AND e.kind IN ('daily','lead','payment')
      AND NOT EXISTS(SELECT 1 FROM field_kpi_entries archived WHERE archived.month=e.month
        AND archived.sales_user_id=e.sales_user_id AND archived.kind='result' AND archived.review='approved')
      AND (CASE WHEN e.kind='daily' AND (
        SELECT CASE json_extract(r.data_json,'$.leaveType')
          WHEN 'personal' THEN 'permission' WHEN 'annual' THEN 'leave' WHEN 'sick' THEN 'sick' END
        FROM field_records r WHERE r.sales_user_id=e.sales_user_id AND r.kind='leave'
          AND r.status='approved' AND e.entry_key BETWEEN r.business_date AND r.end_date
        ORDER BY r.business_date DESC,r.created_at DESC,r.id DESC LIMIT 1
      )<>json_extract(e.payload_json,'$.attendance') THEN 'rejected' ELSE e.review END)=?
    GROUP BY e.month,e.sales_user_id,u.name ORDER BY e.month,u.name,e.sales_user_id`)
    .bind(actor.id,actor.role,...(admin?[]:[actor.id]),admin?'pending':'rejected').all();
  return results.map(row=>({
    tab:'wholesale',view:'kpi',entity:row.sales_user_id,month:row.month,level:'amber',
    taskKey:`field-kpi:${row.sales_user_id}:${row.month}`,
    title:admin?'核实销售绩效 KPI':'修正销售绩效 KPI · Perbaiki KPI',
    detail:admin?`${row.name} · ${row.month} · 待审 ${row.total} 项`:`${row.month} · 待修正 ${row.total} 项 · ${row.total} perlu diperbaiki`,
    reminderTasks:[] // In-app only. Do not project employee performance into Feishu.
  }));
}
