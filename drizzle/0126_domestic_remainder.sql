-- Amend the unshipped obligation only. Historical packing, shipment, receipt and bank facts stay intact.
CREATE TABLE domestic_remainder_requests (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES domestic_orders(id),
 proof_id TEXT NOT NULL UNIQUE REFERENCES domestic_files(id), reason TEXT NOT NULL CHECK(length(trim(reason))>0),
 actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected')),
 reviewer_id TEXT REFERENCES users(id), review_reason TEXT, reviewed_at TEXT, effective_date TEXT,
 CHECK((status='pending' AND reviewer_id IS NULL AND reviewed_at IS NULL AND review_reason IS NULL)
   OR (status<>'pending' AND reviewer_id IS NOT NULL AND reviewer_id<>actor_id AND reviewed_at IS NOT NULL AND length(trim(coalesce(review_reason,'')))>0)),
 CHECK((status='approved' AND effective_date IS NOT NULL AND effective_date=date(reviewed_at,'+8 hours'))
   OR (status<>'approved' AND effective_date IS NULL))
);
CREATE UNIQUE INDEX domestic_remainder_pending ON domestic_remainder_requests(order_id) WHERE status='pending';
CREATE INDEX domestic_remainder_order ON domestic_remainder_requests(order_id,status);
CREATE TABLE domestic_remainder_lines (
 request_id TEXT NOT NULL REFERENCES domestic_remainder_requests(id), item_id TEXT NOT NULL REFERENCES domestic_order_items(id),
 qty INTEGER NOT NULL CHECK(typeof(qty)='integer' AND qty>0), PRIMARY KEY(request_id,item_id)
);
CREATE INDEX domestic_remainder_item ON domestic_remainder_lines(item_id);

CREATE VIEW domestic_adjusted_items AS
 SELECT i.*,coalesce(a.closed,0) closed_qty,coalesce(a.held,0) hold_qty,
  i.qty-coalesce(a.closed,0)-coalesce(a.held,0) work_qty
 FROM domestic_net_items i LEFT JOIN (
  SELECT l.item_id,SUM(CASE WHEN r.status='approved' THEN l.qty ELSE 0 END) closed,
   SUM(CASE WHEN r.status='pending' THEN l.qty ELSE 0 END) held
  FROM domestic_remainder_lines l JOIN domestic_remainder_requests r ON r.id=l.request_id
  WHERE r.status<>'rejected' GROUP BY l.item_id
 ) a ON a.item_id=i.id;

CREATE TRIGGER guard_domestic_remainder_request BEFORE INSERT ON domestic_remainder_requests
 WHEN NEW.status<>'pending' OR NOT EXISTS(
   SELECT 1 FROM domestic_orders o JOIN domestic_files f ON f.order_id=o.id AND f.order_version=o.version
   WHERE o.id=NEW.order_id AND o.status='approved' AND f.id=NEW.proof_id AND f.purpose='contract'
   AND EXISTS(SELECT 1 FROM domestic_order_items WHERE order_id=o.id AND shipped_qty>0))
 BEGIN SELECT RAISE(ABORT,'guard_domestic_remainder_request'); END;
CREATE TRIGGER guard_domestic_remainder_line BEFORE INSERT ON domestic_remainder_lines
 WHEN NOT EXISTS(
   SELECT 1 FROM domestic_order_items i JOIN domestic_remainder_requests r ON r.order_id=i.order_id
   WHERE i.id=NEW.item_id AND r.id=NEW.request_id AND r.status='pending'
   AND NEW.qty<=i.qty-i.shipped_qty-coalesce((
     SELECT SUM(l.qty) FROM domestic_remainder_lines l JOIN domestic_remainder_requests v ON v.id=l.request_id
      WHERE l.item_id=i.id AND v.status='approved'),0))
 BEGIN SELECT RAISE(ABORT,'guard_domestic_remainder_line'); END;
