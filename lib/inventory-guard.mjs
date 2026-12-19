/** The movement's NOT NULL balance is the transactional assertion. If the
 * expected balance/request changed, the whole D1 batch aborts before overwrite. */
export function countStatements(db,input){
  const {site,channel,sku,name,from,to,reference,actorId,reason,timestamp,requestId=null}=input;
  return [
    db.prepare(`INSERT INTO inventory_movements (id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at)
      VALUES (?,?,?,?,?,?,?,CASE WHEN COALESCE((SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?),0)=?
      AND (? IS NULL OR EXISTS (SELECT 1 FROM inventory_count_requests WHERE id=? AND status='pending')) THEN ? ELSE NULL END,?,?,?,?,?)`)
      .bind(`move_${crypto.randomUUID()}`,site,channel,sku,name,requestId?"盘点复核":"盘点调整",to-from,site,channel,sku,from,requestId,requestId,to,requestId?"盘点差异单":"盘点单",reference,reason,actorId,timestamp),
    db.prepare("INSERT INTO inventory_balances (site,channel,sku,name,qty,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(site,channel,sku) DO UPDATE SET qty=excluded.qty,updated_at=excluded.updated_at")
      .bind(site,channel,sku,name,to,timestamp),
  ];
}

export function reversalStatements(db,{source,records,reason,actorId,timestamp}){
  if(source.inventory_effect==='external')return [];
  const statements=[];
  for(const row of records){
    // Once a fresh physical snapshot has absorbed this historical sale,
    // reversing the report must not manufacture stock in the channel ledger.
    const quantity=`CASE WHEN EXISTS(SELECT 1 FROM qianyi_stock_pools p WHERE p.site=? AND p.sku=? AND p.applied_at>=? AND p.applied_at<>'') THEN 0 ELSE ? END`;
    const args=[source.site,row.sku,source.created_at||timestamp,Number(row.qty)];
    const movementId=`move_${crypto.randomUUID()}`;
    statements.push(
    db.prepare(`INSERT INTO inventory_movements (id,site,channel,sku,name,movement_type,qty_delta,balance_after,reference_type,reference_id,note,actor_id,created_at)
      VALUES (?,?,?,?,?,'销售冲销',${quantity},CASE WHEN EXISTS (SELECT 1 FROM sales_imports WHERE id=? AND reversed_at IS NULL)
      THEN COALESCE((SELECT qty FROM inventory_balances WHERE site=? AND channel=? AND sku=?),0)+${quantity} ELSE NULL END,'销售冲销',?,?,?,?)`)
      .bind(movementId,source.site,source.channel,row.sku,row.name,...args,source.id,source.site,source.channel,row.sku,...args,source.id,reason,actorId,timestamp),
    // The pool only retains its latest alignment. Save the actual cut-off
    // alongside a zero reversal before the next ERP run replaces that date.
    db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,detail_json,actor_id,actor_name,created_at)
      SELECT ?,'sales.reversal.absorbed','inventory_movement',m.id,
        json_object('appliedAt',p.applied_at,'importId',m.reference_id),m.actor_id,COALESCE(u.name,m.actor_id),m.created_at
      FROM inventory_movements m JOIN qianyi_stock_pools p ON p.site=m.site AND p.sku=m.sku
      LEFT JOIN users u ON u.id=m.actor_id
      WHERE m.id=? AND m.qty_delta=0 AND p.applied_at>=? AND p.applied_at<>'' AND ?>0`)
      .bind(crypto.randomUUID(),movementId,source.created_at||timestamp,Number(row.qty)),
    db.prepare(`INSERT INTO inventory_balances (site,channel,sku,name,qty,updated_at) VALUES (?,?,?,?,${quantity},?) ON CONFLICT(site,channel,sku) DO UPDATE SET qty=inventory_balances.qty+excluded.qty,updated_at=excluded.updated_at`)
      .bind(source.site,source.channel,row.sku,row.name,...args,timestamp),
  );
  }
  return statements;
}
