-- Close obsolete operational plans without inventing shipment, inventory or payment facts.
INSERT INTO finance_clock(id,version) VALUES('global',0) ON CONFLICT(id) DO NOTHING;
CREATE TABLE historical_execution_requests(
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES series_production_orders(id),
 request_key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, snapshot_json TEXT NOT NULL,
 reason TEXT NOT NULL, evidence TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 creator_id TEXT NOT NULL REFERENCES users(id), reviewer_id TEXT REFERENCES users(id), review_reason TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, reviewed_at TEXT,
 CHECK(reviewer_id IS NULL OR reviewer_id<>creator_id)
);
CREATE UNIQUE INDEX historical_execution_pending ON historical_execution_requests(order_id) WHERE status='pending';
CREATE TABLE historical_execution_closures(
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES series_production_orders(id),
 request_id TEXT NOT NULL UNIQUE REFERENCES historical_execution_requests(id), purchase_id TEXT NOT NULL REFERENCES series_purchase_orders(id),
 month TEXT NOT NULL, snapshot_json TEXT NOT NULL, closed_at TEXT NOT NULL,
 creator_id TEXT NOT NULL REFERENCES users(id), reviewer_id TEXT NOT NULL REFERENCES users(id), CHECK(creator_id<>reviewer_id)
);
CREATE TABLE historical_stock_resolutions(
 id TEXT PRIMARY KEY, closure_id TEXT NOT NULL REFERENCES historical_execution_closures(id),
 allocation_id TEXT NOT NULL REFERENCES factory_stock_allocations(id), request_key TEXT NOT NULL UNIQUE,
 outcome TEXT NOT NULL CHECK(outcome IN ('still_on_hand','departed_offline')),
 qty INTEGER NOT NULL CHECK(qty>0), snapshot_json TEXT NOT NULL, evidence TEXT NOT NULL, reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 creator_id TEXT NOT NULL REFERENCES users(id), reviewer_id TEXT REFERENCES users(id), review_reason TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, reviewed_at TEXT,
 CHECK(reviewer_id IS NULL OR reviewer_id<>creator_id)
);
CREATE UNIQUE INDEX historical_stock_pending ON historical_stock_resolutions(allocation_id) WHERE status='pending';
CREATE TRIGGER immutable_historical_execution_request BEFORE UPDATE ON historical_execution_requests
WHEN OLD.status<>'pending' OR NEW.id<>OLD.id OR NEW.order_id<>OLD.order_id OR NEW.request_key<>OLD.request_key OR NEW.fingerprint<>OLD.fingerprint OR NEW.snapshot_json<>OLD.snapshot_json OR NEW.reason<>OLD.reason OR NEW.evidence<>OLD.evidence OR NEW.creator_id<>OLD.creator_id OR NEW.created_at<>OLD.created_at OR NEW.version<>OLD.version+1 OR NEW.reviewer_id=OLD.creator_id
BEGIN SELECT RAISE(ABORT,'immutable historical execution request'); END;
CREATE TRIGGER immutable_historical_execution_request_delete BEFORE DELETE ON historical_execution_requests BEGIN SELECT RAISE(ABORT,'immutable historical execution request'); END;
CREATE TRIGGER immutable_historical_execution_closure_update BEFORE UPDATE ON historical_execution_closures BEGIN SELECT RAISE(ABORT,'immutable historical execution closure'); END;
CREATE TRIGGER immutable_historical_execution_closure_delete BEFORE DELETE ON historical_execution_closures BEGIN SELECT RAISE(ABORT,'immutable historical execution closure'); END;
CREATE TRIGGER historical_closure_requires_review BEFORE INSERT ON historical_execution_closures WHEN NOT EXISTS(SELECT 1 FROM historical_execution_requests WHERE id=NEW.request_id AND order_id=NEW.order_id AND status='approved' AND creator_id=NEW.creator_id AND reviewer_id=NEW.reviewer_id) BEGIN SELECT RAISE(ABORT,'guard_historical_review'); END;
CREATE TRIGGER immutable_historical_stock_resolution BEFORE UPDATE ON historical_stock_resolutions
WHEN OLD.status<>'pending' OR NEW.id<>OLD.id OR NEW.closure_id<>OLD.closure_id OR NEW.allocation_id<>OLD.allocation_id OR NEW.request_key<>OLD.request_key OR NEW.outcome<>OLD.outcome OR NEW.qty<>OLD.qty OR NEW.snapshot_json<>OLD.snapshot_json OR NEW.reason<>OLD.reason OR NEW.evidence<>OLD.evidence OR NEW.creator_id<>OLD.creator_id OR NEW.created_at<>OLD.created_at OR NEW.version<>OLD.version+1 OR NEW.reviewer_id=OLD.creator_id
BEGIN SELECT RAISE(ABORT,'immutable historical stock resolution'); END;
CREATE TRIGGER immutable_historical_stock_resolution_delete BEFORE DELETE ON historical_stock_resolutions BEGIN SELECT RAISE(ABORT,'immutable historical stock resolution'); END;
CREATE TRIGGER guard_historical_order_update BEFORE UPDATE ON series_production_orders WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=OLD.id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_order_delete BEFORE DELETE ON series_production_orders WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=OLD.id) BEGIN SELECT RAISE(ABORT,'immutable historical execution source'); END;
CREATE TRIGGER guard_historical_item_update BEFORE UPDATE ON series_production_order_items WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=OLD.production_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_item_delete BEFORE DELETE ON series_production_order_items WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=OLD.production_order_id) BEGIN SELECT RAISE(ABORT,'immutable historical execution source'); END;
CREATE TRIGGER guard_historical_notice_insert BEFORE INSERT ON factory_dispatch_notices WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=NEW.production_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_notice_update BEFORE UPDATE ON factory_dispatch_notices WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=OLD.production_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_transport_insert BEFORE INSERT ON transport_batch_items WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=NEW.production_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_legacy_insert BEFORE INSERT ON shipment_batch_items WHEN EXISTS(SELECT 1 FROM series_production_order_items i JOIN historical_execution_closures c ON c.order_id=i.production_order_id WHERE i.id=NEW.production_order_item_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_allocation_insert BEFORE INSERT ON factory_stock_allocations WHEN EXISTS(SELECT 1 FROM series_production_order_items i JOIN historical_execution_closures c ON c.order_id=i.production_order_id WHERE i.id=NEW.item_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_purchase_change BEFORE INSERT ON purchase_quantity_changes WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE purchase_id=NEW.purchase_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_purchase_items BEFORE UPDATE ON series_purchase_order_items WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE purchase_id=OLD.purchase_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER historical_execution_finance_clock AFTER INSERT ON historical_execution_closures BEGIN UPDATE finance_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER historical_stock_finance_clock AFTER UPDATE ON historical_stock_resolutions BEGIN UPDATE finance_clock SET version=version+1 WHERE id='global'; END;
CREATE TRIGGER maintenance_historical_execution_request BEFORE INSERT ON historical_execution_requests WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_historical_execution_review BEFORE UPDATE ON historical_execution_requests WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_historical_stock_request BEFORE INSERT ON historical_stock_resolutions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER maintenance_historical_stock_review BEFORE UPDATE ON historical_stock_resolutions WHEN EXISTS(SELECT 1 FROM system_maintenance WHERE id='global' AND mode<>'normal' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) BEGIN SELECT RAISE(ABORT,'guard_maintenance'); END;
CREATE TRIGGER guard_historical_allocation_update BEFORE UPDATE ON factory_stock_allocations
WHEN EXISTS(SELECT 1 FROM series_production_order_items i JOIN historical_execution_closures c ON c.order_id=i.production_order_id WHERE i.id=OLD.item_id)
AND NOT (OLD.status='active' AND NEW.status='released' AND NEW.id=OLD.id AND NEW.item_id=OLD.item_id AND NEW.lot_id=OLD.lot_id AND NEW.qty=OLD.qty AND NEW.shipped_qty=OLD.shipped_qty AND NEW.kind=OLD.kind AND EXISTS(SELECT 1 FROM historical_stock_resolutions r WHERE r.allocation_id=OLD.id AND r.status='approved' AND r.qty=OLD.qty-OLD.shipped_qty AND json_extract(r.snapshot_json,'$.allocation.qty')=OLD.qty AND json_extract(r.snapshot_json,'$.allocation.shipped_qty')=OLD.shipped_qty))
BEGIN SELECT RAISE(ABORT,'guard_historical_stock_review_required'); END;
CREATE TRIGGER guard_historical_allocation_delete BEFORE DELETE ON factory_stock_allocations WHEN EXISTS(SELECT 1 FROM series_production_order_items i JOIN historical_execution_closures c ON c.order_id=i.production_order_id WHERE i.id=OLD.item_id) BEGIN SELECT RAISE(ABORT,'immutable historical stock allocation'); END;

CREATE TRIGGER guard_historical_item_insert BEFORE INSERT ON series_production_order_items WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=NEW.production_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_purchase_item_insert BEFORE INSERT ON series_purchase_order_items WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE purchase_id=NEW.purchase_order_id) BEGIN SELECT RAISE(ABORT,'guard_historical_execution_closed'); END;
CREATE TRIGGER guard_historical_purchase_item_delete BEFORE DELETE ON series_purchase_order_items WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE purchase_id=OLD.purchase_order_id) BEGIN SELECT RAISE(ABORT,'immutable historical execution source'); END;
CREATE TRIGGER guard_historical_notice_delete BEFORE DELETE ON factory_dispatch_notices WHEN EXISTS(SELECT 1 FROM historical_execution_closures WHERE order_id=OLD.production_order_id) BEGIN SELECT RAISE(ABORT,'immutable historical execution source'); END;
CREATE TRIGGER guard_historical_factory_stock_request BEFORE INSERT ON factory_stock_requests
WHEN NEW.kind IN ('allocate','release') AND EXISTS(
 SELECT 1 FROM historical_execution_closures c JOIN series_production_order_items i ON i.production_order_id=c.order_id
 WHERE i.id=json_extract(NEW.data_json,'$.itemId') OR i.id IN (SELECT item_id FROM factory_stock_allocations WHERE id=json_extract(NEW.data_json,'$.allocationId'))
) BEGIN SELECT RAISE(ABORT,'guard_historical_stock_review_required'); END;