CREATE TRIGGER guard_domestic_remainder_review BEFORE UPDATE ON domestic_remainder_requests
 WHEN OLD.status<>'pending' OR NEW.status='pending' OR NEW.id<>OLD.id OR NEW.order_id<>OLD.order_id
  OR NEW.proof_id<>OLD.proof_id OR NEW.reason<>OLD.reason OR NEW.actor_id<>OLD.actor_id OR NEW.created_at<>OLD.created_at
  OR NOT EXISTS(SELECT 1 FROM domestic_remainder_lines WHERE request_id=OLD.id)
  OR NOT EXISTS(SELECT 1 FROM domestic_orders o JOIN users u ON u.id=NEW.reviewer_id WHERE o.id=OLD.order_id AND o.status='approved'
    AND u.active=1 AND u.role IN('管理员','财务') AND u.id NOT IN(o.creator_id,o.supply_user_id,OLD.actor_id))
 BEGIN SELECT RAISE(ABORT,'guard_domestic_remainder_review'); END;
CREATE TRIGGER period_domestic_remainder_review BEFORE UPDATE ON domestic_remainder_requests
 WHEN NEW.status='approved' AND EXISTS(SELECT 1 FROM finance_period_events p WHERE p.revision=(SELECT MAX(x.revision) FROM finance_period_events x WHERE x.month=p.month) AND p.status='closed' AND substr(NEW.effective_date,1,7)<=p.month)
 BEGIN SELECT RAISE(ABORT,'closed finance period'); END;
CREATE TRIGGER guard_domestic_remainder_dispatch BEFORE UPDATE OF packed_qty,shipped_qty ON domestic_order_items
 WHEN EXISTS(SELECT 1 FROM domestic_remainder_lines l WHERE l.item_id=OLD.id)
   AND max(NEW.shipped_qty,CASE WHEN NEW.packed_qty>OLD.packed_qty THEN NEW.packed_qty ELSE 0 END)>
    OLD.qty-coalesce((SELECT SUM(l.qty) FROM domestic_remainder_lines l JOIN domestic_remainder_requests r ON r.id=l.request_id
       WHERE l.item_id=OLD.id AND r.status IN ('pending','approved')),0)
 BEGIN SELECT RAISE(ABORT,'guard_domestic_remainder_dispatch'); END;

CREATE TRIGGER immutable_domestic_remainder_requests_delete BEFORE DELETE ON domestic_remainder_requests BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER immutable_domestic_remainder_lines_update BEFORE UPDATE ON domestic_remainder_lines BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER immutable_domestic_remainder_lines_delete BEFORE DELETE ON domestic_remainder_lines BEGIN SELECT RAISE(ABORT,'immutable_domestic_fact'); END;
CREATE TRIGGER guard_maintenance_domestic_remainder_requests_insert BEFORE INSERT ON domestic_remainder_requests WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER finance_domestic_remainder_requests_insert AFTER INSERT ON domestic_remainder_requests BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER closure_domestic_remainder_requests_insert AFTER INSERT ON domestic_remainder_requests BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER guard_maintenance_domestic_remainder_lines_insert BEFORE INSERT ON domestic_remainder_lines WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER finance_domestic_remainder_lines_insert AFTER INSERT ON domestic_remainder_lines BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER closure_domestic_remainder_lines_insert AFTER INSERT ON domestic_remainder_lines BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER guard_maintenance_domestic_remainder_requests_update BEFORE UPDATE ON domestic_remainder_requests WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER finance_domestic_remainder_requests_update AFTER UPDATE ON domestic_remainder_requests BEGIN INSERT INTO finance_clock VALUES('global',1) ON CONFLICT(id) DO UPDATE SET version=version+1; END;
CREATE TRIGGER closure_domestic_remainder_requests_update AFTER UPDATE ON domestic_remainder_requests BEGIN UPDATE closure_source_clock SET version=version+1 WHERE id='global'; END;
